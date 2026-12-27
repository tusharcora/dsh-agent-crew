/**
 * Order-stream acknowledgements of protective changes: a wait registered before the venue call resolves with the first
 * decisive state of the order carrying that client order id, including one the stream delivered just before the wait;
 * and the protective cancels the executor keeps watching after Alpaca had not confirmed them.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/acks
 */
import type { BrokerOrder, BrokerOrderId, ClientOrderId, OpenOrderPhase } from '@deepseek-ai/dsh-experimental-trading'

/** A decisive state: the change took effect (`applied`) or did not. */
export interface Ack {
  readonly applied: boolean
  readonly order: BrokerOrder
}

/** One wait: its verdict, and a cancel that ends it early with no verdict. */
export interface AckWait {
  /** The decisive state, or undefined after the wait window, a cancel, or a dispose. */
  readonly verdict: Promise<Ack | undefined>
  cancel(): void
}

const IN_PROGRESS: ReadonlySet<OpenOrderPhase> = new Set(['pending_new', 'pending_replace', 'pending_cancel'])

/**
 * Read a decisive state from an order view.
 * @param order - the new or successor order.
 * @returns applied for a live or filled order, not applied for a rejected, canceled, or expired one, and undefined while
 *   a request is still in progress (`pending_new`, `pending_replace`, `pending_cancel`).
 */
export function ackOf(order: BrokerOrder): Ack | undefined {
  if (order.status === 'rejected' || order.status === 'canceled' || order.status === 'expired') return { applied: false, order }
  if (order.phase !== undefined && IN_PROGRESS.has(order.phase)) return undefined
  return { applied: true, order }
}

/**
 * Waits keyed by client order id. A decisive state nobody waits for is kept for `keepMs`, so a wait registered just after
 * the stream delivered it still resolves; every observed update drops the kept states older than that. Wait timers never
 * keep the process alive. After {@link AckWatch.dispose} every wait resolves at once with no verdict.
 */
export class AckWatch {
  /** Every pending wait per id; a retried change can wait on its deterministic id twice. */
  private readonly waiting = new Map<ClientOrderId, Set<(ack: Ack | undefined) => void>>()
  private readonly early = new Map<ClientOrderId, { readonly ack: Ack; readonly at: number }>()
  private ended = false

  /**
   * @param now - clock, UTC epoch milliseconds.
   * @param keepMs - how long a decisive state nobody waits for is kept, milliseconds.
   */
  constructor(private readonly now: () => number, private readonly keepMs: number) {}

  /**
   * Wait for an order's decisive state.
   * @param id - the order's client order id.
   * @param ms - how long to wait.
   * @returns the verdict and a cancel that ends the wait.
   */
  wait(id: ClientOrderId, ms: number): AckWait {
    if (this.ended) return { verdict: Promise.resolve(undefined), cancel: () => {} }
    const seen = this.early.get(id)
    this.early.delete(id)
    if (seen !== undefined && this.now() - seen.at <= ms) return { verdict: Promise.resolve(seen.ack), cancel: () => {} }
    const { promise, resolve } = Promise.withResolvers<Ack | undefined>()
    const waiters = this.waiting.get(id) ?? new Set()
    const finish = (ack: Ack | undefined): void => {
      clearTimeout(timer)
      waiters.delete(finish)
      if (waiters.size === 0 && this.waiting.get(id) === waiters) this.waiting.delete(id)
      resolve(ack)
    }
    const timer = setTimeout(() => { finish(undefined) }, ms)
    timer.unref()
    waiters.add(finish)
    this.waiting.set(id, waiters)
    return { verdict: promise, cancel: () => { finish(undefined) } }
  }

  /**
   * Fold one order view from the stream.
   * @param order - the order as reported.
   */
  observe(order: BrokerOrder): void {
    if (this.ended) return
    const now = this.now()
    for (const [id, seen] of this.early) if (now - seen.at > this.keepMs) this.early.delete(id)
    const ack = ackOf(order)
    if (ack === undefined) return
    const waiters = this.waiting.get(order.clientOrderId)
    if (waiters !== undefined) {
      for (const finish of [...waiters]) finish(ack)
      return
    }
    this.early.set(order.clientOrderId, { ack, at: now })
  }

  /**
   * Whether {@link AckWatch.dispose} ran: a verdict missing since then means the executor stopped, not that the window ended.
   * @returns true once disposed.
   */
  get disposed(): boolean {
    return this.ended
  }

  /** End every pending wait with no verdict, clearing its timer, and forget the kept states; later waits end at once. */
  dispose(): void {
    this.ended = true
    for (const finish of [...this.waiting.values()].flatMap(waiters => [...waiters])) finish(undefined)
    this.early.clear()
  }
}

/** A watched cancel. */
export interface CancelTicket {
  /**
   * The order's final view as the stream (or a re-read fed to {@link CancelWatch.observe}) reported it — canceled,
   * expired, filled, or another final state — or undefined while it is still open.
   */
  readonly final: BrokerOrder | undefined
  /**
   * Keep watching after the caller stopped waiting: `onGone` runs once if the order is reported canceled or expired within
   * `ms`, immediately when that was already reported. A fill or another final state, `dispose`, or the end of `ms` ends the
   * watch without a call; at the end of `ms`, `onExpire` runs first so the caller can re-read the order (its result may
   * still call `onGone`). A ticket already ended stays ended.
   * @param ms - how long to keep watching.
   * @param onGone - called once when the cancel applies.
   * @param onExpire - a last re-read at the end of `ms`; it must not reject.
   */
  arm(ms: number, onGone: () => void, onExpire: () => Promise<void>): void
  /** Stop watching. */
  dispose(): void
}

interface Watched {
  final?: BrokerOrder
  ended: boolean
  onGone?: () => void
  timer?: ReturnType<typeof setTimeout>
  readonly end: () => void
}

const gone = (order: BrokerOrder): boolean => order.status === 'canceled' || order.status === 'expired'

/**
 * Cancels the protective path sent, keyed by broker order id, fed by every order-stream update and every re-read. After
 * {@link CancelWatch.dispose} a new watch is ended from the start, so arming it is a no-op.
 */
export class CancelWatch {
  private readonly watched = new Map<BrokerOrderId, Set<Watched>>()
  private ended = false

  /**
   * Start watching an order before its cancel is sent, so a cancel the stream reports during the settle window is seen.
   * @param id - the order being cancelled.
   * @returns the ticket.
   */
  watch(id: BrokerOrderId): CancelTicket {
    if (this.ended) return { final: undefined, arm: () => {}, dispose: () => {} }
    const entries = this.watched.get(id) ?? new Set<Watched>()
    this.watched.set(id, entries)
    const entry: Watched = { ended: false, end: () => {
      if (entry.ended) return
      entry.ended = true
      clearTimeout(entry.timer)
      entries.delete(entry)
      if (entries.size === 0) this.watched.delete(id)
    } }
    entries.add(entry)
    return {
      get final(): BrokerOrder | undefined { return entry.final },
      arm: (ms, onGone, onExpire) => {
        if (entry.ended) return
        // An entry still open with a final view was cancelled or expired: any other final state ended it.
        if (entry.final !== undefined) {
          entry.end()
          onGone()
          return
        }
        entry.onGone = onGone
        entry.timer = setTimeout(() => { void onExpire().then(entry.end) }, ms)
        // The watch never keeps the process alive; the executor's dispose ends it on shutdown.
        entry.timer.unref()
      },
      dispose: entry.end,
    }
  }

  /**
   * The orders with an armed watch: the cancels a caller stopped waiting for.
   * @returns their broker order ids.
   */
  armed(): BrokerOrderId[] {
    return [...this.watched].filter(([, entries]) => [...entries].some(entry => entry.onGone !== undefined)).map(([id]) => id)
  }

  /**
   * Fold one order view: canceled or expired marks every watch of that order and calls each armed one once; any other final
   * state ends the watches silently; an open view changes nothing.
   * @param order - the order as reported.
   */
  observe(order: BrokerOrder): void {
    if (order.status === 'open' || order.status === 'partially_filled') return
    for (const entry of [...this.watched.get(order.id) ?? []]) {
      entry.final = order
      if (!gone(order)) {
        entry.end()
        continue
      }
      const { onGone } = entry
      if (onGone === undefined) continue
      entry.end()
      onGone()
    }
  }

  /** End every watch, clearing its timer, so no late cancel is reported after the executor stops; later watches never arm. */
  dispose(): void {
    this.ended = true
    for (const entry of [...this.watched.values()].flatMap(entries => [...entries])) entry.end()
  }
}
