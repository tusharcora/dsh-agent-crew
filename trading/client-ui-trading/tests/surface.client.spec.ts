// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeSeries {
  data: unknown[]
  lines: { price: number; title: string; color: string; lineStyle: number }[]
  removedLines: number
  primitives: unknown[]
  options: unknown[]
}
const state = vi.hoisted(() => ({
  added: [] as { type: string; options: unknown; pane: number | undefined; series: FakeSeries }[], removed: 0,
  panes: 1, removedPanes: [] as number[], crosshair: undefined as ((param: { time?: unknown }) => void) | undefined,
  range: undefined as ((range: { from: number; to: number } | null) => void) | undefined,
  visible: { from: 5, to: 50 } as { from: number; to: number } | null,
  setRange: [] as { from: number; to: number }[], markers: new Array<unknown>(), options: new Array<unknown>(), removedChart: false,
}))
vi.mock('lightweight-charts', () => {
  const makeSeries = (): FakeSeries & Record<string, unknown> => {
    const series: FakeSeries & Record<string, unknown> = { data: [], lines: [], removedLines: 0, primitives: [], options: [] }
    series.setData = (rows: unknown[]) => { series.data = rows }
    series.createPriceLine = (line: FakeSeries['lines'][number]) => { series.lines.push(line); return line }
    series.removePriceLine = () => { series.removedLines++ }
    series.attachPrimitive = (primitive: unknown) => { series.primitives.push(primitive) }
    series.applyOptions = (options: unknown) => { series.options.push(options) }
    return series
  }
  const chart = {
    addSeries: (type: string, options: unknown, pane?: number) => {
      const series = makeSeries()
      state.added.push({ type, options, pane, series })
      if (pane !== undefined && pane + 1 > state.panes) state.panes = pane + 1
      return series
    },
    removeSeries: () => { state.removed++ },
    panes: () => Array.from({ length: state.panes }),
    removePane: (index: number) => { state.removedPanes.push(index); state.panes-- },
    priceScale: () => ({ applyOptions: (options: unknown) => { state.options.push(options) } }),
    applyOptions: (options: unknown) => { state.options.push(options) },
    subscribeCrosshairMove: (handler: (param: { time?: unknown }) => void) => { state.crosshair = handler },
    unsubscribeCrosshairMove: () => { state.crosshair = undefined },
    timeScale: () => ({
      subscribeVisibleLogicalRangeChange: (handler: (range: { from: number; to: number } | null) => void) => { state.range = handler },
      unsubscribeVisibleLogicalRangeChange: () => { state.range = undefined },
      getVisibleLogicalRange: () => state.visible,
      setVisibleLogicalRange: (range: { from: number; to: number }) => { state.setRange.push(range) },
    }),
    remove: () => { state.removedChart = true },
  }
  return {
    createChart: vi.fn(() => chart),
    createSeriesMarkers: vi.fn(() => ({ setMarkers: (markers: unknown[]) => { state.markers = markers } })),
    CandlestickSeries: 'Candlestick', HistogramSeries: 'Histogram', LineSeries: 'Line',
    LineStyle: { Solid: 0, Dotted: 1, Dashed: 2 }, ColorType: { Solid: 'solid' },
  }
})

const { coverPrices, createChartSurface, LINE_STYLES, readPalette, RIGHT_OFFSET_BARS } = await import('../src/client/chart/surface.ts')
const { chartSeries } = await import('../src/client/chart/model.ts')
const { createChart, LineStyle } = await import('lightweight-charts')

const bars = Array.from({ length: 40 }, (_, i) => ({ t: i * 3_600_000, o: 1 + i, h: 2 + i, l: i, c: 1.5 + i, v: 10 }))

beforeEach(() => {
  state.added = []; state.removed = 0; state.panes = 1; state.removedPanes = []; state.setRange = []; state.markers = []
  state.visible = { from: 5, to: 50 }; state.options = []
})

/** A container whose chart tokens resolve to `{token}-{suffix}`. */
function themed(suffix: string): HTMLElement {
  const element = document.createElement('div')
  for (const token of ['text', 'grid', 'up', 'down', 'sma', 'ema', 'band', 'oscillator', 'signal', 'position', 'order', 'proposal',
    'annotation', 'zone', 'session']) {
    element.style.setProperty(`--trading-chart-${token}`, ` ${token}-${suffix} `)
  }
  return element
}

describe('LINE_STYLES', () => {
  it('strokes agent annotations dotted, positions and proposals dashed, and orders solid', () => {
    expect(LINE_STYLES).toEqual({ solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted })
  })
})

describe('coverPrices', () => {
  const candles = { priceRange: { minValue: 62_600, maxValue: 62_950 }, margins: { above: 4, below: 4 } }

  it('widens the candle range to a line below it and keeps the margins', () => {
    expect(coverPrices(candles, [62_000])).toEqual({ priceRange: { minValue: 62_000, maxValue: 62_950 }, margins: { above: 4, below: 4 } })
    expect(coverPrices(candles, [63_500, 62_700])).toEqual(expect.objectContaining({ priceRange: { minValue: 62_600, maxValue: 63_500 } }))
  })

  it('covers agent prices only within half the candle span beyond either edge, and user prices anywhere', () => {
    const base = { priceRange: { minValue: 62_800, maxValue: 62_900 } }
    expect(coverPrices(base, [], [50_000, 1e9])).toBe(base)
    expect(coverPrices(base, [], [62_750, 62_950])).toEqual({ priceRange: { minValue: 62_750, maxValue: 62_950 } })
    expect(coverPrices(base, [], [62_749.99, 62_950.01])).toBe(base)
    expect(coverPrices(base, [50_000], [40_000])).toEqual({ priceRange: { minValue: 50_000, maxValue: 62_900 } })
  })

  it('keeps the candle range without lines and adds nothing without data', () => {
    expect(coverPrices(candles, [])).toBe(candles)
    expect(coverPrices(null, [62_000])).toBeNull()
    const empty = { priceRange: null }
    expect(coverPrices(empty, [62_000])).toBe(empty)
  })
})

describe('readPalette', () => {
  it('reads each chart token trimmed, and an unset token as empty', () => {
    expect(readPalette(themed('a'))).toEqual(expect.objectContaining({ text: 'text-a', annotation: 'annotation-a', session: 'session-a' }))
    expect(readPalette(document.createElement('div')).text).toBe('')
  })
})

describe('createChartSurface', () => {
  it('creates candles and volume, then adds and removes indicator series and panes as the selection changes', () => {
    const element = document.createElement('div')
    const surface = createChartSurface(element, readPalette(element))
    expect(state.added.map(entry => entry.type)).toEqual(['Candlestick', 'Histogram'])
    surface.setSeries(chartSeries(bars, ['ema', 'rsi', 'macd']), 0)
    expect(state.added.slice(2).map(entry => [entry.type, entry.pane])).toEqual([
      ['Line', 0], ['Line', 1], ['Line', 2], ['Line', 2], ['Histogram', 2],
    ])
    surface.setSeries(chartSeries(bars.slice(1), ['ema', 'rsi', 'macd']), 0)
    expect(state.added).toHaveLength(8)
    expect(state.removed).toBe(1)
    expect(state.added[3]?.series.data).toHaveLength(chartSeries(bars.slice(1), ['rsi']).rsi?.length ?? -1)
    surface.setSeries(chartSeries(bars, ['sma', 'bollinger']), 0)
    expect(state.removed).toBe(6)
    expect(state.removedPanes).toEqual([2, 1])
    expect(state.setRange).toEqual([])
    surface.setSeries(chartSeries(bars, ['sma', 'bollinger']), 3)
    expect(state.setRange).toEqual([{ from: 8, to: 53 }])
    state.visible = null
    surface.setSeries(chartSeries(bars, ['sma', 'bollinger']), 3)
    expect(state.setRange).toHaveLength(1)
    surface.remove()
    expect(state.removedChart).toBe(true)
  })

  it('replaces price lines, sets markers, attaches the shapes primitive, and reports crosshair and left edge', () => {
    const surface = createChartSurface(document.createElement('div'), readPalette(themed('a')))
    const candles = state.added[0]?.series
    surface.setLines([{ id: 'position', price: 10, title: 'Avg', tone: 'position', style: 'dashed' }])
    surface.setLines([{ id: 'order:1', price: 12, title: 'SELL 1 limit', tone: 'order', style: 'solid' },
      { id: 'annotation:0', price: 12, title: 'Agent: SELL 1 limit', tone: 'annotation', style: 'dotted' }])
    expect(candles?.removedLines).toBe(1)
    expect(candles?.lines.map(line => [line.price, line.lineStyle, line.color])).toEqual([
      [10, 2, 'position-a'], [12, 0, 'order-a'], [12, 1, 'annotation-a'],
    ])
    surface.setMarkers([{ time: 7, side: 'buy', text: 'BUY 1' }, { time: 9, side: 'sell', text: 'SELL 1' }])
    expect(state.markers).toEqual([
      expect.objectContaining({ time: 7, position: 'belowBar', shape: 'arrowUp', color: 'up-a', text: 'BUY 1' }),
      expect.objectContaining({ time: 9, position: 'aboveBar', shape: 'arrowDown', color: 'down-a', text: 'SELL 1' }),
    ])
    expect(candles?.primitives).toHaveLength(1)
    surface.setShapes([])
    const times: (number | undefined)[] = []
    const off = surface.onCrosshair((time) => { times.push(time) })
    state.crosshair?.({ time: 42 })
    state.crosshair?.({})
    state.crosshair?.({ time: '2026-10-06' })
    expect(times).toEqual([42, undefined, undefined])
    off()
    expect(state.crosshair).toBeUndefined()
    let edges = 0
    const offEdge = surface.onReachLeft(() => { edges++ })
    state.range?.({ from: 2, to: 40 })
    state.range?.({ from: 30, to: 70 })
    state.range?.(null)
    expect(edges).toBe(1)
    offEdge()
    expect(state.range).toBeUndefined()
  })

  it('keeps empty bars right of the newest candle', () => {
    createChartSurface(document.createElement('div'), readPalette(themed('a')))
    expect(RIGHT_OFFSET_BARS).toBeGreaterThanOrEqual(3)
    expect(vi.mocked(createChart).mock.lastCall?.[1]?.timeScale?.rightOffset).toBe(RIGHT_OFFSET_BARS)
  })

  it('fits the candle scale to cover the drawn price lines and refits it when the lines change', () => {
    createChartSurface(document.createElement('div'), readPalette(themed('a')))
    const entry = state.added[0]
    const provider = (entry?.options as { autoscaleInfoProvider: (original: () => unknown) => unknown }).autoscaleInfoProvider
    const candles = { priceRange: { minValue: 62_600, maxValue: 62_950 } }
    expect(provider(() => candles)).toBe(candles)
    const surface = createChartSurface(document.createElement('div'), readPalette(themed('a')))
    const series = state.added[2]?.series
    const next = (state.added[2]?.options as { autoscaleInfoProvider: (original: () => unknown) => unknown }).autoscaleInfoProvider
    surface.setLines([{ id: 'order:1', price: 62_000, title: 'BUY 0.0002 limit', tone: 'order', style: 'solid' }])
    expect(next(() => candles)).toEqual({ priceRange: { minValue: 62_000, maxValue: 62_950 } })
    expect(series?.options).toEqual([{ autoscaleInfoProvider: next }])
    surface.setLines([])
    expect(next(() => candles)).toBe(candles)
  })

  it('keeps far-off agent levels and shapes out of the candle scale but covers user lines anywhere', () => {
    const surface = createChartSurface(document.createElement('div'), readPalette(themed('a')))
    const series = state.added[0]?.series
    const provider = (state.added[0]?.options as { autoscaleInfoProvider: (original: () => unknown) => unknown }).autoscaleInfoProvider
    const candles = { priceRange: { minValue: 62_800, maxValue: 62_900 } }
    surface.setLines([{ id: 'annotation:0', price: 50_000, title: 'Agent: Floor', tone: 'annotation', style: 'dotted' }])
    surface.setShapes([{ kind: 'zone', id: 'annotation:1', low: 62_000, high: 1e9, label: 'Agent: Sky', style: 'dotted' }])
    expect(provider(() => candles)).toBe(candles)
    surface.setLines([
      { id: 'annotation:0', price: 62_950, title: 'Agent: Cap', tone: 'annotation', style: 'dotted' },
      { id: 'order:1', price: 50_000, title: 'BUY 0.0002 limit', tone: 'order', style: 'solid' },
    ])
    expect(provider(() => candles)).toEqual({ priceRange: { minValue: 50_000, maxValue: 62_950 } })
    surface.setLines([])
    surface.setShapes([
      { kind: 'zone', id: 'annotation:1', low: 62_760, high: 62_880, label: 'Agent: Demand', style: 'dotted' },
      { kind: 'trend', id: 'annotation:2', from: { time: 1, price: 62_820 }, to: { time: 2, price: 70_000 }, label: 'Agent: Up',
        style: 'dotted' },
      { kind: 'note', id: 'annotation:3', at: { time: 1, price: 62_940 }, label: 'Agent: Here', style: 'dotted' },
      { kind: 'session', id: 'session:0', from: 1, to: 2 },
    ])
    expect(provider(() => candles)).toEqual({ priceRange: { minValue: 62_760, maxValue: 62_940 } })
    expect(series?.options.at(-1)).toEqual({ autoscaleInfoProvider: provider })
  })

  it('recolors the chart, the drawn series, the price lines, and the markers when the palette changes', () => {
    const surface = createChartSurface(document.createElement('div'), readPalette(themed('a')))
    surface.setPalette(readPalette(themed('b')))
    expect(state.options).toEqual(expect.arrayContaining([expect.objectContaining({ layout: { textColor: 'text-b' } })]))
    expect(state.added[0]?.series.options[0]).toEqual(expect.objectContaining({ upColor: 'up-b' }))
    expect(state.added).toHaveLength(2)
    surface.setSeries(chartSeries(bars, ['sma', 'rsi']), 0)
    surface.setLines([{ id: 'position', price: 10, title: 'Avg', tone: 'position', style: 'dashed' }])
    surface.setMarkers([{ time: 7, side: 'buy', text: 'BUY 1' }])
    surface.setPalette(readPalette(themed('c')))
    const added = state.added.slice(4).map(entry => [entry.type, entry.options])
    expect(added).toEqual([
      ['Line', expect.objectContaining({ color: 'sma-c' })], ['Line', expect.objectContaining({ color: 'oscillator-c' })],
    ])
    expect(state.added[1]?.series.data[0]).toEqual(expect.objectContaining({ color: 'up-c' }))
    expect(state.added[0]?.series.lines.at(-1)).toEqual(expect.objectContaining({ color: 'position-c' }))
    expect(state.markers).toEqual([expect.objectContaining({ color: 'up-c' })])
  })
})
