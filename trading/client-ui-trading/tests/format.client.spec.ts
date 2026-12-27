import { describe, expect, it } from 'vitest'
import { amount, clock, isoMinute, money, percent, price, quantity, signedMoney } from '../src/client/format.ts'

describe('formatters', () => {
  it('formats prices, money, percents, quantities, and times', () => {
    expect(price(62_825)).toBe('62,825.00')
    expect(price(0.000123)).toBe('0.000123')
    expect(price(0.5)).toBe('0.5')
    expect(price(0)).toBe('0.00')
    expect(price(-1.5)).toBe('-1.50')
    expect(money(942.375)).toBe('$942.38')
    expect(money(-3)).toBe('−$3.00')
    expect(signedMoney(212.4)).toBe('+$212.40')
    expect(signedMoney(-7.77)).toBe('−$7.77')
    expect(percent(0.2124)).toBe('+0.21%')
    expect(percent(-1.5)).toBe('−1.50%')
    expect(quantity(0.015)).toBe('0.015')
    expect(quantity(2)).toBe('2')
    expect(quantity(12_345)).toBe('12345')
    expect(amount(2, undefined)).toBe('2')
    expect(amount(undefined, 500)).toBe('$500.00')
    expect(amount(undefined, undefined)).toBe('—')
    expect(amount()).toBe('—')
    expect(amount(0.01, 500)).toBe('$500.00')
    expect(isoMinute(Date.UTC(2026, 9, 6, 14, 5))).toBe('2026-10-06 14:05 UTC')
    expect(clock(Date.UTC(2026, 9, 6, 14, 5))).toMatch(/^\d{2}:\d{2}$/u)
  })
})
