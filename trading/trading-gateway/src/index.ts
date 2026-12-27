/**
 * The trading desk's typed Remote for the browser, at `ctx.tradingGateway` and Remote namespace `trading`: chart bars
 * with live updates, the account stream, watchlist rows, the user's Halt, Resume, Close, Cancel, and flatten, and the user's
 * protective controls (Add stop, move, break-even) passed to the executor.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway
 */
import type { Context, Volatile } from '@deepseek-ai/cordis'
// Type-only: the Loader's `loader/volatile-update` event merge.
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type BrokerOrderId, isTimeframe, parseSymbol, type Quote, type Timeframe, type TradingSymbol,
} from '@deepseek-ai/dsh-experimental-trading'
// Type-only: the executor's `ctx.tradingExecutor` merge, read optionally for the journal.
import { tradingEventOf } from '@deepseek-ai/dsh-experimental-tool-trading'
import type {
  MoveChange, ProtectiveOutcome, ProtectiveRequest, UserActionInput,
} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import z from '@deepseek-ai/schemastery'
import { parseMove, parseMoveOptions, parseStop } from './controls.ts'
import { DeskFeed } from './desk.ts'
import { SeriesRegistry } from './series.ts'
import { follow, messageOf, queue } from './streams.ts'
import type { BarPage, BarStreamEvent, DeskSnapshot, MoveOptions, StopInput, WatchRow } from './types.ts'
import { WatchFeed } from './watch.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The trading desk's browser Remote. */
    tradingGateway: TradingGateway
  }
}

/** Gateway configuration. */
export interface Config {
  /** Watchlist symbols, in display order; edited from the panel through Settings. */
  watchlist: Volatile<string[]>
  /** Bars per history page and per backfill. */
  historyBars: number
  /** Interval of account re-reads, milliseconds. */
  refreshMs: number
  /** Interval of daily/weekly candle and watchlist reference re-reads, and of load retries, milliseconds. */
  slowRefreshMs: number
  /** Recently closed orders the desk snapshot keeps (newest first), for the panel's "already filled" and replace-follow lines. */
  closedOrdersKept: number
}

/** Validated configuration schema. */
export const Config = z.object({
  watchlist: z.array(z.string()).default([]).volatile(),
  historyBars: z.natural().min(50).max(10_000).default(500),
  refreshMs: z.number().min(1_000).default(15_000),
  slowRefreshMs: z.number().min(5_000).default(60_000),
  closedOrdersKept: z.natural().min(1).max(1_000).default(50),
})

/** Backlog of bar events kept for a slow client before it is replaced by the series' `history` and stale or fresh mark. */
const BAR_BACKLOG = 500

/** The persisted Halt reason of a Halt run from the Trading panel. */
export const PANEL_HALT_REASON = 'halted from the Trading panel'

/** Session events that change the journal or the broker's orders: proposals, decisions, submissions, and fills. */
const DESK_EVENTS: ReadonlySet<string> = new Set(['trading/proposal', 'trading/order', 'trading/fill', 'approval/decided'])

const invalid = (reason: string): RemoteError => new RemoteError('trading/invalid', reason, { reason })

/**
 * Run a venue call, turning a {@link VenueError} into a `trading/venue` Remote error that keeps its code.
 * @param run - the call.
 * @returns its result.
 */
async function venueCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof VenueError) throw new RemoteError('trading/venue', error.message, { code: error.code })
    throw error
  }
}

/** The trading Remote service. */
export default class TradingGateway extends TypertRemoteService {
  static inject = ['tradingVenue', 'typert']
  static Config = Config

  private readonly series: SeriesRegistry
  private readonly desk: DeskFeed
  private readonly watch: WatchFeed
  /** Aborted on dispose (HMR or the entry disabled), ending every open stream though its client never aborted. */
  private readonly lifetime = new AbortController()

  /**
   * Register the Remote, its shared bar series, the account feed, and the watchlist feed.
   * @param ctx - plugin context.
   * @param config - watchlist and refresh settings.
   */
  constructor(ctx: Context, protected readonly config: Config) {
    super(ctx, 'tradingGateway', { namespace: 'trading' })
    const warn = (message: string): void => { ctx.logger.warn(`trading-gateway: ${message}`) }
    this.series = new SeriesRegistry({
      venue: ctx.tradingVenue, historyBars: config.historyBars, slowRefreshMs: config.slowRefreshMs, warn,
    })
    this.desk = new DeskFeed({
      venue: ctx.tradingVenue, refreshMs: config.refreshMs, now: Date.now, warn, closedOrdersKept: config.closedOrdersKept,
      journal: async () => (await ctx.get('tradingExecutor')?.journal()) ?? [],
      actions: async () => (await ctx.get('tradingExecutor')?.userActions()) ?? [],
      protection: () => {
        const terms = ctx.get('tradingExecutor')?.protectionTerms()
        return terms === undefined ? undefined : { ...terms, cryptoReplace: ctx.tradingVenue.replaceSupported('crypto') }
      },
    })
    this.watch = new WatchFeed({ venue: ctx.tradingVenue, symbols: () => config.watchlist.get(), refreshMs: config.slowRefreshMs, warn })
    ctx.on('trading/venue-status', () => { this.desk.invalidate() })
    // The executor records the notice's user action before it emits, so this re-read includes it.
    ctx.on('trading/protective-notice', () => { this.desk.invalidate() })
    ctx.on('session/event', (_session, event) => { if (DESK_EVENTS.has((tradingEventOf(event) ?? event).type)) this.desk.invalidate() })
    ctx.on('loader/volatile-update', (paths) => { if (paths.some(path => path[0] === 'watchlist')) this.watch.sync() })
    ctx.effect(() => () => {
      this.lifetime.abort()
      this.series.close(); this.desk.close(); this.watch.close()
    }, 'trading-gateway: feeds')
  }

  /**
   * Read one page of bar history.
   * @param symbol - instrument as typed.
   * @param timeframe - candle length.
   * @param before - page ends before this time, UTC epoch milliseconds; the latest page when omitted.
   * @returns the page, oldest first.
   */
  @Remote
  async bars(symbol: string, timeframe: Timeframe, before?: number): Promise<BarPage> {
    const instrument = this.symbolOf(symbol)
    this.timeframeOf(timeframe)
    if (before !== undefined && !Number.isFinite(before)) throw invalid('before must be a time in milliseconds')
    const limit = this.config.historyBars
    const bars = await venueCall(() => this.ctx.tradingVenue.bars(instrument, timeframe, {
      ...before === undefined ? {} : { end: before - 1 }, limit,
    }))
    return { bars, complete: bars.length < limit }
  }

  /**
   * Follow one chart's bars: history, then live candles, stale and fresh marks, and backfills.
   * @param symbol - instrument as typed.
   * @param timeframe - candle length.
   * @param signal - client cancellation.
   * @returns the bar events.
   */
  @Remote({ mode: 'stream' })
  async *streamBars(symbol: string, timeframe: Timeframe, signal: AbortSignal): AsyncIterable<BarStreamEvent> {
    const instrument = this.symbolOf(symbol)
    this.timeframeOf(timeframe)
    // The series delivers its history synchronously to a listener that attaches after it loaded; hold those events
    // until the queue starts taking them, so the overflow can read the attached series' snapshot.
    const early: BarStreamEvent[] = []
    let forward = (event: BarStreamEvent): void => { early.push(event) }
    const handle = this.series.attach(instrument, timeframe, (event) => { forward(event) })
    yield* queue<BarStreamEvent>((push) => {
      for (const event of early) push(event)
      forward = push
      return handle.detach
    }, BAR_BACKLOG, handle.snapshot, this.untilDisposed(signal))
  }

  /**
   * Follow the account, positions, open orders, today's journal, and today's user actions.
   * @param signal - client cancellation.
   * @returns the latest snapshot after each change.
   */
  @Remote({ mode: 'stream' })
  async *streamAccount(signal: AbortSignal): AsyncIterable<DeskSnapshot> {
    yield* follow(listener => this.desk.subscribe(listener), () => this.desk.current(), this.untilDisposed(signal))
  }

  /**
   * Follow the watchlist rows.
   * @param signal - client cancellation.
   * @returns the rows after each change.
   */
  @Remote({ mode: 'stream' })
  async *streamWatchlist(signal: AbortSignal): AsyncIterable<WatchRow[]> {
    yield* follow(listener => this.watch.subscribe(listener), () => this.watch.rows(), this.untilDisposed(signal))
  }

  /**
   * Halt trading from the panel through the venue's Halt: agent orders are denied and the broker suspends trading until
   * the user resumes.
   * @returns when the desk is halted.
   */
  @Remote
  async halt(): Promise<void> {
    await this.userAction(() => ({ kind: 'halt' }), () => venueCall(() => this.ctx.tradingVenue.halt(PANEL_HALT_REASON)), () => ({}))
  }

  /**
   * Resume trading after the user's Halt through the venue's Resume; a later Halt wins.
   * @returns when the broker and the saved Halt agree.
   */
  @Remote
  async resume(): Promise<void> {
    await this.userAction(() => ({ kind: 'resume' }), () => venueCall(() => this.ctx.tradingVenue.resume()), () => ({}))
  }

  /**
   * Cancel every open order and close every position through the venue's flatten, after the user confirmed in the
   * panel; runs while halted.
   * @returns how many closing orders were sent.
   */
  @Remote
  async flatten(): Promise<number> {
    const orders = await this.userAction(() => ({ kind: 'flatten' }),
      () => this.locked(() => venueCall(() => this.ctx.tradingVenue.flatten())), sent => ({ orders: sent.length }))
    return orders.length
  }

  /**
   * Close one position at market through the venue's Close, after the user confirmed in the panel; runs while halted.
   * @param symbol - instrument as typed.
   * @returns when the closing order was accepted.
   */
  @Remote
  async closePosition(symbol: string): Promise<void> {
    // The record names the canonical ticker once the symbol parses, and the symbol as typed when it does not.
    let ticker = symbol
    await this.userAction(() => ({ kind: 'close', ticker }), () => {
      const instrument = this.symbolOf(symbol)
      ticker = instrument.ticker
      return this.locked(() => venueCall(() => this.ctx.tradingVenue.closePosition(instrument)))
    }, order => ({ orderId: order.id }))
  }

  /**
   * Cancel one open order from the panel; refused while halted, when only Close and Cancel all & flatten run.
   * @param orderId - broker order id.
   * @returns when the broker accepted the cancellation.
   */
  @Remote
  async cancelOrder(orderId: string): Promise<void> {
    const empty = orderId.trim() === ''
    const id = brandString<BrokerOrderId>(orderId)
    await this.userAction(() => (empty ? { kind: 'cancel' } : { kind: 'cancel', orderId: id }), async () => {
      if (empty) throw invalid('orderId must not be empty')
      if (this.ctx.tradingVenue.status() === 'halted') {
        throw new RemoteError('trading/venue', 'trading is halted; only Close and Cancel all & flatten run while halted',
          { code: 'halted' })
      }
      await this.locked(() => venueCall(() => this.ctx.tradingVenue.cancelOrder(id)))
    }, () => ({}))
  }

  /**
   * Add a stop to a held long position after the user confirmed it: a fixed trigger or (stocks) a trailing distance.
   * @param symbol - instrument as typed.
   * @param stop - quantity and trigger or trail.
   * @returns the executor's outcome as it reported it; refusals are values, not errors.
   */
  @Remote
  async addStop(symbol: string, stop: StopInput): Promise<ProtectiveOutcome> {
    const instrument = this.symbolOf(symbol)
    const input = parseStop(stop)
    return this.protect('trigger' in input
      ? { kind: 'add-stop', symbol: instrument, qty: input.qty, stopPrice: input.trigger }
      : { kind: 'add-trail', symbol: instrument, qty: input.qty, trail: input.trail })
  }

  /**
   * Move a stop, trail, or take-profit by Alpaca's atomic replace after the user confirmed it; a stop moves down only with
   * `lower`, and a crypto stop without replace support changes only with `briefGap`.
   * @param orderId - broker order id.
   * @param change - the new stop price, limit price, or trail.
   * @param options - `lower` and `briefGap`; both false when omitted.
   * @returns the executor's outcome as it reported it.
   */
  @Remote
  async moveOrder(orderId: string, change: MoveChange, options?: MoveOptions): Promise<ProtectiveOutcome> {
    const id = this.orderIdOf(orderId)
    const parsed = parseMove(change)
    const flags = parseMoveOptions(options)
    return this.protect({ kind: 'move', orderId: id, change: parsed, ...flags })
  }

  /**
   * Move a stop to the position's average entry after the user confirmed it.
   * @param orderId - broker order id of the stop.
   * @returns the executor's outcome as it reported it.
   */
  @Remote
  async breakEven(orderId: string): Promise<ProtectiveOutcome> {
    return this.protect({ kind: 'break-even', orderId: this.orderIdOf(orderId) })
  }

  /**
   * Read a fresh quote, for the confirm dialogs' crossed-trigger check.
   * @param symbol - instrument as typed.
   * @returns the latest bid and ask.
   */
  @Remote
  async quote(symbol: string): Promise<Quote> {
    const instrument = this.symbolOf(symbol)
    return venueCall(() => this.ctx.tradingVenue.latestQuote(instrument))
  }

  /**
   * Pass one validated protective change to the executor, which owns the account lock, the checks, the venue call, and the
   * user-action record; the desk re-reads afterwards.
   * @param request - the validated change.
   * @returns the executor's outcome, or `unavailable` when it is not composed.
   */
  private async protect(request: ProtectiveRequest): Promise<ProtectiveOutcome> {
    const executor = this.ctx.get('tradingExecutor')
    try {
      if (executor === undefined) {
        return { kind: 'refused', code: 'unavailable', message: 'the trading executor is not running', params: {} }
      }
      return await executor.protect(request)
    } finally {
      this.desk.invalidate()
    }
  }

  /**
   * Run a control's venue calls under the executor's account lock, so Close, Cancel, and Cancel all & flatten never
   * interleave with an agent submission or a protective change's cancel-then-place; directly when no executor is composed.
   * @param run - the venue calls.
   * @returns their result.
   */
  private locked<T>(run: () => Promise<T>): Promise<T> {
    const executor = this.ctx.get('tradingExecutor')
    return executor === undefined ? run() : executor.withLock(run)
  }

  /**
   * Run one user control and record it in the trading journal with source `user`, whether it succeeded or failed. The
   * record never counts toward the daily order limit and never produces an agent fill notice (it is not a proposal). A
   * journal write failure is logged and does not change the control's outcome.
   * @param base - the control and its target, read when the record is written.
   * @param run - the argument check and the venue call; an argument the desk refuses is recorded as a failure too.
   * @param detail - fields recorded from a successful result.
   * @returns the venue call's result.
   */
  private async userAction<T>(base: () => Omit<UserActionInput, 'outcome'>, run: () => Promise<T>,
    detail: (result: T) => Partial<UserActionInput>): Promise<T> {
    const record = async (input: UserActionInput): Promise<void> => {
      try {
        await this.ctx.get('tradingExecutor')?.recordUserAction(input)
      } catch (error) {
        this.ctx.logger.warn(`trading-gateway: could not journal a user action: ${messageOf(error)}`)
      }
    }
    try {
      const result = await run()
      await record({ ...base(), ...detail(result), outcome: 'done' })
      return result
    } catch (error) {
      await record({ ...base(), outcome: 'failed', note: messageOf(error) })
      throw error
    } finally {
      this.desk.invalidate()
    }
  }

  /**
   * A stream's end signal: the client's cancellation or the gateway's dispose, whichever comes first.
   * @param signal - client cancellation.
   * @returns the combined signal.
   */
  private untilDisposed(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, this.lifetime.signal])
  }

  private orderIdOf(text: unknown): BrokerOrderId {
    if (typeof text !== 'string' || text.trim() === '') throw invalid('orderId must not be empty')
    return brandString<BrokerOrderId>(text)
  }

  private symbolOf(text: string): TradingSymbol {
    try {
      return parseSymbol(text)
    } catch (error) {
      throw invalid(messageOf(error))
    }
  }

  private timeframeOf(value: string): void {
    if (!isTimeframe(value)) throw invalid('timeframe must be one of 1m, 5m, 15m, 1h, 4h, 1D, 1W')
  }
}
