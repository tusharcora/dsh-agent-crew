import type { MarketStreamEvent } from '@deepseek-ai/dsh-experimental-trading'
import type { VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONNECTION_LIMIT_REASON, FEED_REFUSED_REASON, MarketDataStream, symbolLimitReason } from '../src/market-stream.ts'
import { FakeMarket } from './fake-market.ts'

let fake: FakeMarket
let events: [string | undefined, MarketStreamEvent][]
let errors: VenueError[]
let streams: MarketDataStream[]

function open(path = '/v2/iex'): MarketDataStream {
  const stream = new MarketDataStream({
    url: () => `${fake.url}${path}`, backoffMs: [10, 20], keys: async () => ({ keyId: 'k', secret: 's' }),
    onEvent: (ticker, event) => { events.push([ticker, event]) }, onError: (error) => { errors.push(error) },
  })
  streams.push(stream)
  return stream
}

beforeEach(async () => { fake = new FakeMarket(); await fake.start(); events = []; errors = []; streams = [] })
afterEach(async () => { for (const stream of streams) stream.stop(); await fake.stop() })

describe('MarketDataStream', () => {
  it('connects on the first ticker, authenticates, subscribes trades and quotes, and decodes prints and quotes', async () => {
    const stream = open()
    expect(stream.running).toBe(false)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    expect(fake.paths).toEqual(['/v2/iex'])
    expect(fake.messages.slice(0, 2)).toEqual([
      { action: 'auth', key: 'k', secret: 's' }, { action: 'subscribe', trades: ['AAPL'], quotes: ['AAPL'] },
    ])
    fake.trade('AAPL', 230.5, 10, '2026-10-06T14:00:00.123Z')
    fake.quote('AAPL', 230.4, 230.6, '2026-10-06T14:00:01Z')
    await vi.waitFor(() => { expect(events).toHaveLength(2) })
    expect(events).toEqual([
      ['AAPL', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14, 0, 0, 123), price: 230.5, size: 10 } }],
      ['AAPL', { kind: 'quote', quote: { bid: 230.4, ask: 230.6, t: Date.UTC(2026, 9, 6, 14, 0, 1) } }],
    ])
    expect(stream.running).toBe(true)
  })

  it('subscribes added tickers, unsubscribes removed ones, and closes after the last', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL', 'NVDA']) })
    stream.set(new Set(['NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['NVDA']) })
    expect(fake.messages).toContainEqual({ action: 'unsubscribe', trades: ['AAPL'], quotes: ['AAPL'] })
    stream.set(new Set())
    expect(stream.running).toBe(false)
  })

  it('reports a gap only after re-subscribing, and reports the outage once', async () => {
    const stream = open()
    stream.set(new Set(['BTC/USD']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['BTC/USD']) })
    const authsBefore = fake.messages.filter(message => message.action === 'auth').length
    fake.drop()
    await vi.waitFor(() => { expect(events.some(([, event]) => event.kind === 'gap')).toBe(true) })
    expect(fake.messages.filter(message => message.action === 'auth').length).toBe(authsBefore + 1)
    expect(fake.subscribed()).toEqual(['BTC/USD'])
    expect(events).toEqual([[undefined, { kind: 'gap', reason: 'the market-data stream reconnected; prints may have been missed' }]])
    expect(errors.map(error => error.code)).toEqual(['unavailable'])
  })

  it('stops for good on rejected keys with one stop event, and starts again on restart with a gap', async () => {
    fake.authorize = false
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(errors.map(error => error.code)).toEqual(['auth']) })
    expect(events).toEqual([[undefined, { kind: 'stopped', reason: 'Alpaca rejected the API keys on the market-data stream' }]])
    expect(stream.running).toBe(false)
    fake.authorize = true
    stream.restart()
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    expect(stream.running).toBe(true)
    await vi.waitFor(() => {
      expect(events).toEqual([
        [undefined, { kind: 'stopped', reason: 'Alpaca rejected the API keys on the market-data stream' }],
        [undefined, { kind: 'gap', reason: 'the market-data stream reconnected; prints may have been missed' }],
      ])
    })
  })

  it('reconnects on restart while running and reports the gap after re-subscribing', async () => {
    let path = '/v2/iex'
    const stream = new MarketDataStream({
      url: () => `${fake.url}${path}`, backoffMs: [10], keys: async () => ({ keyId: 'k', secret: 's' }),
      onEvent: (ticker, event) => { events.push([ticker, event]) }, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    path = '/v2/sip'
    stream.restart()
    await vi.waitFor(() => { expect(fake.paths).toEqual(['/v2/iex', '/v2/sip']) })
    await vi.waitFor(() => { expect(events.map(([, event]) => event.kind)).toEqual(['gap']) })
  })

  it('stops on error 409 with a readable reason and does not reconnect until the symbols change', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    const connections = fake.paths.length
    fake.error(409, 'insufficient subscription')
    await vi.waitFor(() => { expect(events).toEqual([[undefined, { kind: 'stopped', reason: FEED_REFUSED_REASON }]]) })
    expect(errors.map(error => [error.code, error.message])).toEqual([['rejected', FEED_REFUSED_REASON]])
    expect(stream.running).toBe(false)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(fake.paths).toHaveLength(connections)
    stream.set(new Set(['AAPL']))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(fake.paths).toHaveLength(connections)
    expect(stream.running).toBe(false)
    stream.set(new Set(['NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['NVDA']) })
    await vi.waitFor(() => { expect(events.map(([, event]) => event.kind)).toEqual(['stopped', 'gap']) })
  })

  it('recovers from a 406 right after a dropped connection with no user action, showing the reason meanwhile', async () => {
    const stream = new MarketDataStream({
      url: () => `${fake.url}/v2/iex`, backoffMs: [5, 30], keys: async () => ({ keyId: 'k', secret: 's' }),
      onEvent: (ticker, event) => { events.push([ticker, event]) }, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.refuseConnections = 2
    fake.drop()
    await vi.waitFor(() => { expect(events.map(([, event]) => event.kind)).toEqual(['refused', 'refused', 'gap']) })
    expect(events[0]).toEqual([undefined, { kind: 'refused', reason: CONNECTION_LIMIT_REASON }])
    expect(fake.subscribed()).toEqual(['AAPL'])
    expect(stream.running).toBe(true)
    expect(fake.paths).toHaveLength(4)
    fake.trade('AAPL', 231, 1, '2026-10-06T14:00:00Z')
    await vi.waitFor(() => { expect(events.at(-1)?.[1].kind).toBe('trade') })
  })

  it('refuses only the added symbol on a 405, keeps the others streaming, and retries it after it is removed and added', async () => {
    fake.symbolLimit = 1
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(events).toEqual([['NVDA', { kind: 'refused', reason: symbolLimitReason('NVDA') }]]) })
    expect(errors.map(error => error.code)).toEqual(['rejected'])
    fake.trade('AAPL', 231, 1, '2026-10-06T14:00:00Z')
    await vi.waitFor(() => { expect(events.at(-1)).toEqual(['AAPL', expect.objectContaining({ kind: 'trade' })]) })
    expect(stream.running).toBe(true)
    const sent = fake.messages.length
    stream.set(new Set(['AAPL', 'NVDA']))
    expect(fake.messages).toHaveLength(sent)
    fake.drop()
    await vi.waitFor(() => { expect(events.slice(-2)).toEqual([
      [undefined, { kind: 'gap', reason: 'the market-data stream reconnected; prints may have been missed' }],
      ['NVDA', { kind: 'refused', reason: symbolLimitReason('NVDA') }],
    ]) })
    expect(fake.subscribed()).toEqual(['AAPL'])
    fake.symbolLimit = 2
    stream.set(new Set(['AAPL']))
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL', 'NVDA']) })
  })

  it('reports a recoverable error frame, malformed frames, and malformed prints without stopping', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.error(500, 'internal error')
    fake.error(405, 'symbol limit exceeded')
    fake.error(403, 'already authenticated')
    fake.raw('not json')
    fake.raw('[1]')
    fake.raw(JSON.stringify([{ T: 't', S: 'AAPL', p: 'NaN', s: 1, t: '2026-10-06T14:00:00Z' }]))
    fake.raw(JSON.stringify({ T: 'q', S: 'AAPL', bp: 1, ap: 2, t: '2026-10-06T14:00:00Z' }))
    await vi.waitFor(() => { expect(errors).toHaveLength(6) })
    expect(errors.map(error => error.message)).toEqual([
      'Alpaca market-data error 500: internal error',
      'Alpaca market-data error 405: symbol limit exceeded',
      'Alpaca market-data error 403: already authenticated',
      expect.stringMatching(/^Alpaca sent a malformed market-data message/) as string,
      'Alpaca sent a malformed market-data message: not an object',
      expect.stringMatching(/^Alpaca returned a malformed/) as string,
    ])
    await vi.waitFor(() => { expect(events.map(([, event]) => event.kind)).toEqual(['quote']) })
    expect(stream.running).toBe(true)
  })

  it('reports keys that cannot be resolved and retries with backoff', async () => {
    let fail = true
    const stream = new MarketDataStream({
      url: () => `${fake.url}/v2/iex`, backoffMs: [5],
      keys: async () => { if (fail) throw new Error('no keys'); return { keyId: 'k', secret: 's' } },
      onEvent: () => {}, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(errors.some(error => error.code === 'unconfigured')).toBe(true) })
    fail = false
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
  })

  it('refuses an empty backoff schedule', () => {
    expect(() => new MarketDataStream({ url: () => '', backoffMs: [], keys: async () => ({ keyId: '', secret: '' }),
      onEvent: () => {}, onError: () => {} })).toThrow(RangeError)
  })
  it('reports a throwing listener, ignores unknown message types and prints without a symbol, and restarts idle as a no-op', async () => {
    const stream = new MarketDataStream({
      url: () => `${fake.url}/v2/iex`, backoffMs: [10], keys: async () => ({ keyId: 'k', secret: 's' }),
      onEvent: () => { throw new Error('listener broke') }, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.restart()
    expect(stream.running).toBe(false)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.raw(JSON.stringify([{ T: 'b', S: 'AAPL' }, { T: 't', p: 1, s: 1, t: '2026-10-06T14:00:00Z' }]))
    fake.trade('AAPL', 1, 1, '2026-10-06T14:00:00Z')
    await vi.waitFor(() => { expect(errors.map(error => error.message)).toContain('listener broke') })
    expect(errors.map(error => error.message)).toContain('Alpaca sent a malformed market-data print: S is missing')
  })

  it('decodes binary frames as well as text frames', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.binary(JSON.stringify([{ T: 't', S: 'AAPL', p: 230.5, s: 10, t: '2026-10-06T14:00:00Z' }]))
    await vi.waitFor(() => {
      expect(events).toEqual([['AAPL', { kind: 'trade', trade: { t: Date.UTC(2026, 9, 6, 14), price: 230.5, size: 10 } }]])
    })
  })

  it('ignores keys that resolve or fail for a connection a restart already replaced', async () => {
    const pending: { resolve: (keys: { keyId: string; secret: string }) => void; reject: (error: Error) => void }[] = []
    const stream = new MarketDataStream({
      url: () => `${fake.url}/v2/iex`, backoffMs: [10],
      keys: async () => await new Promise((resolve, reject) => { pending.push({ resolve, reject }) }),
      onEvent: (ticker, event) => { events.push([ticker, event]) }, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(pending).toHaveLength(1) })
    stream.restart()
    await vi.waitFor(() => { expect(pending).toHaveLength(2) })
    stream.restart()
    await vi.waitFor(() => { expect(pending).toHaveLength(3) })
    pending[0]?.reject(new Error('no keys'))
    pending[1]?.resolve({ keyId: 'old', secret: 's' })
    pending[2]?.resolve({ keyId: 'new', secret: 's' })
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    expect(fake.messages.filter(message => message.action === 'auth').map(message => message.key)).toEqual(['new'])
    expect(errors).toEqual([])
  })

  it('subscribes tickers set while connecting once authenticated, in one request', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL', 'NVDA']) })
    expect(fake.messages.filter(message => message.action === 'subscribe')).toEqual([
      { action: 'subscribe', trades: ['AAPL', 'NVDA'], quotes: ['AAPL', 'NVDA'] },
    ])
  })

  it('cancels a pending reconnect on stop', async () => {
    const stream = new MarketDataStream({
      url: () => `${fake.url}/v2/iex`, backoffMs: [5000], keys: async () => ({ keyId: 'k', secret: 's' }),
      onEvent: (ticker, event) => { events.push([ticker, event]) }, onError: (error) => { errors.push(error) },
    })
    streams.push(stream)
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.drop()
    await vi.waitFor(() => { expect(errors.map(error => error.code)).toEqual(['unavailable']) })
    stream.stop()
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(fake.paths).toHaveLength(1)
    expect(stream.running).toBe(false)
  })

  it('reads nothing after a stop in the same frame', async () => {
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.raw(JSON.stringify([
      { T: 'error', code: 409, msg: 'insufficient subscription' }, { T: 't', S: 'AAPL', p: 1, s: 1, t: '2026-10-06T14:00:00Z' },
    ]))
    await vi.waitFor(() => { expect(events).toEqual([[undefined, { kind: 'stopped', reason: FEED_REFUSED_REASON }]]) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(events).toHaveLength(1)
  })

  it('refuses the symbols of the subscribe request a 405 answers, not a later one', async () => {
    fake.symbolLimit = 2
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    stream.set(new Set(['AAPL', 'MSFT', 'NVDA']))
    stream.set(new Set(['AAPL', 'MSFT', 'NVDA', 'TSLA']))
    await vi.waitFor(() => { expect(events.filter(([, event]) => event.kind === 'refused')).toHaveLength(2) })
    expect(fake.subscribed()).toEqual(['AAPL', 'TSLA'])
    expect(events).toEqual([
      ['MSFT', { kind: 'refused', reason: symbolLimitReason('MSFT') }], ['NVDA', { kind: 'refused', reason: symbolLimitReason('NVDA') }],
    ])
  })

  it('starts again after rejected keys when the symbol set changes, with a gap', async () => {
    fake.authorize = false
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(stream.running).toBe(false) })
    fake.authorize = true
    stream.set(new Set(['AAPL']))
    expect(stream.running).toBe(false)
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL', 'NVDA']) })
    expect(stream.running).toBe(true)
    await vi.waitFor(() => {
      expect(events).toEqual([
        [undefined, { kind: 'stopped', reason: 'Alpaca rejected the API keys on the market-data stream' }],
        [undefined, { kind: 'gap', reason: 'the market-data stream reconnected; prints may have been missed' }],
      ])
    })
  })

  it('starts fresh, without a gap, after rejected keys and an explicit stop', async () => {
    fake.authorize = false
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(stream.running).toBe(false) })
    fake.authorize = true
    stream.stop()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.trade('AAPL', 1, 1, '2026-10-06T14:00:00Z')
    await vi.waitFor(() => { expect(events.map(([, event]) => event.kind)).toEqual(['stopped', 'trade']) })
  })

  it('counts any error that answers a request, so a later 405 refuses only its own request', async () => {
    fake.symbolLimit = 2
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    fake.answerNext.push({ code: 400, msg: 'invalid syntax' })
    stream.set(new Set(['AAPL', 'MSFT']))
    stream.set(new Set(['AAPL', 'MSFT', 'NVDA', 'TSLA']))
    await vi.waitFor(() => { expect(events.filter(([, event]) => event.kind === 'refused')).toHaveLength(2) })
    expect(events).toEqual([
      ['NVDA', { kind: 'refused', reason: symbolLimitReason('NVDA') }], ['TSLA', { kind: 'refused', reason: symbolLimitReason('TSLA') }],
    ])
    expect(errors.map(error => error.message)).toEqual([
      'Alpaca market-data error 400: invalid syntax', symbolLimitReason('NVDA'), symbolLimitReason('TSLA'),
    ])
  })

  it('does not refuse a symbol removed before its 405 arrived, so adding it again retries it', async () => {
    fake.symbolLimit = 1
    const stream = open()
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL']) })
    stream.set(new Set(['AAPL', 'NVDA']))
    stream.set(new Set(['AAPL']))
    await vi.waitFor(() => { expect(fake.messages.filter(message => message.action === 'unsubscribe')).toHaveLength(1) })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(events).toEqual([])
    fake.symbolLimit = 2
    stream.set(new Set(['AAPL', 'NVDA']))
    await vi.waitFor(() => { expect(fake.subscribed()).toEqual(['AAPL', 'NVDA']) })
    expect(events).toEqual([])
  })
})
