import { Context } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WatchFeed } from '../src/watch.ts'
import type { WatchRow } from '../src/types.ts'
import { FakeVenue } from './fake-venue.ts'

let ctx: Context
let venue: FakeVenue
let symbols: string[]
let warnings: string[]
beforeEach(() => { ctx = new Context(); venue = new FakeVenue(ctx); symbols = []; warnings = [] })
afterEach(async () => { await ctx.fiber.dispose() })

const day = (d: number, c: number) => ({ t: Date.UTC(2026, 9, d), o: c, h: c, l: c, c, v: 1 })
const watch = () => new WatchFeed({ venue, symbols: () => symbols, refreshMs: 20, warn: (m) => { warnings.push(m) } })

describe('WatchFeed', () => {
  it('builds rows from daily closes, updates them from prints, and marks a gap stale until the next print', async () => {
    symbols = ['btcusd', 'AAPL']
    venue.dailyBars.set('BTC/USD', [day(5, 60_000), day(6, 61_200)])
    venue.dailyBars.set('AAPL', [day(5, 230), day(6, 231.42)])
    const feed = watch()
    const off = feed.subscribe(() => {})
    await vi.waitFor(() => { expect(feed.rows().every(row => row.last !== undefined)).toBe(true) })
    expect(feed.rows()).toEqual<WatchRow[]>([
      { symbol: 'BTC/USD', assetClass: 'crypto', last: 61_200, changePct: 2, marketOpen: true, stale: false },
      { symbol: 'AAPL', assetClass: 'equity', last: 231.42, changePct: expect.closeTo(0.6174, 3) as number, marketOpen: true,
        stale: false },
    ])
    venue.push('BTC/USD', { kind: 'trade', trade: { t: 1, price: 62_424, size: 1 } })
    expect(feed.rows()[0]?.last).toBe(62_424)
    expect(feed.rows()[0]?.changePct).toBeCloseTo(4.04, 6)
    venue.pushGap('reconnected')
    expect(feed.rows().map(row => row.stale)).toEqual([true, true])
    venue.push('AAPL', { kind: 'trade', trade: { t: 2, price: 232, size: 1 } })
    expect(feed.rows()[1]?.stale).toBe(false)
    const busy = 'Alpaca still counts an earlier market-data connection (406); reconnecting until it is released'
    venue.pushRefused(busy)
    expect(feed.rows()[0]).toMatchObject({ stale: true, reason: busy })
    venue.pushGap('reconnected')
    expect(feed.rows()[0]).toMatchObject({ stale: true })
    expect(feed.rows()[0]).not.toHaveProperty('reason')
    venue.push('AAPL', { kind: 'refused',
      reason: 'Alpaca refused AAPL: the market-data plan\'s symbol limit is reached (405); remove a symbol or lower equitySymbolLimit' })
    expect(feed.rows()[1]).toMatchObject({ stale: true, reason: expect.stringContaining('(405)') as string })
    expect(feed.rows()[0]).not.toHaveProperty('reason')
    venue.pushStopped(
      'Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading')
    expect(feed.rows()[0]).toMatchObject({ stale: true, reason: expect.stringContaining('(409)') as string })
    venue.push('BTC/USD', { kind: 'trade', trade: { t: 3, price: 62_500, size: 1 } })
    expect(feed.rows()[0]).not.toHaveProperty('reason')
    off()
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('shows an error row for an unknown symbol and for a symbol past the stock limit, and follows list changes', async () => {
    symbols = ['not a symbol', 'NVDA']
    venue.refusedTickers.add('NVDA')
    const feed = watch()
    const off = feed.subscribe(() => {})
    expect(feed.rows()).toEqual([
      { symbol: 'not a symbol', stale: false, error: 'not a symbol: NOT A SYMBOL' },
      { symbol: 'NVDA', assetClass: 'equity', stale: false, error: 'limit' },
    ])
    symbols = ['AAPL']
    feed.sync()
    expect(feed.rows().map(row => row.symbol)).toEqual(['AAPL'])
    off()
  })

  it('keeps the row when the daily reference cannot be read, and logs it', async () => {
    symbols = ['AAPL']
    venue.barsFailure = new Error('down')
    const feed = watch()
    const off = feed.subscribe(() => {})
    await vi.waitFor(() => { expect(warnings).toContain('watchlist reference for AAPL failed: down') })
    expect(feed.rows()).toEqual([{ symbol: 'AAPL', assetClass: 'equity', stale: false }])
    off()
    feed.close()
  })

  it('keeps a row across list changes, ignores quotes, and shows no change without a previous close', async () => {
    symbols = ['AAPL', 'MSFT', 'TSLA', 'ETH/USD', 'not a symbol', 'NVDA']
    venue.refusedTickers.add('NVDA')
    venue.dailyBars.set('AAPL', [day(6, 231)])
    venue.dailyBars.set('MSFT', [])
    venue.dailyBars.set('TSLA', [day(5, 0), day(6, 250)])
    venue.dailyBars.set('ETH/USD', [day(5, 2_000), day(6, 2_100)])
    const feed = watch()
    let changes = 0
    const off = feed.subscribe(() => { changes++ })
    await vi.waitFor(() => { expect(feed.rows()[3]?.last).toBe(2_100) })
    expect(feed.rows().slice(0, 3)).toEqual([
      { symbol: 'AAPL', assetClass: 'equity', last: 231, marketOpen: true, stale: false },
      { symbol: 'MSFT', assetClass: 'equity', marketOpen: true, stale: false },
      { symbol: 'TSLA', assetClass: 'equity', last: 250, marketOpen: true, stale: false },
    ])
    venue.push('AAPL', { kind: 'trade', trade: { t: 1, price: 232, size: 1 } })
    expect(feed.rows()[0]).not.toHaveProperty('changePct')
    const before = changes
    venue.push('AAPL', { kind: 'quote', quote: { bid: 1, ask: 2, t: 2 } })
    expect(changes).toBe(before)
    // The timer re-reads the subscribed rows' references without dropping the live price.
    const reads = venue.barQueries.length
    await vi.waitFor(() => { expect(venue.barQueries.length).toBeGreaterThan(reads) })
    expect(feed.rows()[0]?.last).toBe(232)
    symbols = ['AAPL']
    feed.sync()
    expect(feed.rows()).toEqual([expect.objectContaining({ symbol: 'AAPL', last: 232 })])
    expect(venue.marketListeners('ETH/USD')).toBe(0)
    expect(venue.marketListeners('AAPL')).toBe(1)
    const second = feed.subscribe(() => {})
    off()
    expect(venue.marketListeners('AAPL')).toBe(1)
    second()
    second()
    expect(venue.marketListeners('AAPL')).toBe(0)
    feed.sync()
    expect(feed.rows()).toEqual([])
  })

  it('keeps one row and one subscription per ticker across spellings, syncs, and close', async () => {
    symbols = ['btcusd', 'AAPL', 'BTC/USD', 'AAPL']
    const feed = watch()
    const off = feed.subscribe(() => {})
    expect(feed.rows().map(row => row.symbol)).toEqual(['BTC/USD', 'AAPL'])
    expect([venue.marketListeners('BTC/USD'), venue.marketListeners('AAPL')]).toEqual([1, 1])
    symbols = ['AAPL', 'aapl', 'BTC/USD']
    feed.sync()
    expect(feed.rows().map(row => row.symbol)).toEqual(['AAPL', 'BTC/USD'])
    expect([venue.marketListeners('BTC/USD'), venue.marketListeners('AAPL')]).toEqual([1, 1])
    symbols = ['BTC/USD']
    feed.sync()
    expect([venue.marketListeners('BTC/USD'), venue.marketListeners('AAPL')]).toEqual([1, 0])
    feed.close()
    off()
    expect(venue.marketListeners('BTC/USD')).toBe(0)
  })

  it('retries a row refused at the stock-symbol limit on the sync that frees a slot', async () => {
    venue.equitySymbolLimit = 1
    symbols = ['AAPL', 'MSFT']
    const feed = watch()
    const off = feed.subscribe(() => {})
    expect(feed.rows()[1]).toEqual({ symbol: 'MSFT', assetClass: 'equity', stale: false, error: 'the stock-symbol limit (1) is reached' })
    feed.sync()
    expect(feed.rows()[1]).toHaveProperty('error')
    symbols = ['MSFT']
    feed.sync()
    expect(feed.rows()).toEqual([{ symbol: 'MSFT', assetClass: 'equity', stale: false }])
    expect([venue.marketListeners('AAPL'), venue.marketListeners('MSFT')]).toEqual([0, 1])
    off()
    expect(venue.marketListeners('MSFT')).toBe(0)
  })
})
