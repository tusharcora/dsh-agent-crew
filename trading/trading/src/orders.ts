/**
 * Broker orders as the desk shows them: the client order id stays in the journal and the broker request, never in a
 * session event or the browser.
 *
 * @module @deepseek-ai/dsh-experimental-trading/orders
 */
import type { BrokerOrder, DeskOrder } from './types.ts'

/**
 * Drop the idempotency key from an order and from each of its bracket legs.
 * @param order - the order as the broker reported it.
 * @returns the order without `clientOrderId` at any depth.
 */
export function deskOrderOf(order: BrokerOrder): DeskOrder {
  const { clientOrderId: _clientOrderId, legs, ...fields } = order
  return legs === undefined ? fields : { ...fields, legs: legs.map(deskOrderOf) }
}
