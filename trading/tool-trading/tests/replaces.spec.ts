import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptedOrder } from './fake-venue.ts'
import { bootDesk, type Desk } from './harness.ts'

const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
let desk: Desk
afterEach(async () => { await desk.close() })

const leg = (id: string, type: 'limit' | 'stop', price: number, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`${id}-client`), symbol: aapl, side: 'sell', type,
  timeInForce: 'gtc', qty: 2, ...type === 'limit' ? { limitPrice: price } : { stopPrice: price }, filledQty: 0, status: 'open',
  phase: 'working', ...extra,
})

async function placeBracket(): Promise<void> {
  const legs = [leg('tp-1', 'limit', 250), leg('sl-1', 'stop', 220, { phase: 'held' })]
  desk.venue.respond = request => acceptedOrder(request, { legs })
  const result = await desk.executor.proposeOrder({
    order: {
      symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230, timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 },
    },
    rationale: 'Bracket test.',
  }, { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-b') })
  if (result.kind !== 'pending') throw new Error(`expected pending, got ${result.kind}`)
  const id = ApprovalRequestId('approval-b')
  desk.session.append('approval/asked', { id, toolName: 'place_order', callId: ToolCallId('call-b') })
  desk.session.append('approval/decided', { id, outcome: 'allowed-once' })
  await desk.executor.execute(result.proposalId, desk.session.id)
}

const successor = leg('sl-2', 'stop', 225, { replaces: brandString<BrokerOrderId>('sl-1') })
const fill = (order: BrokerOrder) => ({ kind: 'update', update: { event: 'fill', t: Date.UTC(2026, 9, 8, 15), fillPrice: 225, fillQty: 2,
  order: { ...order, filledQty: 2, filledAvgPrice: 225, status: 'filled' } } }) as const
const replacedView = (t: number) => ({ kind: 'update', update: { event: 'replaced', t, order: { ...leg('sl-1', 'stop', 220),
  status: 'replaced', replacedBy: brandString<BrokerOrderId>('sl-2') } } }) as const
const stopLeg = async () => (await desk.executor.journal()).find(entry => entry.leg === 'stop_loss')

describe('journal entries across replaces', () => {
  it('folds a successor reported by the stream into its predecessor\'s entry, so its fill reaches the agent once', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit(replacedView(1))
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    desk.venue.emit(fill(successor))
    desk.venue.emit(fill(successor))
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
    await desk.executor.reconcile()
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-2) filled 2 at $225.00; 2 filled in total, order filled.' }])
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'filled', filledQty: 2 })
    expect(desk.events('trading/fill').map(event => [event.data.orderId, event.data.status])).toEqual([['sl-2', 'filled']])
  })

  it('never moves an entry back to the replaced predecessor when the replaced view arrives after the successor', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    desk.venue.emit(replacedView(3))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'submitted' })
  })

  it('journals a replaced order as submitted, never as a raw replaced status', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit(replacedView(1))
    await desk.executor.reconcile()
    const entry = await stopLeg()
    expect(entry).toMatchObject({ orderId: 'sl-1', status: 'submitted' })
    expect(entry?.status).not.toBe('replaced')
  })

  it('keeps the entry on the old leg when the replacement was rejected, so the old leg\'s fill still reaches the agent', async () => {
    desk = await bootDesk()
    await placeBracket()
    for (const status of ['rejected', 'canceled', 'expired'] as const) {
      desk.venue.emit({ kind: 'update', update: { event: status, t: 1, order: { ...successor, status } } })
    }
    const old = leg('sl-1', 'stop', 220)
    desk.venue.emit(fill(old))
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1) filled 2 at $225.00; 2 filled in total, order filled.' }])
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'filled', filledQty: 2 })
  })

  it('ignores a successor of an order the journal does not know', async () => {
    desk = await bootDesk()
    await placeBracket()
    const unknown = { ...successor, replaces: brandString<BrokerOrderId>('user-stop') }
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: unknown } })
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', status: 'submitted' })
  })

  it('never moves an entry back to its predecessor on a stale open view of the predecessor', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    await vi.waitFor(async () => { expect(await stopLeg()).toMatchObject({ orderId: 'sl-2' }) })
    desk.venue.emit({ kind: 'update', update: { event: 'other', t: 3, order: { ...leg('sl-1', 'stop', 220), phase: 'pending_replace' } } })
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'submitted' })
  })

  describe('a predecessor that fills while its replacement is cancelled', () => {
    const canceledSuccessor = { kind: 'update', update: { event: 'canceled', t: 4, order: { ...successor, status: 'canceled' } } } as const
    const sl1Fill = fill(leg('sl-1', 'stop', 220))
    const expectOneFillOnSl1 = async (): Promise<void> => {
      await desk.executor.reconcile()
      expect(desk.injected).toHaveLength(1)
      expect(desk.injected[0]?.content).toEqual([{ type: 'text',
        text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1) filled 2 at $225.00; 2 filled in total, order filled.' }])
      expect(desk.events('trading/fill').map(event => [event.data.orderId, event.data.status])).toEqual([['sl-1', 'filled']])
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'filled', filledQty: 2 })
    }

    it('reports the fill when the predecessor fills before the successor is cancelled', async () => {
      desk = await bootDesk()
      await placeBracket()
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
      desk.venue.emit(sl1Fill)
      desk.venue.emit(canceledSuccessor)
      await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
      await expectOneFillOnSl1()
    })

    it('reports the fill when the successor is cancelled before the predecessor fills', async () => {
      desk = await bootDesk()
      await placeBracket()
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
      const reconciled = vi.spyOn(desk.executor, 'reconcile')
      desk.venue.emit(canceledSuccessor)
      // The old leg may still be working: the entry stays in flight on the successor until reconciliation decides.
      await vi.waitFor(() => { expect(reconciled).toHaveBeenCalled() })
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'submitted' })
      desk.venue.emit(sl1Fill)
      await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
      await expectOneFillOnSl1()
    })
  })

  it('keeps following a live successor when the predecessor partly filled while the replace was pending', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    desk.venue.emit({ kind: 'update', update: { event: 'partial_fill', t: 3, fillPrice: 221, fillQty: 1,
      order: { ...leg('sl-1', 'stop', 220), filledQty: 1, filledAvgPrice: 221, status: 'partially_filled' } } })
    desk.venue.emit(replacedView(4))
    await vi.waitFor(async () => {
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'partially_filled', filledQty: 1 })
    })
    // The successor's filled quantity is assumed cumulative across the replace: it includes the predecessor's 1.
    desk.venue.emit({ kind: 'update', update: { event: 'fill', t: 5, fillPrice: 225, fillQty: 1,
      order: { ...successor, filledQty: 2, filledAvgPrice: 223, status: 'filled' } } })
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(2) })
    await desk.executor.reconcile()
    expect(desk.injected.map(message => message.content)).toEqual([
      [{ type: 'text', text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1) filled 1 at $221.00; '
        + '1 filled in total, order partially filled.' }],
      [{ type: 'text', text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-2) filled 1 at $225.00; '
        + '2 filled in total, order filled.' }],
    ])
    expect(desk.events('trading/fill').map(event => [event.data.orderId, event.data.fillQty, event.data.status]))
      .toEqual([['sl-1', 1, 'partially_filled'], ['sl-2', 1, 'filled']])
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'filled', filledQty: 2 })
  })

  it('journals a live successor\'s cancel after the predecessor partly filled while the replace was pending', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    desk.venue.emit({ kind: 'update', update: { event: 'partial_fill', t: 3, fillPrice: 221, fillQty: 1,
      order: { ...leg('sl-1', 'stop', 220), filledQty: 1, filledAvgPrice: 221, status: 'partially_filled' } } })
    desk.venue.emit(replacedView(4))
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 5, order: { ...successor, filledQty: 1, status: 'canceled' } } })
    await vi.waitFor(async () => { expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'canceled', filledQty: 1 }) })
    expect(desk.events('trading/fill').map(event => [event.data.orderId, event.data.fillQty])).toEqual([['sl-1', 1]])
    expect(desk.injected).toHaveLength(1)
  })

  it('re-keys the order entry, never a cancel proposal that names the same order', async () => {
    desk = await bootDesk()
    // The cancel entry is journaled first, so a lookup by order id that took any entry kind would find it before the leg.
    desk.venue.open = [leg('sl-1', 'stop', 220)]
    const cancel = await desk.executor.proposeCancel({ orderId: brandString<BrokerOrderId>('sl-1'), rationale: 'Drop the stop.' },
      { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-c') })
    if (cancel.kind !== 'pending') throw new Error(`expected pending, got ${cancel.kind}`)
    desk.venue.open = []
    await placeBracket()
    const before = (await desk.executor.journal()).find(entry => entry.proposalId === cancel.proposalId)
    desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: successor } })
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client' })
    expect((await desk.executor.journal()).find(entry => entry.proposalId === cancel.proposalId)).toEqual(before)
    expect(before).toMatchObject({ kind: 'cancel', orderId: 'sl-1' })
  })

  it('finds a successor among open orders when reconciling after a stream gap', async () => {
    desk = await bootDesk()
    await placeBracket()
    desk.venue.open = [leg('tp-1', 'limit', 250), successor]
    desk.venue.known.set(brandString<ClientOrderId>('sl-1-client'), { ...leg('sl-1', 'stop', 220), status: 'replaced',
      replacedBy: brandString<BrokerOrderId>('sl-2') })
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2' })
  })
})
