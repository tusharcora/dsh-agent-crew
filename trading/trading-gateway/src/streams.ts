/**
 * Async-iterable helpers for Typert stream methods: `follow` coalesces to the latest value; `queue` keeps every item
 * in order with a bounded backlog. Also the gateway's one readable-message helper for caught failures.
 *
 * @module @deepseek-ai/dsh-experimental-trading-gateway/streams
 */

/**
 * Readable message of a caught failure.
 * @param error - what was thrown.
 * @returns the error's message, or the thrown value as text.
 */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Yield `read()` now and again after notifications, skipping values superseded before the consumer pulled them.
 * @param subscribe - registers the change listener; returns its disposer.
 * @param read - current value.
 * @param signal - client cancellation; ends the iteration and unsubscribes.
 * @returns the async generator.
 */
export async function* follow<T>(
  subscribe: (notify: () => void) => () => void, read: () => T, signal: AbortSignal,
): AsyncGenerator<T> {
  let dirty = true
  let wake: (() => void) | undefined
  const notify = (): void => {
    dirty = true
    wake?.()
  }
  const stop = subscribe(notify)
  signal.addEventListener('abort', notify)
  try {
    while (!signal.aborted) {
      if (!dirty) {
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
        continue
      }
      dirty = false
      yield read()
    }
  } finally {
    signal.removeEventListener('abort', notify)
    stop()
  }
}

/**
 * Yield every pushed item in order. When more than `limit` items wait for a slow consumer, the backlog is replaced by
 * the `overflow()` items, which supersede it.
 * @param attach - registers the push callback; returns its disposer.
 * @param limit - largest backlog kept.
 * @param overflow - the items that replace an over-long backlog.
 * @param signal - client cancellation; ends the iteration at once, dropping undelivered items.
 * @returns the async generator.
 */
export async function* queue<T>(
  attach: (push: (item: T) => void) => () => void, limit: number, overflow: () => readonly T[], signal: AbortSignal,
): AsyncGenerator<T> {
  let items: T[] = []
  let wake: (() => void) | undefined
  const push = (item: T): void => {
    items.push(item)
    if (items.length > limit) items = [...overflow()]
    wake?.()
  }
  const onAbort = (): void => { wake?.() }
  const detach = attach(push)
  signal.addEventListener('abort', onAbort)
  try {
    while (!signal.aborted) {
      if (items.length === 0) {
        await new Promise<void>((resolve) => { wake = resolve })
        wake = undefined
        continue
      }
      // One item per pass, so an abort while the consumer holds an item ends the iteration before the next one.
      for (const item of items.splice(0, 1)) yield item
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    detach()
  }
}
