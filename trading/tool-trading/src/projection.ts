/**
 * The `trading` session projection: the agent's latest chart focus, its chart annotations, fill marks, and each
 * proposal's outcome, folded from committed events so the browser reads them from the Session store after any reload.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/projection
 */
import { isTimeframe, parseSymbol } from '@deepseek-ai/dsh-experimental-trading'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import { type TradingEvent, tradingEventOf } from './records.ts'
import type {
  AgentFocus, ChartAnnotation, FillMark, LoggedOrder, ProposalPhase, ProposalView, TradingProjectionState, TradingSessionView,
} from './types.ts'

/** Retention bounds of the projection. */
export const PROJECTION_BOUNDS = { annotationsPerTicker: 20, tickers: 50, fillsPerTicker: 200, proposals: 50, approvals: 50 } as const

const ORDER_TOOLS: ReadonlySet<string> = new Set(['place_order', 'cancel_order'])
const FOCUS_TOOLS: ReadonlySet<string> = new Set(['get_bars', 'place_order'])

/**
 * The state of a log with no trading events.
 * @returns an empty state.
 */
export function emptyTradingState(): TradingProjectionState {
  return { focus: null, annotations: {}, fills: {}, proposals: [], approvals: {} }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Read an own entry: tickers and approval ids are log data, so a key such as `constructor` or `__proto__` must not reach
 * an `Object.prototype` member. Writes go through computed keys and `Object.fromEntries`, which define own properties.
 */
function own<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

/** Keep the last `limit` keys of a record, in insertion order. */
function lastKeys<T>(record: Readonly<Record<string, T>>, limit: number): Record<string, T> {
  return Object.fromEntries(Object.entries(record).slice(-limit))
}

interface FocusCall {
  readonly callId: ToolCallId
  readonly name: string
  readonly arguments: string
}

function focusOf(state: TradingProjectionState, data: FocusCall): TradingProjectionState {
  let args: unknown
  try {
    args = JSON.parse(data.arguments)
  } catch {
    return state // Malformed model JSON never moves the chart; the call itself reports the error.
  }
  if (!isRecord(args) || typeof args.symbol !== 'string') return state
  let ticker: string
  try {
    ticker = parseSymbol(args.symbol).ticker
  } catch {
    return state // An unparseable symbol never moves the chart.
  }
  const timeframe = typeof args.timeframe === 'string' && isTimeframe(args.timeframe)
    ? args.timeframe
    : data.name === 'place_order' && state.focus?.ticker === ticker ? state.focus.timeframe : undefined
  const focus: AgentFocus = { ticker, callId: data.callId, ...timeframe === undefined ? {} : { timeframe } }
  return { ...state, focus }
}

function updateProposal(
  state: TradingProjectionState, match: (view: ProposalView) => boolean, patch: (view: ProposalView) => ProposalView,
): TradingProjectionState {
  const index = state.proposals.findIndex(match)
  if (index === -1) return state
  const proposals = [...state.proposals]
  proposals[index] = patch(proposals[index] as ProposalView)
  return { ...state, proposals }
}

// Committed payloads are durable data: a log written by another build, or edited, may carry a payload the types do not
// describe, and the registry calls `apply` without a guard. Each payload is checked before the fold reads it; one that
// fails leaves the state unchanged.
const text = z.string().min(1)
const finiteNumber = z.number().refine(Number.isFinite)
const point = z.object({ t: finiteNumber, price: finiteNumber })
const orderStatus = z.enum(['open', 'partially_filled', 'filled', 'canceled', 'rejected', 'expired'])
// A cancellation's order may carry bracket legs at any depth; each must be a record so the wire view can rebuild it.
const loggedLeg = z.object({
  get legs() { return z.array(loggedLeg).optional() },
})
const PAYLOADS = {
  'tool/call': z.object({ callId: text, name: z.string(), arguments: z.string() }),
  'trading/annotation': z.object({
    ticker: text,
    action: z.enum(['draw', 'clear']),
    callId: text,
    annotations: z.array(z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('level'), label: z.string(), price: finiteNumber }),
      z.object({ kind: z.literal('zone'), label: z.string(), low: finiteNumber, high: finiteNumber }),
      z.object({ kind: z.literal('trend'), label: z.string(), from: point, to: point }),
      z.object({ kind: z.literal('note'), label: z.string(), at: point }),
    ])),
  }),
  // The view carries the proposal whole; these are the fields every reader of a proposal relies on.
  'trading/proposal': z.object({
    kind: z.enum(['order', 'cancel']), proposalId: text, callId: text.optional(), source: z.enum(['dsh-agent', 'claude-code-mcp']),
    mode: z.enum(['paper', 'live']), rationale: z.string(),
    order: z.object({ symbol: z.object({ ticker: text }), side: z.enum(['buy', 'sell']), legs: z.array(loggedLeg).optional() }),
  }),
  'approval/asked': z.object({ id: text, toolName: z.string(), callId: text.optional() }),
  'approval/decided': z.object({ id: text, outcome: z.enum(['allowed-once', 'rejected', 'cancelled', 'unavailable']) }),
  'trading/order': z.object({
    proposalId: text, outcome: z.enum(['submitted', 'cancelled', 'failed', 'unknown']), orderId: text.optional(),
    status: orderStatus.optional(), message: z.string().optional(),
  }),
  'trading/fill': z.object({
    proposalId: text, ticker: text, side: z.enum(['buy', 'sell']), fillQty: finiteNumber, fillPrice: finiteNumber.optional(),
    filledQty: finiteNumber, filledAvgPrice: finiteNumber.optional(), status: orderStatus, t: finiteNumber,
  }),
} as const

const valid = (type: keyof typeof PAYLOADS, data: unknown): boolean => PAYLOADS[type].safeParse(data).success

/** A withdrawn ask (`cancelled`) and a fail-closed one (`unavailable`) are not the user's rejection. */
const APPROVAL_PHASE: Readonly<Record<'allowed-once' | 'rejected' | 'cancelled' | 'unavailable', ProposalPhase>> = {
  'allowed-once': 'approved', rejected: 'rejected', cancelled: 'cancelled', unavailable: 'cancelled',
}

const ORDER_PHASE: Readonly<Record<'submitted' | 'cancelled' | 'failed' | 'unknown', ProposalPhase>> = {
  submitted: 'submitted', cancelled: 'cancelled', failed: 'failed', unknown: 'unknown',
}

/**
 * Fold one committed event.
 * @param state - state over all prior events.
 * @param event - the next event.
 * @returns the next state; the same reference for an event the projection does not read.
 */
export function applyTradingEvent(state: TradingProjectionState, logged: SessionEvent): TradingProjectionState {
  const event: SessionEvent | TradingEvent = tradingEventOf(logged) ?? logged
  switch (event.type) {
    case 'tool/call':
      return valid(event.type, event.data) && FOCUS_TOOLS.has(event.data.name) ? focusOf(state, event.data) : state
    case 'trading/annotation': {
      if (!valid(event.type, event.data)) return state
      const { ticker, action, annotations } = event.data
      const rest = Object.fromEntries(Object.entries(state.annotations).filter(([key]) => key !== ticker))
      if (action === 'clear') return { ...state, annotations: rest }
      const kept: ChartAnnotation[] = [...own(state.annotations, ticker) ?? [], ...annotations]
        .slice(-PROJECTION_BOUNDS.annotationsPerTicker)
      return { ...state, annotations: lastKeys({ ...rest, [ticker]: kept }, PROJECTION_BOUNDS.tickers) }
    }
    case 'trading/proposal': {
      if (!valid(event.type, event.data)) return state
      const proposal = event.data
      if (state.proposals.some(view => view.proposal.proposalId === proposal.proposalId)) return state
      const view: ProposalView = {
        proposal, phase: 'pending', filledQty: 0, ...proposal.callId === undefined ? {} : { callId: proposal.callId },
      }
      return { ...state, proposals: [...state.proposals, view].slice(-PROJECTION_BOUNDS.proposals) }
    }
    case 'approval/asked': {
      if (!valid(event.type, event.data)) return state
      const { id, toolName, callId } = event.data
      if (!ORDER_TOOLS.has(toolName) || callId === undefined) return state
      return { ...state, approvals: lastKeys({ ...state.approvals, [id]: callId }, PROJECTION_BOUNDS.approvals) }
    }
    case 'approval/decided': {
      if (!valid(event.type, event.data)) return state
      const callId = own(state.approvals, event.data.id)
      if (callId === undefined) return state
      const phase = APPROVAL_PHASE[event.data.outcome]
      return updateProposal(state, view => view.callId === callId && view.phase === 'pending', view => ({ ...view, phase }))
    }
    case 'trading/order': {
      if (!valid(event.type, event.data)) return state
      const { proposalId, outcome, orderId, status, message } = event.data
      return updateProposal(state, view => view.proposal.proposalId === proposalId, view => ({
        ...view, phase: ORDER_PHASE[outcome],
        ...orderId === undefined ? {} : { orderId }, ...status === undefined ? {} : { status },
        ...message === undefined ? {} : { message },
      }))
    }
    case 'trading/fill': {
      if (!valid(event.type, event.data)) return state
      const fill = event.data
      const price = fill.fillPrice ?? fill.filledAvgPrice
      // A priceless fill has no chart mark; it still updates the proposal.
      const marks: FillMark[] | undefined = price === undefined
        ? undefined
        : [...own(state.fills, fill.ticker) ?? [], { t: fill.t, side: fill.side, price, qty: fill.fillQty }]
          .slice(-PROJECTION_BOUNDS.fillsPerTicker)
      const withFill = marks === undefined
        ? state
        : { ...state, fills: lastKeys({ ...state.fills, [fill.ticker]: marks }, PROJECTION_BOUNDS.tickers) }
      return updateProposal(withFill, view => view.proposal.proposalId === fill.proposalId, view => ({
        ...view, status: fill.status, filledQty: fill.filledQty,
        ...fill.filledAvgPrice === undefined ? {} : { filledAvgPrice: fill.filledAvgPrice },
      }))
    }
    default:
      // SessionEventMap is merge-extensible; every other event leaves the projection unchanged.
      return state
  }
}

const views = new WeakMap<TradingProjectionState, TradingSessionView>()

/**
 * A logged order without a client order id, at every depth of its legs: an older build logged cancellations with it.
 * @param order - the logged order.
 * @returns the order the browser sees.
 */
function orderView(order: LoggedOrder): LoggedOrder {
  const { clientOrderId: _clientOrderId, legs, ...fields } = order
  return legs === undefined ? fields : { ...fields, legs: legs.map(orderView) }
}

function proposalView(view: ProposalView): ProposalView {
  const { proposal } = view
  if (proposal.kind !== 'cancel') return view
  return { ...view, proposal: { ...proposal, order: orderView(proposal.order) } }
}

/**
 * The wire view: the state without the approval index and without client order ids, reused per state reference so
 * internal-only changes do not republish.
 * @param state - current state.
 * @returns the browser's view.
 */
function viewOf(state: TradingProjectionState): TradingSessionView {
  let view = views.get(state)
  if (view === undefined) {
    const { approvals: _approvals, proposals, ...rest } = state
    view = { ...rest, proposals: proposals.map(proposalView) }
    views.set(state, view)
  }
  return view
}

const record = z.custom<Readonly<Record<string, unknown>>>(isRecord)
const sessionViewFields = {
  focus: z.custom<AgentFocus | null>(value => value === null || isRecord(value)),
  annotations: z.record(z.string(), z.array(record)),
  fills: z.record(z.string(), z.array(record)),
  proposals: z.array(record),
}
// Persisted caches are re-derived from the log whenever `stateVersion` changes; these schemas check the record
// structure the fold relies on, not every field of every proposal.
const stateShape = z.object({ ...sessionViewFields, approvals: z.record(z.string(), z.string()) })
const viewShape = z.object(sessionViewFields)
const stateSchema = z.custom<TradingProjectionState>(value => stateShape.safeParse(value).success)
const viewSchema = z.custom<TradingSessionView>(value => viewShape.safeParse(value).success)

/** The `trading` projection unit `tool-trading` registers. */
export const tradingProjectionDefinition = {
  key: 'trading',
  stateVersion: 1,
  stateSchema,
  init: () => emptyTradingState(),
  apply: applyTradingEvent,
  wire: { viewSchema, view: viewOf },
} satisfies ProjectionDefinition<'trading', TradingProjectionState>
