/**
 * Trading domain values shared by the trading provider, executor, gateway, and browser UI.
 *
 * @module @deepseek-ai/dsh-experimental-trading/types
 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Market an instrument trades in. */
export type AssetClass = 'equity' | 'crypto'

/** A canonical instrument: `AAPL`, `BRK.B`, or a crypto pair such as `BTC/USD`. */
export interface TradingSymbol {
  /** Market the instrument trades in. */
  readonly assetClass: AssetClass
  /** Upper-case ticker; crypto pairs use `BASE/QUOTE`. */
  readonly ticker: string
}

/** One supported chart and bar timeframe; `TIMEFRAMES` lists them shortest first. */
export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1D' | '1W'

/** One OHLCV candle; `t` is the bucket start in UTC epoch milliseconds. */
export interface Bar {
  /** Bucket start, UTC epoch milliseconds. */
  readonly t: number
  /** Open price. */
  readonly o: number
  /** High price. */
  readonly h: number
  /** Low price. */
  readonly l: number
  /** Close (latest) price. */
  readonly c: number
  /** Traded volume. */
  readonly v: number
}

/** Best bid and ask at time `t` (UTC epoch milliseconds). */
export interface Quote {
  /** Best bid price. */
  readonly bid: number
  /** Best ask price. */
  readonly ask: number
  /** Quote time, UTC epoch milliseconds. */
  readonly t: number
}

/** One executed trade print from the market-data stream. */
export interface Trade {
  /** Trade time, UTC epoch milliseconds. */
  readonly t: number
  /** Execution price. */
  readonly price: number
  /** Executed size. */
  readonly size: number
}

/** Order direction. */
export type Side = 'buy' | 'sell'

/** Order types the desk accepts. */
export type OrderType = 'market' | 'limit' | 'stop' | 'stop_limit'

/**
 * Order types a venue places: the agent's {@link OrderType}s plus `trailing_stop` (stocks only), which only the user's
 * protective controls send. Session events keep recording {@link OrderType}.
 */
export type VenueOrderType = OrderType | 'trailing_stop'

/** A trailing stop's distance below the high-water mark: a percent (`3` = 3%) or a dollar amount. */
export type Trail =
  | {
    /** Percent of the high-water mark. */
    readonly kind: 'percent'
    /** Percent, `3` = 3%. */
    readonly value: number
  }
  | {
    /** Dollar distance. */
    readonly kind: 'price'
    /** Dollars below the high-water mark. */
    readonly value: number
  }

/** Exit-only one-cancels-other pair on a held stock position: a take-profit limit and a stop sharing one quantity. */
export interface OcoExit {
  /** Take-profit limit price. */
  readonly takeProfit: number
  /** Stop trigger price. */
  readonly stopLoss: number
  /** Limit price of a stop-limit stop leg; absent for a stop-market leg. */
  readonly stopLimit?: number
}

/** What one replace changes on an open order; absent fields stay as they are. */
export interface ReplaceChange {
  /** New quantity. */
  readonly qty?: number
  /** New stop trigger. */
  readonly stopPrice?: number
  /** New limit price. */
  readonly limitPrice?: number
  /** New trailing distance; Alpaca keeps the trail's kind. */
  readonly trail?: Trail
}

/** Time-in-force values the desk accepts. */
export type TimeInForce = 'day' | 'gtc' | 'ioc'

/** Equity bracket legs attached to an entry order. */
export interface Bracket {
  /** Take-profit limit price. */
  readonly takeProfit: number
  /** Stop-loss stop price. */
  readonly stopLoss: number
}

/** An order as proposed by an agent, before validation and risk checks. Exactly one of `qty` and `notional` is set. */
export interface OrderRequest {
  /** Instrument. */
  readonly symbol: TradingSymbol
  /** Direction. */
  readonly side: Side
  /** Quantity in shares or coins. */
  readonly qty?: number
  /** Dollar amount for a notional market order. */
  readonly notional?: number
  /** Order type. */
  readonly type: OrderType
  /** Limit price for `limit` and `stop_limit`. */
  readonly limitPrice?: number
  /** Stop price for `stop` and `stop_limit`. */
  readonly stopPrice?: number
  /** Time in force. */
  readonly timeInForce: TimeInForce
  /** Optional equity bracket. */
  readonly bracket?: Bracket
}

/** Broker facts about one instrument that order validation needs. */
export interface Asset {
  /** Instrument these facts describe. */
  readonly symbol: TradingSymbol
  /** Whether the broker accepts orders for it now. */
  readonly tradable: boolean
  /** Whether fractional and notional orders are allowed. */
  readonly fractionable: boolean
  /** Smallest accepted quantity, when the broker publishes one. */
  readonly minOrderSize?: number
  /** Smallest order value in dollars the broker accepts, when it enforces one. */
  readonly minNotional?: number
  /** Smallest price step for limit and stop prices. */
  readonly priceIncrement: number
}

/** Executor-minted id of one order proposal; keys proposals, approvals, and client order ids on both the in-app and MCP paths. */
export type ProposalId = Branded<'TradingProposalId'>

/** Broker-assigned order id. */
export type BrokerOrderId = Branded<'TradingBrokerOrderId'>

/** Idempotency key sent to the broker with an order. */
export type ClientOrderId = Branded<'TradingClientOrderId'>

/** Account values the desk reads before every order. */
export interface AccountSnapshot {
  /** Current equity. */
  readonly equity: number
  /** Cash available for buys. */
  readonly cash: number
  /** Equity at the previous close. */
  readonly lastEquity: number
  /** Broker-reported buying power. */
  readonly buyingPower: number
  /** Whether the broker blocks new orders on the account. */
  readonly tradingBlocked: boolean
}

/** One open position; `qty` is negative for a short position. */
export interface PositionSnapshot {
  /** Instrument. */
  readonly symbol: TradingSymbol
  /** Signed quantity. */
  readonly qty: number
  /** Signed quantity the broker will let you sell or cover now; can lag behind `qty` right after a fill. */
  readonly qtyAvailable: number
  /** Average entry price. */
  readonly avgEntryPrice: number
  /** Latest price the broker used for valuation. */
  readonly currentPrice: number
  /** Position value at `currentPrice`. */
  readonly marketValue: number
  /** Unrealized profit or loss in dollars. */
  readonly unrealizedPl: number
}

/** Lifecycle state of a broker order; every non-terminal broker state is `open`. */
export type OrderStatus = 'open' | 'partially_filled' | 'filled' | 'canceled' | 'rejected' | 'expired'

/**
 * Lifecycle of a broker order as the venue reports it: {@link OrderStatus} plus `replaced`, an order a replace
 * superseded (`replacedBy` names its successor). Session events keep recording {@link OrderStatus}.
 */
export type BrokerOrderStatus = OrderStatus | 'replaced'

/**
 * The broker's own state of an `open` order. `accepted`: received but not yet routed (a stock order placed outside regular
 * hours). `pending_new`, `pending_cancel`, `pending_replace`: a request is in progress. `held`: an exit leg waiting on its
 * sibling; it shares the sibling's quantity. `working`: every other live state.
 */
export type OpenOrderPhase = 'working' | 'accepted' | 'pending_new' | 'pending_cancel' | 'pending_replace' | 'held'

/** Multi-leg class of an order; absent for a simple order. */
export type OrderClass = 'bracket' | 'oco' | 'oto'

/** An order as the broker reports it. */
export interface BrokerOrder {
  /** Broker order id. */
  readonly id: BrokerOrderId
  /** Idempotency key the order was submitted with. */
  readonly clientOrderId: ClientOrderId
  /** Instrument. */
  readonly symbol: TradingSymbol
  /** Direction. */
  readonly side: Side
  /** Order type; `other` for types the desk does not place. */
  readonly type: VenueOrderType | 'other'
  /** Broker time-in-force code. */
  readonly timeInForce: string
  /** Ordered quantity, when the order was quantity-based. */
  readonly qty?: number
  /** Ordered dollar amount, when the order was notional. */
  readonly notional?: number
  /** Limit price. */
  readonly limitPrice?: number
  /** Stop price. */
  readonly stopPrice?: number
  /** Filled quantity so far. */
  readonly filledQty: number
  /** Average fill price, once anything filled. */
  readonly filledAvgPrice?: number
  /** Lifecycle state. */
  readonly status: BrokerOrderStatus
  /** Submission time, UTC epoch milliseconds. */
  readonly submittedAt?: number
  /** Bracket exit orders the broker created with this order (take-profit limit and stop-loss), when it returned them. */
  readonly legs?: readonly BrokerOrder[]
  /** The broker's own state while `status` is `open`; absent otherwise. */
  readonly phase?: OpenOrderPhase
  /** Multi-leg class; absent for a simple order. */
  readonly orderClass?: OrderClass
  /** Trailing distance of a trailing stop; its `stopPrice` is the current stop level. */
  readonly trail?: Trail
  /** Highest price since a trailing stop was placed. */
  readonly highWaterMark?: number
  /** The order this one replaced. */
  readonly replaces?: BrokerOrderId
  /** The order that replaced this one, while `status` is `replaced`. */
  readonly replacedBy?: BrokerOrderId
}

/**
 * A broker order as the desk shows it outside the journal and the broker request: without its idempotency key, at every
 * depth of its bracket legs.
 */
export interface DeskOrder extends Omit<BrokerOrder, 'clientOrderId' | 'legs'> {
  /** Bracket exit orders the broker created with this order, when it returned them. */
  readonly legs?: readonly DeskOrder[]
}

/** What the executor sends to the venue after approval and submission planning. */
export interface BrokerOrderRequest {
  /** Instrument. */
  readonly symbol: TradingSymbol
  /** Direction. */
  readonly side: Side
  /** Quantity; exactly one of `qty` and `notional`. */
  readonly qty?: number
  /** Dollar amount; exactly one of `qty` and `notional`. */
  readonly notional?: number
  /** Order type. */
  readonly type: VenueOrderType
  /** Limit price. */
  readonly limitPrice?: number
  /** Stop price. */
  readonly stopPrice?: number
  /** Time in force. */
  readonly timeInForce: TimeInForce
  /** Equity bracket legs. */
  readonly bracket?: Bracket
  /** Trailing distance; required for and only for `trailing_stop`. */
  readonly trail?: Trail
  /** Exit-only OCO pair (stocks); with it the request is a sell `limit` without `limitPrice`, `stopPrice`, or `bracket`. */
  readonly oco?: OcoExit
  /** Idempotency key; the same key never creates a second order. */
  readonly clientOrderId: ClientOrderId
}

/** Kind of order update; `other` covers broker events the desk only records. */
export type OrderUpdateEvent = 'new' | 'partial_fill' | 'fill' | 'canceled' | 'expired' | 'rejected' | 'replaced' | 'other'

/** One order-lifecycle event from the venue's stream. */
export interface OrderUpdate {
  /** Event kind. */
  readonly event: OrderUpdateEvent
  /** Order state after the event. */
  readonly order: BrokerOrder
  /** Event time, UTC epoch milliseconds. */
  readonly t: number
  /** Price of this fill, for fill events. */
  readonly fillPrice?: number
  /** Quantity of this fill, for fill events. */
  readonly fillQty?: number
  /** Position quantity after this fill, for fill events. */
  readonly positionQty?: number
}

/**
 * What an order-update subscriber receives: an update, or a gap after which updates may have been missed (the stream
 * reconnected, or stopped) and the subscriber must re-read open orders and positions. A gap is delivered only after the
 * stream has re-authenticated and is listening again, so a re-read made after it cannot miss updates, or once when the
 * stream stops for good.
 */
export type OrderStreamEvent =
  | { readonly kind: 'update'; readonly update: OrderUpdate }
  | { readonly kind: 'gap'; readonly reason: string }

/**
 * Venue readiness. `unconfigured`: the API keys are missing or setup has not completed yet. `ready`: setup verified
 * the account safety settings. `halted`: halted by the user or by drift. `blocked`: the account cannot be made safe,
 * or the broker refused the safety settings; exits still run, new orders and resume are refused.
 */
export type VenueStatus = 'unconfigured' | 'ready' | 'halted' | 'blocked'

/** Which account a venue trades in: `paper` moves no money, `live` does. */
export type TradingMode = 'paper' | 'live'

/** Bar history request; without `start` the venue returns the most recent `limit` bars ending at `end` (default now). */
export interface BarQuery {
  /** Earliest bar start, UTC epoch milliseconds. */
  readonly start?: number
  /** Latest bar start, UTC epoch milliseconds. */
  readonly end?: number
  /** Maximum number of bars. */
  readonly limit: number
}

/** Equity market-data feed: IEX (one exchange, free plan) or SIP (the consolidated tape). */
export type MarketFeed = 'iex' | 'sip'

/**
 * What a market-data subscriber receives for one instrument: a trade print, a quote, a gap after which prints may have
 * been missed, a refusal, or a stop. A gap is delivered only after the stream re-authenticated and re-subscribed, so a
 * REST read made after it cannot miss prints. A refusal is temporary or per symbol — the broker still counts an earlier
 * connection (the stream keeps retrying and a gap follows once it is back), or the plan's symbol limit refused this
 * symbol (other symbols keep streaming). A stop means reconnecting cannot help (rejected keys, a feed the plan does not
 * include); no prints follow until new keys, a feed change, or a different symbol set restarts it. Every `reason` is
 * readable by the user.
 */
export type MarketStreamEvent =
  | { readonly kind: 'trade'; readonly trade: Trade }
  | { readonly kind: 'quote'; readonly quote: Quote }
  | { readonly kind: 'gap'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'stopped'; readonly reason: string }

/** Market-data subscriptions in use; stock symbols count against the data plan's per-connection limit. */
export interface MarketUsage {
  /** Stock symbols subscribed now. */
  readonly equity: number
  /** Most stock symbols the data plan allows at once. */
  readonly equityLimit: number
  /** Crypto pairs subscribed now; not limited. */
  readonly crypto: number
}
