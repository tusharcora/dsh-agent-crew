/**
 * Watchlist rows: live last price from market-data prints, percent change against the previous daily close, market
 * status, and a stale mark after a stream gap. The symbol list is the gateway's live `watchlist` setting.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/watch
 */
import { type MarketStreamEvent, parseSymbol, type TradingSymbol } from '@deepseek-ai/dsh-experimental-trading'
import type { TradingVenueGateway } from '@deepseek-ai/dsh-experimental-trading-venue'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { messageOf } from './streams.ts'
import type { WatchRow } from './types.ts'

/** Watch feed collaborators. */
export interface WatchOptions {
  readonly venue: TradingVenueGateway
  /** The watchlist in display order, read at every sync. */
  readonly symbols: () => readonly string[]
  /** Interval of previous-close and market-status re-reads, milliseconds. */
  readonly refreshMs: number
  readonly warn: (message: string) => void
}

interface Entry {
  row: WatchRow
  readonly symbol?: TradingSymbol
  previousClose?: number | undefined
  release?: () => void
}

const percent = (last: number, previous: number | undefined): number | undefined =>
  previous === undefined || previous === 0 ? undefined : (last - previous) / previous * 100

/** Shared watchlist rows. */
export class WatchFeed {
  private entries: Entry[] = []
  private readonly listeners = new Set<() => void>()
  private timer: ReturnType<typeof setInterval> | undefined
  private snapshot: WatchRow[] = []

  /** @param options - venue, list reader, refresh interval, warning sink. */
  constructor(private readonly options: WatchOptions) {}

  /**
   * Read the current rows; empty while no listener is subscribed.
   * @returns the current rows in watchlist order.
   */
  rows(): WatchRow[] { return this.snapshot }

  /**
   * Listen for row changes; the first listener subscribes market data and the last one releases it.
   * @param listener - called after each change.
   * @returns the disposer.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    if (this.listeners.size === 1) {
      this.sync()
      this.timer = setInterval(() => { for (const entry of this.entries) void this.reference(entry) }, this.options.refreshMs)
      this.timer.unref()
    }
    return () => {
      if (!this.listeners.delete(listener) || this.listeners.size > 0) return
      this.release()
    }
  }

  /**
   * Re-read the watchlist setting. One row per ticker, at its first position, so spellings of one instrument share a
   * row. Subscribed rows still listed are kept; rows no longer listed are released before new rows subscribe, so a
   * freed stock-symbol slot serves a new row in the same sync; a row whose subscription was refused is retried.
   */
  sync(): void {
    if (this.listeners.size === 0) return
    const wanted: (TradingSymbol | WatchRow)[] = []
    const tickers = new Set<string>()
    for (const text of this.options.symbols()) {
      let symbol: TradingSymbol
      try {
        symbol = parseSymbol(text)
      } catch (error) {
        wanted.push({ symbol: text, stale: false, error: messageOf(error) })
        continue
      }
      if (tickers.has(symbol.ticker)) continue
      tickers.add(symbol.ticker)
      wanted.push(symbol)
    }
    const subscribed = new Map<string, Entry>()
    for (const entry of this.entries) {
      if (entry.release === undefined) continue
      if (tickers.has(entry.row.symbol)) subscribed.set(entry.row.symbol, entry)
      else entry.release()
    }
    this.entries = wanted.map((item) => {
      if (!('ticker' in item)) return { row: item }
      return subscribed.get(item.ticker) ?? this.open(item)
    })
    this.publish()
  }

  /** Release every subscription; used on dispose. */
  close(): void {
    this.listeners.clear()
    this.release()
  }

  private release(): void {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    for (const entry of this.entries) entry.release?.()
    this.entries = []
    this.snapshot = []
  }

  private open(symbol: TradingSymbol): Entry {
    const entry: Entry = { symbol, row: { symbol: symbol.ticker, assetClass: symbol.assetClass, stale: false } }
    try {
      entry.release = this.options.venue.subscribeMarket(symbol, (event) => { this.onMarket(entry, event) })
    } catch (error) {
      entry.row = { ...entry.row, error: messageOf(error) }
      return entry
    }
    void this.reference(entry)
    return entry
  }

  private async reference(entry: Entry): Promise<void> {
    const symbol = entry.symbol
    if (symbol === undefined || entry.row.error !== undefined) return
    try {
      const [daily, marketOpen] = await Promise.all([
        this.options.venue.bars(symbol, '1D', { limit: 2 }), this.options.venue.marketOpen(symbol),
      ])
      const latest = daily.at(-1)
      entry.previousClose = daily.at(-2)?.c
      const last = entry.row.last ?? latest?.c
      const changePct = last === undefined ? undefined : percent(last, entry.previousClose)
      entry.row = {
        ...entry.row, marketOpen, ...last === undefined ? {} : { last }, ...changePct === undefined ? {} : { changePct },
      }
      this.publish()
    } catch (error) {
      this.options.warn(`watchlist reference for ${symbol.ticker} failed: ${messageOf(error)}`)
    }
  }

  private onMarket(entry: Entry, event: MarketStreamEvent): void {
    switch (event.kind) {
      case 'quote':
        return
      case 'gap': {
        // A gap supersedes an earlier 406 reason; a symbol a 405 still refuses gets its `refused` again right after.
        const { reason: _reason, ...row } = entry.row
        entry.row = { ...row, stale: true }
        break
      }
      case 'refused':
      case 'stopped':
        entry.row = { ...entry.row, stale: true, reason: event.reason }
        break
      case 'trade': {
        const changePct = percent(event.trade.price, entry.previousClose)
        const { reason: _reason, ...row } = entry.row
        entry.row = { ...row, last: event.trade.price, stale: false, ...changePct === undefined ? {} : { changePct } }
        break
      }
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: assertNever(event, 'MarketStreamEvent')
    }
    this.publish()
  }

  private publish(): void {
    this.snapshot = this.entries.map(entry => entry.row)
    for (const listener of [...this.listeners]) listener()
  }
}
