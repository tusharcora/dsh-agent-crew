/**
 * The place_order / cancel_order tool view: the whole order (from the recorded proposal, else from the persisted result), then
 * a status chip that follows the order's fills through the `trading` projection.
 */
import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { OrderStatus } from '@deepseek-ai/dsh-experimental-trading'
import type { OrderReport, ProposalView } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { RecordedProposal } from '../approval/TradingApproval.tsx'
import type { Translate } from '../chart/model.ts'
import { money, positive, price, quantity } from '../format.ts'
import { bracketLine, cancelLines, MISSING, type OrderFields, orderLine, requestFields, submissionLine } from '../order-text.ts'
import type { ToolViewInput } from './BarsToolView.tsx'
import { Denied, Running } from './Denied.tsx'
import { orderReportOf } from './meta.ts'
import css from './ToolView.module.css'

/** The projection seat the view reads. */
export type TradingProjectionSeat = PropsRuntime<'tool.call.toolview'>['useProjection']

/** What the view knows about the call's order. */
interface Described {
  /** The order's lines. */
  readonly lines: ReactNode
  /** Its displayed fields; the chip reads the size from them. */
  readonly fields: OrderFields
}

const orderLines = (texts: readonly string[]) => (
  <>{texts.map((text, index) => <span key={index} className={css.order}>{text}</span>)}</>
)

function fromProposal(proposal: RecordedProposal, t: Translate): Described | undefined {
  const kind = proposal.kind === 'order' || proposal.kind === 'cancel' ? proposal.kind : undefined
  const fields = kind === undefined ? undefined : requestFields(proposal.order ?? undefined)
  if (fields === undefined) return undefined
  const line = orderLine(t, fields)
  if (kind === 'cancel') return { lines: orderLines(cancelLines(t, proposal.order, line)), fields }
  const bracket = bracketLine(t, proposal.order?.bracket)
  const plan = submissionLine(t, proposal.plan, proposal.referencePrice)
  const cost = positive(proposal.estimatedNotional)
  // The market state is the one checked when the order was proposed; the view does not know whether it is still closed.
  const closed = proposal.marketOpen === false && proposal.order?.symbol?.assetClass === 'equity'
  const lines = (
    <>
      {orderLines(bracket === undefined ? [line] : [line, bracket])}
      {plan === undefined ? null : <span className={css.muted}>{plan}</span>}
      {closed ? <span className={css.warn}>{t('tool.proposedClosed')}</span> : null}
      {cost === undefined ? null : <span>{t('tool.estCost', { amount: money(cost) })}</span>}
    </>
  )
  return { lines, fields }
}

function fromReport(report: OrderReport, cancel: boolean, t: Translate): Described | undefined {
  const fields = requestFields({ ...report, symbol: { ticker: report.symbol } })
  if (fields === undefined) return undefined
  const line = orderLine(t, fields)
  const texts = cancel ? cancelLines(t, { id: report.orderId, filledQty: report.filledQty }, line) : [line]
  return { lines: orderLines(texts), fields }
}

/**
 * What the chip states: a broker order status, `cancel_requested` for an accepted cancellation, or `submitted` for an order the
 * log records as sent without a broker status.
 */
type ChipStatus = OrderStatus | 'cancel_requested' | 'submitted'

const REPORTED: readonly ChipStatus[] = ['open', 'partially_filled', 'filled', 'canceled', 'rejected', 'expired', 'cancel_requested']

/** Where the call's order stands: its status and fills. */
interface Progress {
  readonly status: ChipStatus
  readonly filledQty: number
  readonly filledAvgPrice: number | undefined
}

/**
 * The projection's latest broker status, else the persisted result's, else `submitted` for an order the log records as sent. A
 * status string the desk does not know is never shown.
 */
function progressOf(view: ProposalView | undefined, report: OrderReport | undefined): Progress | undefined {
  const viewStatus = REPORTED.find(item => item === view?.status)
  if (view !== undefined && viewStatus !== undefined) {
    return { status: viewStatus, filledQty: view.filledQty, filledAvgPrice: positive(view.filledAvgPrice) }
  }
  const reportStatus = REPORTED.find(item => item === report?.status)
  if (report !== undefined && reportStatus !== undefined) {
    return { status: reportStatus, filledQty: report.filledQty, filledAvgPrice: report.filledAvgPrice }
  }
  return view?.phase === 'submitted'
    ? { status: 'submitted', filledQty: view.filledQty, filledAvgPrice: positive(view.filledAvgPrice) }
    : undefined
}

/** The chip's progress and the order it follows. */
interface ChipInput extends Progress {
  readonly described: Described | undefined
}

function StatusChip({ status, filledQty, filledAvgPrice, described, t }: ChipInput & { readonly t: Translate }) {
  const qty = described?.fields.notional === undefined ? described?.fields.qty : undefined
  switch (status) {
    case 'partially_filled': return (
      <span className={`${css.chip} ${css.warn}`}>
        {qty === undefined
          ? t('tool.partialFilled', { filled: quantity(filledQty) })
          : t('tool.partial', { filled: quantity(filledQty), qty: quantity(qty) })}
      </span>
    )
    case 'filled': return (
      <span className={`${css.chip} ${css.filled}`}>
        {t('tool.filled', { price: filledAvgPrice === undefined ? MISSING : price(filledAvgPrice) })}
      </span>
    )
    case 'canceled': return <span className={css.chip}>{t('tool.canceled')}</span>
    case 'rejected': return <span className={css.chip}>{t('tool.rejected')}</span>
    case 'expired': return <span className={css.chip}>{t('tool.expired')}</span>
    case 'cancel_requested': return <span className={css.chip}>{t('tool.cancelRequested')}</span>
    case 'open':
    case 'submitted': return <span className={css.chip}>{t('tool.submitted')}</span>
    /* v8 ignore next -- closed-union exhaustiveness guard */
    default: return assertNever(status, 'ChipStatus')
  }
}

/**
 * The place_order / cancel_order view; a denial shows the order (when recorded) above every reason.
 * @param props - the call, its block, the projection seat, and copy.
 * @returns the view.
 */
export function OrderToolView(
  { callId, toolName, block, useProjection, t }: ToolViewInput & { readonly useProjection: TradingProjectionSeat },
) {
  const view = useProjection('trading', value => value?.proposals.find(item => item.callId === callId))
  const proposal: RecordedProposal | undefined = view?.proposal
  const report = 'kind' in block ? orderReportOf(block.meta) : undefined
  const described = (proposal === undefined ? undefined : fromProposal(proposal, t))
    ?? (report === undefined ? undefined : fromReport(report, toolName === 'cancel_order', t))
  if (!('kind' in block)) {
    return described === undefined
      ? <Running toolName={toolName} t={t} />
      : <div className={css.card} data-trading-tool={toolName} data-state="running">{described.lines}</div>
  }
  if (block.isError) return <Denied toolName={toolName} block={block} detail={described?.lines} t={t} />
  const progress = progressOf(view, report)
  return (
    <div className={css.card} data-trading-tool={toolName} data-state="ok">
      {described?.lines}
      {progress === undefined ? null : <StatusChip {...progress} described={described} t={t} />}
    </div>
  )
}
