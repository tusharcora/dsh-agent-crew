// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { BrokerOrderId, DeskOrder, ProposalId } from '@deepseek-ai/dsh-experimental-trading'
import type { UserActionId } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { DeskSnapshot, DeskTrade } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { BottomTabs, type BottomTabsProps } from '../src/client/panel/BottomTabs.tsx'
import type { ControlOutcome } from '../src/client/panel/face.ts'

afterEach(cleanup)
const t = makeTranslate(en)
const HALTED = 'trading is halted; only Close and Cancel all & flatten run while halted'
const limitSell: DeskOrder = {
  id: brandString<BrokerOrderId>('o-1'), symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', type: 'limit', timeInForce: 'gtc',
  qty: 2, limitPrice: 240, filledQty: 0, status: 'open',
}
const agentTrade: DeskTrade = {
  proposalId: brandString<ProposalId>('p-1'), sessionId: brandString<SessionId>('s-1'), callId: ToolCallId('call-1'),
  source: 'dsh-agent', kind: 'order', ticker: 'BTC/USD', side: 'buy', qty: 0.015, rationale: 'r', status: 'filled',
  filledQty: 0.015, filledAvgPrice: 62_307, day: '2026-10-06', createdAt: Date.UTC(2026, 9, 6, 14), updatedAt: Date.UTC(2026, 9, 6, 14),
}
const mcpExit: DeskTrade = {
  proposalId: brandString<ProposalId>('p-2'), sessionId: brandString<SessionId>('s-2'), source: 'claude-code-mcp', kind: 'order',
  ticker: 'AAPL', side: 'sell', qty: 2, rationale: 'r', status: 'submitted', filledQty: 0, day: '2026-10-06', createdAt: 2,
  updatedAt: 2, parentProposalId: brandString<ProposalId>('p-0'), leg: 'take_profit',
}
const desk: DeskSnapshot = {
  mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 1, equityLimit: 30, crypto: 1 }, at: 1,
  positions: [{ symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, qty: 0.015, qtyAvailable: 0.015, avgEntryPrice: 62_307,
    currentPrice: 62_825, marketValue: 942.38, unrealizedPl: 7.77 }],
  orders: [limitSell],
  actions: [{ id: brandString<UserActionId>('u-1'), source: 'user', kind: 'close', ticker: 'BTC/USD', outcome: 'done',
    day: '2026-10-06', at: Date.UTC(2026, 9, 6, 15) }],
  trades: [agentTrade, mcpExit], assets: {}, closed: [],
}

function controls() {
  return {
    halt: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
    resume: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
    flatten: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
    closePosition: vi.fn(async (_symbol: string): Promise<ControlOutcome> => ({ ok: true })),
    cancelOrder: vi.fn(async (_orderId: string): Promise<ControlOutcome> => ({ ok: false, message: HALTED })),
  }
}

function renderTabs(tab: BottomTabsProps['tab'], overrides: Partial<BottomTabsProps> = {}) {
  const mocks = controls()
  const props = { tab, onTab: vi.fn(), desk, t, openTrade: vi.fn(), onNotice: vi.fn(), controls: mocks, ...overrides }
  render(<BottomTabs {...props} />)
  return { ...props, mocks }
}

describe('BottomTabs', () => {
  it('counts each tab and switches between them', () => {
    const props = renderTabs('positions')
    expect(screen.getByRole('tab', { name: 'Positions 1' }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel', { name: 'Positions 1' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Orders 1' }))
    expect(props.onTab).toHaveBeenCalledWith('orders')
    expect(screen.getByRole('tab', { name: 'Today\'s trades 3' }).getAttribute('aria-selected')).toBe('false')
  })

  it('closes a position only after confirmation', async () => {
    const props = renderTabs('positions')
    expect(screen.getByText('+$7.77')).toBeTruthy()
    expect(screen.getByText('62,307.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(props.mocks.closePosition).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Close BTC/USD?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(props.onNotice).toHaveBeenCalledWith({ ok: true }) })
    expect(props.mocks.closePosition).toHaveBeenCalledTimes(1)
    expect(props.mocks.closePosition).toHaveBeenCalledWith('BTC/USD')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a losing position in the down color', () => {
    const [position] = desk.positions
    if (position === undefined) throw new Error('the fixture has a position')
    renderTabs('positions', { desk: { ...desk, positions: [{ ...position, unrealizedPl: -3 }] } })
    expect(screen.getByText('−$3.00').className).toMatch(/down/)
  })

  it('keeps the confirmation open and unanswerable while the exit is in flight, then reports a refusal', async () => {
    let settle: (outcome: ControlOutcome) => void = () => {}
    const pending = controls()
    pending.closePosition.mockImplementation(() => new Promise<ControlOutcome>((resolve) => { settle = resolve }))
    const props = renderTabs('positions', { controls: pending })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    const dialog = screen.getByRole('dialog', { name: 'Close BTC/USD?' })
    expect(within(dialog).getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('button', { name: 'Keep' })).toHaveProperty('disabled', true)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close dialog' }))
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(pending.closePosition).toHaveBeenCalledTimes(1)
    await act(async () => { settle({ ok: false, message: 'no position in BTC/USD' }) })
    expect(props.onNotice).toHaveBeenCalledWith({ ok: false, message: 'no position in BTC/USD' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('cancels an order after confirmation and surfaces the gateway\'s refusal', async () => {
    const props = renderTabs('orders')
    expect(screen.getByText('240.00')).toBeTruthy()
    expect(screen.getByText('limit')).toBeTruthy()
    expect(screen.getByText('GTC')).toBeTruthy()
    expect(screen.getByText('SELL')).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(props.mocks.cancelOrder).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Cancel SELL 2 AAPL?' })
    expect(dialog.textContent).toContain('SELL 2 AAPL · limit 240.00 · GTC. The broker cancels the order if it has not filled.')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(props.onNotice).toHaveBeenCalledWith({ ok: false, message: HALTED }) })
    expect(props.mocks.cancelOrder).toHaveBeenCalledWith('o-1')
    expect(props.mocks.closePosition).not.toHaveBeenCalled()
  })

  it('names a protective stop leg\'s type and stop price, and a stop limit\'s both prices, before cancelling it', async () => {
    const { limitPrice: _limit, ...unpriced } = limitSell
    const stopLeg: DeskOrder = { ...unpriced, id: brandString<BrokerOrderId>('o-sl'), type: 'stop', stopPrice: 220 }
    const stopLimit: DeskOrder = { ...limitSell, id: brandString<BrokerOrderId>('o-sll'), type: 'stop_limit', limitPrice: 219,
      stopPrice: 221, timeInForce: 'day' }
    const props = renderTabs('orders', { desk: { ...desk, orders: [stopLeg, stopLimit] } })
    const [stopCancel, stopLimitCancel] = screen.getAllByRole('button', { name: 'Cancel' })
    if (stopCancel === undefined || stopLimitCancel === undefined) throw new Error('both orders have a Cancel button')
    fireEvent.click(stopCancel)
    expect(screen.getByRole('dialog', { name: 'Cancel SELL 2 AAPL?' }).textContent).toContain('SELL 2 AAPL · stop 220.00 · GTC.')
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    fireEvent.click(stopLimitCancel)
    expect(screen.getByRole('dialog').textContent).toContain('SELL 2 AAPL · stop limit · limit 219.00 · stop 221.00 · day.')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(props.onNotice).toHaveBeenCalledTimes(1) })
    expect(props.mocks.cancelOrder).toHaveBeenCalledWith('o-sll')
  })

  it('links today\'s trades to the proposing message and labels the source and bracket exits', () => {
    const props = renderTabs('trades')
    expect(screen.getAllByRole('button', { name: 'Open the proposing message' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Open the proposing message' }))
    expect(props.openTrade).toHaveBeenCalledWith('s-1', 'call-1')
    expect(screen.getByText('dsh agent')).toBeTruthy()
    expect(screen.getByText('Claude Code (MCP)')).toBeTruthy()
    expect(screen.getByText('take-profit exit')).toBeTruthy()
    expect(screen.getByText('Filled')).toBeTruthy()
    expect(screen.getByText('Submitted')).toBeTruthy()
    expect(screen.getByText('Closed BTC/USD')).toBeTruthy()
    expect(screen.getByText('Done')).toBeTruthy()
    expect(screen.getByText('You')).toBeTruthy()
    const rows = screen.getAllByRole('row').slice(1).map(row => row.textContent)
    expect(rows[0]).toContain('take-profit exit')
    expect(rows[1]).toContain('dsh agent')
    expect(rows[2]).toContain('You')
  })

  it('states each user action and its failure', () => {
    const at = Date.UTC(2026, 9, 6, 16)
    const action = (id: string, rest: Omit<DeskSnapshot['actions'][number], 'id' | 'source' | 'day' | 'at'>) =>
      ({ id: brandString<UserActionId>(id), source: 'user' as const, day: '2026-10-06', at, ...rest })
    renderTabs('trades', { desk: { ...desk, trades: [], actions: [
      action('u-1', { kind: 'halt', outcome: 'done' }),
      action('u-2', { kind: 'resume', outcome: 'failed', note: 'the venue is unreachable' }),
      action('u-3', { kind: 'flatten', orders: 2, outcome: 'done' }),
      action('u-4', { kind: 'flatten', outcome: 'failed' }),
      action('u-5', { kind: 'cancel', orderId: brandString<BrokerOrderId>('o-9'), outcome: 'failed', note: HALTED }),
      action('u-6', { kind: 'cancel', outcome: 'done' }),
      action('u-7', { kind: 'close', outcome: 'done' }),
      action('u-8', { kind: 'stop-add', ticker: 'AAPL', outcome: 'done', protect: { target: 'stop', qty: 2, to: 221 } }),
      action('u-9', { kind: 'stop-add', outcome: 'done' }),
      action('u-10', { kind: 'order-move', ticker: 'BTC/USD', outcome: 'done', protect: { target: 'stop', from: 61_000, to: 61_500 } }),
      action('u-11', { kind: 'order-move', outcome: 'done' }),
    ] } })
    expect(screen.getByRole('tab', { name: 'Today\'s trades 11' })).toBeTruthy()
    expect(screen.getByText('Added a stop to AAPL')).toBeTruthy()
    expect(screen.getByText('Added a stop to —')).toBeTruthy()
    expect(screen.getByText('Moved a BTC/USD protective order')).toBeTruthy()
    expect(screen.getByText('Moved a — protective order')).toBeTruthy()
    expect(screen.getByText('Halted trading')).toBeTruthy()
    expect(screen.getByText('Resumed trading')).toBeTruthy()
    expect(screen.getByText('Failed: the venue is unreachable')).toBeTruthy()
    expect(screen.getByText('Cancelled all and flattened (2 closing orders)')).toBeTruthy()
    expect(screen.getByText('Cancelled all and flattened (0 closing orders)')).toBeTruthy()
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Cancelled order o-9')).toBeTruthy()
    expect(screen.getByText(`Failed: ${HALTED}`)).toBeTruthy()
    expect(screen.getByText('Cancelled order —')).toBeTruthy()
    expect(screen.getByText('Closed —')).toBeTruthy()
    expect(screen.getAllByText('You')).toHaveLength(11)
  })

  it('shows notional orders and trades in dollars and their partial fills without a share total', () => {
    const { qty: _qty, ...unsized } = limitSell
    const { qty: _tradeQty, ...unsizedTrade } = agentTrade
    renderTabs('orders', { desk: { ...desk, orders: [{ ...unsized, notional: 500, status: 'partially_filled', filledQty: 1.5 }] } })
    expect(screen.getByText('$500.00')).toBeTruthy()
    expect(screen.getByText('Partially filled: 1.5')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('dialog', { name: 'Cancel SELL $500.00 of AAPL?' }).textContent)
      .toContain('SELL $500.00 of AAPL · limit 240.00 · GTC.')
    cleanup()
    renderTabs('trades', { desk: { ...desk, actions: [], trades: [{ ...unsizedTrade, notional: 500, status: 'partially_filled',
      filledQty: 0.004 }] } })
    expect(screen.getByText('$500.00')).toBeTruthy()
    expect(screen.getByText('Partially filled: 0.004')).toBeTruthy()
  })

  it('shows a quantity order\'s partial fill against its size, and an order without a price or a known time in force', () => {
    const { limitPrice: _limit, ...unpriced } = limitSell
    renderTabs('orders', { desk: { ...desk, orders: [
      { ...limitSell, status: 'partially_filled', filledQty: 1 },
      { ...unpriced, id: brandString<BrokerOrderId>('o-2'), type: 'other', timeInForce: 'opg', status: 'canceled' },
      { ...unpriced, id: brandString<BrokerOrderId>('o-3'), type: 'stop', timeInForce: 'day', stopPrice: 230, status: 'open' },
      { ...unpriced, id: brandString<BrokerOrderId>('o-4'), type: 'market', timeInForce: 'ioc', status: 'open' },
    ] } })
    expect(screen.getByText('Partial 1 / 2')).toBeTruthy()
    expect(screen.getByText('other')).toBeTruthy()
    expect(screen.getByText('opg')).toBeTruthy()
    expect(screen.getByText('Cancelled')).toBeTruthy()
    expect(screen.getByText('230.00')).toBeTruthy()
    expect(screen.getByText('day')).toBeTruthy()
    expect(screen.getByText('IOC')).toBeTruthy()
    expect(screen.getAllByText('—')).toHaveLength(2)
    cleanup()
    renderTabs('trades', { desk: { ...desk, actions: [], trades: [{ ...agentTrade, status: 'partially_filled', filledQty: 0.005 }] } })
    expect(screen.getByText('Partial 0.005 / 0.015')).toBeTruthy()
  })

  it('shows empty states', () => {
    renderTabs('positions', { desk: { ...desk, positions: [], orders: [], trades: [] } })
    expect(screen.getByText('No open positions')).toBeTruthy()
    cleanup()
    renderTabs('orders', { desk: undefined })
    expect(screen.getByText('No open orders')).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Today\'s trades 0' })).toBeTruthy()
    cleanup()
    renderTabs('trades', { desk: { ...desk, trades: [], actions: [] } })
    expect(screen.getByText('No desk orders today')).toBeTruthy()
  })
})
