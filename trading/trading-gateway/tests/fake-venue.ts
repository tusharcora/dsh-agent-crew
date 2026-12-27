/**
 * In-memory trading venue for gateway tests: bars, account, and order state the test sets directly; market-data and
 * order-stream events delivered on demand; every control call recorded. Only the broker is faked.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type {
  AccountSnapshot, Asset, AssetClass, Bar, BarQuery, BrokerOrder, BrokerOrderId, BrokerOrderRequest, ClientOrderId, MarketFeed,
  MarketStreamEvent, MarketUsage, OrderStreamEvent, PositionSnapshot, Quote, Timeframe, TradingMode, TradingSymbol, VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'
import { TradingVenueGateway, VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'

/**
 * A filled market order the fake broker returns for Close and flatten.
 * @param id - broker order id.
 * @param ticker - instrument ticker.
 * @returns the order.
 */
function closingOrder(id: string, ticker: string): BrokerOrder {
  const symbol: TradingSymbol = ticker.includes('/') ? { assetClass: 'crypto', ticker } : { assetClass: 'equity', ticker }
  return {
    id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`client-${id}`), symbol, side: 'sell',
    type: 'market', timeInForce: 'day', qty: 1, filledQty: 0, status: 'open',
  }
}

/**
 * An open AAPL sell limit the fake broker lists among its open orders.
 * @param id - broker order id; the client order id is `client-<id>`.
 * @returns the order.
 */
export function openOrder(id: string): BrokerOrder {
  return {
    id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`client-${id}`),
    symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', type: 'limit', timeInForce: 'gtc', qty: 2, limitPrice: 240,
    filledQty: 0, status: 'open',
  }
}

type MarketListener = (event: MarketStreamEvent) => void

/** In-memory `ctx.tradingVenue` for the gateway. */
export class FakeVenue extends TradingVenueGateway {
  history: Bar[] = []
  readonly dailyBars = new Map<string, Bar[]>()
  readonly barQueries: BarQuery[] = []
  barsGate: Promise<void> | undefined
  barsFailure: Error | undefined
  isOpen = true
  accountState: AccountSnapshot = { equity: 100_000, cash: 100_000, lastEquity: 100_000, buyingPower: 100_000, tradingBlocked: false }
  accountFailure: Error | undefined
  onAccountRead: (() => void) | undefined
  positionsHeld: PositionSnapshot[] = []
  openList: BrokerOrder[] = []
  current: VenueStatus = 'ready'
  reason = ''
  accountMode: TradingMode = 'paper'
  feedName: MarketFeed = 'iex'
  readonly refusedTickers = new Set<string>()
  /** Stock symbols subscribable at once; a new stock symbol past it is refused. */
  equitySymbolLimit = 30
  readonly haltReasons: string[] = []
  resumeCalls = 0
  readonly closed: string[] = []
  readonly cancelled: BrokerOrderId[] = []
  /** Orders `orderById` finds, open or not, by broker id. */
  readonly lookup = new Map<BrokerOrderId, BrokerOrder>()
  lookupFailure: Error | undefined
  assetFailure: Error | undefined
  assetReads = 0
  /** Whether crypto replace is supported. */
  cryptoReplace = false
  private readonly market = new Map<string, Set<MarketListener>>()
  private readonly orderListeners = new Set<(event: OrderStreamEvent) => void>()

  status(): VenueStatus { return this.current }
  statusReason(): string { return this.reason }
  mode(): TradingMode { return this.accountMode }
  feed(): MarketFeed { return this.feedName }

  async account(): Promise<AccountSnapshot> {
    this.onAccountRead?.()
    if (this.accountFailure !== undefined) throw this.accountFailure
    return this.accountState
  }

  async positions(): Promise<PositionSnapshot[]> {
    if (this.accountFailure !== undefined) throw this.accountFailure
    return this.positionsHeld
  }

  async openOrders(): Promise<BrokerOrder[]> {
    if (this.accountFailure !== undefined) throw this.accountFailure
    return this.openList
  }

  async order(): Promise<BrokerOrder | undefined> { return undefined }

  async orderById(id: BrokerOrderId): Promise<BrokerOrder | undefined> {
    if (this.lookupFailure !== undefined) throw this.lookupFailure
    return this.lookup.get(id)
  }

  async asset(symbol: TradingSymbol): Promise<Asset> {
    this.assetReads += 1
    if (this.assetFailure !== undefined) throw this.assetFailure
    return { symbol, tradable: true, fractionable: true, priceIncrement: 0.01 }
  }

  async marketOpen(): Promise<boolean> { return this.isOpen }

  async latestQuote(): Promise<Quote> { return { bid: 99, ask: 101, t: 0 } }

  async bars(symbol: TradingSymbol, timeframe: Timeframe, query: BarQuery): Promise<Bar[]> {
    this.barQueries.push(query)
    if (this.barsGate !== undefined) await this.barsGate
    if (this.barsFailure !== undefined) throw this.barsFailure
    const daily = timeframe === '1D' ? this.dailyBars.get(symbol.ticker) : undefined
    return daily ?? this.history.slice(-query.limit)
  }

  async submitOrder(_request: BrokerOrderRequest): Promise<BrokerOrder> {
    throw new VenueError('the gateway never submits orders', 'rejected')
  }

  async replaceOrder(): Promise<BrokerOrder> { throw new VenueError('the gateway never replaces orders itself', 'rejected') }

  replaceSupported(assetClass: AssetClass): boolean { return assetClass === 'equity' || this.cryptoReplace }

  async cancelOrder(id: BrokerOrderId): Promise<void> { this.cancelled.push(id) }

  async closePosition(symbol: TradingSymbol): Promise<BrokerOrder> {
    this.closed.push(symbol.ticker)
    return closingOrder('close-1', symbol.ticker)
  }

  async flatten(): Promise<BrokerOrder[]> { return [closingOrder('flat-1', 'AAPL'), closingOrder('flat-2', 'BTC/USD')] }

  async halt(reason: string): Promise<void> {
    this.current = 'halted'
    this.haltReasons.push(reason)
  }

  async resume(): Promise<void> {
    this.resumeCalls += 1
    this.current = 'ready'
  }

  subscribeOrderUpdates(listener: (event: OrderStreamEvent) => void): () => void {
    this.orderListeners.add(listener)
    return () => { this.orderListeners.delete(listener) }
  }

  /**
   * Deliver one order-stream event to every listener.
   * @param event - the event.
   */
  emitOrder(event: OrderStreamEvent): void { for (const listener of [...this.orderListeners]) listener(event) }

  /** @returns order-update listeners registered now. */
  get orderListenerCount(): number { return this.orderListeners.size }

  marketUsage(): MarketUsage {
    let equity = 0
    let crypto = 0
    for (const [ticker, listeners] of this.market) {
      if (listeners.size === 0) continue
      if (ticker.includes('/')) crypto += 1
      else equity += 1
    }
    return { equity, equityLimit: this.equitySymbolLimit, crypto }
  }

  subscribeMarket(symbol: TradingSymbol, listener: MarketListener): () => void {
    if (this.refusedTickers.has(symbol.ticker)) throw new VenueError('limit', 'rejected')
    if (symbol.assetClass === 'equity' && this.marketListeners(symbol.ticker) === 0
      && this.marketUsage().equity >= this.equitySymbolLimit) {
      throw new VenueError(`the stock-symbol limit (${this.equitySymbolLimit}) is reached`, 'rejected')
    }
    let listeners = this.market.get(symbol.ticker)
    if (listeners === undefined) {
      listeners = new Set()
      this.market.set(symbol.ticker, listeners)
    }
    const held = listeners
    held.add(listener)
    return () => { held.delete(listener) }
  }

  /**
   * Deliver one market event to one ticker's listeners.
   * @param ticker - instrument ticker.
   * @param event - the event.
   */
  push(ticker: string, event: MarketStreamEvent): void {
    for (const listener of [...this.market.get(ticker) ?? []]) listener(event)
  }

  /** @param reason - gap reason delivered to every market listener. */
  pushGap(reason: string): void { this.broadcast({ kind: 'gap', reason }) }

  /** @param reason - refusal reason delivered to every market listener. */
  pushRefused(reason: string): void { this.broadcast({ kind: 'refused', reason }) }

  /** @param reason - stop reason delivered to every market listener. */
  pushStopped(reason: string): void { this.broadcast({ kind: 'stopped', reason }) }

  /**
   * Count one ticker's market listeners.
   * @param ticker - instrument ticker.
   * @returns listeners registered now.
   */
  marketListeners(ticker: string): number { return this.market.get(ticker)?.size ?? 0 }

  private broadcast(event: MarketStreamEvent): void {
    for (const listeners of this.market.values()) for (const listener of [...listeners]) listener(event)
  }
}

export default FakeVenue
