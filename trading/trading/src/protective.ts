/**
 * Protective orders on long positions: what open exits hold and cover, what remains unprotectable, and the check every
 * protective change passes on the Host and in the browser. Pure and browser-safe.
 *
 * @module @deepseek-ai/dsh-experimental-trading/protective
 */
import { toTick } from './submission.ts'
import type {
  Asset, BrokerOrderId, BrokerOrderRequest, DeskOrder, OpenOrderPhase, PositionSnapshot, Quote, ReplaceChange, Trail,
} from './types.ts'

/** Bounds of the crypto stop-limit offset: 0.1% to 5%, as fractions. */
export const CRYPTO_STOP_OFFSET_RANGE = { min: 0.001, max: 0.05 } as const

/** The order fields the protective math reads; a broker order and a desk order both qualify. */
export type ExitOrder = Pick<DeskOrder, 'id' | 'symbol' | 'side' | 'type' | 'qty' | 'notional' | 'filledQty' | 'status' | 'phase'
  | 'orderClass' | 'limitPrice' | 'stopPrice' | 'trail' | 'timeInForce'>

const EPSILON = 1e-9
const STOP_TYPES: ReadonlySet<string> = new Set(['stop', 'stop_limit', 'trailing_stop'])
const IN_PROGRESS: ReadonlySet<OpenOrderPhase> = new Set(['pending_new', 'pending_cancel', 'pending_replace'])
const live = (order: ExitOrder): boolean => order.status === 'open' || order.status === 'partially_filled'

/**
 * Quantity an order may still fill.
 * @param order - order.
 * @returns ordered minus filled quantity, never negative; 0 for a notional order.
 */
export function openQty(order: ExitOrder): number {
  return order.qty === undefined ? 0 : Math.max(order.qty - order.filledQty, 0)
}

/**
 * Whether an order is a live sell stop, stop-limit, or trailing stop.
 * @param order - order.
 * @returns true for a live protective stop.
 */
export function isStop(order: ExitOrder): boolean {
  return live(order) && order.side === 'sell' && STOP_TYPES.has(order.type)
}

/**
 * Whether an order is a live sell limit (a take-profit).
 * @param order - order.
 * @returns true for a live take-profit.
 */
export function isTakeProfit(order: ExitOrder): boolean {
  return live(order) && order.side === 'sell' && order.type === 'limit'
}

/**
 * Quantity of a ticker that live sell orders hold. The open-order list is flat (exit legs listed alongside their parents);
 * a leg the broker reports `held` waits on its sibling and shares its quantity, so an OCO pair or a bracket's two exits
 * count once, and an unfilled bracket's two held exits count not at all.
 * @param orders - open orders.
 * @param ticker - instrument ticker.
 * @param excluding - an order to leave out (the one being replaced).
 * @returns the held quantity.
 */
export function heldQty(orders: readonly ExitOrder[], ticker: string, excluding?: BrokerOrderId): number {
  return orders.filter(order => live(order) && order.side === 'sell' && order.symbol.ticker === ticker && order.id !== excluding
    && order.phase !== 'held').reduce((sum, order) => sum + openQty(order), 0)
}

/**
 * Quantity of a ticker that live stops cover; take-profits do not count. The open-order list is flat (exit legs listed
 * alongside their parents), so a `held` stop counts only up to the working take-profit quantity that backs it: a filled
 * bracket's or an OCO pair's stop leg counts, an unfilled bracket's held stop does not. An unfilled bracket's entry (a live
 * buy of order class `bracket`) is listed too: its ordered quantity is taken off the held stops first, so its held stop
 * is never backed by an unrelated working take-profit.
 * @param orders - open orders.
 * @param ticker - instrument ticker.
 * @returns the covered quantity.
 */
export function coveredQty(orders: readonly ExitOrder[], ticker: string): number {
  const mine = orders.filter(order => order.symbol.ticker === ticker)
  const total = (picked: (order: ExitOrder) => boolean): number => mine.filter(picked).reduce((sum, order) => sum + openQty(order), 0)
  const working = total(order => isStop(order) && order.phase !== 'held')
  const pendingEntries = mine.filter(order => live(order) && order.side === 'buy' && order.orderClass === 'bracket')
    .reduce((sum, order) => sum + (order.qty ?? 0), 0)
  const held = Math.max(total(order => isStop(order) && order.phase === 'held') - pendingEntries, 0)
  const backing = total(order => isTakeProfit(order) && order.phase !== 'held')
  return working + Math.min(held, backing)
}

/** Uncovered quantity no stop can take: a stock's fractional share, or a crypto amount under the broker's minimum value. */
export type Remainder =
  | {
    /** Fractional stock share; stops on it expire daily. */
    readonly kind: 'fractional'
    /** Shares. */
    readonly qty: number
  }
  | {
    /** Crypto amount under the broker's minimum order value. */
    readonly kind: 'below-minimum'
    /** Dollars at the current price. */
    readonly value: number
  }

/** How much of a long position stops cover. */
export type ProtectionState =
  | { readonly kind: 'unprotected'; readonly qty: number; readonly remainder?: Remainder }
  | { readonly kind: 'partly'; readonly covered: number; readonly qty: number; readonly remainder?: Remainder }
  | { readonly kind: 'protected'; readonly covered: number; readonly qty: number; readonly remainder?: Remainder }

const round = (value: number): number => Number(value.toFixed(8))

/** What {@link protectionOf} reads to tell a crypto remainder: the broker's minimum and tick, and the stop-limit offset. */
export interface RemainderTerms {
  readonly asset: Pick<Asset, 'minNotional' | 'priceIncrement'>
  /** Crypto stop-limit offset as a fraction. */
  readonly cryptoStopLimitOffset: number
}

/**
 * Classify a position's stop coverage. Coverage counts stops only, and a `held` stop leg in the flat open-order list only
 * as far as a working take-profit backs it ({@link coveredQty}); the uncovered part a stop cannot take is reported as a
 * remainder and does not make the position "partly" protected on its own. A crypto amount is under the minimum when it is
 * worth less than the minimum at the limit price of a stop-limit triggered at the current price, as
 * {@link checkProtectiveChange} measures a new stop; its `value` is in dollars at the current price.
 * @param position - the position.
 * @param orders - open orders.
 * @param terms - the instrument's minimum order value and tick, and the crypto stop-limit offset, when known.
 * @returns the state, or undefined for no long position.
 */
export function protectionOf(position: PositionSnapshot, orders: readonly ExitOrder[], terms: RemainderTerms | undefined):
  ProtectionState | undefined {
  const qty = position.qty
  if (!(qty > 0)) return undefined
  const covered = round(Math.min(coveredQty(orders, position.symbol.ticker), qty))
  const uncovered = round(qty - covered)
  let remainder: Remainder | undefined
  let stoppable = uncovered
  if (position.symbol.assetClass === 'equity') {
    const fraction = round(uncovered - Math.floor(uncovered + EPSILON))
    if (fraction > EPSILON) {
      remainder = { kind: 'fractional', qty: fraction }
      stoppable = round(uncovered - fraction)
    }
  } else if (uncovered > EPSILON && terms?.asset.minNotional !== undefined && uncovered * cryptoStopLimit(position.currentPrice,
    terms.cryptoStopLimitOffset, terms.asset.priceIncrement) < terms.asset.minNotional) {
    remainder = { kind: 'below-minimum', value: round(uncovered * position.currentPrice) }
    stoppable = 0
  }
  const extra = remainder === undefined ? {} : { remainder }
  if (covered <= EPSILON) return { kind: 'unprotected', qty, ...extra }
  return stoppable > EPSILON ? { kind: 'partly', covered, qty, ...extra } : { kind: 'protected', covered, qty, ...extra }
}

/**
 * The limit price of a crypto stop-limit: the trigger less the offset, rounded down to the tick.
 * @param stopPrice - trigger.
 * @param offset - fraction below the trigger.
 * @param increment - price tick.
 * @returns the limit price.
 */
export function cryptoStopLimit(stopPrice: number, offset: number, increment: number): number {
  return toTick(stopPrice * (1 - offset), increment, 'down')
}

/**
 * Whether a live sell stop-limit was triggered and left unfilled: the price fell through both its trigger and its limit.
 * @param order - order.
 * @param price - the latest price.
 * @returns true for a triggered, unfilled stop-limit.
 */
export function triggeredUnfilled(order: ExitOrder, price: number): boolean {
  return isStop(order) && order.type === 'stop_limit' && order.limitPrice !== undefined && order.stopPrice !== undefined
    && price < order.limitPrice && price <= order.stopPrice
}

/** One protective change the user asked for. */
export type ProtectiveChange =
  | { readonly kind: 'add-stop'; readonly qty: number; readonly stopPrice: number }
  | { readonly kind: 'add-trail'; readonly qty: number; readonly trail: Trail }
  | { readonly kind: 'move-stop'; readonly orderId: BrokerOrderId; readonly stopPrice: number; readonly lower?: boolean }
  | { readonly kind: 'move-trail'; readonly orderId: BrokerOrderId; readonly trail: Trail }
  | { readonly kind: 'move-take-profit'; readonly orderId: BrokerOrderId; readonly limitPrice: number }

/** Broker facts and settings a check reads. */
export interface ProtectiveTerms {
  /** The instrument's tick, fractional support, and minimum order value. */
  readonly asset: Asset
  /** Crypto stop-limit offset as a fraction; must lie within {@link CRYPTO_STOP_OFFSET_RANGE}. */
  readonly cryptoStopLimitOffset: number
}

/** Why a protective change is refused. */
export type ProtectiveRefusalCode =
  | 'no-position' | 'buy-side' | 'quantity' | 'price' | 'tick' | 'not-found' | 'wrong-order' | 'market-closed' | 'change-in-progress'
  | 'stop-crossed' | 'take-profit-crossed' | 'stop-lowered' | 'offset-range' | 'fractional' | 'fractional-replace' | 'notional'
  | 'below-minimum' | 'trailing-crypto' | 'trailing-take-profit' | 'take-profit-qty' | 'several-take-profits' | 'over-covered'
  | 'trail-kind' | 'stop-below-limit'

/** One refusal: an English message for the journal, and the code and values the browser localizes. */
export interface ProtectiveRefusal {
  readonly code: ProtectiveRefusalCode
  readonly message: string
  readonly params: Readonly<Record<string, string | number>>
}

/** An order a protective change places, before its client order id is assigned. */
export type ProtectiveOrder = Omit<BrokerOrderRequest, 'clientOrderId'>

/**
 * What a passed check sends: a new order, a standalone take-profit converted into an OCO pair (cancel it, then place
 * `order`), or an atomic replace of `order`.
 */
export type ProtectivePlan<O extends ExitOrder = ExitOrder> =
  | { readonly kind: 'submit'; readonly order: ProtectiveOrder }
  | { readonly kind: 'convert'; readonly takeProfit: O; readonly order: ProtectiveOrder & { readonly qty: number } }
  | { readonly kind: 'replace'; readonly order: O; readonly change: ReplaceChange }

/** A failed check: at least one refusal, the first being the one to show. */
export interface ProtectiveRefused {
  readonly ok: false
  readonly refusals: readonly [ProtectiveRefusal, ...ProtectiveRefusal[]]
}

/** Outcome of {@link checkProtectiveChange}; a plan names the caller's own open-order objects. */
export type ProtectiveCheck<O extends ExitOrder = ExitOrder> = { readonly ok: true; readonly plan: ProtectivePlan<O> } | ProtectiveRefused

const PRICE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 8, useGrouping: false })
const shown = (value: number): string => PRICE.format(value)
const qtyText = (value: number): string => String(round(value))
const positive = (value: number): boolean => Number.isFinite(value) && value > 0
const onTick = (value: number, increment: number): boolean => Math.abs(value / increment - Math.round(value / increment)) < 1e-6

function refuse(code: ProtectiveRefusalCode, message: string, params: Record<string, string | number> = {}): ProtectiveRefused {
  return { ok: false, refusals: [{ code, message, params }] }
}

/**
 * Check one protective change against the position, the open orders, a fresh quote, and the broker facts, and plan what
 * to send. Every refusal is readable; a passed check never adds risk except a stop lowered with the explicit `lower` flag.
 * @param position - the instrument's position; undefined when none is held.
 * @param openOrders - every open order (all instruments); a plan names the matching objects of this list.
 * @param quote - a fresh bid for the instrument.
 * @param change - the requested change.
 * @param terms - broker facts and the crypto stop-limit offset.
 * @returns the plan, or the refusals.
 */
export function checkProtectiveChange<O extends ExitOrder>(
  position: PositionSnapshot | undefined, openOrders: readonly O[], quote: Pick<Quote, 'bid'>, change: ProtectiveChange,
  terms: ProtectiveTerms,
): ProtectiveCheck<O> {
  const { asset } = terms
  const ticker = asset.symbol.ticker
  const crypto = asset.symbol.assetClass === 'crypto'
  const offset = terms.cryptoStopLimitOffset
  if (crypto && !(offset >= CRYPTO_STOP_OFFSET_RANGE.min && offset <= CRYPTO_STOP_OFFSET_RANGE.max)) {
    return refuse('offset-range', 'The crypto stop-limit offset must be between 0.1% and 5%', { offset })
  }
  if (position === undefined || position.symbol.ticker !== ticker || !(position.qty > 0)) {
    return refuse('no-position', `You hold no long position in ${ticker}`, { ticker })
  }
  const prices = (...values: number[]): ProtectiveRefused | undefined => {
    if (!values.every(positive)) return refuse('price', 'Prices must be finite numbers greater than zero')
    const off = values.find(value => !onTick(value, asset.priceIncrement))
    return off === undefined ? undefined : refuse('tick', `Prices for ${ticker} move in steps of ${shown(asset.priceIncrement)}`,
      { tick: asset.priceIncrement })
  }
  const crossed = (stopPrice: number): ProtectiveRefused | undefined => (stopPrice >= quote.bid
    ? refuse('stop-crossed', `Price is now below ${shown(stopPrice)} — this would trigger immediately`, { price: stopPrice })
    : undefined)
  const trailOk = (trail: Trail): boolean => positive(trail.value) && (trail.kind !== 'percent' || trail.value < 100)
  const badTrail = (trail: Trail): ProtectiveRefused | undefined => (trailOk(trail)
    ? undefined
    : refuse('price', 'A trail must be greater than zero (and under 100%)'))
  const stopFields = (stopPrice: number): Pick<ProtectiveOrder, 'type' | 'stopPrice' | 'limitPrice'> => (crypto
    ? { type: 'stop_limit', stopPrice, limitPrice: cryptoStopLimit(stopPrice, offset, asset.priceIncrement) }
    : { type: 'stop', stopPrice })

  switch (change.kind) {
    case 'add-stop':
    case 'add-trail': {
      const { qty } = change
      if (!positive(qty)) return refuse('quantity', 'Quantity must be a finite number greater than zero')
      if (change.kind === 'add-trail') {
        if (crypto) return refuse('trailing-crypto', 'Trailing stops are available for stocks only')
        const bad = badTrail(change.trail)
        if (bad !== undefined) return bad
      } else {
        const bad = prices(change.stopPrice) ?? crossed(change.stopPrice)
        if (bad !== undefined) return bad
      }
      if (!crypto && !Number.isInteger(qty)) {
        return refuse('fractional', `Stops on stocks cover whole shares; ${qtyText(qty)} has a fraction (fractional stops expire daily)`,
          { qty })
      }
      // Alpaca prices a stop-limit at its limit: the minimum applies to the limit, not the trigger.
      const limitPrice = change.kind === 'add-stop' ? stopFields(change.stopPrice).limitPrice : undefined
      if (limitPrice !== undefined && asset.minNotional !== undefined && qty * limitPrice < asset.minNotional) {
        return refuse('below-minimum', `A stop on ${qtyText(qty)} ${ticker} is worth under Alpaca's $${asset.minNotional} minimum`,
          { qty, minimum: asset.minNotional })
      }
      const free = round(position.qty - heldQty(openOrders, ticker))
      const base = { symbol: asset.symbol, side: 'sell', qty, timeInForce: 'gtc' } as const
      if (qty <= free + EPSILON) {
        return { ok: true, plan: { kind: 'submit', order: change.kind === 'add-trail'
          ? { ...base, type: 'trailing_stop', trail: change.trail }
          : { ...base, ...stopFields(change.stopPrice) } } }
      }
      const takeProfits = openOrders.filter((order): order is O & { readonly limitPrice: number } => isTakeProfit(order)
        && order.symbol.ticker === ticker && order.orderClass === undefined && order.phase !== 'held' && order.limitPrice !== undefined)
      if (crypto || takeProfits.length === 0) {
        return refuse('over-covered', `Only ${qtyText(Math.max(free, 0))} ${ticker} is free; other open exits hold the rest`,
          { free: Math.max(free, 0) })
      }
      if (change.kind === 'add-trail') {
        return refuse('trailing-take-profit', 'A trailing stop is a single order at Alpaca and cannot pair with your take-profit; '
          + 'lower its quantity or cancel the take-profit first')
      }
      const takeProfit = takeProfits[0]
      if (takeProfit === undefined || takeProfits.length > 1) {
        return refuse('several-take-profits', 'More than one take-profit holds these shares; cancel one first')
      }
      if (qty > free + openQty(takeProfit) + EPSILON) {
        return refuse('over-covered', `Only ${qtyText(Math.max(free, 0))} ${ticker} is free besides your take-profit; other open exits `
          + 'hold the rest', { free: Math.max(free, 0) })
      }
      const tpQty = openQty(takeProfit)
      if (qty + EPSILON < tpQty) {
        return refuse('take-profit-qty',
          `Your take-profit holds ${qtyText(tpQty)}; a stop paired with it covers at least ${qtyText(tpQty)}`, { qty: tpQty })
      }
      return { ok: true, plan: { kind: 'convert', takeProfit, order: { ...base, type: 'limit', oco: { takeProfit: takeProfit.limitPrice,
        stopLoss: change.stopPrice } } } }
    }
    case 'move-stop':
    case 'move-trail':
    case 'move-take-profit': {
      const order = openOrders.find(candidate => candidate.id === change.orderId && live(candidate) && candidate.symbol.ticker === ticker)
      if (order === undefined) return refuse('not-found', 'This order is no longer open')
      if (order.side !== 'sell') return refuse('buy-side', 'Only sell orders protect a long position')
      const wanted = change.kind === 'move-take-profit' ? order.type === 'limit'
        : change.kind === 'move-trail' ? order.type === 'trailing_stop' : order.type === 'stop' || order.type === 'stop_limit'
      if (!wanted) return refuse('wrong-order', 'This change does not fit this order')
      if (order.phase === 'accepted') {
        return refuse('market-closed', 'Waiting for the market to open — Alpaca can\'t change this stop until then')
      }
      if (order.phase !== undefined && IN_PROGRESS.has(order.phase)) return refuse('change-in-progress', 'A change is already in progress')
      if (order.qty === undefined) return refuse('notional', 'Alpaca never replaces an order sized in dollars')
      if (!crypto && !Number.isInteger(order.qty)) {
        return refuse('fractional-replace', 'Alpaca can\'t change an order on a fractional quantity; cancel it and add a new stop')
      }
      if (change.kind === 'move-take-profit') {
        const bad = prices(change.limitPrice)
        if (bad !== undefined) return bad
        if (change.limitPrice <= quote.bid) {
          return refuse('take-profit-crossed', `Price is now above ${shown(change.limitPrice)} — this would fill immediately`,
            { price: change.limitPrice })
        }
        return { ok: true, plan: { kind: 'replace', order, change: { limitPrice: change.limitPrice } } }
      }
      if (change.kind === 'move-trail') {
        const bad = badTrail(change.trail)
        if (bad !== undefined) return bad
        if (order.trail !== undefined && order.trail.kind !== change.trail.kind) {
          return refuse('trail-kind', 'Alpaca can\'t switch a trailing stop between percent and dollars; cancel it and add a new one')
        }
        return { ok: true, plan: { kind: 'replace', order, change: { trail: change.trail } } }
      }
      const bad = prices(change.stopPrice) ?? crossed(change.stopPrice)
      if (bad !== undefined) return bad
      if (order.stopPrice !== undefined && change.stopPrice < order.stopPrice && change.lower !== true) {
        return refuse('stop-lowered', `Lowering the stop below ${shown(order.stopPrice)} increases your risk; use Edit stop… to lower it`,
          { price: order.stopPrice })
      }
      if (!crypto && order.type === 'stop_limit' && order.limitPrice !== undefined && change.stopPrice < order.limitPrice) {
        return refuse('stop-below-limit', `This stop-limit sells no lower than ${shown(order.limitPrice)}; a stop below it would trigger `
          + 'but never fill — cancel it and add a new stop', { price: order.limitPrice })
      }
      const fields = stopFields(change.stopPrice)
      return { ok: true, plan: { kind: 'replace', order, change: fields.limitPrice === undefined
        ? { stopPrice: change.stopPrice }
        : { stopPrice: change.stopPrice, limitPrice: fields.limitPrice } } }
    }
    /* v8 ignore next 2 -- closed-union exhaustiveness guard */
    default:
      return change satisfies never
  }
}
