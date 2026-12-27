/** The chart toolbar: symbol search, timeframes, indicators, Follow agent, market status, and the feed label. */
import { useState } from 'react'
import { Button, Input, Menu, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { type AssetClass, type MarketFeed, type Timeframe, TIMEFRAMES } from '@deepseek-ai/dsh-experimental-trading'
import type { IndicatorName } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { Translate } from '../chart/model.ts'
import css from './Panel.module.css'

const INDICATORS: readonly IndicatorName[] = ['sma', 'ema', 'bollinger', 'rsi', 'macd']

/** Toolbar props. */
export interface ChartToolbarProps {
  readonly symbol: string
  readonly timeframe: Timeframe
  readonly indicators: readonly IndicatorName[]
  readonly follow: boolean
  readonly assetClass: AssetClass
  /** The stock feed; crypto is labelled live whatever it is. */
  readonly feed: MarketFeed
  readonly marketOpen: boolean
  /** @returns a readable refusal, or undefined when the symbol was shown. */
  readonly onSymbol: (text: string) => string | undefined
  readonly onTimeframe: (timeframe: Timeframe) => void
  readonly onToggleIndicator: (name: IndicatorName) => void
  /** Receives the requested Follow agent state. */
  readonly onFollow: (follow: boolean) => void
  readonly t: Translate
}

/**
 * The search field shows the charted symbol again, and drops a refusal, whenever the chart switches symbol (Follow agent,
 * a watchlist pick).
 * @param props - chart selection, market facts, callbacks, and copy.
 * @returns the toolbar.
 */
export function ChartToolbar(props: ChartToolbarProps) {
  const { symbol, timeframe, indicators, follow, assetClass, feed, marketOpen, t } = props
  const [draft, setDraft] = useState(symbol)
  const [draftFor, setDraftFor] = useState(symbol)
  const [error, setError] = useState<string | undefined>(undefined)
  const [menu, setMenu] = useState(false)
  if (draftFor !== symbol) {
    setDraftFor(symbol)
    setDraft(symbol)
    setError(undefined)
  }
  return (
    <div className={css.toolbar}>
      <form role="search" onSubmit={(event) => { event.preventDefault(); setError(props.onSymbol(draft)) }}>
        <Input value={draft} aria-label={t('chart.symbol')} placeholder={t('chart.symbolPlaceholder')}
          onChange={(event) => { setDraft(event.target.value) }} />
      </form>
      <div role="group" aria-label={t('chart.timeframes')} className={css.timeframes}>
        {TIMEFRAMES.map(item => (
          <Button key={item} size="sm" variant={item === timeframe ? 'primary' : 'ghost'} aria-pressed={item === timeframe}
            onClick={() => { props.onTimeframe(item) }}>{item}</Button>
        ))}
      </div>
      <Menu
        open={menu}
        onClose={() => { setMenu(false) }}
        selection="check"
        selectedIds={indicators}
        onSelect={(id) => {
          for (const name of INDICATORS) if (name === id) props.onToggleIndicator(name)
        }}
        items={INDICATORS.map(name => ({ id: name, label: t(`indicator.${name}`) }))}
        anchor={<Button variant="ghost" size="sm" onClick={() => { setMenu(value => !value) }}>{t('chart.indicators')}</Button>}
      />
      <Switch checked={follow} label={t('chart.follow')} onChange={props.onFollow} />
      <Tag tone="neutral">{assetClass === 'crypto' ? t('watch.always') : t(marketOpen ? 'chart.open' : 'chart.closed')}</Tag>
      <Tag tone="quiet">{assetClass === 'crypto' ? t('chart.feed.crypto') : t(feed === 'sip' ? 'chart.feed.sip' : 'chart.feed.iex')}</Tag>
      {error === undefined ? null : <p role="alert" className={css.warn}>{error}</p>}
    </div>
  )
}
