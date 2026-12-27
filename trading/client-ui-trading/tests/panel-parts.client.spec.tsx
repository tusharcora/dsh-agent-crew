// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { DeskAccount, DeskSnapshot } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountBar } from '../src/client/panel/AccountBar.tsx'
import { AnnotationList } from '../src/client/panel/AnnotationList.tsx'
import { ChartToolbar } from '../src/client/panel/ChartToolbar.tsx'
import { Confirm, FlattenConfirm, NoticeLine, outcomeNotice } from '../src/client/panel/Confirm.tsx'
import { KeysForm } from '../src/client/panel/KeysForm.tsx'
import { SetupCard } from '../src/client/panel/SetupCard.tsx'
import { Watchlist } from '../src/client/panel/Watchlist.tsx'
import { en } from '../src/client/locales.ts'

afterEach(cleanup)
const t = makeTranslate(en)
const account: DeskAccount = {
  equity: 100_240.18, cash: 1, buyingPower: 61_402.55, lastEquity: 100_027.78, dayPl: 212.4, dayPlPct: 0.2123, tradingBlocked: false,
}
const desk: DeskSnapshot = {
  mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 2, equityLimit: 30, crypto: 2 }, account,
  positions: [], orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1,
}
const { account: _account, ...accountless } = desk
const noop = () => {}

describe('AccountBar', () => {
  it('shows PAPER, equity, day P&L, buying power, and Halt; LIVE and Resume when live and halted; Cancel all & flatten in its menu', () => {
    const onHalt = vi.fn(), onResume = vi.fn(), onFlatten = vi.fn()
    const { rerender } = render(<AccountBar desk={desk} onHalt={onHalt} onResume={onResume} onFlatten={onFlatten} t={t} />)
    expect(screen.getByText('PAPER')).toBeTruthy()
    expect(screen.getByText('$100,240.18')).toBeTruthy()
    expect(screen.getByText('+$212.40 +0.21%')).toBeTruthy()
    expect(screen.getByText('$61,402.55')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Halt trading' }))
    expect(onHalt).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Cancel all & flatten' }))
    expect(onFlatten).toHaveBeenCalled()
    expect(screen.queryByRole('menuitem', { name: 'Cancel all & flatten' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'More account actions' }))
    const halted: DeskSnapshot = { ...desk, mode: 'live', status: 'halted', statusReason: 'halted from the Trading panel',
      account: { ...account, dayPl: -5, dayPlPct: -0.005 } }
    rerender(<AccountBar desk={halted} onHalt={onHalt} onResume={onResume} onFlatten={onFlatten} t={t} />)
    expect(screen.getByText('LIVE')).toBeTruthy()
    expect(screen.getByText('−$5.00 −0.01%')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toBe('Trading halted: halted from the Trading panel')
    fireEvent.click(screen.getByRole('button', { name: 'Resume trading' }))
    expect(onResume).toHaveBeenCalled()
  })

  it('states why the account is unavailable, blocked, or not connected, and shows dashes while loading', () => {
    const { rerender } = render(<AccountBar desk={{ ...accountless, error: 'down' }} onHalt={noop} onResume={noop} onFlatten={noop}
      t={t} />)
    expect(screen.getByRole('status').textContent).toBe('Account unavailable: down')
    expect(screen.getAllByText('—')).toHaveLength(3)
    rerender(<AccountBar desk={{ ...desk, status: 'blocked', statusReason: 'margin' }} onHalt={noop} onResume={noop} onFlatten={noop}
      t={t} />)
    expect(screen.getByRole('status').textContent).toBe('New orders blocked: margin')
    rerender(<AccountBar desk={{ ...accountless, status: 'unconfigured', statusReason: 'Alpaca keys not configured' }} onHalt={noop}
      onResume={noop} onFlatten={noop} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('Not connected: Alpaca keys not configured')
    rerender(<AccountBar desk={{ ...desk, status: 'blocked', statusReason: 'margin', disconnected: true }} onHalt={noop} onResume={noop}
      onFlatten={noop} t={t} />)
    expect(screen.getByRole('status').textContent).toBe('Connection to the desk lost — reconnecting…')
    rerender(<AccountBar desk={undefined} onHalt={noop} onResume={noop} onFlatten={noop} t={t} />)
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText('PAPER')).toBeNull()
    expect(screen.queryByText('LIVE')).toBeNull()
  })
})

describe('Watchlist', () => {
  const rows = [
    { symbol: 'BTC/USD', assetClass: 'crypto' as const, last: 62_825, changePct: 1.84, marketOpen: true, stale: false },
    { symbol: 'AAPL', assetClass: 'equity' as const, last: 231.42, changePct: -0.41, marketOpen: false, stale: true },
    { symbol: 'MSFT', assetClass: 'equity' as const, stale: false, error: 'the market-data plan allows 30 stock symbols at once' },
    { symbol: 'NVDA', assetClass: 'equity' as const, last: 128.07, stale: true,
      reason: 'Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading' },
    { symbol: 'TSLA', assetClass: 'equity' as const, last: 251.3, stale: true,
      reason: 'Alpaca still counts an earlier market-data connection (406); reconnecting until it is released' },
    { symbol: 'SPY', assetClass: 'equity' as const, marketOpen: true, stale: false },
  ]
  it('lists rows with price, change, status, and errors; selects, removes, adds, and shows the meter', async () => {
    const onSelect = vi.fn(), onToggle = vi.fn()
    const onRemove = vi.fn(async (symbol: string) => (symbol === 'TSLA' ? 'Some values were not saved' : undefined))
    const onAdd = vi.fn(async (text: string) => (text === 'nope' ? 'nope is not a symbol' : undefined))
    render(<Watchlist rows={rows} usage={{ equity: 30, equityLimit: 30, crypto: 1 }} collapsed={false} selected="BTC/USD"
      onToggle={onToggle} onSelect={onSelect} onAdd={onAdd} onRemove={onRemove} t={t} />)
    expect(screen.getByText('Stock symbol limit reached (30/30)')).toBeTruthy()
    expect(screen.getByText('62,825.00')).toBeTruthy()
    expect(screen.getByText('+1.84%')).toBeTruthy()
    expect(screen.getByText('−0.41%')).toBeTruthy()
    expect(screen.getByText('24/7')).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
    expect(screen.getByText('stale')).toBeTruthy()
    expect(screen.getByText('the market-data plan allows 30 stock symbols at once')).toBeTruthy()
    expect(screen.getByText(
      'Alpaca refused the market-data feed: the plan does not include it (409); choose the IEX feed in Settings → Trading',
    )).toBeTruthy()
    expect(screen.getByText('Alpaca still counts an earlier market-data connection (406); reconnecting until it is released')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^SPY/u }).textContent).toBe('SPY—Open')
    fireEvent.click(screen.getByRole('button', { name: /^AAPL/u }))
    expect(onSelect).toHaveBeenCalledWith('AAPL')
    fireEvent.click(screen.getByRole('button', { name: 'Remove AAPL' }))
    expect(onRemove).toHaveBeenCalledWith('AAPL')
    fireEvent.click(screen.getByRole('button', { name: 'Remove TSLA' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('Some values were not saved') })
    const input = screen.getByPlaceholderText('AAPL or BTC/USD')
    fireEvent.change(input, { target: { value: 'nope' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Add symbol' }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('nope is not a symbol') })
    expect(input).toHaveProperty('value', 'nope')
    fireEvent.change(input, { target: { value: 'eth/usd' } })
    fireEvent.submit(screen.getByRole('form', { name: 'Add symbol' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(onAdd).toHaveBeenLastCalledWith('eth/usd')
    expect(input).toHaveProperty('value', '')
    fireEvent.click(screen.getByRole('button', { name: 'Collapse watchlist' }))
    expect(onToggle).toHaveBeenCalled()
  })

  it('collapses to its header, shows the plain meter below the limit, and no meter before the first desk', () => {
    const { rerender } = render(<Watchlist rows={rows} usage={{ equity: 2, equityLimit: 30, crypto: 1 }} collapsed selected="AAPL"
      onToggle={noop} onSelect={noop} onAdd={async () => undefined} onRemove={async () => undefined} t={t} />)
    expect(screen.getByText('Stocks 2/30 symbols')).toBeTruthy()
    expect(screen.queryByText('62,825.00')).toBeNull()
    expect(screen.getByRole('button', { name: 'Expand watchlist' })).toBeTruthy()
    rerender(<Watchlist rows={rows} usage={undefined} collapsed selected="AAPL"
      onToggle={noop} onSelect={noop} onAdd={async () => undefined} onRemove={async () => undefined} t={t} />)
    expect(screen.queryByText(/symbols/u)).toBeNull()
  })
})

describe('ChartToolbar', () => {
  it('changes symbol, timeframe, indicators, and Follow agent and labels the market and feed', () => {
    const onSymbol = vi.fn(() => undefined), onTimeframe = vi.fn(), onToggleIndicator = vi.fn(), onFollow = vi.fn()
    const { rerender } = render(<ChartToolbar symbol="AAPL" timeframe="1h" indicators={['ema']} follow assetClass="equity" feed="iex"
      marketOpen={false} onSymbol={onSymbol} onTimeframe={onTimeframe} onToggleIndicator={onToggleIndicator} onFollow={onFollow} t={t} />)
    expect(screen.getByText('Closed')).toBeTruthy()
    expect(screen.getByText('Stocks feed: IEX')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Symbol' })).toHaveProperty('value', 'AAPL')
    fireEvent.click(screen.getByRole('button', { name: '1D' }))
    expect(onTimeframe).toHaveBeenCalledWith('1D')
    expect(screen.getByRole('button', { name: '1h' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Indicators' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'RSI 14' }))
    expect(onToggleIndicator).toHaveBeenCalledWith('rsi')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menuitem', { name: 'RSI 14' })).toBeNull()
    fireEvent.click(screen.getByRole('switch', { name: 'Follow agent' }))
    expect(onFollow).toHaveBeenCalledWith(false)
    fireEvent.change(screen.getByRole('textbox', { name: 'Symbol' }), { target: { value: 'nvda' } })
    fireEvent.submit(screen.getByRole('search'))
    expect(onSymbol).toHaveBeenCalledWith('nvda')
    expect(screen.queryByRole('alert')).toBeNull()
    rerender(<ChartToolbar symbol="AAPL" timeframe="1h" indicators={[]} follow={false} assetClass="equity" feed="sip" marketOpen
      onSymbol={onSymbol} onTimeframe={noop} onToggleIndicator={noop} onFollow={noop} t={t} />)
    expect(screen.getByText('Stocks feed: SIP')).toBeTruthy()
    expect(screen.getByText('Open')).toBeTruthy()
    rerender(<ChartToolbar symbol="BTC/USD" timeframe="1h" indicators={[]} follow={false} assetClass="crypto" feed="sip" marketOpen
      onSymbol={() => '../x is not a symbol'} onTimeframe={noop} onToggleIndicator={noop} onFollow={noop} t={t} />)
    expect(screen.getByText('Crypto: live')).toBeTruthy()
    expect(screen.getByText('24/7')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Symbol' })).toHaveProperty('value', 'BTC/USD')
    fireEvent.change(screen.getByRole('textbox', { name: 'Symbol' }), { target: { value: '../x' } })
    fireEvent.submit(screen.getByRole('search'))
    expect(screen.getByRole('alert').textContent).toBe('../x is not a symbol')
    rerender(<ChartToolbar symbol="ETH/USD" timeframe="1h" indicators={[]} follow assetClass="crypto" feed="sip" marketOpen
      onSymbol={() => '../x is not a symbol'} onTimeframe={noop} onToggleIndicator={noop} onFollow={noop} t={t} />)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Symbol' })).toHaveProperty('value', 'ETH/USD')
  })
})

describe('AnnotationList', () => {
  it('renders annotation labels as text with their prices and toggles their visibility', () => {
    const onToggle = vi.fn()
    const { rerender } = render(<AnnotationList symbol="BTC/USD" hidden={false} onToggle={onToggle} t={t}
      annotations={[{ kind: 'level', label: '<img src=x onerror=alert(1)>', price: 62_000 },
        { kind: 'zone', label: 'Demand', low: 61_500, high: 62_000 },
        { kind: 'trend', label: 'Uptrend', from: { t: 1, price: 60_000 }, to: { t: 2, price: 63_000 } },
        { kind: 'note', label: 'Breakout', at: { t: 3, price: 62_500 } }]} />)
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('62,000.00')).toBeTruthy()
    expect(screen.getByText('61,500.00–62,000.00')).toBeTruthy()
    expect(screen.getByText('60,000.00 → 63,000.00')).toBeTruthy()
    expect(screen.getByText('62,500.00')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hide annotations' }))
    expect(onToggle).toHaveBeenCalled()
    rerender(<AnnotationList symbol="BTC/USD" hidden onToggle={onToggle} t={t} annotations={[]} />)
    expect(screen.getByText('No annotations on BTC/USD')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show annotations' })).toBeTruthy()
  })
})

describe('KeysForm', () => {
  const state = { refs: { keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' }, configured: { keyId: true, secret: false },
    writable: true, saving: false, failed: true }

  it('shows the reference state, saves both keys, and reports a failure or a locked store', async () => {
    const save = vi.fn(async () => false)
    const { rerender } = render(<KeysForm state={state} save={save} t={t} />)
    expect(screen.getByText('set · ALPACA_API_KEY')).toBeTruthy()
    expect(screen.getByText('not set · ALPACA_SECRET_KEY')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('The keys were not saved')
    fireEvent.change(screen.getByLabelText('API key ID'), { target: { value: 'PK1' } })
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: 's1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save keys' }))
    expect(save).toHaveBeenCalledWith('PK1', 's1')
    await vi.waitFor(() => { expect(screen.getByLabelText('Secret key')).toHaveProperty('value', '') })
    expect(screen.getByLabelText('API key ID')).toHaveProperty('value', 'PK1')
    expect(screen.getByLabelText('Secret key').getAttribute('autocomplete')).toBe('new-password')
    rerender(<KeysForm state={{ ...state, configured: { keyId: false, secret: true }, writable: false, failed: false, saving: true }}
      save={save} t={t} />)
    expect(screen.getByText('not set · ALPACA_API_KEY')).toBeTruthy()
    expect(screen.getByText('set · ALPACA_SECRET_KEY')).toBeTruthy()
    expect(screen.getByText('The credentials store does not accept ALPACA_API_KEY')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Saving…' }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('clears both fields after a successful save, inside the setup card', async () => {
    const save = vi.fn(async () => true)
    render(<SetupCard state={{ ...state, failed: false }} save={save} t={t} />)
    expect(screen.getByRole('region', { name: 'Connect Alpaca to start' })).toBeTruthy()
    expect(screen.getByText('Add a paper-trading API key. Keys stay in your local credentials store.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('API key ID'), { target: { value: 'PK1' } })
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: 's1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save keys' }))
    await vi.waitFor(() => { expect(screen.getByLabelText('API key ID')).toHaveProperty('value', '') })
    expect(screen.getByLabelText('Secret key')).toHaveProperty('value', '')
  })
})

describe('Confirm and notices', () => {
  it('confirms or keeps, and states a control outcome', () => {
    const onConfirm = vi.fn(), onCancel = vi.fn()
    render(<Confirm title="Close AAPL?" body="Sells at market." busy={false} onConfirm={onConfirm} onCancel={onCancel} t={t} />)
    expect(screen.getByRole('dialog', { name: 'Close AAPL?' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(2)
    expect(outcomeNotice({ ok: true })).toBeUndefined()
    expect(outcomeNotice({ ok: true }, 'done')).toEqual({ kind: 'status', text: 'done' })
    expect(outcomeNotice({ ok: false, message: 'no' }, 'done')).toEqual({ kind: 'alert', text: 'no' })
    cleanup()
    const { container } = render(<NoticeLine notice={undefined} />)
    expect(container.textContent).toBe('')
  })

  it('sends Cancel all & flatten once, disables Confirm while it runs, and reports a refusal', async () => {
    let settle: (outcome: { ok: false; message: string }) => void = noop
    const flatten = vi.fn(() => new Promise<{ ok: false; message: string }>((resolve) => { settle = resolve }))
    const onDone = vi.fn()
    const onCancel = vi.fn()
    render(<FlattenConfirm flatten={flatten} onDone={onDone} onCancel={onCancel} t={t} />)
    const confirm = screen.getByRole('button', { name: 'Confirm' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    expect(confirm.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Keep' }).hasAttribute('disabled')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(onCancel).not.toHaveBeenCalled()
    expect(flatten).toHaveBeenCalledTimes(1)
    settle({ ok: false, message: 'Alpaca refused' })
    await vi.waitFor(() => { expect(onDone).toHaveBeenCalledWith({ kind: 'alert', text: 'Alpaca refused' }) })
  })
})
