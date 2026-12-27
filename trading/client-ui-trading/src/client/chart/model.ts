/** Pure chart model: bars to series rows, indicators, the crosshair legend, agent overlays, shapes, and session shading. */
import {
  type AssetClass, type Bar, bollinger, type DeskOrder, ema, intradayMs, macd, type PositionSnapshot, rsi, type Side, sma,
  type Timeframe,
} from '@deepseek-ai/dsh-experimental-trading'
import type {
  ChartAnnotation, FillMark, IndicatorName, ProposalView, TradingOrderProposal,
} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { amount, isoMinute, positive, price, quantity, signedMoney } from '../format.ts'
import type { TradingKey } from '../locales.ts'

/** The `t` seat's call form. */
export type Translate = (key: TradingKey, params?: Record<string, string | number>) => string

/** One line-series point; `time` is UTC seconds. */
export interface LineRow { readonly time: number; readonly value: number }
/** One candle; `time` is UTC seconds. */
export interface CandleRow {
  readonly time: number
  readonly open: number
  readonly high: number
  readonly low: number
  readonly close: number
}
/** One histogram bar colored by direction; `time` is UTC seconds. */
export interface VolumeRow { readonly time: number; readonly value: number; readonly up: boolean }

/** Every row set the chart draws; an indicator's rows are present only when it is selected. */
export interface ChartSeries {
  readonly candles: CandleRow[]
  readonly volume: VolumeRow[]
  readonly sma?: LineRow[]
  readonly ema?: LineRow[]
  readonly bollinger?: { readonly upper: LineRow[]; readonly middle: LineRow[]; readonly lower: LineRow[] }
  readonly rsi?: LineRow[]
  readonly macd?: { readonly macd: LineRow[]; readonly signal: LineRow[]; readonly histogram: VolumeRow[] }
}

/** One indicator's values at the legend's bar: one part per line (Bollinger upper/middle/lower; MACD line/signal). */
export interface LegendValue { readonly key: IndicatorName; readonly parts: readonly number[] }

/** The crosshair legend. */
export interface Legend {
  /** Bar start, UTC epoch milliseconds. */
  readonly time: number
  readonly o: number
  readonly h: number
  readonly l: number
  readonly c: number
  readonly v: number
  /** Close against open, percent; 0 for a zero open. */
  readonly changePct: number
  /** Selected indicators that have a value at this bar (warm-up bars have none). */
  readonly values: readonly LegendValue[]
}

/** How a line is stroked; `dotted` is reserved for the agent's annotations so they never look like an order. */
export type LineStyleName = 'solid' | 'dashed' | 'dotted'

/** One horizontal price line. */
export interface PriceLine {
  readonly id: string
  readonly price: number
  readonly title: string
  readonly tone: 'position' | 'order' | 'proposal' | 'annotation'
  readonly style: LineStyleName
}

/** One fill marker on its candle; `time` is the candle's start in UTC seconds. */
export interface FillMarker { readonly time: number; readonly side: Side; readonly text: string }

/** A point on the chart; `time` is UTC seconds. */
export interface ChartPoint { readonly time: number; readonly price: number }

/** Fields every agent shape carries: the prefixed label and the `dotted` stroke reserved for the agent. */
interface AgentMark { readonly id: string; readonly label: string; readonly style: 'dotted' }

/**
 * One drawn shape: an agent zone, trend line, or note (label carries the agent prefix, stroke is dotted), or an
 * extended-hours session band.
 */
export type Shape =
  | AgentMark & { readonly kind: 'zone'; readonly low: number; readonly high: number }
  | AgentMark & { readonly kind: 'trend'; readonly from: ChartPoint; readonly to: ChartPoint }
  | AgentMark & { readonly kind: 'note'; readonly at: ChartPoint }
  | { readonly kind: 'session'; readonly id: string; readonly from: number; readonly to: number }

const seconds = (t: number): number => Math.floor(t / 1000)

function rows(bars: readonly Bar[], values: readonly (number | null)[]): LineRow[] {
  return bars.flatMap((bar, i) => {
    const value = values[i]
    return value === null || value === undefined ? [] : [{ time: seconds(bar.t), value }]
  })
}

/**
 * Compute the rows of every series the chart draws.
 * @param bars - bars, oldest first.
 * @param indicators - selected indicators.
 * @returns candles, volume, and the selected indicators' rows (warm-up points omitted).
 */
export function chartSeries(bars: readonly Bar[], indicators: readonly IndicatorName[]): ChartSeries {
  const closes = bars.map(bar => bar.c)
  const wants = new Set(indicators)
  const bands = wants.has('bollinger') ? bollinger(closes) : undefined
  const lines = wants.has('macd') ? macd(closes) : undefined
  return {
    candles: bars.map(bar => ({ time: seconds(bar.t), open: bar.o, high: bar.h, low: bar.l, close: bar.c })),
    volume: bars.map(bar => ({ time: seconds(bar.t), value: bar.v, up: bar.c >= bar.o })),
    ...wants.has('sma') ? { sma: rows(bars, sma(closes, 20)) } : {},
    ...wants.has('ema') ? { ema: rows(bars, ema(closes, 20)) } : {},
    ...bands === undefined ? {} : {
      bollinger: { upper: rows(bars, bands.upper), middle: rows(bars, bands.middle), lower: rows(bars, bands.lower) },
    },
    ...wants.has('rsi') ? { rsi: rows(bars, rsi(closes)) } : {},
    ...lines === undefined ? {} : {
      macd: {
        macd: rows(bars, lines.macd), signal: rows(bars, lines.signal),
        histogram: rows(bars, lines.histogram).map(row => ({ ...row, up: row.value >= 0 })),
      },
    },
  }
}

const at = (list: readonly LineRow[] | undefined, time: number): number | undefined => list?.find(row => row.time === time)?.value

/**
 * The legend for one bar.
 * @param bars - bars, oldest first.
 * @param series - their rows.
 * @param time - crosshair time in UTC seconds; the last bar when omitted.
 * @returns the legend, or undefined when no bar starts at `time`.
 */
export function legendAt(bars: readonly Bar[], series: ChartSeries, time?: number): Legend | undefined {
  const bar = time === undefined ? bars.at(-1) : bars.find(candidate => seconds(candidate.t) === time)
  if (bar === undefined) return undefined
  const key = seconds(bar.t)
  const values: LegendValue[] = []
  const push = (name: IndicatorName, parts: readonly (number | undefined)[]): void => {
    if (parts.every((part): part is number => part !== undefined)) values.push({ key: name, parts })
  }
  if (series.sma !== undefined) push('sma', [at(series.sma, key)])
  if (series.ema !== undefined) push('ema', [at(series.ema, key)])
  if (series.bollinger !== undefined) {
    push('bollinger', [at(series.bollinger.upper, key), at(series.bollinger.middle, key), at(series.bollinger.lower, key)])
  }
  if (series.rsi !== undefined) push('rsi', [at(series.rsi, key)])
  if (series.macd !== undefined) push('macd', [at(series.macd.macd, key), at(series.macd.signal, key)])
  const changePct = bar.o === 0 ? 0 : (bar.c - bar.o) / bar.o * 100
  return { time: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v, changePct, values }
}

/**
 * An indicator's values as the legend, the Ask draft, and the get_bars view print them.
 * @param parts - the indicator's values (upper, middle, lower for Bollinger; MACD and signal for MACD).
 * @returns each value as a price, joined with ` / `.
 */
export function indicatorValueText(parts: readonly number[]): string {
  return parts.map(price).join(' / ')
}

/**
 * One indicator's legend entry.
 * @param t - translator.
 * @param value - the indicator and its values.
 * @returns `EMA 20 103.20`.
 */
export function indicatorLabel(t: Translate, value: LegendValue): string {
  return t('chart.indicatorValue', { name: t(`indicator.${value.key}`), value: indicatorValueText(value.parts) })
}

/**
 * The composer draft for Ask about this bar.
 * @param t - translator.
 * @param symbol - canonical ticker.
 * @param timeframe - chart timeframe.
 * @param legend - the selected bar.
 * @returns the draft text.
 */
export function askText(t: Translate, symbol: string, timeframe: Timeframe, legend: Legend): string {
  const indicators = legend.values
    .map(value => t('ask.indicator', { name: t(`indicator.${value.key}`), value: indicatorValueText(value.parts) }))
    .join('')
  return t('ask.prompt', {
    symbol, timeframe, time: isoMinute(legend.time), o: price(legend.o), h: price(legend.h), l: price(legend.l), c: price(legend.c),
    v: quantity(legend.v), indicators,
  })
}

/** The agent's label as drawn: the desk-owned prefix marks it as the agent's whatever the label says. */
const agentLabel = (t: Translate, label: string): string => t('annotation.label', { label })

/**
 * The pending proposal's line, when its recorded order names the charted ticker and a side. Recorded proposals are read
 * from the session log without validation, so every order field may be missing.
 */
function proposalLine(t: Translate, ticker: string, view: ProposalView): PriceLine | undefined {
  const proposal = view.proposal
  if (view.phase !== 'pending' || proposal.kind !== 'order') return undefined
  const order: Partial<TradingOrderProposal['order']> = proposal.order
  if (order.symbol?.ticker !== ticker || (order.side !== 'buy' && order.side !== 'sell')) return undefined
  const id = `proposal:${proposal.proposalId}`
  const side = t(`side.${order.side}`)
  const size = amount(positive(order.qty), positive(order.notional))
  const plan: Partial<TradingOrderProposal['plan']> = proposal.plan
  const limit = positive(plan.limitPrice)
  if (limit !== undefined && (plan.type === 'limit' || plan.type === 'stop_limit')) {
    return { id, price: limit, tone: 'proposal', style: 'dashed',
      title: t('line.proposalAt', { side, amount: size, type: t(`orderType.${plan.type}`), price: price(limit) }) }
  }
  const reference = positive(proposal.referencePrice)
  if (reference === undefined) return undefined
  return { id, price: reference, tone: 'proposal', style: 'dashed', title: t('line.proposal', { side, amount: size }) }
}

/** Order lines: one at the limit or stop price, or two for a stop-limit order (its stop trigger and its limit). */
function orderLines(t: Translate, order: DeskOrder): PriceLine[] {
  const id = `order:${order.id}`
  const params = { side: t(`side.${order.side}`), amount: amount(order.qty, order.notional), type: t(`orderType.${order.type}`) }
  const line = (suffix: string, level: number, title: string): PriceLine =>
    ({ id: `${id}${suffix}`, price: level, tone: 'order', style: 'solid', title })
  if (order.limitPrice !== undefined && order.stopPrice !== undefined) {
    return [
      line(':stop', order.stopPrice, t('line.orderStopLeg', params)),
      line(':limit', order.limitPrice, t('line.orderLimitLeg', params)),
    ]
  }
  const level = order.limitPrice ?? order.stopPrice
  return level === undefined ? [] : [line('', level, t('line.order', params))]
}

/**
 * Horizontal lines for the charted ticker: the open position's average entry, open orders with a limit or stop price,
 * the pending order proposals, and the agent's level annotations. Only annotations use the `dotted` style, and their
 * titles carry the agent prefix.
 * @param input - desk and projection values, the hidden flag for annotations, and the translator.
 * @returns lines in drawing order.
 */
export function overlayLines(input: {
  readonly ticker: string
  readonly positions: readonly PositionSnapshot[]
  readonly orders: readonly DeskOrder[]
  readonly proposals: readonly ProposalView[]
  readonly annotations: readonly ChartAnnotation[]
  readonly hidden: boolean
  readonly t: Translate
}): PriceLine[] {
  const { ticker, t } = input
  const lines: PriceLine[] = []
  for (const position of input.positions) {
    if (position.symbol.ticker !== ticker) continue
    lines.push({ id: 'position', price: position.avgEntryPrice, tone: 'position', style: 'dashed',
      title: t('line.position', { price: price(position.avgEntryPrice), pl: signedMoney(position.unrealizedPl) }) })
  }
  for (const order of input.orders) {
    if (order.symbol.ticker === ticker) lines.push(...orderLines(t, order))
  }
  for (const view of input.proposals) {
    const line = proposalLine(t, ticker, view)
    if (line !== undefined) lines.push(line)
  }
  if (input.hidden) return lines
  input.annotations.forEach((annotation, index) => {
    if (annotation.kind !== 'level') return
    lines.push({ id: `annotation:${String(index)}`, price: annotation.price, title: agentLabel(t, annotation.label),
      tone: 'annotation', style: 'dotted' })
  })
  return lines
}

/**
 * Fill markers on the candle containing each fill.
 * @param fills - the session's fill marks for the ticker.
 * @param bars - bars, oldest first.
 * @param timeframe - chart timeframe; on intraday charts a fill after the last bar's period is skipped.
 * @param t - translator.
 * @returns markers sorted by time; fills before the first bar are skipped.
 */
export function fillMarkers(fills: readonly FillMark[], bars: readonly Bar[], timeframe: Timeframe, t: Translate): FillMarker[] {
  const period = intradayMs(timeframe)
  const last = bars.at(-1)
  const end = last === undefined || period === undefined ? Infinity : last.t + period
  return fills.flatMap((fill): FillMarker[] => {
    let candle: Bar | undefined
    for (const bar of bars) {
      if (bar.t > fill.t) break
      candle = bar
    }
    if (candle === undefined || fill.t >= end) return []
    return [{ time: seconds(candle.t), side: fill.side, text: t('fill.marker', { side: t(`side.${fill.side}`), qty: quantity(fill.qty) }) }]
  }).sort((left, right) => left.time - right.time)
}

const point = (value: { readonly t: number; readonly price: number }): ChartPoint => ({ time: seconds(value.t), price: value.price })

/**
 * Shapes for the agent's zones, trend lines, and notes (levels are price lines), each label carrying the desk-owned
 * agent prefix.
 * @param annotations - the ticker's annotations.
 * @param hidden - whether the user hid annotations.
 * @param t - translator.
 * @returns shapes; ids are `annotation:{index}` over the whole list, matching the level lines' ids.
 */
export function annotationShapes(annotations: readonly ChartAnnotation[], hidden: boolean, t: Translate): Shape[] {
  if (hidden) return []
  return annotations.flatMap((annotation, index): Shape[] => {
    const mark: AgentMark = { id: `annotation:${String(index)}`, label: agentLabel(t, annotation.label), style: 'dotted' }
    switch (annotation.kind) {
      case 'level': return []
      case 'zone': return [{ kind: 'zone', ...mark, low: annotation.low, high: annotation.high }]
      case 'trend': return [{ kind: 'trend', ...mark, from: point(annotation.from), to: point(annotation.to) }]
      case 'note': return [{ kind: 'note', ...mark, at: point(annotation.at) }]
      /* v8 ignore next -- closed-union exhaustiveness guard */
      default: return assertNever(annotation, 'ChartAnnotation')
    }
  })
}

const NEW_YORK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
const OPEN_MINUTE = 9 * 60 + 30
const CLOSE_MINUTE = 16 * 60

/**
 * Whether a time falls in regular US equity hours (09:30–16:00 America/New_York; holidays are not modeled).
 * @param t - UTC epoch milliseconds.
 * @returns true during regular hours.
 */
export function isRegularHours(t: number): boolean {
  const parts = NEW_YORK.formatToParts(t)
  const hour = Number(parts.find(part => part.type === 'hour')?.value)
  const minute = Number(parts.find(part => part.type === 'minute')?.value)
  const minutes = hour * 60 + minute
  return minutes >= OPEN_MINUTE && minutes < CLOSE_MINUTE
}

/**
 * Bands over extended-hours bars on intraday stock charts. A bar is extended-hours only when its whole period lies outside
 * regular hours, so a 1h bar at 09:00 that holds the open is not shaded; bars span at most 4h, shorter than the session.
 * @param bars - bars, oldest first.
 * @param timeframe - chart timeframe.
 * @param assetClass - the charted instrument's market.
 * @returns one band per run of consecutive extended-hours bars, from the run's first bar start to its last bar start.
 */
export function sessionShapes(bars: readonly Bar[], timeframe: Timeframe, assetClass: AssetClass): Shape[] {
  const period = intradayMs(timeframe)
  if (assetClass !== 'equity' || period === undefined) return []
  const shapes: Shape[] = []
  let run: { first: Bar; last: Bar } | undefined
  const close = (): void => {
    if (run !== undefined) {
      shapes.push({ kind: 'session', id: `session:${String(run.first.t)}`, from: seconds(run.first.t), to: seconds(run.last.t) })
    }
    run = undefined
  }
  for (const bar of bars) {
    if (isRegularHours(bar.t) || isRegularHours(bar.t + period - 1)) close()
    else run = run === undefined ? { first: bar, last: bar } : { ...run, last: bar }
  }
  close()
  return shapes
}
