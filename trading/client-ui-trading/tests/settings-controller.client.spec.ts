/** Settings → Trading forms: field conversions, the drift bound, the ready fence, and revision-fenced saves. */
import { describe, expect, it, vi } from 'vitest'
import {
  amountField, choiceField, countField, LIMIT_FIELDS, MAX_DRIFT, percentField, secondsField, symbolListField, TradingSettingsController,
} from '../src/client/settings/settings-controller.ts'

function scope(value: Record<string, unknown>, status: 'loading' | 'ready' = 'ready') {
  const listeners = new Set<() => void>()
  let snapshot = { status, value, base: {}, user: {}, writable: true, revision: 3 }
  return {
    listeners,
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    mutate: vi.fn(async (_ops: readonly unknown[], _revision?: number) => true),
    change(next: Partial<typeof snapshot>) {
      snapshot = { ...snapshot, ...next }
      for (const listener of listeners) listener()
    },
  }
}

const LIMITS = {
  maxOrderNotional: 1_000, maxPositionPct: 0.2, dailyLossPct: 0.03, maxOrdersPerDay: 20, driftTolerance: 0.01, staleQuoteMs: 30_000,
  allowlist: [], denylist: [],
}

describe('field specs', () => {
  it('edits no shorting or margin field, because the broker enforces both off', () => {
    expect(LIMIT_FIELDS).not.toContain('allowShort')
    expect(LIMIT_FIELDS).not.toContain('allowMargin')
  })

  it('converts percents, seconds, symbol lists, and choices between stored values and draft text', () => {
    const pct = percentField('maxPositionPct')
    expect(pct.format(0.2)).toBe('20')
    expect(pct.parse('12.5')).toEqual({ kind: 'set', value: 0.125 })
    expect(pct.parse('1.1')).toEqual({ kind: 'set', value: 0.011 })
    expect(pct.parse('')).toEqual({ kind: 'clear' })
    expect(pct.parse('lots')).toBeUndefined()
    expect(pct.parse('-1')).toBeUndefined()
    expect(pct.parse('101')).toBeUndefined()
    expect(pct.format('x')).toBe('')
    const seconds = secondsField('staleQuoteMs')
    expect(seconds.format(30_000)).toBe('30')
    expect(seconds.parse('45')).toEqual({ kind: 'set', value: 45_000 })
    expect(seconds.parse('-5')).toBeUndefined()
    const list = symbolListField('allowlist')
    expect(list.format(['BTC/USD', 'AAPL', 4])).toBe('BTC/USD, AAPL')
    expect(list.parse('btcusd, aapl')).toEqual({ kind: 'set', value: ['BTC/USD', 'AAPL'] })
    expect(list.parse('')).toEqual({ kind: 'set', value: [] })
    expect(list.parse('aapl, ../x')).toBeUndefined()
    expect(list.format('x')).toBe('')
    const feed = choiceField('feed', ['iex', 'sip'])
    expect(feed.parse('sip')).toEqual({ kind: 'set', value: 'sip' })
    expect(feed.parse('cta')).toBeUndefined()
    expect(feed.format('iex')).toBe('iex')
    expect(feed.format(3)).toBe('')
  })

  it('accepts only the plain non-negative decimals the executor schema accepts', () => {
    const notional = amountField('maxOrderNotional')
    expect(notional.format(1_000)).toBe('1000')
    expect(notional.format('x')).toBe('')
    expect(notional.parse('0')).toEqual({ kind: 'set', value: 0 })
    expect(notional.parse('2.5')).toEqual({ kind: 'set', value: 2.5 })
    expect(notional.parse('.5')).toEqual({ kind: 'set', value: 0.5 })
    expect(notional.parse('')).toEqual({ kind: 'clear' })
    const refused = ['-1', '-100', '1e3', '0x10', 'Infinity', '1,000', `1${'0'.repeat(400)}`]
    for (const text of refused) expect(notional.parse(text)).toBeUndefined()
    const orders = countField('maxOrdersPerDay')
    expect(orders.format(20)).toBe('20')
    expect(orders.parse('0')).toEqual({ kind: 'set', value: 0 })
    expect(orders.parse('25')).toEqual({ kind: 'set', value: 25 })
    expect(orders.parse('')).toEqual({ kind: 'clear' })
    for (const text of ['-1', '2.5', '-100', '1e2']) expect(orders.parse(text)).toBeUndefined()
    expect(percentField('dailyLossPct').parse('100')).toEqual({ kind: 'set', value: 1 })
    expect(percentField('dailyLossPct').parse('1e1')).toBeUndefined()
    expect(secondsField('staleQuoteMs').parse('0')).toEqual({ kind: 'set', value: 0 })
  })

  it('bounds the drift tolerance at 5 %, as the executor does', () => {
    expect(MAX_DRIFT).toBe(0.05)
    const drift = percentField('driftTolerance', MAX_DRIFT)
    expect(drift.parse('5')).toEqual({ kind: 'set', value: 0.05 })
    expect(drift.parse('0')).toEqual({ kind: 'set', value: 0 })
    expect(drift.parse('5.01')).toBeUndefined()
    expect(drift.parse('20')).toBeUndefined()
  })
})

describe('TradingSettingsController', () => {
  it('projects both forms, stages edits, and saves them in one revision-fenced write each', async () => {
    const executor = scope(LIMITS)
    const alpaca = scope({ feed: 'iex', mode: 'paper' })
    const controller = new TradingSettingsController(executor, alpaca)
    expect(controller.limits.getSnapshot().fields.maxPositionPct.text).toBe('20')
    expect(controller.limits.getSnapshot().fields.staleQuoteMs.text).toBe('30')
    expect(controller.alpaca.getSnapshot()).toMatchObject({ available: true, feed: { text: 'iex' } })
    expect(controller.alpaca.getSnapshot()).not.toHaveProperty('mode')
    controller.limitsActions().edit('maxOrderNotional', '500')
    controller.limitsActions().save()
    await vi.waitFor(() => { expect(executor.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['maxOrderNotional'], value: 500 }], 3) })
    controller.alpacaActions().edit('feed', 'sip')
    controller.alpacaActions().save()
    await vi.waitFor(() => { expect(alpaca.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['feed'], value: 'sip' }], 3) })
    controller.limitsActions().resetField('maxOrdersPerDay')
    controller.limitsActions().discard()
    expect(controller.limits.getSnapshot().dirty).toBe(false)
    controller.dispose()
    expect(executor.listeners.size).toBe(0)
    expect(alpaca.listeners.size).toBe(0)
  })

  it('blocks saving a drift tolerance above 5 %, a negative notional, or a fractional order count', () => {
    const executor = scope(LIMITS)
    const controller = new TradingSettingsController(executor, scope({ feed: 'iex' }))
    controller.limitsActions().edit('driftTolerance', '6')
    controller.limitsActions().edit('maxOrderNotional', '-100')
    controller.limitsActions().edit('maxOrdersPerDay', '2.5')
    expect(controller.limits.getSnapshot()).toMatchObject({ dirty: true, invalid: true, fields: {
      driftTolerance: { invalid: true }, maxOrderNotional: { invalid: true }, maxOrdersPerDay: { invalid: true },
      maxPositionPct: { invalid: false },
    } })
    controller.limitsActions().save()
    expect(executor.mutate).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('refuses edits and saves until each form has read its stored values', async () => {
    const executor = scope(LIMITS, 'loading')
    const alpaca = scope({ feed: 'iex' }, 'loading')
    const controller = new TradingSettingsController(executor, alpaca)
    expect(controller.limits.getSnapshot().available).toBe(false)
    controller.limitsActions().edit('maxOrderNotional', '500')
    controller.limitsActions().resetField('maxOrdersPerDay')
    controller.alpacaActions().edit('feed', 'sip')
    controller.limitsActions().save()
    controller.alpacaActions().save()
    expect(controller.limits.getSnapshot().dirty).toBe(false)
    expect(controller.alpaca.getSnapshot().dirty).toBe(false)
    executor.change({ status: 'ready' })
    controller.limitsActions().edit('maxOrderNotional', '500')
    executor.change({ status: 'loading' })
    controller.limitsActions().save()
    expect(executor.mutate).not.toHaveBeenCalled()
    executor.change({ status: 'ready' })
    controller.limitsActions().save()
    await vi.waitFor(() => { expect(executor.mutate).toHaveBeenCalledWith([{ op: 'set', path: ['maxOrderNotional'], value: 500 }], 3) })
    controller.dispose()
  })
})
