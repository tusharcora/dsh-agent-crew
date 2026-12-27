/**
 * One Alpaca market-data WebSocket: connect, authenticate, keep the wanted tickers subscribed to trades and quotes,
 * decode, reconnect with backoff, and stop. Alpaca serves stocks and crypto on separate sockets; `MarketHub` owns one
 * of these per asset class.
 *
 * @module @deepseek-ai/dsh-experimental-trading-alpaca/market-stream
 */
import type { MarketStreamEvent } from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { mapQuote, mapStreamTrade } from './map.ts'
import { sendAuth } from './stream.ts'
import type { AlpacaKeys, RawRecord } from './types.ts'

/** Construction options. */
export interface MarketDataStreamOptions {
  /** URL of the next connection; read at every connect so a feed change applies on the next one. */
  readonly url: () => string
  /** Waits before reconnect attempts; the last entry repeats. */
  readonly backoffMs: readonly number[]
  /** Resolve the key pair at each connection. */
  readonly keys: () => Promise<AlpacaKeys>
  /**
   * Receives each decoded print or quote and each per-symbol refusal (405) with its ticker, and each gap, connection
   * refusal (406), and stop (402, 409) with `undefined` (every ticker of this socket).
   */
  readonly onEvent: (ticker: string | undefined, event: MarketStreamEvent) => void
  /**
   * Receives failures: one `unavailable` per outage and per 406, `rejected` per symbol a 405 refuses, and `auth` (402)
   * or `rejected` (409) when the socket stops.
   */
  readonly onError: (error: VenueError) => void
}

/** Alpaca's market-data error code for rejected keys. */
const AUTH_FAILED = 402
/** The plan does not include the feed: reconnecting repeats the refusal, so the socket stops. */
const FEED_REFUSED = 409
/** The symbol limit refused one subscribe request: only its symbols are refused; the socket keeps streaming. */
const SYMBOL_LIMIT = 405
/**
 * Error codes Alpaca sends in answer to a subscribe or unsubscribe request (invalid syntax, symbol limit, invalid
 * subscribe action, internal error); each answers the oldest unanswered request.
 */
const REQUEST_ERRORS: ReadonlySet<unknown> = new Set([400, SYMBOL_LIMIT, 410, 500])
/**
 * Another connection still holds the plan's only slot. Alpaca answers this briefly after a dropped connection until it
 * releases the old one, so the socket keeps reconnecting at its longest backoff interval.
 */
const CONNECTION_LIMIT = 406

const GAP_REASON = 'the market-data stream reconnected; prints may have been missed'

/** Readable reason for a feed the plan does not include. */
export const FEED_REFUSED_REASON =
  'Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading'
/** Readable reason while Alpaca still counts an earlier connection. */
export const CONNECTION_LIMIT_REASON = 'Alpaca still counts an earlier market-data connection (406); reconnecting until it is released'
/**
 * Readable reason for one symbol the plan's symbol limit refused.
 * @param ticker - the refused symbol.
 * @returns the reason, naming the symbol.
 */
export function symbolLimitReason(ticker: string): string {
  return `Alpaca refused ${ticker}: the market-data plan's symbol limit is reached (405); remove a symbol or lower equitySymbolLimit`
}
const decoder = new TextDecoder()

/**
 * A reconnecting market-data socket for one asset class. When every wanted symbol is refused by the symbol limit at a
 * reconnect, nothing is subscribed, so no subscription confirmation and no gap follow until a symbol is added.
 */
export class MarketDataStream {
  private socket: WebSocket | undefined
  private wanted = new Set<string>()
  private sent = new Set<string>()
  /** The connection Alpaca authenticated, until it closes or a new connection starts. */
  private authenticatedSocket: WebSocket | undefined
  private awaitingSubscription = false
  private stopped = true
  /** Set when a 402 or 409 stopped the socket; the same symbol set does not connect again until {@link restart}. */
  private halted = false
  private attempt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private listenedBefore = false
  private outage = false
  /** Set by a 406 until the next confirmed subscription: reconnect at the longest backoff interval. */
  private connectionRefused = false
  /** Symbols the plan's symbol limit refused; not re-sent until they leave the wanted set or the socket restarts. */
  private readonly refused = new Set<string>()
  /**
   * The added symbols of each request on this connection that Alpaca has not answered yet, in send order (empty for
   * an unsubscribe). Alpaca answers in order, so a 405 refers to the head.
   */
  private pending: (readonly string[])[] = []
  private readonly lastBackoff: number

  /**
   * @param options - URL, backoff, keys, and callbacks.
   * @throws RangeError when `backoffMs` is empty.
   */
  constructor(private readonly options: MarketDataStreamOptions) {
    if (options.backoffMs.length === 0) throw new RangeError('backoffMs must not be empty')
    this.lastBackoff = options.backoffMs.length - 1
  }

  /**
   * Whether the socket is open or reconnecting; false before the first ticker, after the last, and after a stop.
   * @returns true while running.
   */
  get running(): boolean { return !this.stopped }

  /**
   * Make the subscribed tickers equal `tickers`: connect for the first, subscribe added and unsubscribe removed ones,
   * and close after the last. A symbol the plan's limit refused is not re-sent while it stays wanted; removing it and
   * adding it again retries it. A socket stopped on rejected keys or an excluded feed connects again when `tickers`
   * differs from the set it stopped with; the same set waits for {@link restart}.
   * @param tickers - every ticker some listener wants now.
   */
  set(tickers: ReadonlySet<string>): void {
    const changed = tickers.size !== this.wanted.size || [...tickers].some(ticker => !this.wanted.has(ticker))
    this.wanted = new Set(tickers)
    for (const ticker of [...this.refused]) if (!this.wanted.has(ticker)) this.refused.delete(ticker)
    if (this.wanted.size === 0) {
      this.stop()
      return
    }
    if (this.stopped) {
      if (this.halted && !changed) return
      this.start()
      return
    }
    if (this.authenticatedSocket !== undefined) this.sync(this.authenticatedSocket)
  }

  /**
   * Reconnect now, for a changed feed or new keys. A running socket reports a gap once it has re-subscribed; a stopped
   * socket, including one stopped on rejected keys or an excluded feed, starts again when tickers are still wanted.
   */
  restart(): void {
    this.refused.clear()
    if (this.stopped) {
      if (this.wanted.size > 0) this.start()
      return
    }
    this.clearTimer()
    const socket = this.socket
    this.socket = undefined
    socket?.close()
    this.attempt = 0
    this.connect()
  }

  /** Close the socket and cancel any reconnect; the wanted tickers are kept for {@link restart}. */
  stop(): void {
    this.stopped = true
    this.halted = false
    this.authenticatedSocket = undefined
    this.clearTimer()
    const socket = this.socket
    this.socket = undefined
    socket?.close()
  }

  /**
   * Connect from stopped. After a 402/409 stop the first subscription reports a gap, which supersedes the `stopped`
   * reason; any other start is fresh and reports none.
   */
  private start(): void {
    if (!this.halted) this.listenedBefore = false
    this.halted = false
    this.stopped = false
    this.outage = false
    this.connectionRefused = false
    this.attempt = 0
    this.connect()
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer)
    this.timer = undefined
  }

  private connect(): void {
    const socket = new WebSocket(this.options.url())
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    this.authenticatedSocket = undefined
    this.sent = new Set()
    this.pending = []
    socket.addEventListener('message', (event) => { this.receive(socket, event.data) })
    socket.addEventListener('close', () => {
      if (this.socket !== socket || this.stopped) return
      this.authenticatedSocket = undefined
      if (!this.outage) {
        this.outage = true
        this.options.onError(new VenueError('the market-data stream disconnected; reconnecting', 'unavailable'))
      }
      const step = this.connectionRefused ? this.lastBackoff : Math.min(this.attempt, this.lastBackoff)
      const delay = this.options.backoffMs[step] as number
      this.attempt++
      this.timer = setTimeout(() => { this.timer = undefined; this.connect() }, delay)
      this.timer.unref()
    })
  }

  private sync(socket: WebSocket): void {
    const add = [...this.wanted].filter(ticker => !this.sent.has(ticker) && !this.refused.has(ticker))
    const remove = [...this.sent].filter(ticker => !this.wanted.has(ticker))
    if (add.length > 0) {
      socket.send(JSON.stringify({ action: 'subscribe', trades: add, quotes: add }))
      this.pending.push(add)
    }
    if (remove.length > 0) {
      socket.send(JSON.stringify({ action: 'unsubscribe', trades: remove, quotes: remove }))
      this.pending.push([])
    }
    this.sent = new Set([...this.wanted].filter(ticker => !this.refused.has(ticker)))
  }

  private receive(socket: WebSocket, data: unknown): void {
    let messages: RawRecord[]
    try {
      const parsed: unknown = JSON.parse(typeof data === 'string' ? data : decoder.decode(data as ArrayBuffer))
      const list = Array.isArray(parsed) ? parsed : [parsed]
      if (!list.every(item => typeof item === 'object' && item !== null)) throw new Error('not an object')
      messages = list as RawRecord[]
    } catch (error) {
      this.options.onError(new VenueError(`Alpaca sent a malformed market-data message: ${(error as Error).message}`, 'unavailable'))
      return
    }
    for (const message of messages) {
      if (this.socket !== socket) return
      this.handle(socket, message)
    }
  }

  private handle(socket: WebSocket, message: RawRecord): void {
    switch (message.T) {
      case 'success':
        if (message.msg === 'connected') {
          sendAuth(socket, this.options.keys, (error) => { this.options.onError(error) }, () => this.socket === socket)
        }
        if (message.msg === 'authenticated') {
          this.authenticatedSocket = socket
          this.awaitingSubscription = true
          this.sync(socket)
        }
        return
      case 'subscription':
        this.pending.shift()
        if (!this.awaitingSubscription) return
        this.awaitingSubscription = false
        this.attempt = 0
        this.outage = false
        // After a 406 the gap below supersedes the connection reason, so every listener re-reads and turns fresh.
        this.connectionRefused = false
        if (this.listenedBefore) {
          this.emit(undefined, { kind: 'gap', reason: GAP_REASON })
          // The gap reaches every listener; symbols the plan still refuses were not re-sent, so say so again after it.
          for (const ticker of this.refused) this.emit(ticker, { kind: 'refused', reason: symbolLimitReason(ticker) })
        }
        this.listenedBefore = true
        return
      case 'error':
        this.error(socket, message)
        return
      case 't':
      case 'q':
        this.decode(message)
        return
      default:
        // Alpaca's market-data protocol adds message types (bars, statuses, corrections); the desk reads only these.
        return
    }
  }

  private error(socket: WebSocket, message: RawRecord): void {
    if (message.code === AUTH_FAILED) {
      this.halt(new VenueError('Alpaca rejected the API keys on the market-data stream', 'auth'))
      return
    }
    if (message.code === FEED_REFUSED) {
      this.halt(new VenueError(FEED_REFUSED_REASON, 'rejected'))
      return
    }
    if (message.code === CONNECTION_LIMIT) {
      this.connectionRefused = true
      this.listenedBefore = true
      this.options.onError(new VenueError(CONNECTION_LIMIT_REASON, 'unavailable'))
      this.emit(undefined, { kind: 'refused', reason: CONNECTION_LIMIT_REASON })
      socket.close()
      return
    }
    const answered = REQUEST_ERRORS.has(message.code) ? this.pending.shift() : undefined
    if (message.code === SYMBOL_LIMIT && answered !== undefined) {
      for (const ticker of answered) {
        this.sent.delete(ticker)
        // A symbol removed before the refusal arrived is not refused, so adding it again retries it.
        if (!this.wanted.has(ticker)) continue
        this.refused.add(ticker)
        this.options.onError(new VenueError(symbolLimitReason(ticker), 'rejected'))
        this.emit(ticker, { kind: 'refused', reason: symbolLimitReason(ticker) })
      }
      return
    }
    this.options.onError(new VenueError(`Alpaca market-data error ${String(message.code)}: ${String(message.msg)}`, 'unavailable'))
  }

  /** Stop for an error reconnecting cannot fix: report it, close, and tell every listener why no prints follow. */
  private halt(error: VenueError): void {
    this.options.onError(error)
    this.stop()
    this.halted = true
    this.listenedBefore = true
    this.emit(undefined, { kind: 'stopped', reason: error.message })
  }

  private decode(message: RawRecord): void {
    const ticker = typeof message.S === 'string' ? message.S : undefined
    let event: MarketStreamEvent
    try {
      if (ticker === undefined) throw new VenueError('Alpaca sent a malformed market-data print: S is missing', 'unavailable')
      event = message.T === 't' ? { kind: 'trade', trade: mapStreamTrade(message) } : { kind: 'quote', quote: mapQuote(message) }
    } catch (error) {
      this.options.onError(error as VenueError)
      return
    }
    this.emit(ticker, event)
  }

  /** Deliver one event; a throwing callback is reported instead of escaping the socket handler. */
  private emit(ticker: string | undefined, event: MarketStreamEvent): void {
    try {
      this.options.onEvent(ticker, event)
    } catch (error) {
      this.options.onError(new VenueError((error as Error).message, 'unavailable'))
    }
  }
}
