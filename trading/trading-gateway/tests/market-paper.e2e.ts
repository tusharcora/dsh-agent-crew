/**
 * Opt-in Alpaca market-data e2e. Runs only when ALPACA_API_KEY, ALPACA_SECRET_KEY, and DSH_ALPACA_PAPER_E2E=1 are all
 * set; the e2e config also loads the repository root `.env`, so keys placed there count. Use paper keys. The cases talk
 * only to Alpaca's paper trading host and its market-data host: the first case mounts the provider with its default
 * URLs, which in paper mode select the paper host, and its launch environment carries only the two keys, so
 * DSH_TRADING_LIVE never reaches it. Safety rests on that paper-host default; the case checks the reported mode only
 * after the provider's setup has run, which sets no_shorting=true and max_margin_multiplier=1 on the paper account (they
 * stay set). No case places an order. Every case closes the market-data connections it opened, so nothing stays
 * subscribed. Stop any running desk that uses the same keys first: the free plan allows one stock market-data
 * connection, so a running desk makes the symbol-limit case fail to authenticate and the drop case record that desk's
 * 406s. The last two cases record Alpaca's market-data limits for the ledger: each prints one `[market-paper]` summary
 * line and asserts only what the provider's reconnect and refusal handling relies on.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { MarketStreamEvent } from '@deepseek-ai/dsh-experimental-trading'
import AlpacaVenue from '@deepseek-ai/dsh-experimental-trading-alpaca'
import { MarketDataStream } from '@deepseek-ai/dsh-experimental-trading-alpaca/src/market-stream.ts'
import { createLaunchEnvironmentSnapshot, DSH_LAUNCH_ENVIRONMENT_KEY } from '@deepseek-ai/dsh-launch-environment'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as StorageJson from '@deepseek-ai/dsh-storage-json'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const KEYS = { keyId: process.env.ALPACA_API_KEY ?? '', secret: process.env.ALPACA_SECRET_KEY ?? '' }
const IEX = 'wss://stream.data.alpaca.markets/v2/iex'
const enabled = process.env.DSH_ALPACA_PAPER_E2E === '1' && KEYS.keyId !== '' && KEYS.secret !== ''
/** Forty liquid US equities, more than the documented 30-symbol Basic-plan limit. */
const TICKERS = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'JPM', 'V', 'WMT', 'XOM', 'UNH', 'MA',
  'PG', 'JNJ', 'HD', 'COST', 'ORCL', 'ABBV', 'BAC', 'KO', 'MRK', 'CVX', 'PEP', 'ADBE', 'CRM', 'NFLX', 'AMD', 'TMO',
  'LIN', 'MCD', 'CSCO', 'ACN', 'ABT', 'WFC', 'DIS', 'INTC', 'QCOM', 'IBM']

/**
 * @param event - one market-data event.
 * @returns whether it is a print or quote with finite numbers.
 */
function finitePrint(event: MarketStreamEvent): boolean {
  if (event.kind === 'trade') return Number.isFinite(event.trade.price) && Number.isFinite(event.trade.size)
  if (event.kind === 'quote') return Number.isFinite(event.quote.bid) && Number.isFinite(event.quote.ask)
  return false
}

describe.skipIf(!enabled)('Alpaca market data (paper keys)', () => {
  const contexts: Context[] = []
  const roots: string[] = []
  const streams: MarketDataStream[] = []

  afterEach(async () => {
    for (const stream of streams.splice(0)) stream.stop()
    for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
    await new Promise(resolve => setTimeout(resolve, 2000))
  })

  it('streams BTC/USD prints through the provider', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-market-paper-'))
    roots.push(root)
    await mkdir(join(root, 'storages'))
    const ctx = new Context()
    contexts.push(ctx)
    ctx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, createLaunchEnvironmentSnapshot([
      { source: 'process', values: { ALPACA_API_KEY: KEYS.keyId, ALPACA_SECRET_KEY: KEYS.secret } },
    ]))
    ctx.plugin(Storage)
    ctx.plugin(StorageJson, { root: join(root, 'storages') })
    ctx.plugin(StorageDomain, { backend: 'json' })
    ctx.plugin(AlpacaVenue, {})
    const venue = await vi.waitFor(() => {
      const value = ctx.get('tradingVenue')
      if (value === undefined) throw new Error('venue missing')
      return value
    }, { timeout: 15_000 })
    expect(venue.mode()).toBe('paper')
    const events: MarketStreamEvent[] = []
    const release = venue.subscribeMarket({ assetClass: 'crypto', ticker: 'BTC/USD' }, (event) => { events.push(event) })
    try {
      await vi.waitFor(() => { expect(events.some(finitePrint)).toBe(true) }, { timeout: 60_000, interval: 250 })
    } finally {
      release()
    }
  }, 90_000)

  it("receives FAKEPACA prints from Alpaca's always-on test stream", async () => {
    const trades: MarketStreamEvent[] = []
    const errors: string[] = []
    const stream = new MarketDataStream({
      url: () => 'wss://stream.data.alpaca.markets/v2/test', backoffMs: [1_000, 5_000], keys: async () => KEYS,
      onEvent: (_ticker, event) => { if (event.kind === 'trade') trades.push(event) },
      onError: (error) => { errors.push(error.message) },
    })
    streams.push(stream)
    stream.set(new Set(['FAKEPACA']))
    await vi.waitFor(() => { expect(trades.length, errors.join('; ')).toBeGreaterThan(0) }, { timeout: 30_000, interval: 250 })
  }, 60_000)
})

/** Frame types that answer a client message; every other type (`t`, `q`, `b`, `d`, `u`, …) is market data. */
const CONTROL_FRAMES: ReadonlySet<unknown> = new Set(['success', 'error', 'subscription'])

/** One raw connection: control frames arrive in `control()` order; market data is skipped. */
interface Raw {
  readonly socket: WebSocket
  /** Next control frame; rejects on a socket error, an unreadable frame, a close, or the timeout. */
  control(timeoutMs?: number): Promise<Record<string, unknown>>
}
interface Waiter { resolve(frame: Record<string, unknown>): void; reject(error: Error): void }
const raws: Raw[] = []
/** Incremented by cleanup; a loop that started before the latest cleanup stops opening connections. */
let cleanups = 0

function connect(url: string): Raw {
  const socket = new WebSocket(url)
  const queue: Record<string, unknown>[] = []
  const waiters: Waiter[] = []
  let failure: Error | undefined
  const fail = (error: Error): void => {
    failure ??= error
    for (const waiter of waiters.splice(0)) waiter.reject(failure)
  }
  socket.on('error', (error) => { fail(error) })
  socket.on('close', (code) => { fail(new Error(`the market-data connection closed (${String(code)})`)) })
  socket.on('message', (data) => {
    const text = (data as Buffer).toString()
    let frames: unknown
    try {
      frames = JSON.parse(text)
    } catch (error) {
      // An unreadable frame fails the waiting call instead of escaping as an uncaught exception.
      fail(new Error(`Alpaca sent a frame that is not JSON (${(error as Error).message}): ${text.slice(0, 200)}`))
      return
    }
    if (!Array.isArray(frames)) {
      fail(new Error(`Alpaca sent a frame that is not a list: ${text.slice(0, 200)}`))
      return
    }
    for (const frame of frames as Record<string, unknown>[]) {
      if (!CONTROL_FRAMES.has(frame.T)) continue
      const waiter = waiters.shift()
      if (waiter === undefined) queue.push(frame)
      else waiter.resolve(frame)
    }
  })
  const raw: Raw = {
    socket,
    control: (timeoutMs = 10_000) => {
      const queued = queue.shift()
      if (queued !== undefined) return Promise.resolve(queued)
      if (failure !== undefined) return Promise.reject(failure)
      return new Promise((resolve, reject) => {
        const waiter: Waiter = {
          resolve: (frame) => { clearTimeout(timer); resolve(frame) },
          reject: (error) => { clearTimeout(timer); reject(error) },
        }
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1)
          reject(new Error(`no market-data control frame within ${String(timeoutMs)} ms`))
        }, timeoutMs)
        waiters.push(waiter)
      })
    },
  }
  raws.push(raw)
  return raw
}

/**
 * @param url - market-data stream URL.
 * @param timeoutMs - wait for each control frame.
 * @returns the connection and Alpaca's answer: `authenticated`, or the error code it sent instead of `connected` or in
 * answer to `auth`.
 */
async function authenticate(url: string, timeoutMs = 10_000): Promise<{ raw: Raw; answer: 'authenticated' | number }> {
  const raw = connect(url)
  const greeting = await raw.control(timeoutMs)
  if (greeting.T === 'error') return { raw, answer: Number(greeting.code) }
  if (greeting.T !== 'success' || greeting.msg !== 'connected') throw new Error(`unexpected greeting ${JSON.stringify(greeting)}`)
  raw.socket.send(JSON.stringify({ action: 'auth', key: KEYS.keyId, secret: KEYS.secret }))
  const frame = await raw.control(timeoutMs)
  return { raw, answer: frame.T === 'success' && frame.msg === 'authenticated' ? 'authenticated' : Number(frame.code) }
}

/** Stop open loops, terminate every raw connection not yet closed, and give Alpaca a moment to release its slot. */
afterEach(async () => {
  if (!enabled) return
  cleanups++
  for (const raw of raws.splice(0)) if (raw.socket.readyState !== WebSocket.CLOSED) raw.socket.terminate()
  await new Promise(resolve => setTimeout(resolve, 2000))
})

describe.skipIf(!enabled)('Alpaca market-data limits (recording)', () => {
  // No retry: the gate reads exactly one [market-paper] line from this case.
  it('records whether the symbol limit counts symbols or channel subscriptions', { retry: 0, timeout: 120_000 }, async () => {
    const { raw, answer } = await authenticate(IEX)
    expect(answer).toBe('authenticated')
    let accepted = 0
    let refusal: number | undefined
    for (const ticker of TICKERS) {
      raw.socket.send(JSON.stringify({ action: 'subscribe', trades: [ticker], quotes: [ticker] }))
      const frame = await raw.control()
      if (frame.T === 'error') {
        refusal = Number(frame.code)
        break
      }
      expect(frame.T).toBe('subscription')
      accepted++
    }
    const counts = refusal === undefined ? 'no limit reached within 40 symbols'
      : accepted >= 30 ? 'symbols (trades + quotes on one symbol count once)'
        : 'channel subscriptions (trades and quotes count separately)'
    process.stdout.write(`[market-paper] symbol limit: ${String(accepted)} symbols accepted with trades + quotes; `
      + `refusal ${String(refusal ?? 'none')}; counts ${counts}\n`)
    expect(accepted).toBeGreaterThan(0)
    if (refusal !== undefined) expect(refusal).toBe(405)
  })

  // No retry: the gate reads exactly one [market-paper] line from this case.
  it('records whether a 406 follows an abrupt drop and how long it lasts', { retry: 0, timeout: 90_000 }, async () => {
    const started = cleanups
    const first = await authenticate(IEX)
    expect(first.answer).toBe('authenticated')
    first.raw.socket.send(JSON.stringify({ action: 'subscribe', trades: ['AAPL'], quotes: ['AAPL'] }))
    expect((await first.raw.control()).T).toBe('subscription')
    first.raw.socket.terminate()
    const dropped = Date.now()
    const budgetMs = 60_000
    const remaining = (): number => budgetMs - (Date.now() - dropped)
    let refusals = 0
    let authenticatedAfterMs: number | undefined
    while (cleanups === started && remaining() > 0) {
      let attempt: Awaited<ReturnType<typeof authenticate>>
      try {
        attempt = await authenticate(IEX, Math.min(10_000, remaining()))
      } catch (error) {
        // A wait cut short by the end of the budget ends the recording; any other failure fails the case.
        if (remaining() <= 0) break
        throw error
      }
      if (attempt.answer === 'authenticated') {
        authenticatedAfterMs = Date.now() - dropped
        break
      }
      expect(attempt.answer).toBe(406)
      refusals++
      attempt.raw.socket.terminate()
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(1000, remaining()))))
    }
    process.stdout.write(`[market-paper] abrupt drop: ${String(refusals)} × 406 before re-authenticating; `
      + `authenticated after ${String(authenticatedAfterMs ?? 'more than 60000')} ms\n`)
    expect(authenticatedAfterMs).toBeDefined()
  })
})
