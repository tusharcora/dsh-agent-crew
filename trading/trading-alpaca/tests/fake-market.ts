/**
 * Local stand-in for Alpaca's market-data WebSocket: the connected/authenticated handshake, trade and quote
 * subscriptions per connection with the server's subscription echo, prints sent to the connections subscribed to their
 * symbol, error frames, and dropped connections.
 */
import type { AddressInfo } from 'node:net'
import { type WebSocket, WebSocketServer } from 'ws'

/** One client message as the fake received it. */
interface Request {
  readonly action: string
  readonly key?: string
  readonly secret?: string
  readonly trades?: string[]
  readonly quotes?: string[]
}

/** A fake market-data server on a loopback port. */
export class FakeMarket {
  url = ''
  /** Answer `auth` with `authenticated` (true) or error 402 (false). */
  authorize = true
  /** Answer this many next `auth` messages with error 406 and close, as Alpaca does while it still counts a dropped connection. */
  refuseConnections = 0
  /** Most symbols one connection may subscribe; a subscribe past it is answered with error 405 and adds nothing. */
  symbolLimit = Number.POSITIVE_INFINITY
  /** Error frames that answer the next subscribe or unsubscribe requests, one each, before any other handling. */
  readonly answerNext: { code: number; msg: string }[] = []
  /** Every client message, in arrival order. */
  readonly messages: Request[] = []
  /** The path of every connection, in order. */
  readonly paths: string[] = []
  private server: WebSocketServer | undefined
  /** The subscribed symbols of each open connection. */
  private readonly tickers = new Map<WebSocket, Set<string>>()
  private last = new Set<string>()
  /** The request path of each open connection. */
  private readonly pathOf = new Map<WebSocket, string>()

  async start(): Promise<void> {
    const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    this.server = server
    server.on('connection', (socket, request) => {
      const path = request.url ?? '/'
      this.paths.push(path)
      this.pathOf.set(socket, path)
      this.last = new Set()
      this.tickers.set(socket, this.last)
      socket.on('close', () => { this.tickers.delete(socket); this.pathOf.delete(socket) })
      send(socket, [{ T: 'success', msg: 'connected' }])
      socket.on('message', (raw) => { this.receive(socket, JSON.parse((raw as Buffer).toString()) as Request) })
    })
    await new Promise<void>((resolve) => { server.once('listening', () => { resolve() }) })
    this.url = `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}`
  }

  private receive(socket: WebSocket, message: Request): void {
    this.messages.push(message)
    if (message.action === 'auth') {
      if (this.refuseConnections > 0) {
        this.refuseConnections--
        send(socket, [{ T: 'error', code: 406, msg: 'connection limit exceeded' }])
        socket.close()
        return
      }
      send(socket, this.authorize ? [{ T: 'success', msg: 'authenticated' }] : [{ T: 'error', code: 402, msg: 'auth failed' }])
      return
    }
    const answer = this.answerNext.shift()
    if (answer !== undefined) {
      send(socket, [{ T: 'error', ...answer }])
      return
    }
    const tickers = this.tickers.get(socket) ?? new Set<string>()
    const adding = (message.trades ?? []).filter(ticker => !tickers.has(ticker))
    if (message.action === 'subscribe' && tickers.size + adding.length > this.symbolLimit) {
      send(socket, [{ T: 'error', code: 405, msg: 'symbol limit exceeded' }])
      return
    }
    for (const ticker of message.trades ?? []) {
      if (message.action === 'subscribe') tickers.add(ticker)
      if (message.action === 'unsubscribe') tickers.delete(ticker)
    }
    const list = [...tickers].sort()
    send(socket, [{ T: 'subscription', trades: list, quotes: list, bars: [] }])
  }

  /**
   * @param path - read the latest open connection on this path instead of the last connection.
   * @returns the tickers that connection is subscribed to, sorted.
   */
  subscribed(path?: string): string[] {
    if (path === undefined) return [...this.last].sort()
    let found: Set<string> | undefined
    for (const [socket, tickers] of this.tickers) if (this.pathOf.get(socket) === path) found = tickers
    return [...found ?? []].sort()
  }

  /** Send one trade print to the connections subscribed to `ticker`. */
  trade(ticker: string, price: number, size: number, t: string): void { this.print(ticker, [{ T: 't', S: ticker, p: price, s: size, t }]) }
  /** Send one quote to the connections subscribed to `ticker`. */
  quote(ticker: string, bid: number, ask: number, t: string): void { this.print(ticker, [{ T: 'q', S: ticker, bp: bid, ap: ask, t }]) }
  /** Broadcast one error frame. */
  error(code: number, msg: string): void { this.broadcast([{ T: 'error', code, msg }]) }
  /** Send `frame` verbatim as a text frame. */
  raw(frame: string): void { for (const socket of this.server?.clients ?? []) socket.send(frame) }
  /** Send `frame` verbatim as a binary frame. */
  binary(frame: string): void { for (const socket of this.server?.clients ?? []) socket.send(Buffer.from(frame)) }
  /** Terminate every connection, as a network drop would. */
  drop(): void { for (const socket of this.server?.clients ?? []) socket.terminate() }
  private broadcast(frame: unknown[]): void { for (const socket of this.server?.clients ?? []) send(socket, frame) }
  private print(ticker: string, frame: unknown[]): void {
    for (const [socket, tickers] of this.tickers) if (tickers.has(ticker)) send(socket, frame)
  }

  async stop(): Promise<void> {
    const server = this.server
    if (server === undefined) return
    for (const socket of server.clients) socket.terminate()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  }
}

function send(socket: WebSocket, frame: unknown[]): void { socket.send(JSON.stringify(frame)) }
