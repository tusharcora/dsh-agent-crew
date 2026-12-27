import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Journal } from '../src/journal.ts'
import { acceptedOrder } from './fake-venue.ts'
import { bootDesk, type Desk } from './harness.ts'

const aapl = { assetClass: 'equity', ticker: 'AAPL' } as const
let desk: Desk
afterEach(async () => {
  vi.restoreAllMocks()
  await desk.close()
})

const leg = (id: string, type: 'limit' | 'stop', price: number): BrokerOrder => ({
  id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`${id}-client`), symbol: aapl, side: 'sell',
  type, timeInForce: 'gtc', qty: 2, ...type === 'limit' ? { limitPrice: price } : { stopPrice: price }, filledQty: 0, status: 'open',
})

async function placeBracket(legs = [leg('tp-1', 'limit', 250), leg('sl-1', 'stop', 220)]): Promise<void> {
  desk.venue.respond = request => acceptedOrder(request, { legs })
  const result = await desk.executor.proposeOrder({
    order: { symbol: aapl, side: 'buy', qty: 2, type: 'limit', limitPrice: 230, timeInForce: 'day',
      bracket: { takeProfit: 250, stopLoss: 220 } },
    rationale: 'Bracket test.',
  }, { session: desk.session, source: 'dsh-agent', callId: ToolCallId('call-b') })
  if (result.kind !== 'pending') throw new Error(`expected pending, got ${result.kind}`)
  const id = ApprovalRequestId('approval-b')
  desk.session.append('approval/asked', { id, toolName: 'place_order', callId: ToolCallId('call-b') })
  desk.session.append('approval/decided', { id, outcome: 'allowed-once' })
  await desk.executor.execute(result.proposalId, desk.session.id)
}

describe('bracket exit legs', () => {
  it('journals both legs under the parent proposal without counting them as desk orders', async () => {
    desk = await bootDesk()
    await placeBracket()
    const report = await desk.executor.orders()
    expect(report.today.map(row => [row.symbol, row.side, row.leg ?? 'entry', row.status])).toEqual([
      ['AAPL', 'buy', 'entry', 'submitted'], ['AAPL', 'sell', 'take_profit', 'submitted'], ['AAPL', 'sell', 'stop_loss', 'submitted'],
    ])
    const entries = await desk.executor.journal()
    expect(entries).toHaveLength(3)
    const parent = entries.find(entry => entry.leg === undefined)
    expect(entries.filter(entry => entry.leg !== undefined).every(entry => entry.parentProposalId === parent?.proposalId
      && entry.callId === parent?.callId && entry.sessionId === desk.session.id)).toBe(true)
  })

  it('records a leg fill once and tells the proposing agent which exit filled', async () => {
    desk = await bootDesk()
    await placeBracket()
    const fill = { kind: 'update', update: { event: 'fill', t: Date.UTC(2026, 9, 6, 15), fillPrice: 250, fillQty: 2,
      order: { ...leg('tp-1', 'limit', 250), filledQty: 2, filledAvgPrice: 250, status: 'filled' } } } as const
    desk.venue.emit(fill)
    desk.venue.emit(fill)
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
    // Queued behind both updates on the same fold, so the repeated update has been folded when it returns.
    await desk.executor.reconcile()
    expect(desk.injected).toHaveLength(1)
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the take-profit exit of your AAPL bracket (order tp-1) filled 2 at $250.00; 2 filled in total, order filled.' }])
    expect(desk.events('trading/fill')).toHaveLength(1)
  })

  it('applies the status and fills the submit result reports for a leg as soon as the leg is journaled', async () => {
    desk = await bootDesk()
    await placeBracket([leg('tp-1', 'limit', 250), { ...leg('sl-1', 'stop', 220), status: 'filled', filledQty: 2, filledAvgPrice: 220 }])
    expect((await desk.executor.orders()).today.map(row => [row.leg ?? 'entry', row.status]))
      .toEqual([['entry', 'submitted'], ['take_profit', 'submitted'], ['stop_loss', 'filled']])
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1) filled 2 at $220.00; 2 filled in total, order filled.' }])
  })

  it('journals and tracks every leg when folding an earlier leg fails', async () => {
    desk = await bootDesk()
    const warn = vi.spyOn(desk.ctx.logger, 'warn')
    // The submit result reports the take-profit filled; recording that fill fails, which must not strand the stop-loss.
    vi.spyOn(desk.ctx.sessions, 'flush').mockRejectedValueOnce(new Error('disk full'))
    await placeBracket([{ ...leg('tp-1', 'limit', 250), status: 'filled', filledQty: 2, filledAvgPrice: 250 }, leg('sl-1', 'stop', 220)])
    expect((await desk.executor.orders()).today.map(row => row.leg ?? 'entry')).toEqual(['entry', 'take_profit', 'stop_loss'])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^tool-trading: could not record the take-profit exit of .+: disk full$/))
    const fill = { kind: 'update', update: { event: 'fill', t: Date.UTC(2026, 9, 6, 15), fillPrice: 220, fillQty: 2,
      order: { ...leg('sl-1', 'stop', 220), filledQty: 2, filledAvgPrice: 220, status: 'filled' } } } as const
    desk.venue.emit(fill)
    desk.venue.emit(fill)
    await vi.waitFor(() => { expect(desk.injected).toHaveLength(1) })
    await desk.executor.reconcile()
    expect(desk.injected).toHaveLength(1)
    expect(desk.injected[0]?.content).toEqual([{ type: 'text',
      text: 'Order update: the stop-loss exit of your AAPL bracket (order sl-1) filled 2 at $220.00; 2 filled in total, order filled.' }])
    expect(desk.events('trading/fill').filter(event => event.data.orderId === 'sl-1')).toHaveLength(1)
  })

  it('keeps the placed entry order when its exits cannot be journaled', async () => {
    desk = await bootDesk()
    const warn = vi.spyOn(desk.ctx.logger, 'warn')
    // oxlint-disable-next-line typescript/unbound-method -- the spy's first call runs the saved method on the same journal
    const put = Journal.prototype.put
    // The first write journals the entry proposal; the second is its first exit leg.
    vi.spyOn(Journal.prototype, 'put').mockImplementationOnce(put).mockRejectedValueOnce(new Error('disk full'))
    await placeBracket()
    expect((await desk.executor.orders()).today.map(row => row.leg ?? 'entry')).toEqual(['entry'])
    expect(desk.events('trading/order').map(event => event.data.outcome)).toEqual(['submitted'])
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^tool-trading: could not journal the bracket exits of .+: disk full$/))
  })
})
