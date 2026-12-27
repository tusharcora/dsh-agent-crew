import { describe, expect, it } from 'vitest'
import { follow, messageOf, queue } from '../src/streams.ts'

describe('follow', () => {
  it('yields the current value, then the latest value after notifications, and unsubscribes on abort', async () => {
    let value = 1
    let notify: () => void = () => {}
    let unsubscribed = false
    const controller = new AbortController()
    const iterator = follow((listener) => { notify = listener; return () => { unsubscribed = true } }, () => value, controller.signal)
    expect((await iterator.next()).value).toBe(1)
    value = 2; notify(); value = 3; notify()
    expect((await iterator.next()).value).toBe(3)
    const pending = iterator.next()
    controller.abort()
    expect(await pending).toEqual({ done: true, value: undefined })
    expect(unsubscribed).toBe(true)
  })
})

describe('queue', () => {
  it('yields every item in order and replaces a backlog past the limit with the overflow items', async () => {
    let push: (item: string) => void = () => {}
    let detached = false
    const controller = new AbortController()
    const iterator = queue<string>((listener) => { push = listener; return () => { detached = true } }, 2, () => ['reset', 'mark'],
      controller.signal)
    const first = iterator.next()
    push('a')
    expect((await first).value).toBe('a')
    push('b'); push('c'); push('d')
    expect((await iterator.next()).value).toBe('reset')
    expect((await iterator.next()).value).toBe('mark')
    const pending = iterator.next()
    controller.abort()
    expect((await pending).done).toBe(true)
    expect(detached).toBe(true)
  })
})

describe('messageOf', () => {
  it('reads an error\'s message and renders any other thrown value as text', () => {
    expect(messageOf(new Error('down'))).toBe('down')
    expect(messageOf('refused')).toBe('refused')
  })
})
