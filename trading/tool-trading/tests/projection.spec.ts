import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrderId, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { ApprovalRequestId } from '@deepseek-ai/dsh-user-approval'
import { describe, expect, it } from 'vitest'
import { applyTradingEvent, emptyTradingState, PROJECTION_BOUNDS, tradingProjectionDefinition } from '../src/projection.ts'
import type { TradingOrderProposal, TradingProjectionState } from '../src/types.ts'

let seq = 0
// Desk records are logged as plugin:tool-trading/* plugin records.
const event = (type: string, data: unknown): SessionEvent => (type.startsWith('trading/')
  ? { type: `plugin:tool-${type}`, data, seq: ++seq, time: 0, ignorable: true }
  : { type, data, seq: ++seq, time: 0 }) as unknown as SessionEvent
const fold = (events: SessionEvent[]): TradingProjectionState => events.reduce(applyTradingEvent, emptyTradingState())
const call = (name: string, args: unknown, id = 'c-1') =>
  event('tool/call', { turn: 1, step: 1, callId: ToolCallId(id), name, arguments: JSON.stringify(args) })
const proposalId = brandString<ProposalId>('p-1')
const proposal: TradingOrderProposal = {
  kind: 'order', proposalId, callId: ToolCallId('c-2'), source: 'dsh-agent', mode: 'paper',
  order: { symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, side: 'buy', qty: 0.01, type: 'limit', limitPrice: 62_000,
    timeInForce: 'gtc' },
  rationale: 'r', quote: { bid: 1, ask: 2 }, marketOpen: true, referencePrice: 62_000, estimatedNotional: 620, equityPct: 0.0062,
  reduceOnly: false, plan: { type: 'limit', limitPrice: 62_000, timeInForce: 'gtc', capped: false }, priceIncrement: 0.01, checks: [],
}

describe('trading projection', () => {
  it('follows the latest get_bars or place_order symbol and keeps the timeframe across place_order', () => {
    const state = fold([
      call('get_bars', { symbol: 'btcusd', timeframe: '1h' }),
      call('place_order', { symbol: 'BTC/USD', side: 'buy' }, 'c-2'),
      call('get_quote', { symbol: 'AAPL' }, 'c-3'),
      call('get_bars', { symbol: 'not a symbol', timeframe: '1h' }, 'c-4'),
      call('get_bars', '{broken', 'c-5'),
    ])
    expect(state.focus).toEqual({ ticker: 'BTC/USD', timeframe: '1h', callId: 'c-2' })
    expect(fold([call('get_bars', { symbol: 'AAPL', timeframe: '1D' }), call('place_order', { symbol: 'NVDA' }, 'c-2')]).focus)
      .toEqual({ ticker: 'NVDA', callId: 'c-2' })
  })

  it('draws, bounds, and clears annotations per ticker', () => {
    const draw = (count: number, ticker = 'BTC/USD') => event('trading/annotation', { ticker, action: 'draw', callId: ToolCallId('a'),
      annotations: Array.from({ length: count }, (_, i) => ({ kind: 'level', label: `L${String(i)}`, price: i + 1 })) })
    const state = fold([draw(15), draw(10), draw(1, 'AAPL')])
    expect(state.annotations['BTC/USD']).toHaveLength(PROJECTION_BOUNDS.annotationsPerTicker)
    expect(state.annotations['BTC/USD']?.[0]).toEqual({ kind: 'level', label: 'L5', price: 6 })
    const cleared = applyTradingEvent(state, event('trading/annotation', { ticker: 'BTC/USD', action: 'clear', callId: ToolCallId('b'),
      annotations: [] }))
    expect(Object.keys(cleared.annotations)).toEqual(['AAPL'])
    const many = fold(Array.from({ length: PROJECTION_BOUNDS.tickers + 1 }, (_, i) => draw(1, `T${String(i)}`)))
    expect(Object.keys(many.annotations)).toHaveLength(PROJECTION_BOUNDS.tickers)
    expect(many.annotations.T0).toBeUndefined()
  })

  it('tracks a proposal from pending through approval, submission, and fills, and records fill marks', () => {
    const state = fold([
      event('trading/proposal', proposal),
      event('approval/asked', { id: ApprovalRequestId('ap-1'), toolName: 'place_order', callId: ToolCallId('c-2') }),
      event('approval/decided', { id: ApprovalRequestId('ap-1'), outcome: 'allowed-once' }),
      event('trading/order', { proposalId, outcome: 'submitted', orderId: brandString<BrokerOrderId>('o-1'), status: 'open' }),
      event('trading/fill', { proposalId, orderId: 'o-1', ticker: 'BTC/USD', side: 'buy', fillQty: 0.01, fillPrice: 62_000,
        filledQty: 0.01, filledAvgPrice: 62_000, status: 'filled', t: 5 }),
    ])
    expect(state.proposals).toEqual([{ callId: 'c-2', proposal, phase: 'submitted', orderId: 'o-1', status: 'filled', filledQty: 0.01,
      filledAvgPrice: 62_000 }])
    expect(state.fills['BTC/USD']).toEqual([{ t: 5, side: 'buy', price: 62_000, qty: 0.01 }])
  })

  it('marks rejected, failed, unknown, and cancelled outcomes and ignores unrelated or unmatched events', () => {
    const rejected = fold([event('trading/proposal', proposal),
      event('approval/asked', { id: ApprovalRequestId('ap-1'), toolName: 'place_order', callId: ToolCallId('c-2') }),
      event('approval/decided', { id: ApprovalRequestId('ap-1'), outcome: 'rejected' })])
    expect(rejected.proposals[0]?.phase).toBe('rejected')
    for (const outcome of ['cancelled', 'unavailable']) {
      const withdrawn = fold([event('trading/proposal', proposal),
        event('approval/asked', { id: ApprovalRequestId('ap-1'), toolName: 'place_order', callId: ToolCallId('c-2') }),
        event('approval/decided', { id: ApprovalRequestId('ap-1'), outcome })])
      expect(withdrawn.proposals[0]?.phase).toBe('cancelled')
    }
    for (const [outcome, phase] of [['failed', 'failed'], ['unknown', 'unknown'], ['cancelled', 'cancelled']] as const) {
      const state = fold([event('trading/proposal', proposal), event('trading/order', { proposalId, outcome, message: 'm' })])
      expect(state.proposals[0]).toMatchObject({ phase, message: 'm' })
    }
    const base = fold([event('trading/proposal', proposal)])
    expect(applyTradingEvent(base, event('approval/decided', { id: ApprovalRequestId('other'), outcome: 'allowed-once' }))).toBe(base)
    expect(applyTradingEvent(base, event('approval/asked', { id: ApprovalRequestId('x'), toolName: 'bash', callId: ToolCallId('z') })))
      .toBe(base)
    expect(applyTradingEvent(base, event('trading/order', { proposalId: 'p-none', outcome: 'submitted' }))).toBe(base)
    expect(applyTradingEvent(base, event('user/message', {}))).toBe(base)
    expect(applyTradingEvent(base, event('trading/proposal', proposal))).toBe(base)
  })

  it('ignores malformed focus arguments and payloads, a priceless fill, and a call-less proposal or approval request', () => {
    const { callId: _callId, ...mcpProposal } = proposal
    const base = fold([event('trading/proposal', mcpProposal)])
    expect(base.proposals).toEqual([{ proposal: mcpProposal, phase: 'pending', filledQty: 0 }])
    expect(applyTradingEvent(base, event('tool/call', { turn: 1, step: 1, callId: ToolCallId('c-9'), name: 'get_bars',
      arguments: '{not json' }))).toBe(base)
    expect(applyTradingEvent(base, call('get_bars', ['AAPL']))).toBe(base)
    expect(applyTradingEvent(base, event('approval/asked', { id: ApprovalRequestId('ap-2'), toolName: 'place_order' }))).toBe(base)
    const filled = applyTradingEvent(base, event('trading/fill', { proposalId, orderId: 'o-1', ticker: 'BTC/USD', side: 'buy',
      fillQty: 0.01, filledQty: 0.01, status: 'partially_filled', t: 5 }))
    expect(filled.fills).toEqual({})
    expect(filled.proposals[0]).toEqual({ proposal: mcpProposal, phase: 'pending', status: 'partially_filled', filledQty: 0.01 })
    const types = ['tool/call', 'trading/annotation', 'trading/proposal', 'approval/asked', 'approval/decided', 'trading/order',
      'trading/fill']
    for (const type of types) expect(applyTradingEvent(base, event(type, null))).toBe(base)
    const malformed = [
      event('trading/annotation', { ticker: 'BTC/USD', action: 'draw', callId: 'a', annotations: 'level at 62000' }),
      event('trading/annotation', { ticker: 'BTC/USD', action: 'draw', callId: 'a', annotations: [{ kind: 'arrow', label: 'A' }] }),
      event('trading/annotation', { ticker: 'BTC/USD', action: 'draw', callId: 'a',
        annotations: [{ kind: 'level', label: 'L', price: Number.NaN }] }),
      event('trading/order', { proposalId, outcome: 'exploded' }),
      event('trading/order', { proposalId, outcome: 'submitted', status: 'teleported' }),
      event('trading/fill', { proposalId, orderId: 'o-1', ticker: 'BTC/USD', side: 'short', fillQty: 1, filledQty: 1, status: 'filled',
        t: 5 }),
      event('trading/proposal', { ...proposal, proposalId: 'p-2', order: null }),
      event('trading/proposal', { ...proposal, kind: 'cancel', proposalId: 'p-3', order: { ...proposal.order, legs: ['a leg'] } }),
      event('trading/proposal', { ...proposal, kind: 'cancel', proposalId: 'p-4', order: { ...proposal.order, legs: [{ legs: 'x' }] } }),
      event('approval/decided', { id: 'ap-1' }),
      event('tool/call', { turn: 1, step: 1, callId: 'c-9', name: 'get_bars', arguments: { symbol: 'AAPL' } }),
    ]
    for (const bad of malformed) expect(applyTradingEvent(base, bad)).toBe(base)
  })

  it('keeps tickers and approval ids named like Object.prototype members as plain own entries', () => {
    const keys = ['__proto__', 'constructor', 'toString']
    const state = fold([
      event('trading/proposal', proposal),
      ...keys.flatMap(ticker => [
        event('trading/annotation', { ticker, action: 'draw', callId: 'a', annotations: [{ kind: 'level', label: 'L', price: 1 }] }),
        event('trading/annotation', { ticker, action: 'draw', callId: 'a', annotations: [{ kind: 'level', label: 'M', price: 2 }] }),
        event('trading/fill', { proposalId, orderId: 'o-1', ticker, side: 'buy', fillQty: 1, fillPrice: 3, filledQty: 1,
          status: 'partially_filled', t: 5 }),
      ]),
      event('approval/decided', { id: 'constructor', outcome: 'allowed-once' }),
    ])
    expect(Object.getPrototypeOf(state.annotations)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(state.fills)).toBe(Object.prototype)
    for (const ticker of keys) {
      expect(Object.hasOwn(state.annotations, ticker)).toBe(true)
      expect(Object.getOwnPropertyDescriptor(state.annotations, ticker)?.value).toEqual([
        { kind: 'level', label: 'L', price: 1 }, { kind: 'level', label: 'M', price: 2 }])
      expect(Object.getOwnPropertyDescriptor(state.fills, ticker)?.value).toEqual([{ t: 5, side: 'buy', price: 3, qty: 1 }])
    }
    expect(state.proposals[0]?.phase).toBe('pending')
    const cleared = applyTradingEvent(state, event('trading/annotation', { ticker: '__proto__', action: 'clear', callId: 'b',
      annotations: [] }))
    expect(Object.keys(cleared.annotations)).toEqual(['constructor', 'toString'])
    expect(tradingProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
  })

  it('shows a cancellation logged by an older build without the client order ids of its order and legs', () => {
    const resting = { id: 'o-9', clientOrderId: 'client-o-9', symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy',
      type: 'limit', timeInForce: 'day', qty: 1, limitPrice: 200, filledQty: 0, status: 'open' }
    const cancel = { kind: 'cancel', proposalId: 'p-9', callId: 'c-9', source: 'dsh-agent', mode: 'paper', rationale: 'r',
      order: { ...resting, legs: [{ ...resting, id: 'o-10', clientOrderId: 'client-o-10', side: 'sell' }] } }
    const { clientOrderId: _parent, ...order } = resting
    const { clientOrderId: _leg, ...leg } = { ...resting, id: 'o-10', clientOrderId: 'client-o-10', side: 'sell' }
    const current = { ...cancel, proposalId: 'p-10', order }
    const state = fold([event('trading/proposal', proposal), event('trading/proposal', cancel), event('trading/proposal', current)])
    const view = tradingProjectionDefinition.wire.view(state)
    expect(JSON.stringify(view)).not.toContain('clientOrderId')
    expect(view.proposals.map(item => item.proposal)).toEqual([proposal, { ...cancel, order: { ...order, legs: [leg] } }, current])
  })

  it('keeps only the latest proposals and fills, and reuses the wire view for an unchanged state', () => {
    const proposals = Array.from({ length: PROJECTION_BOUNDS.proposals + 3 }, (_, i) =>
      event('trading/proposal', { ...proposal, proposalId: brandString<ProposalId>(`p-${String(i)}`) }))
    expect(fold(proposals).proposals).toHaveLength(PROJECTION_BOUNDS.proposals)
    const fills = fold(Array.from({ length: PROJECTION_BOUNDS.fillsPerTicker + 1 }, (_, i) => event('trading/fill', { proposalId,
      orderId: 'o-1', ticker: 'BTC/USD', side: 'buy', fillQty: 1, fillPrice: i + 1, filledQty: i + 1, status: 'partially_filled', t: i })))
    expect(fills.fills['BTC/USD']).toHaveLength(PROJECTION_BOUNDS.fillsPerTicker)
    expect(fills.fills['BTC/USD']?.[0]).toEqual({ t: 1, side: 'buy', price: 2, qty: 1 })
    const state = fold(proposals)
    const view = tradingProjectionDefinition.wire.view(state)
    expect(tradingProjectionDefinition.wire.view(state)).toBe(view)
    expect(view).not.toHaveProperty('approvals')
    expect(tradingProjectionDefinition.stateSchema.parse(state)).toEqual(state)
    expect(tradingProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
    expect(tradingProjectionDefinition.stateSchema.safeParse({ ...state, focus: 'BTC/USD' }).success).toBe(false)
  })
})
