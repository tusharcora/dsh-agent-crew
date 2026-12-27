/** Readers of persisted trading tool metadata: well-formed copies, malformed parts dropped, anything else absent. */
import { describe, expect, it } from 'vitest'
import { accountOf, annotationOf, argsOf, barsMetaOf, deniedReasons, orderReportOf, positionsOf } from '../src/client/toolviews/meta.ts'

describe('tool metadata readers', () => {
  it('accept the metadata the tools persist and refuse anything else', () => {
    const bars = { symbol: 'BTC/USD', timeframe: '1h', summary: null, indicators: {}, bars: [[1, 2, 3, 1, 2, 5]] }
    expect(barsMetaOf(bars)).toEqual(bars)
    expect(barsMetaOf({ ...bars, bars: [[1, 'x']] })).toBeUndefined()
    expect(barsMetaOf({ ...bars, timeframe: '2h' })).toBeUndefined()
    expect(barsMetaOf({ ...bars, symbol: 3 })).toBeUndefined()
    expect(barsMetaOf({ ...bars, bars: 'x' })).toBeUndefined()
    expect(barsMetaOf(null)).toBeUndefined()
    expect(barsMetaOf([bars])).toBeUndefined()
    const account = { mode: 'paper', status: 'ready', equity: 1, cash: 1, buyingPower: 1, dayPl: 0, dayPlPct: 0, tradingBlocked: false }
    expect(accountOf(account)).toEqual(account)
    expect(accountOf({ ...account, equity: 'x' })).toBeUndefined()
    expect(accountOf({ ...account, mode: 'demo' })).toBeUndefined()
    expect(accountOf({ ...account, status: 'sleeping' })).toBeUndefined()
    const { tradingBlocked: _blocked, ...unblocked } = account
    expect(accountOf(unblocked)).toEqual(account)
    expect(positionsOf([])).toEqual([])
    expect(positionsOf([{ symbol: 'AAPL' }])).toBeUndefined()
    expect(positionsOf('x')).toBeUndefined()
    expect(positionsOf(['x'])).toBeUndefined()
    const row = {
      symbol: 'AAPL', qty: 2, qtyAvailable: 2, avgEntryPrice: 228.1, currentPrice: 231.42, marketValue: 462.84, unrealizedPl: 6.64,
    }
    expect(positionsOf([row])).toEqual([{ symbol: 'AAPL', qty: 2, avgEntryPrice: 228.1, currentPrice: 231.42, unrealizedPl: 6.64 }])
    const order = {
      proposalId: 'p', orderId: 'o', symbol: 'AAPL', side: 'buy', type: 'limit', timeInForce: 'day', status: 'open', filledQty: 0,
      capped: false,
    }
    expect(orderReportOf(order)).toEqual(order)
    expect(orderReportOf({ ...order, orderId: 3 })).toBeUndefined()
    expect(orderReportOf({ ...order, side: 'hold' })).toBeUndefined()
    expect(orderReportOf({ ...order, qty: 2, notional: 'x', limitPrice: 230, stopPrice: -1, filledAvgPrice: 229.5, capped: 'yes' }))
      .toEqual({ ...order, qty: 2, limitPrice: 230, filledAvgPrice: 229.5 })
    expect(orderReportOf({ ...order, notional: 500, stopPrice: 220 })).toEqual({ ...order, notional: 500, stopPrice: 220 })
    expect(annotationOf({ ticker: 'BTC/USD', action: 'draw', count: 2 })).toEqual({ ticker: 'BTC/USD', action: 'draw', count: 2 })
    expect(annotationOf({ ticker: 'BTC/USD', action: 'erase', count: 2 })).toBeUndefined()
    expect(annotationOf({ ticker: 'BTC/USD', action: 'draw' })).toBeUndefined()
  })

  it('keep a well-formed summary, indicators, and feed and drop the malformed parts', () => {
    const summary = { last: 105, high: 106, low: 99, changePct: 4.95, swingHighs: [{ t: 1, price: 106 }, { t: 'x' }], swingLows: 'x' }
    const indicators = {
      sma20: 101, ema20: null, rsi14: 'x', macd: { macd: 0.5, signal: 'x', histogram: null }, bollinger: { upper: 110, middle: 100 },
    }
    const meta = { symbol: 'AAPL', timeframe: '1D', summary, indicators, bars: [], feed: 'iex' }
    expect(barsMetaOf(meta)).toEqual({
      symbol: 'AAPL', timeframe: '1D', bars: [], feed: 'iex',
      summary: { last: 105, high: 106, low: 99, changePct: 4.95, swingHighs: [{ t: 1, price: 106 }], swingLows: [] },
      indicators: {
        sma20: 101, ema20: null, macd: { macd: 0.5, signal: null, histogram: null }, bollinger: { upper: 110, middle: 100, lower: null },
      },
    })
    expect(barsMetaOf({ ...meta, summary: { last: 'x' }, indicators: 'x', feed: 'otc' }))
      .toEqual({ symbol: 'AAPL', timeframe: '1D', bars: [], summary: null, indicators: {} })
    expect(barsMetaOf({ ...meta, summary: undefined, indicators: { macd: 'x', bollinger: null } }))
      .toEqual({ symbol: 'AAPL', timeframe: '1D', bars: [], summary: null, indicators: {}, feed: 'iex' })
  })

  it('reads arguments leniently and splits denial reasons on lines only', () => {
    expect(argsOf('{"symbol":"AAPL"}')).toEqual({ symbol: 'AAPL' })
    expect(argsOf('{broken')).toEqual({})
    expect(argsOf('[1]')).toEqual({})
    expect(argsOf(undefined)).toEqual({})
    expect(deniedReasons({ content: [{ type: 'text', text: 'Error: order-notional: $3,201 > $1,000\nposition-size: 31% > 20%' }] }))
      .toEqual(['order-notional: $3,201 > $1,000', 'position-size: 31% > 20%'])
    expect(deniedReasons({ content: [{ type: 'text', text: 'Error: price moved; propose again; cash: $90 < $942' }] }))
      .toEqual(['price moved; propose again; cash: $90 < $942'])
    const mixed = [{ type: 'image', data: 'x', mimeType: 'image/png' }, { type: 'text', text: 'no keys\n\n' }]
    expect(deniedReasons({ content: mixed } as never))
      .toEqual(['no keys'])
  })
})
