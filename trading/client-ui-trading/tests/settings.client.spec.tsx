// @vitest-environment jsdom
/** Settings → Trading section: keys, feed, limits, fixed shorting and margin rows, and the user's trading controls. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { bindSnapshotSelector, makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { DeskSnapshot } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en } from '../src/client/locales.ts'
import type { ControlOutcome } from '../src/client/panel/face.ts'
import { LIMIT_FIELDS, type LimitsState } from '../src/client/settings/settings-controller.ts'
import {
  SettingsView, type SettingsViewProps, TradingSettings, type TradingSettingsProps,
} from '../src/client/settings/TradingSettings.tsx'

afterEach(cleanup)
const t = makeTranslate(en)
const shell = { available: true, writable: true, dirty: false, invalid: false, saving: false, failed: false }
const field = (text: string, invalid = false) => ({ text, overridden: false, invalid })
const texts: Record<string, string> = { maxOrderNotional: '1000', maxPositionPct: '20', dailyLossPct: '3', maxOrdersPerDay: '20',
  driftTolerance: '1', staleQuoteMs: '30', allowlist: '', denylist: '' }
const limits: LimitsState = {
  ...shell, fields: Object.fromEntries(LIMIT_FIELDS.map(name => [name, field(texts[name] ?? '')])) as LimitsState['fields'],
}
const desk = (overrides: Partial<DeskSnapshot>): DeskSnapshot => ({
  mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 0 },
  positions: [], orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1, ...overrides,
})

function mocks() {
  const actions = () => ({ edit: vi.fn(), resetField: vi.fn(), save: vi.fn(), discard: vi.fn() })
  return {
    limitsActions: actions(), alpacaActions: actions(), saveKeys: vi.fn(async () => true),
    controls: { halt: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
      resume: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true })),
      flatten: vi.fn(async (): Promise<ControlOutcome> => ({ ok: true, count: 1 })), closePosition: vi.fn(), cancelOrder: vi.fn() },
  }
}
/** The mocks behind the last `props()` call. */
let m = mocks()

function props(overrides: Partial<SettingsViewProps> = {}): SettingsViewProps {
  m = mocks()
  return {
    t, limits, alpaca: { ...shell, feed: field('iex') },
    keys: { refs: { keyId: 'ALPACA_API_KEY', secret: 'ALPACA_SECRET_KEY' }, configured: { keyId: true, secret: true }, writable: true,
      saving: false, failed: false },
    desk: undefined, ...m, ...overrides,
  }
}

describe('SettingsView', () => {
  it('shows the effective account mode, keys, feed, and every limit, and edits and saves them', () => {
    const view = props({ limits: { ...limits, dirty: true }, alpaca: { ...shell, dirty: true, feed: field('iex') },
      desk: desk({ mode: 'paper' }) })
    render(<SettingsView {...view} />)
    expect(screen.getByText('Account: PAPER')).toBeTruthy()
    expect(screen.getByText('Live trading needs mode: live and DSH_TRADING_LIVE=1 at launch.')).toBeTruthy()
    expect(screen.getByText('set · ALPACA_API_KEY')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Stock data feed'), { target: { value: 'sip' } })
    expect(m.alpacaActions.edit).toHaveBeenCalledWith('feed', 'sip')
    expect(screen.getByLabelText('Max order ($)')).toHaveProperty('value', '1000')
    expect(screen.getByLabelText('Max position (% of equity)')).toHaveProperty('value', '20')
    fireEvent.change(screen.getByLabelText('Max orders per day'), { target: { value: '10' } })
    expect(m.limitsActions.edit).toHaveBeenCalledWith('maxOrdersPerDay', '10')
    expect(screen.getByText('Shorting')).toBeTruthy()
    expect(screen.getByText('Margin')).toBeTruthy()
    expect(screen.getAllByText('Off (enforced at Alpaca)')).toHaveLength(2)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByLabelText('Shorting')).toBeNull()
    expect(screen.queryByLabelText('Margin')).toBeNull()
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' })[1] as HTMLElement)
    expect(m.limitsActions.save).toHaveBeenCalled()
    fireEvent.click(screen.getAllByRole('button', { name: 'Discard' })[0] as HTMLElement)
    expect(m.alpacaActions.discard).toHaveBeenCalled()
    expect(screen.getByText('Orders that only reduce or close a position always pass the limits; they still need approval.')).toBeTruthy()
  })

  it('shows a live account as LIVE and hides the mode until the desk reports it', () => {
    const { rerender } = render(<SettingsView {...props()} />)
    expect(screen.queryByText(/^Account:/)).toBeNull()
    expect(screen.queryByText(/^Status:/)).toBeNull()
    rerender(<SettingsView {...props({ desk: desk({ mode: 'live' }) })} />)
    expect(screen.getByText('Account: LIVE')).toBeTruthy()
    expect(screen.getByText('Status: Ready')).toBeTruthy()
  })

  it('blocks saving an invalid field and reports a failed save', () => {
    render(<SettingsView {...props({ limits: { ...limits, dirty: true, invalid: true, failed: true,
      fields: { ...limits.fields, allowlist: field('aapl, ../x', true) } } })} />)
    expect(screen.getByText('Invalid value')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Save' })[1]).toHaveProperty('disabled', true)
    expect(screen.getByText('Some values were not saved')).toBeTruthy()
  })

  it('names each invalid field\'s bound, the drift bound from MAX_DRIFT', () => {
    render(<SettingsView {...props({ limits: { ...limits, dirty: true, invalid: true,
      fields: { ...limits.fields, driftTolerance: field('6', true), maxOrderNotional: field('-1', true),
        maxOrdersPerDay: field('2.5', true), maxPositionPct: field('120', true) } } })} />)
    expect(screen.getByText('Enter a value from 0 to 5.00%; a larger tolerance is refused')).toBeTruthy()
    expect(screen.getByText('Enter a number of 0 or more')).toBeTruthy()
    expect(screen.getByText('Enter a whole number of 0 or more')).toBeTruthy()
    expect(screen.getByText('Enter a value from 0 to 100.00%')).toBeTruthy()
    expect(screen.queryByText('Invalid value')).toBeNull()
    expect(screen.getByLabelText('Price drift tolerance (%)').getAttribute('aria-invalid')).toBe('true')
    cleanup()
    render(<SettingsView {...props({ limits: { ...limits, dirty: true, invalid: true,
      fields: { ...limits.fields, driftTolerance: field('6', true), staleQuoteMs: field('-5', true),
        dailyLossPct: field('-1', true) } } })} />)
    expect(screen.getByText('Enter a value from 0 to 5.00%; a larger tolerance is refused')).toBeTruthy()
    expect(screen.getByText('Enter a number of 0 or more')).toBeTruthy()
    expect(screen.getByText('Enter a value from 0 to 100.00%')).toBeTruthy()
  })

  it('shows Saving… and locks the inputs of a read-only document', () => {
    render(<SettingsView {...props({ limits: { ...limits, dirty: true, saving: true, writable: false },
      alpaca: { ...shell, writable: false, feed: field('sip') } })} />)
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy()
    expect(screen.getByLabelText('Max order ($)')).toHaveProperty('disabled', true)
    expect(screen.getByLabelText('Stock data feed')).toHaveProperty('disabled', true)
  })

  it('shows no form the Host does not serve and keeps the controls', () => {
    render(<SettingsView {...props({ limits: { ...limits, available: false },
      alpaca: { ...shell, available: false, feed: field('') } })} />)
    expect(screen.queryByLabelText('Max order ($)')).toBeNull()
    expect(screen.queryByLabelText('Stock data feed')).toBeNull()
    expect(screen.queryByText('Shorting')).toBeNull()
    expect(screen.getByRole('button', { name: 'Halt trading' })).toBeTruthy()
  })

  it('resumes a halted desk and confirms Cancel all & flatten', async () => {
    const view = props({ desk: desk({ mode: 'live', status: 'halted', statusReason: 'x' }) })
    render(<SettingsView {...view} />)
    expect(screen.getByText('Status: Halted')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume trading' }))
    expect(m.controls.resume).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel all & flatten' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => { expect(screen.getByText('Sent 1 closing orders')).toBeTruthy() })
    expect(m.controls.flatten).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps the flatten confirmation open and undismissable while the send is in flight', async () => {
    let settle: ((outcome: ControlOutcome) => void) | undefined
    const view = props()
    m.controls.flatten.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve }))
    render(<SettingsView {...view} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel all & flatten' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(screen.getByRole('button', { name: 'Confirm' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveProperty('disabled', true)
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(m.controls.flatten).toHaveBeenCalledTimes(1)
    await act(async () => { settle?.({ ok: false, message: 'Alpaca is down' }) })
    expect(screen.getByRole('alert').textContent).toBe('Alpaca is down')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('closes the flatten confirmation on Keep without sending', () => {
    const view = props()
    render(<SettingsView {...view} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel all & flatten' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(m.controls.flatten).not.toHaveBeenCalled()
  })

  it('halts a running desk once at a time and shows a refused control\'s reason', async () => {
    const view = props({ desk: desk({ mode: 'paper', status: 'ready' }) })
    m.controls.halt.mockResolvedValueOnce({ ok: false, message: 'no keys' })
    render(<SettingsView {...view} />)
    fireEvent.click(screen.getByRole('button', { name: 'Halt trading' }))
    expect(screen.getByRole('button', { name: 'Halt trading' })).toHaveProperty('disabled', true)
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('no keys') })
    expect(screen.getByRole('button', { name: 'Halt trading' })).toHaveProperty('disabled', false)
    fireEvent.click(screen.getByRole('button', { name: 'Halt trading' }))
    await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
    expect(m.controls.halt).toHaveBeenCalledTimes(2)
  })
})

describe('TradingSettings', () => {
  it('reads every hook and renders the view', () => {
    const base = props({ desk: desk({ mode: 'live' }) })
    const section = {
      t, useLimits: bindSnapshotSelector(createSnapshotStore(base.limits)),
      useAlpaca: bindSnapshotSelector(createSnapshotStore(base.alpaca)),
      useKeys: bindSnapshotSelector(createSnapshotStore(base.keys)),
      useDesk: bindSnapshotSelector(createSnapshotStore<DeskSnapshot | undefined>(base.desk)),
      limitsActions: base.limitsActions, alpacaActions: base.alpacaActions, saveKeys: base.saveKeys, controls: base.controls,
    } as Partial<TradingSettingsProps> as TradingSettingsProps
    render(<TradingSettings {...section} />)
    expect(screen.getByText('Account: LIVE')).toBeTruthy()
  })
})
