/**
 * Narrow venue orders and statuses to what session events record, so the venue-only vocabulary (`trailing_stop`,
 * `replaced`, phases, links) never changes a declared persistence type.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/logged
 */
import type { BrokerOrder, BrokerOrderStatus, OrderStatus, OrderType } from '@deepseek-ai/dsh-experimental-trading'
import { compact } from './format.ts'
import type { LoggedOrder } from './types.ts'

const LOGGED_TYPES: readonly string[] = ['market', 'limit', 'stop', 'stop_limit'] satisfies readonly OrderType[]

/**
 * The status a session event records for a venue status.
 * @param status - the venue's status.
 * @returns the status unchanged, or `open` for `replaced` (the order keeps working under its successor).
 */
export function loggedStatus(status: BrokerOrderStatus): OrderStatus {
  return status === 'replaced' ? 'open' : status
}

/**
 * The order a session event records, at every depth of its legs, without the client order id.
 * @param order - the venue's order.
 * @returns the logged order.
 */
export function loggedOrderOf(order: BrokerOrder): LoggedOrder {
  return compact<LoggedOrder>({
    id: order.id, clientOrderId: undefined, symbol: order.symbol, side: order.side,
    type: LOGGED_TYPES.includes(order.type) ? order.type as OrderType : 'other', timeInForce: order.timeInForce, qty: order.qty,
    notional: order.notional, limitPrice: order.limitPrice, stopPrice: order.stopPrice, filledQty: order.filledQty,
    filledAvgPrice: order.filledAvgPrice, status: loggedStatus(order.status), submittedAt: order.submittedAt,
    legs: order.legs?.map(loggedOrderOf),
  })
}
