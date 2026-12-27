// @vitest-environment jsdom
/**
 * The trading tool views: the bars card, the order card with its live status, the account and positions tables, annotations,
 * and denials.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ProposalView } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import { AnnotateToolView } from '../src/client/toolviews/AnnotateToolView.tsx'
import { BarsToolView } from '../src/client/toolviews/BarsToolView.tsx'
import { MiniCandles } from '../src/client/toolviews/MiniCandles.tsx'
import { indicatorLabel } from '../src/client/chart/model.ts'
import { OrderToolView, type TradingProjectionSeat } from '../src/client/toolviews/OrderToolView.tsx'
import { AccountToolView, PositionsToolView } from '../src/client/toolviews/TableToolViews.tsx'

afterEach(cleanup)
const t = makeTranslate(en)
const result = (name: string, argsRaw: string, meta: unknown, extra: Partial<ToolResultNode> = {}): ToolResultNode => ({
  kind: 'tool-result', seq: 1, time: 1, callId: 'call-1', name, args: {} as ToolResultNode['args'], call: { name, argsRaw }, callTime: 0,
  content: [{ type: 'text', text: 'ok' }], isError: false, meta, subCalls: [], ...extra,
})
const started = (name: string, argsRaw: string) => ({ phase: 'start' as const, callId: 'call-1', name, turn: 1, step: 1, time: 1,
  subCalls: [], args: {} as ToolResultNode['args'], argsRaw })
const preparing = (name: string) => ({ phase: 'preparing' as const, callId: 'call-1', name, turn: 1, step: 1, time: 1,
  subCalls: [], args: {} as ToolResultNode['args'] })
const denied = (name: string, text: string) => result(name, '{}', undefined, { isError: true, content: [{ type: 'text', text }] })
const bars = Array.from({ length: 5 }, (_, i) => [Date.UTC(2026, 9, 6, 10 + i), 100 + i, 102 + i, 99 + i, 101 + i, 7])

describe('BarsToolView', () => {
  it('renders the mini chart, the summary, and the indicator values, and opens the symbol in the panel', () => {
    const openChart = vi.fn()
    render(<BarsToolView callId="call-1" toolName="get_bars" t={t} openChart={openChart}
      block={result('get_bars', '{"symbol":"BTC/USD","timeframe":"1h"}', { symbol: 'BTC/USD', timeframe: '1h', bars,
        summary: { last: 105, high: 106, low: 99, changePct: 4.95, swingHighs: [], swingLows: [] },
        indicators: { ema20: 103.2, rsi14: 61.5 } })} />)
    expect(screen.getByText('BTC/USD · 1h · 5 bars')).toBeTruthy()
    expect(screen.getByText('Last 105.00 · change +4.95%')).toBeTruthy()
    expect(screen.getByText('EMA 20 103.20')).toBeTruthy()
    expect(screen.getByText('RSI 14 61.50')).toBeTruthy()
    expect(screen.queryByText(/feed/u)).toBeNull()
    expect(screen.getByRole('img', { name: 'BTC/USD · 1h · 5 bars' }).querySelectorAll('rect')).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Open in panel' }))
    expect(openChart).toHaveBeenCalledWith('BTC/USD', '1h')
  })

  it('labels the stock feed and shows every indicator the call asked for', () => {
    render(<BarsToolView callId="call-1" toolName="get_bars" t={t} openChart={() => {}}
      block={result('get_bars', '{}', { symbol: 'AAPL', timeframe: '1D', bars: [], summary: null, feed: 'iex',
        indicators: { sma20: 101, macd: { macd: 0.5, signal: 0.4, histogram: 0.1 },
          bollinger: { upper: 110, middle: 100, lower: 90 } } })} />)
    expect(screen.getByText('Stocks feed: IEX')).toBeTruthy()
    expect(screen.getByText('SMA 20 101.00')).toBeTruthy()
    // The same text as the chart legend prints for these values.
    expect(screen.getByText(indicatorLabel(t, { key: 'macd', parts: [0.5, 0.4] }))).toBeTruthy()
    expect(screen.getByText('MACD 12, 26, 9 0.5 / 0.4')).toBeTruthy()
    expect(screen.getByText('Bollinger 20, 2 110.00 / 100.00 / 90.00')).toBeTruthy()
    const texts = [...document.querySelectorAll('[data-trading-tool] span')].map(span => span.textContent ?? '')
    expect(texts.filter(text => /\d{2}, /u.test(text)))
      .toEqual(['Bollinger 20, 2 110.00 / 100.00 / 90.00', 'MACD 12, 26, 9 0.5 / 0.4'])
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByText(/^Last/u)).toBeNull()
    cleanup()
    render(<BarsToolView callId="call-1" toolName="get_bars" t={t} openChart={() => {}}
      block={result('get_bars', '{}', { symbol: 'AAPL', timeframe: '1D', bars: [], summary: null, feed: 'sip',
        indicators: { macd: { macd: 1, signal: null, histogram: null }, bollinger: { upper: null, middle: null, lower: null } } })} />)
    expect(screen.getByText('Stocks feed: SIP')).toBeTruthy()
    expect(screen.queryByText(/MACD|Bollinger/u)).toBeNull()
  })

  it('shows running and denied states, and falls back to the arguments without metadata', () => {
    const openChart = vi.fn()
    const { rerender } = render(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart}
      block={started('get_bars', '{"symbol":"AAPL","timeframe":"1D"}')} />)
    expect(screen.getByText('Running…')).toBeTruthy()
    rerender(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart} block={preparing('get_bars')} />)
    expect(screen.getByText('Running…')).toBeTruthy()
    rerender(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart} block={denied('get_bars', 'Error: no keys')} />)
    expect(screen.getByText('get_bars · denied')).toBeTruthy()
    expect(screen.getByText('no keys')).toBeTruthy()
    rerender(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart}
      block={result('get_bars', '{"symbol":"AAPL","timeframe":"1D"}', { symbol: 'AAPL' })} />)
    expect(screen.getByText('AAPL · 1D')).toBeTruthy()
    expect(screen.queryByText(/bars?$/u)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open in panel' }))
    expect(openChart).toHaveBeenCalledWith('AAPL', '1D')
    rerender(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart}
      block={result('get_bars', '{"symbol":"AAPL","timeframe":"2h"}', undefined)} />)
    expect(screen.getByText('AAPL')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open in panel' }))
    expect(openChart).toHaveBeenLastCalledWith('AAPL', undefined)
    rerender(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={openChart}
      block={{ ...result('get_bars', '', undefined), call: null }} />)
    expect(screen.getByText('Bars')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Open in panel' })).toBeNull()
  })

  it('counts one bar in the singular', () => {
    render(<BarsToolView callId="c" toolName="get_bars" t={t} openChart={() => {}}
      block={result('get_bars', '{}', { symbol: 'AAPL', timeframe: '1D', bars: bars.slice(0, 1), summary: null, indicators: {} })} />)
    expect(screen.getByText('AAPL · 1D · 1 bar')).toBeTruthy()
  })

  it('draws a flat series and empty rows without failing', () => {
    render(<>
      <MiniCandles label="mixed" rows={[[1, 5, 5, 5, 5, 0], [2, 6, 7, 4, 5, 1], [3]]} />
      <MiniCandles label="flat" rows={[[1, 5, 5, 5, 5, 0], [2, 5, 5, 5, 5, 0]]} />
    </>)
    const rects = screen.getByRole('img', { name: 'mixed' }).querySelectorAll('rect')
    expect(rects).toHaveLength(3)
    expect([...rects].map(rect => rect.getAttribute('height'))).toEqual(['1', expect.any(String), '1'])
    expect([...screen.getByRole('img', { name: 'flat' }).querySelectorAll('rect')].map(rect => rect.getAttribute('y'))).toEqual(['4', '4'])
  })
})

describe('OrderToolView', () => {
  const view = (patch: Partial<ProposalView>): ProposalView => ({
    callId: ToolCallId('call-1'), phase: 'pending', filledQty: 0,
    proposal: { kind: 'order', proposalId: 'p-1' as never, source: 'dsh-agent', mode: 'paper',
      order: { symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, side: 'buy', qty: 0.015, type: 'market', timeInForce: 'gtc' },
      rationale: 'r', quote: { bid: 1, ask: 2 }, marketOpen: true, referencePrice: 62_832, estimatedNotional: 942.48, equityPct: 0.0094,
      reduceOnly: false, plan: { type: 'limit', limitPrice: 63_460.32, timeInForce: 'ioc', capped: true }, priceIncrement: 0.01,
      checks: [] },
    ...patch,
  })
  const projection = (value: ProposalView | undefined): TradingProjectionSeat =>
    ((_key: 'trading', select: (v: { proposals: ProposalView[] } | undefined) => unknown) =>
      select({ proposals: value === undefined ? [] : [{ ...value, callId: ToolCallId('other') }, value] })) as never
  const report = { proposalId: 'p-1', orderId: 'o-1', symbol: 'BTC/USD', side: 'buy', type: 'limit', timeInForce: 'ioc', status: 'open',
    filledQty: 0, capped: true, qty: 0.015, limitPrice: 63_460.32 }
  const line = 'BUY 0.015 BTC/USD · market · GTC'
  const order = (patch: Partial<ProposalView>, block: ToolResultNode | ReturnType<typeof started>, toolName = 'place_order') =>
    <OrderToolView callId="call-1" toolName={toolName} t={t} useProjection={projection(view(patch))} block={block} />

  it('renders the whole order while pending and a live status chip after submission', () => {
    const { rerender } = render(order({}, started('place_order', '{}')))
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.getByText('Sent as a limit capped at 63,460.32 (IOC) so the fill stays within 1.00% of the approved price')).toBeTruthy()
    expect(screen.getByText('Est. cost $942.48')).toBeTruthy()
    rerender(order({ phase: 'submitted', status: 'open' }, result('place_order', '{}', report)))
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(order({ phase: 'submitted', status: 'partially_filled', filledQty: 0.008 }, result('place_order', '{}', report)))
    expect(screen.getByText('Partial 0.008 / 0.015')).toBeTruthy()
    rerender(order({ phase: 'submitted', status: 'filled', filledQty: 0.015, filledAvgPrice: 62_831 }, result('place_order', '{}', report)))
    expect(screen.getByText('Filled @ 62,831.00')).toBeTruthy()
    for (const [status, text] of [['canceled', 'Cancelled'], ['rejected', 'Rejected'], ['expired', 'Expired']] as const) {
      rerender(order({ phase: 'submitted', status }, result('place_order', '{}', report)))
      expect(screen.getByText(text)).toBeTruthy()
    }
    rerender(order({ phase: 'submitted' }, result('place_order', '{}', undefined)))
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(order({ phase: 'approved' }, result('place_order', '{}', undefined)))
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.queryByText('Submitted')).toBeNull()
  })

  it('shows a notional order in dollars and its partial fill without a share total, and a bracket', () => {
    const notional = view({ phase: 'submitted', status: 'partially_filled', filledQty: 1.2, proposal: { ...view({}).proposal,
      order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', notional: 500, type: 'market', timeInForce: 'day' },
      plan: { type: 'market', timeInForce: 'day', capped: false } } as never })
    const { rerender } = render(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(notional)}
      block={result('place_order', '{}', { ...report, qty: 1.2, notional: 500 })} />)
    expect(screen.getByText('BUY $500.00 of AAPL · market · day')).toBeTruthy()
    expect(screen.getByText('Sent as a market order (day)')).toBeTruthy()
    expect(screen.getByText('Partially filled: 1.2')).toBeTruthy()
    expect(screen.queryByText(/BUY 0 |\/ /u)).toBeNull()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={result('place_order', '{}', { ...report, qty: undefined, limitPrice: undefined, type: 'market', notional: 500,
        status: 'partially_filled', filledQty: 1.2 })} />)
    expect(screen.getByText('BUY $500.00 of BTC/USD · market · IOC')).toBeTruthy()
    expect(screen.getByText('Partially filled: 1.2')).toBeTruthy()
    const bracket = view({ proposal: { ...view({}).proposal, order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', qty: 2,
      type: 'limit', limitPrice: 230, timeInForce: 'day', bracket: { takeProfit: 250, stopLoss: 220 } },
    plan: { type: 'limit', limitPrice: 230, timeInForce: 'day', capped: false } } as never })
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(bracket)}
      block={started('place_order', '{}')} />)
    expect(screen.getByText('BUY 2 AAPL · limit 230.00 · day')).toBeTruthy()
    expect(screen.getByText('Bracket: take profit 250.00 · stop loss 220.00')).toBeTruthy()
    expect(screen.getByText('Sent as proposed (limit, day)')).toBeTruthy()
  })

  it('falls back to the persisted report with the whole order, and labels a queued stock order', () => {
    const { rerender } = render(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={result('place_order', '{}', { ...report, status: 'filled', filledQty: 0.015, filledAvgPrice: 62_831 })} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · limit 63,460.32 · IOC')).toBeTruthy()
    expect(screen.getByText('Filled @ 62,831.00')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={result('place_order', '{}', { ...report, status: 'filled' })} />)
    expect(screen.getByText('Filled @ —')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={started('place_order', '{}')} />)
    expect(screen.getByText('Running…')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={result('place_order', '{}', { malformed: true })} />)
    expect(screen.queryByText('Submitted')).toBeNull()
    const closed = view({ phase: 'submitted', status: 'open', proposal: { ...view({}).proposal, marketOpen: false,
      order: { symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', qty: 2, type: 'limit', limitPrice: 230,
        timeInForce: 'day' } } as never })
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(closed)}
      block={result('place_order', '{}', report)} />)
    expect(screen.getByText('Proposed while the market was closed')).toBeTruthy()
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection({ ...closed, status: 'filled' })}
      block={result('place_order', '{}', report)} />)
    expect(screen.getByText('Proposed while the market was closed')).toBeTruthy()
    expect(screen.getByText('Filled @ —')).toBeTruthy()
  })

  it('never shows a status the desk does not know', () => {
    const { rerender } = render(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={result('place_order', '{}', { ...report, status: 'pending_new' })} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · limit 63,460.32 · IOC')).toBeTruthy()
    expect(document.querySelector('[data-trading-tool] > span:last-child')?.textContent)
      .toBe('BUY 0.015 BTC/USD · limit 63,460.32 · IOC')
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t}
      useProjection={projection(view({ phase: 'submitted', status: 'held' as never }))}
      block={result('place_order', '{}', { ...report, status: 'filled', filledQty: 0.015, filledAvgPrice: 62_831 })} />)
    expect(screen.getByText('Filled @ 62,831.00')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t}
      useProjection={projection(view({ phase: 'submitted', status: 'held' as never }))}
      block={result('place_order', '{}', { ...report, status: 'pending_new' })} />)
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t}
      useProjection={projection(view({ phase: 'approved', status: 'held' as never }))}
      block={result('place_order', '{}', { ...report, status: 'pending_new' })} />)
    expect(screen.queryByText(/Submitted|Filled|Partial|Cancel|Rejected|Expired/u)).toBeNull()
  })

  it('reads an unreadable recorded proposal as absent and uses the report', () => {
    const broken = view({ phase: 'submitted', status: 'open', proposal: { ...view({}).proposal, order: { symbol: null } } as never })
    const { rerender } = render(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(broken)}
      block={result('place_order', '{}', report)} />)
    expect(screen.getByText('BUY 0.015 BTC/USD · limit 63,460.32 · IOC')).toBeTruthy()
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(broken)}
      block={started('place_order', '{}')} />)
    expect(screen.getByText('Running…')).toBeTruthy()
    const unknownKind = view({ phase: 'submitted', proposal: { kind: 'swap', order: null } as never })
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(unknownKind)}
      block={result('place_order', '{}', { ...report, symbol: '' })} />)
    expect(screen.queryByText(/BTC\/USD/u)).toBeNull()
    expect(screen.getByText('Submitted')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t}
      useProjection={projection(view({ proposal: { kind: 'order', order: null } as never }))} block={started('place_order', '{}')} />)
    expect(screen.getByText('Running…')).toBeTruthy()
    const bare = view({ proposal: { kind: 'order', order: view({}).proposal.order } as never })
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(bare)}
      block={started('place_order', '{}')} />)
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.queryByText(/Sent as|Est\. cost/u)).toBeNull()
  })

  it('names the whole order a cancellation targets, with its bracket exits, before and after the result', () => {
    const target = { id: 'o-7', symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', type: 'limit', timeInForce: 'gtc', qty: 2,
      limitPrice: 230, filledQty: 0, status: 'open',
      legs: [{ id: 'o-8', symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', type: 'stop', timeInForce: 'gtc', qty: 2,
        stopPrice: 220, filledQty: 0, status: 'open' }, { side: 'hold' }] }
    const cancel = view({
      proposal: { kind: 'cancel', proposalId: 'p-3', source: 'dsh-agent', mode: 'paper', rationale: 'r', order: target } as never,
    })
    const head = 'Cancel BUY 2 AAPL · limit 230.00 · GTC (order o-7), 0 filled'
    const { rerender } = render(<OrderToolView callId="call-1" toolName="cancel_order" t={t} useProjection={projection(cancel)}
      block={started('cancel_order', '{}')} />)
    expect(screen.getByText(head)).toBeTruthy()
    expect(screen.getByText('Bracket exit: SELL 2 AAPL · stop 220.00 · GTC')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="cancel_order" t={t} useProjection={projection({ ...cancel, phase: 'cancelled' })}
      block={result('cancel_order', '{}', { ...report, orderId: 'o-7', status: 'cancel_requested' })} />)
    expect(screen.getByText(head)).toBeTruthy()
    expect(screen.getByText('Cancellation requested')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="cancel_order" t={t} useProjection={projection(undefined)}
      block={result('cancel_order', '{}', { ...report, status: 'cancel_requested' })} />)
    expect(screen.getByText('Cancel BUY 0.015 BTC/USD · limit 63,460.32 · IOC (order o-1), 0 filled')).toBeTruthy()
    expect(screen.getByText('Cancellation requested')).toBeTruthy()
    const unnamed = view({ proposal: { kind: 'cancel', order: { ...target, id: 7, filledQty: 'x', legs: undefined } } as never })
    rerender(<OrderToolView callId="call-1" toolName="cancel_order" t={t} useProjection={projection(unnamed)}
      block={started('cancel_order', '{}')} />)
    expect(screen.getByText('Cancel BUY 2 AAPL · limit 230.00 · GTC (order —), — filled')).toBeTruthy()
  })

  it('shows every denial reason, with the order when the log recorded it', () => {
    const { rerender } = render(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(undefined)}
      block={denied('place_order', 'Error: order-notional: $3,201 > $1,000\nposition-size: 31% > 20%')} />)
    expect(screen.getByText('place_order · denied')).toBeTruthy()
    expect(screen.getByText('order-notional: $3,201 > $1,000')).toBeTruthy()
    expect(screen.getByText('position-size: 31% > 20%')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(view({ phase: 'rejected' }))}
      block={denied('place_order', 'Error: the user rejected tool "place_order"')} />)
    expect(screen.getByText(line)).toBeTruthy()
    expect(screen.getByText('the user rejected tool "place_order"')).toBeTruthy()
    rerender(<OrderToolView callId="call-1" toolName="place_order" t={t} useProjection={projection(view({ phase: 'failed' }))}
      block={denied('place_order', 'Error: price moved; propose again; cash: $90 < $942')} />)
    expect(screen.getByText('price moved; propose again; cash: $90 < $942')).toBeTruthy()
  })
})

describe('tables and annotations', () => {
  it('cleans and clamps a raw label the way the host stores it', () => {
    const long = `Resistance\u202E ${'x'.repeat(100)}\nsecond line`
    render(<AnnotateToolView callId="n" toolName="annotate_chart" t={t} openChart={() => {}}
      block={result('annotate_chart', JSON.stringify({ symbol: 'AAPL', action: 'draw', annotations: [{ type: 'level', label: long }] }),
        { ticker: 'AAPL', action: 'draw', count: 1 })} />)
    const label = Array.from('Resistance  '.replace(/\s+/gu, ' ') + 'x'.repeat(100)).slice(0, 80).join('')
    expect(screen.getByText(`Agent: ${label}`)).toBeTruthy()
    expect(Array.from(label)).toHaveLength(80)
  })

  it('renders the account, positions, and annotation results', () => {
    const openChart = vi.fn()
    render(<>
      <AccountToolView callId="a" toolName="get_account" t={t} block={result('get_account', '{}', { mode: 'paper', status: 'ready',
        equity: 100_240.18, cash: 50_000, buyingPower: 61_402.55, dayPl: 212.4, dayPlPct: 0.21, tradingBlocked: false })} />
      <PositionsToolView callId="p" toolName="get_positions" t={t} block={result('get_positions', '{}', [{ symbol: 'AAPL', qty: 2,
        qtyAvailable: 2, avgEntryPrice: 228.1, currentPrice: 231.42, marketValue: 462.84, unrealizedPl: 6.64 },
      { symbol: 'BTC/USD', qty: 0.01, qtyAvailable: 0.01, avgEntryPrice: 63_000, currentPrice: 62_000, marketValue: 620,
        unrealizedPl: -10 }])} />
      <AnnotateToolView callId="n" toolName="annotate_chart" t={t} openChart={openChart}
        block={result('annotate_chart', JSON.stringify({ symbol: 'btcusd', action: 'draw', annotations: [
          { type: 'level', label: 'Support', price: 62_000 }, { type: 'zone', label: 'Supply', low: 64_000, high: 65_000 },
          { type: 'note' }, { type: 'note', label: ' \u202E\n ' },
        ] }), { ticker: 'BTC/USD', action: 'draw', count: 2 })} />
    </>)
    expect(screen.getByText('PAPER')).toBeTruthy()
    expect(screen.getByText('Ready')).toBeTruthy()
    expect(screen.getByText('$100,240.18')).toBeTruthy()
    expect(screen.getByText('+$212.40 +0.21%')).toBeTruthy()
    expect(screen.getByText('$61,402.55')).toBeTruthy()
    expect(screen.getByText('+$6.64')).toBeTruthy()
    expect(screen.getByText('−$10.00')).toBeTruthy()
    expect(screen.getByText('Drew 2 annotations on BTC/USD')).toBeTruthy()
    expect(screen.getByText('Agent: Support')).toBeTruthy()
    expect(screen.getByText('Agent: Supply')).toBeTruthy()
    expect(document.querySelectorAll('li')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Show on chart' }))
    expect(openChart).toHaveBeenCalledWith('BTC/USD')
  })

  it('renders running, empty, unreadable, cleared, and denied states', () => {
    render(<>
      <AccountToolView callId="a" toolName="get_account" t={t} block={started('get_account', '{}')} />
      <PositionsToolView callId="p" toolName="get_positions" t={t} block={result('get_positions', '{}', [])} />
      <AnnotateToolView callId="n" toolName="annotate_chart" t={t} openChart={() => {}}
        block={result('annotate_chart', '{}', { ticker: 'AAPL', action: 'clear', count: 0 })} />
      <AccountToolView callId="b" toolName="get_account" t={t} block={denied('get_account', 'Error: Alpaca keys not configured')} />
    </>)
    expect(screen.getByText('Running…')).toBeTruthy()
    expect(screen.getByText('No open positions')).toBeTruthy()
    expect(screen.getByText('Cleared annotations on AAPL')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show on chart' })).toBeNull()
    expect(screen.getByText('Alpaca keys not configured')).toBeTruthy()
    cleanup()
    const { container } = render(<>
      <AccountToolView callId="a" toolName="get_account" t={t} block={result('get_account', '{}', { mode: 'live', status: 'halted',
        equity: 1, cash: 1, buyingPower: 1, dayPl: -1, dayPlPct: -0.5 })} />
      <PositionsToolView callId="p" toolName="get_positions" t={t} block={result('get_positions', '{}', { rows: 'x' })} />
      <PositionsToolView callId="q" toolName="get_positions" t={t} block={started('get_positions', '{}')} />
      <PositionsToolView callId="r" toolName="get_positions" t={t} block={denied('get_positions', 'Error: down')} />
      <AccountToolView callId="c" toolName="get_account" t={t} block={result('get_account', '{}', undefined)} />
      <AnnotateToolView callId="n" toolName="annotate_chart" t={t} openChart={() => {}} block={result('annotate_chart', '{}', undefined)} />
      <AnnotateToolView callId="o" toolName="annotate_chart" t={t} openChart={() => {}} block={started('annotate_chart', '{}')} />
      <AnnotateToolView callId="d" toolName="annotate_chart" t={t} openChart={() => {}} block={denied('annotate_chart', 'Error: bad')} />
      <AnnotateToolView callId="e" toolName="annotate_chart" t={t} openChart={() => {}}
        block={{ ...result('annotate_chart', '', { ticker: 'AAPL', action: 'draw', count: 1 }), call: null }} />
    </>)
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.getByText('Halted')).toBeTruthy()
    expect(screen.getByText('−$1.00 −0.50%')).toBeTruthy()
    expect(screen.queryByText('No open positions')).toBeNull()
    expect(screen.getAllByText('Running…')).toHaveLength(2)
    expect(screen.getByText('down')).toBeTruthy()
    expect(screen.getByText('bad')).toBeTruthy()
    expect(screen.getByText('Drew 1 annotation on AAPL')).toBeTruthy()
    expect(container.querySelectorAll('[data-trading-tool="annotate_chart"]')).toHaveLength(3)
  })
})
