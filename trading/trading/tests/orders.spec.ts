import { brandString } from '@deepseek-ai/dsh-brand'
import { describe, expect, it } from 'vitest'
import { deskOrderOf } from '../src/orders.ts'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '../src/types.ts'

const order = (id: string, legs?: BrokerOrder[]): BrokerOrder => ({
  id: brandString<BrokerOrderId>(id), clientOrderId: brandString<ClientOrderId>(`client-${id}`),
  symbol: { assetClass: 'equity', ticker: 'AAPL' }, side: 'buy', type: 'limit', timeInForce: 'day', qty: 1, limitPrice: 200,
  filledQty: 0, status: 'open', ...legs === undefined ? {} : { legs },
})

describe('deskOrderOf', () => {
  it('drops the idempotency key from the order and from each bracket leg, keeping every other field', () => {
    const { clientOrderId: _parent, legs: _legs, ...fields } = order('o-1')
    const { clientOrderId: _leg, ...leg } = order('o-2')
    expect(deskOrderOf(order('o-1', [order('o-2')]))).toEqual({ ...fields, legs: [leg] })
    expect(deskOrderOf(order('o-1'))).toEqual(fields)
    expect(JSON.stringify(deskOrderOf(order('o-1', [order('o-2', [order('o-3')])])))).not.toContain('clientOrderId')
  })
})
