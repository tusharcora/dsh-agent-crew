/**
 * Types shared by the trading executor, its tools, and the session events and journal entries it records.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/types
 */
import type {
  AssetClass, BrokerOrderId, ClientOrderId, MarketFeed, OrderRequest, OrderStatus, OrderType, ProposalId, ProtectiveRefusalCode,
  RiskCheck, Side, SubmissionPlan, Timeframe, Trail, TradingMode, TradingSymbol, VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'
import type {} from '@deepseek-ai/cordis'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-session-projection/types'

/** Who proposed an order: the in-app dsh agent, or Claude Code over the MCP endpoint. */
export type ProposalSource = 'dsh-agent' | 'claude-code-mcp'

/** Best bid and ask shown with a proposal. */
export interface ProposalQuote {
  /** Best bid. */
  readonly bid: number
  /** Best ask. */
  readonly ask: number
}

/** A checked order proposal, recorded as `trading/proposal` before the user is asked. */
export interface TradingOrderProposal {
  /** Discriminant. */
  readonly kind: 'order'
  /** Executor-minted id; keys the approval, the journal entry, and the client order id. */
  readonly proposalId: ProposalId
  /** In-app tool call id; absent for MCP proposals. */
  readonly callId?: ToolCallId
  /** Proposing agent. */
  readonly source: ProposalSource
  /** Account mode the order would trade in. */
  readonly mode: TradingMode
  /** The order as proposed. */
  readonly order: OrderRequest
  /** The agent's one-to-three-sentence reason, shown with the approval request. */
  readonly rationale: string
  /** Bid and ask at the first check. */
  readonly quote: ProposalQuote
  /** Whether the instrument's market was open at the first check. */
  readonly marketOpen: boolean
  /** Price the estimate and the cap use (limit, stop, or the touch); 0 for an unpriced reduce-only exit. */
  readonly referencePrice: number
  /** Estimated order value in dollars. */
  readonly estimatedNotional: number
  /** Estimated value as a fraction of equity. */
  readonly equityPct: number
  /** Whether the order only reduces a position, as of the first check. */
  readonly reduceOnly: boolean
  /** Broker-facing type, prices, and time in force planned at the first check. */
  readonly plan: SubmissionPlan
  /** The instrument's price tick. */
  readonly priceIncrement: number
  /** Every risk check in display order. */
  readonly checks: readonly RiskCheck[]
}

/** A cancellation proposal for one open order. */
export interface TradingCancelProposal {
  /** Discriminant. */
  readonly kind: 'cancel'
  /** Executor-minted id. */
  readonly proposalId: ProposalId
  /** In-app tool call id; absent for MCP proposals. */
  readonly callId?: ToolCallId
  /** Proposing agent. */
  readonly source: ProposalSource
  /** Account mode. */
  readonly mode: TradingMode
  /** The open order as the broker reported it at the check. */
  readonly order: LoggedOrder
  /** The agent's reason. */
  readonly rationale: string
}

/**
 * A broker order as session events record it (a cancellation's order). Its fields are frozen: they spell out the order
 * as this event has always logged it, with {@link OrderType} and {@link OrderStatus}; `loggedOrderOf` narrows a venue
 * order to it. This build writes it without the client order id; logs written by an older build carry it.
 */
export interface LoggedOrder {
  readonly id: BrokerOrderId
  /** Idempotency key; only in logs written by an older build. */
  readonly clientOrderId?: ClientOrderId
  readonly symbol: TradingSymbol
  readonly side: Side
  readonly type: OrderType | 'other'
  readonly timeInForce: string
  readonly qty?: number
  readonly notional?: number
  readonly limitPrice?: number
  readonly stopPrice?: number
  readonly filledQty: number
  readonly filledAvgPrice?: number
  readonly status: OrderStatus
  readonly submittedAt?: number
  /** Bracket exit orders the broker created with this order, when it returned them. */
  readonly legs?: readonly LoggedOrder[]
}

/** Payload of the `trading/proposal` session event. */
export type TradingProposal = TradingOrderProposal | TradingCancelProposal

/** Payload of the `trading/order` session event: what happened when an approved proposal was sent. */
export interface TradingOrderEvent {
  /** Proposal that was sent. */
  readonly proposalId: ProposalId
  /** Outcome; `unknown` means the order may exist and must be looked up before proposing again. */
  readonly outcome: 'submitted' | 'cancelled' | 'failed' | 'unknown'
  /** Broker order id, when known. */
  readonly orderId?: BrokerOrderId
  /** Broker order status, when submitted. */
  readonly status?: OrderStatus
  /** Readable failure reason. */
  readonly message?: string
}

/** Payload of the `trading/fill` session event: one fill of a desk order. */
export interface TradingFillEvent {
  /** Proposal the order came from. */
  readonly proposalId: ProposalId
  /** Broker order id. */
  readonly orderId: BrokerOrderId
  /** Instrument ticker. */
  readonly ticker: string
  /** Direction. */
  readonly side: Side
  /** Quantity of this fill. */
  readonly fillQty: number
  /** Price of this fill, when reported. */
  readonly fillPrice?: number
  /** Total filled quantity after this fill. */
  readonly filledQty: number
  /** Average fill price so far, when reported. */
  readonly filledAvgPrice?: number
  /** Order status after this fill. */
  readonly status: OrderStatus
  /** Fill time, UTC epoch milliseconds. */
  readonly t: number
}

/** One chart point: UTC epoch milliseconds and a price. */
export interface ChartPoint {
  /** UTC epoch milliseconds. */
  readonly t: number
  /** Price. */
  readonly price: number
}

/** One read-only agent annotation on the chart of a symbol; the label is stored as the model gave it, cut to one line. */
export type ChartAnnotation =
  | {
    /** A horizontal price level. */
    readonly kind: 'level'
    /** One-line label. */
    readonly label: string
    /** Level price. */
    readonly price: number
  }
  | {
    /** A price band. */
    readonly kind: 'zone'
    /** One-line label. */
    readonly label: string
    /** Bottom of the band. */
    readonly low: number
    /** Top of the band; above `low`. */
    readonly high: number
  }
  | {
    /** A line between two chart points. */
    readonly kind: 'trend'
    /** One-line label. */
    readonly label: string
    /** Start point. */
    readonly from: ChartPoint
    /** End point; later than `from`. */
    readonly to: ChartPoint
  }
  | {
    /** A short label at one chart point. */
    readonly kind: 'note'
    /** One-line label. */
    readonly label: string
    /** Where the note sits. */
    readonly at: ChartPoint
  }

/** Payload of `trading/annotation`: one annotate_chart call. */
export interface TradingAnnotationEvent {
  /** Instrument ticker the annotations belong to. */
  readonly ticker: string
  /** `draw` adds the annotations; `clear` removes every agent annotation for the ticker. */
  readonly action: 'draw' | 'clear'
  /** Annotations drawn; empty for `clear`. */
  readonly annotations: readonly ChartAnnotation[]
  /** The annotate_chart tool call. */
  readonly callId: ToolCallId
}

/** `annotate_chart` result. */
export type AnnotationReport = {
  readonly ticker: string
  readonly action: 'draw' | 'clear'
  /** Annotations drawn; 0 for `clear`. */
  readonly count: number
}

/** Where a proposal stands, as the session log records it. */
export type ProposalPhase = 'pending' | 'approved' | 'rejected' | 'submitted' | 'cancelled' | 'failed' | 'unknown'

/** One proposal and its outcome in the `trading` projection. */
export interface ProposalView {
  /** In-app tool call id; absent for MCP proposals. */
  readonly callId?: ToolCallId
  /** The proposal as recorded. */
  readonly proposal: TradingProposal
  /** Where the proposal stands. */
  readonly phase: ProposalPhase
  /** Broker order id, once known. */
  readonly orderId?: BrokerOrderId
  /** Latest broker order status. */
  readonly status?: OrderStatus
  /** Filled quantity so far. */
  readonly filledQty: number
  /** Average fill price so far, when reported. */
  readonly filledAvgPrice?: number
  /** Readable reason of a failed, unknown, or cancelled outcome. */
  readonly message?: string
}

/** One fill marked on the chart of its ticker. */
export interface FillMark {
  /** Fill time, UTC epoch milliseconds. */
  readonly t: number
  /** Direction. */
  readonly side: Side
  /** Fill price. */
  readonly price: number
  /** Quantity of this fill. */
  readonly qty: number
}

/** The symbol (and timeframe) the agent last looked at or traded. */
export interface AgentFocus {
  /** Instrument ticker. */
  readonly ticker: string
  /** Bar timeframe, when the agent named one for this ticker. */
  readonly timeframe?: Timeframe
  /** The tool call that set the focus. */
  readonly callId: ToolCallId
}

/** The browser's view of a trading session. */
export interface TradingSessionView {
  /** The agent's latest chart focus; null before any get_bars or place_order call. */
  readonly focus: AgentFocus | null
  /** Agent annotations per ticker, oldest first. */
  readonly annotations: Readonly<Record<string, readonly ChartAnnotation[]>>
  /** Fill marks per ticker, oldest first. */
  readonly fills: Readonly<Record<string, readonly FillMark[]>>
  /** Proposals, oldest first. */
  readonly proposals: readonly ProposalView[]
}

/** Host state of the `trading` projection. */
export interface TradingProjectionState extends TradingSessionView {
  /** Approval request id → tool call id, for folding `approval/decided`. */
  readonly approvals: Readonly<Record<string, ToolCallId>>
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap {
    /** Agent focus, annotations, fill marks, and proposal outcomes, with the approval index. */
    trading: TradingProjectionState
  }
  interface SessionProjectionMap {
    /** Agent focus, annotations, fill marks, and proposal outcomes the browser's trading panel reads. */
    trading: TradingSessionView
  }
}

/** The desk's session records by their `trading/*` names; see `records.ts` for how they are stored. */
export interface TradingEventMap {
  /**
   * A checked order or cancellation proposal — log-only, appended before the user is asked. The tool body
   * submits only a proposal whose own record was committed and whose tool call received an `allowed-once` decision.
   */
  'trading/proposal': TradingProposal
  /** The outcome of sending an approved proposal to the broker — log-only. */
  'trading/order': TradingOrderEvent
  /** One fill of a desk order from the broker's order stream or reconciliation — log-only. */
  'trading/fill': TradingFillEvent
  /** One annotate_chart call: read-only chart annotations drawn or cleared for a symbol — log-only. */
  'trading/annotation': TradingAnnotationEvent
}

/** A desk record name. */
export type TradingEventType = keyof TradingEventMap

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    'plugin:tool-trading/proposal': TradingProposal
    'plugin:tool-trading/order': TradingOrderEvent
    'plugin:tool-trading/fill': TradingFillEvent
    'plugin:tool-trading/annotation': TradingAnnotationEvent
  }
}

/** Which exit of a bracket a journaled leg is. */
export type BracketLeg = 'take_profit' | 'stop_loss'

/** Lifecycle of a journaled proposal. */
export type JournalStatus =
  | 'proposed' | 'denied' | 'rejected' | 'submitted' | 'partially_filled' | 'filled' | 'canceled' | 'expired' | 'failed' | 'unknown'

/**
 * One proposal or bracket exit leg in the trading journal (storage domain `trading_journal`, table `entries`, keyed by
 * proposal id; a leg gets its own id).
 */
export interface JournalEntry {
  /** Proposal id; the table key. */
  readonly proposalId: ProposalId
  /** Session whose log records the proposal; links the entry to the proposing message. */
  readonly sessionId: SessionId
  /** In-app tool call id. */
  readonly callId?: ToolCallId
  /** Proposing agent. */
  readonly source: ProposalSource
  /** Order or cancellation. */
  readonly kind: 'order' | 'cancel'
  /** Instrument ticker. */
  readonly ticker: string
  /** Direction. */
  readonly side: Side
  /** Ordered quantity. */
  readonly qty?: number
  /** Ordered dollar amount. */
  readonly notional?: number
  /** The agent's reason. */
  readonly rationale: string
  /** Idempotency key sent to the broker (order proposals only). */
  readonly clientOrderId?: ClientOrderId
  /** Broker order id once known. */
  readonly orderId?: BrokerOrderId
  /** Current lifecycle status. */
  readonly status: JournalStatus
  /** Filled quantity so far. */
  readonly filledQty: number
  /** Average fill price so far. */
  readonly filledAvgPrice?: number
  /** Trading day of the proposal, `YYYY-MM-DD` in America/New_York. */
  readonly day: string
  /** Creation time, UTC epoch milliseconds. */
  readonly createdAt: number
  /** Last update time, UTC epoch milliseconds. */
  readonly updatedAt: number
  /** Readable reason for the current status. */
  readonly note?: string
  /** For a bracket exit leg: the proposal whose entry order created it. */
  readonly parentProposalId?: ProposalId
  /** For a bracket exit leg: which exit it is. */
  readonly leg?: BracketLeg
}

/**
 * Outcome of a proposal's first check. `duplicate` returns the pending proposal an identical MCP proposal from the same
 * session already created.
 */
export type ProposeResult =
  | { readonly kind: 'denied'; readonly reasons: readonly string[] }
  | { readonly kind: 'pending'; readonly proposalId: ProposalId; readonly summary: string }
  | { readonly kind: 'duplicate'; readonly proposalId: ProposalId; readonly summary: string }

/**
 * `get_quote` result. Tool results are JSON values: the report types are type aliases with mutable arrays so each is
 * assignable to `JsonValue`.
 */
export type QuoteReport = {
  readonly symbol: string
  readonly assetClass: AssetClass
  readonly bid: number
  readonly ask: number
  readonly mid: number
  readonly ageSeconds: number
  readonly marketOpen: boolean
}

/** `get_account` result. */
export type AccountReport = {
  readonly mode: TradingMode
  readonly status: VenueStatus
  readonly equity: number
  readonly cash: number
  readonly buyingPower: number
  readonly dayPl: number
  readonly dayPlPct: number
  readonly tradingBlocked: boolean
}

/** One `get_positions` row. */
export type PositionReport = {
  readonly symbol: string
  readonly qty: number
  readonly qtyAvailable: number
  readonly avgEntryPrice: number
  readonly currentPrice: number
  readonly marketValue: number
  readonly unrealizedPl: number
}

/** One open broker order in `list_orders`. */
export type OrderRow = {
  readonly orderId: BrokerOrderId
  readonly symbol: string
  readonly side: Side
  readonly type: string
  readonly qty?: number
  readonly notional?: number
  readonly limitPrice?: number
  readonly stopPrice?: number
  readonly timeInForce: string
  readonly filledQty: number
  readonly status: OrderStatus
}

/** One desk order proposed today, in `list_orders`. */
export type JournalRow = {
  readonly proposalId: ProposalId
  readonly symbol: string
  readonly side: Side
  readonly qty?: number
  readonly notional?: number
  readonly status: JournalStatus
  readonly filledQty: number
  readonly filledAvgPrice?: number
  readonly orderId?: BrokerOrderId
  readonly note?: string
  /** Set for a bracket exit leg. */
  readonly leg?: BracketLeg
}

/** `list_orders` result. */
export type OrdersReport = {
  readonly open: OrderRow[]
  readonly today: JournalRow[]
}

/** `place_order` / `cancel_order` result. */
export type OrderReport = {
  readonly proposalId: ProposalId
  readonly orderId: BrokerOrderId
  readonly symbol: string
  readonly side: Side
  readonly type: string
  readonly qty?: number
  readonly notional?: number
  readonly limitPrice?: number
  readonly stopPrice?: number
  readonly timeInForce: string
  /** Broker status, or `cancel_requested` for an accepted cancellation. */
  readonly status: string
  readonly filledQty: number
  readonly filledAvgPrice?: number
  /** Whether a market order was sent as a capped limit. */
  readonly capped: boolean
}

/** Indicators `get_bars` can add to its summary. */
export type IndicatorName = 'sma' | 'ema' | 'rsi' | 'macd' | 'bollinger'

/** `get_bars` request after argument validation. */
export interface BarsRequest {
  readonly symbol: string
  readonly timeframe: string
  readonly limit?: number
  readonly indicators?: readonly IndicatorName[]
}

/** One swing high or low. */
export type SwingPoint = {
  readonly t: number
  readonly price: number
}

/** `get_bars` result. `bars` rows are `[t, open, high, low, close, volume]`, oldest first. */
export type BarsReport = {
  readonly symbol: string
  readonly timeframe: Timeframe
  readonly count: number
  readonly summary: {
    readonly last: number
    readonly high: number
    readonly low: number
    readonly changePct: number
    readonly swingHighs: SwingPoint[]
    readonly swingLows: SwingPoint[]
  } | null
  readonly indicators: {
    readonly sma20?: number | null
    readonly ema20?: number | null
    readonly rsi14?: number | null
    readonly macd?: { readonly macd: number | null; readonly signal: number | null; readonly histogram: number | null }
    readonly bollinger?: { readonly upper: number | null; readonly middle: number | null; readonly lower: number | null }
  }
  readonly bars: number[][]
  /** Equity feed the prices come from; absent for crypto. */
  readonly feed?: MarketFeed
}

/** The `get_bars` tool-view copy stored as the result's `meta`: the summary, the indicators, and the most recent bars. */
export type BarsMeta = {
  readonly symbol: string
  readonly timeframe: Timeframe
  readonly summary: BarsReport['summary']
  readonly indicators: BarsReport['indicators']
  /** The most recent rows, `[t, open, high, low, close, volume]`, oldest first. */
  readonly bars: number[][]
  /** Equity feed the prices come from; absent for crypto. */
  readonly feed?: MarketFeed
}

/** Id of one recorded user action. */
export type UserActionId = Branded<'TradingUserActionId'>

/** A control the user ran from the panel or Settings → Trading. */
export type UserActionKind = 'halt' | 'resume' | 'close' | 'flatten' | 'cancel' | 'stop-add' | 'order-move'

/** One user action in the trading journal (table `actions`); never a proposal, never counted, never reported to an agent. */
export interface UserActionEntry {
  readonly id: UserActionId
  /** Always `user`: the person at the desk, not an agent. */
  readonly source: 'user'
  readonly kind: UserActionKind
  /** Instrument of a Close or a protective change. */
  readonly ticker?: string
  /** The closing order of a Close, the order a cancel targeted, or the order a protective change sent. */
  readonly orderId?: BrokerOrderId
  /** Closing orders a Cancel all & flatten sent. */
  readonly orders?: number
  readonly outcome: 'done' | 'failed'
  /** Why it failed. */
  readonly note?: string
  /** Trading day, `YYYY-MM-DD` in America/New_York. */
  readonly day: string
  /** When it ran, UTC epoch milliseconds. */
  readonly at: number
  /** What a `stop-add` or `order-move` changed. */
  readonly protect?: ProtectiveRecord
}

/** What a caller supplies to record a user action. */
export type UserActionInput = Omit<UserActionEntry, 'id' | 'source' | 'day' | 'at'>

/** The new price or trail of an open order the user moves: its stop trigger, its limit (a take-profit), or its trail. */
export type MoveChange = { readonly stopPrice: number } | { readonly limitPrice: number } | { readonly trail: Trail }

/** A protective change the user confirmed in the panel, after the gateway validated its arguments. */
export type ProtectiveRequest =
  | { readonly kind: 'add-stop'; readonly symbol: TradingSymbol; readonly qty: number; readonly stopPrice: number }
  | { readonly kind: 'add-trail'; readonly symbol: TradingSymbol; readonly qty: number; readonly trail: Trail }
  | {
    readonly kind: 'move'
    readonly orderId: BrokerOrderId
    readonly change: MoveChange
    /** The user chose to lower a stop (Edit stop…); a drag never lowers one. */
    readonly lower: boolean
    /** The user accepted a brief unprotected gap where Alpaca cannot replace the order (a crypto stop). */
    readonly briefGap: boolean
  }
  | { readonly kind: 'break-even'; readonly orderId: BrokerOrderId }

/**
 * Why a protective change was refused: a check code, a venue gate, or a step that failed after an earlier one ran
 * (`take-profit-lost`, `stop-lost`, and `stop-restored`: the new stop was refused and the old one was placed again;
 * `filled-during-cancel`: the order being cancelled filled first, so nothing was placed).
 */
export type ProtectiveOutcomeCode = ProtectiveRefusalCode | 'halted' | 'blocked' | 'unconfigured' | 'unavailable' | 'venue'
  | 'replace-unsupported' | 'take-profit-lost' | 'stop-lost' | 'stop-restored' | 'not-applied' | 'filled-during-cancel'

/**
 * What Alpaca has not confirmed: a crypto stop's cancel (cancel-then-place), a take-profit's cancel (OCO conversion), the
 * new stop or the OCO pair placed after that cancel applied (`stop-place-unconfirmed`, `oco-place-unconfirmed`), or the old
 * stop placed again after the new one was refused (`stop-restore-unconfirmed`).
 */
export type ProtectiveUncertainCode = 'stop-cancel-unconfirmed' | 'take-profit-cancel-unconfirmed' | 'stop-place-unconfirmed'
  | 'oco-place-unconfirmed' | 'stop-restore-unconfirmed'

/**
 * What a protective change did. `applied`: Alpaca acknowledged it (`orderId` is the new or successor order). `pending`: sent,
 * not yet acknowledged, including a call Alpaca did not confirm (`orderId` is then the replaced order, or absent for a new
 * order); the panel rebuilds the line from Alpaca's open orders. `refused`: nothing changed, unless `code`
 * says an earlier step ran (`take-profit-lost`, `stop-lost`, `stop-restored`). `uncertain`: a cancel was sent and Alpaca
 * still listed the order after the settle window; nothing was placed, the cancel may still apply (`orderId` is that order,
 * `params.ticker` its instrument), and a later cancel arrives as a `trading/protective-notice`. `stop-restore-unconfirmed`
 * is also `uncertain`: the old stop was cancelled, the new one refused, and Alpaca did not confirm the old one placed again
 * (`orderId` is the cancelled stop, `params.price` its stop price). `stop-place-unconfirmed` and `oco-place-unconfirmed`:
 * the cancel applied and Alpaca never confirmed the order placed after it (`orderId` is the cancelled order). For these the
 * panel follows Alpaca's open orders. Messages never name a client order id.
 */
export type ProtectiveOutcome =
  | { readonly kind: 'applied'; readonly orderId: BrokerOrderId }
  | {
    readonly kind: 'pending'
    /** The order to follow; absent when Alpaca did not confirm a new order, which then has no known id. */
    readonly orderId?: BrokerOrderId
  }
  | {
    readonly kind: 'refused'
    readonly code: ProtectiveOutcomeCode
    readonly message: string
    readonly params: Readonly<Record<string, string | number>>
  }
  | {
    readonly kind: 'uncertain'
    readonly code: ProtectiveUncertainCode
    readonly orderId: BrokerOrderId
    readonly message: string
    readonly params: Readonly<Record<string, string | number>>
  }

/**
 * What the position lost after an `uncertain` outcome: its stop (`stop-gone`: the old stop's cancel applied, or the new
 * stop or the old one placed again was refused later) or its take-profit (`take-profit-gone`: the take-profit's cancel
 * applied, or the OCO pair placed after it was refused later, leaving neither exit).
 */
export type ProtectiveNoticeKind = 'stop-gone' | 'take-profit-gone'

/** A late cancel or a late refusal, recorded as the user action `actionId` before it is emitted. */
export interface ProtectiveNotice {
  readonly kind: ProtectiveNoticeKind
  readonly ticker: string
  /** The order whose cancel applied: the `uncertain` outcome's `orderId`, also when the order placed after it was refused. */
  readonly orderId: BrokerOrderId
  readonly actionId: UserActionId
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * After a protective change returned `uncertain`, the cancel Alpaca had not confirmed applied later, or the order placed
     * after the cancel (the new stop, the OCO pair, or the old stop placed again) was refused later; the matching user action
     * (`protect.notice`) is already recorded.
     * @mode emit
     * @param notice - what was removed, the instrument, the cancelled order, and the recorded user action.
     */
    'trading/protective-notice'(notice: ProtectiveNotice): void
  }
}

/** The protective details of a `stop-add` or `order-move` user action. */
export interface ProtectiveRecord {
  /** Which line changed. */
  readonly target: 'stop' | 'trail' | 'take-profit'
  readonly qty?: number
  /** Price before the change (a move). */
  readonly from?: number
  /** Price after the change. */
  readonly to?: number
  readonly trail?: Trail
  /** A standalone take-profit was converted into an OCO pair. */
  readonly converted?: boolean
  /** A crypto stop was changed by cancel-then-place after the user accepted a brief gap. */
  readonly briefGap?: boolean
  /** Set on the separate action that records a cancel which applied after an `uncertain` outcome. */
  readonly notice?: ProtectiveNoticeKind
}

/** The protective settings the panel reads live: where Add stop's line starts and the crypto stop-limit offset, as fractions. */
export interface ProtectionTerms {
  readonly stopStartDistance: number
  readonly cryptoStopLimitOffset: number
}
