import type { AssetClass, MarketStreamEvent, TradingSymbol } from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { describe, expect, it } from 'vitest'
import { MarketHub, type MarketSocket } from '../src/market-hub.ts'

const aapl: TradingSymbol = { assetClass: 'equity', ticker: 'AAPL' }
const nvda: TradingSymbol = { assetClass: 'equity', ticker: 'NVDA' }
const btc: TradingSymbol = { assetClass: 'crypto', ticker: 'BTC/USD' }

interface SocketRecord {
  sets: string[][]
  restarts: number
  stops: number
  running: boolean
  emit: (ticker: string | undefined, event: MarketStreamEvent) => void
}

function hub(equityLimit = 30) {
  const sockets = new Map<AssetClass, SocketRecord>()
  const warnings: string[] = []
  const created = new MarketHub({
    equityLimit,
    warn: (message) => { warnings.push(message) },
    create: (assetClass, onEvent) => {
      const record: SocketRecord = { sets: [], restarts: 0, stops: 0, running: true, emit: onEvent }
      sockets.set(assetClass, record)
      const socket: MarketSocket = {
        get running() { return record.running },
        set: (tickers) => { record.sets.push([...tickers].sort()) },
        restart: () => { record.restarts++ },
        stop: () => { record.stops++ },
      }
      return socket
    },
  })
  return { hub: created, sockets, warnings }
}

describe('MarketHub', () => {
  it('reference-counts tickers per asset class on one socket each', () => {
    const { hub: h, sockets } = hub()
    const a1 = h.subscribe(aapl, () => {})
    const a2 = h.subscribe(aapl, () => {})
    const b = h.subscribe(btc, () => {})
    expect(sockets.get('equity')?.sets).toEqual([['AAPL'], ['AAPL']])
    expect(sockets.get('crypto')?.sets).toEqual([['BTC/USD']])
    expect(h.usage()).toEqual({ equity: 1, equityLimit: 30, crypto: 1 })
    a1()
    a1()
    expect(sockets.get('equity')?.sets.at(-1)).toEqual(['AAPL'])
    a2()
    expect(sockets.get('equity')?.sets.at(-1)).toEqual([])
    b()
    expect(h.usage()).toEqual({ equity: 0, equityLimit: 30, crypto: 0 })
  })

  it('delivers prints to their ticker and gaps to every listener of the socket, isolating a throwing listener', () => {
    const { hub: h, sockets, warnings } = hub()
    const seen: string[] = []
    h.subscribe(aapl, () => { throw new Error('broken listener') })
    h.subscribe(aapl, (event) => { seen.push(`AAPL ${event.kind}`) })
    h.subscribe(nvda, (event) => { seen.push(`NVDA ${event.kind}`) })
    h.subscribe(btc, (event) => { seen.push(`BTC ${event.kind}`) })
    const equity = sockets.get('equity')
    equity?.emit('AAPL', { kind: 'trade', trade: { t: 1, price: 2, size: 3 } })
    equity?.emit('MSFT', { kind: 'trade', trade: { t: 1, price: 2, size: 3 } })
    equity?.emit(undefined, { kind: 'gap', reason: 'reconnected' })
    expect(seen).toEqual(['AAPL trade', 'AAPL gap', 'NVDA gap'])
    expect(warnings).toEqual(['a market-data listener failed: broken listener', 'a market-data listener failed: broken listener'])
  })

  it('ignores a print for a ticker held by the other asset class', () => {
    const { hub: h, sockets } = hub()
    const seen: string[] = []
    h.subscribe(btc, (event) => { seen.push(`BTC ${event.kind}`) })
    h.subscribe(aapl, () => {})
    sockets.get('equity')?.emit('BTC/USD', { kind: 'trade', trade: { t: 1, price: 2, size: 3 } })
    sockets.get('crypto')?.emit('BTC/USD', { kind: 'trade', trade: { t: 1, price: 2, size: 3 } })
    expect(seen).toEqual(['BTC trade'])
  })

  it('refuses an equity symbol past the plan limit but accepts more crypto pairs and more listeners on held symbols', () => {
    const { hub: h } = hub(1)
    h.subscribe(aapl, () => {})
    expect(() => h.subscribe(nvda, () => {})).toThrow(new VenueError(
      'the market-data plan allows 1 stock symbol at once; remove one from the watchlist or close a chart before adding NVDA', 'rejected'))
    expect(() => h.subscribe(aapl, () => {})).not.toThrow()
    expect(() => h.subscribe(btc, () => {})).not.toThrow()
  })

  it('restarts one asset class\'s socket and stops every socket on close', () => {
    const { hub: h, sockets } = hub()
    h.subscribe(aapl, () => {})
    h.subscribe(btc, () => {})
    h.restart('equity')
    expect([sockets.get('equity')?.restarts, sockets.get('crypto')?.restarts]).toEqual([1, 0])
    h.restart('crypto')
    expect([sockets.get('equity')?.restarts, sockets.get('crypto')?.restarts]).toEqual([1, 1])
    h.close()
    expect([sockets.get('equity')?.stops, sockets.get('crypto')?.stops]).toEqual([1, 1])
    expect(h.usage().equity).toBe(0)
  })

  it('restarts only stopped sockets for new keys', () => {
    const { hub: h, sockets } = hub()
    h.subscribe(aapl, () => {})
    h.subscribe(btc, () => {})
    const equity = sockets.get('equity')
    if (equity !== undefined) equity.running = false
    h.restartStopped()
    expect([sockets.get('equity')?.restarts, sockets.get('crypto')?.restarts]).toEqual([1, 0])
  })
})
