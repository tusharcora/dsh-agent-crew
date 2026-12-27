import { describe, expect, it } from 'vitest'
import { MAX_ANNOTATIONS_PER_CALL, parseAnnotateArgs } from '../src/annotations.ts'

describe('parseAnnotateArgs', () => {
  it('parses each annotation kind with one-line labels', () => {
    expect(parseAnnotateArgs({ symbol: 'btcusd', action: 'draw', annotations: [
      { type: 'level', label: 'Support  near\n62k', price: 62_000 },
      { type: 'zone', label: 'Demand', low: 61_500, high: 62_000 },
      { type: 'trend', label: 'Higher lows', start_time: '2026-10-05T10:00:00Z', start_price: 61_000,
        end_time: '2026-10-06T10:00:00Z', end_price: 62_200 },
      { type: 'note', label: 'Reclaimed EMA20', time: '2026-10-06T14:00:00Z', price: 62_825 },
    ] })).toEqual({ symbol: { assetClass: 'crypto', ticker: 'BTC/USD' }, action: 'draw', annotations: [
      { kind: 'level', label: 'Support near 62k', price: 62_000 },
      { kind: 'zone', label: 'Demand', low: 61_500, high: 62_000 },
      { kind: 'trend', label: 'Higher lows', from: { t: Date.UTC(2026, 9, 5, 10), price: 61_000 },
        to: { t: Date.UTC(2026, 9, 6, 10), price: 62_200 } },
      { kind: 'note', label: 'Reclaimed EMA20', at: { t: Date.UTC(2026, 9, 6, 14), price: 62_825 } },
    ] })
  })

  it('cuts a long label to 80 code points and accepts clear without annotations', () => {
    const parsed = parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [{ type: 'level', label: 'x'.repeat(500), price: 1 }] })
    expect(parsed.annotations[0]?.label).toHaveLength(80)
    const spaced = parseAnnotateArgs({ symbol: 'AAPL', action: 'draw',
      annotations: [{ type: 'level', label: `${'x'.repeat(79)} y`, price: 1 }] })
    expect(spaced.annotations[0]?.label).toBe('x'.repeat(79))
    const marks = parseAnnotateArgs({ symbol: 'AAPL', action: 'draw',
      annotations: [{ type: 'level', label: `x${'\u0301'.repeat(100_000)}`, price: 1 }] })
    expect(marks.annotations[0]?.label).toBe(`x${'\u0301'.repeat(79)}`)
    expect(parseAnnotateArgs({ symbol: 'AAPL', action: 'clear' })).toEqual({
      symbol: { assetClass: 'equity', ticker: 'AAPL' }, action: 'clear', annotations: [] })
  })

  it('drops control and bidirectional formatting characters from labels', () => {
    const parsed = parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [
      { type: 'level', label: 'Buy\u202E 100\u0085\u0007AAPL\u2066 \u200Fnow\r\nok', price: 1 },
    ] })
    expect(parsed.annotations[0]?.label).toBe('Buy 100 AAPL now ok')
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [
      { type: 'level', label: '\u202A\u0000\u2069', price: 1 },
    ] })).toThrow('annotations[0]: label must not be empty')
  })

  it('refuses invalid input with every reason', () => {
    expect(() => parseAnnotateArgs({ symbol: 'not a symbol', action: 'paint' })).toThrow(
      'symbol: not a symbol: NOT A SYMBOL; action must be draw or clear')
    expect(() => parseAnnotateArgs(null)).toThrow('symbol: not a symbol: ; action must be draw or clear')
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [{ type: 'level', price: 1 }] }))
      .toThrow('annotations[0]: label must not be empty')
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [] }))
      .toThrow(`draw needs 1 to ${String(MAX_ANNOTATIONS_PER_CALL)} annotations`)
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'draw',
      annotations: Array.from({ length: 11 }, () => ({ type: 'level', label: 'L', price: 1 })) }))
      .toThrow('draw needs 1 to 10 annotations')
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'clear', annotations: [{ type: 'level', label: 'L', price: 1 }] }))
      .toThrow('clear takes no annotations')
    expect(() => parseAnnotateArgs({ symbol: 'AAPL', action: 'draw', annotations: [
      { type: 'level', label: ' ', price: Number.NaN },
      { type: 'zone', label: 'Z', low: 5, high: 5 },
      { type: 'trend', label: 'T', start_time: 'yesterday', start_price: 1, end_time: '2026-10-06T10:00:00Z', end_price: 2 },
      { type: 'trend', label: 'T', start_time: '2026-10-06T10:00:00Z', start_price: 1, end_time: '2026-10-05T10:00:00Z', end_price: 2 },
      { type: 'note', label: 'N', time: '2026-10-06T10:00:00Z' },
      { type: 'arrow', label: 'A' },
      'not an object',
    ] })).toThrow('annotations[0]: label must not be empty; annotations[0]: price must be a positive number; '
      + 'annotations[1]: low must be below high; annotations[2]: start_time must be an ISO 8601 time; '
      + 'annotations[3]: start_time must be before end_time; annotations[4]: price must be a positive number; '
      + 'annotations[5]: type must be level, zone, trend, or note; annotations[6]: must be an object')
  })
})
