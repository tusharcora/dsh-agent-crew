/** Browser sources fed by the trading Remote's streams: a generic folding source and the per-chart bar source. */
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Bar, Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { BarPage, BarStreamEvent, DeskSnapshot } from '@deepseek-ai/dsh-experimental-trading-gateway/types'

/** A Remote stream handle as the generated client returns it. */
export interface RemoteStreamHandle<T> extends AsyncIterable<T> {
  /** Stop the stream. */
  dispose(): void
}

/**
 * The readable text of a thrown value.
 * @param error - an `Error` or any thrown value.
 * @returns the error's message, or the value as a string.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Longest wait before reopening a stream that keeps ending, milliseconds. */
export const MAX_RETRY_MS = 30_000

/** How a `StreamSource` adjusts its snapshot around a stream's life; every member is optional. */
export interface StreamPolicy<E, S> {
  /** Adjusts the kept snapshot each time a stream opens; identity when it returns the same snapshot. */
  readonly reopen?: (state: S) => S
  /** Marks the kept snapshot when the stream ends or fails on its own while subscribed; identity when it returns the same one. */
  readonly lose?: (state: S) => S
  /** Whether an event shows the stream is delivering again, which resets the reopen backoff; every event does by default. */
  readonly settles?: (event: E) => boolean
}

/**
 * An observable fed by one Remote stream while it has subscribers: it opens with the first subscriber, closes after the
 * last, and reopens when the stream ends or fails while subscribers remain (the gateway ends its streams when it is
 * disposed). Reopens back off from `retryMs`, doubling up to `MAX_RETRY_MS`, until an event settles the stream. The
 * snapshot keeps its identity until an event, an update, a lost stream, or `reopen` changes it.
 */
export class StreamSource<E, S> {
  private value: S
  private readonly listeners = new Set<() => void>()
  private running: { readonly controller: AbortController; readonly handle: RemoteStreamHandle<E> } | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private closed = false
  /** Streams lost in a row since the last settling event. */
  private losses = 0

  /**
   * @param open - opens the Remote stream with a signal that aborts once that stream is over (stopped, ended, or failed);
   *   it may close the source instead, and its handle is then disposed unread.
   * @param initial - snapshot before the first event.
   * @param fold - next snapshot from the current one and an event.
   * @param report - receives a stream failure message.
   * @param retryMs - wait before the first reopen of an ended stream; each further loss in a row doubles it.
   * @param policy - snapshot adjustments on reopen and loss, and which events reset the backoff.
   */
  constructor(
    private readonly open: (signal: AbortSignal) => RemoteStreamHandle<E>,
    initial: S,
    private readonly fold: (state: S, event: E) => S,
    private readonly report: (message: string) => void,
    private readonly retryMs: number,
    private readonly policy: StreamPolicy<E, S> = {},
  ) {
    this.value = initial
  }

  /**
   * Read the snapshot.
   * @returns the current snapshot.
   */
  readonly getSnapshot = (): S => this.value

  /**
   * Listen for changes; the first listener opens the stream and the last one's disposer closes it.
   * @param listener - called after each change.
   * @returns the disposer.
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    if (this.listeners.size === 1) this.start()
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return
      this.stop()
    }
  }

  /**
   * Whether the source may be closed without affecting a subscriber.
   * @returns whether no listener is subscribed.
   */
  idle(): boolean {
    return this.listeners.size === 0
  }

  /**
   * Replace the snapshot and notify.
   * @param change - next snapshot from the current one.
   */
  update(change: (state: S) => S): void {
    this.value = change(this.value)
    this.notify()
  }

  /** Stop for good; used when the plugin unloads. */
  close(): void {
    this.closed = true
    this.listeners.clear()
    this.stop()
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private start(): void {
    // A listener subscribed twice leaves the set's size at 1; the running stream stays the only one.
    if (this.closed || this.running !== undefined) return
    // A reopen scheduled by an earlier stream is superseded by this one.
    clearTimeout(this.retry)
    this.retry = undefined
    this.adjust(this.policy.reopen)
    const controller = new AbortController()
    const handle = this.open(controller.signal)
    // `open` may close the source (its owner is gone); the handle it returned is then released unread.
    if (this.isClosed()) {
      handle.dispose()
      return
    }
    this.running = { controller, handle }
    void (async () => {
      try {
        for await (const event of handle) {
          if (this.policy.settles?.(event) ?? true) this.losses = 0
          this.value = this.fold(this.value, event)
          this.notify()
        }
      } catch (error) {
        if (!controller.signal.aborted) this.report(messageOf(error))
      } finally {
        // Still the running stream: it ended or failed on its own while subscribed, so reopen it after a wait.
        if (this.running?.controller === controller) {
          this.running = undefined
          const wait = Math.min(this.retryMs * 2 ** this.losses, MAX_RETRY_MS)
          this.losses++
          this.retry = setTimeout(() => {
            this.retry = undefined
            this.start()
          }, wait)
          this.adjust(this.policy.lose)
        }
        // The stream is over however it ended; its signal tells `open`'s caller so.
        controller.abort()
      }
    })()
  }

  /** Apply a policy adjustment, notifying only when it changed the snapshot. */
  private adjust(change: ((state: S) => S) | undefined): void {
    const next = change?.(this.value) ?? this.value
    if (next !== this.value) this.update(() => next)
  }

  /** A call, not a field read, so the check after `open` is not narrowed by the guard above it. */
  private isClosed(): boolean {
    return this.closed
  }

  private stop(): void {
    clearTimeout(this.retry)
    this.retry = undefined
    const running = this.running
    this.running = undefined
    running?.controller.abort()
    running?.handle.dispose()
  }
}

/** One chart's bars as the panel shows them. */
export interface BarsState {
  /** Bars, oldest first. */
  readonly bars: readonly Bar[]
  /** Whether the first history arrived. */
  readonly loaded: boolean
  /** Whether the symbol's market was open at the last history. */
  readonly marketOpen: boolean
  /** Why the chart is stale, until fresh data arrives. */
  readonly stale?: string
  /** Set when the bar stream ended or failed on its own; cleared by the next `history` or `fresh`, not by reopening. */
  readonly disconnected?: true
  /** Whether older pages reached the start of history. */
  readonly complete: boolean
  /** Whether an older page is loading. */
  readonly loadingOlder: boolean
  /** Bars added at the front by the last change; the chart shifts its visible range by this many. */
  readonly prepended: number
}

/** A chart before its first history. */
export const EMPTY_BARS: BarsState = { bars: [], loaded: false, marketOpen: true, complete: false, loadingOlder: false, prepended: 0 }

function withoutStale(state: BarsState): BarsState {
  const { stale: _stale, ...rest } = state
  return rest
}

function connected(state: BarsState): BarsState {
  const { disconnected: _disconnected, ...rest } = state
  return rest
}

/**
 * Fold one bar-stream event. A `history` replaces the bars from its first bar on and keeps older pages; `stale` and
 * `fresh` may arrive before or after a `history`. A `history` clears a lost connection; `fresh` clears it and the stale mark.
 * @param state - current bars.
 * @param event - stream event.
 * @returns the next bars.
 */
export function applyBarEvent(state: BarsState, event: BarStreamEvent): BarsState {
  switch (event.kind) {
    case 'history': {
      const first = event.bars[0]?.t ?? Number.POSITIVE_INFINITY
      return {
        ...connected(state), bars: [...state.bars.filter(bar => bar.t < first), ...event.bars], loaded: true,
        marketOpen: event.marketOpen, prepended: 0,
      }
    }
    case 'bar': {
      const index = state.bars.findIndex(bar => bar.t === event.bar.t)
      const bars = index === -1
        ? [...state.bars, event.bar].sort((left, right) => left.t - right.t)
        : state.bars.map((bar, i) => (i === index ? event.bar : bar))
      return { ...state, bars, prepended: 0 }
    }
    case 'stale':
      return state.stale === event.reason ? state : { ...state, stale: event.reason }
    case 'fresh':
      return state.stale === undefined && state.disconnected === undefined ? state : withoutStale(connected(state))
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(event, 'BarStreamEvent')
  }
}

/**
 * Drop the stale mark when a bar stream opens: the gateway re-sends the current mark after its `history`. A lost
 * connection stays marked until that `history` arrives.
 * @param state - bars kept from the previous stream.
 * @returns the bars without `stale`, or `state` itself when it was not stale.
 */
function reopenBars(state: BarsState): BarsState {
  return state.stale === undefined ? state : withoutStale(state)
}

/**
 * Mark the bars disconnected when their stream ends or fails on its own.
 * @param state - bars kept from the lost stream.
 * @returns the marked bars, or `state` itself when already marked.
 */
function loseBars(state: BarsState): BarsState {
  return state.disconnected === true ? state : { ...state, disconnected: true }
}

/** The desk as the panel shows it: the last snapshot, marked while its stream is lost. */
export type DeskView = DeskSnapshot & {
  /** Set when the account stream ended or failed on its own; the next snapshot replaces it. */
  readonly disconnected?: true
}

/**
 * Mark the desk disconnected when its stream ends or fails on its own.
 * @param state - the last snapshot; undefined before the first one.
 * @returns the marked snapshot, `state` itself when already marked, or undefined when there is no snapshot to mark.
 */
export function loseDesk(state: DeskView | undefined): DeskView | undefined {
  return state === undefined || state.disconnected === true ? state : { ...state, disconnected: true }
}

/** One chart's live bars plus older pages on demand. */
export class BarSource {
  private readonly source: StreamSource<BarStreamEvent, BarsState>

  /**
   * @param open - opens `streamBars` for this chart.
   * @param page - reads one page of history before a time.
   * @param report - receives a failure message.
   * @param retryMs - wait before the first reopen of an ended stream; it doubles per loss until a `history` arrives.
   */
  constructor(
    open: (signal: AbortSignal) => RemoteStreamHandle<BarStreamEvent>,
    private readonly page: (before: number) => Promise<BarPage>,
    private readonly report: (message: string) => void,
    retryMs: number,
  ) {
    this.source = new StreamSource(open, EMPTY_BARS, applyBarEvent, report, retryMs,
      { reopen: reopenBars, lose: loseBars, settles: event => event.kind === 'history' })
  }

  /**
   * Read the bars.
   * @returns the current bars.
   */
  readonly getSnapshot = (): BarsState => this.source.getSnapshot()

  /**
   * Listen for changes; the first listener opens the stream and the last one's disposer closes it.
   * @param listener - called after each change.
   * @returns the disposer.
   */
  readonly subscribe = (listener: () => void): (() => void) => this.source.subscribe(listener)

  /**
   * Whether the source may be closed without affecting a subscriber.
   * @returns whether no listener is subscribed.
   */
  idle(): boolean {
    return this.source.idle()
  }

  /**
   * Replace the bars and notify.
   * @param change - next state from the current one.
   */
  update(change: (state: BarsState) => BarsState): void {
    this.source.update(change)
  }

  /**
   * Load the page before the first bar, unless one is loading or history is complete.
   * @returns when the page was merged or the failure reported.
   */
  async loadOlder(): Promise<void> {
    const state = this.getSnapshot()
    const first = state.bars[0]
    if (state.loadingOlder || state.complete || first === undefined) return
    this.update(current => ({ ...current, loadingOlder: true }))
    try {
      const page = await this.page(first.t)
      const older = page.bars.filter(bar => bar.t < first.t)
      this.update(current => ({
        ...current, bars: [...older, ...current.bars], complete: page.complete, loadingOlder: false, prepended: older.length,
      }))
    } catch (error) {
      this.report(messageOf(error))
      this.update(current => ({ ...current, loadingOlder: false }))
    }
  }

  /** Stop for good. */
  close(): void {
    this.source.close()
  }
}

/**
 * The key of one chart's bar source.
 * @param symbol - canonical ticker.
 * @param timeframe - candle length.
 * @returns `<symbol>|<timeframe>`.
 */
export function barKey(symbol: string, timeframe: Timeframe): string {
  return `${symbol}|${timeframe}`
}
