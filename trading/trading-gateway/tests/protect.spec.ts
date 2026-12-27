import { Context } from '@deepseek-ai/cordis'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrderId } from '@deepseek-ai/dsh-experimental-trading'
import type { ProtectiveOutcome, ProtectiveRequest, UserActionId } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TradingGateway, { Config } from '../src/index.ts'
import type { DeskSnapshot } from '../src/types.ts'
import { FakeVenue, openOrder } from './fake-venue.ts'

let ctx: Context
let venue: FakeVenue
let gateway: TradingGateway
let requests: ProtectiveRequest[]
let outcome: ProtectiveOutcome
let terms: { stopStartDistance: number; cryptoStopLimitOffset: number } | undefined
/** What a protective change waits for inside the fake executor's account lock; settled unless a test holds it. */
let held: Promise<void>
/** The order in which locked sections ran. */
let locked: string[]
beforeEach(() => {
  ctx = new Context()
  venue = new FakeVenue(ctx)
  gateway = new TradingGateway(ctx, { ...Config({}), watchlist: { get: () => [] } })
  requests = []
  outcome = { kind: 'applied', orderId: brandString<BrokerOrderId>('o-2') }
  terms = { stopStartDistance: 0.03, cryptoStopLimitOffset: 0.01 }
  held = Promise.resolve()
  locked = []
  // One section at a time, in call order, like the executor's account lock.
  let tail: Promise<unknown> = Promise.resolve()
  const withLock = <T>(section: () => Promise<T>): Promise<T> => {
    const result = tail.then(section)
    tail = result.catch(() => undefined)
    return result
  }
  // Only the members the gateway reads; the executor's own tests cover the protective checks and venue calls.
  ctx.provide('tradingExecutor', { journal: async () => [], userActions: async () => [], recordUserAction: async () => {},
    protectionTerms: () => terms, withLock,
    protect: (request: ProtectiveRequest): Promise<ProtectiveOutcome> => withLock(async () => {
      await held
      locked.push('protect')
      requests.push(request)
      return outcome
    }) } as never)
})
afterEach(async () => { await ctx.fiber.dispose() })

/**
 * Pull the next desk snapshot.
 * @param desk - the account stream.
 * @returns the snapshot.
 */
async function nextSnapshot(desk: AsyncIterator<DeskSnapshot>): Promise<DeskSnapshot> {
  const next = await desk.next()
  if (next.done === true) throw new Error('the account stream ended')
  return next.value
}

/**
 * Pull desk snapshots until one carries the account: the first value is the snapshot before any read.
 * @param desk - the account stream.
 * @returns the first snapshot read from the venue.
 */
async function firstRead(desk: AsyncIterator<DeskSnapshot>): Promise<DeskSnapshot> {
  for (;;) {
    const snapshot = await nextSnapshot(desk)
    if (snapshot.account !== undefined) return snapshot
  }
}

describe('TradingGateway protective controls', () => {
  it('runs Close, Cancel, and Cancel all & flatten under the executor\'s account lock, after an in-flight protective change', async () => {
    const gate = Promise.withResolvers<undefined>()
    held = gate.promise
    const moved = gateway.moveOrder('s-1', { stopPrice: 226 })
    const controls = [
      gateway.closePosition('AAPL').then(() => { locked.push(`close after ${venue.closed.length} close`) }),
      gateway.cancelOrder('o-1').then(() => { locked.push('cancel') }),
      gateway.flatten().then(() => { locked.push('flatten') }),
    ]
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect([venue.closed, venue.cancelled, locked]).toEqual([[], [], []])
    gate.resolve(undefined)
    await Promise.all([moved, ...controls])
    expect(locked).toEqual(['protect', 'close after 1 close', 'cancel', 'flatten'])
    expect([venue.closed, venue.cancelled]).toEqual([['AAPL'], ['o-1']])
  })

  it('passes a parsed add, move, and break-even to the executor and returns its outcome', async () => {
    expect(await gateway.addStop('aapl', { qty: 2, trigger: 221 })).toEqual({ kind: 'applied', orderId: 'o-2' })
    await gateway.addStop('AAPL', { qty: 2, trail: { kind: 'percent', value: 3 } })
    await gateway.moveOrder('o-1', { stopPrice: 226 })
    await gateway.moveOrder('o-1', { stopPrice: 219 }, { lower: true })
    await gateway.moveOrder('o-1', { limitPrice: 240 })
    await gateway.moveOrder('o-1', { trail: { kind: 'price', value: 4 } }, { briefGap: true })
    await gateway.breakEven('o-1')
    expect(requests).toEqual([
      { kind: 'add-stop', symbol: { assetClass: 'equity', ticker: 'AAPL' }, qty: 2, stopPrice: 221 },
      { kind: 'add-trail', symbol: { assetClass: 'equity', ticker: 'AAPL' }, qty: 2, trail: { kind: 'percent', value: 3 } },
      { kind: 'move', orderId: 'o-1', change: { stopPrice: 226 }, lower: false, briefGap: false },
      { kind: 'move', orderId: 'o-1', change: { stopPrice: 219 }, lower: true, briefGap: false },
      { kind: 'move', orderId: 'o-1', change: { limitPrice: 240 }, lower: false, briefGap: false },
      { kind: 'move', orderId: 'o-1', change: { trail: { kind: 'price', value: 4 } }, lower: false, briefGap: true },
      { kind: 'break-even', orderId: 'o-1' },
    ])
  })

  it('returns pending, refused, and uncertain outcomes exactly as the executor reports them', async () => {
    const outcomes: ProtectiveOutcome[] = [
      { kind: 'pending' },
      { kind: 'refused', code: 'change-in-progress', message: 'a change to AAPL is in progress', params: { ticker: 'AAPL' } },
      { kind: 'uncertain', code: 'stop-cancel-unconfirmed', orderId: brandString<BrokerOrderId>('s-1'),
        message: 'Alpaca has not confirmed the cancel of the BTC/USD stop', params: { ticker: 'BTC/USD' } },
    ]
    for (const each of outcomes) {
      outcome = each
      expect(await gateway.moveOrder('s-1', { stopPrice: 60_000 }, { briefGap: true })).toBe(each)
    }
  })

  it('refuses malformed control arguments before the executor', async () => {
    const bad: [() => Promise<unknown>, string][] = [
      [() => gateway.addStop('AAPL', { qty: Number.NaN, trigger: 221 }), 'qty must be a finite number greater than zero'],
      [() => gateway.addStop('AAPL', { qty: 2, trigger: -1 }), 'trigger must be a finite number greater than zero'],
      [() => gateway.addStop('AAPL', { qty: 2, trigger: Number.POSITIVE_INFINITY }), 'trigger must be a finite number greater than zero'],
      [() => gateway.addStop('AAPL', { qty: 2, trail: { kind: 'percent', value: 0 } }), 'trail must be a finite number greater than zero'],
      [() => gateway.addStop('AAPL', { qty: 2, trail: { kind: 'ticks', value: 3 } } as never), 'trail kind must be percent or price'],
      [() => gateway.addStop('AAPL', { qty: 2 } as never), 'give exactly one of trigger or trail'],
      [() => gateway.addStop('AAPL', { qty: 2, trigger: 221, trail: { kind: 'percent', value: 3 } } as never),
        'give exactly one of trigger or trail'],
      [() => gateway.addStop('AAPL', null as never), 'qty must be a finite number greater than zero'],
      [() => gateway.addStop('AAPL', [2, 221] as never), 'qty must be a finite number greater than zero'],
      [() => gateway.addStop('not a symbol', { qty: 2, trigger: 221 }), 'not a symbol'],
      [() => gateway.moveOrder('', { stopPrice: 226 }), 'orderId must not be empty'],
      [() => gateway.moveOrder('  ', { stopPrice: 226 }), 'orderId must not be empty'],
      [() => gateway.breakEven(42 as never), 'orderId must not be empty'],
      [() => gateway.moveOrder('o-1', { stopPrice: '226' } as never), 'give exactly one of stopPrice, limitPrice, or trail'],
      [() => gateway.moveOrder('o-1', {} as never), 'give exactly one of stopPrice, limitPrice, or trail'],
      [() => gateway.moveOrder('o-1', { stopPrice: 226, limitPrice: 240 }), 'give exactly one of stopPrice, limitPrice, or trail'],
      [() => gateway.moveOrder('o-1', { limitPrice: Number.NaN }), 'limitPrice must be a finite number greater than zero'],
      [() => gateway.moveOrder('o-1', { stopPrice: 0 }), 'stopPrice must be a finite number greater than zero'],
      [() => gateway.moveOrder('o-1', { trail: 3 } as never), 'trail must be a finite number greater than zero'],
      [() => gateway.moveOrder('o-1', { stopPrice: 226 }, { lower: 'yes' } as never), 'lower and briefGap must be true or false'],
      [() => gateway.moveOrder('o-1', { stopPrice: 226 }, { briefGap: 1 } as never), 'lower and briefGap must be true or false'],
    ]
    for (const [call, reason] of bad) {
      const error = await call().catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(RemoteError)
      expect(error).toMatchObject({ code: 'trading/invalid', details: { reason: expect.stringContaining(reason) as string } })
      expect((error as RemoteError).message).toContain(reason)
    }
    expect(requests).toEqual([])
  })

  it('refuses readably without an executor', async () => {
    const bare = new Context()
    new FakeVenue(bare)
    const alone = new TradingGateway(bare, { ...Config({}), watchlist: { get: () => [] } })
    expect(await alone.breakEven('o-1')).toEqual({ kind: 'refused', code: 'unavailable', params: {},
      message: 'the trading executor is not running' })
    await bare.fiber.dispose()
  })

  it('reads a fresh quote for the confirm dialog', async () => {
    expect(await gateway.quote('btcusd')).toEqual({ bid: 99, ask: 101, t: 0 })
    const error = await gateway.quote('not a symbol').catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ code: 'trading/invalid' })
  })

  it('re-reads the desk at once when the executor reports a cancel that applied late', async () => {
    let reads = 0
    venue.onAccountRead = () => { reads++ }
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await firstRead(desk)
    const settled = reads
    ctx.emit('trading/protective-notice', { kind: 'stop-gone', ticker: 'BTC/USD', orderId: brandString<BrokerOrderId>('s-1'),
      actionId: brandString<UserActionId>('u-1') })
    await vi.waitFor(() => { expect(reads).toBe(settled + 1) })
    controller.abort()
  })

  it('shows the protection terms with the crypto-replace capability, and none without the executor terms', async () => {
    venue.cryptoReplace = true
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    expect((await firstRead(desk)).protection).toEqual({ stopStartDistance: 0.03, cryptoStopLimitOffset: 0.01, cryptoReplace: true })
    terms = undefined
    await gateway.breakEven('o-1')
    await vi.waitFor(async () => { expect(await nextSnapshot(desk)).not.toHaveProperty('protection') })
    controller.abort()
  })

  it('never sends a client order id to the browser in a snapshot with protective and closed orders', async () => {
    const stop = { ...openOrder('s-1'), type: 'stop_limit' as const, stopPrice: 221, limitPrice: 219 }
    const trail = { ...openOrder('t-1'), type: 'trailing_stop' as const, trail: { kind: 'percent' as const, value: 3 },
      stopPrice: 223, highWaterMark: 230, replaces: brandString<BrokerOrderId>('t-0') }
    venue.positionsHeld = [{ symbol: { assetClass: 'equity', ticker: 'AAPL' }, qty: 4, qtyAvailable: 0, avgEntryPrice: 215,
      currentPrice: 230, marketValue: 920, unrealizedPl: 60 }]
    venue.openList = [stop, trail, openOrder('tp-1')]
    venue.lookup.set(trail.id, { ...trail, status: 'replaced', replacedBy: brandString<BrokerOrderId>('t-2') })
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await firstRead(desk)
    venue.openList = [stop, openOrder('tp-1')]
    await gateway.breakEven('s-1')
    let snapshot: DeskSnapshot | undefined
    await vi.waitFor(async () => {
      snapshot = await nextSnapshot(desk)
      expect(snapshot.closed).toHaveLength(1)
    })
    const wire = JSON.stringify(snapshot)
    expect(wire).toContain('trailing_stop')
    expect(wire).toContain('stop_limit')
    expect(wire).not.toContain('clientOrderId')
    expect(wire).not.toContain('client-')
    controller.abort()
  })
})
