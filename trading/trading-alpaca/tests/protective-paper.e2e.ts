/**
 * Opt-in Alpaca paper e2e for protective orders. Runs only when ALPACA_API_KEY, ALPACA_SECRET_KEY, and DSH_ALPACA_PAPER_E2E=1
 * are all set (the e2e config also loads the repository root `.env`). The keys go only into request headers; nothing
 * here prints or writes them. It records, as `[protect-paper] <case>: <result>` lines, the Alpaca behavior the
 * protective-stops design relies on, and asserts none of it. Crypto cases run in any session. Stock cases need regular
 * US hours and print a skip reason outside them; the `accepted` cases need the market closed and print a skip reason
 * during regular hours — run once in each session.
 *
 * Effects on the paper account: `prepare()` sets no_shorting=true and max_margin_multiplier=1 (they stay set). Crypto:
 * places, replaces, and cancels far-from-market BTC/USD buy limits worth about $12; buys at least 0.0002 BTC (roughly $20–25 at
 * recent prices), places and changes a sell stop-limit on it, cancels
 * it and places it again. Stocks (regular hours only, and skipped with a printed reason when the market closes within 10
 * minutes): places and replaces far F (Ford) buy limits, buys and sells 1.5 F with fractional stops and a trailing stop
 * placed one at a time, places an unfilled and a filled F bracket, an OCO pair on 1 held F, and up to three marketable
 * 2-share F buys looking for a partial fill — at most about $30 of F at a time. Closed market: one far F buy limit,
 * queued as `accepted`.
 *
 * Refuses to run when the account already holds F or BTC/USD or has open F or BTC/USD orders, so everything F and
 * BTC/USD at cleanup belongs to this run. Every order's client order id starts with a per-run prefix. Cleanup runs in
 * `finally`: it cancels every open F and BTC/USD order (retrying one Alpaca is still replacing), closes F and BTC/USD
 * positions, re-reads until both are gone (closing again any position that reappears), prints `cleanup`, and fails the
 * test when the account is not flat or cleanup itself failed (`cleanup: NOT verified`).
 */
import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  decimalString, type BrokerOrder, type BrokerOrderId, type BrokerOrderRequest, type ClientOrderId, type OrderUpdate, type TradingSymbol,
} from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { describe, expect, it } from 'vitest'
import { AlpacaHttp } from '../src/http.ts'
import { cancelOpen, CRYPTO_REPLACE_SUPPORTED, replaceOrder } from '../src/orders.ts'
import { INITIAL_SAFETY_STATE } from '../src/safety.ts'
import { TradeUpdateStream } from '../src/stream.ts'
import type { RawRecord } from '../src/types.ts'
import { orderedStore, VenueCore } from '../src/venue.ts'

const keyId = process.env.ALPACA_API_KEY
const secret = process.env.ALPACA_SECRET_KEY
const optedIn = keyId !== undefined && secret !== undefined && process.env.DSH_ALPACA_PAPER_E2E === '1'
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))
const keys = async () => ({ keyId: keyId ?? '', secret: secret ?? '' })
const http = new AlpacaHttp({ tradingUrl: 'https://paper-api.alpaca.markets', dataUrl: 'https://data.alpaca.markets', timeoutMs: 15_000,
  retryDelaysMs: [1_000, 2_000], keys })
const timing = { confirmDelayMs: 2_000, settleDelayMs: 500, settleChecks: 10, pendingReplaceRetryMs: 5_000, now: () => Date.now(), sleep }
const venue = new VenueCore({ http, feed: () => 'iex', cryptoMinNotional: 10, now: () => Date.now(), keysPresent: async () => true, timing,
  safetyTiming: { suspendRetryMs: [500, 1_000], sleep }, store: orderedStore(INITIAL_SAFETY_STATE, async () => {}),
  stream: () => ({ start: () => {}, stop: () => {} }), emitStatus: () => {}, warn: () => {} })
const prefix = `dsh-protect-${String(Date.now())}-`
const cid = (name: string): ClientOrderId => brandString<ClientOrderId>(`${prefix}${name}`)
const ford = { assetClass: 'equity', ticker: 'F' } as const
const btc = { assetClass: 'crypto', ticker: 'BTC/USD' } as const
const OWN_SYMBOLS: readonly TradingSymbol[] = [ford, btc]
/** Order value the crypto cases aim for, in dollars; above Alpaca's $10 crypto minimum with margin. */
const ORDER_DOLLARS = 12
const STOCK_KEYS = ['stock-limit-replace', 'duplicate-replace-id', 'fractional-stop', 'fractional-trailing', 'fractional-qty-replace',
  'close-with-stops', 'bracket-leg-statuses', 'bracket-leg-replace', 'oco-on-held-stock', 'oco-leg-statuses',
  'replace-after-partial-fill'] as const
const CLOSED_KEYS = ['accepted-phase', 'replace-while-accepted'] as const
/** Stock cases are skipped when the regular session closes sooner than this, so none is cut off by the close. */
const STOCK_CLOSE_MARGIN_MS = 10 * 60_000
/** The desk's default `exitRetryMs` (tool-trading), which retries an insufficient-balance refusal under the same client order id. */
const DESK_EXIT_RETRY_MS = [500, 1_000, 2_000] as const

const results: string[] = []
const note = (key: string, value: string): void => {
  const line = `[protect-paper] ${key}: ${value}`
  results.push(line)
  console.log(line)
}
const refusal = (error: unknown): string => (error instanceof VenueError
  ? `${error.code} ${String(error.brokerCode)} ${error.message}`
  : error instanceof Error ? error.message : String(error))
const isInsufficient = (error: unknown): boolean =>
  error instanceof VenueError && /insufficient (balance|qty)/iu.test(error.message)
const updates: OrderUpdate[] = []
/** Mutable results shared between cases; a holder, so assignments inside case callbacks stay visible to later cases. */
const run: { cryptoReplaceApplied: boolean; farSuccessor?: BrokerOrder; coins?: number } = { cryptoReplaceApplied: false }

/**
 * Run one case; a failure is recorded as its result instead of ending the run.
 * @param key - the case's note key.
 * @param body - the case.
 */
async function probe(key: string, body: () => Promise<void>): Promise<void> {
  try {
    await body()
  } catch (error) {
    note(key, `failed: ${refusal(error)}`)
  }
}

/**
 * Record whether Alpaca accepted one request.
 * @param key - the case's note key.
 * @param work - the request.
 * @param accepted - the result recorded when it resolves.
 */
const settle = (key: string, work: Promise<unknown>, accepted: string): Promise<void> =>
  work.then(() => { note(key, accepted) }, (error: unknown) => { note(key, `refused ${refusal(error)}`) })

/**
 * Read one order with its legs nested.
 * @param id - broker order id.
 * @returns Alpaca's raw order.
 */
const rawOrder = (id: BrokerOrderId): Promise<RawRecord> =>
  http.request<RawRecord>('trading', 'GET', `/v2/orders/${encodeURIComponent(id)}`, { query: { nested: 'true' } })

/**
 * @param raw - Alpaca's raw order with nested legs.
 * @returns `type:status` of the order, then of each leg.
 */
function describeLegs(raw: RawRecord): string {
  const items: unknown[] = Array.isArray(raw.legs) ? raw.legs : []
  const legs = items.filter((leg): leg is RawRecord => typeof leg === 'object' && leg !== null)
  return [`${String(raw.order_class)} ${String(raw.type)}:${String(raw.status)}`,
    ...legs.map(leg => `leg ${String(leg.type)}:${String(leg.status)}`)].join(', ')
}

async function untilFilled(id: ClientOrderId): Promise<BrokerOrder> {
  for (let i = 0; i < 40; i++) {
    const order = await venue.order(id)
    if (order?.status === 'filled') return order
    if (order !== undefined && order.status !== 'open' && order.status !== 'partially_filled') {
      throw new Error(`order ${id} ended ${order.status} without filling`)
    }
    await sleep(500)
  }
  throw new Error(`order ${id} did not fill`)
}

async function heldQty(symbol: TradingSymbol): Promise<number> {
  return (await venue.positions()).find(p => p.symbol.ticker === symbol.ticker)?.qty ?? 0
}

/**
 * Wait until Alpaca lets the position's coins or shares be sold (right after a fill `qty_available` is 0 for a moment).
 * @param symbol - instrument.
 * @returns the available quantity.
 */
async function availableQty(symbol: TradingSymbol): Promise<number> {
  for (let i = 0; i < 30; i++) {
    const available = (await venue.positions()).find(p => p.symbol.ticker === symbol.ticker)?.qtyAvailable ?? 0
    if (available > 0) return available
    await sleep(500)
  }
  throw new Error(`no ${symbol.ticker} quantity became available`)
}

/**
 * Place a sell, retrying Alpaca's insufficient-balance refusal while it releases coins it just filled or freed; each attempt
 * uses a fresh client order id because a refused id stays used.
 * @param name - client order id stem.
 * @param request - the order without its client order id.
 * @returns the placed order.
 */
async function placeWhenReleased(name: string, request: Omit<BrokerOrderRequest, 'clientOrderId'>): Promise<BrokerOrder> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await venue.submitOrder({ ...request, clientOrderId: cid(`${name}-${String(attempt)}`) })
    } catch (error) {
      if (!isInsufficient(error) || attempt >= 20) throw error
      await sleep(500)
    }
  }
}

/**
 * Reuse a replace client order id Alpaca already holds on a different open, replaceable order, and record Alpaca's raw
 * answer and whether that order is unchanged.
 * @param market - label of the asset class.
 * @param target - an open order of this run that no replace touched.
 * @param usedId - the client order id of an earlier, applied replace of another order.
 * @param limitPrice - a valid new limit price for `target`.
 */
async function duplicateReplaceId(market: string, target: BrokerOrder, usedId: ClientOrderId, limitPrice: number): Promise<void> {
  const answer = await http.request<RawRecord>('trading', 'PATCH', `/v2/orders/${encodeURIComponent(target.id)}`,
    { body: { client_order_id: usedId, limit_price: decimalString(limitPrice) } })
    .then(raw => `accepted: Alpaca created order ${String(raw.id)} under the reused id`, (error: unknown) => `refused ${refusal(error)}`)
  await sleep(1_000)
  const after = await venue.orderById(target.id)
  const unchanged = after?.status === 'open' && after.replacedBy === undefined && after.limitPrice === target.limitPrice
  const state = `status=${String(after?.status)} phase=${String(after?.phase)} limit=${String(after?.limitPrice)} `
    + `replacedBy=${String(after?.replacedBy)}`
  note('duplicate-replace-id', `${market}: ${answer}; the order it ran on is ${unchanged ? 'unchanged' : 'CHANGED'} (${state})`)
}

async function cryptoCases(): Promise<void> {
  const quote = await venue.latestQuote(btc)
  const farPrice = (fraction: number): number => Math.floor(quote.bid * fraction)
  const farQty = Math.ceil((ORDER_DOLLARS / farPrice(0.45)) * 1e6) / 1e6
  const far = await venue.submitOrder({ symbol: btc, side: 'buy', qty: farQty, type: 'limit', limitPrice: farPrice(0.5),
    timeInForce: 'gtc', clientOrderId: cid('far') })

  await probe('order-by-id', async () => {
    const known = await venue.orderById(far.id)
    const unknownId = brandString<BrokerOrderId>(randomUUID())
    const missing = await venue.orderById(unknownId)
    const rawMissing = await http.request<RawRecord>('trading', 'GET', `/v2/orders/${unknownId}`)
      .then(() => 'answered with an order', (error: unknown) => refusal(error))
    const knownText = known === undefined ? 'undefined' : `${known.status}/${String(known.phase)} sameId=${String(known.id === far.id)}`
    note('order-by-id', `known: ${knownText}; unknown id: ${missing === undefined ? 'undefined' : 'an order'} (raw: ${rawMissing})`)
  })

  await probe('crypto-limit-replace', async () => {
    try {
      const next = await replaceOrder(http, far.id, { limitPrice: farPrice(0.49) }, cid('far-r'), timing)
      run.cryptoReplaceApplied = true
      run.farSuccessor = next
      const old = await venue.orderById(far.id)
      note('crypto-limit-replace', `applied: successor ${next.status}/${String(next.phase)} `
        + `replacesOld=${String(next.replaces === far.id)}; `
        + `old order ${String(old?.status)} replacedBySuccessor=${String(old?.replacedBy === next.id)}`)
    } catch (error) {
      note('crypto-limit-replace', `refused ${refusal(error)}`)
    }
  })

  await probe('duplicate-replace-id', async () => {
    if (!run.cryptoReplaceApplied) {
      note('duplicate-replace-id', 'crypto: skipped: crypto replace was refused, so no crypto order is replaceable')
      return
    }
    const other = await venue.submitOrder({ symbol: btc, side: 'buy', qty: farQty, type: 'limit', limitPrice: farPrice(0.47),
      timeInForce: 'gtc', clientOrderId: cid('far-2') })
    await duplicateReplaceId('crypto', other, cid('far-r'), farPrice(0.46))
  })

  await probe('cancel-during-pending-replace', async () => {
    const target = run.farSuccessor
    if (target === undefined) {
      note('cancel-during-pending-replace', 'crypto: skipped: crypto replace was refused')
      return
    }
    // Replace again and cancel the replaced order at once.
    const racing = replaceOrder(http, target.id, { limitPrice: farPrice(0.48) }, cid('far-r2'), timing)
    const cancel = await venue.cancelOrder(target.id).then(() => 'cancel accepted', (error: unknown) => `cancel refused ${refusal(error)}`)
    const replace = await racing.then(next => `replace applied (successor ${next.status})`,
      (error: unknown) => `replace refused ${refusal(error)}`)
    await sleep(1_000)
    const after = await venue.orderById(target.id)
    note('cancel-during-pending-replace', `crypto: ${cancel}; ${replace}; the order ended ${String(after?.status)}`)
  })

  await probe('crypto-stop-replace', async () => {
    const shipped = `(shipped CRYPTO_REPLACE_SUPPORTED=${String(CRYPTO_REPLACE_SUPPORTED)})`
    await venue.submitOrder({ symbol: btc, side: 'buy', qty: Math.max(0.0002, Math.ceil((ORDER_DOLLARS / quote.ask) * 1e6) / 1e6),
      type: 'limit', limitPrice: Math.ceil(quote.ask * 1.02), timeInForce: 'ioc', clientOrderId: cid('btc-buy') })
    await untilFilled(cid('btc-buy'))
    // The position, not the fill: Alpaca takes its crypto fee from the coins bought.
    const coins = await availableQty(btc)
    run.coins = coins
    const stopPrice = farPrice(0.8)
    const stop = await placeWhenReleased('btc-stop', { symbol: btc, side: 'sell', qty: coins, type: 'stop_limit', stopPrice,
      limitPrice: Math.floor(stopPrice * 0.99), timeInForce: 'gtc' })
    try {
      const raised = await replaceOrder(http, stop.id, { stopPrice: stopPrice + 100, limitPrice: Math.floor((stopPrice + 100) * 0.99) },
        cid('btc-stop-r'), timing)
      note('crypto-stop-replace', `applied: successor ${raised.status}/${String(raised.phase)} ${shipped}`)
    } catch (error) {
      note('crypto-stop-replace', `refused ${refusal(error)} ${shipped}`)
    }
  })

  await probe('crypto-cancel-then-place', async () => {
    // As the desk does for a crypto stop changed from Edit: cancel, wait for Alpaca to report it canceled, then place.
    const held = (await venue.openOrders()).find(order => order.symbol.ticker === btc.ticker && order.side === 'sell'
      && order.clientOrderId.startsWith(prefix))
    if (held === undefined || run.coins === undefined) {
      note('crypto-cancel-then-place', 'skipped: no open BTC/USD stop of this run (the buy or the stop above failed)')
      note('crypto-same-id-retry', 'skipped: no open BTC/USD stop of this run (the buy or the stop above failed)')
      return
    }
    const coins = held.qty ?? run.coins
    const cancelled = Date.now()
    await venue.cancelOrder(held.id)
    let confirmed = 'never within 4 s'
    for (let i = 0; i < 40; i++) {
      const order = await venue.orderById(held.id)
      if (order?.status === 'canceled' || order?.status === 'expired') {
        confirmed = `${String(Date.now() - cancelled)} ms after the cancel request`
        break
      }
      await sleep(100)
    }
    const stopPrice = farPrice(0.8)
    const body = (clientOrderId: ClientOrderId): Record<string, unknown> => ({ symbol: btc.ticker, side: 'sell', type: 'stop_limit',
      time_in_force: 'gtc', client_order_id: clientOrderId, qty: decimalString(coins), stop_price: decimalString(stopPrice),
      limit_price: decimalString(Math.floor(stopPrice * 0.99)) })
    // The desk's path: one client order id, retried on `exitRetryMs` after an insufficient-balance refusal. Raw POSTs, so a
    // duplicate-id refusal is recorded as Alpaca sent it instead of being settled by the venue's lookup.
    const sameId = cid('btc-ctp-same')
    const sameStarted = Date.now()
    const answers: string[] = []
    let sameAccepted = false
    for (let attempt = 0; attempt <= DESK_EXIT_RETRY_MS.length; attempt++) {
      const outcome = await http.request<RawRecord>('trading', 'POST', '/v2/orders', { body: body(sameId) })
        .then(() => undefined, (error: unknown) => error)
      const at = `${String(Date.now() - sameStarted)} ms`
      if (outcome === undefined) {
        answers.push(`accepted at ${at}`)
        sameAccepted = true
        break
      }
      answers.push(`${isInsufficient(outcome) ? 'insufficient balance' : 'refused'} at ${at}: ${refusal(outcome)}`)
      const delay = DESK_EXIT_RETRY_MS[attempt]
      if (!isInsufficient(outcome) || delay === undefined) break
      await sleep(delay)
    }
    const found = sameAccepted ? undefined : await venue.order(sameId).catch((error: unknown) => refusal(error))
    const lookup = sameAccepted ? '' : `; lookup by that id: ${typeof found === 'string' ? found : found?.status ?? 'none'}`
    const retried = answers.length > 1 ? `retried under the same id ${String(answers.length - 1)} time(s)` : 'no retry needed'
    note('crypto-same-id-retry', `cancel confirmed ${confirmed}; ${retried}: ${answers.join(' | ')}${lookup}`)
    if (sameAccepted) {
      note('crypto-cancel-then-place', `cancel confirmed ${confirmed}; insufficient-balance refusal after the cancel: `
        + `${answers.length > 1 ? 'seen' : 'not seen'}; accepted under one client order id `
        + `${String(Date.now() - cancelled)} ms after the cancel request (fresh-id timing not run: the stop is placed)`)
      return
    }
    // The same id did not get the stop placed: time Alpaca's release of the coins with a fresh id per attempt.
    const firstAttempt = Date.now()
    let insufficientSeen = answers.some(answer => answer.startsWith('insufficient'))
    let result = 'refused for insufficient balance on all 40 attempts, 250 ms apart'
    for (let attempt = 1; attempt <= 40; attempt++) {
      const outcome = await venue.submitOrder({ symbol: btc, side: 'sell', qty: coins, type: 'stop_limit', stopPrice,
        limitPrice: Math.floor(stopPrice * 0.99), timeInForce: 'gtc', clientOrderId: cid(`btc-ctp-${String(attempt)}`) })
        .then(() => undefined, (error: unknown) => error)
      if (outcome === undefined) {
        result = `accepted on attempt ${String(attempt)}, ${String(Date.now() - firstAttempt)} ms after the first placement attempt `
          + `(${String(Date.now() - cancelled)} ms after the cancel request)`
        break
      }
      if (!isInsufficient(outcome)) {
        result = `refused ${refusal(outcome)}`
        break
      }
      insufficientSeen = true
      await sleep(250)
    }
    note('crypto-cancel-then-place', `cancel confirmed ${confirmed}; insufficient-balance refusal after the cancel: `
      + `${insufficientSeen ? 'seen' : 'not seen'}; fresh ids: ${result}`)
  })

  const events = updates.filter(update => update.order.clientOrderId.startsWith(prefix))
    .map(update => `${update.event}:${update.order.status}`)
  note('stream-events', events.join(' '))
}

async function stockCases(): Promise<void> {
  const fq = await venue.latestQuote(ford)
  const cents = (factor: number, round: (value: number) => number): number => round(fq.bid * factor * 100) / 100
  const low = cents(0.8, Math.floor)
  const takeProfit = Math.ceil(fq.ask * 120) / 100

  await probe('stock-limit-replace', async () => {
    const first = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'limit', limitPrice: cents(0.5, Math.floor),
      timeInForce: 'day', clientOrderId: cid('f-far-a') })
    const second = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'limit', limitPrice: cents(0.52, Math.floor),
      timeInForce: 'day', clientOrderId: cid('f-far-b') })
    await sleep(1_000)
    let applied = false
    await replaceOrder(http, first.id, { limitPrice: cents(0.49, Math.floor) }, cid('f-far-a-r'), timing)
      .then((next) => {
        applied = true
        note('stock-limit-replace', `applied: successor ${next.status}/${String(next.phase)} `
          + `replacesOld=${String(next.replaces === first.id)}`)
      }, (error: unknown) => { note('stock-limit-replace', `refused ${refusal(error)}`) })
    if (applied) await duplicateReplaceId('stock', second, cid('f-far-a-r'), cents(0.51, Math.floor))
    else note('duplicate-replace-id', 'stock: skipped: the stock replace that would have used the id was refused')
    await cancelOpen(http, ford, timing)
  })

  // Fractional stock: 1.5 F, then each stop alone on free shares (cancelled before the next), so a refusal is about the
  // fractional rule, not about shares another stop already holds.
  await probe('fractional-stop', async () => {
    await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1.5, type: 'market', timeInForce: 'day', clientOrderId: cid('f-buy') })
    await untilFilled(cid('f-buy'))
    await availableQty(ford)
    type Unkeyed = Omit<BrokerOrderRequest, 'clientOrderId'>
    const alone = async (key: string, name: string, request: Unkeyed): Promise<BrokerOrder | undefined> => {
      await cancelOpen(http, ford, timing)
      const free = await availableQty(ford)
      return venue.submitOrder({ ...request, clientOrderId: cid(name) }).then((order) => {
        note(key, `${name} (${String(free)} free): accepted ${order.phase ?? order.status}`)
        return order
      }, (error: unknown) => { note(key, `${name} (${String(free)} free): refused ${refusal(error)}`); return undefined })
    }
    for (const [name, qty, tif] of [['gtc-1.5', 1.5, 'gtc'], ['day-0.5', 0.5, 'day'], ['gtc-1', 1, 'gtc']] as const) {
      await alone('fractional-stop', name, { symbol: ford, side: 'sell', qty, type: 'stop', stopPrice: low, timeInForce: tif })
    }
    await alone('fractional-trailing', 'trail-0.5', { symbol: ford, side: 'sell', qty: 0.5, type: 'trailing_stop',
      trail: { kind: 'percent', value: 5 }, timeInForce: 'day' })
    const dayStop = await alone('fractional-qty-replace', 'day-0.5-q', { symbol: ford, side: 'sell', qty: 0.5, type: 'stop',
      stopPrice: low, timeInForce: 'day' })
    if (dayStop === undefined) {
      note('fractional-qty-replace', 'skipped: the DAY 0.5 stop was refused')
    } else {
      await settle('fractional-qty-replace', replaceOrder(http, dayStop.id, { qty: 0.4 }, cid('day-0.5-q-r'), timing), 'applied')
    }
    // Close with a stop open on all 1.5 shares.
    await alone('close-with-stops', 'close-stop', { symbol: ford, side: 'sell', qty: 1.5, type: 'stop', stopPrice: low,
      timeInForce: 'day' })
    await settle('close-with-stops', venue.closePosition(ford), 'closed')
    await sleep(2_000)
    await cancelOpen(http, ford, timing)
  })

  // Bracket leg statuses while the entry is unfilled: Task 2 counts both exit legs `held` as one.
  await probe('bracket-leg-statuses', async () => {
    const entry = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'limit', limitPrice: cents(0.7, Math.floor),
      timeInForce: 'gtc', bracket: { takeProfit, stopLoss: cents(0.5, Math.floor) }, clientOrderId: cid('bracket-unfilled') })
    await sleep(1_000)
    note('bracket-leg-statuses', `unfilled: ${describeLegs(await rawOrder(entry.id))}`)
    await cancelOpen(http, ford, timing)
  })

  // A filled bracket: leg statuses, then replace the stop-loss leg.
  await probe('bracket-leg-replace', async () => {
    const entry = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'limit', limitPrice: Math.ceil(fq.ask * 102) / 100,
      timeInForce: 'gtc', bracket: { takeProfit, stopLoss: low }, clientOrderId: cid('bracket') })
    await untilFilled(cid('bracket'))
    await sleep(1_000)
    note('bracket-leg-statuses', `filled: ${describeLegs(await rawOrder(entry.id))}`)
    const stopLeg = (await venue.openOrders()).find(order => order.symbol.ticker === ford.ticker && order.type === 'stop')
    if (stopLeg === undefined) {
      note('bracket-leg-replace', 'skipped: no open stop-loss leg')
    } else {
      await replaceOrder(http, stopLeg.id, { stopPrice: cents(0.85, Math.floor) }, cid('leg-r'), timing)
        .then((next) => {
          note('bracket-leg-replace', `applied: replacesLeg=${String(next.replaces === stopLeg.id)} class=${String(next.orderClass)}`)
        }, (error: unknown) => { note('bracket-leg-replace', `refused ${refusal(error)}`) })
      await sleep(1_000)
      note('bracket-leg-statuses', `after the stop-loss replace: ${describeLegs(await rawOrder(entry.id))}`)
    }
    await venue.closePosition(ford)
    await sleep(2_000)
  })

  // OCO on a held stock.
  await probe('oco-on-held-stock', async () => {
    await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'market', timeInForce: 'day', clientOrderId: cid('oco-buy') })
    await untilFilled(cid('oco-buy'))
    await availableQty(ford)
    const oco = await venue.submitOrder({ symbol: ford, side: 'sell', qty: 1, type: 'limit', timeInForce: 'gtc',
      oco: { takeProfit, stopLoss: low }, clientOrderId: cid('oco') })
      .then((order) => {
        note('oco-on-held-stock', `accepted class=${String(order.orderClass)} legs=${String(order.legs?.length ?? 0)}`)
        return order
      }, (error: unknown) => { note('oco-on-held-stock', `refused ${refusal(error)}`) })
    await sleep(1_000)
    if (oco === undefined) note('oco-leg-statuses', 'skipped: the OCO pair was refused')
    else note('oco-leg-statuses', describeLegs(await rawOrder(oco.id)))
    await venue.closePosition(ford)
    await sleep(2_000)
  })

  await probe('replace-after-partial-fill', replaceAfterPartialFill)
}

/**
 * Whether a successor's `filled_qty` counts its predecessor's fills (tool-trading assumes it does). Alpaca's paper
 * engine partially fills only some orders, at random, so up to three marketable 2-share buys are watched for a partial
 * fill; the first one seen is replaced at once.
 */
async function replaceAfterPartialFill(): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const fq = await venue.latestQuote(ford)
    const id = cid(`partial-${String(attempt)}`)
    const order = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 2, type: 'limit', limitPrice: fq.ask, timeInForce: 'day',
      clientOrderId: id })
    for (let i = 0; i < 50; i++) {
      const seen = await venue.orderById(order.id)
      if (seen === undefined || (seen.status !== 'open' && seen.status !== 'partially_filled')) break
      if (seen.status === 'partially_filled') {
        const before = seen.filledQty
        const next = await replaceOrder(http, order.id, { limitPrice: Math.ceil(fq.ask * 100 + 1) / 100 },
          cid(`partial-${String(attempt)}-r`), timing).then(successor => successor, (error: unknown) => refusal(error))
        if (typeof next === 'string') {
          note('replace-after-partial-fill', `replace refused after a partial fill of ${String(before)}: ${next}`)
        } else {
          await sleep(1_000)
          const raw = await rawOrder(next.id)
          const old = await venue.orderById(order.id)
          note('replace-after-partial-fill', `predecessor filled_qty=${String(old?.filledQty)} (${String(before)} when replaced); `
            + `successor filled_qty=${String(raw.filled_qty)} status=${String(raw.status)}`)
        }
        await cancelOpen(http, ford, timing)
        await venue.closePosition(ford)
        return
      }
      await sleep(100)
    }
    await cancelOpen(http, ford, timing)
    if (await heldQty(ford) > 0) await venue.closePosition(ford)
    await sleep(1_000)
  }
  note('replace-after-partial-fill', 'not observable: no partial fill in 3 attempts (Alpaca paper partially fills only some orders, at '
    + 'random). To observe it by hand: during regular hours place a marketable limit buy until the trade-updates stream reports '
    + '`partial_fill` while the order is still open, PATCH /v2/orders/{id} with a new limit_price, then GET /v2/orders/{successor id} '
    + 'and compare its filled_qty with the predecessor\'s')
}

async function closedMarketCases(): Promise<void> {
  // A stock order placed while the market is closed is `accepted`; record Alpaca's answer to replacing it.
  await probe('accepted-phase', async () => {
    const fq = await venue.latestQuote(ford)
    const queued = await venue.submitOrder({ symbol: ford, side: 'buy', qty: 1, type: 'limit', limitPrice: Math.floor(fq.bid * 50) / 100,
      timeInForce: 'gtc', clientOrderId: cid('accepted') })
    note('accepted-phase', String(queued.phase))
    await settle('replace-while-accepted',
      replaceOrder(http, queued.id, { limitPrice: Math.floor(fq.bid * 49) / 100 }, cid('accepted-r'), timing), 'applied')
  })
}

/**
 * Read Alpaca's market clock.
 * @returns milliseconds until the regular session closes while it is open; undefined while it is closed.
 */
async function nextCloseInMs(): Promise<number | undefined> {
  const clock = await http.request<RawRecord>('trading', 'GET', '/v2/clock')
  if (clock.is_open !== true) return undefined
  const close = typeof clock.next_close === 'string' ? Date.parse(clock.next_close) : Number.NaN
  if (!Number.isFinite(close)) throw new Error(`Alpaca's clock has no readable next_close: ${String(clock.next_close)}`)
  return close - Date.now()
}

/**
 * Cancel every open F and BTC/USD order and close both positions, then re-read until both are gone.
 * @returns what is still open; empty when the account is flat in F and BTC/USD.
 */
async function cleanup(): Promise<string[]> {
  const problems: string[] = []
  for (const symbol of OWN_SYMBOLS) {
    await cancelOpen(http, symbol, timing).then((changing) => {
      if (changing.length > 0) problems.push(`${symbol.ticker}: ${String(changing.length)} order(s) still being replaced`)
    }, (error: unknown) => { problems.push(`${symbol.ticker} cancel: ${refusal(error)}`) })
  }
  for (const symbol of OWN_SYMBOLS) {
    if (await heldQty(symbol) === 0) continue
    await venue.closePosition(symbol).catch((error: unknown) => { problems.push(`${symbol.ticker} close: ${refusal(error)}`) })
  }
  let left: string[] = []
  for (let i = 0; i < 20; i++) {
    const orders = (await venue.openOrders()).filter(order => OWN_SYMBOLS.some(symbol => symbol.ticker === order.symbol.ticker))
    const positions = (await venue.positions()).filter(p => OWN_SYMBOLS.some(symbol => symbol.ticker === p.symbol.ticker))
    left = [...orders.map(order => `open order ${order.id} (${order.symbol.ticker} ${order.side} ${order.type})`),
      ...positions.map(p => `position ${p.symbol.ticker} ${String(p.qty)}`)]
    if (left.length === 0) break
    // A position with no order working on it (one appeared after the closes, or a close failed) is closed again; a
    // position whose closing order is still open is left to that order.
    for (const position of positions) {
      if (orders.some(order => order.symbol.ticker === position.symbol.ticker)) continue
      await venue.closePosition(position.symbol)
        .catch((error: unknown) => { problems.push(`${position.symbol.ticker} close: ${refusal(error)}`) })
    }
    await sleep(500)
  }
  return left.length === 0 ? [] : [...problems, ...left]
}

describe.skipIf(!optedIn)('Alpaca paper: protective orders', { retry: 0 }, () => {
  it('records the broker behavior the protective-stops design relies on', async () => {
    await venue.prepare()
    const holding = (await venue.positions()).some(p => OWN_SYMBOLS.some(symbol => symbol.ticker === p.symbol.ticker))
    const resting = (await venue.openOrders()).some(o => OWN_SYMBOLS.some(symbol => symbol.ticker === o.symbol.ticker))
    if (holding || resting) {
      throw new Error('this paper account already holds F or BTC/USD or has open F or BTC/USD orders; use a clean paper account')
    }
    const stream = new TradeUpdateStream({ url: 'wss://paper-api.alpaca.markets/stream', backoffMs: [1_000], keys,
      onEvent: (event) => { if (event.kind === 'update') updates.push(event.update) }, onError: () => {} })
    stream.start()
    let left: string[] = []
    try {
      await sleep(3_000)
      await probe('crypto-cases', cryptoCases)
      const closesInMs = await nextCloseInMs()
      if (closesInMs !== undefined && closesInMs < STOCK_CLOSE_MARGIN_MS) {
        for (const key of STOCK_KEYS) {
          note(key, `skipped: the market closes in ${String(Math.round(closesInMs / 60_000))} min; stock cases need at least 10`)
        }
        for (const key of CLOSED_KEYS) note(key, 'skipped: market open: the accepted-phase case runs only when the market is closed')
      } else if (closesInMs !== undefined) {
        await probe('stock-cases', stockCases)
        for (const key of CLOSED_KEYS) note(key, 'skipped: market open: the accepted-phase case runs only when the market is closed')
      } else {
        for (const key of STOCK_KEYS) note(key, 'skipped: market closed: stock cases run only during regular US hours')
        await closedMarketCases()
      }
      expect(results.length).toBeGreaterThan(0)
    } finally {
      stream.stop()
      try {
        left = await cleanup()
        note('cleanup', left.length === 0 ? 'flat: no F or BTC/USD orders or positions remain' : `NOT flat: ${left.join('; ')}`)
      } catch (error) {
        left = [`cleanup failed: ${refusal(error)}`]
        note('cleanup', `NOT verified: ${refusal(error)}`)
      } finally {
        console.log(results.join('\n'))
      }
    }
    expect(left).toEqual([])
  }, 600_000)
})
