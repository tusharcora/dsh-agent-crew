/** Compact get_account and get_positions tool views. */
import { money, percent, price, quantity, signedMoney } from '../format.ts'
import type { ToolViewInput } from './BarsToolView.tsx'
import { Denied, Running } from './Denied.tsx'
import { accountOf, positionsOf } from './meta.ts'
import css from './ToolView.module.css'

/**
 * The get_account view.
 * @param props - the call, its block, and copy.
 * @returns the account table; only the title when the metadata cannot be read.
 */
export function AccountToolView({ toolName, block, t }: ToolViewInput) {
  if (!('kind' in block)) return <Running toolName={toolName} t={t} />
  if (block.isError) return <Denied toolName={toolName} block={block} t={t} />
  const account = accountOf(block.meta)
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="ok">
      <span className={css.title}>{t('tool.accountTitle')}</span>
      {account === undefined ? null : (
        <table className={css.table}><tbody>
          <tr><th>{t(account.mode === 'live' ? 'mode.live' : 'mode.paper')}</th><td>{t(`venueStatus.${account.status}`)}</td></tr>
          <tr><th>{t('account.equity')}</th><td>{money(account.equity)}</td></tr>
          <tr>
            <th>{t('account.dayPl')}</th>
            <td className={account.dayPl < 0 ? css.down : css.up}>{`${signedMoney(account.dayPl)} ${percent(account.dayPlPct)}`}</td>
          </tr>
          <tr><th>{t('account.buyingPower')}</th><td>{money(account.buyingPower)}</td></tr>
        </tbody></table>
      )}
    </div>
  )
}

/**
 * The get_positions view.
 * @param props - the call, its block, and copy.
 * @returns the positions table; only the title when the metadata cannot be read.
 */
export function PositionsToolView({ toolName, block, t }: ToolViewInput) {
  if (!('kind' in block)) return <Running toolName={toolName} t={t} />
  if (block.isError) return <Denied toolName={toolName} block={block} t={t} />
  const rows = positionsOf(block.meta)
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="ok">
      <span className={css.title}>{t('tool.positionsTitle')}</span>
      {rows === undefined ? null : rows.length === 0 ? <span className={css.muted}>{t('positions.empty')}</span> : (
        <table className={css.table}>
          <thead>
            <tr><th>{t('col.symbol')}</th><th>{t('col.qty')}</th><th>{t('col.avg')}</th><th>{t('col.last')}</th><th>{t('col.pl')}</th></tr>
          </thead>
          <tbody>{rows.map(row => (
            <tr key={row.symbol}>
              <td>{row.symbol}</td><td>{quantity(row.qty)}</td><td>{price(row.avgEntryPrice)}</td><td>{price(row.currentPrice)}</td>
              <td className={row.unrealizedPl < 0 ? css.down : css.up}>{signedMoney(row.unrealizedPl)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </div>
  )
}
