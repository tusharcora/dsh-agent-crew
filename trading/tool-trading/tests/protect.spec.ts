/**
 * The user's protective changes through the executor: the halt refusal, the check inside the account lock, the atomic
 * replace with its deterministic client order id, the stream acknowledgement and its one-lookup fallback, the user-action
 * record, and the journal following a dragged bracket leg to its fill. Only the broker is faked.
 */
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  type BrokerOrder, type BrokerOrderId, canonicalChange, type ClientOrderId, type PositionSnapshot, type ProposalId,
} from '@deepseek-ai/dsh-experimental-trading'
import { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { createHash } from 'node:crypto'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Journal } from '../src/journal.ts'
import { acceptedOrder } from './fake-venue.ts'
import { bootDesk, type Desk } from './harness.ts'

const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
const btc = { assetClass: 'crypto', ticker: 'BTC/USD' } as const
const id = (value: string): BrokerOrderId => brandString<BrokerOrderId>(value)
let desk: Desk
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await desk.close()
})

const held = (qty = 2, avg = 215): PositionSnapshot[] => [{ symbol: aapl, qty, qtyAvailable: qty, avgEntryPrice: avg, currentPrice: 230,
  marketValue: qty * 230, unrealizedPl: (230 - avg) * qty }]
const stop = (name: string, price: number, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  id: id(name), clientOrderId: brandString<ClientOrderId>(`${name}-client`), symbol: aapl, side: 'sell', type: 'stop', timeInForce: 'gtc',
  qty: 2, stopPrice: price, filledQty: 0, status: 'open', phase: 'working', ...extra,
})
/** A view of an order that left the open list: it has no open-order phase. */
const ended = (order: BrokerOrder, fields: Partial<BrokerOrder>): BrokerOrder => {
  const { phase: _phase, ...rest } = { ...order, ...fields }
  return rest
}
const takeProfit = (name: string, price: number): BrokerOrder => {
  const { stopPrice: _stopPrice, ...rest } = stop(name, 0, { type: 'limit', limitPrice: price })
  return rest
}
/** Acknowledge every successor and new order on the stream as soon as the venue returns it. */
function acknowledge(): void {
  desk.venue.afterReplace = (successor) => { desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: successor } }) }
  desk.venue.afterSubmit = (order) => { desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order } }) }
}
/** Reply to a replace with a successor the stream never acknowledges. */
function silentReplace(): void {
  desk.venue.replaceRespond = (orderId, change, clientOrderId) => ({ ...stop('s-1', 221), ...change, id: id('s-2'), clientOrderId,
    replaces: orderId, phase: 'pending_new' })
}
/** An AAPL position of 2 protected by stop s-1 at 221. */
const holding = (venue: Desk['venue']): void => {
  venue.held = held()
  venue.open = [stop('s-1', 221)]
}
/** The deterministic client order id of {@link raise}. */
const raiseId = createHash('sha256').update(`s-1-client:replace:${canonicalChange({ stopPrice: 226 })}`).digest('hex')
const raise = { kind: 'move', orderId: id('s-1'), change: { stopPrice: 226 }, lower: false, briefGap: false } as const

describe('TradingExecutor.protect', () => {
  it('adds a stop, journals it as the user\'s stop-add, and reports it applied once the stream acknowledges it', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held() } })
    acknowledge()
    const outcome = await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 2, stopPrice: 221 })
    expect(outcome).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted[0]).toMatchObject({ side: 'sell', qty: 2, type: 'stop', stopPrice: 221, timeInForce: 'gtc' })
    expect(desk.venue.submitted[0]?.clientOrderId).toMatch(/^[0-9a-f]{64}$/u)
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'stop-add', source: 'user', ticker: 'AAPL', outcome: 'done',
      protect: { target: 'stop', qty: 2, to: 221 } }])
  })

  it('adds a trailing stop on a stock and records its trail', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held() } })
    acknowledge()
    const trail = { kind: 'percent', value: 3 } as const
    expect(await desk.executor.protect({ kind: 'add-trail', symbol: aapl, qty: 2, trail })).toMatchObject({ kind: 'applied' })
    expect(desk.venue.submitted[0]).toMatchObject({ type: 'trailing_stop', trail, qty: 2 })
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'stop-add', outcome: 'done',
      protect: { target: 'trail', qty: 2, trail } }])
  })

  it('raises a stop by an atomic replace with the deterministic client order id', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    acknowledge()
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'applied', orderId: 's-1-r' })
    const expected = createHash('sha256').update(`s-1-client:replace:${canonicalChange({ stopPrice: 226 })}`).digest('hex')
    expect(desk.venue.replaced).toEqual([{ id: 's-1', change: { stopPrice: 226 }, clientOrderId: expected }])
    expect(desk.venue.cancelled).toEqual([])
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'done', orderId: 's-1-r',
      protect: { target: 'stop', from: 221, to: 226 } }])
  })

  it('moves a take-profit and a trail by replace, keeping the trail\'s kind', async () => {
    const trailing = stop('t-1', 223, { type: 'trailing_stop', trail: { kind: 'percent', value: 3 }, qty: 1 })
    desk = await bootDesk({ prepare: (venue) => {
      venue.held = held()
      venue.open = [{ ...takeProfit('tp-1', 250), qty: 1 }, trailing]
    } })
    acknowledge()
    expect(await desk.executor.protect({ kind: 'move', orderId: id('tp-1'), change: { limitPrice: 255 }, lower: false, briefGap: false }))
      .toEqual({ kind: 'applied', orderId: 'tp-1-r' })
    const narrower = { kind: 'percent', value: 2 } as const
    expect(await desk.executor.protect({ kind: 'move', orderId: id('t-1'), change: { trail: narrower }, lower: false, briefGap: false }))
      .toEqual({ kind: 'applied', orderId: 't-1-r' })
    expect(await desk.executor.protect({ kind: 'move', orderId: id('t-1-r'), change: { trail: { kind: 'price', value: 5 } }, lower: false,
      briefGap: false })).toMatchObject({ kind: 'refused', code: 'trail-kind',
      message: 'Alpaca can\'t switch a trailing stop between percent and dollars; cancel it and add a new one' })
    expect(desk.venue.replaced.map(entry => entry.change)).toEqual([{ limitPrice: 255 }, { trail: narrower }])
    expect((await desk.executor.userActions()).map(action => action.protect)).toEqual([
      { target: 'take-profit', from: 250, to: 255 }, { target: 'trail', trail: narrower },
      { target: 'trail', trail: { kind: 'price', value: 5 } },
    ])
  })

  it('refuses a downward drag, lowers only with the explicit flag, and moves to break-even but never down to it', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(2, 215); venue.open = [stop('s-1', 221)] } })
    acknowledge()
    expect(await desk.executor.protect({ kind: 'move', orderId: id('s-1'), change: { stopPrice: 219 }, lower: false, briefGap: false }))
      .toMatchObject({ kind: 'refused', code: 'stop-lowered' })
    expect(await desk.executor.protect({ kind: 'break-even', orderId: id('s-1') })).toEqual({ kind: 'refused', code: 'stop-lowered',
      message: 'Your stop is already at or above break-even', params: { price: 221 } })
    expect(await desk.executor.protect({ kind: 'move', orderId: id('s-1'), change: { stopPrice: 214 }, lower: true, briefGap: false }))
      .toMatchObject({ kind: 'applied' })
    expect(await desk.executor.protect({ kind: 'break-even', orderId: id('s-1-r') })).toMatchObject({ kind: 'applied' })
    expect(desk.venue.replaced.map(entry => entry.change)).toEqual([{ stopPrice: 214 }, { stopPrice: 215 }])
    expect((await desk.executor.userActions()).map(action => action.protect)).toEqual([
      { target: 'stop', from: 221, to: 219 }, undefined, { target: 'stop', from: 221, to: 214 }, { target: 'stop', from: 214, to: 215 },
    ])
  })

  it('refuses break-even without a position or on an order that is not a stop, and a change to an order no longer open', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.open = [stop('s-1', 221), takeProfit('tp-1', 250)] } })
    expect(await desk.executor.protect({ kind: 'break-even', orderId: id('s-1') }))
      .toEqual({ kind: 'refused', code: 'no-position', message: 'You hold no long position in AAPL', params: { ticker: 'AAPL' } })
    desk.venue.held = held()
    expect(await desk.executor.protect({ kind: 'break-even', orderId: id('tp-1') })).toMatchObject({ kind: 'refused', code: 'wrong-order' })
    expect(await desk.executor.protect({ ...raise, orderId: id('gone') }))
      .toEqual({ kind: 'refused', code: 'not-found', message: 'This order is no longer open', params: {} })
    expect(desk.venue.replaced).toEqual([])
    expect((await desk.executor.userActions()).map(action => [action.kind, action.ticker, action.outcome]))
      .toEqual([['order-move', 'AAPL', 'failed'], ['order-move', 'AAPL', 'failed'], ['order-move', undefined, 'failed']])
  })

  it('refuses every change while halted with the existing reason and sends nothing', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    desk.venue.current = 'halted'
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'halted', message: 'trading is halted', params: {} })
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 2, stopPrice: 221 })).toMatchObject({ code: 'halted' })
    expect([desk.venue.submitted, desk.venue.replaced]).toEqual([[], []])
    expect((await desk.executor.userActions()).map(action => action.outcome)).toEqual(['failed', 'failed'])
  })

  it('reports a change the stream has not confirmed in time as pending after one lookup', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: holding })
    silentReplace()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect(raise)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'pending', orderId: 's-2' })
    vi.useRealTimers()
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'done', orderId: 's-2',
      note: 'Alpaca has not confirmed the change yet' }])
  })

  it('confirms by the one lookup when the stream stays silent, and stays pending when the lookup fails or finds nothing', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: holding })
    silentReplace()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const confirmed = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    const [successor] = desk.venue.open.filter(order => order.id === id('s-2'))
    if (successor === undefined) throw new Error('no successor')
    desk.venue.known.set(successor.clientOrderId, { ...successor, phase: 'working' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await confirmed).toEqual({ kind: 'applied', orderId: 's-2' })
    desk.venue.open = [stop('s-1', 221)]
    desk.venue.order = async () => { throw new VenueError('Alpaca is unavailable', 'unavailable') }
    const unread = desk.executor.protect({ ...raise, change: { stopPrice: 227 } })
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(2) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await unread).toEqual({ kind: 'pending', orderId: 's-2' })
    desk.venue.open = [stop('s-1', 221)]
    desk.venue.order = async () => undefined
    const unseen = desk.executor.protect({ ...raise, change: { stopPrice: 228 } })
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(3) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await unseen).toEqual({ kind: 'pending', orderId: 's-2' })
  })

  it('reports a rejected replacement from the stream as not applied and re-keys nothing', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    desk.venue.afterReplace = (successor) => {
      const order = ended(successor, { status: 'rejected' })
      desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 1, order } })
    }
    expect(await desk.executor.protect(raise))
      .toEqual({ kind: 'refused', code: 'not-applied', message: 'Alpaca rejected the change', params: {} })
    expect(await desk.executor.userActions()).toMatchObject([{ outcome: 'failed', note: 'Alpaca rejected the change', orderId: 's-1-r' }])
  })

  it('a dragged bracket leg that later fills reaches the proposing agent, the journal, and Today\'s trades', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held() } })
    const tp = takeProfit('tp-1', 250)
    const sl = stop('sl-1', 220, { phase: 'held' })
    desk.venue.respond = request => acceptedOrder(request, { legs: [tp, sl] })
    const result = await desk.executor.proposeOrder({ order: { symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230,
      timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 } }, rationale: 'Bracket.' },
    { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-b') })
    if (result.kind !== 'pending') throw new Error('expected pending')
    desk.session.append('approval/asked', { id: ApprovalRequestId('a-b'), toolName: 'place_order', callId: ToolCallId('call-b') })
    desk.session.append('approval/decided', { id: ApprovalRequestId('a-b'), outcome: 'allowed-once' })
    await desk.executor.execute(result.proposalId, desk.session.id)
    desk.venue.open = [tp, sl]
    acknowledge()
    const moved = await desk.executor.protect({ ...raise, orderId: id('sl-1'), change: { stopPrice: 225 } })
    expect(moved).toEqual({ kind: 'applied', orderId: 'sl-1-r' })
    const successor = desk.venue.open.find(order => order.id === id('sl-1-r'))
    if (successor === undefined) throw new Error('no successor')
    desk.venue.emit({ kind: 'update', update: { event: 'fill', t: Date.UTC(2026, 9, 8, 15), fillPrice: 225, fillQty: 2,
      order: ended(successor, { filledQty: 2, filledAvgPrice: 225, status: 'filled' }) } })
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1-r) filled 2 at $225.00; 2 filled in total, order filled.' }])
    const trades = await desk.executor.journal()
    expect(trades.find(entry => entry.leg === 'stop_loss')).toMatchObject({ orderId: 'sl-1-r', status: 'filled', filledQty: 2 })
    expect(desk.events('trading/fill').map(event => event.data.orderId)).toEqual(['sl-1-r'])
  })

  it('re-keys a dragged bracket leg from the lookup when the stream missed the replace', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: (venue) => { venue.held = held() } })
    const tp = takeProfit('tp-1', 250)
    const sl = stop('sl-1', 220, { phase: 'held' })
    desk.venue.respond = request => acceptedOrder(request, { legs: [tp, sl] })
    const result = await desk.executor.proposeOrder({ order: { symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230,
      timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 } }, rationale: 'Bracket.' },
    { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-c') })
    if (result.kind !== 'pending') throw new Error('expected pending')
    desk.session.append('approval/asked', { id: ApprovalRequestId('a-c'), toolName: 'place_order', callId: ToolCallId('call-c') })
    desk.session.append('approval/decided', { id: ApprovalRequestId('a-c'), outcome: 'allowed-once' })
    await desk.executor.execute(result.proposalId, desk.session.id)
    desk.venue.open = [tp, sl]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const moved = desk.executor.protect({ kind: 'move', orderId: id('sl-1'), change: { stopPrice: 225 }, lower: false, briefGap: false })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await moved).toEqual({ kind: 'applied', orderId: 'sl-1-r' })
    vi.useRealTimers()
    expect((await desk.executor.journal()).find(entry => entry.leg === 'stop_loss')).toMatchObject({ orderId: 'sl-1-r' })
  })

  it('refuses through the venue\'s own refusal with its readable message', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    desk.venue.replaceFailure = new VenueError('Alpaca rejected the request: order is not replaceable', 'rejected')
    expect(await desk.executor.protect(raise))
      .toEqual({ kind: 'refused', code: 'venue', message: 'Alpaca rejected the request: order is not replaceable', params: {} })
    desk.venue.open = []
    desk.venue.respond = () => { throw new VenueError('Alpaca rejected the request: insufficient qty', 'rejected') }
    expect(await desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 2, stopPrice: 221 }))
      .toEqual({ kind: 'refused', code: 'venue', message: 'Alpaca rejected the request: insufficient qty', params: {} })
    expect((await desk.executor.userActions()).map(action => [action.ticker, action.note])).toEqual([
      ['AAPL', 'Alpaca rejected the request: order is not replaceable'], ['AAPL', 'Alpaca rejected the request: insufficient qty'],
    ])
  })

  it('refuses with the venue\'s reason when reading the account fails', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    desk.venue.keysMissing = true
    expect(await desk.executor.protect(raise)).toEqual({ kind: 'refused', code: 'venue', params: {},
      message: 'Alpaca keys not configured — add them in Settings → Trading' })
    desk.venue.keysMissing = false
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'failed' }])
  })

  it('never names a client order id in an outcome or a user action, whatever the venue error says', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    const replaceId = createHash('sha256').update(`s-1-client:replace:${canonicalChange({ stopPrice: 226 })}`).digest('hex')
    desk.venue.replaceFailure = new VenueError(`Alpaca rejected the request: client_order_id ${replaceId} is invalid`, 'rejected')
    const rejected = await desk.executor.protect(raise)
    expect(rejected).toEqual({ kind: 'refused', code: 'venue', params: {},
      message: 'Alpaca rejected the request: client_order_id (client order id) is invalid' })
    expect(JSON.stringify([rejected, await desk.executor.userActions()])).not.toContain(replaceId)
  })

  it('keeps a replace Alpaca did not confirm as sent, applied once the stream reports its successor', async () => {
    desk = await bootDesk({ prepare: holding })
    desk.venue.replaceFailure = new VenueError(`Alpaca did not confirm order ${raiseId}; check open orders before proposing again`,
      'unknown-outcome')
    const outcome = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    const successor: BrokerOrder = { ...stop('s-1', 226), id: id('s-1-r'), clientOrderId: brandString<ClientOrderId>(raiseId),
      replaces: id('s-1') }
    desk.venue.emit({ kind: 'update', update: { event: 'replaced', t: 1, order: successor } })
    expect(await outcome).toEqual({ kind: 'applied', orderId: 's-1-r' })
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'done', orderId: 's-1-r' }])
  })

  it('reports a replace Alpaca did not confirm and nobody reported as pending on the replaced order, journaled not failed', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: holding })
    desk.venue.replaceFailure = new VenueError(`Alpaca did not confirm order ${raiseId}; check open orders before proposing again`,
      'unknown-outcome')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'pending', orderId: 's-1' })
    vi.useRealTimers()
    const actions = await desk.executor.userActions()
    expect(actions).toEqual([expect.objectContaining({ kind: 'order-move', outcome: 'done', orderId: 's-1',
      note: 'Alpaca has not confirmed the change yet' })])
    expect(JSON.stringify(actions)).not.toContain(raiseId)
  })

  it('reports a new stop Alpaca did not confirm and nobody reported as pending with no order, journaled not failed', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: (venue) => { venue.held = held() } })
    desk.venue.respond = (request) => {
      throw new VenueError(`Alpaca accepted order ${request.clientOrderId} but it could not be read back`, 'unknown-outcome')
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 2, stopPrice: 221 })
    await vi.waitFor(() => { expect(desk.venue.submitted).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'pending' })
    vi.useRealTimers()
    const actions = await desk.executor.userActions()
    expect(actions).toEqual([expect.objectContaining({ kind: 'stop-add', ticker: 'AAPL', outcome: 'done',
      note: 'Alpaca has not confirmed the change yet' })])
    expect(actions[0]?.orderId).toBeUndefined()
    expect(JSON.stringify(actions)).not.toContain(desk.venue.submitted[0]?.clientOrderId)
  })

  it('refuses a crypto stop change Alpaca cannot replace without the brief-gap acknowledgement', async () => {
    const position: PositionSnapshot = { symbol: btc, qty: 0.5, qtyAvailable: 0.5, avgEntryPrice: 60_000, currentPrice: 62_830,
      marketValue: 31_415, unrealizedPl: 1_415 }
    const cryptoStop = stop('c-1', 61_000, { symbol: btc, type: 'stop_limit', limitPrice: 60_390, qty: 0.5 })
    desk = await bootDesk({ prepare: (venue) => { venue.held = [position]; venue.open = [cryptoStop]; venue.cryptoReplace = false } })
    const move = { kind: 'move', orderId: id('c-1'), change: { stopPrice: 61_500 }, lower: false } as const
    expect(await desk.executor.protect({ ...move, briefGap: false })).toEqual({ kind: 'refused', code: 'replace-unsupported', params: {},
      message: 'Alpaca can\'t change a crypto stop in place; use Edit stop… to replace it (briefly unprotected)' })
    expect([desk.venue.replaced, desk.venue.cancelled, desk.venue.submitted]).toEqual([[], [], []])
  })

  it('ends a pending acknowledgement wait when the executor is disposed', async () => {
    desk = await bootDesk({ prepare: (venue) => { venue.held = held(); venue.open = [stop('s-1', 221)] } })
    silentReplace()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    expect(vi.getTimerCount()).toBe(1)
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    await desk.close()
    expect(vi.getTimerCount()).toBe(0)
    await expect(outcome).resolves.toEqual({ kind: 'pending', orderId: 's-2' })
    expect(warn).toHaveBeenCalledWith('tool-trading: could not record a protective change '
      + '{"kind":"order-move","ticker":"AAPL","orderId":"s-2","outcome":"done"}: domain \'trading_journal\' is closed')
  })

  describe('the account lock', () => {
    /** Propose and approve an agent buy of 1 AAPL. */
    async function approvedBuy(call: string): Promise<ProposalId> {
      const result = await desk.executor.proposeOrder({ order: { symbol: aapl, side: 'buy', qty: 1, type: 'limit', limitPrice: 230,
        timeInForce: 'day' }, rationale: 'Add one.' }, { session: desk.session, source: 'dsh-agent', callId: ToolCallId(call) })
      if (result.kind !== 'pending') throw new Error(`expected pending, got ${result.kind}`)
      desk.session.append('approval/asked', { id: ApprovalRequestId(`a-${call}`), toolName: 'place_order', callId: ToolCallId(call) })
      desk.session.append('approval/decided', { id: ApprovalRequestId(`a-${call}`), outcome: 'allowed-once' })
      return result.proposalId
    }
    /** Hold the next agent submission at the venue until the returned release runs; `reached` is set once it is held. */
    function holdSubmission(): { readonly reached: () => boolean; readonly release: () => void } {
      const held = Promise.withResolvers<undefined>()
      const submit = desk.venue.submitOrder.bind(desk.venue)
      let reached = false
      desk.venue.submitOrder = async (request) => {
        reached = true
        await held.promise
        return submit(request)
      }
      return { reached: () => reached, release: () => { held.resolve(undefined) } }
    }
    const settled = async (): Promise<void> => { await new Promise((resolve) => { setTimeout(resolve, 20) }) }

    it('runs a protective change only after an agent submission holding the lock releases it', async () => {
      desk = await bootDesk({ prepare: holding })
      acknowledge()
      const proposalId = await approvedBuy('call-l1')
      const hold = holdSubmission()
      const submitted = desk.executor.execute(proposalId, desk.session.id)
      // The agent's submission is at the venue, inside the account lock.
      await vi.waitFor(() => { expect(hold.reached()).toBe(true) })
      const reads = vi.spyOn(desk.venue, 'positions')
      const outcome = desk.executor.protect(raise)
      await settled()
      expect([reads.mock.calls.length, desk.venue.replaced.length]).toEqual([0, 0])
      hold.release()
      await submitted
      expect(await outcome).toEqual({ kind: 'applied', orderId: 's-1-r' })
      expect(desk.venue.replaced).toHaveLength(1)
    })

    it('lets an agent submission run while a protective change waits for its acknowledgement', async () => {
      desk = await bootDesk({ config: { protectiveAckMs: 60_000 }, prepare: holding })
      silentReplace()
      let done = false
      const outcome = desk.executor.protect(raise).finally(() => { done = true })
      await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
      const report = await desk.executor.execute(await approvedBuy('call-l2'), desk.session.id)
      expect(report).toMatchObject({ side: 'buy', qty: 1 })
      expect(done).toBe(false)
      const [successor] = desk.venue.open.filter(order => order.id === id('s-2'))
      if (successor === undefined) throw new Error('no successor')
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 1, order: { ...successor, phase: 'working' } } })
      expect(await outcome).toEqual({ kind: 'applied', orderId: 's-2' })
    })

    it('runs a section passed to withLock only after an in-flight protective change releases the lock', async () => {
      desk = await bootDesk({ prepare: holding })
      acknowledge()
      const held = Promise.withResolvers<undefined>()
      const replace = desk.venue.replaceOrder.bind(desk.venue)
      desk.venue.replaceOrder = async (...args) => {
        await held.promise
        return replace(...args)
      }
      const order: string[] = []
      const outcome = desk.executor.protect(raise).then((result) => { order.push('protect'); return result })
      await settled()
      const section = desk.executor.withLock(async () => { order.push(`section after ${desk.venue.replaced.length} replace`) })
      await settled()
      expect(order).toEqual([])
      held.resolve(undefined)
      await Promise.all([outcome, section])
      expect(order[0]).toBe('section after 1 replace')
      expect(await outcome).toMatchObject({ kind: 'applied' })
    })
  })

  it('still reports a replace Alpaca applied when the journal cannot follow it, and logs which change', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: holding })
    desk.venue.replaceRespond = (orderId, change, clientOrderId) => ({ ...stop('s-1', 221), ...change, id: id('s-2'), clientOrderId,
      replaces: orderId })
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    vi.spyOn(Journal.prototype, 'byClientOrderId').mockImplementation(() => { throw new Error('domain \'trading_journal\' is closed') })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect(raise)
    await vi.waitFor(() => { expect(desk.venue.replaced).toHaveLength(1) })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await outcome).toEqual({ kind: 'applied', orderId: 's-2' })
    vi.useRealTimers()
    expect(warn.mock.calls).toEqual([['tool-trading: could not follow a protective change in the journal '
      + '{"kind":"order-move","ticker":"AAPL","orderId":"s-2"}: domain \'trading_journal\' is closed']])
    expect(await desk.executor.userActions()).toMatchObject([{ kind: 'order-move', outcome: 'done', orderId: 's-2' }])
  })

  it('leaves no wait holding shutdown when a new stop Alpaca did not confirm concludes after the executor stopped', async () => {
    desk = await bootDesk({ config: { protectiveAckMs: 1_000 }, prepare: (venue) => { venue.held = held() } })
    desk.venue.respond = (request) => {
      throw new VenueError(`Alpaca accepted order ${request.clientOrderId} but it could not be read back`, 'unknown-outcome')
    }
    vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const outcome = desk.executor.protect({ kind: 'add-stop', symbol: aapl, qty: 2, stopPrice: 221 })
    await vi.waitFor(() => { expect(desk.venue.submitted).toHaveLength(1) })
    await desk.close()
    expect(await outcome).toEqual({ kind: 'pending' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('serves the live protection terms the panel reads', async () => {
    desk = await bootDesk({ config: { cryptoStopLimitOffset: 0.02 } })
    expect(desk.executor.protectionTerms()).toEqual({ stopStartDistance: 0.03, cryptoStopLimitOffset: 0.02 })
  })
})
