import type { Bar } from '@deepseek-ai/dsh-experimental-trading'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SeriesRegistry } from '../src/series.ts'
import type { BarStreamEvent } from '../src/types.ts'
import { FakeVenue } from './fake-venue.ts'

const btc = { assetClass: 'crypto', ticker: 'BTC/USD' } as const
const minute = (i: number, c: number): Bar => ({ t: Date.UTC(2026, 9, 6, 14, i), o: c, h: c, l: c, c, v: 1 })
const day = (d: number, c: number): Bar => ({ t: Date.UTC(2026, 9, d), o: c, h: c, l: c, c, v: 1 })
/** Resolves after every pending promise callback has run. */
const settled = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })
let ctx: Context
let venue: FakeVenue
let warnings: string[]
let registries: SeriesRegistry[]
const registry = (historyBars = 3): SeriesRegistry => {
  const created = new SeriesRegistry({ venue, historyBars, slowRefreshMs: 20, warn: (m) => { warnings.push(m) } })
  registries.push(created)
  return created
}

beforeEach(() => { ctx = new Context(); venue = new FakeVenue(ctx); warnings = []; registries = [] })
afterEach(async () => {
  for (const created of registries) created.close()
  vi.useRealTimers()
  await ctx.fiber.dispose()
})

describe('SeriesRegistry', () => {
  it('loads history once per symbol and timeframe and shares it between listeners', async () => {
    venue.history = [minute(0, 1), minute(1, 2)]
    const series = registry()
    const a: BarStreamEvent[] = []
    const b: BarStreamEvent[] = []
    const first = series.attach(btc, '1m', (event) => { a.push(event) })
    await vi.waitFor(() => { expect(a).toHaveLength(1) })
    const second = series.attach(btc, '1m', (event) => { b.push(event) })
    expect(b).toEqual([{ kind: 'history', bars: venue.history, marketOpen: true }])
    expect(venue.barQueries).toEqual([{ limit: 3 }])
    expect(venue.marketListeners('BTC/USD')).toBe(1)
    first.detach()
    first.detach()
    expect(venue.marketListeners('BTC/USD')).toBe(1)
    second.detach()
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('folds live prints into the forming candle and opens the next one', async () => {
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 0, 30), price: 3, size: 2 } })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 1, 5), price: 4, size: 1 } })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 13, 59), price: 9, size: 1 } })
    venue.push('BTC/USD', { kind: 'quote', quote: { bid: 1, ask: 2, t: 0 } })
    expect(events.slice(1)).toEqual([
      { kind: 'bar', bar: { t: Date.UTC(2026, 9, 6, 14, 0), o: 1, h: 3, l: 1, c: 3, v: 3 } },
      { kind: 'bar', bar: { t: Date.UTC(2026, 9, 6, 14, 1), o: 4, h: 4, l: 4, c: 4, v: 1 } },
    ])
  })

  it('ignores prints and gaps that arrive before history loads', async () => {
    let release: () => void = () => {}
    venue.barsGate = new Promise((resolve) => { release = resolve })
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 0, 30), price: 3, size: 2 } })
    venue.pushGap('reconnected')
    release()
    await vi.waitFor(() => { expect(events.at(-1)).toEqual({ kind: 'history', bars: [minute(0, 1)], marketOpen: true }) })
    expect(events.map(event => event.kind)).toEqual(['stale', 'history'])
    expect(venue.barQueries).toEqual([{ limit: 3 }])
  })

  it('marks stale on a gap, backfills from the last bar, and turns fresh on the next print', async () => {
    venue.history = [minute(0, 1), minute(1, 2)]
    const events: BarStreamEvent[] = []
    registry(10).attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.history = [minute(1, 5), minute(2, 6)]
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(events.map(event => event.kind)).toEqual(['history', 'stale', 'history']) })
    expect(venue.barQueries.at(-1)).toEqual({ start: Date.UTC(2026, 9, 6, 14, 1), limit: 10 })
    expect(events[2]).toEqual({ kind: 'history', bars: [minute(0, 1), minute(1, 5), minute(2, 6)], marketOpen: true })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 2, 10), price: 7, size: 1 } })
    expect(events.slice(3).map(event => event.kind)).toEqual(['fresh', 'bar'])
  })

  it('reloads the full history after a gap when the venue had no bars', async () => {
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toEqual([{ kind: 'history', bars: [], marketOpen: true }]) })
    venue.history = [minute(0, 1)]
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(events.at(-1)).toEqual({ kind: 'history', bars: [minute(0, 1)], marketOpen: true }) })
    expect(venue.barQueries).toEqual([{ limit: 3 }, { limit: 3 }])
  })

  it('never folds trades into daily bars and re-reads the latest two instead', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    venue.history = [day(5, 1), day(6, 2)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1D', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    expect(venue.marketListeners('BTC/USD')).toBe(0)
    await vi.advanceTimersByTimeAsync(20)
    await settled()
    expect(events).toHaveLength(1)
    venue.history = [day(6, 3), day(7, 4)]
    await vi.advanceTimersByTimeAsync(20)
    await settled()
    expect(events.slice(1)).toEqual([{ kind: 'bar', bar: day(6, 3) }, { kind: 'bar', bar: day(7, 4) }])
    expect(venue.barQueries.at(-1)).toEqual({ limit: 2 })
  })

  it('marks a failed daily re-read stale once and turns fresh when a re-read succeeds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    venue.history = [day(5, 1)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1W', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.barsFailure = new Error('down')
    await vi.advanceTimersByTimeAsync(40)
    await settled()
    expect(events.slice(1)).toEqual([{ kind: 'stale', reason: 'down' }])
    venue.barsFailure = undefined
    await vi.advanceTimersByTimeAsync(20)
    await settled()
    expect(events.slice(2)).toEqual([{ kind: 'fresh' }])
  })

  it('reports a failed load as stale once and retries until it succeeds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    venue.barsFailure = new Error('Alpaca keys not configured')
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await settled()
    expect(events).toEqual([{ kind: 'stale', reason: 'Alpaca keys not configured' }])
    await vi.advanceTimersByTimeAsync(40)
    await settled()
    expect(events).toEqual([{ kind: 'stale', reason: 'Alpaca keys not configured' }])
    expect(venue.barQueries).toHaveLength(3)
    venue.barsFailure = undefined
    venue.history = [minute(0, 1)]
    await vi.advanceTimersByTimeAsync(20)
    await settled()
    expect(events.slice(1)).toEqual([{ kind: 'history', bars: [minute(0, 1)], marketOpen: true }, { kind: 'fresh' }])
  })

  it('clears a failed load\'s reason on success but keeps the stream\'s refusal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    venue.refusedTickers.add('BTC/USD')
    venue.barsFailure = new Error('Alpaca keys not configured')
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await settled()
    venue.barsFailure = undefined
    await vi.advanceTimersByTimeAsync(20)
    await settled()
    expect(events).toEqual([
      { kind: 'stale', reason: 'limit' }, { kind: 'stale', reason: 'Alpaca keys not configured' },
      { kind: 'history', bars: [], marketOpen: true }, { kind: 'stale', reason: 'limit' },
    ])
  })

  it('sends a listener that attaches before history loads the current stale reason', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    venue.barsFailure = new Error('Alpaca keys not configured')
    const series = registry()
    series.attach(btc, '1m', () => {})
    await settled()
    const late: BarStreamEvent[] = []
    series.attach(btc, '1m', (event) => { late.push(event) })
    expect(late).toEqual([{ kind: 'stale', reason: 'Alpaca keys not configured' }])
  })

  it('runs one load at a time and keeps at most one retry scheduled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const series = registry()
    const events: BarStreamEvent[] = []
    series.attach(btc, '1m', (event) => { events.push(event) })
    await settled()
    let release: () => void = () => {}
    venue.barsGate = new Promise((resolve) => { release = resolve })
    venue.barsFailure = new Error('down')
    venue.pushGap('reconnected')
    venue.pushGap('reconnected')
    expect(venue.barQueries).toHaveLength(2)
    release()
    await settled()
    expect(vi.getTimerCount()).toBe(1)
    venue.barsGate = undefined
    venue.pushGap('reconnected')
    await settled()
    expect(venue.barQueries).toHaveLength(3)
    expect(vi.getTimerCount()).toBe(1)
    series.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps candles folded from prints during a backfill after the last bar it returned', async () => {
    venue.history = [minute(0, 1), minute(1, 2)]
    const events: BarStreamEvent[] = []
    registry(10).attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    let release: () => void = () => {}
    venue.barsGate = new Promise((resolve) => { release = resolve })
    venue.history = [minute(1, 5)]
    venue.pushGap('reconnected')
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 2, 10), price: 7, size: 1 } })
    release()
    await vi.waitFor(() => { expect(events.at(-1)?.kind).toBe('history') })
    expect(events.at(-1)).toEqual({ kind: 'history', bars: [minute(0, 1), minute(1, 5), minute(2, 7)], marketOpen: true })
  })

  it('reloads the full history when a backfill fills its whole window, leaving no hole before the latest bars', async () => {
    venue.history = [minute(0, 1), minute(1, 2), minute(2, 3)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.history = Array.from({ length: 7 }, (_, i) => minute(i + 2, 10 + i))
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(venue.barQueries).toHaveLength(3) })
    expect(venue.barQueries).toEqual([{ limit: 3 }, { start: Date.UTC(2026, 9, 6, 14, 2), limit: 3 }, { limit: 3 }])
    await vi.waitFor(() => {
      expect(events.at(-1)).toEqual({ kind: 'history', bars: [minute(6, 14), minute(7, 15), minute(8, 16)], marketOpen: true })
    })
  })

  it('keeps at most twice historyBars bars after a backfill merge', async () => {
    venue.history = [minute(0, 1), minute(1, 2), minute(2, 3)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    for (const i of [3, 4, 5]) venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, i, 1), price: i, size: 1 } })
    venue.history = [minute(5, 50), minute(6, 60)]
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(events.at(-1)?.kind).toBe('history') })
    const last = events.at(-1)
    expect(last?.kind === 'history' ? last.bars.map(bar => bar.c) : []).toEqual([2, 3, 3, 4, 50, 60])
  })

  it('keeps the held bars when a backfill returns none', async () => {
    venue.history = [minute(0, 1), minute(1, 2)]
    const events: BarStreamEvent[] = []
    registry(10).attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.history = []
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(events).toHaveLength(3) })
    expect(events[2]).toEqual({ kind: 'history', bars: [minute(0, 1), minute(1, 2)], marketOpen: true })
  })

  it('cancels a scheduled load retry when its last listener detaches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    venue.barsFailure = new Error('down')
    const handle = registry().attach(btc, '1m', () => {})
    await settled()
    expect(vi.getTimerCount()).toBe(1)
    handle.detach()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sends a late listener the history and the current stale reason', async () => {
    venue.history = [minute(0, 1)]
    const series = registry()
    const events: BarStreamEvent[] = []
    series.attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.pushRefused('Alpaca refused BTC/USD')
    const late: BarStreamEvent[] = []
    series.attach(btc, '1m', (event) => { late.push(event) })
    expect(late).toEqual([
      { kind: 'history', bars: [minute(0, 1)], marketOpen: true }, { kind: 'stale', reason: 'Alpaca refused BTC/USD' },
    ])
  })

  it('shows the broker\'s refusal as the stale reason and does not backfill', async () => {
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    const queries = venue.barQueries.length
    venue.pushStopped('Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading')
    expect(events.at(-1)).toEqual({ kind: 'stale',
      reason: 'Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading' })
    await settled()
    expect(venue.barQueries).toHaveLength(queries)
  })

  it('shows a 406 reason while the stream retries, then backfills and turns fresh after the clearing gap', async () => {
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    registry(10).attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    const queries = venue.barQueries.length
    venue.pushRefused('Alpaca still counts an earlier market-data connection (406); reconnecting until it is released')
    venue.pushRefused('Alpaca still counts an earlier market-data connection (406); reconnecting until it is released')
    expect(events.slice(1)).toEqual([{ kind: 'stale',
      reason: 'Alpaca still counts an earlier market-data connection (406); reconnecting until it is released' }])
    expect(venue.barQueries).toHaveLength(queries)
    venue.history = [minute(0, 1), minute(1, 2)]
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(events.map(event => event.kind)).toEqual(['history', 'stale', 'stale', 'history']) })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 1, 10), price: 3, size: 1 } })
    expect(events.slice(4).map(event => event.kind)).toEqual(['fresh', 'bar'])
  })

  it('marks a symbol the data plan refuses as stale with the reason', async () => {
    venue.refusedTickers.add('BTC/USD')
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events.map(event => event.kind)).toEqual(['stale', 'history']) })
    expect(events[0]).toEqual({ kind: 'stale', reason: 'limit' })
  })

  it('logs a failed backfill, keeps the series stale, and closes every series on close', async () => {
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    const series = registry()
    const handle = series.attach(btc, '1m', (event) => { events.push(event) })
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    venue.barsFailure = new Error('down')
    venue.pushGap('reconnected')
    await vi.waitFor(() => { expect(warnings).toEqual(['backfill of BTC/USD 1m failed: down']) })
    expect(events.at(-1)).toEqual({ kind: 'stale', reason: 'reconnected' })
    series.close()
    expect(venue.marketListeners('BTC/USD')).toBe(0)
    handle.detach()
    expect(handle.snapshot()).toEqual([
      { kind: 'history', bars: [minute(0, 1)], marketOpen: true }, { kind: 'stale', reason: 'reconnected' },
    ])
  })

  it('drops a load that succeeds after its series closed', async () => {
    let release: () => void = () => {}
    venue.barsGate = new Promise((resolve) => { release = resolve })
    venue.history = [minute(0, 1)]
    const events: BarStreamEvent[] = []
    const series = registry()
    series.attach(btc, '1m', (event) => { events.push(event) }).detach()
    const handle = series.attach(btc, '1m', (event) => { events.push(event) })
    release()
    await vi.waitFor(() => { expect(events).toHaveLength(1) })
    expect(events).toEqual([{ kind: 'history', bars: [minute(0, 1)], marketOpen: true }])
    expect(venue.barQueries).toHaveLength(2)
    handle.detach()
  })

  it('drops a load that fails after its series closed and schedules no retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let release: () => void = () => {}
    venue.barsGate = new Promise((resolve) => { release = resolve })
    venue.barsFailure = new Error('down')
    const events: BarStreamEvent[] = []
    registry().attach(btc, '1m', (event) => { events.push(event) }).detach()
    release()
    await settled()
    expect(events).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
