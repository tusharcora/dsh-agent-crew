/** The account bar: mode badge, equity, day P&L, buying power, Halt or Resume, and Cancel all & flatten in its menu. */
import { useState } from 'react'
import { Button, IconEllipsisOutlineRegular, Menu, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Translate } from '../chart/model.ts'
import { money, percent, signedMoney } from '../format.ts'
import type { DeskView } from '../sources.ts'
import css from './Panel.module.css'

/** Account bar props. */
export interface AccountBarProps {
  /** The desk; undefined until the first snapshot. */
  readonly desk: DeskView | undefined
  readonly onHalt: () => void
  readonly onResume: () => void
  /** Asks for Cancel all & flatten; the caller confirms before sending it. */
  readonly onFlatten: () => void
  readonly t: Translate
}

function statusLine(desk: DeskView, t: Translate): string | undefined {
  // A lost stream outranks the venue's status: the snapshot it came with is no longer current.
  if (desk.disconnected === true) return t('stream.lost')
  switch (desk.status) {
    case 'halted': return t('status.halted', { reason: desk.statusReason })
    case 'blocked': return t('status.blocked', { reason: desk.statusReason })
    case 'unconfigured': return t('status.unconfigured', { reason: desk.statusReason })
    case 'ready': return desk.error === undefined ? undefined : t('status.error', { message: desk.error })
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(desk.status, 'VenueStatus')
  }
}

/**
 * The PAPER/LIVE badge shows the venue's effective mode (`desk.mode`) and is absent until the first desk snapshot.
 * Figures read `—` while the account is loading or unreadable; an unreadable account states its error, and a lost account
 * stream says so until the next snapshot.
 * @param props - the desk snapshot, control callbacks, and copy.
 * @returns the account bar.
 */
export function AccountBar({ desk, onHalt, onResume, onFlatten, t }: AccountBarProps) {
  const [menu, setMenu] = useState(false)
  const live = desk?.mode === 'live'
  const account = desk?.account
  const line = desk === undefined ? undefined : statusLine(desk, t)
  return (
    <header className={css.account}>
      <div className={css.accountRow}>
        {desk === undefined ? null : <Tag tone={live ? 'danger' : 'info'}>{t(live ? 'mode.live' : 'mode.paper')}</Tag>}
        <dl className={css.figures}>
          <div><dt>{t('account.equity')}</dt><dd>{account === undefined ? '—' : money(account.equity)}</dd></div>
          <div>
            <dt>{t('account.dayPl')}</dt>
            <dd className={account !== undefined && account.dayPl < 0 ? css.down : css.up}>
              {account === undefined ? '—' : `${signedMoney(account.dayPl)} ${percent(account.dayPlPct)}`}
            </dd>
          </div>
          <div><dt>{t('account.buyingPower')}</dt><dd>{account === undefined ? '—' : money(account.buyingPower)}</dd></div>
        </dl>
        {desk?.status === 'halted'
          ? <Button variant="primary" size="sm" onClick={onResume}>{t('action.resume')}</Button>
          : <Button variant="outline" size="sm" onClick={onHalt}>{t('action.halt')}</Button>}
        <Menu
          open={menu}
          align="end"
          onClose={() => { setMenu(false) }}
          onSelect={() => { setMenu(false); onFlatten() }}
          items={[{ id: 'flatten', label: t('action.flatten'), danger: true }]}
          anchor={(
            <Button variant="ghost" size="sm" aria-label={t('account.menu')} icon={<IconEllipsisOutlineRegular />}
              onClick={() => { setMenu(value => !value) }} />
          )}
        />
      </div>
      {line === undefined ? null : <p role="status" className={css.statusLine}>{line}</p>}
    </header>
  )
}
