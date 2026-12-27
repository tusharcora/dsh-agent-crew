/** The chart adapter: one lightweight-charts chart per Trading tab, driven by the pure chart model. */
import {
  type AutoscaleInfo, type AutoscaleInfoProvider, CandlestickSeries, ColorType, createChart, createSeriesMarkers,
  HistogramSeries, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, LineSeries, LineStyle,
  type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts'
import type { ChartSeries, FillMarker, LineRow, LineStyleName, PriceLine, Shape, VolumeRow } from './model.ts'
import { type ShapePalette, shapePrices, ShapesPrimitive } from './shapes.ts'

/** Resolved colors; read from the container's tokens because canvas drawing needs concrete values. */
export interface ChartPalette {
  readonly text: string
  readonly grid: string
  readonly up: string
  readonly down: string
  readonly sma: string
  readonly ema: string
  readonly band: string
  readonly oscillator: string
  readonly signal: string
  readonly position: string
  readonly order: string
  readonly proposal: string
  readonly annotation: string
  readonly zone: string
  readonly session: string
}

/**
 * Read the chart colors from the container's `--trading-chart-{key}` custom properties (`Chart.module.css` maps them to
 * `--dsw-*` tokens).
 * @param element - chart container.
 * @returns the palette; an unset token reads as an empty string, which lightweight-charts treats as its default color.
 */
export function readPalette(element: HTMLElement): ChartPalette {
  const style = getComputedStyle(element)
  const read = (key: keyof ChartPalette): string => style.getPropertyValue(`--trading-chart-${key}`).trim()
  return {
    text: read('text'), grid: read('grid'), up: read('up'), down: read('down'), sma: read('sma'), ema: read('ema'), band: read('band'),
    oscillator: read('oscillator'), signal: read('signal'), position: read('position'), order: read('order'),
    proposal: read('proposal'), annotation: read('annotation'), zone: read('zone'), session: read('session'),
  }
}

/** What the chart component drives. */
export interface ChartSurface {
  /** @param palette - new colors; everything already drawn is recolored. */
  setPalette(palette: ChartPalette): void
  /** @param series - every row set. @param shift - bars prepended since the last call; the visible range moves by this many. */
  setSeries(series: ChartSeries, shift: number): void
  /** @param lines - replace the horizontal price lines on the candles. */
  setLines(lines: readonly PriceLine[]): void
  /** @param markers - replace the fill markers; sorted by time. */
  setMarkers(markers: readonly FillMarker[]): void
  /** @param shapes - replace the agent shapes and session bands. */
  setShapes(shapes: readonly Shape[]): void
  /** @param listener - receives the crosshair's bar time in UTC seconds, or undefined. @returns the disposer. */
  onCrosshair(listener: (time: number | undefined) => void): () => void
  /** @param listener - called when the visible range nears the oldest bar. @returns the disposer. */
  onReachLeft(listener: () => void): () => void
  /** Destroy the chart and its canvas. */
  remove(): void
}

/** Creates a surface in a container. */
export type ChartSurfaceFactory = (element: HTMLElement, palette: ChartPalette) => ChartSurface

/** Empty bars kept right of the newest candle, so the newest fill marker's label is not clipped. */
export const RIGHT_OFFSET_BARS = 6

/** How far beyond the candle range, as a share of its span on each side, an agent price is still covered. */
export const AGENT_REACH = 0.5

/**
 * Widen an autoscale range to cover price lines and agent drawings. The user's own state (an order, position, or proposal
 * line) is always covered; an agent level, zone, trend line, or note is covered only within `AGENT_REACH` of the candle
 * range's span beyond either edge, so a far-off annotation cannot squash the candles (it is clipped instead).
 * @param base - the candles' own range; null while there is no data.
 * @param prices - prices of the order, position, and proposal lines.
 * @param agentPrices - prices of the agent's levels and shapes.
 * @returns the widened range, or `base` when there is no data or nothing to cover.
 */
export function coverPrices(base: AutoscaleInfo | null, prices: readonly number[], agentPrices: readonly number[] = []):
  AutoscaleInfo | null {
  if (base === null || base.priceRange === null) return base
  const { minValue, maxValue } = base.priceRange
  const reach = (maxValue - minValue) * AGENT_REACH
  const covered = [...prices, ...agentPrices.filter(price => price >= minValue - reach && price <= maxValue + reach)]
  if (covered.length === 0) return base
  return {
    ...base,
    priceRange: { minValue: Math.min(minValue, ...covered), maxValue: Math.max(maxValue, ...covered) },
  }
}

/** Bars from the left edge at which older history is requested. */
const LEFT_EDGE = 10

/** lightweight-charts styles per line style; dotted is used only for the agent's annotations. */
export const LINE_STYLES: Readonly<Record<LineStyleName, LineStyle>> = {
  solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted,
}

const time = (value: number): UTCTimestamp => value as UTCTimestamp
const line = (rows: readonly LineRow[]) => rows.map(row => ({ time: time(row.time), value: row.value }))
const histogram = (rows: readonly VolumeRow[], up: string, down: string) =>
  rows.map(row => ({ time: time(row.time), value: row.value, color: row.up ? up : down }))
const shapeColors = (palette: ChartPalette): ShapePalette =>
  ({ zone: palette.zone, trend: palette.annotation, note: palette.annotation, session: palette.session, text: palette.text })

/**
 * Create a chart in a container.
 * @param element - container; the chart sizes itself to it.
 * @param initial - colors.
 * @returns the surface.
 */
export const createChartSurface: ChartSurfaceFactory = (element, initial) => {
  let palette = initial
  const chart: IChartApi = createChart(element, {
    autoSize: true,
    layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: palette.text, attributionLogo: true },
    grid: { vertLines: { color: palette.grid }, horzLines: { color: palette.grid } },
    timeScale: { timeVisible: true, borderVisible: false, rightOffset: RIGHT_OFFSET_BARS },
    rightPriceScale: { borderVisible: false },
  })
  let linePrices: readonly number[] = []
  let agentLinePrices: readonly number[] = []
  let agentShapePrices: readonly number[] = []
  // Price lines and the shapes primitive take no part in autoscale on their own; the candle range is widened to cover them.
  const autoscaleInfoProvider: AutoscaleInfoProvider = original =>
    coverPrices(original(), linePrices, [...agentLinePrices, ...agentShapePrices])
  // Re-applying the provider invalidates the scale, so it is fitted again with the new prices.
  const refit = (): void => { candles.applyOptions({ autoscaleInfoProvider }) }
  const candles = chart.addSeries(CandlestickSeries, { upColor: palette.up, downColor: palette.down, wickUpColor: palette.up,
    wickDownColor: palette.down, borderVisible: false, autoscaleInfoProvider }, 0)
  const volume = chart.addSeries(HistogramSeries, { priceScaleId: 'volume', priceFormat: { type: 'volume' } }, 0)
  chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } })
  const markers: ISeriesMarkersPluginApi<Time> = createSeriesMarkers(candles, [])
  const shapes = new ShapesPrimitive(shapeColors(palette))
  candles.attachPrimitive(shapes)
  let overlays: ISeriesApi<SeriesType>[] = []
  let panes: ISeriesApi<SeriesType>[] = []
  let paneKey = ''
  let priceLines: IPriceLine[] = []
  // The last inputs, redrawn in the new colors when the palette changes.
  let drawn: { series?: ChartSeries; lines: readonly PriceLine[]; markers: readonly FillMarker[] } = { lines: [], markers: [] }

  const replaceOverlays = (series: ChartSeries): void => {
    for (const item of overlays) chart.removeSeries(item)
    overlays = []
    const add = (rows: readonly LineRow[] | undefined, color: string): void => {
      if (rows === undefined) return
      const item = chart.addSeries(LineSeries, { color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false }, 0)
      item.setData(line(rows))
      overlays.push(item)
    }
    add(series.sma, palette.sma)
    add(series.ema, palette.ema)
    add(series.bollinger?.upper, palette.band)
    add(series.bollinger?.middle, palette.band)
    add(series.bollinger?.lower, palette.band)
  }

  const removePanes = (): void => {
    for (const item of panes) chart.removeSeries(item)
    panes = []
    for (let index = chart.panes().length - 1; index >= 1; index--) chart.removePane(index)
  }

  // Oscillators get their own panes below the candles; their series are reused while the selection keeps the same panes.
  const replacePanes = (series: ChartSeries): void => {
    const key = `${String(series.rsi !== undefined)}:${String(series.macd !== undefined)}`
    if (key !== paneKey) {
      removePanes()
      paneKey = key
    }
    const ensure = (position: number, type: typeof LineSeries | typeof HistogramSeries, pane: number, options: object) => {
      let item = panes[position]
      if (item === undefined) {
        item = chart.addSeries(type, options, pane)
        panes[position] = item
      }
      return item
    }
    let pane = 1
    let position = 0
    if (series.rsi !== undefined) {
      ensure(position++, LineSeries, pane, { color: palette.oscillator, lineWidth: 1 }).setData(line(series.rsi))
      pane++
    }
    if (series.macd !== undefined) {
      ensure(position++, LineSeries, pane, { color: palette.oscillator, lineWidth: 1 }).setData(line(series.macd.macd))
      ensure(position++, LineSeries, pane, { color: palette.signal, lineWidth: 1 }).setData(line(series.macd.signal))
      ensure(position++, HistogramSeries, pane, {}).setData(histogram(series.macd.histogram, palette.up, palette.down))
    }
  }

  const surface: ChartSurface = {
    setPalette(next) {
      palette = next
      chart.applyOptions({ layout: { textColor: next.text }, grid: { vertLines: { color: next.grid }, horzLines: { color: next.grid } } })
      candles.applyOptions({ upColor: next.up, downColor: next.down, wickUpColor: next.up, wickDownColor: next.down })
      shapes.setPalette(shapeColors(next))
      if (drawn.series !== undefined) {
        // Pane series take their colors at creation; rebuild them.
        paneKey = ''
        surface.setSeries(drawn.series, 0)
      }
      surface.setLines(drawn.lines)
      surface.setMarkers(drawn.markers)
    },
    setSeries(series, shift) {
      drawn = { ...drawn, series }
      const range = shift > 0 ? chart.timeScale().getVisibleLogicalRange() : null
      candles.setData(series.candles.map(row => ({ ...row, time: time(row.time) })))
      volume.setData(histogram(series.volume, palette.up, palette.down))
      shapes.setTimes(series.candles.map(row => row.time))
      replaceOverlays(series)
      replacePanes(series)
      if (range !== null) chart.timeScale().setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift })
    },
    setLines(lines) {
      drawn = { ...drawn, lines }
      for (const existing of priceLines) candles.removePriceLine(existing)
      priceLines = lines.map(item => candles.createPriceLine({
        price: item.price, title: item.title, color: palette[item.tone], lineWidth: 1,
        lineStyle: LINE_STYLES[item.style], axisLabelVisible: true,
      }))
      linePrices = lines.filter(item => item.tone !== 'annotation').map(item => item.price)
      agentLinePrices = lines.filter(item => item.tone === 'annotation').map(item => item.price)
      refit()
    },
    setMarkers(list) {
      drawn = { ...drawn, markers: list }
      markers.setMarkers(list.map(marker => ({
        time: time(marker.time), position: marker.side === 'buy' ? 'belowBar' : 'aboveBar',
        shape: marker.side === 'buy' ? 'arrowUp' : 'arrowDown', color: marker.side === 'buy' ? palette.up : palette.down, text: marker.text,
      })))
    },
    setShapes(list) {
      shapes.set(list)
      agentShapePrices = shapePrices(list)
      refit()
    },
    onCrosshair(listener) {
      const handler = (param: { time?: Time }): void => { listener(typeof param.time === 'number' ? param.time : undefined) }
      chart.subscribeCrosshairMove(handler)
      return () => { chart.unsubscribeCrosshairMove(handler) }
    },
    onReachLeft(listener) {
      const handler = (range: { from: number; to: number } | null): void => { if (range !== null && range.from < LEFT_EDGE) listener() }
      chart.timeScale().subscribeVisibleLogicalRangeChange(handler)
      return () => { chart.timeScale().unsubscribeVisibleLogicalRangeChange(handler) }
    },
    remove() { chart.remove() },
  }
  return surface
}
