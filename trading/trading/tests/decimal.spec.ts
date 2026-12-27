import { describe, expect, it } from 'vitest'
import { decimalString } from '../src/decimal.ts'

describe('decimalString', () => {
  it('formats numbers as plain decimals, never exponent notation', () => {
    expect(decimalString(0.015)).toBe('0.015')
    expect(decimalString(63_460.32)).toBe('63460.32')
    expect(decimalString(9.5e-7)).toBe('0.00000095')
    expect(decimalString(-2.5e-8)).toBe('-0.000000025')
    expect(decimalString(1e21)).toBe('1000000000000000000000')
    expect(decimalString(1.5e21)).toBe('1500000000000000000000')
    expect(() => decimalString(Number.NaN)).toThrow(new RangeError('cannot write NaN as a decimal'))
  })
})
