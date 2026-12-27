/**
 * Reference-counted market-data subscriptions: one socket per asset class, opened with its first ticker and closed
 * after its last, with the data plan's stock-symbol limit enforced at subscription time.
 *
 * @module @deepseek-ai/dsh-experimental-trading-alpaca/market-hub
 */
import type { AssetClass, MarketStreamEvent, MarketUsage, TradingSymbol } from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'

/** The socket operations the hub drives; `MarketDataStream` implements them. */
export interface MarketSocket {
  /** Whether the socket is open or reconnecting; false before its first ticker, after its last, and after a stop. */
  readonly running: boolean
  /** Make the subscribed tickers equal `tickers`; an empty set closes the socket. */
  set(tickers: ReadonlySet<string>): void
  /** Reconnect now; a stopped socket with wanted tickers starts again. */
  restart(): void
  /** Close for good. */
  stop(): void
}

/** Hub collaborators. */
export interface MarketHubOptions {
  /** Create the socket of one asset class; it reports events with their ticker, or `undefined` for every ticker of the socket. */
  readonly create: (assetClass: AssetClass, onEvent: (ticker: string | undefined, event: MarketStreamEvent) => void) => MarketSocket
  /** Most stock symbols subscribed at once. */
  readonly equityLimit: number
  /** Report a listener failure that has no caller. */
  readonly warn: (message: string) => void
}

type Listener = (event: MarketStreamEvent) => void
interface Entry { readonly assetClass: AssetClass; readonly listeners: Set<Listener> }

/** Market-data fan-out shared by every consumer of the venue. */
export class MarketHub {
  private readonly entries = new Map<string, Entry>()
  private readonly sockets = new Map<AssetClass, MarketSocket>()

  /** @param options - socket factory, stock limit, and warning sink. */
  constructor(private readonly options: MarketHubOptions) {}

  /**
   * Add a listener for one instrument.
   * @param symbol - instrument.
   * @param listener - receives its prints, quotes, and refusals, and every gap and stop of its socket.
   * @returns an idempotent disposer.
   * @throws {@link VenueError} `rejected` when a new stock symbol would pass the limit.
   */
  subscribe(symbol: TradingSymbol, listener: Listener): () => void {
    let entry = this.entries.get(symbol.ticker)
    if (entry === undefined) {
      const limit = this.options.equityLimit
      if (symbol.assetClass === 'equity' && this.count('equity') >= limit) {
        throw new VenueError(`the market-data plan allows ${String(limit)} stock symbol${limit === 1 ? '' : 's'} at once; `
          + `remove one from the watchlist or close a chart before adding ${symbol.ticker}`, 'rejected')
      }
      entry = { assetClass: symbol.assetClass, listeners: new Set() }
      this.entries.set(symbol.ticker, entry)
    }
    const held = entry
    held.listeners.add(listener)
    this.sync(held.assetClass)
    let active = true
    return () => {
      if (!active) return
      active = false
      held.listeners.delete(listener)
      if (held.listeners.size === 0 && this.entries.get(symbol.ticker) === held) this.entries.delete(symbol.ticker)
      this.sync(held.assetClass)
    }
  }

  /**
   * Count the subscribed symbols.
   * @returns subscribed stock and crypto symbol counts and the stock limit.
   */
  usage(): MarketUsage {
    return { equity: this.count('equity'), equityLimit: this.options.equityLimit, crypto: this.count('crypto') }
  }

  /**
   * Reconnect one asset class's socket, for a changed feed.
   * @param assetClass - the socket to reconnect.
   */
  restart(assetClass: AssetClass): void {
    this.sockets.get(assetClass)?.restart()
  }

  /** Start again every socket that stopped, for new keys; running sockets keep their connection. */
  restartStopped(): void {
    for (const socket of this.sockets.values()) if (!socket.running) socket.restart()
  }

  /** Stop every socket and drop every listener; used on dispose. */
  close(): void {
    this.entries.clear()
    for (const socket of this.sockets.values()) socket.stop()
  }

  private count(assetClass: AssetClass): number {
    let count = 0
    for (const entry of this.entries.values()) if (entry.assetClass === assetClass) count++
    return count
  }

  private sync(assetClass: AssetClass): void {
    const tickers = new Set<string>()
    for (const [ticker, entry] of this.entries) if (entry.assetClass === assetClass) tickers.add(ticker)
    this.socketFor(assetClass).set(tickers)
  }

  private socketFor(assetClass: AssetClass): MarketSocket {
    let socket = this.sockets.get(assetClass)
    if (socket === undefined) {
      socket = this.options.create(assetClass, (ticker, event) => { this.dispatch(assetClass, ticker, event) })
      this.sockets.set(assetClass, socket)
    }
    return socket
  }

  /** Deliver one socket event to the listeners of its ticker, or of every ticker of that socket's asset class. */
  private dispatch(assetClass: AssetClass, ticker: string | undefined, event: MarketStreamEvent): void {
    const targets = ticker === undefined ? [...this.entries.values()] : [this.entries.get(ticker)]
    for (const entry of targets) {
      if (entry?.assetClass !== assetClass) continue
      for (const listener of [...entry.listeners]) {
        try {
          listener(event)
        } catch (error) {
          this.options.warn(`a market-data listener failed: ${(error as Error).message}`)
        }
      }
    }
  }
}
