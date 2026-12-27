/** The panel's bottom tabs: positions with a confirmed Close, open orders with a confirmed cancel, and today's desk trades. */
import { type ReactNode, useId, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DeskOrder } from '@deepseek-ai/dsh-experimental-trading'
import type { UserActionEntry } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { DeskSnapshot, DeskTrade } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { Translate } from '../chart/model.ts'
import { amount, clock, price, quantity, signedMoney } from '../format.ts'
import { brokerFields, orderLine, orderSize, timeInForceLabel } from '../order-text.ts'
import type { PanelTab } from '../view-store.ts'
import { Confirm } from './Confirm.tsx'
import type { ControlOutcome, PanelControls } from './face.ts'
import css from './Panel.module.css'

/** Bottom tab props. */
export interface BottomTabsProps {
  readonly tab: PanelTab
  readonly onTab: (tab: PanelTab) => void
  /** The desk; undefined until the first snapshot. */
  readonly desk: DeskSnapshot | undefined
  /** Close and cancel go through these after confirmation; the tabs never send an order. */
  readonly controls: PanelControls
  readonly openTrade: (sessionId: SessionId, callId?: string) => void
  /** Receives a confirmed Close's or cancel's outcome, including the gateway's refusal. */
  readonly onNotice: (outcome: ControlOutcome) => void
  readonly t: Translate
}

type Pending = { readonly kind: 'close'; readonly symbol: string } | { readonly kind: 'cancel'; readonly order: DeskOrder }

const TAB_ORDER: readonly PanelTab[] = ['positions', 'orders', 'trades']

/** A partial fill: against the ordered size for a quantity order, the filled quantity alone for a notional one. */
function partialFill(t: Translate, filledQty: number, qty?: number, notional?: number): string {
  const filled = quantity(filledQty)
  return notional === undefined && qty !== undefined
    ? t('tool.partial', { filled, qty: quantity(qty) })
    : t('tool.partialFilled', { filled })
}

function orderStatus(t: Translate, order: DeskOrder): string {
  return order.status === 'partially_filled'
    ? partialFill(t, order.filledQty, order.qty, order.notional)
    : t(`orderStatus.${order.status}`)
}

function tradeStatus(t: Translate, entry: DeskTrade): string {
  return entry.status === 'partially_filled'
    ? partialFill(t, entry.filledQty, entry.qty, entry.notional)
    : t(`journalStatus.${entry.status}`)
}

function actionLine(t: Translate, action: UserActionEntry): string {
  switch (action.kind) {
    case 'halt':
    case 'resume': return t(`userAction.${action.kind}`)
    case 'close': return t('userAction.close', { symbol: action.ticker ?? '—' })
    case 'flatten': return t('userAction.flatten', { orders: action.orders ?? 0 })
    case 'cancel': return t('userAction.cancel', { id: action.orderId ?? '—' })
    case 'stop-add': return t('userAction.stopAdd', { symbol: action.ticker ?? '—' })
    case 'order-move': return t('userAction.orderMove', { symbol: action.ticker ?? '—' })
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(action.kind, 'UserActionKind')
  }
}

function actionOutcome(t: Translate, action: UserActionEntry): string {
  if (action.outcome === 'done') return t('userAction.done')
  return action.note === undefined ? t('userAction.failedPlain') : t('userAction.failed', { note: action.note })
}

/**
 * Close and cancel each ask for confirmation (a cancel names the whole order: size, type, limit and stop prices, time in
 * force), then call the gateway control once; the dialog cannot be answered or dismissed while the call runs, and the
 * outcome (a refusal changes nothing) goes to `onNotice`. Today's trades list the agents' journal entries, each linked to
 * its proposing message, and the user's own actions as "You", oldest first.
 * @param props - the selected tab, desk data, controls, and copy.
 * @returns the tab list and the selected panel.
 */
export function BottomTabs({ tab, onTab, desk, controls, openTrade, onNotice, t }: BottomTabsProps) {
  const [pending, setPending] = useState<Pending | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const id = useId()
  const positions = desk?.positions ?? []
  const orders = desk?.orders ?? []
  const trades = desk?.trades ?? []
  const actions = desk?.actions ?? []
  const counts: Readonly<Record<PanelTab, number>> = {
    positions: positions.length, orders: orders.length, trades: trades.length + actions.length,
  }
  const confirm = async (request: Pending): Promise<void> => {
    setBusy(true)
    const outcome = request.kind === 'close' ? await controls.closePosition(request.symbol) : await controls.cancelOrder(request.order.id)
    setBusy(false)
    setPending(undefined)
    onNotice(outcome)
  }

  const tradeRows: { readonly at: number; readonly row: ReactNode }[] = [
    ...trades.map(entry => ({ at: entry.createdAt, row: (
      <tr key={entry.proposalId}>
        <td>{clock(entry.createdAt)}</td>
        <td>{entry.ticker}{entry.leg === undefined ? null : <span className={css.muted}> {t(`trades.leg.${entry.leg}`)}</span>}</td>
        <td>{t(`side.${entry.side}`)}</td>
        <td>{amount(entry.qty, entry.notional)}</td>
        <td>
          {tradeStatus(t, entry)}
          <span className={css.muted}> {t(entry.source === 'dsh-agent' ? 'trades.agent' : 'trades.mcp')}</span>
        </td>
        <td>{entry.callId === undefined ? null : (
          <Button size="sm" variant="ghost" onClick={() => { openTrade(entry.sessionId, entry.callId) }}>{t('trades.open')}</Button>
        )}</td>
      </tr>
    ) })),
    ...actions.map(action => ({ at: action.at, row: (
      <tr key={action.id}>
        <td>{clock(action.at)}</td>
        <td colSpan={3}>{actionLine(t, action)}</td>
        <td>
          <span className={action.outcome === 'done' ? undefined : css.down}>{actionOutcome(t, action)}</span>
          <span className={css.muted}> {t('trades.you')}</span>
        </td>
        <td />
      </tr>
    ) })),
  ].sort((a, b) => a.at - b.at)

  return (
    <section className={css.tabs}>
      <div role="tablist" aria-label={t('tabs.label')} className={css.tabList}>
        {TAB_ORDER.map(item => (
          <button key={item} id={`${id}-${item}`} type="button" role="tab" aria-selected={item === tab} aria-controls={`${id}-panel`}
            className={css.tabButton} onClick={() => { onTab(item) }}>{t(`tabs.${item}`, { count: counts[item] })}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} className={css.tabPanel}>
        {tab === 'positions' ? (positions.length === 0 ? <p className={css.muted}>{t('positions.empty')}</p> : (
          <table className={css.table}>
            <thead><tr><th>{t('col.symbol')}</th><th>{t('col.qty')}</th><th>{t('col.avg')}</th><th>{t('col.last')}</th>
              <th>{t('col.pl')}</th><th /></tr></thead>
            <tbody>{positions.map(position => (
              <tr key={position.symbol.ticker}>
                <td>{position.symbol.ticker}</td><td>{quantity(position.qty)}</td><td>{price(position.avgEntryPrice)}</td>
                <td>{price(position.currentPrice)}</td>
                <td className={position.unrealizedPl < 0 ? css.down : css.up}>{signedMoney(position.unrealizedPl)}</td>
                <td><Button size="sm" variant="outline" onClick={() => { setPending({ kind: 'close', symbol: position.symbol.ticker }) }}>
                  {t('positions.close')}</Button></td>
              </tr>
            ))}</tbody>
          </table>
        )) : null}
        {tab === 'orders' ? (orders.length === 0 ? <p className={css.muted}>{t('orders.empty')}</p> : (
          <table className={css.table}>
            <thead><tr><th>{t('col.symbol')}</th><th>{t('col.side')}</th><th>{t('col.type')}</th><th>{t('col.tif')}</th>
              <th>{t('col.qty')}</th><th>{t('col.price')}</th><th>{t('col.status')}</th><th /></tr></thead>
            <tbody>{orders.map((order) => {
              const level = order.limitPrice ?? order.stopPrice
              return (
                <tr key={order.id}>
                  <td>{order.symbol.ticker}</td><td>{t(`side.${order.side}`)}</td><td>{t(`orderType.${order.type}`)}</td>
                  <td>{timeInForceLabel(t, order.timeInForce)}</td>
                  <td>{amount(order.qty, order.notional)}</td><td>{level === undefined ? '—' : price(level)}</td>
                  <td>{orderStatus(t, order)}</td>
                  <td><Button size="sm" variant="outline" onClick={() => { setPending({ kind: 'cancel', order }) }}>
                    {t('orders.cancel')}</Button></td>
                </tr>
              )
            })}</tbody>
          </table>
        )) : null}
        {tab === 'trades' ? (counts.trades === 0 ? <p className={css.muted}>{t('trades.empty')}</p> : (
          <table className={css.table}>
            <thead><tr><th>{t('col.time')}</th><th>{t('col.symbol')}</th><th>{t('col.side')}</th><th>{t('col.qty')}</th>
              <th>{t('col.status')}</th><th /></tr></thead>
            <tbody>{tradeRows.map(item => item.row)}</tbody>
          </table>
        )) : null}
      </div>
      {pending === undefined ? null : (
        <Confirm
          title={pending.kind === 'close'
            ? t('confirm.closeTitle', { symbol: pending.symbol })
            : t('confirm.cancelTitle', { order: orderSize(t, brokerFields(pending.order)) })}
          body={pending.kind === 'close'
            ? t('confirm.closeBody', { symbol: pending.symbol })
            : t('confirm.cancelBody', { order: orderLine(t, brokerFields(pending.order)) })}
          busy={busy} t={t} onCancel={() => { setPending(undefined) }} onConfirm={() => { void confirm(pending) }} />
      )}
    </section>
  )
}
