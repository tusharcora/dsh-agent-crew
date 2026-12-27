/**
 * The composer takeover for place_order and cancel_order approvals: the whole order, its estimate and checks, and the decision.
 * The card only answers its pending approval; it never sends an order.
 */
import { useEffect, useRef, useState } from 'react'
import { Button, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { RiskCheckId } from '@deepseek-ai/dsh-experimental-trading'
import type { Translate } from '../chart/model.ts'
import { money, positive, price, share } from '../format.ts'
import type { NS, TradingKey } from '../locales.ts'
import {
  bracketLine, cancelLines, MISSING, type OrderFields, orderLine, type RecordedCancelOrder, type RecordedPlan, requestFields,
  submissionLine,
} from '../order-text.ts'
import css from './Approval.module.css'

/** Tools whose approvals this entry presents. */
export const TRADING_TOOLS: ReadonlySet<string> = new Set(['place_order', 'cancel_order'])

/**
 * Elect this entry for a pending trading approval; any other pending interaction falls through to the next chain entry.
 * @param owner - composer chain owner props.
 * @returns the pending approval, or null to let the next entry decide.
 */
export function selectTradingApproval({ pendingInteraction }: ComposerChainProps): PendingApproval | null {
  return pendingInteraction?.kind === 'approval' && TRADING_TOOLS.has(pendingInteraction.toolName) ? pendingInteraction : null
}

/** The approval members the card uses. */
export type AnswerableApproval = Pick<PendingApproval, 'key' | 'toolName' | 'callId' | 'reason' | 'answerable' | 'answer'>

/** Full props of the takeover. */
export type TradingApprovalProps = PropsRuntime<'conversation.composer'> & { readonly matched: PendingApproval } & PropsLocale<typeof NS>

/**
 * Read this call's proposal from the `trading` projection and render the card; a proposal of another call is never shown.
 * @param props - the matched approval, the projection seat, and copy.
 * @returns the card.
 */
export function TradingApproval({ matched, useProjection, t }: Pick<TradingApprovalProps, 'matched' | 'useProjection' | 't'>) {
  const callId = matched.callId
  const view = useProjection('trading', value => value?.proposals.find(item => item.callId !== undefined && item.callId === callId))
  return <ApprovalCard key={matched.key} pending={matched} view={view} t={t} />
}

/** A recorded order with the fields a cancellation's order and a bracket entry add. */
interface RecordedCardOrder extends RecordedCancelOrder {
  readonly symbol?: { readonly ticker?: unknown; readonly assetClass?: unknown } | null
  readonly bracket?: { readonly takeProfit?: unknown; readonly stopLoss?: unknown } | null
}

/** A proposal as the session log records it; the log is read without validation, so every field may be missing or of another type. */
export interface RecordedProposal {
  readonly referencePrice?: unknown
  readonly kind?: unknown
  readonly mode?: unknown
  readonly source?: unknown
  readonly rationale?: unknown
  readonly order?: RecordedCardOrder | null
  readonly plan?: RecordedPlan | null
  readonly quote?: { readonly bid?: unknown; readonly ask?: unknown } | null
  readonly marketOpen?: unknown
  readonly reduceOnly?: unknown
  readonly estimatedNotional?: unknown
  readonly equityPct?: unknown
  readonly checks?: unknown
}

/** A recorded risk check. */
interface RecordedCheck {
  readonly id?: unknown
  readonly ok?: unknown
  readonly detail?: unknown
}

/** Every risk check's name; a check this build does not know shows its id. */
const CHECK_NAMES: Readonly<Record<RiskCheckId, TradingKey>> = {
  'quote': 'check.quote', 'size': 'check.size', 'halted': 'check.halted', 'symbol-list': 'check.symbol-list',
  'stale-quote': 'check.stale-quote', 'stop-type': 'check.stop-type', 'shorting': 'check.shorting',
  'order-notional': 'check.order-notional', 'position-size': 'check.position-size', 'cash': 'check.cash',
  'daily-loss': 'check.daily-loss', 'orders-per-day': 'check.orders-per-day',
}

const objectOf = (value: unknown): object | undefined => typeof value === 'object' && value !== null ? value : undefined
const finite = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) ? value : undefined
const listOf = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : []

const isCheckId = (id: unknown): id is RiskCheckId => typeof id === 'string' && Object.hasOwn(CHECK_NAMES, id)

function checkText(t: Translate, check: RecordedCheck): string {
  return t('approval.check', {
    name: isCheckId(check.id) ? t(CHECK_NAMES[check.id]) : String(check.id),
    detail: typeof check.detail === 'string' ? check.detail : MISSING,
    result: t(check.ok === true ? 'check.passed' : 'check.failed'),
  })
}

function Rationale({ text, t }: { readonly text: unknown; readonly t: Translate }) {
  return typeof text === 'string'
    ? <p><span className={css.muted}>{t('approval.rationale')}</span> <span>{text}</span></p>
    : null
}

function OrderBody({ proposal, line, t }: { readonly proposal: RecordedProposal; readonly line: string; readonly t: Translate }) {
  const bracket = bracketLine(t, proposal.order?.bracket)
  const plan = submissionLine(t, proposal.plan, proposal.referencePrice)
  const cost = finite(proposal.estimatedNotional)
  const equity = finite(proposal.equityPct)
  const bid = finite(proposal.quote?.bid)
  const ask = finite(proposal.quote?.ask)
  const queued = proposal.marketOpen === false && proposal.order?.symbol?.assetClass === 'equity'
  return (
    <>
      <p className={css.order}>{line}</p>
      {bracket === undefined ? null : <p className={css.order}>{bracket}</p>}
      {/* The card shows an order's body only once `complete` read its submission plan. */}
      <p className={css.muted}>{plan}</p>
      {queued ? <p className={css.warn}>{t('approval.queued')}</p> : null}
      {proposal.reduceOnly === true ? <div><Tag tone="neutral">{t('approval.reduceOnly')}</Tag></div> : null}
      <dl className={css.figures}>
        <div><dt>{t('approval.estCost')}</dt><dd>{cost === undefined ? MISSING : money(cost)}</dd></div>
        <div><dt>{t('approval.equityPct')}</dt><dd>{equity === undefined ? MISSING : share(equity)}</dd></div>
        <div>
          <dt>{t('approval.bidAsk')}</dt>
          <dd>{bid === undefined || ask === undefined ? MISSING : t('approval.quote', { bid: price(bid), ask: price(ask) })}</dd>
        </div>
      </dl>
      <Rationale text={proposal.rationale} t={t} />
      <ul className={css.checks}>
        {listOf(proposal.checks).map((item, index) => {
          const check: RecordedCheck | undefined = objectOf(item)
          return check === undefined ? null : (
            <li key={index} className={check.ok === true ? css.pass : css.fail}>{checkText(t, check)}</li>
          )
        })}
      </ul>
    </>
  )
}

function CancelBody({ proposal, line, t }: { readonly proposal: RecordedProposal; readonly line: string; readonly t: Translate }) {
  return (
    <>
      {cancelLines(t, proposal.order, line).map((text, index) => <p key={index} className={css.order}>{text}</p>)}
      <Rationale text={proposal.rationale} t={t} />
    </>
  )
}

/**
 * Whether a recorded proposal carries everything the user approves: a size, a type the desk places (a cancellation may name an
 * order of a type placed elsewhere), a time in force, the prices its type needs, both leg prices of a bracket, for an order the
 * submission plan, and for a cancellation the broker order id.
 */
function complete(t: Translate, kind: 'order' | 'cancel', proposal: RecordedProposal, fields: OrderFields): boolean {
  const order = proposal.order
  const sized = fields.qty !== undefined || fields.notional !== undefined
  const typed = fields.type !== 'other' || (kind === 'cancel' && order?.type === 'other')
  const limited = (fields.type !== 'limit' && fields.type !== 'stop_limit') || fields.limitPrice !== undefined
  const stopped = (fields.type !== 'stop' && fields.type !== 'stop_limit') || fields.stopPrice !== undefined
  const timed = typeof order?.timeInForce === 'string' && order.timeInForce !== ''
  const bracket = order?.bracket
  const legged = bracket === undefined || bracket === null
    || (positive(bracket.takeProfit) !== undefined && positive(bracket.stopLoss) !== undefined)
  const planned = kind === 'cancel' || submissionLine(t, proposal.plan, proposal.referencePrice) !== undefined
  const named = kind === 'order' || (typeof order?.id === 'string' && order.id !== '')
  return sized && typed && limited && stopped && timed && legged && planned && named
}

function ReasonLines({ reason }: { readonly reason: string | undefined }) {
  return reason === undefined ? null : <>{reason.split('\n').map((text, index) => <p key={index} className={css.reason}>{text}</p>)}</>
}

/**
 * The approval card. Until the projection delivers a proposal whose order is complete it shows the request reason and offers
 * only Reject; once the log records a decision for the proposal, both buttons are disabled. Unlike the generic approval
 * prompt, the card binds no Enter or Escape shortcut: approving a trade takes a deliberate click.
 * @param props - the pending approval, the projection's view of its proposal once delivered, and copy.
 * @returns the card.
 */
export function ApprovalCard({ pending, view, t }: {
  readonly pending: AnswerableApproval
  readonly view: { readonly proposal: RecordedProposal; readonly phase?: unknown } | undefined
  readonly t: Translate
}) {
  const [answered, setAnswered] = useState(false)
  // The in-flight guard lives in refs so a second click before re-render, or a settle after unmount, cannot re-enable it.
  const waiting = useRef(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const decided = view?.phase !== undefined && view.phase !== 'pending'
  const answer = (outcome: 'allowed-once' | 'rejected'): void => {
    if (waiting.current || decided || !pending.answerable) return
    waiting.current = true
    setAnswered(true)
    void pending.answer(outcome).catch(() => {
      if (!active.current || !pending.answerable) return
      waiting.current = false
      setAnswered(false)
    })
  }
  const proposal: RecordedProposal | undefined = view?.proposal
  const kind = proposal?.kind === 'order' || proposal?.kind === 'cancel' ? proposal.kind : undefined
  const fields = kind === undefined ? undefined : requestFields(proposal?.order ?? undefined)
  const line = proposal === undefined || kind === undefined || fields === undefined || !complete(t, kind, proposal, fields)
    ? undefined
    : orderLine(t, fields)
  const isCancel = kind === undefined ? pending.toolName === 'cancel_order' : kind === 'cancel'
  const mode = proposal?.mode === 'live' || proposal?.mode === 'paper' ? proposal.mode : undefined
  const source = proposal?.source === 'dsh-agent' ? 'approval.sourceAgent' : proposal?.source === 'claude-code-mcp' ? 'approval.sourceMcp'
    : undefined
  return (
    <div className={css.card} data-trading-approval={pending.key} aria-busy={answered}>
      <div className={css.head}>
        <h3>{t(isCancel ? 'approval.cancelTitle' : 'approval.orderTitle')}</h3>
        {mode === undefined
          ? null
          : <Tag tone={mode === 'live' ? 'danger' : 'info'}>{t(mode === 'live' ? 'mode.live' : 'mode.paper')}</Tag>}
      </div>
      {proposal === undefined || line === undefined ? (
        <>
          <p className={css.muted}>{t(proposal === undefined ? 'approval.loading' : 'approval.unreadable')}</p>
          <ReasonLines reason={pending.reason} />
        </>
      ) : kind === 'cancel'
        ? <CancelBody proposal={proposal} line={line} t={t} />
        : <OrderBody proposal={proposal} line={line} t={t} />}
      {source === undefined ? null : <p className={css.muted}>{t(source)}</p>}
      <p className={css.muted} aria-live="polite">{t(decided ? 'approval.decided' : 'approval.waiting')}</p>
      <div className={css.actions}>
        <Button variant="outline" disabled={answered || decided} onClick={() => { answer('rejected') }}>{t('approval.reject')}</Button>
        <Button variant="primary" disabled={answered || decided || line === undefined} onClick={() => { answer('allowed-once') }}>
          {t(isCancel ? 'approval.approveCancel' : 'approval.approve')}
        </Button>
      </div>
    </div>
  )
}
