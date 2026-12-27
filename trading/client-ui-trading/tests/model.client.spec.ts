import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { type Bar, type DeskOrder, ema, sma } from '@deepseek-ai/dsh-experimental-trading'
import type {
  ChartAnnotation, LoggedOrder, ProposalView, TradingOrderProposal,
} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { describe, expect, it } from 'vitest'
import {
  annotationShapes, askText, chartSeries, fillMarkers, isRegularHours, legendAt, overlayLines, sessionShapes,
} from '../src/client/chart/model.ts'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en)
const hour = 3_600_000
const start = Date.UTC(2026, 9, 6, 13, 0)
const bars: Bar[] = Array.from({ length: 40 }, (_, i) => ({
  t: start + i * hour, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 10 + i,
}))
const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const

/** A desk order fixture (no client order id: the desk never carries one). */
function order(fields: Partial<DeskOrder> & Pick<DeskOrder, 'side' | 'type'>, id: string): DeskOrder {
  return { id: id as DeskOrder['id'], symbol: aapl, timeInForce: 'gtc', filledQty: 0, status: 'open', ...fields }
}

/** A cancellation's order as session events record it. */
const loggedSell: LoggedOrder = {
  id: 'o-1' as LoggedOrder['id'], symbol: aapl, side: 'sell', type: 'limit', timeInForce: 'gtc', qty: 2, limitPrice: 240, filledQty: 0,
  status: 'open',
}

describe('chartSeries', () => {
  it('maps bars to candles and volume and computes only the selected indicators with the shared functions', () => {
    const series = chartSeries(bars, ['sma', 'ema', 'rsi', 'macd', 'bollinger'])
    expect(series.candles[0]).toEqual({ time: start / 1000, open: 100, high: 102, low: 99, close: 101 })
    expect(series.volume[0]).toEqual({ time: start / 1000, value: 10, up: true })
    const closes = bars.map(bar => bar.c)
    expect(series.sma?.at(-1)?.value).toBe(sma(closes, 20).at(-1))
    expect(series.ema?.at(-1)?.value).toBe(ema(closes, 20).at(-1))
    expect(series.sma).toHaveLength(21)
    expect(series.bollinger?.upper).toHaveLength(21)
    expect(series.rsi?.length).toBeGreaterThan(0)
    expect(series.macd?.histogram.every(row => row.up === row.value >= 0)).toBe(true)
    expect(chartSeries(bars, [])).toEqual({ candles: series.candles, volume: series.volume })
  })

  it('colors a falling bar\'s volume down', () => {
    expect(chartSeries([{ t: start, o: 2, h: 2, l: 1, c: 1, v: 5 }], []).volume).toEqual([{ time: start / 1000, value: 5, up: false }])
  })
})

describe('legend and ask text', () => {
  it('reads the bar under the crosshair, or the last bar, with indicator values at that bar', () => {
    const series = chartSeries(bars, ['sma', 'bollinger'])
    const last = legendAt(bars, series)
    expect(last).toMatchObject({ time: bars[39]?.t, o: 139, c: 140, v: 49 })
    expect(last?.changePct).toBeCloseTo((140 - 139) / 139 * 100, 6)
    expect(last?.values.map(value => value.key)).toEqual(['sma', 'bollinger'])
    expect(last?.values[1]?.parts).toHaveLength(3)
    const early = legendAt(bars, series, (start + 2 * hour) / 1000)
    expect(early?.values).toEqual([])
    expect(legendAt([], chartSeries([], []))).toBeUndefined()
    expect(legendAt(bars, series, 1)).toBeUndefined()
  })

  it('reads every indicator and a zero open', () => {
    const all = chartSeries(bars, ['ema', 'rsi', 'macd'])
    expect(legendAt(bars, all)?.values.map(value => [value.key, value.parts.length])).toEqual([['ema', 1], ['rsi', 1], ['macd', 2]])
    const flat: Bar[] = [{ t: start, o: 0, h: 1, l: 0, c: 1, v: 1 }]
    expect(legendAt(flat, chartSeries(flat, []))?.changePct).toBe(0)
  })

  it('builds the composer draft from the selected bar', () => {
    const series = chartSeries(bars, ['sma'])
    const legend = legendAt(bars, series)
    if (legend === undefined) throw new Error('no legend')
    expect(askText(t, 'AAPL', '1h', legend)).toBe(
      `About AAPL 1h, the bar at 2026-10-08 04:00 UTC: open 139.00, high 141.00, low 138.00, close 140.00, volume 49, SMA 20 ${
        (legend.values[0]?.parts[0] ?? 0).toFixed(2)}.`)
    const bands = legendAt(bars, chartSeries(bars, ['bollinger']))
    if (bands === undefined) throw new Error('no legend')
    expect(askText(t, 'AAPL', '1h', bands)).toMatch(/, Bollinger 20, 2 [\d,.]+ \/ [\d,.]+ \/ [\d,.]+\.$/u)
  })
})

describe('overlays', () => {
  const proposal: TradingOrderProposal = {
    kind: 'order', proposalId: 'p-1' as TradingOrderProposal['proposalId'], source: 'dsh-agent', mode: 'paper',
    order: { symbol: aapl, side: 'buy', qty: 2, type: 'market', timeInForce: 'day' },
    rationale: 'r', quote: { bid: 1, ask: 2 }, marketOpen: true, referencePrice: 230.1, estimatedNotional: 460.2, equityPct: 0.0046,
    reduceOnly: false, plan: { type: 'limit', limitPrice: 232.4, timeInForce: 'day', capped: true }, priceIncrement: 0.01, checks: [],
  }
  const pending = (value: TradingOrderProposal): ProposalView => ({ proposal: value, phase: 'pending', filledQty: 0 })
  const marketPlan: TradingOrderProposal['plan'] = { type: 'market', timeInForce: 'day', capped: false }

  it('draws the position, open orders, the pending proposal, and level annotations for the charted ticker only', () => {
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false,
      positions: [
        { symbol: aapl, qty: 2, qtyAvailable: 2, avgEntryPrice: 228.1, currentPrice: 231.42, marketValue: 462.84, unrealizedPl: 6.64 },
        { symbol: { assetClass: 'equity', ticker: 'NVDA' }, qty: 1, qtyAvailable: 1, avgEntryPrice: 130, currentPrice: 131,
          marketValue: 131, unrealizedPl: 1 },
      ],
      orders: [
        order({ side: 'sell', type: 'limit', qty: 2, limitPrice: 240 }, 'o-1'),
        order({ symbol: { assetClass: 'equity', ticker: 'NVDA' }, side: 'sell', type: 'limit', qty: 1, limitPrice: 140 }, 'o-2'),
        order({ side: 'buy', type: 'market', timeInForce: 'day', qty: 1 }, 'o-3'),
      ],
      proposals: [
        pending(proposal),
        { proposal: { ...proposal, proposalId: 'p-2' as TradingOrderProposal['proposalId'] }, phase: 'rejected', filledQty: 0 },
        pending({ ...proposal, proposalId: 'p-3' as TradingOrderProposal['proposalId'], referencePrice: 0, plan: marketPlan }),
        pending({ ...proposal, proposalId: 'p-4' as TradingOrderProposal['proposalId'], order: { ...proposal.order, symbol: { ...aapl,
          ticker: 'NVDA' } } }),
        { proposal: { kind: 'cancel', proposalId: 'p-5' as TradingOrderProposal['proposalId'], source: 'dsh-agent', mode: 'paper',
          order: loggedSell, rationale: 'r' }, phase: 'pending', filledQty: 0 },
      ],
      annotations: [{ kind: 'level', label: 'Support', price: 225 }, { kind: 'zone', label: 'Z', low: 1, high: 2 }],
    })
    expect(lines).toEqual([
      { id: 'position', price: 228.1, title: 'Avg entry 228.10 · +$6.64', tone: 'position', style: 'dashed' },
      { id: 'order:o-1', price: 240, title: 'SELL 2 limit', tone: 'order', style: 'solid' },
      { id: 'proposal:p-1', price: 232.4, title: 'Proposed · BUY 2 limit 232.40', tone: 'proposal', style: 'dashed' },
      { id: 'annotation:0', price: 225, title: 'Agent: Support', tone: 'annotation', style: 'dotted' },
    ])
    expect(overlayLines({ ticker: 'AAPL', t, hidden: true, positions: [], orders: [], proposals: [],
      annotations: [{ kind: 'level', label: 'Support', price: 225 }] })).toEqual([])
  })

  it('names order types through the dictionary, stop prices included', () => {
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false, positions: [], proposals: [], annotations: [],
      orders: [
        order({ side: 'sell', type: 'stop_limit', qty: 1, stopPrice: 210, limitPrice: 209 }, 'o-4'),
        order({ side: 'sell', type: 'other', qty: 1, stopPrice: 205 }, 'o-5'),
      ],
    })
    expect(lines.map(line => [line.id, line.price, line.title])).toEqual([
      ['order:o-4:stop', 210, 'SELL 1 stop limit · stop'],
      ['order:o-4:limit', 209, 'SELL 1 stop limit · limit'],
      ['order:o-5', 205, 'SELL 1 other'],
    ])
  })

  it('marks an annotation that copies an order line\'s text as the agent\'s, with a style no order line uses', () => {
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false, positions: [], proposals: [pending(proposal)],
      orders: [order({ side: 'sell', type: 'stop', qty: 2, stopPrice: 220 }, 'o-9')],
      annotations: [{ kind: 'level', label: 'SELL 2 stop', price: 220 }, { kind: 'level', label: 'Proposed · BUY 2 limit 232.40',
        price: 232.4 }],
    })
    const orderLine = lines.find(line => line.tone === 'order')
    const copies = lines.filter(line => line.tone === 'annotation')
    expect(orderLine).toMatchObject({ title: 'SELL 2 stop', style: 'solid' })
    expect(copies).toEqual([
      { id: 'annotation:0', price: 220, title: 'Agent: SELL 2 stop', tone: 'annotation', style: 'dotted' },
      { id: 'annotation:1', price: 232.4, title: 'Agent: Proposed · BUY 2 limit 232.40', tone: 'annotation', style: 'dotted' },
    ])
    expect(lines.filter(line => line.tone !== 'annotation').every(line => line.style !== 'dotted')).toBe(true)
  })

  it('keeps an annotation label as plain text, markup and placeholders included', () => {
    const label = '<img src=x onerror=alert(1)> {label}'
    const [line] = overlayLines({ ticker: 'AAPL', t, hidden: false, positions: [], orders: [], proposals: [],
      annotations: [{ kind: 'level', label, price: 1 }] })
    expect(line?.title).toBe(`Agent: ${label}`)
  })

  it('shows notional orders and proposals in dollars, never as zero shares', () => {
    const notional: TradingOrderProposal = { ...proposal, proposalId: 'p-n' as TradingOrderProposal['proposalId'],
      order: { symbol: aapl, side: 'buy', notional: 500, type: 'market', timeInForce: 'day' } }
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false, positions: [], annotations: [],
      orders: [order({ side: 'buy', type: 'limit', timeInForce: 'day', notional: 500, qty: 0, limitPrice: 229 }, 'o-n')],
      proposals: [pending(notional)],
    })
    expect(lines.map(line => line.title)).toEqual(['BUY $500.00 limit', 'Proposed · BUY $500.00 limit 232.40'])
  })

  it('places a proposal at its planned limit price, else at its reference price', () => {
    const id = (value: string): TradingOrderProposal['proposalId'] => value as TradingOrderProposal['proposalId']
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false, positions: [], orders: [], annotations: [],
      proposals: [
        pending({ ...proposal, proposalId: id('p-m'), plan: marketPlan }),
        pending({ ...proposal, proposalId: id('p-s'), plan: { type: 'stop', stopPrice: 228, timeInForce: 'day', capped: false } }),
        pending({ ...proposal, proposalId: id('p-sl'),
          plan: { type: 'stop_limit', stopPrice: 228, limitPrice: 227.5, timeInForce: 'gtc', capped: false } }),
      ],
    })
    expect(lines.map(line => [line.price, line.title])).toEqual([
      [230.1, 'Proposed · BUY 2'],
      [230.1, 'Proposed · BUY 2'],
      [227.5, 'Proposed · BUY 2 stop limit 227.50'],
    ])
  })

  it('skips a pending proposal whose recorded order is missing its symbol or side', () => {
    // Session logs are not validated on read: a recorded proposal's order may lack any field (carry C4).
    const recorded = (fields: object): TradingOrderProposal => Object.assign({ ...proposal }, { order: fields })
    const broken = [
      recorded({ side: 'buy', qty: 1 }),
      recorded({ symbol: aapl, qty: 1 }),
      recorded({ symbol: {}, side: 'buy' }),
      recorded({ symbol: aapl, side: 'buy' }),
    ]
    const lines = overlayLines({ ticker: 'AAPL', t, hidden: false, positions: [], orders: [], annotations: [],
      proposals: broken.map(pending) })
    expect(lines.map(line => line.title)).toEqual(['Proposed · BUY — limit 232.40'])
  })

  it('ignores recorded proposal numbers that are not finite positive numbers', () => {
    const recorded = (fields: object): TradingOrderProposal => Object.assign({ ...proposal }, fields)
    const lines = overlayLines({
      ticker: 'AAPL', t, hidden: false, positions: [], orders: [], annotations: [],
      proposals: [
        recorded({ referencePrice: '230', plan: marketPlan }),
        recorded({ referencePrice: Number.NaN, plan: { ...marketPlan, type: 'limit', limitPrice: '232' } }),
        recorded({ order: { ...proposal.order, qty: '2' }, plan: { ...marketPlan, type: 'limit', limitPrice: Infinity } }),
        recorded({ order: { ...proposal.order, qty: -1, notional: '500' } }),
        recorded({ plan: { ...marketPlan, limitPrice: 231 } }),
      ].map(pending),
    })
    expect(lines.map(line => [line.price, line.title])).toEqual([
      [230.1, 'Proposed · BUY —'],
      [232.4, 'Proposed · BUY — limit 232.40'],
      [230.1, 'Proposed · BUY 2'],
    ])
  })

  it('places fills on the candle containing them, sorted, and skips fills before the first bar', () => {
    expect(fillMarkers([
      { t: start + 5 * hour + 60_000, side: 'sell', price: 105, qty: 1 },
      { t: start + 2 * hour, side: 'buy', price: 102, qty: 0.5 },
      { t: start - hour, side: 'buy', price: 1, qty: 1 },
    ], bars, '1h', t)).toEqual([
      { time: (start + 2 * hour) / 1000, side: 'buy', text: 'BUY 0.5' },
      { time: (start + 5 * hour) / 1000, side: 'sell', text: 'SELL 1' },
    ])
  })

  it('words fill markers through the dictionary', () => {
    const swapped = makeTranslate({ 'fill.marker': '{qty} × {side}' }, en)
    expect(fillMarkers([{ t: start, side: 'buy', price: 100, qty: 3 }], bars, '1h', swapped).map(mark => mark.text)).toEqual(['3 × BUY'])
  })

  it('places a fill after the last bar only inside that bar\'s period on intraday charts', () => {
    const lastStart = start + 39 * hour
    const fills = [
      { t: lastStart + hour - 1, side: 'buy', price: 140, qty: 1 },
      { t: lastStart + hour, side: 'sell', price: 141, qty: 1 },
    ] as const
    expect(fillMarkers(fills, bars, '1h', t)).toEqual([{ time: lastStart / 1000, side: 'buy', text: 'BUY 1' }])
    expect(fillMarkers(fills, bars, '1D', t).map(mark => mark.text)).toEqual(['BUY 1', 'SELL 1'])
    expect(fillMarkers(fills, [], '1h', t)).toEqual([])
  })

  it('turns zones, trend lines, and notes into shapes with the agent prefix, and hides them on request', () => {
    const annotations: readonly ChartAnnotation[] = [
      { kind: 'level', label: 'L', price: 1 },
      { kind: 'zone', label: 'Demand', low: 61_500, high: 62_000 },
      { kind: 'trend', label: 'Higher lows', from: { t: start, price: 100 }, to: { t: start + hour, price: 110 } },
      { kind: 'note', label: 'EMA reclaim', at: { t: start, price: 101 } },
    ]
    expect(annotationShapes(annotations, false, t)).toEqual([
      { kind: 'zone', id: 'annotation:1', low: 61_500, high: 62_000, label: 'Agent: Demand', style: 'dotted' },
      { kind: 'trend', id: 'annotation:2', from: { time: start / 1000, price: 100 }, to: { time: (start + hour) / 1000, price: 110 },
        label: 'Agent: Higher lows', style: 'dotted' },
      { kind: 'note', id: 'annotation:3', at: { time: start / 1000, price: 101 }, label: 'Agent: EMA reclaim', style: 'dotted' },
    ])
    expect(annotationShapes(annotations, true, t)).toEqual([])
  })

  it('prefixes a shape whose label copies an order line\'s text', () => {
    const shapes = annotationShapes([
      { kind: 'zone', label: 'SELL 2 stop', low: 219, high: 221 },
      { kind: 'trend', label: 'SELL 2 stop', from: { t: start, price: 220 }, to: { t: start + hour, price: 220 } },
      { kind: 'note', label: 'SELL 2 stop', at: { t: start, price: 220 } },
    ], false, t)
    expect(shapes.map(shape => shape.kind === 'session' ? [] : [shape.label, shape.style]))
      .toEqual(Array.from({ length: 3 }, () => ['Agent: SELL 2 stop', 'dotted']))
  })
})

describe('session shading', () => {
  it('knows regular US equity hours in New York time across daylight saving', () => {
    expect(isRegularHours(Date.UTC(2026, 9, 6, 13, 30))).toBe(true)
    expect(isRegularHours(Date.UTC(2026, 9, 6, 13, 29))).toBe(false)
    expect(isRegularHours(Date.UTC(2026, 9, 6, 19, 59))).toBe(true)
    expect(isRegularHours(Date.UTC(2026, 9, 6, 20, 0))).toBe(false)
    expect(isRegularHours(Date.UTC(2026, 11, 7, 14, 30))).toBe(true)
    expect(isRegularHours(Date.UTC(2026, 11, 7, 14, 29))).toBe(false)
  })

  it('shades runs of extended-hours bars on intraday stock charts only', () => {
    const quarter = 900_000
    const day = Array.from({ length: 8 }, (_, i) => ({ t: Date.UTC(2026, 9, 6, 12, 45) + i * quarter, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    expect(sessionShapes(day, '15m', 'equity')).toEqual([
      { kind: 'session', id: `session:${String(day[0]?.t)}`, from: (day[0]?.t ?? 0) / 1000, to: (day[2]?.t ?? 0) / 1000 },
    ])
    expect(sessionShapes(day, '15m', 'crypto')).toEqual([])
    expect(sessionShapes(day, '1D', 'equity')).toEqual([])
  })

  it('shades only bars whose whole period lies outside regular hours', () => {
    const at = (h: number, m = 0): Bar => ({ t: Date.UTC(2026, 9, 6, h, m), o: 1, h: 1, l: 1, c: 1, v: 1 })
    // 1h bars at 08:00, 09:00 (holds the 09:30 open), 15:00, and 16:00 New York time.
    const hourly = [at(12), at(13), at(19), at(20)]
    expect(sessionShapes(hourly, '1h', 'equity')).toEqual([
      { kind: 'session', id: `session:${String(at(12).t)}`, from: at(12).t / 1000, to: at(12).t / 1000 },
      { kind: 'session', id: `session:${String(at(20).t)}`, from: at(20).t / 1000, to: at(20).t / 1000 },
    ])
    // 4h bars at 04:00, 08:00 (holds the open), 12:00, and 16:00 New York time.
    const fourHourly = [at(8), at(12), at(16), at(20)]
    expect(sessionShapes(fourHourly, '4h', 'equity').map(shape => shape.id)).toEqual([`session:${String(at(8).t)}`,
      `session:${String(at(20).t)}`])
  })

  it('closes a run that reaches the last bar', () => {
    const evening = [Date.UTC(2026, 9, 6, 19, 45), Date.UTC(2026, 9, 6, 20, 0), Date.UTC(2026, 9, 6, 20, 15)]
      .map(time => ({ t: time, o: 1, h: 1, l: 1, c: 1, v: 1 }))
    expect(sessionShapes(evening, '15m', 'equity')).toEqual([
      { kind: 'session', id: `session:${String(evening[1]?.t)}`, from: (evening[1]?.t ?? 0) / 1000, to: (evening[2]?.t ?? 0) / 1000 },
    ])
  })
})
