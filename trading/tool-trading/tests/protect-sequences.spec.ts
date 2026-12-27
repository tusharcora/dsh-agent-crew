/**
 * The protective sequences that cancel before they place: a standalone take-profit converted into an OCO pair, a crypto
 * stop changed by cancel-then-place with its insufficient-balance retries and the restore of the old stop, a cancel Alpaca
 * has not confirmed (`uncertain`, then the late notice), a retried replace that hits a rejected replacement, and the guard
 * that keeps a retried add from doubling a new stop Alpaca has not confirmed. Only the broker is faked.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type BrokerOrder, type BrokerOrderId, canonicalChange, type ClientOrderId, type PositionSnapshot,
} from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConfigInput } from '../src/config.ts'
import type { ProtectiveNotice } from '../src/types.ts'
import { acceptedOrder } from './fake-venue.ts'
import { bootDesk, type Desk } from './harness.ts'

const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
const btc = { assetClass: 'crypto', ticker: 'BTC/USD' } as const
const id = (value: string): BrokerOrderId => brandString<BrokerOrderId>(value)
let desk: Desk
afterEach(async () => {
  vi.useRealTimers()
  await desk.close()
})

const order = (name: string, fields: Partial<BrokerOrder>): BrokerOrder => ({
  id: id(name), clientOrderId: brandString<ClientOrderId>(`${name}-client`), symbol: aapl, side: 'sell', type: 'limit', timeInForce: 'gtc',
  qty: 5, limitPrice: 250, filledQty: 0, status: 'open', phase: 'working', ...fields,
})
/** A view of an order that left the open list: it has no open-order phase. */
const ended = (view: BrokerOrder, fields: Partial<BrokerOrder>): BrokerOrder => {
  const { phase: _phase, ...rest } = { ...view, ...fields }
  return rest
}
const acknowledge = (): void => {
  desk.venue.afterSubmit = (placed) => { desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: placed } }) }
}
const sharesHeld: PositionSnapshot = { symbol: aapl, qty: 5, qtyAvailable: 0, avgEntryPrice: 215, currentPrice: 230, marketValue: 1150,
  unrealizedPl: 75 }
const coins: PositionSnapshot = { symbol: btc, qty: 0.01, qtyAvailable: 0, avgEntryPrice: 60_000, currentPrice: 62_000, marketValue: 620,
  unrealizedPl: 20 }
const cryptoStop = order('s-1', { symbol: btc, type: 'stop_limit', qty: 0.01, stopPrice: 61_000, limitPrice: 60_390 })
const raise = { kind: 'move', orderId: id('s-1'), change: { stopPrice: 62_000 }, lower: false, briefGap: true } as const
const insufficient = (): VenueError =>
  new VenueError('Alpaca rejected the request: insufficient balance for BTC (requested: 0.01, available: 0)', 'rejected')
const unconfirmed = (): VenueError => new VenueError('Alpaca did not confirm the order; check open orders', 'unknown-outcome')
/** The deterministic client order id of one of a user action's orders. */
const userId = (actionId: string, part: string): string => createHash('sha256').update(`user:${actionId}:${part}`).digest('hex')
/** Boot a desk holding 0.01 BTC/USD under one crypto stop, with crypto replace unsupported. */
async function cryptoDesk(cancelRemoves: boolean, config: Partial<ConfigInput> = {}): Promise<Desk> {
  return bootDesk({ config: { cancelSettleMs: [1], exitRetryMs: [1, 1], ...config }, prepare: (venue) => {
    venue.held = [coins]; venue.open = [cryptoStop]; venue.cryptoReplace = false; venue.cancelRemoves = cancelRemoves
  } })
}
/** Collect `trading/protective-notice` events. */
function notices(): ProtectiveNotice[] {
  const seen: ProtectiveNotice[] = []
  desk.ctx.on('trading/protective-notice', (notice) => { seen.push(notice) })
  return seen
}

describe('protective sequences', () => {
  it('converts a standalone take-profit into one OCO pair: cancel, wait for it to clear, place the pair', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1, 1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
      venue.cancelRemoves = true
    } })
    acknowledge()
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toMatchObject({ kind: 'applied' })
    expect(desk.venue.cancelled).toEqual(['tp-1'])
    expect(desk.venue.submitted[0]).toMatchObject({ side: 'sell', qty: 5, type: 'limit', timeInForce: 'gtc',
      oco: { takeProfit: 250, stopLoss: 221 } })
    const [action] = await desk.executor.userActions()
    expect(action).toMatchObject({ kind: 'stop-add', outcome: 'done', protect: { target: 'stop', qty: 5, to: 221, converted: true } })
    expect(desk.venue.submitted[0]?.clientOrderId).toBe(userId(action?.id ?? '', 'oco'))
  })

  it('reports an unconfirmed take-profit cancel as uncertain, places nothing, then the notice when the cancel applies', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
    } })
    const seen = notices()
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toEqual({ kind: 'uncertain',
      code: 'take-profit-cancel-unconfirmed', orderId: 'tp-1', params: { ticker: 'AAPL' }, message: 'Alpaca has not confirmed the '
        + 'take-profit\'s cancel yet; the stop was not added — if the cancel goes through, AAPL has no take-profit' })
    expect(desk.venue.submitted).toEqual([])
    expect(seen).toEqual([])
    desk.venue.open = []
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: ended(order('tp-1', {}), { status: 'canceled' }) } })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toMatchObject({ kind: 'take-profit-gone', ticker: 'AAPL', orderId: 'tp-1' })
    const actions = await desk.executor.userActions()
    expect(actions.find(action => action.protect?.notice === undefined)).toMatchObject({ kind: 'stop-add', outcome: 'failed',
      orderId: 'tp-1', protect: { target: 'stop', qty: 5, to: 221, converted: true } })
    expect(actions.find(action => action.protect?.notice !== undefined)).toMatchObject({ id: seen[0]?.actionId, kind: 'stop-add',
      outcome: 'failed', orderId: 'tp-1', note: 'Alpaca cancelled the take-profit after all — AAPL has no take-profit; place it again',
      protect: { notice: 'take-profit-gone', converted: true } })
  })

  it('says when the OCO pair was refused after the take-profit was cancelled', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
      venue.cancelRemoves = true
    } })
    desk.venue.respond = () => { throw new VenueError('Alpaca rejected the request: oco not allowed', 'rejected') }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toEqual({ kind: 'refused',
      code: 'take-profit-lost', params: { ticker: 'AAPL' }, message: 'The take-profit was cancelled but Alpaca refused the OCO pair: '
        + 'Alpaca rejected the request: oco not allowed — place the take-profit again' })
  })

  it('reports an OCO pair Alpaca never confirmed after the cancel as uncertain, naming the cancelled take-profit', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1], protectiveAckMs: 1_000 }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
      venue.cancelRemoves = true
    } })
    desk.venue.respond = () => { throw unconfirmed() }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })
    await vi.waitFor(() => { expect(desk.venue.submitted).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'uncertain', code: 'oco-place-unconfirmed', orderId: 'tp-1', params: { ticker: 'AAPL' },
      message: 'The take-profit was cancelled and Alpaca has not confirmed the OCO pair yet — if it was not placed, AAPL has no stop '
        + 'and no take-profit' })
    vi.useRealTimers()
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'stop-add', outcome: 'failed', orderId: 'tp-1',
      protect: { converted: true } }])
  })

  it('reports an OCO pair the stream rejected after the take-profit was cancelled as take-profit-lost', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
      venue.cancelRemoves = true
    } })
    desk.venue.afterSubmit = (placed) => {
      desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 1, order: { ...placed, status: 'rejected' } } })
    }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toEqual({ kind: 'refused',
      code: 'take-profit-lost', params: { ticker: 'AAPL' }, message: 'The take-profit was cancelled but Alpaca refused the OCO pair: '
        + 'Alpaca rejected it — place the take-profit again' })
  })

  it('changes a crypto stop by replace when supported, and by cancel-then-place only with the brief-gap acknowledgement', async () => {
    desk = await cryptoDesk(true)
    acknowledge()
    expect(await desk.executor.protect({ ...raise, briefGap: false })).toMatchObject({ kind: 'refused', code: 'replace-unsupported' })
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
    expect(desk.venue.cancelled).toEqual(['s-1'])
    expect(desk.venue.submitted[0]).toMatchObject({ symbol: btc, side: 'sell', qty: 0.01, type: 'stop_limit', stopPrice: 62_000,
      limitPrice: 61_380, timeInForce: 'gtc' })
    expect(desk.venue.replaced).toEqual([])
    expect((await desk.executor.userActions()).map(action => action.protect)).toEqual([
      { target: 'stop', from: 61_000, to: 62_000 }, { target: 'stop', from: 61_000, to: 62_000, briefGap: true },
    ])
  })

  it('never cancels a crypto take-profit for a brief gap: only a stop-limit is changed by cancel-then-place', async () => {
    const takeProfit = order('tp-1', { symbol: btc, qty: 0.01, limitPrice: 70_000 })
    desk = await cryptoDesk(true)
    desk.venue.open = [takeProfit]
    expect(await desk.executor.protect({ kind: 'move', orderId: id('tp-1'), change: { limitPrice: 71_000 }, lower: false, briefGap: true }))
      .toMatchObject({ kind: 'refused', code: 'replace-unsupported' })
    expect([desk.venue.cancelled, desk.venue.submitted]).toEqual([[], []])
  })

  it('reports an unconfirmed stop cancel as uncertain, places nothing, then the notice when the cancel applies', async () => {
    desk = await cryptoDesk(false)
    const seen = notices()
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'uncertain', code: 'stop-cancel-unconfirmed', orderId: 's-1',
      params: { ticker: 'BTC/USD' }, message: 'Alpaca has not confirmed the old stop\'s cancel yet; the new stop was not placed — if the '
        + 'cancel goes through, BTC/USD is unprotected' })
    expect(desk.venue.submitted).toEqual([])
    expect(seen).toEqual([])
    desk.venue.open = []
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: ended(cryptoStop, { status: 'canceled' }) } })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toMatchObject({ kind: 'stop-gone', ticker: 'BTC/USD', orderId: 's-1' })
    expect((await desk.executor.userActions()).find(action => action.id === seen[0]?.actionId)).toMatchObject({ kind: 'order-move',
      outcome: 'failed', orderId: 's-1', note: 'Alpaca cancelled the old stop after all — BTC/USD is now unprotected',
      protect: { notice: 'stop-gone', briefGap: true } })
  })

  it.each([
    ['unreachable', new VenueError('Alpaca is unreachable: timeout', 'unavailable')],
    ['unconfirmed', new VenueError('Alpaca did not confirm the cancel', 'unknown-outcome')],
  ])('treats a cancel Alpaca left %s as possibly applied: the re-reads decide', async (_name, failure) => {
    desk = await cryptoDesk(false)
    desk.venue.cancelFailure = failure
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-cancel-unconfirmed', orderId: 's-1' })
    expect(desk.venue.submitted).toEqual([])
  })

  it('refuses through a cancel Alpaca refused, places nothing, and watches nothing', async () => {
    desk = await cryptoDesk(false)
    const seen = notices()
    desk.venue.cancelFailure = new VenueError('Alpaca rejected the request: order is not cancelable', 'rejected')
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'venue', params: {},
      message: 'Alpaca rejected the request: order is not cancelable' })
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: ended(cryptoStop, { status: 'canceled' }) } })
    expect(await desk.executor.userActions()).toHaveLength(1)
    expect([desk.venue.submitted, seen]).toEqual([[], []])
  })

  it('counts a failed re-read after the cancel as still listed: uncertain, never placed blind', async () => {
    desk = await cryptoDesk(true)
    const read = desk.venue.openOrders.bind(desk.venue)
    let reads = 0
    desk.venue.openOrders = async () => {
      reads += 1
      if (reads > 1) throw new VenueError('Alpaca is unavailable', 'unavailable')
      return read()
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-cancel-unconfirmed' })
    expect(desk.venue.submitted).toEqual([])
  })

  it('places the new crypto stop after insufficient-balance retries while Alpaca releases the cancelled stop\'s coins', async () => {
    desk = await cryptoDesk(true)
    acknowledge()
    let refusals = 2
    desk.venue.respond = (request) => {
      if (refusals === 0) return acceptedOrder(request)
      refusals -= 1
      throw insufficient()
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
    // One submission and two retries (`exitRetryMs: [1, 1]`), all under the one place id.
    expect(desk.venue.submitted).toHaveLength(3)
    expect(new Set(desk.venue.submitted.map(request => request.clientOrderId)).size).toBe(1)
    expect(desk.venue.submitted[2]).toMatchObject({ stopPrice: 62_000, limitPrice: 61_380 })
  })

  // SAFETY TEST (Plan 6a): implementers may not weaken, delete, or loosen this test.
  it('restores the old stop at its old prices when the new crypto stop is still refused', async () => {
    desk = await cryptoDesk(true)
    desk.venue.respond = (request) => {
      if (request.stopPrice === 62_000) throw insufficient()
      return acceptedOrder(request)
    }
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'stop-restored',
      params: { ticker: 'BTC/USD', price: 61_000 },
      message: 'Alpaca refused the new stop: Alpaca rejected the request: insufficient balance for BTC (requested: 0.01, available: 0) '
        + '— the change was not applied and the old stop at 61000 was placed again' })
    const [action] = await desk.executor.userActions()
    if (action === undefined) throw new Error('no user action')
    const placeId = userId(action.id, 'place')
    const restoreId = userId(action.id, 'restore')
    expect(restoreId).not.toBe(placeId)
    expect(desk.venue.submitted.map(request => request.clientOrderId)).toEqual([placeId, placeId, placeId, restoreId])
    expect(desk.venue.submitted[3]).toEqual({ symbol: btc, side: 'sell', qty: 0.01, type: 'stop_limit', stopPrice: 61_000,
      limitPrice: 60_390, timeInForce: 'gtc', clientOrderId: restoreId })
    expect(action).toMatchObject({ kind: 'order-move', outcome: 'failed',
      protect: { target: 'stop', from: 61_000, to: 62_000, briefGap: true } })
  })

  // SAFETY TEST (Plan 6a): implementers may not weaken, delete, or loosen this test.
  it('reports stop-lost only when the restore is refused too', async () => {
    desk = await cryptoDesk(true)
    desk.venue.respond = () => { throw insufficient() }
    const outcome = await desk.executor.protect(raise)
    expect(outcome).toMatchObject({ kind: 'refused', code: 'stop-lost', params: { ticker: 'BTC/USD' } })
    const message = outcome.kind === 'refused' ? outcome.message : ''
    expect(message).toMatch(/^The old stop was cancelled and Alpaca refused both the new stop \(.+\) and the old one placed again \(.+\)/u)
    expect(message).toMatch(/ — BTC\/USD is unprotected$/u)
    // Three attempts for the new stop, then three for the restore at the old prices.
    expect(desk.venue.submitted.map(request => request.stopPrice)).toEqual([62_000, 62_000, 62_000, 61_000, 61_000, 61_000])
  })

  it('keeps a new crypto stop Alpaca did not confirm as sent: no restore, pending until the stream decides', async () => {
    desk = await cryptoDesk(true)
    desk.venue.respond = (request) => {
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: acceptedOrder(request) } })
      throw unconfirmed()
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted.map(request => request.stopPrice)).toEqual([62_000])
  })

  it.each([
    ['applied', 'open', { kind: 'refused', code: 'stop-restored', params: { ticker: 'BTC/USD', price: 61_000 } }],
    ['rejected', 'rejected', { kind: 'refused', code: 'stop-lost', params: { ticker: 'BTC/USD' }, message: 'The old stop was cancelled '
      + 'and Alpaca refused both the new stop (Alpaca rejected the request: insufficient balance for BTC (requested: 0.01, available: 0)) '
      + 'and the old one placed again (Alpaca rejected it) — BTC/USD is unprotected' }],
  ] as const)('reads a restore Alpaca did not confirm from the stream: %s', async (_name, status, expected) => {
    desk = await cryptoDesk(true)
    desk.venue.respond = (request) => {
      if (request.stopPrice === 62_000) throw insufficient()
      const view = acceptedOrder(request, { status })
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: status === 'open' ? { ...view, phase: 'working' } : view } })
      throw unconfirmed()
    }
    expect(await desk.executor.protect(raise)).toMatchObject(expected)
  })

  it('reports a restore nobody confirmed as uncertain, never as stop-lost', async () => {
    desk = await cryptoDesk(true, { protectiveAckMs: 1_000 })
    desk.venue.respond = (request) => {
      if (request.stopPrice === 62_000) throw insufficient()
      throw unconfirmed()
    }
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'uncertain', code: 'stop-restore-unconfirmed', orderId: 's-1',
      params: { ticker: 'BTC/USD', price: 61_000 }, message: 'Alpaca refused the new stop: Alpaca rejected the request: insufficient '
        + 'balance for BTC (requested: 0.01, available: 0) — the old stop at 61000 was sent again but Alpaca has not confirmed it; if it '
        + 'was not placed, BTC/USD is unprotected' })
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'failed', orderId: 's-1' }])
  })

  it('logs a late-cancel notice a listener failed to take, and keeps its record', async () => {
    desk = await cryptoDesk(false)
    desk.ctx.on('trading/protective-notice', () => { throw new Error('listener failed') })
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain' })
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: ended(cryptoStop, { status: 'canceled' }) } })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('tool-trading: could not report the late cancel of s-1: listener failed')
    })
    expect((await desk.executor.userActions()).map(action => action.protect?.notice)).toEqual([undefined, 'stop-gone'])
  })

  it('stops watching an unconfirmed cancel when the executor is disposed', async () => {
    desk = await cryptoDesk(false)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.cancelled).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toMatchObject({ kind: 'uncertain' })
    expect(vi.getTimerCount()).toBe(1)
    await desk.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restores the old stop when the stream rejects the new one Alpaca had accepted', async () => {
    desk = await cryptoDesk(true)
    desk.venue.afterSubmit = (placed) => {
      if (placed.stopPrice !== 62_000) return
      desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 1, order: { ...placed, status: 'rejected' } } })
    }
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'stop-restored',
      params: { ticker: 'BTC/USD', price: 61_000 },
      message: 'Alpaca refused the new stop: Alpaca rejected it — the change was not applied and the old stop at 61000 was placed again' })
    expect(desk.venue.submitted.map(request => [request.stopPrice, request.qty])).toEqual([[62_000, 0.01], [61_000, 0.01]])
  })

  describe('when the stream rejects the new stop after the position changed', () => {
    /** Reject the new stop on the stream right after Alpaca accepts it, once `change` ran. */
    function rejectAfter(change: () => void): void {
      desk.venue.afterSubmit = (placed) => {
        if (placed.stopPrice !== 62_000) return
        change()
        desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 1, order: { ...placed, status: 'rejected' } } })
      }
    }

    it('places the old stop again only for what is still held and free', async () => {
      desk = await cryptoDesk(true)
      rejectAfter(() => { desk.venue.held = [{ ...coins, qty: 0.004 }] })
      expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'refused', code: 'stop-restored' })
      expect(desk.venue.submitted.map(request => [request.stopPrice, request.qty])).toEqual([[62_000, 0.01], [61_000, 0.004]])
    })

    it('refuses readably and places nothing when nothing is held any more', async () => {
      desk = await cryptoDesk(true)
      rejectAfter(() => { desk.venue.held = [] })
      expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'no-position', params: { ticker: 'BTC/USD' },
        message: 'No BTC/USD is left to protect — the old stop was cancelled, Alpaca refused the new stop (Alpaca rejected it), and '
          + 'nothing was placed again' })
      expect(desk.venue.submitted.map(request => request.stopPrice)).toEqual([62_000])
    })

    it('places the old stop again for the new stop\'s quantity when the re-read fails, and logs it', async () => {
      desk = await cryptoDesk(true)
      const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
      const read = desk.venue.openOrders.bind(desk.venue)
      rejectAfter(() => { desk.venue.openOrders = async () => { throw new VenueError('Alpaca is unavailable', 'unavailable') } })
      expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'refused', code: 'stop-restored' })
      desk.venue.openOrders = read
      expect(desk.venue.submitted.map(request => [request.stopPrice, request.qty])).toEqual([[62_000, 0.01], [61_000, 0.01]])
      expect(warn.mock.calls).toEqual([['tool-trading: could not re-read BTC/USD before placing the old stop again; placing for the '
        + 'quantity of the new stop: Alpaca is unavailable']])
    })
  })

  it('reports a new crypto stop Alpaca never confirmed after the cancel as uncertain, naming the cancelled stop', async () => {
    desk = await cryptoDesk(true, { protectiveAckMs: 1_000 })
    desk.venue.respond = () => { throw unconfirmed() }
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'uncertain', code: 'stop-place-unconfirmed', orderId: 's-1',
      params: { ticker: 'BTC/USD' }, message: 'The old stop was cancelled and Alpaca has not confirmed the new stop yet — if it was not '
        + 'placed, BTC/USD is unprotected' })
    expect(desk.venue.submitted).toHaveLength(1)
  })

  it('places after all when the stream reports the cancel while the last re-read is in flight', async () => {
    desk = await cryptoDesk(false)
    acknowledge()
    const seen = notices()
    const read = desk.venue.openOrders.bind(desk.venue)
    let reads = 0
    desk.venue.openOrders = async () => {
      reads += 1
      const stale = await read()
      if (reads === 2) {
        desk.venue.open = []
        desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: ended(cryptoStop, { status: 'canceled' }) } })
      }
      return stale
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted[0]).toMatchObject({ stopPrice: 62_000, qty: 0.01 })
    expect(seen).toEqual([])
  })

  it.each([
    ['the stream', true], ['a lookup by id', false],
  ])('places nothing when the take-profit filled during its cancel, as %s reports', async (_source, streamed) => {
    desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
    } })
    const filled = ended(order('tp-1', {}), { status: 'filled', filledQty: 5 })
    desk.venue.cancelOrder = async () => {
      desk.venue.open = []
      desk.venue.held = []
      if (streamed) desk.venue.emit({ kind: 'update', update: { event: 'fill', t: 2, order: filled } })
      else desk.venue.known.set(filled.clientOrderId, filled)
    }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toEqual({ kind: 'refused',
      code: 'filled-during-cancel', params: { ticker: 'AAPL' },
      message: 'The take-profit filled before Alpaca cancelled it — no stop was added' })
    expect(desk.venue.submitted).toEqual([])
  })

  it('sizes the OCO pair to what is still held when the take-profit partly filled before its cancel', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
    } })
    acknowledge()
    desk.venue.cancelOrder = async () => {
      desk.venue.open = []
      desk.venue.held = [{ ...sharesHeld, qty: 3 }]
      const partial = ended(order('tp-1', {}), { status: 'canceled', filledQty: 2 })
      desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2, order: partial } })
    }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted[0]).toMatchObject({ qty: 3, oco: { takeProfit: 250, stopLoss: 221 } })
  })

  it('refuses a crypto stop change whose old stop filled during the cancel, and sizes it to the remainder of a partial fill', async () => {
    desk = await cryptoDesk(false)
    acknowledge()
    desk.venue.cancelOrder = async () => {
      desk.venue.open = []
      desk.venue.held = []
      desk.venue.emit({ kind: 'update', update: { event: 'fill', t: 2,
        order: ended(cryptoStop, { status: 'filled', filledQty: 0.01 }) } })
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'refused', code: 'filled-during-cancel',
      message: 'The old stop filled before Alpaca cancelled it — no new stop was placed' })
    desk.venue.held = [coins]
    desk.venue.open = [cryptoStop]
    desk.venue.cancelOrder = async () => {
      desk.venue.open = []
      desk.venue.held = [{ ...coins, qty: 0.004 }]
      desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 3,
        order: ended(cryptoStop, { status: 'canceled', filledQty: 0.006 }) } })
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted.map(request => request.qty)).toEqual([0.004])
  })

  it('refuses when nothing is held after the cancel, and reports an end it cannot read as uncertain', async () => {
    desk = await cryptoDesk(true)
    desk.venue.cancelOrder = async () => { desk.venue.open = []; desk.venue.held = [] }
    desk.venue.orderById = async () => ({ ...ended(cryptoStop, { status: 'canceled' }) })
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'no-position', params: { ticker: 'BTC/USD' },
      message: 'No BTC/USD is left to protect — the old stop was cancelled and nothing was placed' })
    desk.venue.held = [coins]
    desk.venue.open = [cryptoStop]
    desk.venue.cancelOrder = async () => { desk.venue.open = [] }
    desk.venue.orderById = async () => { throw new VenueError('Alpaca is unavailable', 'unavailable') }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-cancel-unconfirmed' })
    desk.venue.open = [cryptoStop]
    desk.venue.orderById = async () => cryptoStop
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-cancel-unconfirmed' })
    expect(desk.venue.submitted).toEqual([])
  })

  describe('when the re-read after an applied cancel fails', () => {
    /**
     * Fail every open-order read after the first `kept` (by default the check's read and the settle re-read).
     * @returns the warnings logged from then on.
     */
    function failReRead(kept = 2): unknown[][] {
      const read = desk.venue.openOrders.bind(desk.venue)
      let reads = 0
      desk.venue.openOrders = async () => {
        reads += 1
        if (reads > kept) throw new VenueError('Alpaca is unavailable', 'unavailable')
        return read()
      }
      const warned: unknown[][] = []
      vi.spyOn(desk.ctx.logger, 'warn').mockImplementation((...args: unknown[]) => { warned.push(args) })
      return warned
    }
    const stopWarning = 'tool-trading: could not re-read BTC/USD after cancelling the old stop; placing for the quantity checked '
      + 'before: Alpaca is unavailable'
    const takeProfitWarning = 'tool-trading: could not re-read AAPL after cancelling the take-profit; placing for the quantity '
      + 'checked before: Alpaca is unavailable'
    async function convertDesk(): Promise<void> {
      desk = await bootDesk({ config: { cancelSettleMs: [1] }, prepare: (venue) => {
        venue.held = [sharesHeld]
        venue.open = [order('tp-1', {})]
        venue.cancelRemoves = true
      } })
    }

    it('places the new crypto stop for the quantity checked before the cancel', async () => {
      desk = await cryptoDesk(true)
      acknowledge()
      const warn = failReRead()
      expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
      expect(desk.venue.submitted[0]).toMatchObject({ qty: 0.01, stopPrice: 62_000, limitPrice: 61_380 })
      expect(warn).toEqual([[stopWarning]])
    })

    it('places the OCO pair for the quantity checked before the cancel', async () => {
      await convertDesk()
      acknowledge()
      const warn = failReRead()
      expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toMatchObject({ kind: 'applied' })
      expect(desk.venue.submitted[0]).toMatchObject({ qty: 5, oco: { takeProfit: 250, stopLoss: 221 } })
      expect(warn).toEqual([[takeProfitWarning]])
    })

    it('restores the old stop, or reports take-profit-lost, when the placement is refused too — never a bare venue refusal', async () => {
      desk = await cryptoDesk(true)
      let warn = failReRead()
      desk.venue.respond = (request) => {
        if (request.stopPrice === 62_000) throw insufficient()
        return acceptedOrder(request)
      }
      expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'refused', code: 'stop-restored',
        params: { ticker: 'BTC/USD', price: 61_000 } })
      expect(desk.venue.submitted.map(request => [request.stopPrice, request.qty])).toEqual([
        [62_000, 0.01], [62_000, 0.01], [62_000, 0.01], [61_000, 0.01],
      ])
      expect(warn).toEqual([[stopWarning]])
      await desk.close()
      await convertDesk()
      warn = failReRead()
      desk.venue.respond = () => { throw new VenueError('Alpaca rejected the request: oco not allowed', 'rejected') }
      expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 })).toMatchObject({ kind: 'refused',
        code: 'take-profit-lost', params: { ticker: 'AAPL' } })
      expect(warn).toEqual([[takeProfitWarning]])
    })

    it('places only what the cancelled order left unfilled', async () => {
      desk = await cryptoDesk(false)
      acknowledge()
      // The stream reports the cancel at once, so no settle re-read happens.
      const warn = failReRead(1)
      desk.venue.cancelOrder = async () => {
        desk.venue.open = []
        desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 2,
          order: ended(cryptoStop, { status: 'canceled', filledQty: 0.006 }) } })
      }
      expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'applied' })
      expect(desk.venue.submitted.map(request => request.qty)).toEqual([0.004])
      expect(warn).toEqual([[stopWarning]])
    })
  })

  it('notices a cancel that applied during a stream gap once the gap is re-read', async () => {
    desk = await cryptoDesk(false)
    const seen = notices()
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-cancel-unconfirmed' })
    const lookup = vi.spyOn(desk.venue, 'orderById')
    const reads = vi.spyOn(desk.venue, 'openOrders')
    // Still listed: nothing is looked up.
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => { expect(reads).toHaveBeenCalledTimes(1) })
    expect(lookup).not.toHaveBeenCalled()
    // Gone, but Alpaca has no record yet.
    desk.venue.open = []
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => { expect(lookup).toHaveBeenCalledTimes(1) })
    await expect(lookup.mock.results[0]?.value).resolves.toBeUndefined()
    expect(seen).toEqual([])
    desk.venue.known.set(cryptoStop.clientOrderId, ended(cryptoStop, { status: 'canceled' }))
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toMatchObject({ kind: 'stop-gone', ticker: 'BTC/USD', orderId: 's-1' })
  })

  it('logs a gap re-read that failed, and re-reads at the end of the watch', async () => {
    desk = await cryptoDesk(false, { cancelWatchMs: 1_000 })
    const seen = notices()
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain' })
    const read = desk.venue.openOrders.bind(desk.venue)
    desk.venue.openOrders = async () => { throw new VenueError('Alpaca is unavailable', 'unavailable') }
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('tool-trading: could not re-read the protective cancels still watched: Alpaca is unavailable')
    })
    desk.venue.openOrders = read
    desk.venue.open = []
    desk.venue.known.set(cryptoStop.clientOrderId, ended(cryptoStop, { status: 'canceled' }))
    await vi.waitFor(() => { expect(seen).toHaveLength(1) }, { timeout: 3_000 })
  })

  it('logs a re-read at the end of the watch that failed', async () => {
    desk = await cryptoDesk(false, { cancelWatchMs: 1_000 })
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain' })
    desk.venue.openOrders = async () => { throw new VenueError('Alpaca is unavailable', 'unavailable') }
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('tool-trading: could not report the late cancel of s-1: Alpaca is unavailable')
    }, { timeout: 3_000 })
  })

  it('a retry that hits a rejected replacement is reported as not applied and re-keys nothing', async () => {
    desk = await bootDesk({ prepare: (venue) => {
      venue.held = [{ symbol: aapl, qty: 2, qtyAvailable: 0, avgEntryPrice: 215, currentPrice: 230, marketValue: 460, unrealizedPl: 30 }]
    } })
    const tp = order('tp-1', { qty: 2 })
    const { limitPrice: _limitPrice, ...stopFields } = order('sl-1', { type: 'stop', stopPrice: 220, qty: 2, phase: 'held' })
    const sl: BrokerOrder = stopFields
    desk.venue.respond = request => acceptedOrder(request, { legs: [tp, sl] })
    const result = await desk.executor.proposeOrder({ order: { symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230,
      timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 } }, rationale: 'Bracket.' },
    { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-r') })
    if (result.kind !== 'pending') throw new Error('expected pending')
    desk.session.append('approval/asked', { id: ApprovalRequestId('a-r'), toolName: 'place_order', callId: ToolCallId('call-r') })
    desk.session.append('approval/decided', { id: ApprovalRequestId('a-r'), outcome: 'allowed-once' })
    await desk.executor.execute(result.proposalId, desk.session.id)
    desk.venue.open = [tp, { ...sl, phase: 'working' }]
    const leg = async (): Promise<unknown> => (await desk.executor.journal()).find(entry => entry.leg === 'stop_loss')
    const before = await leg()
    const move = { kind: 'move', orderId: id('sl-1'), change: { stopPrice: 225 }, lower: false, briefGap: false } as const
    const replaceId = createHash('sha256').update(`sl-1-client:replace:${canonicalChange({ stopPrice: 225 })}`).digest('hex')
    // The PATCH timed out; Alpaca had created the replacement and then rejected it (the old stop filled first, for example).
    desk.venue.replaceFailure = new VenueError('Alpaca did not confirm the replace', 'unknown-outcome')
    const first = desk.executor.protect(move)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    const rejected = ended({ ...sl, id: id('sl-1-r'), clientOrderId: brandString<ClientOrderId>(replaceId), stopPrice: 225,
      replaces: id('sl-1') }, { status: 'rejected' })
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 2, order: rejected } })
    expect(await first).toEqual({ kind: 'refused', code: 'not-applied', message: 'Alpaca rejected the change', params: {} })
    // The retry reuses the deterministic id; the venue's duplicate lookup finds the rejected replacement.
    desk.venue.replaceFailure = new VenueError('Alpaca did not apply the change: the replacement order was rejected', 'rejected')
    expect(await desk.executor.protect(move)).toEqual({ kind: 'refused', code: 'venue', params: {},
      message: 'Alpaca did not apply the change: the replacement order was rejected' })
    expect(desk.venue.replaced.map(entry => entry.clientOrderId)).toEqual([replaceId, replaceId])
    expect(await leg()).toEqual(before)
    expect(before).toMatchObject({ orderId: 'sl-1' })
    expect((await desk.executor.userActions()).map(action => [action.outcome, action.note])).toEqual([
      ['failed', 'Alpaca rejected the change'], ['failed', 'Alpaca did not apply the change: the replacement order was rejected'],
    ])
  })
})

describe('a placement Alpaca never confirmed after the cancel applied', () => {
  /** The view of the latest submitted order with `fields`, as the stream or a lookup reports it. */
  function latest(fields: Partial<BrokerOrder>): BrokerOrder {
    const request = desk.venue.submitted.at(-1)
    if (request === undefined) throw new Error('nothing submitted')
    return ended(acceptedOrder(request), fields)
  }
  /** Run the crypto stop change whose new stop Alpaca never confirms. */
  async function unconfirmedStop(config: Partial<ConfigInput> = {}): Promise<void> {
    desk = await cryptoDesk(true, { protectiveAckMs: 1_000, ...config })
    desk.venue.respond = () => { throw unconfirmed() }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-place-unconfirmed', orderId: 's-1' })
  }
  const unprotected = { kind: 'order-move', outcome: 'failed', orderId: 's-1', ticker: 'BTC/USD',
    note: 'Alpaca rejected the new stop after all — BTC/USD is now unprotected', protect: { notice: 'stop-gone', briefGap: true } }

  it('raises the unprotected notice when the stream later reports the new stop rejected', async () => {
    await unconfirmedStop()
    const seen = notices()
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 2, order: latest({ status: 'rejected' }) } })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toMatchObject({ kind: 'stop-gone', ticker: 'BTC/USD', orderId: 's-1' })
    expect((await desk.executor.userActions()).find(action => action.id === seen[0]?.actionId)).toMatchObject(unprotected)
    expect(JSON.stringify(await desk.executor.userActions())).not.toContain(desk.venue.submitted[0]?.clientOrderId)
  })

  it('ends the watch silently when the new stop goes live, so its later cancel raises nothing', async () => {
    await unconfirmedStop()
    const seen = notices()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: { ...latest({}), phase: 'working' } } })
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 3, order: latest({ status: 'canceled' }) } })
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await desk.executor.reconcile()
    expect(seen).toEqual([])
    expect(await desk.executor.userActions()).toHaveLength(1)
  })

  it('looks the new stop up after a stream gap, and raises the notice when Alpaca reports it canceled', async () => {
    await unconfirmedStop()
    const seen = notices()
    const lookups = vi.spyOn(desk.venue, 'order')
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => { expect(lookups).toHaveBeenCalledTimes(1) })
    expect(seen).toEqual([])
    const view = latest({ status: 'canceled' })
    desk.venue.known.set(view.clientOrderId, view)
    desk.venue.emit({ kind: 'gap', reason: 'the order-update stream reconnected' })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect((await desk.executor.userActions()).find(action => action.id === seen[0]?.actionId)).toMatchObject({
      note: 'Alpaca canceled the new stop after all — BTC/USD is now unprotected' })
  })

  it('looks the new stop up once more when the watch ends', async () => {
    await unconfirmedStop({ cancelWatchMs: 1_000 })
    const seen = notices()
    const view = latest({ status: 'expired' })
    desk.venue.known.set(view.clientOrderId, view)
    await vi.waitFor(() => { expect(seen).toHaveLength(1) }, { timeout: 3_000 })
    expect(seen[0]).toMatchObject({ kind: 'stop-gone', orderId: 's-1' })
  })

  it('raises the take-profit notice when the OCO pair is rejected later', async () => {
    desk = await bootDesk({ config: { cancelSettleMs: [1], protectiveAckMs: 1_000 }, prepare: (venue) => {
      venue.held = [sharesHeld]
      venue.open = [order('tp-1', {})]
      venue.cancelRemoves = true
    } })
    desk.venue.respond = () => { throw unconfirmed() }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 5, stopPrice: 221 }))
      .toMatchObject({ kind: 'uncertain', code: 'oco-place-unconfirmed', orderId: 'tp-1' })
    const seen = notices()
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 2, order: latest({ status: 'rejected' }) } })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect(seen[0]).toMatchObject({ kind: 'take-profit-gone', ticker: 'AAPL', orderId: 'tp-1' })
    expect((await desk.executor.userActions()).find(action => action.id === seen[0]?.actionId)).toMatchObject({ kind: 'stop-add',
      outcome: 'failed', note: 'Alpaca rejected the OCO pair after all — AAPL has no stop and no take-profit; place them again',
      protect: { notice: 'take-profit-gone', converted: true } })
  })

  it('raises the unprotected notice when the old stop placed again is rejected later', async () => {
    desk = await cryptoDesk(true, { protectiveAckMs: 1_000 })
    desk.venue.respond = (request) => {
      if (request.stopPrice === 62_000) throw insufficient()
      throw unconfirmed()
    }
    expect(await desk.executor.protect(raise)).toMatchObject({ kind: 'uncertain', code: 'stop-restore-unconfirmed', orderId: 's-1' })
    const seen = notices()
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 2, order: latest({ status: 'rejected' }) } })
    await vi.waitFor(() => { expect(seen).toHaveLength(1) })
    expect((await desk.executor.userActions()).find(action => action.id === seen[0]?.actionId)).toMatchObject({
      note: 'Alpaca rejected the old stop placed again after all — BTC/USD is now unprotected', protect: { notice: 'stop-gone' } })
  })

  it('logs a late refusal notice a listener failed to take, and keeps its record', async () => {
    await unconfirmedStop()
    desk.ctx.on('trading/protective-notice', () => { throw new Error('listener failed') })
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 2, order: latest({ status: 'rejected' }) } })
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith('tool-trading: could not report the late refusal of an order placed after s-1: listener failed')
    })
    expect((await desk.executor.userActions()).map(action => action.protect?.notice)).toEqual([undefined, 'stop-gone'])
  })

  it('stops watching, and looks nothing up, once the executor is disposed', async () => {
    await unconfirmedStop()
    const lookups = vi.spyOn(desk.venue, 'order')
    vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    await desk.close()
    await new Promise((resolve) => { setTimeout(resolve, 20) })
    expect(lookups).not.toHaveBeenCalled()
  })
})

describe('the guard on a retried add', () => {
  const add = { kind: 'add-stop', symbol: aapl, qty: 1, stopPrice: 221 } as const
  const still = { kind: 'refused', code: 'change-in-progress', params: { ticker: 'AAPL' },
    message: 'Your previous stop on AAPL is still being confirmed — try again in a moment' } as const
  /** Boot a desk holding 2 AAPL whose next stop submission Alpaca does not confirm, with fake timeouts. */
  async function unconfirmedDesk(): Promise<void> {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: (venue) => {
      venue.held = [{ symbol: aapl, qty: 2, qtyAvailable: 2, avgEntryPrice: 215, currentPrice: 230, marketValue: 460, unrealizedPl: 30 }]
    } })
    desk.venue.respond = () => { throw unconfirmed() }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  }
  /** Run an add Alpaca does not confirm through its acknowledgement window. */
  async function pendingAdd(): Promise<void> {
    const sent = desk.venue.submitted.length
    const outcome = desk.executor.protect(add)
    await vi.waitFor(() => { expect(desk.venue.submitted).toHaveLength(sent + 1) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'pending' })
  }
  /** Make Alpaca list the latest submitted stop. */
  function listLatest(): BrokerOrder {
    const request = desk.venue.submitted.at(-1)
    if (request === undefined) throw new Error('nothing submitted')
    const listed = acceptedOrder(request, { phase: 'working' })
    desk.venue.known.set(request.clientOrderId, listed)
    desk.venue.open = [...desk.venue.open, listed]
    return listed
  }

  it('refuses a retry while the first stop is unconfirmed, then proceeds once Alpaca lists it and counts it', async () => {
    await unconfirmedDesk()
    await pendingAdd()
    expect(await desk.executor.protect(add)).toEqual(still)
    expect(desk.venue.submitted).toHaveLength(1)
    listLatest()
    expect(await desk.executor.protect({ ...add, qty: 2 })).toMatchObject({ kind: 'refused', code: 'over-covered' })
    desk.venue.order = async () => { throw new Error('the guard looked the first stop up again') }
    desk.venue.respond = request => acceptedOrder(request)
    acknowledge()
    expect(await desk.executor.protect(add)).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted).toHaveLength(2)
  })

  it('clears on a decisive acknowledgement, and an earlier stop\'s late acknowledgement leaves a later one guarded', async () => {
    await unconfirmedDesk()
    await pendingAdd()
    const first = listLatest()
    desk.venue.open = []
    await pendingAdd()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: first } })
    expect(await desk.executor.protect(add)).toEqual(still)
    const second = listLatest()
    desk.venue.known.delete(second.clientOrderId)
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: second } })
    desk.venue.order = async () => { throw new Error('the guard looked a confirmed stop up') }
    expect(await desk.executor.protect({ ...add, qty: 2 })).toMatchObject({ kind: 'refused', code: 'over-covered' })
  })

  it('forgets an unconfirmed stop after reconcileMs', async () => {
    await unconfirmedDesk()
    await pendingAdd()
    await vi.advanceTimersByTimeAsync(3_600_000)
    desk.venue.order = async () => { throw new Error('the guard looked a forgotten stop up') }
    await pendingAdd()
    expect(desk.venue.submitted).toHaveLength(2)
  })
})
