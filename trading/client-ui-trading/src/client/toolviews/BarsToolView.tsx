/** The get_bars tool view: a mini candle chart, the summary, the indicator values, the stock feed, and Open in panel. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { isTimeframe, type Timeframe } from '@deepseek-ai/dsh-experimental-trading'
import type { BarsMeta, IndicatorName } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { indicatorLabel, type Translate } from '../chart/model.ts'
import { percent, price } from '../format.ts'
import type { NS } from '../locales.ts'
import { Denied, Running } from './Denied.tsx'
import { argsOf, barsMetaOf } from './meta.ts'
import { MiniCandles } from './MiniCandles.tsx'
import css from './ToolView.module.css'

/** What the tool-view registrations inject. */
export interface ToolViewInjected {
  /** Show a symbol (and timeframe) on the Trading tab of this Session. */
  readonly openChart: (symbol: string, timeframe?: Timeframe) => void
}

/** The owner fields a trading tool view reads. */
export type ToolViewInput = Pick<ToolCallViewProps, 'callId' | 'toolName' | 'block'> & PropsLocale<typeof NS>

/** The indicator values in the chart legend's order; an indicator with a missing value is left out. */
function indicatorLines(meta: BarsMeta, t: Translate): string[] {
  const { sma20, ema20, rsi14, macd, bollinger } = meta.indicators
  const entries: [IndicatorName, readonly (number | null | undefined)[]][] = [
    ['sma', [sma20]], ['ema', [ema20]], ['bollinger', bollinger === undefined ? [] : [bollinger.upper, bollinger.middle, bollinger.lower]],
    ['rsi', [rsi14]], ['macd', macd === undefined ? [] : [macd.macd, macd.signal]],
  ]
  return entries.flatMap(([key, values]) => {
    const parts = values.filter((value): value is number => typeof value === 'number')
    return parts.length === 0 || parts.length !== values.length ? [] : [indicatorLabel(t, { key, parts })]
  })
}

/**
 * The view's title: symbol, timeframe, and bar count from the metadata; without it, what the call asked for, with no count.
 */
function titleOf(meta: BarsMeta | undefined, symbol: string, timeframe: Timeframe | undefined, t: Translate): string {
  if (meta !== undefined) {
    const count = meta.bars.length
    return t(count === 1 ? 'tool.barsTitle.one' : 'tool.barsTitle.other', { symbol: meta.symbol, timeframe: meta.timeframe, count })
  }
  if (symbol === '') return t('tool.barsUnnamed')
  return timeframe === undefined ? symbol : t('tool.barsRequest', { symbol, timeframe })
}

/**
 * The get_bars view; without metadata it names the requested symbol and timeframe.
 * @param props - the call, its block, the openChart callback, and copy.
 * @returns the view.
 */
export function BarsToolView({ toolName, block, openChart, t }: ToolViewInput & ToolViewInjected) {
  if (!('kind' in block)) return <Running toolName={toolName} t={t} />
  if (block.isError) return <Denied toolName={toolName} block={block} t={t} />
  const args = argsOf(block.call?.argsRaw)
  const meta = barsMetaOf(block.meta)
  const symbol = meta?.symbol ?? (typeof args.symbol === 'string' ? args.symbol : '')
  const timeframe = meta?.timeframe ?? (typeof args.timeframe === 'string' && isTimeframe(args.timeframe) ? args.timeframe : undefined)
  const title = titleOf(meta, symbol, timeframe, t)
  const summary = meta?.summary
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="ok">
      <div className={css.row}>
        <span className={css.title}>{title}</span>
        {symbol === '' ? null : (
          <Button size="sm" variant="ghost" onClick={() => { openChart(symbol, timeframe) }}>{t('tool.barsOpen')}</Button>
        )}
      </div>
      {meta === undefined || meta.bars.length === 0 ? null : <MiniCandles rows={meta.bars} label={title} />}
      {summary === undefined || summary === null
        ? null
        : <span>{t('tool.barsSummary', { last: price(summary.last), change: percent(summary.changePct) })}</span>}
      {meta === undefined ? null : (
        <div className={css.row}>{indicatorLines(meta, t).map(line => <span key={line} className={css.muted}>{line}</span>)}</div>
      )}
      {meta?.feed === undefined ? null : <span className={css.muted}>{t(meta.feed === 'sip' ? 'chart.feed.sip' : 'chart.feed.iex')}</span>}
    </div>
  )
}
