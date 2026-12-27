/**
 * Reconciliation across replaces the order stream never showed (a stream gap, a desk restart, or a replace made in the
 * broker's dashboard): the entry follows the venue's replace chain by broker order id, or goes back to the order a
 * replacement never took effect for, and each fill reaches the proposing agent once.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acceptedOrder, type FakeVenue } from './fake-venue.ts'
import { bootDesk, type Desk } from './harness.ts'

const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
let desk: Desk
afterEach(async () => { await desk.close() })

const oid = (id: string): BrokerOrderId => brandString<BrokerOrderId>(id)
const stop = (id: string, extra: Partial<BrokerOrder> = {}): BrokerOrder => ({
  id: oid(id), clientOrderId: brandString<ClientOrderId>(`${id}-client`), symbol: aapl, side: 'sell', type: 'stop',
  timeInForce: 'gtc', qty: 2, stopPrice: 220, filledQty: 0, status: 'open', phase: 'working', ...extra,
})
const takeProfit: BrokerOrder = { ...stop('tp-1'), type: 'limit', limitPrice: 250 }
const filled = (id: string, extra: Partial<BrokerOrder> = {}): BrokerOrder =>
  stop(id, { filledQty: 2, filledAvgPrice: 225, status: 'filled', ...extra })
const replacedBy = (id: string, successor: string, extra: Partial<BrokerOrder> = {}): BrokerOrder =>
  stop(id, { status: 'replaced', replacedBy: oid(successor), ...extra })

async function placeBracket(): Promise<void> {
  const legs = [takeProfit, stop('sl-1', { phase: 'held' })]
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

/** The broker's state after a gap: only the take-profit is still open; every other order is known by its client id. */
function venueHolds(venue: FakeVenue, ...orders: BrokerOrder[]): void {
  venue.open = [takeProfit]
  for (const order of orders) venue.known.set(order.clientOrderId, order)
}

const stopLeg = async () => (await desk.executor.journal()).find(entry => entry.leg === 'stop_loss')
const fills = () => desk.events('trading/fill').map(event => [event.data.orderId, event.data.fillQty, event.data.status])
const filledText = (id: string) => [{ type: 'text',
  text: `Order update: the stop-loss exit of your AAPL bracket (order ${id}) filled 2 at $225.00; 2 filled in total, order filled.` }]

/** Re-key the stop-loss entry onto a live sl-2 through the stream, as a desk replace does. */
async function streamReplace(): Promise<void> {
  desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: stop('sl-2', { stopPrice: 225, replaces: oid('sl-1') }) } })
  await vi.waitFor(async () => { expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client' }) })
}

describe('reconciling replaces the stream never showed', () => {
  it('G1: follows a replace to its filled successor and reports the fill once', async () => {
    desk = await bootDesk()
    await placeBracket()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), filled('sl-2', { replaces: oid('sl-1') }))
    await desk.executor.reconcile()
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'filled', filledQty: 2 })
    expect(fills()).toEqual([['sl-2', 2, 'filled']])
    expect(desk.injected.map(message => message.content)).toEqual([filledText('sl-2')])
  })

  it('G2: follows a replace to a successor that was cancelled unfilled', async () => {
    desk = await bootDesk()
    await placeBracket()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'canceled', filledQty: 0 })
    expect(fills()).toEqual([])
    expect(desk.injected).toEqual([])
  })

  it('G3: follows a chain of two replaces to the last order', async () => {
    desk = await bootDesk()
    await placeBracket()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), replacedBy('sl-2', 'sl-3', { replaces: oid('sl-1') }),
      filled('sl-3', { replaces: oid('sl-2') }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-3', clientOrderId: 'sl-3-client', status: 'filled', filledQty: 2 })
    expect(fills()).toEqual([['sl-3', 2, 'filled']])
  })

  it('G4: goes back to a predecessor that filled after its replacement ended unapplied', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, filled('sl-1'), stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' }))
    await desk.executor.reconcile()
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'filled', filledQty: 2 })
    expect(fills()).toEqual([['sl-1', 2, 'filled']])
    expect(desk.injected.map(message => message.content)).toEqual([filledText('sl-1')])
  })

  it('goes back to a predecessor that is still live after its replacement was rejected', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, stop('sl-1'), stop('sl-2', { replaces: oid('sl-1'), status: 'rejected' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'submitted', filledQty: 0 })
  })

  it('records an unapplied end when the predecessor neither filled nor is live', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, stop('sl-1', { status: 'canceled' }), stop('sl-2', { replaces: oid('sl-1'), status: 'expired' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', clientOrderId: 'sl-2-client', status: 'expired', filledQty: 0 })
  })

  it('records an unapplied end when the broker has no record of the predecessor', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'canceled' })
  })

  it('never goes back to a predecessor its replacement superseded, nor past a successor with fills of its own', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    // sl-1 partly filled, then the replace applied; sl-2's cumulative fill carries that 1 and it was cancelled.
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2', { filledQty: 1, filledAvgPrice: 221 }),
      stop('sl-2', { replaces: oid('sl-1'), status: 'canceled', filledQty: 1, filledAvgPrice: 221 }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'canceled', filledQty: 1 })
    expect(fills()).toEqual([['sl-2', 1, 'canceled']])
  })

  it('never goes back to a replaced predecessor that reports fill progress its cancelled successor lacks', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2', { filledQty: 1, filledAvgPrice: 221 }),
      stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'canceled', filledQty: 0 })
  })

  it('G5: resolves a missed predecessor fill after a restart, when the index knows only the successor', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-tool-trading-restart-'))
    try {
      desk = await bootDesk({ root })
      await placeBracket()
      await streamReplace()
      await desk.close()
      desk = await bootDesk({ root,
        prepare: (venue) => { venueHolds(venue, filled('sl-1'), stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' })) } })
      await vi.waitFor(async () => {
        expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'filled', filledQty: 2 })
      })
      await desk.executor.reconcile()
      expect(fills()).toEqual([['sl-1', 2, 'filled']])
      expect(desk.injected.map(message => message.content)).toEqual([filledText('sl-1')])
    } finally {
      await desk.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('G6: stops at a cycle or a missing hop, leaving the entry in flight', async () => {
    desk = await bootDesk()
    await placeBracket()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), replacedBy('sl-2', 'sl-1'))
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    const lookups = vi.spyOn(desk.venue, 'orderById')
    await expect(desk.executor.reconcile()).resolves.toBeUndefined()
    expect(lookups).toHaveBeenCalledTimes(1)
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'submitted' })
    desk.venue.known.delete('sl-2-client')
    await expect(desk.executor.reconcile()).resolves.toBeUndefined()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'submitted' })
    desk.venue.known.set('sl-1-client', stop('sl-1', { status: 'replaced' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', status: 'submitted' })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('warns once per entry whose replace chain cannot be followed, not on every pass', async () => {
    desk = await bootDesk()
    await placeBracket()
    const warn = vi.spyOn(desk.ctx.logger, 'warn').mockImplementation(() => {})
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'))
    await desk.executor.reconcile()
    await desk.executor.reconcile()
    desk.venue.known.set('sl-1-client', stop('sl-1', { status: 'replaced' }))
    await desk.executor.reconcile()
    const entry = await stopLeg()
    expect(warn.mock.calls).toEqual([[`tool-trading: could not follow the replaces of ${entry?.proposalId} from order sl-1; it stays in `
      + 'flight and is looked up again on every reconciliation']])
    expect(JSON.stringify(warn.mock.calls)).not.toContain('-client')
  })

  it('leaves an entry the stream moved while the chain was being read to the next pass', async () => {
    desk = await bootDesk()
    await placeBracket()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), stop('sl-2', { replaces: oid('sl-1') }))
    vi.spyOn(desk.venue, 'orderById').mockImplementationOnce(async () => {
      // The stream reports sl-2 and then its own replacement sl-3 before the stale sl-2 view returns.
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 2, order: stop('sl-2', { replaces: oid('sl-1') }) } })
      desk.venue.emit({ kind: 'update', update: { event: 'new', t: 3, order: stop('sl-3', { replaces: oid('sl-2') }) } })
      return stop('sl-2', { replaces: oid('sl-1') })
    })
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-3', clientOrderId: 'sl-3-client', status: 'submitted' })
  })

  for (const [name, predecessor, expected] of [
    ['filled', filled('sl-1'), { status: 'filled', filledQty: 2 }],
    ['live', stop('sl-1'), { status: 'submitted', filledQty: 0 }],
  ] as const) {
    it(`goes back to a ${name} predecessor when the stream records the unapplied end while the venue is read`, async () => {
      desk = await bootDesk()
      await placeBracket()
      await streamReplace()
      const unapplied = stop('sl-2', { replaces: oid('sl-1'), status: 'canceled' })
      venueHolds(desk.venue, predecessor, unapplied)
      vi.spyOn(desk.venue, 'orderById').mockImplementationOnce(async () => {
        desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 3, order: unapplied } })
        return predecessor
      })
      await desk.executor.reconcile()
      await desk.executor.reconcile()
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', ...expected })
      expect(fills()).toEqual(name === 'filled' ? [['sl-1', 2, 'filled']] : [])
    })
  }

  it('follows a predecessor that a later replace superseded, after its first replacement was rejected', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-3'), stop('sl-2', { replaces: oid('sl-1'), status: 'rejected' }),
      filled('sl-3', { replaces: oid('sl-1') }))
    await desk.executor.reconcile()
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-3', clientOrderId: 'sl-3-client', status: 'filled', filledQty: 2 })
    expect(fills()).toEqual([['sl-3', 2, 'filled']])
    expect(desk.injected.map(message => message.content)).toEqual([filledText('sl-3')])
  })

  it('records the rejected end when the later replace of the predecessor cannot be read', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-3'), stop('sl-2', { replaces: oid('sl-1'), status: 'rejected' }))
    await desk.executor.reconcile()
    expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'rejected' })
  })

  it('records a desk replace\'s predecessor as replaced in the fake venue', async () => {
    desk = await bootDesk()
    desk.venue.open = [stop('sl-1')]
    const successor = await desk.venue.replaceOrder(oid('sl-1'), { stopPrice: 225 }, brandString<ClientOrderId>('sl-1r-client'))
    expect(await desk.venue.order(brandString<ClientOrderId>('sl-1-client')))
      .toMatchObject({ status: 'replaced', replacedBy: successor.id })
    expect(await desk.venue.orderById(successor.id)).toMatchObject({ clientOrderId: 'sl-1r-client' })
    expect(await desk.venue.orderById(oid('tp-1'))).toBeUndefined()
  })
})

describe('a successor the stream reports ended unapplied while the leg it replaced keeps working', () => {
  const rejected = stop('sl-2', { stopPrice: 225, replaces: oid('sl-1'), status: 'rejected' })

  it('keeps the entry in flight instead of finalizing a working stop as rejected, and goes back to the live leg', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    venueHolds(desk.venue, stop('sl-1'), rejected)
    desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 3, order: rejected } })
    await vi.waitFor(async () => {
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'submitted', filledQty: 0 })
    })
    expect((await desk.executor.journal()).filter(entry => entry.status === 'rejected')).toEqual([])
  })

  it('reports the working leg\'s later fill exactly once after a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-tool-trading-restart-'))
    try {
      desk = await bootDesk({ root })
      await placeBracket()
      await streamReplace()
      // The desk stops before any reconciliation runs.
      const reconciled = vi.spyOn(desk.executor, 'reconcile').mockResolvedValue()
      desk.venue.emit({ kind: 'update', update: { event: 'rejected', t: 3, order: rejected } })
      await vi.waitFor(() => { expect(reconciled).toHaveBeenCalled() })
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'submitted' })
      await desk.close()
      desk = await bootDesk({ root, prepare: (venue) => { venueHolds(venue, stop('sl-1'), rejected) } })
      await vi.waitFor(async () => { expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client' }) })
      desk.venue.emit({ kind: 'update', update: { event: 'fill', t: 4, fillQty: 2, fillPrice: 225, order: filled('sl-1') } })
      await vi.waitFor(() => { expect(fills()).toHaveLength(1) })
      desk.venue.known.set('sl-1-client', filled('sl-1'))
      await desk.executor.reconcile()
      expect(fills()).toEqual([['sl-1', 2, 'filled']])
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', status: 'filled', filledQty: 2 })
    } finally {
      await desk.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('records the successor\'s end once reconciliation finds it took effect', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    const cancelled = stop('sl-2', { stopPrice: 225, replaces: oid('sl-1'), status: 'canceled' })
    venueHolds(desk.venue, replacedBy('sl-1', 'sl-2'), cancelled)
    desk.venue.emit({ kind: 'update', update: { event: 'canceled', t: 3, order: cancelled } })
    await vi.waitFor(async () => { expect(await stopLeg()).toMatchObject({ orderId: 'sl-2', status: 'canceled' }) })
  })
})

describe('a predecessor view that ends with fill growth', () => {
  it('takes the entry back when the predecessor expires after a partial fill', async () => {
    desk = await bootDesk()
    await placeBracket()
    await streamReplace()
    desk.venue.emit({ kind: 'update', update: { event: 'expired', t: 3,
      order: stop('sl-1', { filledQty: 1, filledAvgPrice: 221, status: 'expired' }) } })
    await vi.waitFor(async () => {
      expect(await stopLeg()).toMatchObject({ orderId: 'sl-1', clientOrderId: 'sl-1-client', status: 'expired', filledQty: 1 })
    })
  })
})
