/** The watchlist: live last price, percent change, market status, the stock-symbol meter, and add/remove. */
import { useState } from 'react'
import clsx from 'clsx'
import { Button, IconCloseOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarketUsage } from '@deepseek-ai/dsh-experimental-trading'
import type { WatchRow } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import type { Translate } from '../chart/model.ts'
import { percent, price } from '../format.ts'
import css from './Panel.module.css'

/** Watchlist props. */
export interface WatchlistProps {
  readonly rows: readonly WatchRow[]
  /** Stock-symbol subscriptions against the data plan's limit; undefined before the first desk snapshot. */
  readonly usage: MarketUsage | undefined
  readonly collapsed: boolean
  /** The charted symbol, highlighted in the list. */
  readonly selected: string
  readonly onToggle: () => void
  readonly onSelect: (symbol: string) => void
  /** @returns a readable refusal, or undefined when the symbol was added. */
  readonly onAdd: (text: string) => Promise<string | undefined>
  /** @returns a readable refusal, or undefined when the symbol was removed. */
  readonly onRemove: (symbol: string) => Promise<string | undefined>
  readonly t: Translate
}

function status(row: WatchRow, t: Translate): string {
  if (row.assetClass === 'crypto') return t('watch.always')
  return row.marketOpen === true ? t('watch.open') : t('watch.closed')
}

/**
 * A stale row shows the broker's reason (a 402/405/406/409 refusal) when it gave one; a row without data shows why.
 * @param props - rows, usage, state, callbacks, and copy.
 * @returns the watchlist section.
 */
export function Watchlist({ rows, usage, collapsed, selected, onToggle, onSelect, onAdd, onRemove, t }: WatchlistProps) {
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | undefined>(undefined)
  const full = usage !== undefined && usage.equity >= usage.equityLimit
  const report = (refusal: string | undefined): void => { setError(refusal) }
  return (
    <section className={css.watch} aria-label={t('watch.title')}>
      <div className={css.sectionHead}>
        <h3>{t('watch.title')}</h3>
        {usage === undefined ? null : (
          <span className={clsx(css.meter, full && css.warn)}>
            {t(full ? 'watch.meterFull' : 'watch.meter', { used: usage.equity, limit: usage.equityLimit })}
          </span>
        )}
        <Button variant="ghost" size="sm" onClick={onToggle}>{t(collapsed ? 'watch.expand' : 'watch.collapse')}</Button>
      </div>
      {collapsed ? null : (
        <>
          <ul className={css.watchRows}>
            {rows.map(row => (
              <li key={row.symbol} className={clsx(css.watchRow, row.symbol === selected && css.selected)}>
                <button type="button" className={css.watchPick} onClick={() => { onSelect(row.symbol) }}>
                  <span className={css.ticker}>{row.symbol}</span>
                  {row.error === undefined ? (
                    <>
                      <span>{row.last === undefined ? '—' : price(row.last)}</span>
                      <span className={(row.changePct ?? 0) < 0 ? css.down : css.up}>
                        {row.changePct === undefined ? '' : percent(row.changePct)}
                      </span>
                      <span className={css.muted}>{status(row, t)}</span>
                      {row.stale ? <span className={css.warn}>{row.reason ?? t('watch.stale')}</span> : null}
                    </>
                  ) : <span className={css.warn}>{row.error}</span>}
                </button>
                <Button variant="ghost" size="sm" aria-label={t('watch.remove', { symbol: row.symbol })}
                  icon={<IconCloseOutlineRegular />} onClick={() => { void onRemove(row.symbol).then(report) }} />
              </li>
            ))}
          </ul>
          <form
            aria-label={t('watch.add')}
            className={css.watchAdd}
            onSubmit={(event) => {
              event.preventDefault()
              void onAdd(draft).then((refusal) => { report(refusal); if (refusal === undefined) setDraft('') })
            }}
          >
            <Input value={draft} placeholder={t('watch.addPlaceholder')} aria-label={t('watch.add')}
              onChange={(event) => { setDraft(event.target.value) }} />
            <Button type="submit" variant="outline" size="sm">{t('watch.add')}</Button>
          </form>
          {error === undefined ? null : <p role="alert" className={css.warn}>{error}</p>}
        </>
      )}
    </section>
  )
}
