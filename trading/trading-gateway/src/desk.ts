/**
 * The account stream behind the panel's account bar and bottom tabs: one shared read of the account, positions, open
 * orders, today's journal, and today's user actions, refreshed on order updates, venue status changes, trading session
 * events, and a timer, while at least one client listens. A failed journal read shows an empty journal and is logged once
 * per outage; it never hides the broker's account, positions, or orders. Each read also looks up the final state of orders
 * that left the open orders, reads the broker facts of newly held symbols once, and reads the protective settings.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/desk
 */
import { type Asset, type BrokerOrderId, deskOrderOf, type DeskOrder, type TradingSymbol } from '@deepseek-ai/dsh-experimental-trading'
import type { TradingVenueGateway } from '@deepseek-ai/dsh-experimental-trading-venue'
import type { JournalEntry, UserActionEntry } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { messageOf } from './streams.ts'
import type { DeskProtection, DeskSnapshot, DeskTrade } from './types.ts'

/** Desk feed collaborators. */
export interface DeskOptions {
  readonly venue: TradingVenueGateway
  /** Today's journal entries; the executor's journal when it is composed. */
  readonly journal: () => Promise<JournalEntry[]>
  /** Today's recorded user actions; the executor's when it is composed. */
  readonly actions: () => Promise<UserActionEntry[]>
  readonly refreshMs: number
  readonly now: () => number
  readonly warn: (message: string) => void
  /** Protective settings and the crypto-replace capability, read at every snapshot. */
  readonly protection: () => DeskProtection | undefined
  /** How many recently closed orders the snapshot keeps. */
  readonly closedOrdersKept: number
}

/**
 * A journal entry without its client order id.
 * @param entry - the journal entry.
 * @returns the entry as the desk shows it.
 */
function tradeOf(entry: JournalEntry): DeskTrade {
  const { clientOrderId: _clientOrderId, ...trade } = entry
  return trade
}

type DeskFields = Pick<DeskSnapshot, 'positions' | 'orders' | 'trades' | 'actions'> & Partial<Pick<DeskSnapshot, 'account' | 'error'>>

/** Shared, coalescing account reads. */
export class DeskFeed {
  private snapshot: DeskSnapshot
  private readonly listeners = new Set<() => void>()
  private running: Promise<void> | undefined
  private again = false
  private stopUpdates: (() => void) | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  /** Journal reads whose last attempt failed; a read warns when it starts failing, not on every failed read. */
  private readonly failing = new Set<string>()
  /** The broker ids of the last successful read's open orders, to find the ones that left. */
  private lastOpen: ReadonlySet<BrokerOrderId> = new Set()
  /** Final states of orders that left the open orders, newest first. */
  private closed: DeskOrder[] = []
  /** Broker facts of every symbol held since the feed started, by ticker; read once per symbol. */
  private readonly assets = new Map<string, Asset>()

  /** @param options - venue, journal and user-action readers, refresh interval, clock, and warning sink. */
  constructor(private readonly options: DeskOptions) {
    this.snapshot = this.base({ positions: [], orders: [], trades: [], actions: [] })
  }

  /**
   * Read the latest snapshot without starting a read.
   * @returns the latest snapshot.
   */
  current(): DeskSnapshot { return this.snapshot }

  /**
   * Listen for new snapshots; the first listener starts the feed and the last one stops it.
   * @param listener - called after each new snapshot.
   * @returns the disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.start()
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return
      this.stop()
    }
  }

  /** Re-read now, or once more after the read in progress; does nothing without listeners. */
  invalidate(): void {
    if (this.listeners.size === 0) return
    if (this.running !== undefined) {
      this.again = true
      return
    }
    this.running = this.refresh().finally(() => {
      this.running = undefined
      if (this.again) {
        this.again = false
        this.invalidate()
      }
    })
  }

  /** Stop and drop every listener; used on dispose. */
  close(): void {
    this.listeners.clear()
    this.stop()
  }

  private start(): void {
    this.stopUpdates = this.options.venue.subscribeOrderUpdates(() => { this.invalidate() })
    this.timer = setInterval(() => { this.invalidate() }, this.options.refreshMs)
    this.timer.unref()
    this.invalidate()
  }

  private stop(): void {
    this.stopUpdates?.()
    this.stopUpdates = undefined
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
  }

  private async refresh(): Promise<void> {
    this.snapshot = await this.read()
    for (const listener of [...this.listeners]) listener()
  }

  private base(fields: DeskFields): DeskSnapshot {
    const venue = this.options.venue
    const protection = this.options.protection()
    return {
      mode: venue.mode(), status: venue.status(), statusReason: venue.statusReason(), feed: venue.feed(), usage: venue.marketUsage(),
      ...fields, ...protection === undefined ? {} : { protection }, assets: Object.fromEntries(this.assets), closed: this.closed,
      at: this.options.now(),
    }
  }

  private async read(): Promise<DeskSnapshot> {
    const venue = this.options.venue
    const [broker, trades, actions] = await Promise.all([
      Promise.all([venue.account(), venue.positions(), venue.openOrders()]).then(
        ([account, positions, orders]) => ({ account, positions, orders }),
        (error: unknown) => ({ error: messageOf(error) }),
      ),
      this.journalRead('journal', this.options.journal).then(entries => entries.map(tradeOf)),
      this.journalRead('user actions', this.options.actions),
    ])
    if ('error' in broker) return this.base({ positions: [], orders: [], trades, actions, error: broker.error })
    const { account, positions, orders } = broker
    await this.followClosed(orders.map(order => order.id))
    await this.readAssets(positions.map(position => position.symbol))
    const dayPl = account.equity - account.lastEquity
    return this.base({
      account: {
        equity: account.equity, cash: account.cash, buyingPower: account.buyingPower, lastEquity: account.lastEquity, dayPl,
        dayPlPct: account.lastEquity > 0 ? dayPl / account.lastEquity * 100 : 0, tradingBlocked: account.tradingBlocked,
      },
      positions, orders: orders.map(deskOrderOf), trades, actions,
    })
  }

  /**
   * Look up the final state of every order that left the open orders since the last successful read; one the broker
   * cannot find, still lists as open, or fails to look up (logged) is left out.
   * @param open - broker ids of the open orders just read.
   */
  private async followClosed(open: readonly BrokerOrderId[]): Promise<void> {
    const listed = new Set(open)
    const vanished = [...this.lastOpen].filter(id => !listed.has(id))
    this.lastOpen = listed
    for (const id of vanished) {
      const final = await this.options.venue.orderById(id).catch((error: unknown) => {
        this.options.warn(`desk could not read closed order ${id}: ${messageOf(error)}`)
        return undefined
      })
      if (final === undefined || final.status === 'open') continue
      this.closed = [deskOrderOf(final), ...this.closed].slice(0, this.options.closedOrdersKept)
    }
  }

  /**
   * Read the broker facts of each held symbol not read yet; a failed read is logged and retried on the next read.
   * @param symbols - the held symbols.
   */
  private async readAssets(symbols: readonly TradingSymbol[]): Promise<void> {
    for (const symbol of symbols) {
      if (this.assets.has(symbol.ticker)) continue
      try {
        this.assets.set(symbol.ticker, await this.options.venue.asset(symbol))
      } catch (error) {
        this.options.warn(`desk could not read the asset ${symbol.ticker}: ${messageOf(error)}`)
      }
    }
  }

  private async journalRead<T>(what: string, read: () => Promise<T[]>): Promise<T[]> {
    try {
      const entries = await read()
      this.failing.delete(what)
      return entries
    } catch (error) {
      if (!this.failing.has(what)) this.options.warn(`desk ${what} read failed: ${messageOf(error)}`)
      this.failing.add(what)
      return []
    }
  }
}
