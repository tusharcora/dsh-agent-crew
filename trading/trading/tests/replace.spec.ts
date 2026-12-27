import { describe, expect, it } from 'vitest'
import { canonicalChange } from '../src/replace.ts'

describe('canonicalChange', () => {
  it('writes the fields in a fixed order with prices as decimal strings', () => {
    expect(canonicalChange({ stopPrice: 226 })).toBe('[null,"226",null,null,null]')
    expect(canonicalChange({ limitPrice: 219.8, stopPrice: 222.02 })).toBe('[null,"222.02","219.8",null,null]')
    expect(canonicalChange({ qty: 2, trail: { kind: 'percent', value: 3 } })).toBe('["2",null,null,"percent","3"]')
    expect(canonicalChange({ trail: { kind: 'price', value: 1e-7 } })).toBe('[null,null,null,"price","0.0000001"]')
  })

  it('does not depend on the order the caller wrote the fields in', () => {
    expect(canonicalChange({ qty: 2, limitPrice: 1 })).toBe(canonicalChange({ limitPrice: 1, qty: 2 }))
  })

  it('refuses a non-finite value', () => {
    expect(() => canonicalChange({ stopPrice: Number.POSITIVE_INFINITY })).toThrow(RangeError)
  })
})
