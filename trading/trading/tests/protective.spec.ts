import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import {
  checkProtectiveChange, coveredQty, cryptoStopLimit, type ExitOrder, heldQty, protectionOf, type ProtectiveCheck, type ProtectiveTerms,
  triggeredUnfilled,
} from '../src/protective.ts'
import type { Asset, BrokerOrderId, PositionSnapshot } from '../src/types.ts'

const id = (value: string): BrokerOrderId => brandString<BrokerOrderId>(value)
const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
const btc = { assetClass: 'crypto', ticker: 'BTC/USD' } as const
const aaplAsset: Asset = { symbol: aapl, tradable: true, fractionable: true, priceIncrement: 0.01 }
const btcAsset: Asset = { symbol: btc, tradable: true, fractionable: true, minOrderSize: 0.0001, minNotional: 10, priceIncrement: 0.01 }
const position = (qty: number, symbol: PositionSnapshot['symbol'] = aapl, avg = 215): PositionSnapshot => ({
  symbol, qty, qtyAvailable: qty, avgEntryPrice: avg, currentPrice: 230, marketValue: qty * 230, unrealizedPl: (230 - avg) * qty,
})
const exit = (name: string, fields: Partial<ExitOrder>): ExitOrder => ({
  id: id(name), symbol: aapl, side: 'sell', type: 'stop', timeInForce: 'gtc', filledQty: 0, status: 'open', phase: 'working',
  ...(fields.notional === undefined ? { qty: 5 } : {}), ...(fields.type === undefined || fields.type === 'stop' ? { stopPrice: 221 } : {}),
  ...fields,
})
const terms: ProtectiveTerms = { asset: aaplAsset, cryptoStopLimitOffset: 0.01 }
const btcTerms: ProtectiveTerms = { asset: btcAsset, cryptoStopLimitOffset: 0.01 }
const bid = { bid: 229.9 }
const codes = (check: ProtectiveCheck): string[] => (check.ok ? [] : check.refusals.map(refusal => refusal.code))

describe('exit quantities', () => {
  it('counts an OCO pair once: the held stop leg shares its take-profit sibling\'s quantity', () => {
    const tp = exit('tp', { type: 'limit', limitPrice: 250, orderClass: 'oco' })
    const sl = exit('sl', { orderClass: 'oco', phase: 'held' })
    expect(heldQty([tp, sl], 'AAPL')).toBe(5)
    expect(coveredQty([tp, sl], 'AAPL')).toBe(5)
  })

  it('counts remaining quantity, other tickers and buys not at all, and leaves out the order being replaced', () => {
    const orders = [exit('a', { qty: 3, filledQty: 1 }), exit('b', { side: 'buy', type: 'limit' }), exit('c', { symbol: btc })]
    expect(heldQty(orders, 'AAPL')).toBe(2)
    expect(heldQty(orders, 'AAPL', id('a'))).toBe(0)
    expect(coveredQty([exit('tp', { type: 'limit', limitPrice: 250 })], 'AAPL')).toBe(0)
  })

  it('counts a held stop only as far as a working take-profit backs it', () => {
    const pendingBracket = [exit('btp', { type: 'limit', limitPrice: 250, phase: 'held', orderClass: 'bracket' }),
      exit('bsl', { phase: 'held', orderClass: 'bracket' })]
    expect(coveredQty(pendingBracket, 'AAPL')).toBe(0)
    expect(heldQty(pendingBracket, 'AAPL')).toBe(0)
    const filledBracket = [exit('btp', { type: 'limit', limitPrice: 250, orderClass: 'bracket' }),
      exit('bsl', { phase: 'held', orderClass: 'bracket' })]
    expect(coveredQty(filledBracket, 'AAPL')).toBe(5)
    const smaller = [exit('tp', { type: 'limit', limitPrice: 250, qty: 2 }), exit('sl', { phase: 'held' })]
    expect(coveredQty(smaller, 'AAPL')).toBe(2)
    expect(coveredQty([...smaller, exit('s', { qty: 1 })], 'AAPL')).toBe(3)
  })

  it('discounts held stops by an open bracket entry, so only a filled bracket\'s stop is backed by a working take-profit', () => {
    const entry = exit('entry', { side: 'buy', type: 'limit', limitPrice: 230, orderClass: 'bracket' })
    const pendingBracket = [entry, exit('btp', { type: 'limit', limitPrice: 250, phase: 'held', orderClass: 'bracket' }),
      exit('bsl', { phase: 'held', orderClass: 'bracket' })]
    const standalone = exit('tp', { type: 'limit', limitPrice: 260 })
    expect(coveredQty([...pendingBracket, standalone], 'AAPL')).toBe(0)
    expect(protectionOf(position(5), [...pendingBracket, standalone], terms)).toEqual({ kind: 'unprotected', qty: 5 })
    const filledBracket = [exit('ftp', { type: 'limit', limitPrice: 250, orderClass: 'bracket' }),
      exit('fsl', { phase: 'held', orderClass: 'bracket' })]
    expect(coveredQty([...filledBracket, standalone], 'AAPL')).toBe(5)
    expect(coveredQty([...filledBracket, ...pendingBracket], 'AAPL')).toBe(5)
    expect(protectionOf(position(10), [...filledBracket, ...pendingBracket, standalone], terms))
      .toEqual({ kind: 'partly', covered: 5, qty: 10 })
    expect(coveredQty([{ ...entry, symbol: btc }, ...pendingBracket.slice(1), standalone], 'AAPL')).toBe(5)
    const sizedInDollars = exit('n', { side: 'buy', type: 'market', notional: 500, orderClass: 'bracket' })
    expect(coveredQty([sizedInDollars, ...pendingBracket.slice(1), standalone], 'AAPL')).toBe(5)
  })

  it('counts a partially filled stop\'s remainder, and nothing for a notional or finished order', () => {
    const orders = [exit('p', { qty: 4, filledQty: 1, status: 'partially_filled' }), exit('n', { notional: 500 }),
      exit('f', { status: 'filled' })]
    expect(heldQty(orders, 'AAPL')).toBe(3)
    expect(coveredQty(orders, 'AAPL')).toBe(3)
  })
})

describe('protectionOf', () => {
  it('reports no state without a long position', () => {
    expect(protectionOf({ ...position(-2) }, [], terms)).toBeUndefined()
  })

  it('counts stop coverage only: a take-profit does not protect', () => {
    expect(protectionOf(position(5), [exit('tp', { type: 'limit', limitPrice: 250 })], terms)).toEqual({ kind: 'unprotected', qty: 5 })
    expect(protectionOf(position(5), [exit('s', { qty: 2 })], terms)).toEqual({ kind: 'partly', covered: 2, qty: 5 })
    expect(protectionOf(position(5), [exit('s', { qty: 5 })], terms)).toEqual({ kind: 'protected', covered: 5, qty: 5 })
  })

  it('reads a position next to a pending bracket buy as unprotected, and lets a stop take its shares', () => {
    const pendingBracket = [exit('btp', { type: 'limit', limitPrice: 250, phase: 'held', orderClass: 'bracket' }),
      exit('bsl', { phase: 'held', orderClass: 'bracket' })]
    expect(protectionOf(position(5), pendingBracket, terms)).toEqual({ kind: 'unprotected', qty: 5 })
    expect(codes(checkProtectiveChange(position(5), pendingBracket, bid, { kind: 'add-stop', qty: 5, stopPrice: 221 }, terms)))
      .toEqual([])
    const filledBracket = [exit('btp', { type: 'limit', limitPrice: 250, orderClass: 'bracket' }),
      exit('bsl', { phase: 'held', orderClass: 'bracket' })]
    expect(protectionOf(position(5), filledBracket, terms)).toEqual({ kind: 'protected', covered: 5, qty: 5 })
    expect(codes(checkProtectiveChange(position(5), filledBracket, bid, { kind: 'add-stop', qty: 1, stopPrice: 221 }, terms)))
      .toEqual(['over-covered'])
  })

  it('shows the fractional share a GTC stop cannot cover as a remainder, not as partly protected', () => {
    expect(protectionOf(position(2.38), [exit('s', { qty: 2 })], terms))
      .toEqual({ kind: 'protected', covered: 2, qty: 2.38, remainder: { kind: 'fractional', qty: 0.38 } })
    expect(protectionOf(position(0.38), [], terms))
      .toEqual({ kind: 'unprotected', qty: 0.38, remainder: { kind: 'fractional', qty: 0.38 } })
  })

  it('shows a crypto amount under the broker minimum as a remainder', () => {
    const coins = { ...position(0.0101, btc, 60_000), currentPrice: 62_000 }
    const stop = exit('s', { symbol: btc, type: 'stop_limit', qty: 0.01, limitPrice: 58_000, stopPrice: 58_600 })
    expect(protectionOf(coins, [stop], btcTerms))
      .toEqual({ kind: 'protected', covered: 0.01, qty: 0.0101, remainder: { kind: 'below-minimum', value: 6.2 } })
  })

  it('measures the crypto minimum at the limit price a stop would carry, not at the current price', () => {
    const coins = { ...position(0.0102, btc, 40_000), currentPrice: 50_000 }
    const stop = exit('s', { symbol: btc, type: 'stop_limit', qty: 0.01, limitPrice: 38_000, stopPrice: 38_400 })
    // 0.0002 is worth $10.00 at the current price, but a stop-limit there sells no higher than 49 500: $9.90.
    expect(protectionOf(coins, [stop], btcTerms))
      .toEqual({ kind: 'protected', covered: 0.01, qty: 0.0102, remainder: { kind: 'below-minimum', value: 10 } })
    expect(protectionOf({ ...coins, currentPrice: 50_505.06 }, [stop], btcTerms))
      .toEqual({ kind: 'partly', covered: 0.01, qty: 0.0102 })
  })

  it('reports an uncovered crypto amount at or over the minimum, or with no known minimum, as partly protected', () => {
    const coins = { ...position(0.02, btc, 60_000), currentPrice: 62_000 }
    const stop = exit('s', { symbol: btc, type: 'stop_limit', qty: 0.01, limitPrice: 58_000, stopPrice: 58_600 })
    expect(protectionOf(coins, [stop], btcTerms)).toEqual({ kind: 'partly', covered: 0.01, qty: 0.02 })
    expect(protectionOf({ ...coins, qty: 0.0101 }, [stop], undefined)).toEqual({ kind: 'partly', covered: 0.01, qty: 0.0101 })
    expect(protectionOf({ ...coins, qty: 0.01 }, [stop], btcTerms)).toEqual({ kind: 'protected', covered: 0.01, qty: 0.01 })
  })
})

describe('checkProtectiveChange', () => {
  it('plans a whole-share GTC stop for a stock and a stop-limit at the offset for crypto', () => {
    expect(checkProtectiveChange(position(5), [], bid, { kind: 'add-stop', qty: 5, stopPrice: 221 }, terms)).toEqual({ ok: true, plan: {
      kind: 'submit', order: { symbol: aapl, side: 'sell', qty: 5, type: 'stop', stopPrice: 221, timeInForce: 'gtc' } } })
    const coins = position(0.01, btc, 60_000)
    expect(checkProtectiveChange(coins, [], { bid: 62_830 }, { kind: 'add-stop', qty: 0.01, stopPrice: 61_000 },
      { asset: btcAsset, cryptoStopLimitOffset: 0.01 })).toEqual({ ok: true, plan: { kind: 'submit', order: {
      symbol: btc, side: 'sell', qty: 0.01, type: 'stop_limit', stopPrice: 61_000, limitPrice: 60_390, timeInForce: 'gtc' } } })
  })

  it('rejects, with readable reasons, a buy side, an over-covered quantity, a trigger at or above the bid, a take-profit at '
    + 'or below the bid, a downward move without lower, and an out-of-range crypto offset', () => {
    const buy = exit('b', { side: 'buy', type: 'limit', limitPrice: 200 })
    expect(codes(checkProtectiveChange(position(5), [buy], bid, { kind: 'move-take-profit', orderId: id('b'), limitPrice: 240 }, terms)))
      .toEqual(['buy-side'])
    expect(codes(checkProtectiveChange(position(5), [exit('s', { qty: 4 })], bid, { kind: 'add-stop', qty: 2, stopPrice: 221 }, terms)))
      .toEqual(['over-covered'])
    const crossed = checkProtectiveChange(position(5), [], bid, { kind: 'add-stop', qty: 5, stopPrice: 229.9 }, terms)
    expect(crossed).toEqual({ ok: false, refusals: [{ code: 'stop-crossed', params: { price: 229.9 },
      message: 'Price is now below 229.90 — this would trigger immediately' }] })
    const tp = exit('tp', { type: 'limit', limitPrice: 250 })
    expect(codes(checkProtectiveChange(position(5), [tp], bid, { kind: 'move-take-profit', orderId: id('tp'), limitPrice: 229.9 }, terms)))
      .toEqual(['take-profit-crossed'])
    expect(codes(checkProtectiveChange(position(5), [exit('s', {})], bid, { kind: 'move-stop', orderId: id('s'), stopPrice: 219 }, terms)))
      .toEqual(['stop-lowered'])
    const coins = position(0.01, btc, 60_000)
    expect(codes(checkProtectiveChange(coins, [], { bid: 62_830 }, { kind: 'add-stop', qty: 0.01, stopPrice: 61_000 },
      { asset: btcAsset, cryptoStopLimitOffset: 0.2 }))).toEqual(['offset-range'])
  })

  it('lowers a stop only with the explicit lower flag, and plans an atomic replace', () => {
    expect(checkProtectiveChange(position(5), [exit('s', {})], bid, { kind: 'move-stop', orderId: id('s'), stopPrice: 219, lower: true },
      terms))
      .toEqual({ ok: true, plan: { kind: 'replace', order: exit('s', {}), change: { stopPrice: 219 } } })
  })

  it('refuses a replace while Alpaca cannot change the order, naming why', () => {
    const accepted = checkProtectiveChange(position(5), [exit('s', { phase: 'accepted' })], bid,
      { kind: 'move-stop', orderId: id('s'), stopPrice: 225 }, terms)
    expect(accepted).toMatchObject({ refusals: [{ code: 'market-closed',
      message: 'Waiting for the market to open — Alpaca can\'t change this stop until then' }] })
    for (const phase of ['pending_new', 'pending_cancel', 'pending_replace'] as const) {
      expect(codes(checkProtectiveChange(position(5), [exit('s', { phase })], bid, { kind: 'move-stop', orderId: id('s'), stopPrice: 225 },
        terms))).toEqual(['change-in-progress'])
    }
  })

  it('refuses fractional stock stops, replaces of a fractional or notional order, and crypto under the minimum value', () => {
    expect(codes(checkProtectiveChange(position(2.38), [], bid, { kind: 'add-stop', qty: 2.38, stopPrice: 221 }, terms)))
      .toEqual(['fractional'])
    expect(codes(checkProtectiveChange(position(5), [exit('s', { qty: 0.5, timeInForce: 'day' })], bid,
      { kind: 'move-stop', orderId: id('s'), stopPrice: 225 }, terms))).toEqual(['fractional-replace'])
    expect(codes(checkProtectiveChange(position(5), [exit('s', { notional: 500 })], bid,
      { kind: 'move-stop', orderId: id('s'), stopPrice: 225 }, terms))).toEqual(['notional'])
    expect(codes(checkProtectiveChange(position(0.0001, btc), [], { bid: 62_830 }, { kind: 'add-stop', qty: 0.0001, stopPrice: 61_000 },
      { asset: btcAsset, cryptoStopLimitOffset: 0.01 }))).toEqual(['below-minimum'])
  })

  it('refuses non-finite and non-positive quantities and prices, off-tick prices, and orders it cannot find', () => {
    for (const qty of [0, -1, Number.NaN]) {
      expect(codes(checkProtectiveChange(position(5), [], bid, { kind: 'add-stop', qty, stopPrice: 221 }, terms))).toEqual(['quantity'])
    }
    expect(codes(checkProtectiveChange(position(5), [], bid, { kind: 'add-stop', qty: 5, stopPrice: Number.POSITIVE_INFINITY }, terms)))
      .toEqual(['price'])
    expect(codes(checkProtectiveChange(position(5), [], bid, { kind: 'add-stop', qty: 5, stopPrice: 221.005 }, terms))).toEqual(['tick'])
    expect(codes(checkProtectiveChange(position(5), [], bid, { kind: 'move-stop', orderId: id('x'), stopPrice: 225 }, terms)))
      .toEqual(['not-found'])
    expect(codes(checkProtectiveChange(undefined, [], bid, { kind: 'add-stop', qty: 1, stopPrice: 221 }, terms))).toEqual(['no-position'])
  })

  it('refuses a zero, non-finite, or 100%-or-more trail, and a bad price on a moved stop or take-profit', () => {
    const trailing = exit('t', { type: 'trailing_stop', trail: { kind: 'percent', value: 3 }, stopPrice: 221.4 })
    for (const trail of [{ kind: 'percent', value: 0 }, { kind: 'percent', value: 100 }, { kind: 'price', value: Number.NaN }] as const) {
      expect(codes(checkProtectiveChange(position(5), [], bid, { kind: 'add-trail', qty: 5, trail }, terms))).toEqual(['price'])
      expect(codes(checkProtectiveChange(position(5), [trailing], bid, { kind: 'move-trail', orderId: id('t'), trail }, terms)))
        .toEqual(['price'])
    }
    const tp = exit('tp', { type: 'limit', limitPrice: 250 })
    const offTick = { kind: 'move-take-profit', orderId: id('tp'), limitPrice: 240.001 } as const
    expect(codes(checkProtectiveChange(position(5), [tp], bid, offTick, terms))).toEqual(['tick'])
    expect(codes(checkProtectiveChange(position(5), [exit('s', {})], bid, { kind: 'move-stop', orderId: id('s'), stopPrice: -1 }, terms)))
      .toEqual(['price'])
  })

  it('converts one standalone take-profit into an OCO pair when the stop needs its shares', () => {
    const tp = exit('tp', { type: 'limit', limitPrice: 250 })
    expect(checkProtectiveChange(position(5), [tp], bid, { kind: 'add-stop', qty: 5, stopPrice: 221 }, terms)).toEqual({ ok: true, plan: {
      kind: 'convert', takeProfit: tp,
      order: { symbol: aapl, side: 'sell', qty: 5, type: 'limit', timeInForce: 'gtc', oco: { takeProfit: 250, stopLoss: 221 } } } })
    const partial = exit('tp', { type: 'limit', limitPrice: 250, qty: 3 })
    expect(codes(checkProtectiveChange(position(5), [partial], bid, { kind: 'add-stop', qty: 2, stopPrice: 221 }, terms))).toEqual([])
    expect(codes(checkProtectiveChange(position(5), [partial, exit('s', { qty: 2 })], bid, { kind: 'add-stop', qty: 1, stopPrice: 221 },
      terms))).toEqual(['take-profit-qty'])
    const two = [exit('t1', { type: 'limit', limitPrice: 250, qty: 2 }),
      exit('t2', { type: 'limit', limitPrice: 260, qty: 3 })]
    expect(codes(checkProtectiveChange(position(5), two, bid, { kind: 'add-stop', qty: 5, stopPrice: 221 }, terms)))
      .toEqual(['several-take-profits'])
  })

  it('refuses a stop larger than the free quantity and the take-profit together, and never pairs with an unpriced limit', () => {
    const tp = exit('tp', { type: 'limit', limitPrice: 250, qty: 2 })
    expect(checkProtectiveChange(position(5), [tp, exit('s', { qty: 2 })], bid, { kind: 'add-stop', qty: 4, stopPrice: 221 }, terms))
      .toEqual({ ok: false, refusals: [{ code: 'over-covered', params: { free: 1 },
        message: 'Only 1 AAPL is free besides your take-profit; other open exits hold the rest' }] })
    const unpriced = exit('tp', { type: 'limit' })
    expect(codes(checkProtectiveChange(position(5), [unpriced], bid, { kind: 'add-stop', qty: 5, stopPrice: 221 }, terms)))
      .toEqual(['over-covered'])
  })

  it('refuses a trailing stop that needs a take-profit\'s shares, and trailing stops on crypto', () => {
    const tp = exit('tp', { type: 'limit', limitPrice: 250 })
    expect(checkProtectiveChange(position(5), [tp], bid, { kind: 'add-trail', qty: 5, trail: { kind: 'percent', value: 3 } }, terms))
      .toMatchObject({ refusals: [{ code: 'trailing-take-profit',
        message: 'A trailing stop is a single order at Alpaca and cannot pair with your take-profit; lower its quantity or cancel '
          + 'the take-profit first' }] })
    expect(checkProtectiveChange(position(5), [], bid, { kind: 'add-trail', qty: 5, trail: { kind: 'percent', value: 3 } }, terms))
      .toEqual({ ok: true, plan: { kind: 'submit', order: { symbol: aapl, side: 'sell', qty: 5, type: 'trailing_stop',
        trail: { kind: 'percent', value: 3 }, timeInForce: 'gtc' } } })
    expect(codes(checkProtectiveChange(position(0.01, btc), [], { bid: 62_830 }, { kind: 'add-trail', qty: 0.01,
      trail: { kind: 'percent', value: 3 } }, { asset: btcAsset, cryptoStopLimitOffset: 0.01 }))).toEqual(['trailing-crypto'])
  })

  it('moves a trail and a take-profit by replace, refusing a switch between percent and dollars', () => {
    const trailing = exit('t', { type: 'trailing_stop', trail: { kind: 'percent', value: 3 }, stopPrice: 221.4 })
    expect(checkProtectiveChange(position(5), [trailing], bid,
      { kind: 'move-trail', orderId: id('t'), trail: { kind: 'percent', value: 2 } }, terms))
      .toEqual({ ok: true, plan: { kind: 'replace', order: trailing, change: { trail: { kind: 'percent', value: 2 } } } })
    expect(codes(checkProtectiveChange(position(5), [trailing], bid, { kind: 'move-trail', orderId: id('t'),
      trail: { kind: 'price', value: 5 } }, terms))).toEqual(['trail-kind'])
    const tp = exit('tp', { type: 'limit', limitPrice: 250 })
    expect(checkProtectiveChange(position(5), [tp], bid, { kind: 'move-take-profit', orderId: id('tp'), limitPrice: 240 }, terms))
      .toEqual({ ok: true, plan: { kind: 'replace', order: tp, change: { limitPrice: 240 } } })
    expect(codes(checkProtectiveChange(position(5), [tp], bid, { kind: 'move-stop', orderId: id('tp'), stopPrice: 225 }, terms)))
      .toEqual(['wrong-order'])
  })

  it('checks the crypto minimum against the stop-limit\'s limit price', () => {
    const add = (stopPrice: number): ProtectiveCheck => checkProtectiveChange(position(0.01, btc), [], { bid: 62_830 },
      { kind: 'add-stop', qty: 0.0002, stopPrice }, btcTerms)
    // $10.00 at the 50 000 trigger, $9.90 at its 49 500 limit.
    expect(add(50_000)).toEqual({ ok: false, refusals: [{ code: 'below-minimum',
      message: 'A stop on 0.0002 BTC/USD is worth under Alpaca\'s $10 minimum', params: { qty: 0.0002, minimum: 10 } }] })
    // The limit of a 50 505.06 trigger is 50 000.00: exactly $10.00.
    expect(add(50_505.06)).toMatchObject({ ok: true, plan: { kind: 'submit', order: { stopPrice: 50_505.06, limitPrice: 50_000 } } })
  })

  it('refuses moving an equity stop-limit\'s stop below its limit, where it would trigger and never fill', () => {
    const stopLimit = exit('sl', { type: 'stop_limit', stopPrice: 221, limitPrice: 220 })
    const move = (stopPrice: number): ProtectiveCheck => checkProtectiveChange(position(5), [stopLimit], bid,
      { kind: 'move-stop', orderId: id('sl'), stopPrice, lower: true }, terms)
    expect(move(219)).toEqual({ ok: false, refusals: [{ code: 'stop-below-limit', params: { price: 220 },
      message: 'This stop-limit sells no lower than 220.00; a stop below it would trigger but never fill — cancel it and add a new stop' }] })
    expect(move(220)).toEqual({ ok: true, plan: { kind: 'replace', order: stopLimit, change: { stopPrice: 220 } } })
    expect(move(225)).toEqual({ ok: true, plan: { kind: 'replace', order: stopLimit, change: { stopPrice: 225 } } })
  })

  it('moves a crypto stop-limit with its limit at the offset', () => {
    const stop = exit('s', { symbol: btc, type: 'stop_limit', qty: 0.01, stopPrice: 61_000, limitPrice: 60_390 })
    expect(checkProtectiveChange(position(0.01, btc), [stop], { bid: 62_830 }, { kind: 'move-stop', orderId: id('s'), stopPrice: 62_000 },
      { asset: btcAsset, cryptoStopLimitOffset: 0.01 }))
      .toEqual({ ok: true, plan: { kind: 'replace', order: stop, change: { stopPrice: 62_000, limitPrice: 61_380 } } })
  })
})

describe('price helpers', () => {
  it('rounds the crypto stop-limit down to the tick', () => {
    expect(cryptoStopLimit(61_000, 0.01, 0.01)).toBe(60_390)
    expect(cryptoStopLimit(222.02, 0.01, 0.01)).toBe(219.79)
  })

  it('reports a crypto stop-limit the price fell through as triggered and not filled', () => {
    const stop = exit('s', { symbol: btc, type: 'stop_limit', qty: 0.01, stopPrice: 222.02, limitPrice: 219.8 })
    expect(triggeredUnfilled(stop, 219.5)).toBe(true)
    expect(triggeredUnfilled(stop, 221)).toBe(false)
    expect(triggeredUnfilled({ ...stop, type: 'stop' }, 100)).toBe(false)
  })
})
