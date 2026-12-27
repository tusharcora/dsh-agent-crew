import { Context } from '@deepseek-ai/cordis'
import type {
  AccountSnapshot, Asset, AssetClass, Bar, BrokerOrder, BrokerOrderId, ClientOrderId, MarketFeed, MarketStreamEvent, MarketUsage,
  OrderStreamEvent, PositionSnapshot, Quote, ReplaceChange, TradingMode, TradingSymbol, VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'
import { describe, expect, expectTypeOf, it } from 'vitest'
import TradingVenueGateway, { VenueError } from '../src/index.ts'

class FakeVenue extends TradingVenueGateway {
  status(): VenueStatus { return 'ready' }
  mode(): TradingMode { return 'paper' }
  statusReason(): string { return '' }
  async account(): Promise<AccountSnapshot> { return { equity: 1, cash: 1, lastEquity: 1, buyingPower: 1, tradingBlocked: false } }
  async positions(): Promise<PositionSnapshot[]> { return [] }
  async openOrders(): Promise<BrokerOrder[]> { return [] }
  async order(): Promise<BrokerOrder | undefined> { return undefined }
  async orderById(): Promise<BrokerOrder | undefined> { return undefined }
  async asset(): Promise<Asset> { throw new VenueError('no assets', 'not-found') }
  async marketOpen(): Promise<boolean> { return true }
  async latestQuote(): Promise<Quote> { return { bid: 1, ask: 1, t: 0 } }
  async bars(): Promise<Bar[]> { return [] }
  async submitOrder(): Promise<BrokerOrder> { throw new VenueError('read-only fake', 'rejected') }
  async replaceOrder(): Promise<BrokerOrder> { throw new VenueError('read-only fake', 'rejected') }
  replaceSupported(assetClass: AssetClass): boolean { return assetClass === 'equity' }
  async cancelOrder(): Promise<void> {}
  async closePosition(): Promise<BrokerOrder> { throw new VenueError('read-only fake', 'rejected') }
  async flatten(): Promise<BrokerOrder[]> { return [] }
  async halt(): Promise<void> {}
  async resume(): Promise<void> {}
  subscribeOrderUpdates(_listener: (event: OrderStreamEvent) => void): () => void { return () => {} }
  private readonly market = new Set<(event: MarketStreamEvent) => void>()
  feed(): MarketFeed { return 'iex' }
  marketUsage(): MarketUsage { return { equity: 0, equityLimit: 30, crypto: this.market.size } }
  subscribeMarket(_symbol: TradingSymbol, listener: (event: MarketStreamEvent) => void): () => void {
    this.market.add(listener)
    return () => { this.market.delete(listener) }
  }
  push(event: MarketStreamEvent): void { for (const listener of this.market) listener(event) }
}

describe('TradingVenueGateway', () => {
  it('registers an implementation at ctx.tradingVenue and removes it on dispose', async () => {
    const ctx = new Context()
    const fiber = await ctx.plugin(FakeVenue)
    expect(ctx.get('tradingVenue')).toBeInstanceOf(FakeVenue)
    await fiber.dispose()
    expect(ctx.get('tradingVenue')).toBeUndefined()
  })

  it('declares the market-data methods every provider implements', () => {
    const ctx = new Context()
    const venue = new FakeVenue(ctx)
    const events: MarketStreamEvent[] = []
    const off = venue.subscribeMarket({ assetClass: 'crypto', ticker: 'BTC/USD' }, (event) => { events.push(event) })
    venue.push({ kind: 'trade', trade: { t: 1, price: 2, size: 3 } })
    expect(venue.marketUsage()).toEqual({ equity: 0, equityLimit: 30, crypto: 1 })
    off()
    venue.push({ kind: 'gap', reason: 'after unsubscribe' })
    expect(events).toEqual([{ kind: 'trade', trade: { t: 1, price: 2, size: 3 } }])
    expect(venue.feed()).toBe('iex')
    expect(venue.marketUsage()).toEqual({ equity: 0, equityLimit: 30, crypto: 0 })
  })

  it('declares replace and its per-asset-class capability', async () => {
    expectTypeOf<TradingVenueGateway['replaceOrder']>().parameters.toEqualTypeOf<[BrokerOrderId, ReplaceChange, ClientOrderId]>()
    expectTypeOf<TradingVenueGateway['replaceOrder']>().returns.toEqualTypeOf<Promise<BrokerOrder>>()
    expectTypeOf<TradingVenueGateway['replaceSupported']>().toEqualTypeOf<(assetClass: AssetClass) => boolean>()
    const venue = new FakeVenue(new Context())
    expect(venue.replaceSupported('equity')).toBe(true)
    expect(venue.replaceSupported('crypto')).toBe(false)
    await expect(venue.replaceOrder()).rejects.toMatchObject({ code: 'rejected' })
  })

  it('declares a lookup by broker order id', async () => {
    expectTypeOf<TradingVenueGateway['orderById']>().parameters.toEqualTypeOf<[BrokerOrderId]>()
    expectTypeOf<TradingVenueGateway['orderById']>().returns.toEqualTypeOf<Promise<BrokerOrder | undefined>>()
    expect(await new FakeVenue(new Context()).orderById()).toBeUndefined()
  })
})

describe('VenueError', () => {
  it('carries a desk code and the broker code', () => {
    const error = new VenueError('insufficient buying power', 'rejected', 40310000)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'VenueError', message: 'insufficient buying power', code: 'rejected', brokerCode: 40310000 })
    expect(new VenueError('down', 'unavailable').brokerCode).toBeUndefined()
  })
})
