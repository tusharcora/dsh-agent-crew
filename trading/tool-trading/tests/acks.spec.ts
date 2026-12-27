import { brandString } from '@deepseek-ai/dsh-brand'
import type { BrokerOrder, BrokerOrderId, ClientOrderId } from '@deepseek-ai/dsh-experimental-trading'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ackOf, AckWatch, CancelWatch } from '../src/acks.ts'

const cid = (value: string): ClientOrderId => brandString<ClientOrderId>(value)
const oid = (value: string): BrokerOrderId => brandString<BrokerOrderId>(value)
const order = (fields: Partial<BrokerOrder>): BrokerOrder => ({
  id: brandString<BrokerOrderId>('o-2'), clientOrderId: cid('r-1'), symbol: { assetClass: 'equity', ticker: 'AAPL' },
  side: 'sell', type: 'stop', timeInForce: 'gtc', qty: 2, stopPrice: 226, filledQty: 0, status: 'open', phase: 'working', ...fields,
})
/** An order that left the open list: it has no open-order phase. */
const ended = (status: BrokerOrder['status'], fields: Partial<BrokerOrder> = {}): BrokerOrder => {
  const { phase: _phase, ...rest } = order({ ...fields, status })
  return rest
}

describe('acknowledgements', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('reads applied, not applied, and still pending from a successor\'s state', () => {
    expect(ackOf(order({}))).toMatchObject({ applied: true })
    expect(ackOf(order({ phase: 'accepted' }))).toMatchObject({ applied: true })
    expect(ackOf(ended('filled'))).toMatchObject({ applied: true })
    expect(ackOf(ended('rejected'))).toMatchObject({ applied: false })
    expect(ackOf(ended('canceled'))).toMatchObject({ applied: false })
    expect(ackOf(ended('expired'))).toMatchObject({ applied: false })
    expect(ackOf(order({ phase: 'pending_new' }))).toBeUndefined()
    expect(ackOf(order({ phase: 'pending_replace' }))).toBeUndefined()
    expect(ackOf(order({ phase: 'pending_cancel' }))).toBeUndefined()
  })

  it('resolves a wait from a later or an earlier update, and times out without one', async () => {
    const watch = new AckWatch(() => Date.now(), 1_000)
    const later = watch.wait(cid('r-1'), 1_000)
    watch.observe(order({ phase: 'pending_new' }))
    watch.observe(order({}))
    await expect(later.verdict).resolves.toMatchObject({ applied: true })
    watch.observe(ended('rejected', { clientOrderId: cid('r-2') }))
    const early = watch.wait(cid('r-2'), 1_000)
    early.cancel()
    await expect(early.verdict).resolves.toMatchObject({ applied: false })
    const none = watch.wait(cid('r-3'), 1_000)
    vi.advanceTimersByTime(1_000)
    await expect(none.verdict).resolves.toBeUndefined()
    none.cancel()
    const cancelled = watch.wait(cid('r-4'), 1_000)
    cancelled.cancel()
    await expect(cancelled.verdict).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores an earlier update older than the wait window', async () => {
    const watch = new AckWatch(() => Date.now(), 10_000)
    watch.observe(order({}))
    vi.advanceTimersByTime(2_000)
    const stale = watch.wait(cid('r-1'), 1_000)
    vi.advanceTimersByTime(1_000)
    await expect(stale.verdict).resolves.toBeUndefined()
  })

  it('forgets unclaimed updates older than its window whenever another update arrives', async () => {
    const watch = new AckWatch(() => Date.now(), 1_000)
    watch.observe(order({}))
    vi.advanceTimersByTime(1_500)
    watch.observe(order({ clientOrderId: cid('r-2') }))
    const pruned = watch.wait(cid('r-1'), 5_000)
    vi.advanceTimersByTime(5_000)
    await expect(pruned.verdict).resolves.toBeUndefined()
    await expect(watch.wait(cid('r-2'), 5_000).verdict).resolves.toMatchObject({ applied: true })
  })

  it('ends every pending wait and clears its timer on dispose', async () => {
    const watch = new AckWatch(() => Date.now(), 1_000)
    const first = watch.wait(cid('r-1'), 1_000)
    const second = watch.wait(cid('r-2'), 1_000)
    watch.observe(order({ clientOrderId: cid('r-3') }))
    expect(vi.getTimerCount()).toBe(2)
    watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await expect(first.verdict).resolves.toBeUndefined()
    await expect(second.verdict).resolves.toBeUndefined()
    const after = watch.wait(cid('r-3'), 1_000)
    after.cancel()
    await expect(after.verdict).resolves.toBeUndefined()
  })

  it('after dispose, resolves a new wait at once with no verdict, starts no timer, and keeps no update', async () => {
    const watch = new AckWatch(() => Date.now(), 1_000)
    expect(watch.disposed).toBe(false)
    watch.dispose()
    expect(watch.disposed).toBe(true)
    const late = watch.wait(cid('r-1'), 60_000)
    expect(vi.getTimerCount()).toBe(0)
    watch.observe(order({}))
    await expect(late.verdict).resolves.toBeUndefined()
    late.cancel()
    await expect(watch.wait(cid('r-1'), 1_000).verdict).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('resolves every wait on one id and clears every timer on dispose', async () => {
    const watch = new AckWatch(() => Date.now(), 1_000)
    const first = watch.wait(cid('r-1'), 1_000)
    const second = watch.wait(cid('r-1'), 1_000)
    watch.observe(order({}))
    await expect(first.verdict).resolves.toMatchObject({ applied: true })
    await expect(second.verdict).resolves.toMatchObject({ applied: true })
    first.cancel()
    const third = watch.wait(cid('r-2'), 1_000)
    const fourth = watch.wait(cid('r-2'), 1_000)
    third.cancel()
    expect(vi.getTimerCount()).toBe(1)
    const fifth = watch.wait(cid('r-2'), 1_000)
    watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
    await expect(fourth.verdict).resolves.toBeUndefined()
    await expect(fifth.verdict).resolves.toBeUndefined()
  })
})

describe('CancelWatch', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const quiet = async (): Promise<void> => {}

  it('sees a cancel before arming, notifies once after arming, and ends silently on a fill, a dispose, or the window', async () => {
    const watch = new CancelWatch()
    const gone = vi.fn()
    const early = watch.watch(oid('o-1'))
    const twin = watch.watch(oid('o-1'))
    watch.observe(order({ id: oid('o-1'), phase: 'pending_cancel' }))
    watch.observe(order({ id: oid('o-1'), status: 'partially_filled' }))
    expect(early.final).toBeUndefined()
    watch.observe(ended('canceled', { id: oid('o-1') }))
    expect([early.final?.status, twin.final?.status]).toEqual(['canceled', 'canceled'])
    early.dispose()
    twin.dispose()
    const armed = watch.watch(oid('o-2'))
    armed.arm(1_000, gone, quiet)
    expect(watch.armed()).toEqual(['o-2'])
    watch.observe(ended('expired', { id: oid('o-2') }))
    watch.observe(ended('canceled', { id: oid('o-2') }))
    expect(gone).toHaveBeenCalledTimes(1)
    const filled = watch.watch(oid('o-3'))
    watch.observe(ended('filled', { id: oid('o-3'), filledQty: 2 }))
    expect(filled.final).toMatchObject({ status: 'filled', filledQty: 2 })
    filled.arm(1_000, gone, quiet)
    watch.observe(ended('canceled', { id: oid('o-3') }))
    const window = watch.watch(oid('o-4'))
    window.arm(1_000, gone, quiet)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(watch.armed()).toEqual([])
    window.dispose()
    watch.observe(ended('canceled', { id: oid('o-4') }))
    watch.observe(ended('canceled', { id: oid('o-9') }))
    expect(gone).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('calls onGone at once when the cancel was reported before arming', () => {
    const watch = new CancelWatch()
    const gone = vi.fn()
    const ticket = watch.watch(oid('o-1'))
    watch.observe(ended('canceled', { id: oid('o-1') }))
    ticket.arm(1_000, gone, quiet)
    expect(gone).toHaveBeenCalledTimes(1)
    expect([vi.getTimerCount(), watch.armed()]).toEqual([0, []])
  })

  it('re-reads at the end of the window, where a cancel fed then still notifies once', async () => {
    const watch = new CancelWatch()
    const gone = vi.fn()
    const expire = vi.fn(async () => { watch.observe(ended('canceled', { id: oid('o-1') })) })
    watch.watch(oid('o-1')).arm(1_000, gone, expire)
    await vi.advanceTimersByTimeAsync(1_000)
    expect([expire.mock.calls.length, gone.mock.calls.length]).toEqual([1, 1])
    expect(watch.armed()).toEqual([])
  })

  it('arms nothing after dispose', () => {
    const watch = new CancelWatch()
    const gone = vi.fn()
    watch.dispose()
    const late = watch.watch(oid('o-1'))
    late.arm(1_000, gone, quiet)
    expect([vi.getTimerCount(), watch.armed()]).toEqual([0, []])
    watch.observe(ended('canceled', { id: oid('o-1') }))
    expect([late.final, gone.mock.calls.length]).toEqual([undefined, 0])
    late.dispose()
  })

  it('ends every watch and clears its timer on dispose, so no late cancel is reported afterwards', () => {
    const watch = new CancelWatch()
    const gone = vi.fn()
    watch.watch(oid('o-1')).arm(1_000, gone, quiet)
    watch.watch(oid('o-2')).arm(1_000, gone, quiet)
    const unarmed = watch.watch(oid('o-3'))
    expect(vi.getTimerCount()).toBe(2)
    watch.dispose()
    expect(vi.getTimerCount()).toBe(0)
    unarmed.arm(1_000, gone, quiet)
    expect(vi.getTimerCount()).toBe(0)
    for (const name of ['o-1', 'o-2', 'o-3']) watch.observe(ended('canceled', { id: oid(name) }))
    expect(gone).not.toHaveBeenCalled()
  })
})

describe('watch timers', () => {
  it('never keep the process alive', () => {
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const acks = new AckWatch(() => Date.now(), 1_000)
    const wait = acks.wait(cid('r-1'), 60_000)
    const cancels = new CancelWatch()
    cancels.watch(oid('o-1')).arm(60_000, () => {}, async () => {})
    const handles = timers.mock.results.map(result => result.value as ReturnType<typeof setTimeout>)
    expect(handles.map(handle => handle.hasRef())).toEqual([false, false])
    wait.cancel()
    cancels.dispose()
    timers.mockRestore()
  })
})
