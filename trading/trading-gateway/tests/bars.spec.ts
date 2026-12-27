import { Context } from '@deepseek-ai/cordis'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TradingGateway, { Config } from '../src/index.ts'
import type { BarStreamEvent } from '../src/types.ts'
import { FakeVenue } from './fake-venue.ts'

let ctx: Context
let venue: FakeVenue
let gateway: TradingGateway
beforeEach(() => {
  ctx = new Context(); venue = new FakeVenue(ctx)
  gateway = new TradingGateway(ctx, Config({ historyBars: 50 }))
})
afterEach(async () => { await ctx.fiber.dispose() })

const minuteStart = Date.UTC(2026, 9, 6, 14)

describe('TradingGateway bars', () => {
  it('pages history before a time and reports when the start of history is reached', async () => {
    venue.history = Array.from({ length: 50 }, (_, i) => ({ t: i, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    expect(await gateway.bars('btcusd', '1h', 1_000)).toEqual({ bars: venue.history, complete: false })
    expect(venue.barQueries.at(-1)).toEqual({ end: 999, limit: 50 })
    venue.history = venue.history.slice(0, 10)
    expect((await gateway.bars('BTC/USD', '1h')).complete).toBe(true)
    expect(venue.barQueries.at(-1)).toEqual({ limit: 50 })
  })

  it('refuses an invalid symbol, timeframe, or time as an invalid request, and maps venue failures', async () => {
    await expect(gateway.bars('../../x', '1h')).rejects.toMatchObject({ code: 'trading/invalid' })
    await expect(gateway.bars('AAPL', '2h' as never)).rejects.toMatchObject({ code: 'trading/invalid' })
    await expect(gateway.bars('AAPL', '1h', Number.NaN)).rejects.toMatchObject({ code: 'trading/invalid' })
    venue.barsFailure = new VenueError('no keys', 'unconfigured')
    await expect(gateway.bars('AAPL', '1h')).rejects.toEqual(new RemoteError('trading/venue', 'no keys', { code: 'unconfigured' }))
  })

  it('rethrows a failure that is not a venue error unchanged', async () => {
    const failure = new Error('socket hang up')
    venue.barsFailure = failure
    await expect(gateway.bars('AAPL', '1h')).rejects.toBe(failure)
  })

  it('streams history and live bars and stops the subscription when the client aborts', async () => {
    venue.history = [{ t: minuteStart, o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const controller = new AbortController()
    const stream = gateway.streamBars('BTC/USD', '1m', controller.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual({ kind: 'history', bars: venue.history, marketOpen: true })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: minuteStart + 5_000, price: 2, size: 1 } })
    expect((await stream.next()).value).toMatchObject({ kind: 'bar', bar: { c: 2 } })
    const pending = stream.next()
    controller.abort()
    expect((await pending).done).toBe(true)
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('refuses an invalid stream request before attaching a series', async () => {
    const controller = new AbortController()
    const stream = gateway.streamBars('BTC/USD', '2h' as never, controller.signal)[Symbol.asyncIterator]()
    await expect(stream.next()).rejects.toMatchObject({ code: 'trading/invalid' })
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('shares one series between streams and replaces a slow client\'s backlog with the current history and fresh mark', async () => {
    venue.history = [{ t: minuteStart, o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const first = new AbortController()
    const fast = gateway.streamBars('BTC/USD', '1m', first.signal)[Symbol.asyncIterator]()
    expect((await fast.next()).value).toMatchObject({ kind: 'history' })
    const second = new AbortController()
    const slow = gateway.streamBars('BTC/USD', '1m', second.signal)[Symbol.asyncIterator]()
    expect((await slow.next()).value).toEqual({ kind: 'history', bars: venue.history, marketOpen: true })
    expect(venue.marketListeners('BTC/USD')).toBe(1)
    venue.pushRefused('Alpaca still counts an earlier market-data connection (406)')
    for (let i = 1; i <= 501; i++) {
      venue.push('BTC/USD', { kind: 'trade', trade: { t: minuteStart + i * 60_000, price: 2, size: 1 } })
    }
    const replaced: IteratorResult<BarStreamEvent, void> = await slow.next()
    expect(replaced.value).toMatchObject({ kind: 'history' })
    expect(replaced.done !== true && replaced.value.kind === 'history' ? replaced.value.bars : []).toHaveLength(100)
    expect((await slow.next()).value).toEqual({ kind: 'fresh' })
    second.abort()
    expect((await slow.next()).done).toBe(true)
    expect(venue.marketListeners('BTC/USD')).toBe(1)
    first.abort()
    expect((await fast.next()).done).toBe(true)
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('logs a failed backfill through the plugin logger', async () => {
    const warn = vi.spyOn(ctx.logger, 'warn')
    venue.history = [{ t: minuteStart, o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const controller = new AbortController()
    const stream = gateway.streamBars('BTC/USD', '1m', controller.signal)[Symbol.asyncIterator]()
    await stream.next()
    venue.barsFailure = new Error('down')
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('trading-gateway: backfill of BTC/USD 1m failed: down') })
    expect((await stream.next()).value).toEqual({ kind: 'stale', reason: 'reconnected' })
    controller.abort()
    expect((await stream.next()).done).toBe(true)
  })

  it('replaces a slow client\'s backlog with the current history and stale reason while the series is stale', async () => {
    venue.history = [{ t: minuteStart, o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const controller = new AbortController()
    const stream = gateway.streamBars('BTC/USD', '1m', controller.signal)[Symbol.asyncIterator]()
    await stream.next()
    for (let i = 0; i < 501; i++) venue.pushRefused(`refused ${i % 2}`)
    expect((await stream.next()).value).toEqual({ kind: 'history', bars: venue.history, marketOpen: true })
    expect((await stream.next()).value).toEqual({ kind: 'stale', reason: 'refused 0' })
    controller.abort()
    expect((await stream.next()).done).toBe(true)
  })

  it('closes every series when the plugin is disposed', async () => {
    venue.history = [{ t: minuteStart, o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const stream = gateway.streamBars('BTC/USD', '1m', new AbortController().signal)[Symbol.asyncIterator]()
    await stream.next()
    expect(venue.marketListeners('BTC/USD')).toBe(1)
    await ctx.fiber.dispose()
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })
})
