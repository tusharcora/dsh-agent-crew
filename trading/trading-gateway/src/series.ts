/**
 * Chart bar series owned by the gateway: REST history, live trades folded into the forming candle, a REST backfill and
 * a stale mark after every stream gap, a stale mark with the broker's reason when it refuses or stops the stream, and
 * REST re-reads instead of folding for daily and weekly candles.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/series
 */
import {
  applyTrade, type Bar, intradayMs, type MarketStreamEvent, type Timeframe, type TradingSymbol,
} from '@deepseek-ai/dsh-experimental-trading'
import type { TradingVenueGateway } from '@deepseek-ai/dsh-experimental-trading-venue'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { messageOf } from './streams.ts'
import type { BarStreamEvent } from './types.ts'

/** Series collaborators and limits. */
export interface SeriesOptions {
  readonly venue: TradingVenueGateway
  /** Bars loaded at start and per backfill. */
  readonly historyBars: number
  /** Interval of daily/weekly re-reads and of load retries, milliseconds. */
  readonly slowRefreshMs: number
  readonly warn: (message: string) => void
}

type Listener = (event: BarStreamEvent) => void

const sameBar = (a: Bar, b: Bar): boolean => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v

/** One symbol and timeframe's bars, shared by every chart showing it. */
export class BarSeries {
  private bars: Bar[] = []
  private loaded = false
  /** Why the last REST read (load or daily/weekly re-read) failed; cleared by the next successful read. */
  private readStale: string | undefined
  /** Why the live stream is not current (gap, refusal, stop); cleared by the next print. */
  private streamStale: string | undefined
  /** The stale reason listeners last received; undefined while fresh. */
  private shown: string | undefined
  private marketOpen = true
  private readonly listeners = new Set<Listener>()
  private release: (() => void) | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private loading = false
  private closed = false

  /**
   * Create a series; {@link BarSeries.start} begins loading.
   * @param symbol - instrument.
   * @param timeframe - candle length.
   * @param options - venue and limits.
   */
  constructor(readonly symbol: TradingSymbol, readonly timeframe: Timeframe, private readonly options: SeriesOptions) {}

  /**
   * Listeners attached now.
   * @returns the listener count.
   */
  get size(): number { return this.listeners.size }

  /**
   * The current bars as a `history` event.
   * @returns a `history` event with a copy of the bars.
   */
  history(): BarStreamEvent {
    return { kind: 'history', bars: [...this.bars], marketOpen: this.marketOpen }
  }

  /**
   * The events that bring a client that missed events up to date: the current history, then the current stale or
   * fresh mark.
   * @returns `history` followed by `stale` or `fresh`.
   */
  snapshot(): readonly BarStreamEvent[] {
    return [this.history(), this.shown === undefined ? { kind: 'fresh' } : { kind: 'stale', reason: this.shown }]
  }

  /**
   * Add a listener. It receives the history at once when it has loaded, then the current stale mark when the series
   * is stale, whether or not history has loaded.
   * @param listener - receives every event.
   * @returns the disposer.
   */
  attach(listener: Listener): () => void {
    this.listeners.add(listener)
    if (this.loaded) listener(this.history())
    if (this.shown !== undefined) listener({ kind: 'stale', reason: this.shown })
    return () => { this.listeners.delete(listener) }
  }

  /** Subscribe live data (intraday) or start the re-read timer (daily, weekly), then load history. */
  start(): void {
    if (intradayMs(this.timeframe) === undefined) {
      this.timer = setInterval(() => { void this.refreshTail() }, this.options.slowRefreshMs)
      this.timer.unref()
    } else {
      try {
        this.release = this.options.venue.subscribeMarket(this.symbol, (event) => { this.onMarket(event) })
      } catch (error) {
        this.streamStale = messageOf(error)
        this.publish()
      }
    }
    void this.load()
  }

  /** Stop live data and timers and drop every listener. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.release?.()
    if (this.timer !== undefined) clearInterval(this.timer)
    if (this.retry !== undefined) clearTimeout(this.retry)
    this.listeners.clear()
  }

  private emit(event: BarStreamEvent): void {
    for (const listener of [...this.listeners]) listener(event)
  }

  /** Send `stale` or `fresh` when the effective reason (a read failure first, else the stream's) changed. */
  private publish(): void {
    const reason = this.readStale ?? this.streamStale
    if (reason === this.shown) return
    this.shown = reason
    this.emit(reason === undefined ? { kind: 'fresh' } : { kind: 'stale', reason })
  }

  private async load(): Promise<void> {
    // One load at a time and at most one scheduled retry, so close() always finds the only pending timer.
    if (this.loading) return
    if (this.retry !== undefined) clearTimeout(this.retry)
    this.retry = undefined
    this.loading = true
    const { venue, historyBars } = this.options
    try {
      const [bars, marketOpen] = await Promise.all([
        venue.bars(this.symbol, this.timeframe, { limit: historyBars }), venue.marketOpen(this.symbol),
      ])
      if (this.closed) return
      this.bars = bars
      this.marketOpen = marketOpen
      this.loaded = true
      this.emit(this.history())
      this.readStale = undefined
      this.publish()
    } catch (error) {
      if (this.closed) return
      this.readStale = messageOf(error)
      this.publish()
      this.retry = setTimeout(() => { void this.load() }, this.options.slowRefreshMs)
      this.retry.unref()
    } finally {
      this.loading = false
    }
  }

  private onMarket(event: MarketStreamEvent): void {
    switch (event.kind) {
      case 'trade': {
        if (!this.loaded) return
        const update = applyTrade(this.bars.at(-1), event.trade, this.timeframe)
        if (update === undefined) return
        if (update.kind === 'new') this.bars = [...this.bars, update.bar].slice(-2 * this.options.historyBars)
        else this.bars = [...this.bars.slice(0, -1), update.bar]
        this.streamStale = undefined
        this.publish()
        this.emit({ kind: 'bar', bar: update.bar })
        return
      }
      case 'quote':
        return
      case 'gap':
        this.streamStale = event.reason
        this.publish()
        void this.backfill()
        return
      case 'refused':
      case 'stopped':
        // No backfill: a 406 retries on its own and its clearing gap backfills; a 405 symbol stays stale until the user
        // changes the list; after a 402/409 stop nothing arrives until the user changes keys, feed, or symbols.
        this.streamStale = event.reason
        this.publish()
        return
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: assertNever(event, 'MarketStreamEvent')
    }
  }

  private async backfill(): Promise<void> {
    // Before the first load succeeds, that load (or its scheduled retry) reads the full history.
    if (!this.loaded) return
    const last = this.bars.at(-1)
    if (last === undefined) {
      await this.load()
      return
    }
    const { historyBars } = this.options
    let fresh: Bar[]
    try {
      fresh = await this.options.venue.bars(this.symbol, this.timeframe, { start: last.t, limit: historyBars })
    } catch (error) {
      this.options.warn(`backfill of ${this.symbol.ticker} ${this.timeframe} failed: ${messageOf(error)}`)
      return
    }
    // A full window means the gap may be longer than one page: reload the latest history instead of leaving a hole.
    if (fresh.length >= historyBars) {
      await this.load()
      return
    }
    // Keep candles folded from prints that arrived during the read and start after the last bar it returned.
    const end = fresh.at(-1)?.t ?? last.t - 1
    this.bars = [...this.bars.filter(bar => bar.t < last.t), ...fresh, ...this.bars.filter(bar => bar.t > end)]
      .slice(-2 * historyBars)
    this.emit(this.history())
  }

  private async refreshTail(): Promise<void> {
    if (!this.loaded) return
    try {
      const tail = await this.options.venue.bars(this.symbol, this.timeframe, { limit: 2 })
      this.readStale = undefined
      this.publish()
      for (const bar of tail) {
        const index = this.bars.findIndex(existing => existing.t === bar.t)
        const held = this.bars[index]
        if (held !== undefined && sameBar(held, bar)) continue
        this.bars = held === undefined ? [...this.bars, bar] : this.bars.map((existing, i) => (i === index ? bar : existing))
        this.emit({ kind: 'bar', bar })
      }
    } catch (error) {
      this.readStale = messageOf(error)
      this.publish()
    }
  }
}

/** Shared series, one per symbol and timeframe, closed after their last listener detaches. */
export class SeriesRegistry {
  private readonly series = new Map<string, BarSeries>()

  /**
   * Create an empty registry.
   * @param options - venue and limits shared by every series.
   */
  constructor(private readonly options: SeriesOptions) {}

  /**
   * Attach a listener to the series of one symbol and timeframe, starting it for the first listener.
   * @param symbol - instrument.
   * @param timeframe - candle length.
   * @param listener - receives every event.
   * @returns the disposer and a reader of the events that bring a client that missed events up to date.
   */
  attach(
    symbol: TradingSymbol, timeframe: Timeframe, listener: Listener,
  ): { detach: () => void; snapshot: () => readonly BarStreamEvent[] } {
    const key = `${symbol.ticker}|${timeframe}`
    let series = this.series.get(key)
    const created = series === undefined
    if (series === undefined) {
      series = new BarSeries(symbol, timeframe, this.options)
      this.series.set(key, series)
    }
    const held = series
    const detachListener = held.attach(listener)
    if (created) held.start()
    let attached = true
    return {
      detach: () => {
        if (!attached) return
        attached = false
        detachListener()
        if (held.size > 0) return
        held.close()
        if (this.series.get(key) === held) this.series.delete(key)
      },
      snapshot: () => held.snapshot(),
    }
  }

  /** Close every series; used on dispose. */
  close(): void {
    for (const series of this.series.values()) series.close()
    this.series.clear()
  }
}
