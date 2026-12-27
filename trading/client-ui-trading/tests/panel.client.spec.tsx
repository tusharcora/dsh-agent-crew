// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { InputActions } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ThemeSnapshot } from '@deepseek-ai/dsh-client-ui-theme/client'
import { ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { DeskOrder } from '@deepseek-ai/dsh-experimental-trading'
import type { TradingSessionView } from '@deepseek-ai/dsh-experimental-tool-trading/types'
import type { DeskSnapshot } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChartSurface } from '../src/client/chart/surface.ts'
import { en } from '../src/client/locales.ts'
import { PanelView, type PanelViewProps, TradingPanel } from '../src/client/panel/TradingPanel.tsx'
import type { ControlOutcome, TradingPanelProps } from '../src/client/panel/face.ts'
import { type BarsState, EMPTY_BARS } from '../src/client/sources.ts'
import { createTradingViewStore } from '../src/client/view-store.ts'

afterEach(() => { cleanup(); localStorage.clear() })
const t = makeTranslate(en)
const desk: DeskSnapshot = {
  mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 1 },
  positions: [], orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1,
}
const keys = {
  refs: { keyId: 'A', secret: 'B' }, configured: { keyId: false, secret: false }, writable: true, saving: false, failed: false,
}
const bar = { t: Date.UTC(2026, 9, 6, 14), o: 1, h: 2, l: 0.5, c: 1.5, v: 9 }
const loaded: BarsState = { ...EMPTY_BARS, loaded: true, bars: [bar] }

function fakeSurface() {
  const calls: string[] = []
  let edge: () => void = () => {}
  const surface: ChartSurface = {
    setPalette() {}, setSeries() {}, setLines: (lines) => { calls.push(`lines:${lines.map(line => line.id).join(',')}`) },
    setMarkers: (markers) => { calls.push(`markers:${String(markers.length)}`) },
    setShapes: (shapes) => { calls.push(`shapes:${String(shapes.length)}`) },
    onCrosshair: () => () => {}, onReachLeft: (listener) => { edge = listener; return () => {} }, remove() {},
  }
  return { surface, calls, reachLeft: () => { edge() } }
}

function view(overrides: Partial<PanelViewProps> = {}) {
  const store = createTradingViewStore().create()
  const { surface } = fakeSurface()
  const controls = {
    halt: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })), resume: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
    flatten: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true, count: 2 })),
    closePosition: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
    cancelOrder: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
  }
  const watchlist = { add: vi.fn(async (_text: string) => undefined), remove: vi.fn(async (_symbol: string) => undefined) }
  const saveKeys = vi.fn(async (_keyId: string, _secret: string) => true)
  const loadOlder = vi.fn()
  const props: PanelViewProps = {
    t, view: store.getSnapshot(), actions: store.actions, desk, rows: [], themeKey: 'light', keys, bars: EMPTY_BARS,
    session: { focus: null, annotations: {}, fills: {}, proposals: [] }, navigation: { address: '', params: undefined, revision: 0 },
    insertText: vi.fn(() => true), loadOlder, controls, watchlist, saveKeys, openTrade: vi.fn(), createSurface: () => surface, ...overrides,
  }
  return { store, props, controls, watchlist, saveKeys, loadOlder }
}

describe('PanelView', () => {
  it('follows the agent\'s latest call unless Follow agent is off', () => {
    const { store, props } = view({ session: { focus: { ticker: 'ETH/USD', timeframe: '5m', callId: ToolCallId('c-9') }, annotations: {},
      fills: {}, proposals: [] } })
    const { rerender } = render(<PanelView {...props} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '5m', followedCallId: 'c-9' })
    store.actions.show('AAPL')
    rerender(<PanelView {...props} view={store.getSnapshot()} />)
    expect(store.getSnapshot().symbol).toBe('AAPL')
    cleanup()
    localStorage.clear()
    const off = view({ session: { focus: { ticker: 'NVDA', callId: ToolCallId('c-1') }, annotations: {}, fills: {}, proposals: [] } })
    off.store.actions.setFollow(false)
    render(<PanelView {...off.props} view={off.store.getSnapshot()} />)
    expect(off.store.getSnapshot().symbol).toBe('BTC/USD')
  })

  it('opens the symbol a tool view sent through tab navigation, once per navigation revision', () => {
    const { store, props } = view({ navigation: { address: '', params: { symbol: 'aapl', timeframe: '1D' }, revision: 2 } })
    const { rerender } = render(<PanelView {...props} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'AAPL', timeframe: '1D' })
    store.actions.show('NVDA')
    rerender(<PanelView {...props} view={store.getSnapshot()} navigation={{ address: '', params: { symbol: 'AAPL', timeframe: '1D' },
      revision: 2 }} />)
    expect(store.getSnapshot().symbol).toBe('NVDA')
    rerender(<PanelView {...props} view={store.getSnapshot()} navigation={{ address: '', params: { symbol: 'eth/usd' }, revision: 1 }} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '1D' })
    rerender(<PanelView {...props} view={store.getSnapshot()} navigation={{ address: '', params: { symbol: '../x', timeframe: '2h' },
      revision: 3 } as never} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '1D' })
    rerender(<PanelView {...props} view={store.getSnapshot()} navigation={{ address: '', params: undefined, revision: 4 }} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '1D' })
    rerender(<PanelView {...props} view={store.getSnapshot()} navigation={{ address: '', params: { timeframe: '4h' }, revision: 5 }} />)
    expect(store.getSnapshot()).toMatchObject({ symbol: 'ETH/USD', timeframe: '4h' })
  })

  it('labels an unparseable stored symbol with the stock feed', () => {
    const { store, props } = view()
    store.actions.show('../x')
    render(<PanelView {...props} view={store.getSnapshot()} />)
    expect(screen.getByText('Stocks feed: IEX')).toBeTruthy()
  })

  it('applies no navigation for a tab nobody opened by address', () => {
    const { store, props } = view({ navigation: { address: '', params: { symbol: 'AAPL' }, revision: 0 } })
    render(<PanelView {...props} />)
    expect(store.getSnapshot().symbol).toBe('BTC/USD')
  })

  it('shows the setup card only while unconfigured and saves the keys through it', () => {
    const { props, saveKeys } = view({ desk: { ...desk, status: 'unconfigured', statusReason: 'Alpaca keys not configured' } })
    render(<PanelView {...props} />)
    expect(screen.getByText('Connect Alpaca to start')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('API key ID'), { target: { value: 'PK1' } })
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: 's1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save keys' }))
    expect(saveKeys).toHaveBeenCalledWith('PK1', 's1')
    cleanup()
    render(<PanelView {...view().props} />)
    expect(screen.queryByText('Connect Alpaca to start')).toBeNull()
  })

  it('puts the selected bar into the composer as a draft and reports a busy composer', () => {
    const insertText = vi.fn(() => false)
    const { props, controls } = view({ insertText, bars: loaded })
    const { rerender } = render(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(insertText).toHaveBeenCalledWith(expect.stringMatching(/^About BTC\/USD 1h, the bar at 2026-10-06 14:00 UTC/u))
    expect(screen.getByRole('alert').textContent).toBe('The composer is busy; try again after the current message')
    insertText.mockReturnValue(true)
    rerender(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(controls.halt).not.toHaveBeenCalled()
  })

  it('lists the agent\'s annotations for the charted symbol and draws its fills, orders, and annotations on the chart', () => {
    const fake = fakeSurface()
    const { store, props } = view({
      bars: loaded, createSurface: () => fake.surface,
      desk: { ...desk, orders: [{ id: 'o-1' as DeskOrder['id'], symbol: { ticker: 'BTC/USD', assetClass: 'crypto' }, side: 'buy',
        type: 'limit', qty: 1, limitPrice: 1.2, timeInForce: 'gtc', status: 'open', filledQty: 0 }] },
      session: { focus: null, fills: { 'BTC/USD': [{ t: bar.t + 60_000, side: 'buy', price: 1.5, qty: 1 }] }, proposals: [],
        annotations: {
          'BTC/USD': [{ kind: 'level', label: 'Support', price: 62_000 }, { kind: 'zone', label: 'Demand', low: 1, high: 2 }],
        } },
    })
    const { rerender } = render(<PanelView {...props} />)
    expect(screen.getByText('Support')).toBeTruthy()
    expect(fake.calls).toContain('lines:order:o-1,annotation:0')
    expect(fake.calls).toContain('markers:1')
    expect(fake.calls).toContain('shapes:1')
    fireEvent.click(screen.getByRole('button', { name: 'Hide annotations' }))
    rerender(<PanelView {...props} view={store.getSnapshot()} />)
    expect(fake.calls.at(-2)).toBe('lines:order:o-1')
    expect(fake.calls.at(-1)).toBe('shapes:0')
    cleanup()
    render(<PanelView {...view({ session: undefined, desk: undefined }).props} />)
    expect(screen.getByText('No annotations on BTC/USD')).toBeTruthy()
  })

  it('loads one older page at a time when the chart nears its first bar', () => {
    const fake = fakeSurface()
    const { props, loadOlder } = view({ bars: loaded, createSurface: () => fake.surface })
    const { rerender } = render(<PanelView {...props} />)
    fake.reachLeft()
    expect(loadOlder).toHaveBeenCalledExactlyOnceWith('BTC/USD|1h')
    for (const bars of [{ ...loaded, loadingOlder: true }, { ...loaded, complete: true }, EMPTY_BARS]) {
      rerender(<PanelView {...props} bars={bars} />)
      fake.reachLeft()
    }
    expect(loadOlder).toHaveBeenCalledTimes(1)
  })

  it('confirms Cancel all & flatten before sending it and shows the outcome', async () => {
    const { props, controls } = view()
    render(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel all & flatten' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel all & flatten' }))
    expect(screen.getByRole('dialog', { name: 'Cancel all orders and close all positions?' })).toBeTruthy()
    expect(controls.flatten).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await vi.waitFor(() => { expect(screen.getByRole('status').textContent).toBe('Sent 2 closing orders') })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(controls.flatten).toHaveBeenCalledTimes(1)
  })

  it('reports a flatten without a count as zero closing orders', async () => {
    const { props, controls } = view()
    controls.flatten.mockResolvedValueOnce({ ok: true })
    render(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel all & flatten' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await vi.waitFor(() => { expect(screen.getByRole('status').textContent).toBe('Sent 0 closing orders') })
  })

  it('shows the bottom tabs, switches them through the view store, and shows a refused Close\'s reason', async () => {
    const position = { symbol: { assetClass: 'equity' as const, ticker: 'AAPL' }, qty: 2, qtyAvailable: 2, avgEntryPrice: 230,
      currentPrice: 231, marketValue: 462, unrealizedPl: 2 }
    const { store, props, controls } = view({ desk: { ...desk, positions: [position] } })
    controls.closePosition.mockResolvedValueOnce({ ok: false, message: 'no position in AAPL' })
    render(<PanelView {...props} />)
    expect(screen.getByRole('tab', { name: 'Positions 1' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.click(screen.getByRole('tab', { name: 'Orders 0' }))
    expect(store.getSnapshot().tab).toBe('orders')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('no position in AAPL') })
    expect(controls.closePosition).toHaveBeenCalledWith('AAPL')
    expect(controls.cancelOrder).not.toHaveBeenCalled()
  })

  it('shows a refused Halt\'s reason, resumes a halted desk, and keeps an invalid typed symbol out of the chart', async () => {
    const { store, props, controls } = view()
    controls.halt.mockResolvedValueOnce({ ok: false, message: 'Alpaca keys not configured' })
    const { rerender } = render(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: 'Halt trading' }))
    await vi.waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Alpaca keys not configured') })
    rerender(<PanelView {...props} desk={{ ...desk, status: 'halted', statusReason: 'halted from the Trading panel' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Resume trading' }))
    await vi.waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(controls.resume).toHaveBeenCalledTimes(1)
    fireEvent.change(screen.getByRole('textbox', { name: 'Symbol' }), { target: { value: '../x' } })
    fireEvent.submit(screen.getByRole('search'))
    expect(store.getSnapshot().symbol).toBe('BTC/USD')
    expect(screen.getByRole('alert').textContent).toBe('../x is not a symbol')
    fireEvent.change(screen.getByRole('textbox', { name: 'Symbol' }), { target: { value: 'tsla' } })
    fireEvent.submit(screen.getByRole('search'))
    expect(store.getSnapshot().symbol).toBe('TSLA')
  })

  it('drives the view store from the watchlist and the toolbar and edits the watchlist through its actions', async () => {
    const { store, props, watchlist } = view({ rows: [{ symbol: 'AAPL', assetClass: 'equity', last: 1, stale: false }] })
    const { rerender } = render(<PanelView {...props} />)
    fireEvent.click(screen.getByRole('button', { name: /^AAPL/u }))
    expect(store.getSnapshot().symbol).toBe('AAPL')
    rerender(<PanelView {...props} view={store.getSnapshot()} />)
    expect(screen.getByText('Stocks feed: IEX')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL' }))
    expect(watchlist.remove).toHaveBeenCalledWith('AAPL')
    fireEvent.change(screen.getByPlaceholderText('AAPL or BTC/USD'), { target: { value: 'msft' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Add symbol' }))
    expect(watchlist.add).toHaveBeenCalledWith('msft')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse watchlist' }))
    fireEvent.click(screen.getByRole('button', { name: '4h' }))
    fireEvent.click(screen.getByRole('button', { name: 'Indicators' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'SMA 20' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Follow agent' }))
    expect(store.getSnapshot()).toMatchObject({ watchCollapsed: true, timeframe: '4h', indicators: ['ema', 'rsi', 'sma'], follow: false })
  })
})

describe('TradingPanel', () => {
  it('reads its hooks and renders the panel', () => {
    const store = createTradingViewStore().create()
    const projection: TradingSessionView = { focus: null, annotations: {}, fills: {}, proposals: [] }
    const bars = createSnapshotStore(loaded)
    const useProjection = ((_key: 'trading', select?: (value: TradingSessionView | undefined) => unknown) =>
      (select === undefined ? projection : select(projection))) as TradingPanelProps['useProjection']
    const useBars = ((key: string, select: (value: BarsState | undefined) => unknown) =>
      bindSnapshotSelector(key === 'BTC/USD|1h' ? bars : createSnapshotStore<BarsState | undefined>(undefined))(select)
    ) as TradingPanelProps['useBars']
    const useTabInfo = (() => ({ tab: { navigation: { address: '', params: undefined, revision: 0 } } })) as TradingPanelProps['useTabInfo']
    const insertText = vi.fn(() => true)
    const span = { start: 0, end: 0, draftRev: 1 }
    const captureInsertion = vi.fn(() => span)
    const { props } = view()
    const panelProps = {
      ...props, useStore: bindSnapshotSelector(store), actions: store.actions,
      useDesk: bindSnapshotSelector(createSnapshotStore<DeskSnapshot | undefined>(desk)),
      useWatch: bindSnapshotSelector(createSnapshotStore([])),
      useTheme: bindSnapshotSelector(createSnapshotStore<ThemeSnapshot>({ preference: 'light', fontSize: 14,
        active: { id: 'light', colorScheme: 'light', tokens: {} }, themes: [], revision: 3 })),
      useKeys: bindSnapshotSelector(createSnapshotStore(keys)), useBars, useProjection, useTabInfo,
      inputActions: { insertText, captureInsertion } as Partial<InputActions> as InputActions,
    } as Partial<TradingPanelProps> as TradingPanelProps
    const { rerender } = render(<TradingPanel {...panelProps} />)
    expect(screen.getByText('PAPER')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask about this bar' }))
    expect(insertText).toHaveBeenCalledWith(expect.stringMatching(/^About BTC\/USD 1h/u), span)
    store.actions.show('AAPL')
    rerender(<TradingPanel {...panelProps} />)
    expect(screen.getByText('Loading bars…')).toBeTruthy()
  })
})
