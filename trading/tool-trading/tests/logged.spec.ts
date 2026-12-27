import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { describe, expect, it } from 'vitest'
import { loggedOrderOf, loggedStatus } from '../src/logged.ts'

const order: BrokerOrder = {
  id: brandString<BrokerOrderId>('o-1'), clientOrderId: brandString<ClientOrderId>('c-1'), symbol: { assetClass: 'equity', ticker: 'AAPL' },
  side: 'sell', type: 'trailing_stop', timeInForce: 'gtc', qty: 2, stopPrice: 221.4, filledQty: 0, status: 'open', phase: 'working',
  trail: { kind: 'percent', value: 3 }, highWaterMark: 228.25, replaces: brandString<BrokerOrderId>('o-0'),
}

describe('logged orders', () => {
  it('keeps only the fields session events have always recorded, narrowing venue-only values', () => {
    expect(loggedOrderOf(order)).toEqual({
      id: 'o-1', symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'sell', type: 'other', timeInForce: 'gtc', qty: 2,
      stopPrice: 221.4, filledQty: 0, status: 'open',
    })
    expect(loggedOrderOf({ ...order, type: 'stop', legs: [{ ...order, id: brandString<BrokerOrderId>('leg') }] }).legs?.[0])
      .toMatchObject({ id: 'leg', type: 'other' })
  })

  it('records a replaced order as still open, because it keeps working under its successor', () => {
    expect(loggedStatus('replaced')).toBe('open')
    expect(loggedStatus('filled')).toBe('filled')
  })
})
