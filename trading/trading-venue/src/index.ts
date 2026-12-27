/**
 * Service Definition for a trading venue. One implementation provides
 * account reads, market data, order submission, Halt, and order updates at
 * `ctx.tradingVenue`; consumers (the order executor, the Trading panel
 * gateway, the MCP endpoint) depend only on this class.
 *
 * @module @deepseek-ai/dsh-experimental-trading-venue
 */
import { type Context, Service } from '@deepseek-ai/cordis'
import type {
  AccountSnapshot, Asset, AssetClass, Bar, BarQuery, BrokerOrder, BrokerOrderId, BrokerOrderRequest, ClientOrderId, MarketFeed,
  MarketStreamEvent, MarketUsage, OrderStreamEvent, PositionSnapshot, Quote, ReplaceChange, Timeframe, TradingMode, TradingSymbol,
  VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'

declare module '@deepseek-ai/cordis' {
  interface Context {
    tradingVenue: TradingVenueGateway
  }
  interface Events {
    /**
     * The venue's readiness changed.
     * @mode emit
     * @param status - new readiness.
     * @param reason - readable cause, such as the account setting that drifted.
     */
    'trading/venue-status'(status: VenueStatus, reason: string): void
  }
}

/** Why a venue operation failed. */
export type VenueErrorCode =
  | 'unconfigured'
  | 'auth'
  | 'blocked'
  | 'halted'
  | 'rejected'
  | 'not-found'
  | 'rate-limited'
  | 'unavailable'
  | 'unknown-outcome'

/** A venue failure with a desk-level code and, when the broker sent one, its numeric code. */
export class VenueError extends Error {
  override readonly name = 'VenueError'

  /**
   * @param message - readable reason shown to the model and the user.
   * @param code - desk-level failure kind.
   * @param brokerCode - broker's numeric error code, when present.
   */
  constructor(message: string, readonly code: VenueErrorCode, readonly brokerCode?: number) {
    super(message)
  }
}

/**
 * A trading venue. Every method that reaches the broker resolves the API keys at call time and throws
 * {@link VenueError} on failure. `submitOrder` and `replaceOrder` refuse while the venue is `halted` or `blocked`; `closePosition`
 * and `flatten` are reduce-only and run whenever keys exist, including while halted or blocked. `halt` never fails
 * because the broker is unreachable: it halts the desk first and keeps retrying the broker suspension.
 */
export abstract class TradingVenueGateway extends Service {
  /** @param ctx - the plugin context. */
  constructor(ctx: Context) {
    super(ctx, 'tradingVenue')
  }

  /**
   * Current readiness.
   * @returns the venue status.
   */
  abstract status(): VenueStatus

  /**
   * Account mode this venue trades in, as the provider resolves it from its configuration.
   * @returns `paper`, or `live` whenever orders can move real money.
   */
  abstract mode(): TradingMode

  /**
   * Readable cause of the current status, for the user's status display.
   * @returns the saved Halt reason while halted, the block reason while blocked, why setup has not completed while
   *   unconfigured, and an empty string while ready.
   */
  abstract statusReason(): string

  /**
   * Read the account.
   * @returns equity, cash, last equity, buying power, and whether trading is blocked.
   */
  abstract account(): Promise<AccountSnapshot>

  /**
   * Read open positions.
   * @returns every open position.
   */
  abstract positions(): Promise<PositionSnapshot[]>

  /**
   * Read open orders.
   * @returns every order the broker still works.
   */
  abstract openOrders(): Promise<BrokerOrder[]>

  /**
   * Look up one order by the idempotency key it was submitted with, whether it is still open or not.
   * @param clientOrderId - idempotency key the order was submitted with.
   * @returns the order, or undefined when the broker has no order with that key.
   */
  abstract order(clientOrderId: ClientOrderId): Promise<BrokerOrder | undefined>

  /**
   * Look up one order by the broker's id for it, whether it is still open or not. Reconciliation follows a replace chain
   * (`replacedBy`, `replaces`) with it when the order stream missed the replace.
   * @param id - broker order id.
   * @returns the order, or undefined when the broker has no order with that id.
   */
  abstract orderById(id: BrokerOrderId): Promise<BrokerOrder | undefined>

  /**
   * Read broker facts for one instrument.
   * @param symbol - instrument.
   * @returns tradability, fractional support, minimum size, and price tick.
   */
  abstract asset(symbol: TradingSymbol): Promise<Asset>

  /**
   * Whether the instrument's market is open now.
   * @param symbol - instrument.
   * @returns true during regular hours for equities, always true for crypto.
   */
  abstract marketOpen(symbol: TradingSymbol): Promise<boolean>

  /**
   * Read the latest quote.
   * @param symbol - instrument.
   * @returns best bid, best ask, and quote time.
   */
  abstract latestQuote(symbol: TradingSymbol): Promise<Quote>

  /**
   * Read bar history, oldest first.
   * @param symbol - instrument.
   * @param timeframe - bar timeframe.
   * @param query - time range and maximum count.
   * @returns at most `query.limit` bars, oldest first.
   */
  abstract bars(symbol: TradingSymbol, timeframe: Timeframe, query: BarQuery): Promise<Bar[]>

  /**
   * Submit an order. A retry with the same `clientOrderId` returns the existing order instead of creating a second one.
   * Refused while halted or blocked, including a Halt that arrives while the order is still being prepared.
   * @param request - approved, planned order.
   * @returns the order as the broker accepted it.
   */
  abstract submitOrder(request: BrokerOrderRequest): Promise<BrokerOrder>

  /**
   * Replace one open order atomically: the broker creates a successor order (`replaces` names this one) and marks this
   * one `replaced`, so the position is never without the order in between. Refused while halted or blocked, including a
   * Halt that arrives while the request is being prepared. A retry with the same `clientOrderId` never replaces twice:
   * the venue looks the successor up by that id and treats a live successor as applied and a rejected, canceled, or
   * expired one as not applied.
   * @param id - the order to replace.
   * @param change - the fields to change; absent fields stay.
   * @param clientOrderId - the successor's idempotency key, deterministic per predecessor and change.
   * @returns the successor as the broker reported it; the order stream confirms whether the replace took effect.
   * @throws {@link VenueError} `rejected` when the broker refused it or did not apply it, `unknown-outcome` when it may
   *   have applied but could not be confirmed.
   */
  abstract replaceOrder(id: BrokerOrderId, change: ReplaceChange, clientOrderId: ClientOrderId): Promise<BrokerOrder>

  /**
   * Whether the broker replaces open orders of an asset class.
   * @param assetClass - market of the order's instrument.
   * @returns true when `replaceOrder` works for it.
   */
  abstract replaceSupported(assetClass: AssetClass): boolean

  /**
   * Cancel one open order.
   * @param id - broker order id.
   * @returns when the broker accepted the cancellation.
   */
  abstract cancelOrder(id: BrokerOrderId): Promise<void>

  /**
   * Cancel the instrument's open orders, then close the position at market; allowed while halted or blocked. Throws
   * {@link VenueError} with code `not-found` when there is no position for the instrument; the instrument's open orders
   * are cancelled even then.
   * @param symbol - instrument.
   * @returns the closing order.
   */
  abstract closePosition(symbol: TradingSymbol): Promise<BrokerOrder>

  /**
   * Cancel every open order, then attempt to close every position at market; allowed while halted or blocked. When any
   * position fails to close it throws {@link VenueError} with code `rejected` naming the failed instruments; the closes
   * that succeeded still stand.
   * @returns the closing orders.
   */
  abstract flatten(): Promise<BrokerOrder[]>

  /**
   * Halt the desk now and persist it; then suspend trading at the broker, retrying until confirmed (a failed attempt
   * leaves the suspension pending and the drift watch retries it). Works without keys and while blocked.
   * @param reason - readable cause shown in the panel.
   * @returns when the desk is halted; the broker suspension may still be pending.
   */
  abstract halt(reason: string): Promise<void>

  /**
   * Re-apply the account safety settings and lift the Halt. Refuses with {@link VenueError} while the venue is
   * `unconfigured` or `blocked`. It may resolve with the desk still halted: a Halt requested after the resume began
   * wins. Check {@link TradingVenueGateway.status} once it resolves.
   * @returns when the broker and the saved Halt state agree; the desk is running or, when a later Halt won, halted.
   */
  abstract resume(): Promise<void>

  /**
   * Receive order updates and gaps; the venue streams only while at least one listener is registered. After a gap the
   * listener must re-read open orders and positions, because missed updates are not replayed. A gap is delivered only
   * after the stream has re-authenticated and is listening again, so a re-read made after it cannot miss updates, or
   * once when the stream stops for good. A listener that throws does not keep an event from the other listeners.
   * @param listener - called once per event.
   * @returns a disposer that removes the listener.
   */
  abstract subscribeOrderUpdates(listener: (event: OrderStreamEvent) => void): () => void

  /**
   * The equity data feed the venue serves quotes, bars, and stream prints from.
   * @returns `iex` or `sip`.
   */
  abstract feed(): MarketFeed

  /**
   * Market-data subscriptions in use, for the user's display of the data plan's stock-symbol limit.
   * @returns stock and crypto subscription counts and the stock limit.
   */
  abstract marketUsage(): MarketUsage

  /**
   * Receive live prints and quotes for one instrument. Subscriptions are reference-counted per instrument across every
   * caller: the venue subscribes upstream with the first listener and unsubscribes after the last, and it keeps at most
   * one stream per asset class open while any listener remains. After a reconnect each listener gets a gap and must
   * re-read what it shows. A listener that throws does not keep an event from the other listeners.
   * @param symbol - instrument.
   * @param listener - called once per event.
   * @returns a disposer that removes the listener; calling it again does nothing.
   * @throws {@link VenueError} with code `rejected` when a new stock symbol would exceed the data plan's limit.
   */
  abstract subscribeMarket(symbol: TradingSymbol, listener: (event: MarketStreamEvent) => void): () => void
}

export default TradingVenueGateway
