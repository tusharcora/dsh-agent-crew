/**
 * One line for a whole order (size or dollar amount, symbol, type, limit and stop prices, and time in force), its bracket, and how
 * the desk sends it.
 */
import type { DeskOrder, OrderType, Side, VenueOrderType } from '@deepseek-ai/dsh-experimental-trading'
import type { Translate } from './chart/model.ts'
import { amount, money, positive, price, quantity, share } from './format.ts'

/** The order fields a line shows. */
export interface OrderFields {
  readonly side: Side
  readonly qty?: number
  /** Dollar amount of a notional order; shown instead of the quantity. */
  readonly notional?: number
  readonly ticker: string
  readonly type: VenueOrderType | 'other'
  readonly limitPrice?: number
  readonly stopPrice?: number
  /** Broker time-in-force code. */
  readonly timeInForce: string
}

/**
 * The displayed fields of an order the desk reports (an open order or a bracket leg).
 * @param order - the desk's view of a broker order.
 * @returns its displayed fields.
 */
export function brokerFields(order: DeskOrder): OrderFields {
  return {
    side: order.side, ticker: order.symbol.ticker, type: order.type, timeInForce: order.timeInForce,
    ...order.qty === undefined ? {} : { qty: order.qty }, ...order.notional === undefined ? {} : { notional: order.notional },
    ...order.limitPrice === undefined ? {} : { limitPrice: order.limitPrice },
    ...order.stopPrice === undefined ? {} : { stopPrice: order.stopPrice },
  }
}

/**
 * An order as a session log records it: a proposed order, or the order a cancellation names. The log is read without
 * validation, so every field may be missing or of another type.
 */
export interface RecordedOrder {
  readonly side?: unknown
  readonly symbol?: { readonly ticker?: unknown } | null
  readonly type?: unknown
  readonly timeInForce?: unknown
  readonly qty?: unknown
  readonly notional?: unknown
  readonly limitPrice?: unknown
  readonly stopPrice?: unknown
}

const ORDER_TYPES: readonly OrderType[] = ['market', 'limit', 'stop', 'stop_limit']
/** Placeholder for a recorded value that cannot be read. */
export const MISSING = '—'

/**
 * The displayed fields of a recorded order. Sizes and prices that are not finite positive numbers are left out, an unknown type
 * reads as `other`, and a missing time in force as a dash.
 * @param order - a proposed order or a cancellation's order, as recorded.
 * @returns its displayed fields, or undefined when the record names no side or symbol.
 */
export function requestFields(order: RecordedOrder | undefined): OrderFields | undefined {
  const side = order?.side
  const ticker = order?.symbol?.ticker
  if ((side !== 'buy' && side !== 'sell') || typeof ticker !== 'string' || ticker === '') return undefined
  const qty = positive(order?.qty)
  const notional = positive(order?.notional)
  const limitPrice = positive(order?.limitPrice)
  const stopPrice = positive(order?.stopPrice)
  return {
    side, ticker, type: ORDER_TYPES.find(type => type === order?.type) ?? 'other',
    timeInForce: typeof order?.timeInForce === 'string' ? order.timeInForce : MISSING,
    ...qty === undefined ? {} : { qty }, ...notional === undefined ? {} : { notional },
    ...limitPrice === undefined ? {} : { limitPrice }, ...stopPrice === undefined ? {} : { stopPrice },
  }
}

/**
 * A time-in-force code as the desk names it.
 * @param t - translator.
 * @param code - broker time-in-force code.
 * @returns the translated name for `day`, `gtc`, and `ioc`; any other broker code (for example `opg`) as the broker reports it.
 */
export function timeInForceLabel(t: Translate, code: string): string {
  switch (code) {
    case 'day':
    case 'gtc':
    case 'ioc': return t(`tif.${code}`)
    default: return code // A code the desk does not place has no dictionary entry; the broker's code is the most exact name.
  }
}

/**
 * An order's side, size, and symbol; a notional order shows its dollar amount even when the broker also reports a quantity.
 * @param t - translator.
 * @param fields - the order.
 * @returns `BUY 2 AAPL`, or `BUY $500.00 of AAPL` for a notional order.
 */
export function orderSize(t: Translate, fields: OrderFields): string {
  const side = t(`side.${fields.side}`)
  return fields.notional === undefined
    ? t('order.qty', { side, qty: amount(fields.qty), symbol: fields.ticker })
    : t('order.notional', { side, amount: money(fields.notional), symbol: fields.ticker })
}

/**
 * The whole order on one line, as the cancel confirmation and the approval card show it.
 * @param t - translator.
 * @param fields - the order.
 * @returns size, type, every price the order carries, and its time in force; a limit or stop order names its one price
 * with its type ("limit 62,000.00"), and a stop limit labels both prices.
 */
export function orderLine(t: Translate, fields: OrderFields): string {
  const typed = fields.type === 'limit' ? fields.limitPrice : fields.type === 'stop' ? fields.stopPrice : undefined
  const typeName = t(`orderType.${fields.type}`)
  const type = typed === undefined ? typeName : t('order.typed', { type: typeName, price: price(typed) })
  const limit = fields.limitPrice === undefined || fields.type === 'limit' ? '' : t('order.limit', { price: price(fields.limitPrice) })
  const stop = fields.stopPrice === undefined || fields.type === 'stop' ? '' : t('order.stop', { price: price(fields.stopPrice) })
  return t('order.line', { size: orderSize(t, fields), type, prices: limit + stop, tif: timeInForceLabel(t, fields.timeInForce) })
}

const recordedPrice = (value: unknown): string => {
  const level = positive(value)
  return level === undefined ? MISSING : price(level)
}

/**
 * The bracket of a proposed order.
 * @param t - translator.
 * @param bracket - the recorded bracket, when the order has one; a leg price it cannot read shows as a dash.
 * @returns the take-profit and stop-loss line, or undefined without a bracket.
 */
export function bracketLine(t: Translate, bracket: { readonly takeProfit?: unknown; readonly stopLoss?: unknown } | null | undefined):
  string | undefined {
  return bracket === undefined || bracket === null
    ? undefined
    : t('order.bracket', { takeProfit: recordedPrice(bracket.takeProfit), stopLoss: recordedPrice(bracket.stopLoss) })
}

/** A cancellation's order as a session log records it: the order, its broker id, its filled quantity, and its bracket exits. */
export interface RecordedCancelOrder extends RecordedOrder {
  readonly id?: unknown
  readonly filledQty?: unknown
  readonly legs?: unknown
}

/**
 * The lines naming the order a cancellation targets, as the approval card and the cancel_order tool view show them.
 * @param t - translator.
 * @param order - the recorded order; an id or filled quantity it cannot read shows as a dash.
 * @param line - the order's {@link orderLine}.
 * @returns the order with its broker id and filled quantity, then one line per bracket exit whose side and symbol it can read.
 */
export function cancelLines(t: Translate, order: RecordedCancelOrder | null | undefined, line: string): string[] {
  const id = typeof order?.id === 'string' && order.id !== '' ? order.id : MISSING
  const filled = typeof order?.filledQty === 'number' && Number.isFinite(order.filledQty) ? quantity(order.filledQty) : MISSING
  const legs = Array.isArray(order?.legs) ? order.legs : []
  return [
    t('approval.cancelOrder', { order: line, id, filled }),
    ...legs.flatMap((leg: unknown) => {
      const fields = requestFields(typeof leg === 'object' && leg !== null ? leg : undefined)
      return fields === undefined ? [] : [t('approval.cancelLeg', { order: orderLine(t, fields) })]
    }),
  ]
}

/** A submission plan as a session log records it; every field may be missing. */
export interface RecordedPlan {
  readonly type?: unknown
  readonly limitPrice?: unknown
  readonly timeInForce?: unknown
  readonly capped?: unknown
}

/**
 * How the desk sends an approved order: as a limit capped near the approved price, at market, or as proposed. A capped line
 * names how far the cap sits from the reference price the proposal was checked at, the bound the fill stays within.
 * @param t - translator.
 * @param plan - the proposal's recorded submission plan.
 * @param referencePrice - the proposal's recorded reference price; the bound shows as a dash when it cannot be read.
 * @returns the line, or undefined when the plan has no type the desk places.
 */
export function submissionLine(t: Translate, plan: RecordedPlan | null | undefined, referencePrice?: unknown): string | undefined {
  const type = ORDER_TYPES.find(item => item === plan?.type)
  if (type === undefined) return undefined
  const tif = typeof plan?.timeInForce === 'string' ? timeInForceLabel(t, plan.timeInForce) : MISSING
  const cap = positive(plan?.limitPrice)
  if (plan?.capped === true && cap !== undefined) {
    const reference = positive(referencePrice)
    const pct = reference === undefined ? MISSING : share(Math.abs(cap / reference - 1))
    return t('approval.capped', { price: price(cap), tif, pct })
  }
  return type === 'market' ? t('approval.market', { tif }) : t('approval.asProposed', { type: t(`orderType.${type}`), tif })
}
