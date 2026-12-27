import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import type { JournalEntry } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DeskFeed, type DeskOptions } from '../src/desk.ts'
import { FakeVenue, openOrder } from './fake-venue.ts'

let ctx: Context
let venue: FakeVenue
let warnings: string[]
beforeEach(() => { ctx = new Context(); venue = new FakeVenue(ctx); warnings = [] })
afterEach(async () => { await ctx.fiber.dispose() })

const warn = (message: string): void => { warnings.push(message) }
/** Resolves after every pending promise callback has run. */
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })
/**
 * Desk options with an empty journal, no user actions, no protection terms, and 50 closed orders kept.
 * @param overrides - the options a case sets.
 * @returns the options.
 */
const options = (overrides: Partial<DeskOptions> = {}): DeskOptions => ({
  venue, journal: async () => [], actions: async () => [], refreshMs: 1_000, now: () => 7, warn,
  protection: () => undefined, closedOrdersKept: 50, ...overrides,
})
const feed = (journal = async () => []) => new DeskFeed(options({ journal, refreshMs: 30 }))

describe('DeskFeed', () => {
  it('reads the account, positions, orders, and journal when the first listener subscribes', async () => {
    venue.accountState = { equity: 100_212.4, cash: 50_000, lastEquity: 100_000, buyingPower: 61_402.55, tradingBlocked: false }
    const desk = feed()
    const seen: number[] = []
    const off = desk.subscribe(() => { seen.push(desk.current().at) })
    await vi.waitFor(() => { expect(seen.length).toBeGreaterThan(0) })
    expect(desk.current()).toEqual({
      mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 0 },
      account: { equity: 100_212.4, cash: 50_000, buyingPower: 61_402.55, lastEquity: 100_000, dayPl: expect.closeTo(212.4, 6) as number,
        dayPlPct: expect.closeTo(0.2124, 6) as number, tradingBlocked: false },
      positions: [], orders: [], trades: [], actions: [], assets: {}, closed: [], at: 7,
    })
    off()
  })

  it('re-reads on order updates and on its timer, coalescing overlapping refreshes, and stops when the last listener leaves', async () => {
    const desk = feed()
    let reads = 0
    venue.onAccountRead = () => { reads++ }
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(reads).toBe(1) })
    venue.emitOrder({ kind: 'gap', reason: 'x' })
    desk.invalidate(); desk.invalidate()
    await vi.waitFor(() => { expect(reads).toBeGreaterThanOrEqual(2) })
    await vi.waitFor(() => { expect(reads).toBeGreaterThanOrEqual(4) })
    off()
    const after = reads
    desk.invalidate()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(reads).toBe(after)
    expect(venue.orderListenerCount).toBe(0)
  })

  it('reports why the account could not be read and still shows status, journal, and usage', async () => {
    venue.accountFailure = new VenueError('Alpaca keys not configured — add them in Settings → Trading', 'unconfigured')
    venue.current = 'unconfigured'
    venue.reason = 'Alpaca keys not configured — add them in Settings → Trading'
    const desk = feed(async () => { throw new Error('journal closed') })
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().error).toBe('Alpaca keys not configured — add them in Settings → Trading') })
    expect(desk.current()).toMatchObject({ status: 'unconfigured', positions: [], orders: [], trades: [] })
    expect(desk.current()).not.toHaveProperty('account')
    expect(warnings).toContain('desk journal read failed: journal closed')
    off()
    desk.close()
  })

  it('shares one read between listeners and shows a zero day change percent without a previous close', async () => {
    venue.accountState = { equity: 5, cash: 5, lastEquity: 0, buyingPower: 5, tradingBlocked: true }
    const desk = new DeskFeed(options())
    let reads = 0
    venue.onAccountRead = () => { reads++ }
    const first = desk.subscribe(() => {})
    const second = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().account).toMatchObject({ dayPl: 5, dayPlPct: 0, tradingBlocked: true }) })
    expect(reads).toBe(1)
    first()
    first()
    expect(venue.orderListenerCount).toBe(1)
    second()
    expect(venue.orderListenerCount).toBe(0)
  })

  it('keeps the account, positions, and orders when the journal or the user actions cannot be read', async () => {
    venue.positionsHeld = [{
      symbol: { assetClass: 'equity', ticker: 'AAPL' }, qty: 1, qtyAvailable: 1, avgEntryPrice: 230, currentPrice: 231,
      marketValue: 231, unrealizedPl: 1,
    }]
    const desk = new DeskFeed(options({
      journal: async () => { throw new Error('journal closed') }, actions: async () => { throw new Error('storage gone') },
    }))
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().account).toBeDefined() })
    expect(desk.current()).toMatchObject({ positions: venue.positionsHeld, orders: [], trades: [], actions: [] })
    expect(desk.current()).not.toHaveProperty('error')
    expect(warnings).toEqual(['desk journal read failed: journal closed', 'desk user actions read failed: storage gone'])
    off()
  })

  it('warns once per journal outage, not on every read, and again after a recovery', async () => {
    let failing = true
    let reads = 0
    const journal = async (): Promise<[]> => {
      reads++
      if (failing) throw new Error('journal closed')
      return []
    }
    const desk = new DeskFeed(options({ journal }))
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(reads).toBe(1) })
    desk.invalidate()
    await vi.waitFor(() => { expect(reads).toBe(2) })
    await settled()
    expect(warnings).toEqual(['desk journal read failed: journal closed'])
    failing = false
    desk.invalidate()
    await vi.waitFor(() => { expect(reads).toBe(3) })
    await settled()
    failing = true
    desk.invalidate()
    await vi.waitFor(() => { expect(warnings).toHaveLength(2) })
    off()
  })

  it('shows no account and no error until the first read completes', () => {
    const snapshot = feed().current()
    expect(snapshot).toMatchObject({ positions: [], orders: [], trades: [], actions: [] })
    expect(snapshot).not.toHaveProperty('account')
    expect(snapshot).not.toHaveProperty('error')
  })

  it('shows orders, their bracket legs, and journal entries without client order ids', async () => {
    const order = (id: string, legs?: BrokerOrder[]): BrokerOrder => ({
      id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`client-${id}`),
      symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', type: 'limit', timeInForce: 'day', qty: 1, limitPrice: 200,
      filledQty: 0, status: 'open', ...legs === undefined ? {} : { legs },
    })
    venue.openList = [order('o-1', [order('o-2'), order('o-3')])]
    const entry: JournalEntry = {
      proposalId: brandString<ProposalId>('p-1'), sessionId: brandString<SessionId>('s-1'), source: 'dsh-agent', kind: 'order',
      ticker: 'AAPL', side: 'buy', qty: 1, rationale: 'r', clientOrderId: brandString<ClientOrderId>('client-o-1'),
      orderId: brandString<BrokerOrderId>('o-1'), status: 'submitted', filledQty: 0, day: '2026-10-06', createdAt: 1, updatedAt: 1,
    }
    const desk = new DeskFeed(options({ journal: async () => [entry] }))
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().orders).toHaveLength(1) })
    expect(JSON.stringify(desk.current())).not.toContain('clientOrderId')
    const { clientOrderId: _id, ...trade } = entry
    expect(desk.current()).toMatchObject({ orders: [{ id: 'o-1', legs: [{ id: 'o-2' }, { id: 'o-3' }] }], trades: [trade] })
    off()
  })

  it('keeps the final state of orders that left the open orders, newest first, and the assets of held symbols', async () => {
    const desk = new DeskFeed(options({
      protection: () => ({ stopStartDistance: 0.03, cryptoStopLimitOffset: 0.01, cryptoReplace: false }), closedOrdersKept: 1,
    }))
    venue.positionsHeld = [{ symbol: { assetClass: 'equity', ticker: 'AAPL' }, qty: 2, qtyAvailable: 0, avgEntryPrice: 215,
      currentPrice: 230, marketValue: 460, unrealizedPl: 30 }]
    const stop = { ...openOrder('s-1'), type: 'stop' as const, stopPrice: 221 }
    const target = openOrder('tp-1')
    venue.openList = [stop, target]
    venue.lookup.set(stop.id, { ...stop, status: 'filled', filledQty: 2, filledAvgPrice: 221 })
    venue.lookup.set(target.id, { ...target, status: 'canceled' })
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().orders).toHaveLength(2) })
    venue.openList = [target]
    desk.invalidate()
    await vi.waitFor(() => { expect(desk.current().closed).toHaveLength(1) })
    expect(desk.current().closed[0]).toMatchObject({ id: 's-1', status: 'filled', filledAvgPrice: 221 })
    expect(desk.current().closed[0]).not.toHaveProperty('clientOrderId')
    expect(desk.current().assets.AAPL).toMatchObject({ priceIncrement: 0.01 })
    expect(desk.current().protection).toEqual({ stopStartDistance: 0.03, cryptoStopLimitOffset: 0.01, cryptoReplace: false })
    venue.openList = []
    desk.invalidate()
    await vi.waitFor(() => { expect(desk.current().closed).toMatchObject([{ id: 'tp-1', status: 'canceled' }]) })
    expect(venue.assetReads).toBe(1)
    expect(desk.current()).not.toHaveProperty('error')
    off()
  })

  it('skips a vanished order the broker cannot find, still lists as open, or fails to read, and an asset it cannot read', async () => {
    const desk = new DeskFeed(options())
    venue.positionsHeld = [{ symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, qty: 1, qtyAvailable: 1, avgEntryPrice: 60_000,
      currentPrice: 61_000, marketValue: 61_000, unrealizedPl: 1_000 }]
    venue.assetFailure = new Error('asset endpoint down')
    const [unknown, stillOpen, failing] = [openOrder('u-1'), openOrder('w-1'), openOrder('f-1')]
    venue.openList = [unknown, stillOpen, failing]
    venue.lookup.set(stillOpen.id, stillOpen)
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().orders).toHaveLength(3) })
    expect(desk.current().assets).toEqual({})
    expect(warnings).toEqual(['desk could not read the asset BTC/USD: asset endpoint down'])
    venue.openList = [failing]
    desk.invalidate()
    await vi.waitFor(() => { expect(desk.current().orders).toHaveLength(1) })
    venue.lookupFailure = new Error('lookup down')
    venue.openList = []
    desk.invalidate()
    await vi.waitFor(() => { expect(warnings).toContain('desk could not read closed order f-1: lookup down') })
    expect(desk.current().closed).toEqual([])
    off()
  })

  it('keeps the closed orders through a failed broker read', async () => {
    const desk = new DeskFeed(options())
    const stop = openOrder('s-1')
    venue.openList = [stop]
    venue.lookup.set(stop.id, { ...stop, status: 'expired' })
    const off = desk.subscribe(() => {})
    await vi.waitFor(() => { expect(desk.current().orders).toHaveLength(1) })
    venue.accountFailure = new Error('broker down')
    desk.invalidate()
    await vi.waitFor(() => { expect(desk.current().error).toBe('broker down') })
    venue.accountFailure = undefined
    venue.openList = []
    desk.invalidate()
    await vi.waitFor(() => { expect(desk.current().closed).toMatchObject([{ id: 's-1', status: 'expired' }]) })
    off()
  })
})
