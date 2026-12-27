import type { Bar } from '@deepseek-ai/dsh-experimental-trading'
import type { BarStreamEvent } from '@deepseek-ai/dsh-experimental-trading-gateway/types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyBarEvent, BarSource, barKey, type DeskView, EMPTY_BARS, loseDesk, MAX_RETRY_MS, messageOf, type RemoteStreamHandle, StreamSource,
} from '../src/client/sources.ts'

/** A hand-fed Remote stream handle. */
function handle<T>() {
  const queue: T[] = []
  let wake: (() => void) | undefined
  let ended = false
  let failure: unknown
  const value: RemoteStreamHandle<T> & { push(item: T): void; end(): void; fail(error: unknown): void; disposed: number } = {
    disposed: 0,
    push(item) { queue.push(item); wake?.() },
    end() { ended = true; wake?.() },
    fail(error) { failure = error; wake?.() },
    dispose() { value.disposed++; ended = true; wake?.() },
    async *[Symbol.asyncIterator]() {
      while (true) {
        const next = queue.shift()
        if (next !== undefined) { yield next; continue }
        if (failure !== undefined) throw failure
        if (ended) return
        await new Promise<void>((resolve) => { wake = resolve })
      }
    },
  }
  return value
}

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 })
afterEach(() => { vi.useRealTimers() })

describe('messageOf', () => {
  it('reads an error message or stringifies any other thrown value', () => {
    expect(messageOf(new Error('down'))).toBe('down')
    expect(messageOf('plain')).toBe('plain')
  })
})

describe('StreamSource', () => {
  it('opens on the first subscriber, folds events, keeps its snapshot identity between events, and closes after the last', async () => {
    const opened: ReturnType<typeof handle<number>>[] = []
    const source = new StreamSource<number, number>((_signal) => { const h = handle<number>(); opened.push(h); return h }, 0,
      (state, event) => state + event, () => {}, 10)
    expect(opened).toHaveLength(0)
    expect(source.idle()).toBe(true)
    const seen: number[] = []
    const off = source.subscribe(() => { seen.push(source.getSnapshot()) })
    const second = source.subscribe(() => {})
    expect(opened).toHaveLength(1)
    expect(source.idle()).toBe(false)
    opened[0]?.push(2)
    opened[0]?.push(3)
    await vi.waitFor(() => { expect(seen).toEqual([2, 5]) })
    expect(source.getSnapshot()).toBe(source.getSnapshot())
    source.update(state => state * 10)
    expect(seen.at(-1)).toBe(50)
    second()
    second()
    expect(opened[0]?.disposed).toBe(0)
    off()
    expect(opened[0]?.disposed).toBe(1)
    expect(source.idle()).toBe(true)
  })

  it('keeps one stream when the same listener subscribes twice, including while a reopen is pending', async () => {
    const opened: ReturnType<typeof handle<number>>[] = []
    const source = new StreamSource<number, number>(() => { const h = handle<number>(); opened.push(h); return h }, 0,
      (state, event) => state + event, () => {}, 5)
    const seen: number[] = []
    const listener = (): void => { seen.push(source.getSnapshot()) }
    const first = source.subscribe(listener)
    const again = source.subscribe(listener)
    expect(opened).toHaveLength(1)
    opened[0]?.push(1)
    await vi.waitFor(() => { expect(seen).toEqual([1]) })
    opened[0]?.end()
    await new Promise(resolve => setTimeout(resolve, 0))
    source.subscribe(listener)
    expect(opened).toHaveLength(2)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(opened).toHaveLength(2)
    first()
    again()
    expect(opened[1]?.disposed).toBe(1)
  })

  it('cancels a superseded reopen so no stream opens after the last subscriber leaves', async () => {
    const opened: ReturnType<typeof handle<number>>[] = []
    const signals: AbortSignal[] = []
    const source = new StreamSource<number, number>((signal) => {
      signals.push(signal)
      const h = handle<number>()
      opened.push(h)
      return h
    }, 0, (_state, event) => event, () => {}, 200)
    const listener = (): void => {}
    const off = source.subscribe(listener)
    opened[0]?.end()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(signals[0]?.aborted).toBe(true)
    source.subscribe(listener)
    expect(opened).toHaveLength(2)
    opened[1]?.end()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(signals[1]?.aborted).toBe(true)
    off()
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(opened).toHaveLength(2)
  })

  it('disposes the handle unread when opening closes the source', () => {
    const h = handle<number>()
    const source: StreamSource<number, number> = new StreamSource<number, number>(() => { source.close(); return h }, 0,
      (_state, event) => event, () => {}, 5)
    source.subscribe(() => {})
    expect(h.disposed).toBe(1)
    expect(source.idle()).toBe(true)
  })

  it('reports a failed stream and reopens it while subscribed, but not after close', async () => {
    const reports: string[] = []
    const opened: ReturnType<typeof handle<number>>[] = []
    const source = new StreamSource<number, number>(() => { const h = handle<number>(); opened.push(h); return h }, 0,
      (_state, event) => event, (message) => { reports.push(message) }, 5)
    source.subscribe(() => {})
    opened[0]?.fail(new Error('connection reset'))
    await vi.waitFor(() => { expect(opened).toHaveLength(2) })
    expect(reports).toEqual(['connection reset'])
    opened[1]?.end()
    await vi.waitFor(() => { expect(opened).toHaveLength(3) })
    source.close()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(opened).toHaveLength(3)
    source.subscribe(() => {})
    expect(opened).toHaveLength(3)
  })

  it('drops a pending reopen and ignores a failure once the last subscriber leaves', async () => {
    const reports: string[] = []
    const opened: ReturnType<typeof handle<number>>[] = []
    const source = new StreamSource<number, number>(() => { const h = handle<number>(); opened.push(h); return h }, 0,
      (_state, event) => event, (message) => { reports.push(message) }, 5)
    let off = source.subscribe(() => {})
    opened[0]?.end()
    await new Promise(resolve => setTimeout(resolve, 0))
    off()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(opened).toHaveLength(1)
    off = source.subscribe(() => {})
    expect(opened).toHaveLength(2)
    off()
    opened[1]?.fail(new Error('aborted'))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(reports).toEqual([])
    expect(opened).toHaveLength(2)
  })
})

describe('applyBarEvent', () => {
  it('merges history behind older pages, upserts bars, and tracks stale and fresh', () => {
    let state = applyBarEvent(EMPTY_BARS, { kind: 'history', bars: [bar(10, 1), bar(20, 2)], marketOpen: false })
    expect(state).toMatchObject({ loaded: true, marketOpen: false, bars: [bar(10, 1), bar(20, 2)], prepended: 0 })
    state = { ...state, bars: [bar(0, 0), ...state.bars] }
    state = applyBarEvent(state, { kind: 'history', bars: [bar(20, 5), bar(30, 6)], marketOpen: true })
    expect(state.bars).toEqual([bar(0, 0), bar(10, 1), bar(20, 5), bar(30, 6)])
    state = applyBarEvent(state, { kind: 'bar', bar: bar(30, 7) })
    state = applyBarEvent(state, { kind: 'bar', bar: bar(40, 8) })
    state = applyBarEvent(state, { kind: 'bar', bar: bar(10, 9) })
    expect(state.bars.map(b => b.c)).toEqual([0, 9, 5, 7, 8])
    expect(applyBarEvent(state, { kind: 'fresh' })).toBe(state)
    state = applyBarEvent(state, { kind: 'stale', reason: 'reconnected' })
    expect(state.stale).toBe('reconnected')
    expect(applyBarEvent(state, { kind: 'stale', reason: 'reconnected' })).toBe(state)
    expect(applyBarEvent(state, { kind: 'stale', reason: 'gap' }).stale).toBe('gap')
    state = applyBarEvent(state, { kind: 'fresh' })
    expect(state).not.toHaveProperty('stale')
  })

  it('accepts a stale mark before the first history and keeps bars on an empty history', () => {
    let state = applyBarEvent(EMPTY_BARS, { kind: 'stale', reason: 'symbol limit' })
    state = applyBarEvent(state, { kind: 'history', bars: [], marketOpen: false })
    expect(state).toMatchObject({ loaded: true, stale: 'symbol limit', bars: [] })
    state = applyBarEvent({ ...state, bars: [bar(1, 1)] }, { kind: 'history', bars: [], marketOpen: true })
    expect(state.bars).toEqual([bar(1, 1)])
  })
})

describe('StreamSource losing its stream', () => {
  const lose = (state: string): string => state.endsWith(' (lost)') ? state : `${state} (lost)`

  it('marks the snapshot when the stream ends or fails on its own, and backs off 2, 4, 8, 16, 30, 30 s until it settles', async () => {
    vi.useFakeTimers()
    const opened: ReturnType<typeof handle<number>>[] = []
    const reports: string[] = []
    const source = new StreamSource<number, string>(() => { const h = handle<number>(); opened.push(h); return h }, 'empty',
      (_state, event) => `at ${String(event)}`, (message) => { reports.push(message) }, 2_000,
      { lose, settles: event => event > 0 })
    source.subscribe(() => {})
    opened[0]?.push(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toBe('at 1')
    const delays: number[] = []
    for (let round = 0; round < 6; round++) {
      const latest = opened.at(-1)
      if (round % 2 === 0) latest?.end()
      else latest?.fail(new Error('reset'))
      await vi.advanceTimersByTimeAsync(0)
      expect(source.getSnapshot()).toBe('at 1 (lost)')
      const before = opened.length
      let waited = 0
      while (opened.length === before) {
        await vi.advanceTimersByTimeAsync(1_000)
        waited += 1_000
      }
      delays.push(waited)
      // A reopened stream alone does not clear the mark.
      expect(source.getSnapshot()).toBe('at 1 (lost)')
    }
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 30_000, 30_000])
    expect(MAX_RETRY_MS).toBe(30_000)
    expect(reports).toEqual(['reset', 'reset', 'reset'])
    // An event that does not settle the stream keeps the backoff; one that does resets it.
    opened.at(-1)?.push(0)
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toBe('at 0')
    opened.at(-1)?.end()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(opened).toHaveLength(7)
    await vi.advanceTimersByTimeAsync(1)
    expect(opened).toHaveLength(8)
    opened.at(-1)?.push(5)
    opened.at(-1)?.end()
    await vi.advanceTimersByTimeAsync(0)
    expect(source.getSnapshot()).toBe('at 5 (lost)')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(opened).toHaveLength(9)
    source.close()
  })

  it('leaves the snapshot unmarked when the last subscriber stops the stream', async () => {
    const opened: ReturnType<typeof handle<number>>[] = []
    const source = new StreamSource<number, string>(() => { const h = handle<number>(); opened.push(h); return h }, 'empty',
      (_state, event) => `at ${String(event)}`, () => {}, 5, { lose })
    const off = source.subscribe(() => {})
    opened[0]?.push(1)
    await vi.waitFor(() => { expect(source.getSnapshot()).toBe('at 1') })
    off()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(source.getSnapshot()).toBe('at 1')
  })
})

describe('loseDesk', () => {
  it('marks a desk snapshot disconnected once, and has nothing to mark before the first snapshot', () => {
    const desk: DeskView = {
      mode: 'paper', status: 'ready', statusReason: '', feed: 'iex', usage: { equity: 0, equityLimit: 30, crypto: 0 }, positions: [],
      orders: [], trades: [], actions: [], assets: {}, closed: [], at: 1,
    }
    const lost = loseDesk(desk)
    expect(lost).toEqual({ ...desk, disconnected: true })
    expect(loseDesk(lost)).toBe(lost)
    expect(loseDesk(undefined)).toBeUndefined()
  })
})

describe('BarSource', () => {
  it('pages older history before the first bar, stops at the start of history, and reports a failed page', async () => {
    const stream = handle<BarStreamEvent>()
    const pages: number[] = []
    const reports: string[] = []
    let older: Bar[] = [bar(1, 1), bar(2, 2)]
    let fail = false
    const source = new BarSource(() => stream, async (before) => {
      pages.push(before)
      if (fail) throw new Error('down')
      return { bars: older, complete: older.length < 2 }
    }, (message) => { reports.push(message) }, 10)
    await source.loadOlder()
    expect(pages).toEqual([])
    const off = source.subscribe(() => {})
    expect(source.idle()).toBe(false)
    stream.push({ kind: 'history', bars: [bar(10, 3)], marketOpen: true })
    await vi.waitFor(() => { expect(source.getSnapshot().loaded).toBe(true) })
    const loading = source.loadOlder()
    await source.loadOlder()
    await loading
    expect(pages).toEqual([10])
    expect(source.getSnapshot()).toMatchObject({ bars: [bar(1, 1), bar(2, 2), bar(10, 3)], prepended: 2, complete: false })
    older = [bar(0, 0)]
    await source.loadOlder()
    expect(source.getSnapshot()).toMatchObject({ complete: true, prepended: 1 })
    await source.loadOlder()
    expect(pages).toEqual([10, 1])
    older = [bar(-1, 9), bar(0, 7), bar(1, 7)]
    source.update(state => ({ ...state, complete: false }))
    await source.loadOlder()
    expect(source.getSnapshot()).toMatchObject({ prepended: 1, bars: [bar(-1, 9), bar(0, 0), bar(1, 1), bar(2, 2), bar(10, 3)] })
    expect(pages).toEqual([10, 1, 0])
    fail = true
    source.update(state => ({ ...state, complete: false }))
    await source.loadOlder()
    expect(reports).toEqual(['down'])
    expect(source.getSnapshot().loadingOlder).toBe(false)
    off()
    expect(source.idle()).toBe(true)
    source.close()
    expect(barKey('BTC/USD', '1h')).toBe('BTC/USD|1h')
  })

  it('clears the gateway\'s stale mark when a subscriber reopens the stream, keeping the bars until the new history', async () => {
    const opened: ReturnType<typeof handle<BarStreamEvent>>[] = []
    const source = new BarSource(() => { const h = handle<BarStreamEvent>(); opened.push(h); return h },
      async () => ({ bars: [], complete: true }), () => {}, 5)
    const seen: (string | undefined)[] = []
    let off = source.subscribe(() => { seen.push(source.getSnapshot().stale) })
    opened[0]?.push({ kind: 'history', bars: [bar(10, 1)], marketOpen: true })
    opened[0]?.push({ kind: 'stale', reason: 'gateway restarting' })
    await vi.waitFor(() => { expect(source.getSnapshot().stale).toBe('gateway restarting') })
    off()
    off = source.subscribe(() => { seen.push(source.getSnapshot().stale) })
    expect(opened).toHaveLength(2)
    expect(source.getSnapshot()).toMatchObject({ loaded: true, bars: [bar(10, 1)] })
    expect(source.getSnapshot()).not.toHaveProperty('stale')
    expect(source.getSnapshot()).not.toHaveProperty('disconnected')
    opened[1]?.push({ kind: 'history', bars: [bar(10, 2)], marketOpen: true })
    await vi.waitFor(() => { expect(source.getSnapshot().bars).toEqual([bar(10, 2)]) })
    expect(source.getSnapshot()).not.toHaveProperty('stale')
    expect(seen).toContain(undefined)
    off()
    source.close()
  })

  it('marks the chart disconnected when its stream ends or fails, keeps it on reopen, and clears it on history or fresh', async () => {
    const opened: ReturnType<typeof handle<BarStreamEvent>>[] = []
    const source = new BarSource(() => { const h = handle<BarStreamEvent>(); opened.push(h); return h },
      async () => ({ bars: [], complete: true }), () => {}, 5)
    source.subscribe(() => {})
    opened[0]?.push({ kind: 'history', bars: [bar(10, 1)], marketOpen: true })
    await vi.waitFor(() => { expect(source.getSnapshot().loaded).toBe(true) })
    opened[0]?.end()
    await vi.waitFor(() => { expect(opened).toHaveLength(2) })
    expect(source.getSnapshot()).toMatchObject({ disconnected: true, bars: [bar(10, 1)] })
    opened[1]?.push({ kind: 'bar', bar: bar(10, 3) })
    await vi.waitFor(() => { expect(source.getSnapshot().bars).toEqual([bar(10, 3)]) })
    expect(source.getSnapshot().disconnected).toBe(true)
    const marked = source.getSnapshot()
    opened[1]?.end()
    await vi.waitFor(() => { expect(opened).toHaveLength(3) })
    expect(source.getSnapshot()).toBe(marked)
    opened[2]?.push({ kind: 'history', bars: [bar(10, 2)], marketOpen: true })
    await vi.waitFor(() => { expect(source.getSnapshot()).not.toHaveProperty('disconnected') })
    opened[2]?.fail(new Error('reset'))
    await vi.waitFor(() => { expect(opened).toHaveLength(4) })
    expect(source.getSnapshot().disconnected).toBe(true)
    opened[3]?.push({ kind: 'fresh' })
    await vi.waitFor(() => { expect(source.getSnapshot()).not.toHaveProperty('disconnected') })
    source.close()
  })
})
