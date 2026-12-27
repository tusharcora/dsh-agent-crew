import { brandString } from '@deepseek-ai/dsh-brand'
import { Context } from '@deepseek-ai/cordis'
import type { BrokerOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserActionInput } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import TradingGateway, { Config, PANEL_HALT_REASON } from '../src/index.ts'
import type { DeskSnapshot } from '../src/types.ts'
import { FakeVenue } from './fake-venue.ts'

let ctx: Context
let venue: FakeVenue
let gateway: TradingGateway
let watched: readonly string[]
beforeEach(() => {
  ctx = new Context(); venue = new FakeVenue(ctx); watched = []
  // A watchlist reference the test changes before emitting the Loader's volatile update.
  gateway = new TradingGateway(ctx, { ...Config({ refreshMs: 1_000 }), watchlist: { get: () => watched } })
})
afterEach(async () => { await ctx.fiber.dispose() })

/**
 * Pull desk snapshots until one carries the account: the first value is the snapshot before any read.
 * @param desk - the account stream.
 * @returns the first snapshot read from the venue.
 */
async function firstRead(desk: AsyncIterator<DeskSnapshot>): Promise<DeskSnapshot> {
  for (;;) {
    const next = await desk.next()
    if (next.done === true) throw new Error('the account stream ended')
    if (next.value.account !== undefined) return next.value
  }
}

const recorded: UserActionInput[] = []
let recordFailure: Error | undefined
const provideExecutor = (): void => {
  recorded.length = 0
  recordFailure = undefined
  // Only the members the gateway reads; the executor's own tests cover the journal write.
  ctx.provide('tradingExecutor', { journal: async () => [], userActions: async () => [], protectionTerms: () => undefined,
    withLock: <T>(section: () => Promise<T>): Promise<T> => section(),
    recordUserAction: async (input: UserActionInput) => {
      if (recordFailure !== undefined) throw recordFailure
      recorded.push(input)
    } } as never)
}

describe('TradingGateway controls', () => {
  beforeEach(provideExecutor)

  it('halts with the panel reason and resumes, recording both as user actions', async () => {
    await gateway.halt()
    expect(venue.haltReasons).toEqual([PANEL_HALT_REASON])
    await gateway.resume()
    expect(venue.resumeCalls).toBe(1)
    expect(recorded).toEqual([{ kind: 'halt', outcome: 'done' }, { kind: 'resume', outcome: 'done' }])
  })

  it('records the closing order, the flatten count, and a refused cancel with its reason', async () => {
    venue.current = 'halted'
    await gateway.closePosition('btcusd')
    await gateway.flatten()
    await expect(gateway.cancelOrder('o-1')).rejects.toMatchObject({ code: 'trading/venue' })
    expect(recorded).toEqual([
      { kind: 'close', ticker: 'BTC/USD', orderId: 'close-1', outcome: 'done' },
      { kind: 'flatten', orders: 2, outcome: 'done' },
      { kind: 'cancel', orderId: 'o-1', outcome: 'failed',
        note: 'trading is halted; only Close and Cancel all & flatten run while halted' },
    ])
  })

  it('keeps the control\'s outcome when the journal write fails', async () => {
    recordFailure = new Error('journal closed')
    await expect(gateway.halt()).resolves.toBeUndefined()
    expect(venue.haltReasons).toEqual([PANEL_HALT_REASON])
  })

  it('closes and flattens while halted, and refuses a panel cancel while halted', async () => {
    venue.current = 'halted'
    await gateway.closePosition('btcusd')
    expect(venue.closed).toEqual(['BTC/USD'])
    expect(await gateway.flatten()).toBe(2)
    await expect(gateway.cancelOrder('o-1')).rejects.toMatchObject({ code: 'trading/venue', details: { code: 'halted' } })
    expect(venue.cancelled).toEqual([])
    venue.current = 'ready'
    await gateway.cancelOrder('o-1')
    expect(venue.cancelled).toEqual([brandString<BrokerOrderId>('o-1')])
    await expect(gateway.cancelOrder('')).rejects.toMatchObject({ code: 'trading/invalid' })
  })

  it('records a control refused for its argument as a failed user action and still rejects', async () => {
    await expect(gateway.closePosition('not a symbol')).rejects.toMatchObject({ code: 'trading/invalid' })
    await expect(gateway.cancelOrder(' ')).rejects.toMatchObject({ code: 'trading/invalid' })
    expect(recorded).toEqual([
      { kind: 'close', ticker: 'not a symbol', outcome: 'failed', note: 'not a symbol: NOT A SYMBOL' },
      { kind: 'cancel', outcome: 'failed', note: 'orderId must not be empty' },
    ])
    expect(venue.closed).toEqual([])
    expect(venue.cancelled).toEqual([])
  })

  it('streams the desk snapshot and the watchlist, and re-reads after a venue status change', async () => {
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await firstRead(desk)
    venue.current = 'halted'
    ctx.emit('trading/venue-status', 'halted', 'drift')
    // The status change re-reads at once; the refresh timer (1 s) would arrive only after the deadline.
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error('no re-read')) }, 500) })
    try {
      expect((await Promise.race([desk.next(), deadline])).value).toMatchObject({ status: 'halted' })
    } finally {
      clearTimeout(timer)
    }
    const rows = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    expect((await rows.next()).value).toEqual([])
    controller.abort()
    await vi.waitFor(async () => { expect((await desk.next()).done).toBe(true) })
  })
})

describe('TradingGateway without the executor', () => {
  it('streams an empty journal and runs controls without recording them', async () => {
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    expect(await firstRead(desk)).toMatchObject({ trades: [], actions: [] })
    await gateway.resume()
    expect(venue.resumeCalls).toBe(1)
    await gateway.closePosition('btcusd')
    expect(venue.closed).toEqual(['BTC/USD'])
    controller.abort()
    await vi.waitFor(async () => { expect((await desk.next()).done).toBe(true) })
  })

  it('re-reads the desk after trading session events and re-reads the watchlist after its setting changes', async () => {
    let reads = 0
    venue.onAccountRead = () => { reads++ }
    const controller = new AbortController()
    const desk = gateway.streamAccount(controller.signal)[Symbol.asyncIterator]()
    await firstRead(desk)
    const settled = reads
    const event = (type: string): never => ({ type }) as never
    ctx.emit('session/event', {} as never, event('turn/start'))
    ctx.emit('session/event', {} as never, { type: 'plugin:tool-trading/fill', ignorable: true, seq: 1, time: 0, data: {} } as never)
    await vi.waitFor(() => { expect(reads).toBe(settled + 1) })
    const rows = gateway.streamWatchlist(controller.signal)[Symbol.asyncIterator]()
    expect((await rows.next()).value).toEqual([])
    watched = ['not a symbol']
    ctx.emit('loader/volatile-update', [['refreshMs']])
    ctx.emit('loader/volatile-update', [['watchlist']])
    expect((await rows.next()).value).toEqual([{ symbol: 'not a symbol', stale: false, error: 'not a symbol: NOT A SYMBOL' }])
    controller.abort()
    await vi.waitFor(async () => { expect((await rows.next()).done).toBe(true) })
  })
})
