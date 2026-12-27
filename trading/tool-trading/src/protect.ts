/**
 * The user's protective changes: read the position, open orders, quote, and asset inside the account lock, run
 * {@link checkProtectiveChange}, send the plan, wait for the order stream's acknowledgement outside the lock, and record a
 * user action. A take-profit conversion and a crypto cancel-then-place cancel first and place only once Alpaca reports the
 * order canceled or expired, sized to what is still held; a cancel it still lists is reported `uncertain` and watched for a
 * late cancel, and an order that filled instead is refused. Halt refuses everything;
 * stops already at the broker stay open. No outcome names a client order id.
 *
 * @module @deepseek-ai/dsh-experimental-tool-trading/protect
 */
import {
  type Asset, type BrokerOrder, type BrokerOrderId, type BrokerOrderRequest, checkProtectiveChange, type ClientOrderId, heldQty, openQty,
  type PositionSnapshot, type ProtectiveChange, type ProtectivePlan, type Quote, toTick, type TradingSymbol, type VenueStatus,
} from '@deepseek-ai/dsh-experimental-trading'
import { type TradingVenueGateway, VenueError } from '@deepseek-ai/dsh-experimental-trading-venue'
import { type Ack, ackOf, type AckWatch, type CancelTicket, type CancelWatch } from './acks.ts'
import { compact, failureOf, KEYS_MISSING } from './format.ts'
import { replaceClientOrderId, userOrderId } from './ids.ts'
import type { AccountLock } from './lock.ts'
import type {
  ProtectiveNotice, ProtectiveNoticeKind, ProtectiveOutcome, ProtectiveOutcomeCode, ProtectiveRecord, ProtectiveRequest,
  ProtectiveUncertainCode, UserActionId, UserActionInput, UserActionKind,
} from './types.ts'

/** Collaborators of {@link ProtectiveDesk}. */
export interface ProtectiveDeps {
  readonly venue: () => TradingVenueGateway
  /** The executor's account lock, shared with agent proposals and submissions. */
  readonly lock: AccountLock
  readonly acks: AckWatch
  /** The live crypto stop-limit offset, or undefined while the live value is invalid. */
  readonly offset: () => number | undefined
  /** How long to wait for the order stream's acknowledgement, milliseconds. */
  readonly ackMs: number
  /**
   * Submit with the executor's crypto insufficient-balance retry: a refused reduce-only crypto submission is retried after
   * each `exitRetryMs` entry under the same client order id, then the last refusal is thrown.
   */
  readonly send: (request: BrokerOrderRequest) => Promise<BrokerOrder>
  /** Fold an applied replacement into the journal, so the entry of a journaled order (a bracket leg) follows it. */
  readonly rekey: (successor: BrokerOrder) => Promise<void>
  readonly mintActionId: () => UserActionId
  /** Record a user action; never rejects (a failed journal write is logged by the executor). */
  readonly record: (input: UserActionInput, id: UserActionId) => Promise<void>
  /** Waits between re-reads of open orders after a protective cancel (`cancelSettleMs`). */
  readonly settleMs: readonly number[]
  readonly sleep: (ms: number) => Promise<void>
  /** Cancels sent and still watched; fed by the executor's order-stream handler and by {@link ProtectiveDesk.sweep}. */
  readonly cancels: CancelWatch
  /** How long an unconfirmed cancel stays watched (`cancelWatchMs`). */
  readonly watchMs: number
  /** How long a new order Alpaca did not confirm keeps a further add on its instrument waiting (`reconcileMs`). */
  readonly confirmMs: number
  /** Emit `trading/protective-notice` after the notice's user action is recorded. */
  readonly notify: (notice: ProtectiveNotice) => void
  readonly warn: (message: string) => void
}

type Refused = Extract<ProtectiveOutcome, { readonly kind: 'refused' }>
type Uncertain = Extract<ProtectiveOutcome, { readonly kind: 'uncertain' }>

/** The old stop of a cancel-then-place, placed again under its own id after the new one was refused. */
interface Restoring {
  /** The cancelled stop. */
  readonly orderId: BrokerOrderId
  readonly price: number
  /** Why Alpaca refused the new stop. */
  readonly reason: string
}

/** The old stop of a cancel-then-place to place again, and why. */
interface Restore {
  /** The cancelled stop. */
  readonly order: BrokerOrder
  /** The new stop's quantity. */
  readonly qty: number
  readonly old: StopLimit
  readonly actionId: UserActionId
  readonly record: ProtectiveRecord
  readonly ticker: string
  /** Why Alpaca refused the new stop. */
  readonly reason: string
  /** The stream reported the refusal after the venue call returned. */
  readonly late: boolean
}

/** What the locked step produced: an outcome decided there, or an order to acknowledge. */
type Sent =
  | {
    readonly kind: 'decided'
    readonly outcome: Refused | Uncertain
    readonly record: ProtectiveRecord | undefined
    readonly ticker: string | undefined
  }
  | {
    readonly kind: 'sent'
    /** The deterministic client order id the acknowledgement and the lookup follow. */
    readonly clientOrderId: ClientOrderId
    /**
     * The order a pending outcome names: the new or successor order Alpaca returned; when Alpaca did not confirm the call,
     * the replaced order (a replace) or none (a new order).
     */
    readonly orderId: BrokerOrderId | undefined
    readonly ack: Promise<Ack | undefined>
    /** An atomic replace, whose applied successor the journal follows. */
    readonly replace: boolean
    /** Set when the order is the old stop placed again, whose verdict decides `stop-restored` or `stop-lost`. */
    readonly restoring: Restoring | undefined
    /** Set when the order follows a cancel that applied: a not-applied or missing verdict cannot mean "nothing changed". */
    readonly gap: Gap | undefined
    readonly record: ProtectiveRecord
    readonly ticker: string
  }

/** The cancel an order follows, and what its outcome becomes when Alpaca does not apply or never confirms the order. */
interface AfterCancel {
  /** The order cancelled before this one. */
  readonly cancelled: BrokerOrderId
  /** The `uncertain` code and message when Alpaca never decides the order. */
  readonly code: ProtectiveUncertainCode
  readonly message: string
  /** What the position lost when Alpaca refuses the undecided order later. */
  readonly notice: ProtectiveNoticeKind
  /** The late notice's journal note, from the status Alpaca reported. */
  readonly lateNote: (status: string) => string
}

/**
 * What a refused placement runs, inside the account lock, with the venue's reason; `late` is set when the order stream
 * reported the refusal after the venue call returned (the position may have changed since).
 */
type OnRefused = (reason: string, late: boolean) => Sent | Promise<Sent>

/** {@link AfterCancel} with what a not-applied verdict runs: the restore of the old stop, or `take-profit-lost`. */
interface Gap extends AfterCancel {
  readonly refused: OnRefused
}

/** What one protective change concluded, for its user action. */
interface Concluded {
  readonly outcome: ProtectiveOutcome
  readonly orderId: BrokerOrderId | undefined
  readonly record: ProtectiveRecord | undefined
  readonly ticker: string | undefined
}

/** Where a watched venue call's outcome goes. */
interface Destination {
  /** The replaced order of an atomic replace; undefined for a new order. */
  readonly replaced: BrokerOrderId | undefined
  readonly record: ProtectiveRecord
  readonly ticker: string
  /** What a refused call (not an unknown outcome) becomes, from the venue's reason. */
  readonly refused: OnRefused
  /** Set when the call places an order after a cancel applied; `refused` then also handles a later not-applied verdict. */
  readonly after: AfterCancel | undefined
}

/** The stop and limit prices of a stop-limit. */
interface StopLimit {
  readonly stopPrice: number
  readonly limitPrice: number
}

/** The order a cancel-first change cancels — the old stop or the take-profit — and how each step words it. */
interface LateCancel {
  readonly code: ProtectiveUncertainCode
  /** The user action of the change, and of its late notice. */
  readonly action: UserActionKind
  /** The `uncertain` outcome's message. */
  readonly uncertain: (ticker: string) => string
  /** The late notice's journal note. */
  readonly note: (ticker: string) => string
  /** The refusal when the order filled before its cancel. */
  readonly filled: string
  /** The order, as the refusal for nothing left to protect names it. */
  readonly what: string
}

/** A change to check, and what its user action records. */
interface Planned {
  readonly change: ProtectiveChange
  readonly record: ProtectiveRecord
}

/** The broker facts one check reads for the instrument. */
interface Facts {
  readonly symbol: TradingSymbol
  readonly position: PositionSnapshot | undefined
  readonly quote: Quote
  readonly asset: Asset
}

const GATES: Readonly<Record<Exclude<VenueStatus, 'ready'>, string>> = {
  halted: 'trading is halted', blocked: 'new orders are blocked because the account cannot be made safe', unconfigured: KEYS_MISSING,
}
const NOT_OPEN = 'This order is no longer open'
const OFFSET_INVALID = 'The crypto stop-limit offset must be between 0.1% and 5%'
const AT_BREAK_EVEN = 'Your stop is already at or above break-even'
const REPLACE_UNSUPPORTED = 'Alpaca can\'t change a crypto stop in place; use Edit stop… to replace it (briefly unprotected)'
const PENDING_NOTE = 'Alpaca has not confirmed the change yet'
const LATE: Readonly<Record<ProtectiveNoticeKind, LateCancel>> = {
  'stop-gone': {
    code: 'stop-cancel-unconfirmed', action: 'order-move',
    uncertain: ticker => 'Alpaca has not confirmed the old stop\'s cancel yet; the new stop was not placed — if the cancel goes through, '
      + `${ticker} is unprotected`,
    note: ticker => `Alpaca cancelled the old stop after all — ${ticker} is now unprotected`,
    filled: 'The old stop filled before Alpaca cancelled it — no new stop was placed', what: 'old stop',
  },
  'take-profit-gone': {
    code: 'take-profit-cancel-unconfirmed', action: 'stop-add',
    uncertain: ticker => 'Alpaca has not confirmed the take-profit\'s cancel yet; the stop was not added — if the cancel goes through, '
      + `${ticker} has no take-profit`,
    note: ticker => `Alpaca cancelled the take-profit after all — ${ticker} has no take-profit; place it again`,
    filled: 'The take-profit filled before Alpaca cancelled it — no stop was added', what: 'take-profit',
  },
}
/** The form of every client order id the desk mints (SHA-256 hex). */
const CLIENT_ORDER_ID = /\b[0-9a-f]{64}\b/gu

const refused = (code: ProtectiveOutcomeCode, message: string, params: Readonly<Record<string, string | number>> = {}): Refused =>
  ({ kind: 'refused', code, message, params })

const decided = (outcome: Refused | Uncertain, ticker: string | undefined, record?: ProtectiveRecord): Sent =>
  ({ kind: 'decided', outcome, record, ticker })

const tickerOf = (request: ProtectiveRequest): string | undefined => ('symbol' in request ? request.symbol.ticker : undefined)

/** A venue failure as the user reads it, never naming a client order id. */
function failureText(error: unknown): string {
  return failureOf(error).message.replace(CLIENT_ORDER_ID, '(client order id)')
}

/** Rounds away float noise from a quantity difference. */
const QTY_PRECISION = 1e9

/** Whether a cancel that failed may still have applied: Alpaca did not answer, or did not confirm it. */
const cancelMaybeApplied = (error: unknown): boolean =>
  error instanceof VenueError && (error.code === 'unavailable' || error.code === 'unknown-outcome')

const restoredText = (restoring: Restoring): string =>
  `Alpaca refused the new stop: ${restoring.reason} — the change was not applied and the old stop at ${restoring.price} was placed again`

const lostText = (restoring: Restoring, restoreReason: string, ticker: string): string => 'The old stop was cancelled and Alpaca '
  + `refused both the new stop (${restoring.reason}) and the old one placed again (${restoreReason}) — ${ticker} is unprotected`

/**
 * The new and old prices of a crypto stop-limit changed by cancel-then-place.
 * @returns undefined unless the order is a stop-limit and the change sets its stop and limit (a take-profit never qualifies).
 */
function gapPrices(plan: ProtectivePlan<BrokerOrder> & { readonly kind: 'replace' }): { readonly next: StopLimit; readonly old: StopLimit }
  | undefined {
  const { order, change } = plan
  if (order.type !== 'stop_limit' || order.stopPrice === undefined || order.limitPrice === undefined || change.stopPrice === undefined
    || change.limitPrice === undefined) return undefined
  return { next: { stopPrice: change.stopPrice, limitPrice: change.limitPrice },
    old: { stopPrice: order.stopPrice, limitPrice: order.limitPrice } }
}

/** The record of a moved price: from the order's current price, when it has one, to the new one. */
function priced(target: ProtectiveRecord['target'], from: number | undefined, to: number): ProtectiveRecord {
  return from === undefined ? { target, to } : { target, from, to }
}

/** The change a move or break-even asks of its open order, or the refusal decided before the check. */
function moveOf(request: Extract<ProtectiveRequest, { readonly orderId: unknown }>, target: BrokerOrder, facts: Facts): Planned | Refused {
  const orderId = target.id
  if (request.kind === 'break-even') {
    const { position, symbol } = facts
    if (position === undefined) return refused('no-position', `You hold no long position in ${symbol.ticker}`, { ticker: symbol.ticker })
    const stopPrice = toTick(position.avgEntryPrice, facts.asset.priceIncrement, 'up')
    if (target.stopPrice !== undefined && stopPrice <= target.stopPrice) {
      return refused('stop-lowered', AT_BREAK_EVEN, { price: target.stopPrice })
    }
    return { change: { kind: 'move-stop', orderId, stopPrice }, record: priced('stop', target.stopPrice, stopPrice) }
  }
  const { change } = request
  if ('trail' in change) {
    return { change: { kind: 'move-trail', orderId, trail: change.trail }, record: { target: 'trail', trail: change.trail } }
  }
  if ('limitPrice' in change) {
    return { change: { kind: 'move-take-profit', orderId, limitPrice: change.limitPrice },
      record: priced('take-profit', target.limitPrice, change.limitPrice) }
  }
  return { change: { kind: 'move-stop', orderId, stopPrice: change.stopPrice, lower: request.lower },
    record: priced('stop', target.stopPrice, change.stopPrice) }
}

/** The executor's protective path. */
export class ProtectiveDesk {
  /**
   * Per ticker, the client order id of a new order whose outcome stayed pending with no order id: a further add on that
   * ticker looks it up first, so a retry cannot place a second stop before Alpaca lists the first.
   */
  private readonly confirming = new Map<string, ClientOrderId>()
  /** Orders placed after a cancel applied that Alpaca has not decided yet, watched for a late refusal. */
  private readonly placing = new Set<ClientOrderId>()

  /** @param deps - venue, lock, acknowledgements, cancel watch, settings, and journal hooks. */
  constructor(private readonly deps: ProtectiveDeps) {}

  /**
   * Run one protective change end to end and record it as a `stop-add` or `order-move` user action.
   * @param request - the validated request.
   * @returns the readable outcome; a refusal or venue failure resolves as `refused`, a cancel or restore Alpaca has not
   *   confirmed as `uncertain`.
   */
  async run(request: ProtectiveRequest): Promise<ProtectiveOutcome> {
    const actionId = this.deps.mintActionId()
    const kind: UserActionKind = request.kind === 'add-stop' || request.kind === 'add-trail' ? 'stop-add' : 'order-move'
    let sent: Sent
    try {
      sent = await this.deps.lock.run(() => this.send(request, actionId))
    } catch (error) {
      sent = decided(refused('venue', failureText(error)), tickerOf(request))
    }
    const { outcome, orderId, record, ticker } = await this.conclude(sent)
    await this.deps.record(compact<UserActionInput>({ kind, ticker, orderId, orders: undefined,
      outcome: outcome.kind === 'refused' || outcome.kind === 'uncertain' ? 'failed' : 'done',
      note: outcome.kind === 'pending' ? PENDING_NOTE : 'message' in outcome ? outcome.message : undefined, protect: record }), actionId)
    return outcome
  }

  /**
   * Read a sent order's verdict from the stream, else one lookup. An order placed after a cancel that Alpaca did not apply
   * runs its `gap.refused` step inside the account lock (the restore of the old stop, or `take-profit-lost`); one it never
   * decided is `uncertain` naming the cancelled order.
   */
  private async conclude(sent: Sent): Promise<Concluded> {
    if (sent.kind === 'decided') {
      const { outcome } = sent
      return { outcome, orderId: outcome.kind === 'uncertain' ? outcome.orderId : undefined, record: sent.record, ticker: sent.ticker }
    }
    const ack = await sent.ack ?? await this.lookup(sent.clientOrderId)
    if (ack === undefined && sent.orderId === undefined) this.remember(sent.ticker, sent.clientOrderId)
    const { gap, ticker } = sent
    if (gap !== undefined && ack?.applied === false) {
      const reason = `Alpaca ${ack.order.status} it`
      return this.conclude(await this.deps.lock.run(async () => gap.refused(reason, true)))
    }
    let outcome: ProtectiveOutcome
    if (sent.restoring !== undefined) {
      outcome = restored(sent.restoring, ack, ticker)
      if (ack === undefined) {
        this.watchPlacement(sent.clientOrderId, { kind: 'stop-gone', ticker, orderId: sent.restoring.orderId }, sent.record,
          status => `Alpaca ${status} the old stop placed again after all — ${ticker} is now unprotected`)
      }
    } else if (gap !== undefined && ack === undefined) {
      outcome = { kind: 'uncertain', code: gap.code, orderId: gap.cancelled, message: gap.message, params: { ticker } }
      this.watchPlacement(sent.clientOrderId, { kind: gap.notice, ticker, orderId: gap.cancelled }, sent.record, gap.lateNote)
    } else outcome = await this.settle(sent, ack)
    const orderId = outcome.kind === 'uncertain' ? outcome.orderId : ack?.order.id ?? sent.orderId
    return { outcome, orderId, record: sent.record, ticker }
  }

  /**
   * The outcome of a new order or a replace from its verdict; an applied replace is folded into the journal, and a failed
   * fold is logged without changing the outcome.
   */
  private async settle(sent: Sent & { readonly kind: 'sent' }, ack: Ack | undefined): Promise<ProtectiveOutcome> {
    if (ack === undefined) return sent.orderId === undefined ? { kind: 'pending' } : { kind: 'pending', orderId: sent.orderId }
    if (!ack.applied) return refused('not-applied', `Alpaca ${ack.order.status} the change`)
    if (sent.replace) {
      // The change applied at Alpaca whether or not the journal follows it (it is closed once the executor is disposed).
      await this.deps.rekey(ack.order).catch((error: unknown) => {
        const change = JSON.stringify({ kind: 'order-move', ticker: sent.ticker, orderId: ack.order.id })
        this.deps.warn(`could not follow a protective change in the journal ${change}: ${(error as Error).message}`)
      })
    }
    return { kind: 'applied', orderId: ack.order.id }
  }

  /** Inside the account lock: gate, read, check, and send; registers the acknowledgement wait before the venue call. */
  private async send(request: ProtectiveRequest, actionId: UserActionId): Promise<Sent> {
    const venue = this.deps.venue()
    const status = venue.status()
    if (status !== 'ready') return decided(refused(status, GATES[status]), tickerOf(request))
    const offset = this.deps.offset()
    if (offset === undefined) return decided(refused('offset-range', OFFSET_INVALID), tickerOf(request))
    if (request.kind === 'add-stop' || request.kind === 'add-trail') {
      const { qty, symbol } = request
      const planned: Planned = request.kind === 'add-stop'
        ? { change: { kind: 'add-stop', qty, stopPrice: request.stopPrice }, record: { target: 'stop', qty, to: request.stopPrice } }
        : { change: { kind: 'add-trail', qty, trail: request.trail }, record: { target: 'trail', qty, trail: request.trail } }
      // Before the open-order read, so a previous stop Alpaca now knows is counted by it.
      if (!(await this.confirmed(symbol.ticker))) {
        return decided(refused('change-in-progress', `Your previous stop on ${symbol.ticker} is still being confirmed — try again in a `
          + 'moment', { ticker: symbol.ticker }), symbol.ticker, planned.record)
      }
      const [positions, orders] = await Promise.all([venue.positions(), venue.openOrders()])
      return this.check(request, planned, await this.facts(symbol, positions), orders, offset, actionId)
    }
    const [positions, orders] = await Promise.all([venue.positions(), venue.openOrders()])
    const target = orders.find(order => order.id === request.orderId)
    if (target === undefined) return decided(refused('not-found', NOT_OPEN), undefined)
    const read = await this.facts(target.symbol, positions)
    const planned = moveOf(request, target, read)
    if ('code' in planned) return decided(planned, target.symbol.ticker)
    return this.check(request, planned, read, orders, offset, actionId)
  }

  /** The quote, asset, and position of one instrument. */
  private async facts(symbol: TradingSymbol, positions: readonly PositionSnapshot[]): Promise<Facts> {
    const venue = this.deps.venue()
    const [quote, asset] = await Promise.all([venue.latestQuote(symbol), venue.asset(symbol)])
    return { symbol, quote, asset, position: positions.find(position => position.symbol.ticker === symbol.ticker) }
  }

  /**
   * Whether no earlier new order on the ticker is still unconfirmed: one Alpaca now knows is dropped from the guard (the
   * open-order read then counts it); one it still does not know keeps the guard.
   */
  private async confirmed(ticker: string): Promise<boolean> {
    const id = this.confirming.get(ticker)
    if (id === undefined) return true
    if (await this.deps.venue().order(id) === undefined) return false
    this.forget(ticker, id)
    return true
  }

  /** Guard a new order Alpaca did not confirm until the stream decides it or `confirmMs` passes (or the executor stops). */
  private remember(ticker: string, id: ClientOrderId): void {
    this.confirming.set(ticker, id)
    void this.deps.acks.wait(id, this.deps.confirmMs).verdict.then(() => { this.forget(ticker, id) })
  }

  private forget(ticker: string, id: ClientOrderId): void {
    if (this.confirming.get(ticker) === id) this.confirming.delete(ticker)
  }

  /**
   * Keep watching an order placed after a cancel applied that Alpaca never decided (an `uncertain` outcome): its first
   * decisive stream state within `watchMs`, or a lookup after a stream gap or at the end of the window, decides. Refused
   * (rejected, canceled, or expired), it is recorded and emitted as a late notice; live or filled, the watch ends silently;
   * after the executor stops, nothing is looked up.
   */
  private watchPlacement(id: ClientOrderId, notice: Omit<ProtectiveNotice, 'actionId'>, record: ProtectiveRecord,
    note: (status: string) => string): void {
    this.placing.add(id)
    void this.deps.acks.wait(id, this.deps.watchMs).verdict
      .then(async (ack) => {
        const verdict = ack ?? (this.deps.acks.disposed ? undefined : await this.lookup(id))
        this.placing.delete(id)
        if (verdict?.applied === false) await this.lateNotice(notice, record, note(verdict.order.status))
      })
      .catch((error: unknown) => {
        this.deps.warn(`could not report the late refusal of an order placed after ${notice.orderId}: ${failureText(error)}`)
      })
  }

  private async check(request: ProtectiveRequest, planned: Planned, facts: Facts, orders: readonly BrokerOrder[], offset: number,
    actionId: UserActionId): Promise<Sent> {
    const ticker = facts.symbol.ticker
    const check = checkProtectiveChange(facts.position, orders, facts.quote, planned.change,
      { asset: facts.asset, cryptoStopLimitOffset: offset })
    if (!check.ok) {
      const [first] = check.refusals
      return decided(refused(first.code, first.message, first.params), ticker, planned.record)
    }
    return this.execute(check.plan, request, actionId, planned.record, ticker)
  }

  private async execute(plan: ProtectivePlan<BrokerOrder>, request: ProtectiveRequest, actionId: UserActionId, record: ProtectiveRecord,
    ticker: string): Promise<Sent> {
    const venue = this.deps.venue()
    const venueRefusal = (reason: string): Sent => decided(refused('venue', reason), ticker, record)
    switch (plan.kind) {
      case 'submit': {
        const clientOrderId = userOrderId(actionId)
        return this.sendWatched(clientOrderId, () => this.deps.send({ ...plan.order, clientOrderId }),
          { replaced: undefined, record, ticker, refused: venueRefusal, after: undefined })
      }
      case 'replace': {
        if (!venue.replaceSupported(plan.order.symbol.assetClass)) {
          const prices = request.kind === 'move' && request.briefGap ? gapPrices(plan) : undefined
          if (prices === undefined) return decided(refused('replace-unsupported', REPLACE_UNSUPPORTED), ticker, record)
          return this.cancelThenPlace(plan.order, prices, actionId, { ...record, briefGap: true }, ticker)
        }
        const clientOrderId = replaceClientOrderId(plan.order.clientOrderId, plan.change)
        return this.sendWatched(clientOrderId, () => venue.replaceOrder(plan.order.id, plan.change, clientOrderId),
          { replaced: plan.order.id, record, ticker, refused: venueRefusal, after: undefined })
      }
      case 'convert':
        return this.convert(plan, actionId, { ...record, converted: true }, ticker)
      /* v8 ignore next 2 -- closed-union exhaustiveness guard */
      default:
        return plan satisfies never
    }
  }

  /**
   * Register the acknowledgement wait, then call the venue. A refused call ends the wait and goes to `to.refused` with its
   * reason; a call Alpaca did not confirm may still have applied, so it stays sent and the wait and the one lookup decide.
   */
  private async sendWatched(clientOrderId: ClientOrderId, call: () => Promise<BrokerOrder>, to: Destination): Promise<Sent> {
    const { replaced, record, ticker, after } = to
    const gap: Gap | undefined = after === undefined ? undefined : { ...after, refused: to.refused }
    const wait = this.deps.acks.wait(clientOrderId, this.deps.ackMs)
    const watched = (orderId: BrokerOrderId | undefined): Sent =>
      ({ kind: 'sent', clientOrderId, orderId, ack: wait.verdict, replace: replaced !== undefined, restoring: undefined, gap, record,
        ticker })
    try {
      return watched((await call()).id)
    } catch (error) {
      if (failureOf(error).outcome === 'unknown') return watched(replaced)
      wait.cancel()
      return to.refused(failureText(error), false)
    }
  }

  /**
   * Cancel the standalone take-profit, then place the OCO pair once Alpaca reports it canceled or expired, for the
   * requested quantity or what is still free if the take-profit partly filled. The downside is never uncovered (no stop
   * existed for these shares); only the take-profit is absent between the two calls.
   */
  private async convert(plan: ProtectivePlan<BrokerOrder> & { readonly kind: 'convert' }, actionId: UserActionId,
    record: ProtectiveRecord, ticker: string): Promise<Sent> {
    const { takeProfit } = plan
    const qty = await this.clear(takeProfit, 'take-profit-gone', plan.order.qty, record, ticker)
    if (typeof qty !== 'number') return qty
    const clientOrderId = userOrderId(actionId, 'oco')
    return this.sendWatched(clientOrderId, () => this.deps.send({ ...plan.order, qty, clientOrderId }), {
      replaced: undefined, record, ticker,
      refused: reason => decided(refused('take-profit-lost', `The take-profit was cancelled but Alpaca refused the OCO pair: ${reason} `
        + '— place the take-profit again', { ticker }), ticker, record),
      after: { cancelled: takeProfit.id, code: 'oco-place-unconfirmed', message: 'The take-profit was cancelled and Alpaca has not '
        + `confirmed the OCO pair yet — if it was not placed, ${ticker} has no stop and no take-profit`, notice: 'take-profit-gone',
      lateNote: status => `Alpaca ${status} the OCO pair after all — ${ticker} has no stop and no take-profit; place them again` },
    })
  }

  /**
   * Change a crypto stop by cancel-then-place, after the user accepted the brief gap: cancel the stop, then place a
   * stop-limit with the new prices once Alpaca reports it canceled or expired, for its quantity or what is still held if it
   * partly filled. `send` retries an insufficient-balance refusal on `exitRetryMs` (Alpaca releases a cancelled stop's
   * coins about a second later); a stop still refused, or later reported not applied, is followed by
   * {@link ProtectiveDesk.restore}.
   */
  private async cancelThenPlace(order: BrokerOrder, prices: { readonly next: StopLimit; readonly old: StopLimit }, actionId: UserActionId,
    record: ProtectiveRecord, ticker: string): Promise<Sent> {
    const qty = await this.clear(order, 'stop-gone', openQty(order), record, ticker)
    if (typeof qty !== 'number') return qty
    const clientOrderId = userOrderId(actionId, 'place')
    const request: BrokerOrderRequest = { symbol: order.symbol, side: 'sell', qty, type: 'stop_limit', ...prices.next, timeInForce: 'gtc',
      clientOrderId }
    return this.sendWatched(clientOrderId, () => this.deps.send(request), {
      replaced: undefined, record, ticker,
      refused: (reason, late) => this.restore({ order, qty, old: prices.old, actionId, record, ticker, reason, late }),
      after: { cancelled: order.id, code: 'stop-place-unconfirmed', message: 'The old stop was cancelled and Alpaca has not confirmed '
        + `the new stop yet — if it was not placed, ${ticker} is unprotected`, notice: 'stop-gone',
      lateNote: status => `Alpaca ${status} the new stop after all — ${ticker} is now unprotected` },
    })
  }

  /**
   * The new stop was refused after its retries: place the old stop again — the quantity the new one had, its old stop and
   * limit prices, `stop_limit`, `gtc` — under its own deterministic id, so the position keeps the protection it had. A
   * refusal the stream reported later first re-reads what is still held and free (on a failed re-read, the new stop's
   * quantity, logged), and nothing held is refused with `no-position`. Only a refused restore reports `stop-lost`; one
   * Alpaca did not confirm stays sent, and its verdict decides.
   */
  private async restore(again: Restore): Promise<Sent> {
    const { order, old, actionId, record, ticker, reason } = again
    const qty = again.late ? await this.stillFree(ticker, again.qty) : again.qty
    if (qty <= 0) {
      return decided(refused('no-position', `No ${ticker} is left to protect — the old stop was cancelled, Alpaca refused the new stop `
        + `(${reason}), and nothing was placed again`, { ticker }), ticker, record)
    }
    const clientOrderId = userOrderId(actionId, 'restore')
    const restoring: Restoring = { orderId: order.id, price: old.stopPrice, reason }
    const wait = this.deps.acks.wait(clientOrderId, this.deps.ackMs)
    try {
      await this.deps.send({ symbol: order.symbol, side: 'sell', qty, type: 'stop_limit', ...old, timeInForce: 'gtc', clientOrderId })
    } catch (error) {
      if (failureOf(error).outcome === 'unknown') {
        return { kind: 'sent', clientOrderId, orderId: undefined, ack: wait.verdict, replace: false, restoring, gap: undefined, record,
          ticker }
      }
      wait.cancel()
      return decided(refused('stop-lost', lostText(restoring, failureText(error), ticker), { ticker }), ticker, record)
    }
    // Alpaca accepted the old stop again; the outcome does not wait for the stream.
    wait.cancel()
    return decided(refused('stop-restored', restoredText(restoring), { ticker, price: restoring.price }), ticker, record)
  }

  /**
   * Cancel the order a cancel-first change replaces and size what follows it. Alpaca must report the order canceled or
   * expired (by the stream or a lookup by broker id); a fill is refused (`filled-during-cancel`), and a cancel still listed
   * or whose end is unknown is `uncertain` and watched. The position and open orders are then re-read, so the new order
   * sells at most what is still held and not held by other exits; when that read fails, the quantity checked before the
   * cancel, less what the order filled since, is placed (the read failure is logged).
   * @returns the quantity to place, or the outcome decided instead.
   */
  private async clear(order: BrokerOrder, kind: ProtectiveNoticeKind, wanted: number, record: ProtectiveRecord,
    ticker: string): Promise<number | Sent> {
    const ticket = this.deps.cancels.watch(order.id)
    const notice = { kind, ticker, orderId: order.id }
    if (!(await this.cancel(order.id, ticket))) return this.unconfirmed(ticket, notice, record)
    const final = ticket.final ?? await this.byId(order.id)
    if (final?.status === 'filled') {
      ticket.dispose()
      return decided(refused('filled-during-cancel', LATE[kind].filled, { ticker }), ticker, record)
    }
    if (final === undefined || (final.status !== 'canceled' && final.status !== 'expired')) return this.unconfirmed(ticket, notice, record)
    ticket.dispose()
    let free: number
    try {
      free = await this.freeQty(ticker)
    } catch (error) {
      // The cancel applied, so placing must go on: the quantity checked before the cancel, less what the order filled since,
      // is still held.
      free = wanted - (final.filledQty - order.filledQty)
      this.deps.warn(`could not re-read ${ticker} after cancelling the ${LATE[kind].what}; placing for the quantity checked before: `
        + failureText(error))
    }
    const qty = Math.round(Math.min(wanted, free) * QTY_PRECISION) / QTY_PRECISION
    if (qty > 0) return qty
    return decided(refused('no-position', `No ${ticker} is left to protect — the ${LATE[kind].what} was cancelled and nothing was placed`,
      { ticker }), ticker, record)
  }

  /** At most `qty` of what is still held and free; `qty` itself when the re-read fails (logged). */
  private async stillFree(ticker: string, qty: number): Promise<number> {
    try {
      return Math.round(Math.min(qty, await this.freeQty(ticker)) * QTY_PRECISION) / QTY_PRECISION
    } catch (error) {
      this.deps.warn(`could not re-read ${ticker} before placing the old stop again; placing for the quantity of the new stop: `
        + failureText(error))
      return qty
    }
  }

  /** What of the instrument is held and not held by other open exits. */
  private async freeQty(ticker: string): Promise<number> {
    const venue = this.deps.venue()
    const [positions, orders] = await Promise.all([venue.positions(), venue.openOrders()])
    const position = positions.find(held => held.symbol.ticker === ticker)
    return position === undefined ? 0 : position.qty - heldQty(orders, ticker)
  }

  /** Send a cancel with its watch started first; true once Alpaca dropped the order, false while it still lists it. */
  private async cancel(id: BrokerOrderId, ticket: CancelTicket): Promise<boolean> {
    try {
      await this.deps.venue().cancelOrder(id)
    } catch (error) {
      if (!cancelMaybeApplied(error)) {
        ticket.dispose()
        throw error
      }
    }
    return this.gone(id, ticket)
  }

  /**
   * Wait until a cancelled order leaves the open orders, re-reading after each `settleMs` entry; a final state the stream
   * reported meanwhile counts too (also one that arrived while the last re-read was in flight), and a failed re-read counts
   * as still listed.
   */
  private async gone(id: BrokerOrderId, ticket: CancelTicket): Promise<boolean> {
    for (const wait of this.deps.settleMs) {
      await this.deps.sleep(wait)
      if (ticket.final !== undefined || !(await this.listed(id))) return true
    }
    return ticket.final !== undefined
  }

  private async listed(id: BrokerOrderId): Promise<boolean> {
    try {
      return (await this.deps.venue().openOrders()).some(order => order.id === id)
    } catch (readError) {
      // An unread list cannot show the order gone; the cancel stays unconfirmed.
      void readError
      return true
    }
  }

  /** The order by broker id; undefined when Alpaca has no record of it or the read failed. */
  private async byId(id: BrokerOrderId): Promise<BrokerOrder | undefined> {
    try {
      return await this.deps.venue().orderById(id)
    } catch (readError) {
      // An unread order has no known end; the caller reports the cancel uncertain.
      void readError
      return undefined
    }
  }

  /**
   * The cancel was sent but its end is not known: report the outcome as uncertain, place nothing, and keep watching for
   * `watchMs`, re-reading at its end; a cancel that applies later is recorded and emitted as a notice.
   */
  private unconfirmed(ticket: CancelTicket, notice: Omit<ProtectiveNotice, 'actionId'>, record: ProtectiveRecord): Sent {
    const late = LATE[notice.kind]
    const warned = (error: unknown): void => {
      this.deps.warn(`could not report the late cancel of ${notice.orderId}: ${failureText(error)}`)
    }
    ticket.arm(this.deps.watchMs, () => { this.lateNotice(notice, record, late.note(notice.ticker)).catch(warned) },
      () => this.reread([notice.orderId]).catch(warned))
    return decided({ kind: 'uncertain', code: late.code, orderId: notice.orderId, message: late.uncertain(notice.ticker),
      params: { ticker: notice.ticker } }, notice.ticker, record)
  }

  /**
   * Re-read what the stream may have missed during a gap: every armed cancel watch (see {@link ProtectiveDesk.reread}), and
   * every watched placement Alpaca has not decided, looked up by client order id and fed to the acknowledgement watch, so
   * a cancel that applied or a placement refused meanwhile is still reported as a notice.
   * @returns when every watched order was re-read.
   */
  async sweep(): Promise<void> {
    const venue = this.deps.venue()
    const placed = async (id: ClientOrderId): Promise<void> => {
      const view = await venue.order(id)
      if (view !== undefined) this.deps.acks.observe(view)
    }
    await Promise.all([this.reread(this.deps.cancels.armed()), ...[...this.placing].map(placed)])
  }

  /**
   * Re-read watched cancels (after a stream gap, and at a watch's end): an order Alpaca no longer lists is looked up by
   * broker id and its final view fed to the cancel watch.
   */
  private async reread(ids: readonly BrokerOrderId[]): Promise<void> {
    if (ids.length === 0) return
    const venue = this.deps.venue()
    const listed = new Set((await venue.openOrders()).map(order => order.id))
    const views = await Promise.all(ids.filter(id => !listed.has(id)).map(id => venue.orderById(id)))
    for (const view of views) if (view !== undefined) this.deps.cancels.observe(view)
  }

  /**
   * Record what changed after an uncertain outcome (a cancel that applied, or an order placed after it that Alpaca refused)
   * as its own user action, then emit the notice.
   */
  private async lateNotice(notice: Omit<ProtectiveNotice, 'actionId'>, record: ProtectiveRecord, note: string): Promise<void> {
    const actionId = this.deps.mintActionId()
    await this.deps.record({ kind: LATE[notice.kind].action, ticker: notice.ticker, orderId: notice.orderId, outcome: 'failed', note,
      protect: { ...record, notice: notice.kind } }, actionId)
    this.deps.notify({ ...notice, actionId })
  }

  /** One lookup after the stream stayed silent; a failed lookup leaves the outcome pending. */
  private async lookup(id: ClientOrderId): Promise<Ack | undefined> {
    let order: BrokerOrder | undefined
    try {
      order = await this.deps.venue().order(id)
    } catch (lookupError) {
      // The outcome stays pending; the panel follows Alpaca's open orders.
      void lookupError
      return undefined
    }
    return order === undefined ? undefined : ackOf(order)
  }
}

/**
 * The outcome of the old stop placed again, from its verdict: applied is `stop-restored`, not applied is `stop-lost`, and
 * no verdict is `uncertain` — never `stop-lost` while Alpaca may hold it.
 */
function restored(restoring: Restoring, ack: Ack | undefined, ticker: string): ProtectiveOutcome {
  if (ack === undefined) {
    return { kind: 'uncertain', code: 'stop-restore-unconfirmed', orderId: restoring.orderId, params: { ticker, price: restoring.price },
      message: `Alpaca refused the new stop: ${restoring.reason} — the old stop at ${restoring.price} was sent again but Alpaca has not `
        + `confirmed it; if it was not placed, ${ticker} is unprotected` }
  }
  if (!ack.applied) return refused('stop-lost', lostText(restoring, `Alpaca ${ack.order.status} it`, ticker), { ticker })
  return refused('stop-restored', restoredText(restoring), { ticker, price: restoring.price })
}
