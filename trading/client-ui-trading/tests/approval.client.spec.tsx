// @vitest-environment jsdom
/** The trading approval card: the whole order, its checks, and a decision that only answers its own pending approval. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/client'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { BrokerOrderId, ClientOrderId, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import type {
  ProposalView, TradingCancelProposal, TradingOrderProposal, TradingSessionView,
} from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ApprovalCard, type AnswerableApproval, selectTradingApproval, TradingApproval, type TradingApprovalProps,
} from '../src/client/approval/TradingApproval.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)
const order: TradingOrderProposal = {
  kind: 'order', proposalId: brandString<ProposalId>('p-1'), callId: ToolCallId('call-1'), source: 'dsh-agent', mode: 'paper',
  order: { symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, side: 'buy', qty: 0.015, type: 'market', timeInForce: 'gtc' },
  rationale: 'Reclaimed EMA20 after a higher low near 62,000.', quote: { bid: 62_818, ask: 62_832 }, marketOpen: true,
  referencePrice: 62_832, estimatedNotional: 942.48, equityPct: 0.0094, reduceOnly: false,
  plan: { type: 'limit', limitPrice: 63_460.32, timeInForce: 'ioc', capped: true }, priceIncrement: 0.01,
  checks: [
    { id: 'order-notional', ok: true, detail: '$942.48 ≤ $1,000.00' }, { id: 'daily-loss', ok: false, detail: 'down 3.2% (max 3%)' },
  ],
}
const stopOrder = {
  id: brandString<BrokerOrderId>('o-7'), symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', type: 'stop',
  timeInForce: 'gtc', qty: 2, stopPrice: 220, filledQty: 0, status: 'open',
} as const
const { stopPrice: _stop, ...unpriced } = stopOrder
const cancel: TradingCancelProposal = {
  kind: 'cancel', proposalId: brandString<ProposalId>('p-3'), source: 'dsh-agent', mode: 'paper', rationale: 'Stop no longer needed.',
  order: stopOrder,
}
type Answer = (outcome: 'allowed-once' | 'rejected') => Promise<void>
const pending = (overrides: Partial<AnswerableApproval> = {}): AnswerableApproval => ({
  key: 'approval:1', toolName: 'place_order', callId: ToolCallId('call-1'), reason: 'PAPER Buy 0.015 BTC/USD market gtc',
  answerable: true, answer: vi.fn<Answer>(async () => {}), ...overrides,
})
const viewOf = (proposal: ProposalView['proposal']): ProposalView => ({ proposal, phase: 'pending', filledQty: 0 })

describe('selectTradingApproval', () => {
  it('elects only trading approvals, so every other tool falls through to the generic approval prompt', () => {
    const approval = (toolName: string) => ({ pendingInteraction: { kind: 'approval', toolName } } as ComposerChainProps)
    expect(selectTradingApproval(approval('place_order'))).not.toBeNull()
    expect(selectTradingApproval(approval('cancel_order'))).not.toBeNull()
    expect(selectTradingApproval(approval('bash'))).toBeNull()
    expect(selectTradingApproval({ pendingInteraction: { kind: 'question' } } as ComposerChainProps)).toBeNull()
    expect(selectTradingApproval({ pendingInteraction: undefined } as ComposerChainProps)).toBeNull()
  })
})

describe('ApprovalCard', () => {
  it('shows the whole order with cost, equity share, quotes, the cap, the rationale, every check, and the badge', () => {
    render(<ApprovalCard pending={pending()} view={viewOf(order)} t={t} />)
    expect(screen.getByRole('heading', { name: 'Approve order?' })).toBeTruthy()
    expect(screen.getByText('PAPER')).toBeTruthy()
    expect(screen.getByText('BUY 0.015 BTC/USD · market · GTC')).toBeTruthy()
    expect(screen.getByText('Sent as a limit capped at 63,460.32 (IOC) so the fill stays within 1.00% of the approved price')).toBeTruthy()
    expect(screen.getByText('$942.48')).toBeTruthy()
    expect(screen.getByText('0.94%')).toBeTruthy()
    expect(screen.getByText('62,818.00 / 62,832.00')).toBeTruthy()
    expect(screen.getByText(order.rationale)).toBeTruthy()
    expect(screen.getByText('Order size: $942.48 ≤ $1,000.00 — passed')).toBeTruthy()
    expect(screen.getByText('Daily loss: down 3.2% (max 3%) — failed')).toBeTruthy()
    expect(screen.getByText('From: dsh agent')).toBeTruthy()
    expect(screen.queryByText('Reduce-only')).toBeNull()
    expect(screen.queryByText('Market closed: queued until market open')).toBeNull()
  })

  it('approves once and rejects, and stays answerable after a failed answer', async () => {
    const card = pending()
    const { rerender } = render(<ApprovalCard pending={card} view={viewOf(order)} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve order' }))
    fireEvent.click(screen.getByRole('button', { name: 'Approve order' }))
    expect(card.answer).toHaveBeenCalledTimes(1)
    expect(card.answer).toHaveBeenCalledWith('allowed-once')
    const failing = pending({ key: 'approval:2', answer: vi.fn<Answer>(async () => { throw new Error('settled') }) })
    rerender(<ApprovalCard key="approval:2" pending={failing} view={viewOf(order)} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Reject' }).hasAttribute('disabled')).toBe(false) })
    expect(failing.answer).toHaveBeenCalledWith('rejected')
  })

  it('answers nothing once the approval is no longer answerable', () => {
    const card = pending({ answerable: false })
    render(<ApprovalCard pending={card} view={viewOf(order)} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve order' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(card.answer).not.toHaveBeenCalled()
  })

  it('rejects before the proposal arrives, showing the request reason line by line', () => {
    const card = pending({ reason: 'PAPER Buy 0.015 BTC/USD market gtc\nRationale: price moved; propose again' })
    render(<ApprovalCard pending={card} view={undefined} t={t} />)
    expect(screen.getByText('Reading the proposal…')).toBeTruthy()
    expect(screen.getByText('PAPER Buy 0.015 BTC/USD market gtc')).toBeTruthy()
    expect(screen.getByText('Rationale: price moved; propose again')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(card.answer).toHaveBeenCalledWith('rejected')
  })

  it('names a cancellation before its proposal arrives, with no reason to show', () => {
    render(<ApprovalCard pending={pending({ toolName: 'cancel_order', reason: undefined })} view={undefined} t={t} />)
    expect(screen.getByRole('heading', { name: 'Approve cancellation?' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve cancellation' }).hasAttribute('disabled')).toBe(true)
  })

  it('marks LIVE, a queued equity order, a market exit, and a proposal sent as proposed', () => {
    const equity: TradingOrderProposal = { ...order, mode: 'live', source: 'claude-code-mcp', marketOpen: false, reduceOnly: true,
      order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', qty: 2, type: 'market', timeInForce: 'day' },
      plan: { type: 'market', timeInForce: 'day', capped: false } }
    const { rerender } = render(<ApprovalCard pending={pending()} view={viewOf(equity)} t={t} />)
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.getByText('Market closed: queued until market open')).toBeTruthy()
    expect(screen.getByText('Sent as a market order (day)')).toBeTruthy()
    expect(screen.getByText('Reduce-only')).toBeTruthy()
    expect(screen.getByText('From: Claude Code (MCP)')).toBeTruthy()
    const limit: TradingOrderProposal = { ...order, order: { ...order.order, type: 'limit', limitPrice: 62_000 },
      plan: { type: 'limit', limitPrice: 62_000, timeInForce: 'gtc', capped: false } }
    rerender(<ApprovalCard pending={pending()} view={viewOf(limit)} t={t} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · limit 62,000.00 · GTC')).toBeTruthy()
    expect(screen.getByText('Sent as proposed (limit, GTC)')).toBeTruthy()
  })

  it('shows a stop-limit order\'s limit and stop prices', () => {
    const stopLimit: TradingOrderProposal = { ...order,
      order: { ...order.order, type: 'stop_limit', limitPrice: 63_100, stopPrice: 63_000 },
      plan: { type: 'stop_limit', limitPrice: 63_100, stopPrice: 63_000, timeInForce: 'gtc', capped: false } }
    render(<ApprovalCard pending={pending()} view={viewOf(stopLimit)} t={t} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · stop limit · limit 63,100.00 · stop 63,000.00 · GTC')).toBeTruthy()
    expect(screen.getByText('Sent as proposed (stop limit, GTC)')).toBeTruthy()
  })

  it('shows a bracket order\'s take-profit and stop-loss legs', () => {
    const bracket: TradingOrderProposal = { ...order, order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', qty: 2,
      type: 'limit', limitPrice: 230, timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 } },
    plan: { type: 'limit', limitPrice: 230, timeInForce: 'day', capped: false } }
    render(<ApprovalCard pending={pending()} view={viewOf(bracket)} t={t} />)
    expect(screen.getByText('BUY 2 AAPL · limit 230.00 · day')).toBeTruthy()
    expect(screen.getByText('Bracket: take profit 250.00 · stop loss 220.00')).toBeTruthy()
  })

  it('shows a notional order in dollars, never as a quantity', () => {
    const notional: TradingOrderProposal = { ...order,
      order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', notional: 500, type: 'market', timeInForce: 'day' },
      plan: { type: 'market', timeInForce: 'day', capped: false } }
    render(<ApprovalCard pending={pending()} view={viewOf(notional)} t={t} />)
    expect(screen.getByText('BUY $500.00 of AAPL · market · day')).toBeTruthy()
    expect(screen.queryByText(/BUY 0 /u)).toBeNull()
  })

  it('shows the type and stop price of a protective stop being cancelled, and never its client order id', () => {
    const logged: TradingCancelProposal = { ...cancel, mode: 'live',
      order: { ...stopOrder, clientOrderId: brandString<ClientOrderId>('c-9') } }
    render(<ApprovalCard pending={pending({ toolName: 'cancel_order' })} view={viewOf(logged)} t={t} />)
    expect(screen.getByRole('heading', { name: 'Approve cancellation?' })).toBeTruthy()
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.getByText('Cancel SELL 2 AAPL · stop 220.00 · GTC (order o-7), 0 filled')).toBeTruthy()
    expect(screen.getByText('Stop no longer needed.')).toBeTruthy()
    expect(screen.queryByText(/c-9/u)).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve cancellation' })).toBeTruthy()
  })

  it('lists the exit legs of a bracket entry being cancelled', () => {
    const entry: TradingCancelProposal = { ...cancel, order: {
      ...unpriced, side: 'buy', type: 'limit', limitPrice: 230, timeInForce: 'day', filledQty: 1, legs: [
        { ...unpriced, id: brandString<BrokerOrderId>('o-8'), type: 'limit', limitPrice: 250 },
        { ...stopOrder, id: brandString<BrokerOrderId>('o-9') },
      ] } }
    render(<ApprovalCard pending={pending({ toolName: 'cancel_order' })} view={viewOf(entry)} t={t} />)
    expect(screen.getByText('Cancel BUY 2 AAPL · limit 230.00 · day (order o-7), 1 filled')).toBeTruthy()
    expect(screen.getByText('Bracket exit: SELL 2 AAPL · limit 250.00 · GTC')).toBeTruthy()
    expect(screen.getByText('Bracket exit: SELL 2 AAPL · stop 220.00 · GTC')).toBeTruthy()
  })

  it('tolerates a recorded proposal with missing fields and refuses approval of an order it cannot read', () => {
    const sparse = { kind: 'order', proposalId: brandString<ProposalId>('p-4'), source: 'other', order: { side: 'buy',
      symbol: { ticker: 'AAPL' }, qty: 1, type: 'limit', limitPrice: 230, timeInForce: 'day', bracket: null },
    plan: { type: 'limit', timeInForce: 'day' }, checks: [{ id: 'new-check', ok: true, detail: 'fine' }, null], marketOpen: undefined,
    quote: { bid: 'x' } }
    const { rerender } = render(<ApprovalCard pending={pending()} view={{ proposal: sparse }} t={t} />)
    expect(screen.getByText('BUY 1 AAPL · limit 230.00 · day')).toBeTruthy()
    expect(screen.getByText('new-check: fine — passed')).toBeTruthy()
    expect(screen.getAllByText('—')).toHaveLength(3)
    expect(screen.queryByText('Market closed: queued until market open')).toBeNull()
    expect(screen.queryByText('PAPER')).toBeNull()
    expect(screen.queryByText(/^From:/u)).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(false)
    rerender(<ApprovalCard pending={pending()} view={{ proposal: { ...sparse, checks: 'none' } }} t={t} />)
    expect(screen.queryByText(/passed|failed/u)).toBeNull()
    const unreadable = { ...sparse, order: { side: 'buy' } }
    rerender(<ApprovalCard pending={pending()} view={{ proposal: unreadable }} t={t} />)
    expect(screen.getByText('The proposal could not be read. Reject it and ask the agent to propose again.')).toBeTruthy()
    expect(screen.getByText('PAPER Buy 0.015 BTC/USD market gtc')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(true)
    const unknownKind = { ...sparse, kind: 'swap' }
    rerender(<ApprovalCard pending={pending()} view={{ proposal: unknownKind }} t={t} />)
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(true)
    const nullOrder = { ...sparse, order: null }
    rerender(<ApprovalCard pending={pending()} view={{ proposal: nullOrder }} t={t} />)
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(true)
    const sparseCancel = { ...cancel, order: { id: 'o-5', side: 'sell', symbol: { ticker: 'AAPL' }, type: 'stop', qty: 2, stopPrice: 220,
      timeInForce: 'gtc', legs: [{ side: 'sell' }, 'leg'] } }
    rerender(<ApprovalCard pending={pending({ toolName: 'cancel_order' })} view={{ proposal: sparseCancel }} t={t} />)
    expect(screen.getByText('Cancel SELL 2 AAPL · stop 220.00 · GTC (order o-5), — filled')).toBeTruthy()
    expect(screen.queryByText(/^Bracket exit/u)).toBeNull()
    const vagueCheck = { ...sparse, checks: [{ id: 'cash', ok: false, detail: 7 }] }
    rerender(<ApprovalCard pending={pending()} view={{ proposal: vagueCheck }} t={t} />)
    expect(screen.getByText('Cash: — — failed')).toBeTruthy()
    const unreadableCancel = { ...cancel, order: { id: 'o-1' }, rationale: undefined }
    rerender(<ApprovalCard pending={pending({ toolName: 'cancel_order' })} view={{ proposal: unreadableCancel }} t={t} />)
    expect(screen.getByRole('button', { name: 'Approve cancellation' }).hasAttribute('disabled')).toBe(true)
  })

  it('offers only Reject for a recorded order missing its size, type, time in force, a price its type needs, or a cancel\'s id', () => {
    const limit = { side: 'buy', symbol: { ticker: 'AAPL' }, qty: 1, type: 'limit', limitPrice: 230, timeInForce: 'day' }
    const { qty: _qty, ...unsized } = limit
    const { timeInForce: _tif, ...untimed } = limit
    const { limitPrice: _limit, ...unlimited } = limit
    const unreadable = 'The proposal could not be read. Reject it and ask the agent to propose again.'
    const approve = () => screen.getByRole('button', { name: /^Approve/u })
    const { rerender } = render(<ApprovalCard pending={pending()} view={{ proposal: { ...order, order: limit } }} t={t} />)
    expect(approve().hasAttribute('disabled')).toBe(false)
    const orders = [unsized, untimed, unlimited, { ...limit, type: 'trailing_stop' }, { ...limit, timeInForce: '' },
      { ...limit, type: 'stop_limit' }, { ...limit, type: 'stop', limitPrice: undefined }]
    for (const recorded of orders) {
      rerender(<ApprovalCard pending={pending()} view={{ proposal: { ...order, order: recorded } }} t={t} />)
      expect(screen.getByText(unreadable)).toBeTruthy()
      expect(approve().hasAttribute('disabled')).toBe(true)
      expect(screen.getByRole('button', { name: 'Reject' }).hasAttribute('disabled')).toBe(false)
    }
    const card = pending({ toolName: 'cancel_order' })
    const { id: _id, ...unnamed } = stopOrder
    rerender(<ApprovalCard pending={card} view={{ proposal: { ...cancel, order: unnamed } }} t={t} />)
    expect(screen.getByText(unreadable)).toBeTruthy()
    expect(approve().hasAttribute('disabled')).toBe(true)
    rerender(<ApprovalCard pending={card} view={{ proposal: { ...cancel, order: { ...unnamed, id: '' } } }} t={t} />)
    expect(approve().hasAttribute('disabled')).toBe(true)
    const elsewhere = { ...stopOrder, type: 'other', stopPrice: undefined }
    rerender(<ApprovalCard pending={card} view={{ proposal: { ...cancel, order: elsewhere } }} t={t} />)
    expect(screen.getByText('Cancel SELL 2 AAPL · other · GTC (order o-7), 0 filled')).toBeTruthy()
    expect(approve().hasAttribute('disabled')).toBe(false)
  })

  it('offers only Reject for an order whose bracket legs or submission plan cannot be read', () => {
    const unreadable = 'The proposal could not be read. Reject it and ask the agent to propose again.'
    const approve = () => screen.getByRole('button', { name: 'Approve order' })
    const reject = () => screen.getByRole('button', { name: 'Reject' })
    const entry = { side: 'buy', symbol: { ticker: 'AAPL' }, qty: 2, type: 'limit', limitPrice: 230, timeInForce: 'day',
      bracket: { takeProfit: 250, stopLoss: 220 } }
    const plan = { type: 'limit', limitPrice: 230, timeInForce: 'day', capped: false }
    const { rerender } = render(<ApprovalCard pending={pending()} view={{ proposal: { ...order, order: entry, plan } }} t={t} />)
    expect(approve().hasAttribute('disabled')).toBe(false)
    const brackets = [{ takeProfit: 250 }, { stopLoss: 220 }, { takeProfit: 250, stopLoss: 0 }, { takeProfit: -1, stopLoss: 220 },
      { takeProfit: '250', stopLoss: 220 }, { takeProfit: 250, stopLoss: Number.POSITIVE_INFINITY },
      { takeProfit: Number.NaN, stopLoss: 220 }]
    for (const bracket of brackets) {
      rerender(<ApprovalCard pending={pending()} view={{ proposal: { ...order, order: { ...entry, bracket }, plan } }} t={t} />)
      expect(screen.getByText(unreadable)).toBeTruthy()
      expect(approve().hasAttribute('disabled')).toBe(true)
      expect(reject().hasAttribute('disabled')).toBe(false)
    }
    const { plan: _plan, ...planless } = order
    const proposals = [{ ...planless, order: entry }, ...[null, {}, { type: 'iceberg', timeInForce: 'day' }]
      .map(unread => ({ ...order, order: entry, plan: unread }))]
    for (const proposal of proposals) {
      rerender(<ApprovalCard pending={pending()} view={{ proposal }} t={t} />)
      expect(screen.getByText(unreadable)).toBeTruthy()
      expect(approve().hasAttribute('disabled')).toBe(true)
      expect(reject().hasAttribute('disabled')).toBe(false)
    }
  })

  it('disables both answers once the log records a decision for the proposal', () => {
    const card = pending()
    render(<ApprovalCard pending={card} view={{ ...viewOf(order), phase: 'approved' }} t={t} />)
    expect(screen.getByText('This proposal was already decided; nothing is left to answer.')).toBeTruthy()
    expect(screen.queryByText('Waiting for your decision…')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Approve order' }))
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    expect(screen.getByRole('button', { name: 'Approve order' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Reject' }).hasAttribute('disabled')).toBe(true)
    expect(card.answer).not.toHaveBeenCalled()
  })

  it('stays disabled when a failed answer settles after the approval closed or the card unmounted', async () => {
    let fail: (error: Error) => void = () => {}
    const settling = () => new Promise<void>((_resolve, reject) => { fail = reject })
    let answerable = true
    const closing: AnswerableApproval = { ...pending(), get answerable() { return answerable }, answer: vi.fn(settling) }
    const { unmount } = render(<ApprovalCard pending={closing} view={viewOf(order)} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Approve order' }))
    answerable = false
    fail(new Error('withdrawn'))
    await Promise.resolve()
    await Promise.resolve()
    expect(screen.getByRole('button', { name: 'Reject' }).hasAttribute('disabled')).toBe(true)
    unmount()
    const later = pending({ answer: vi.fn(settling) })
    const second = render(<ApprovalCard pending={later} view={viewOf(order)} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }))
    second.unmount()
    fail(new Error('after unmount'))
    await Promise.resolve()
    expect(later.answer).toHaveBeenCalledWith('rejected')
  })
})

describe('TradingApproval', () => {
  it('reads only its own call\'s proposal from the trading projection', () => {
    const other: TradingOrderProposal = { ...order, callId: ToolCallId('call-2'), order: { ...order.order, qty: 9 } }
    const mcp: TradingOrderProposal = { ...order, source: 'claude-code-mcp' }
    const { callId: _callId, ...withoutCall } = mcp
    const projection: TradingSessionView = { focus: null, annotations: {}, fills: {}, proposals: [
      viewOf(withoutCall), { ...viewOf(other), callId: ToolCallId('call-2') }, { ...viewOf(order), callId: ToolCallId('call-1') },
    ] }
    let seen: TradingSessionView | undefined = projection
    const useProjection = ((_key: 'trading', select?: (value: TradingSessionView | undefined) => unknown) =>
      (select === undefined ? seen : select(seen))) as TradingApprovalProps['useProjection']
    const approval = (overrides: Partial<AnswerableApproval> = {}) =>
      ({ ...pending(overrides), kind: 'approval' }) as Partial<PendingApproval> as PendingApproval
    const { rerender } = render(<TradingApproval matched={approval()} useProjection={useProjection} t={t} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · market · GTC')).toBeTruthy()
    expect(screen.queryByText(/BUY 9 /u)).toBeNull()
    seen = undefined
    rerender(<TradingApproval matched={approval({ key: 'approval:9' })} useProjection={useProjection} t={t} />)
    expect(screen.getByText('Reading the proposal…')).toBeTruthy()
    seen = projection
    rerender(<TradingApproval matched={approval({ key: 'approval:10', callId: undefined })} useProjection={useProjection} t={t} />)
    expect(screen.getByText('Reading the proposal…')).toBeTruthy()
  })
})
