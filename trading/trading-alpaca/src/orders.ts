/**
 * Alpaca account reads and order operations. Submission never duplicates and never reports "not placed" for an
 * order that may exist: after a duplicate-id rejection, a failure in transit, or an accepted but unreadable
 * response, it looks the order up by client order id, twice, before reporting anything. Replace never applies a change
 * twice: the same uncertain outcomes are settled by looking the successor up by its deterministic client order id.
 *
 * @module @deepseek-ai/dsh-experimental-trading-alpaca/orders
 */
import {
  decimalString, type AccountSnapshot, type BrokerOrder, type BrokerOrderId, type BrokerOrderRequest, type BrokerOrderStatus,
  type ClientOrderId, type PositionSnapshot, type ReplaceChange, type TradingSymbol,
} from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { AcceptedUnreadableError, type AlpacaHttp } from './http.ts'
import { mapAccount, mapOrder, mapPosition, pathSymbol } from './map.ts'
import type { RawRecord } from './types.ts'

/** Alpaca's documented error code for a reused client order id. */
const DUPLICATE_CLIENT_ORDER_ID = 40010001
/** Message Alpaca sends for a reused client order id under its generic validation code `42210000`. */
const DUPLICATE_CLIENT_ORDER_ID_MESSAGE = 'client_order_id must be unique'

function isDuplicateClientOrderId(error: VenueError): boolean {
  return error.brokerCode === DUPLICATE_CLIENT_ORDER_ID
    || (error.code === 'rejected' && error.message.toLowerCase().includes(DUPLICATE_CLIENT_ORDER_ID_MESSAGE))
}

/** Waits used by submission confirmation and position closing. */
export interface OrderTiming {
  /** Wait before the second confirming lookup, milliseconds. */
  readonly confirmDelayMs: number
  /** Wait between checks that a symbol's cancelled orders are gone, milliseconds. */
  readonly settleDelayMs: number
  /** Maximum such checks before closing anyway. */
  readonly settleChecks: number
  /** How long a cancel refused while the order is `pending_replace` is retried, milliseconds. */
  readonly pendingReplaceRetryMs: number
  /** Current time, UTC epoch milliseconds. */
  readonly now: () => number
  /** Wait implementation. */
  readonly sleep: (ms: number) => Promise<void>
}

interface MultiStatus { readonly symbol?: string; readonly status: number; readonly body?: RawRecord }

function orderBody(request: BrokerOrderRequest): Record<string, unknown> {
  return {
    symbol: request.symbol.ticker,
    side: request.side,
    type: request.type,
    time_in_force: request.timeInForce,
    client_order_id: request.clientOrderId,
    ...request.qty === undefined ? {} : { qty: decimalString(request.qty) },
    ...request.notional === undefined ? {} : { notional: decimalString(request.notional) },
    ...request.limitPrice === undefined ? {} : { limit_price: decimalString(request.limitPrice) },
    ...request.stopPrice === undefined ? {} : { stop_price: decimalString(request.stopPrice) },
    ...request.trail === undefined ? {} : request.trail.kind === 'percent'
      ? { trail_percent: decimalString(request.trail.value) }
      : { trail_price: decimalString(request.trail.value) },
    ...request.oco === undefined ? {} : {
      order_class: 'oco',
      take_profit: { limit_price: decimalString(request.oco.takeProfit) },
      stop_loss: {
        stop_price: decimalString(request.oco.stopLoss),
        ...request.oco.stopLimit === undefined ? {} : { limit_price: decimalString(request.oco.stopLimit) },
      },
    },
    ...request.bracket === undefined ? {} : {
      order_class: 'bracket',
      take_profit: { limit_price: decimalString(request.bracket.takeProfit) },
      stop_loss: { stop_price: decimalString(request.bracket.stopLoss) },
    },
  }
}

/**
 * Find an order by its client order id.
 * @param http - REST client.
 * @param id - client order id.
 * @returns the order, or undefined when Alpaca has none.
 * @throws VenueError `unknown-outcome` when Alpaca answers with an order carrying a different client order id.
 */
export async function orderByClientId(http: AlpacaHttp, id: ClientOrderId): Promise<BrokerOrder | undefined> {
  let raw: RawRecord
  try {
    raw = await http.request<RawRecord>('trading', 'GET', '/v2/orders:by_client_order_id', { query: { client_order_id: id } })
  } catch (error) {
    if (error instanceof VenueError && error.code === 'not-found') return undefined
    throw error
  }
  const order = mapOrder(raw)
  if (order.clientOrderId !== id) {
    throw new VenueError(`Alpaca returned order ${order.id} for client order id ${id}`, 'unknown-outcome')
  }
  return order
}

/**
 * Find an order by its broker id, whether it is still open or not.
 * @param http - REST client.
 * @param id - broker order id.
 * @returns the order, or undefined when Alpaca has none.
 * @throws VenueError `unknown-outcome` when Alpaca answers with an order carrying a different id.
 */
export async function orderById(http: AlpacaHttp, id: BrokerOrderId): Promise<BrokerOrder | undefined> {
  let raw: RawRecord
  try {
    raw = await http.request<RawRecord>('trading', 'GET', `/v2/orders/${encodeURIComponent(id)}`)
  } catch (error) {
    if (error instanceof VenueError && error.code === 'not-found') return undefined
    throw error
  }
  const order = mapOrder(raw)
  if (order.id !== id) throw new VenueError(`Alpaca returned order ${order.id} for order id ${id}`, 'unknown-outcome')
  return order
}

async function lookup(http: AlpacaHttp, id: ClientOrderId): Promise<BrokerOrder | undefined> {
  try {
    return await orderByClientId(http, id)
  } catch (error) {
    throw new VenueError(
      `Alpaca did not confirm order ${id}; check open orders before proposing again (${(error as Error).message})`,
      'unknown-outcome',
    )
  }
}

async function confirmTwice(http: AlpacaHttp, id: ClientOrderId, timing: OrderTiming): Promise<BrokerOrder | undefined> {
  const first = await lookup(http, id)
  if (first !== undefined) return first
  await timing.sleep(timing.confirmDelayMs)
  return lookup(http, id)
}

/**
 * Submit an order without ever creating a duplicate or misreporting a placed order.
 * @param http - REST client.
 * @param request - planned order.
 * @param timing - confirmation wait.
 * @param beforeSend - last check run immediately before the POST is sent; a throw sends nothing and is rethrown.
 * @returns the accepted or already-existing order.
 * @throws VenueError `unknown-outcome` when Alpaca may hold the order but did not confirm it.
 */
export async function submitOrder(
  http: AlpacaHttp, request: BrokerOrderRequest, timing: OrderTiming, beforeSend?: () => void,
): Promise<BrokerOrder> {
  let raw: RawRecord
  try {
    raw = await http.request<RawRecord>('trading', 'POST', '/v2/orders', { body: orderBody(request), beforeSend })
  } catch (error) {
    // A non-VenueError comes from resolving the keys, before anything was sent; so does a `beforeSend` refusal,
    // which carries a code (such as `halted`) that none of the branches below handles.
    if (!(error instanceof VenueError)) throw error
    if (error instanceof AcceptedUnreadableError) return confirmAccepted(http, request.clientOrderId, timing)
    if (isDuplicateClientOrderId(error)) {
      // Alpaca says the id exists, so an empty lookup means it is not readable yet, never that nothing was placed.
      const existing = await confirmTwice(http, request.clientOrderId, timing)
      if (existing !== undefined) return existing
      throw new VenueError(
        `Alpaca reports client order id ${request.clientOrderId} as already used but no order with it could be read; `
        + 'check open orders before proposing again',
        'unknown-outcome',
      )
    }
    if (error.code !== 'unavailable') throw error
    const found = await confirmTwice(http, request.clientOrderId, timing)
    if (found !== undefined) return found
    throw new VenueError('Alpaca is unavailable; the order was not placed', 'unavailable')
  }
  return readOwnOrder(raw, request.clientOrderId) ?? confirmAccepted(http, request.clientOrderId, timing)
}

/** Alpaca answered 2xx, so it accepted something: read the order back instead of trusting the body. */
async function confirmAccepted(http: AlpacaHttp, id: ClientOrderId, timing: OrderTiming): Promise<BrokerOrder> {
  const found = await confirmTwice(http, id, timing)
  if (found !== undefined) return found
  throw new VenueError(`Alpaca accepted order ${id} but it could not be read back`, 'unknown-outcome')
}

/** Map a submission response, treating a body that names another client order id as unreadable. */
function readOwnOrder(raw: RawRecord, id: ClientOrderId): BrokerOrder | undefined {
  let order: BrokerOrder
  try {
    order = mapOrder(raw)
  } catch (mapError) {
    // A 2xx body that cannot be mapped still means Alpaca accepted something; the caller reads the order back.
    void mapError
    return undefined
  }
  return order.clientOrderId === id ? order : undefined
}

/**
 * Whether Alpaca replaces crypto orders. Alpaca's documentation does not say; the opt-in protective paper e2e records it.
 * Until it does, crypto stops change by cancel-then-place from Edit only.
 */
export const CRYPTO_REPLACE_SUPPORTED = false

/** Successor statuses that mean the replace did not take effect. */
const NOT_APPLIED: ReadonlySet<BrokerOrderStatus> = new Set<BrokerOrderStatus>(['rejected', 'canceled', 'expired'])

function replaceBody(change: ReplaceChange, clientOrderId: ClientOrderId): Record<string, unknown> {
  return {
    client_order_id: clientOrderId,
    ...change.qty === undefined ? {} : { qty: decimalString(change.qty) },
    ...change.stopPrice === undefined ? {} : { stop_price: decimalString(change.stopPrice) },
    ...change.limitPrice === undefined ? {} : { limit_price: decimalString(change.limitPrice) },
    ...change.trail === undefined ? {} : { trail: decimalString(change.trail.value) },
  }
}

/** A successor the broker holds: applied unless it was rejected, canceled, or expired. */
function applied(order: BrokerOrder): BrokerOrder {
  if (NOT_APPLIED.has(order.status)) {
    throw new VenueError(`Alpaca did not apply the change: the replacement order was ${order.status}`, 'rejected')
  }
  return order
}

/**
 * Replace an open order without ever applying a change twice. After a duplicate-id refusal (42210000 or 40010001), a
 * failure in transit, or an accepted but unreadable response, the successor is looked up by its client order id, twice,
 * and its status decides: live means applied, rejected/canceled/expired means not applied.
 * @param http - REST client.
 * @param id - the order to replace.
 * @param change - fields to change.
 * @param clientOrderId - the successor's deterministic idempotency key.
 * @param timing - confirmation wait.
 * @param beforeSend - last check run immediately before the PATCH is sent; a throw sends nothing and is rethrown.
 * @returns the successor.
 * @throws VenueError `rejected` when Alpaca refused or did not apply the change, `unknown-outcome` when it may have applied
 *   but no successor could be read, `unavailable` when Alpaca was unreachable and holds no successor.
 */
export async function replaceOrder(
  http: AlpacaHttp, id: BrokerOrderId, change: ReplaceChange, clientOrderId: ClientOrderId, timing: OrderTiming,
  beforeSend?: () => void,
): Promise<BrokerOrder> {
  let raw: RawRecord
  try {
    raw = await http.request<RawRecord>('trading', 'PATCH', `/v2/orders/${encodeURIComponent(id)}`,
      { body: replaceBody(change, clientOrderId), beforeSend })
  } catch (error) {
    // A non-VenueError comes from resolving the keys; a `beforeSend` refusal carries a code no branch below handles.
    if (!(error instanceof VenueError)) throw error
    if (error instanceof AcceptedUnreadableError || isDuplicateClientOrderId(error)) {
      const existing = await confirmTwice(http, clientOrderId, timing)
      if (existing !== undefined) return applied(existing)
      throw new VenueError('Alpaca did not confirm the replacement; check open orders before changing it again', 'unknown-outcome')
    }
    if (error.code !== 'unavailable') throw error
    const found = await confirmTwice(http, clientOrderId, timing)
    if (found !== undefined) return applied(found)
    throw new VenueError('Alpaca is unavailable; the change was not applied', 'unavailable')
  }
  const own = readOwnOrder(raw, clientOrderId)
  if (own !== undefined) return applied(own)
  const readBack = await confirmTwice(http, clientOrderId, timing)
  if (readBack === undefined) {
    throw new VenueError('Alpaca accepted the replacement but it could not be read back; check open orders before changing it again',
      'unknown-outcome')
  }
  return applied(readBack)
}

/**
 * Read the account.
 * @param http - REST client.
 * @returns the account snapshot.
 */
export async function account(http: AlpacaHttp): Promise<AccountSnapshot> {
  return mapAccount(await http.request<RawRecord>('trading', 'GET', '/v2/account'))
}

/**
 * Read open positions.
 * @param http - REST client.
 * @returns every open position.
 */
export async function positions(http: AlpacaHttp): Promise<PositionSnapshot[]> {
  return (await http.request<RawRecord[]>('trading', 'GET', '/v2/positions')).map(mapPosition)
}

/**
 * Read open orders, optionally for one instrument.
 * @param http - REST client.
 * @param symbol - instrument filter.
 * @returns up to 500 open orders.
 */
export async function openOrders(http: AlpacaHttp, symbol?: TradingSymbol): Promise<BrokerOrder[]> {
  // The symbols filter matches crypto only in the slash form (`BTC/USD`); `BTCUSD` returns no orders.
  const query = { status: 'open', limit: 500, symbols: symbol?.ticker }
  return (await http.request<RawRecord[]>('trading', 'GET', '/v2/orders', { query })).map(mapOrder)
}

/**
 * Cancel one order.
 * @param http - REST client.
 * @param id - broker order id.
 * @returns when Alpaca accepted the cancellation.
 */
export async function cancelOrder(http: AlpacaHttp, id: BrokerOrderId): Promise<void> {
  await http.request('trading', 'DELETE', `/v2/orders/${encodeURIComponent(id)}`)
}

const isChanging = (order: BrokerOrder): boolean => order.phase === 'pending_replace'

/**
 * Cancel the open orders of one instrument (or of all), then re-read until they clear. Alpaca refuses to cancel an order
 * it is replacing until the replace settles: such an order, and its successor once listed, is cancelled again every settle
 * interval until `timing.pendingReplaceRetryMs` passes. Other orders are cancelled once and get `timing.settleChecks`
 * re-reads, as before.
 * @param http - REST client.
 * @param symbol - instrument filter; all orders when undefined.
 * @param timing - settle and retry waits.
 * @returns the orders still `pending_replace` when the window ended; empty when none.
 */
export async function cancelOpen(http: AlpacaHttp, symbol: TradingSymbol | undefined, timing: OrderTiming): Promise<BrokerOrder[]> {
  const deadline = timing.now() + timing.pendingReplaceRetryMs
  // Orders whose cancel need not be sent again: accepted, or refused for a reason other than a replace in progress.
  const done = new Set<BrokerOrderId>()
  let settleReads = 0
  let resting = await openOrders(http, symbol)
  while (resting.length > 0) {
    for (const order of resting) {
      if (done.has(order.id)) continue
      try {
        await cancelOrder(http, order.id)
      } catch (cancelError) {
        // Already cancelled with a bracket sibling, or filling: the re-read below decides. Refused mid-replace: retried.
        void cancelError
        if (isChanging(order)) continue
      }
      done.add(order.id)
    }
    const changing = resting.filter(isChanging)
    if (changing.length > 0) {
      if (timing.now() >= deadline) return changing
    } else {
      if (settleReads >= timing.settleChecks) return []
      settleReads++
    }
    await timing.sleep(timing.settleDelayMs)
    resting = await openOrders(http, symbol)
  }
  return []
}

const stillChanging = (orders: readonly BrokerOrder[]): string =>
  `Alpaca is still changing order${orders.length === 1 ? '' : 's'} ${orders.map(order => order.id).join(', ')}`

/**
 * Cancel the instrument's open orders (they hold the shares) with {@link cancelOpen}, then close the position.
 * While Alpaca rejects the close for insufficient balance or qty (it has not yet released the coins held by the cancelled orders),
 * the close is retried up to `timing.settleChecks` times, `timing.settleDelayMs` apart; then that rejection is thrown.
 * @param http - REST client.
 * @param symbol - instrument.
 * @param timing - settle and retry waits.
 * @returns the closing order.
 * @throws VenueError `rejected` without closing when an order is still being replaced after `timing.pendingReplaceRetryMs`.
 */
export async function closePosition(http: AlpacaHttp, symbol: TradingSymbol, timing: OrderTiming): Promise<BrokerOrder> {
  const changing = await cancelOpen(http, symbol, timing)
  if (changing.length > 0) throw new VenueError(`${stillChanging(changing)}; nothing was closed — try again in a moment`, 'rejected')
  const path = `/v2/positions/${encodeURIComponent(pathSymbol(symbol))}`
  for (let retry = 0; ; retry++) {
    try {
      return mapOrder(await http.request<RawRecord>('trading', 'DELETE', path))
    } catch (error) {
      if (retry >= timing.settleChecks || !isCoinsHeld(error)) throw error
      await timing.sleep(timing.settleDelayMs)
    }
  }
}

/** Alpaca's rejection of a close while coins held by just-cancelled orders are not yet released. */
function isCoinsHeld(error: unknown): boolean {
  return error instanceof VenueError && error.code === 'rejected' && /insufficient (balance|qty)/i.test(error.message)
}

/**
 * Wait until no open order is being replaced (Alpaca cannot cancel it meanwhile) or `timing.pendingReplaceRetryMs` ends,
 * then cancel every open order and close every position in one call.
 * @param http - REST client.
 * @param timing - settle and retry waits.
 * @returns the closing orders.
 * @throws VenueError `rejected` naming every position Alpaca could not close and every order still being replaced.
 */
export async function flatten(http: AlpacaHttp, timing: OrderTiming): Promise<BrokerOrder[]> {
  const deadline = timing.now() + timing.pendingReplaceRetryMs
  let changing = (await openOrders(http)).filter(isChanging)
  while (changing.length > 0 && timing.now() < deadline) {
    await timing.sleep(timing.settleDelayMs)
    changing = (await openOrders(http)).filter(isChanging)
  }
  const results = await http.request<MultiStatus[]>('trading', 'DELETE', '/v2/positions', { query: { cancel_orders: 'true' } })
  const failed = results.filter(result => result.status >= 400)
  const problems = [
    ...failed.length > 0 ? [`Alpaca could not close: ${failed.map(f => `${String(f.symbol)} (${String(f.status)})`).join(', ')}`] : [],
    ...changing.length > 0 ? [`${stillChanging(changing)}; it may still be open`] : [],
  ]
  if (problems.length > 0) throw new VenueError(problems.join('; '), 'rejected')
  return results.flatMap(result => (result.body === undefined ? [] : [mapOrder(result.body)]))
}
