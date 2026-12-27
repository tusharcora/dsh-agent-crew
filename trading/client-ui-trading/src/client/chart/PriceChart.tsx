/** The Trading tab's price chart: the surface lifecycle, the crosshair legend, history paging, and Ask about this bar. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Bar, Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { IndicatorName } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { percent, price } from '../format.ts'
import type { BarsState } from '../sources.ts'
import {
  chartSeries, type FillMarker, indicatorLabel, type Legend, legendAt, type PriceLine, type Shape, type Translate,
} from './model.ts'
import { type ChartSurface, type ChartSurfaceFactory, readPalette } from './surface.ts'
import css from './Chart.module.css'

/** Chart inputs; every overlay is computed by the panel from the desk, the projection, and the view state. */
export interface PriceChartProps {
  readonly bars: BarsState
  readonly indicators: readonly IndicatorName[]
  readonly lines: readonly PriceLine[]
  readonly markers: readonly FillMarker[]
  readonly shapes: readonly Shape[]
  /** Changes when the application theme changes; the chart re-reads its colors. */
  readonly themeKey: string
  readonly symbol: string
  /** With `symbol`, names the charted bars; a change drops the hovered and pinned bar. */
  readonly timeframe: Timeframe
  /** Called once per surface; a new factory replaces the chart. */
  readonly createSurface: ChartSurfaceFactory
  /** Called when the user scrolls near the oldest bar. */
  readonly onReachLeft: () => void
  /** Called with the pinned bar (or the hovered or last bar) when the user asks about it. */
  readonly onAsk: (legend: Legend) => void
  readonly t: Translate
}

/** The live surface and the container it draws in. */
interface Mounted { readonly surface: ChartSurface; readonly element: HTMLElement }

/**
 * Render the chart. Right-click pins the hovered bar for Ask about this bar; right-click off a bar unpins.
 * @param props - bars, overlays, theme key, surface factory, callbacks, and copy.
 * @returns the chart with its legend.
 */
export function PriceChart(props: PriceChartProps) {
  const { bars, indicators, lines, markers, shapes, themeKey, symbol, timeframe, createSurface, t } = props
  const host = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState<Mounted | undefined>(undefined)
  const callbacks = useRef({ onReachLeft: props.onReachLeft })
  callbacks.current = { onReachLeft: props.onReachLeft }
  // The surface and bars the series was last drawn with: a prepended page moves the visible range once, on its bars change.
  const drawn = useRef<{ surface: ChartSurface; bars: readonly Bar[] } | undefined>(undefined)
  const [hover, setHover] = useState<number | undefined>(undefined)
  const [pinned, setPinned] = useState<number | undefined>(undefined)
  // A bar time from another symbol or timeframe must not select a bar of this one.
  const chartKey = `${symbol}/${timeframe}`
  const [selectedFor, setSelectedFor] = useState(chartKey)
  if (selectedFor !== chartKey) {
    setSelectedFor(chartKey)
    setHover(undefined)
    setPinned(undefined)
  }
  const series = useMemo(() => chartSeries(bars.bars, indicators), [bars.bars, indicators])

  useEffect(() => {
    const element = host.current
    /* v8 ignore next -- React attaches the ref before running effects */
    if (element === null) return undefined
    const surface = createSurface(element, readPalette(element))
    const offCrosshair = surface.onCrosshair(setHover)
    const offEdge = surface.onReachLeft(() => { callbacks.current.onReachLeft() })
    setMounted({ surface, element })
    return () => {
      offCrosshair()
      offEdge()
      surface.remove()
      setMounted(undefined)
    }
  }, [createSurface])
  useEffect(() => { mounted?.surface.setPalette(readPalette(mounted.element)) }, [mounted, themeKey])
  useEffect(() => {
    if (mounted === undefined) return
    const last = drawn.current
    const shift = last?.surface === mounted.surface && last.bars !== bars.bars ? bars.prepended : 0
    drawn.current = { surface: mounted.surface, bars: bars.bars }
    mounted.surface.setSeries(series, shift)
  }, [mounted, series, bars.bars, bars.prepended])
  useEffect(() => { mounted?.surface.setLines(lines) }, [mounted, lines])
  useEffect(() => { mounted?.surface.setMarkers(markers) }, [mounted, markers])
  useEffect(() => { mounted?.surface.setShapes(shapes) }, [mounted, shapes])

  const legend = legendAt(bars.bars, series, hover ?? pinned)
  // A lost stream outranks the gateway's own mark: nothing on the chart is current until the stream recovers.
  const stale = bars.disconnected === true ? t('stream.lost') : bars.stale
  const selected = legendAt(bars.bars, series, pinned ?? hover)
  return (
    <div className={css.chart}>
      <div className={css.legend}>
        {legend === undefined ? null : (
          <span>{t('chart.legend', { o: price(legend.o), h: price(legend.h), l: price(legend.l), c: price(legend.c),
            change: percent(legend.changePct) })}</span>
        )}
        {legend?.values.map(value => (
          <span key={value.key}>
            {indicatorLabel(t, value)}
          </span>
        ))}
        {stale === undefined ? null : <span className={css.stale}>{t('chart.stale', { reason: stale })}</span>}
        {bars.loadingOlder ? <span>{t('chart.olderLoading')}</span> : null}
        {selected === undefined ? null : (
          <Button variant="ghost" size="sm" onClick={() => { props.onAsk(selected) }}>{t('chart.ask')}</Button>
        )}
      </div>
      <div
        ref={host}
        className={css.canvas}
        role="img"
        aria-label={t('chart.label', { symbol })}
        onContextMenu={(event) => { event.preventDefault(); setPinned(hover) }}
      />
      {!bars.loaded ? <div className={css.overlay}>{t('chart.loading')}</div> : null}
      {bars.loaded && bars.bars.length === 0 ? <div className={css.overlay}>{t('chart.empty')}</div> : null}
    </div>
  )
}
