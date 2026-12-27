---
description: "Trading order executor at ctx.tradingExecutor, the trading session projection, and the eight model-facing trading tools of the experimental trading desk."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-tool-trading

## Summary

`dsh-experimental-tool-trading` is the order executor of the experimental trading desk and the eight tools the `trader` agent uses. The service at `ctx.tradingExecutor` is the only broker path the tools offer: it validates each order, checks risk limits under an account lock, records the proposal, asks the user, and after approval re-checks and submits it. Fills are journaled and reported to the proposer. The `trading` session projection folds chart focus, annotations, fill marks, and proposal outcomes for the browser. The root default-exports the service; `./tools` registers the tools, `./command` the `/trading` command, `./prompt` the trader's prompt filter, and `./types` browser-safe types.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### When to choose it

Use it through [`bundle-trading`](../bundle-trading/README.md), which mounts the executor on the host plane and the tools only inside the `trader` agent preset. Mounting the tools in a preset that also has a shell defeats the approval: an agent with a shell can read the broker keys and trade directly.

### Composition

```yaml
# host plane
- id: trading-executor
  name: '@deepseek-ai/dsh-experimental-tool-trading'
  config:
    maxOrderNotional: 1000
# agent preset
- id: trader-prompt
  name: '@deepseek-ai/dsh-experimental-tool-trading/prompt'
- id: tool-trading
  name: '@deepseek-ai/dsh-experimental-tool-trading/tools'
- id: command-trading
  name: '@deepseek-ai/dsh-experimental-tool-trading/command'
```

### The `/trading` command

`/trading` (or `/trading status`) shows the venue's derived status, the account mode, and the reason behind the status; `/trading halt [reason]` halts through `ctx.tradingVenue.halt()` (default reason `halted by the user`); `/trading resume` goes through `ctx.tradingVenue.resume()`, which re-applies the account safety settings and lifts the broker suspension, and reports when a Halt that arrived meanwhile wins. The command is the user's: it runs in the command registry, is logged as `command/run` / `command/done`, and never reaches the model.

The executor injects `tradingVenue`, `tools`, `storageDomain`, `sessions`, and `agents`, reads `approval` when it is composed, and registers the `trading` projection while `sessionProjections` is composed.

### Executor API

Besides the proposal and execution methods the tools call, `ctx.tradingExecutor.journal(day?)` reads one trading day's journal entries (`YYYY-MM-DD`, America/New_York; today when omitted), oldest first: order and cancellation proposals and bracket exit legs. `recordUserAction(input)` records a control the user ran (Halt, Resume, Close, Cancel all & flatten, or a panel cancel) with source `user`, whether it succeeded or failed, and `userActions(day?)` reads one day's user actions, oldest first. `protect(request)` runs one protective change the user confirmed in the panel (see [Protective changes](#protective-changes)), and `protectionTerms()` returns the live `stopStartDistance` and `cryptoStopLimitOffset` the panel reads, or undefined while the live offset is invalid. The [trading subsystem page](../../../docs/subsystems/trading.md) lists every method.

### Configuration

| Field | Default | Applies | Meaning |
|---|---|---|---|
| `maxOrderNotional` | `1000` | live | Largest estimated order value in dollars |
| `maxPositionPct` | `0.2` | live | Largest position as a fraction of equity, counting open orders and pending proposals |
| `dailyLossPct` | `0.03` | live | Day loss against the previous close at which exposure-increasing orders stop |
| `maxOrdersPerDay` | `20` | live | Desk orders per trading day (America/New_York), counting pending proposals |
| `allowShort` | `false` | fixed | Whether sells may open or extend a short; fixed because `trading-alpaca` enforces no shorting at the broker |
| `allowMargin` | `false` | fixed | Whether buys may exceed cash; fixed because `trading-alpaca` enforces a 1x margin multiplier at the broker |
| `allowlist` / `denylist` | `[]` | live | Tickers allowed (empty allows all) / never allowed |
| `staleQuoteMs` | `30000` | live | Quote age above which market orders are refused while the market is open |
| `driftTolerance` | `0.01` | live | Allowed price drift between approval and submission, and the market-order price cap; at most `0.05` |
| `barsDefault` / `barsCap` | `100` / `500` | fixed | Bars `get_bars` returns by default and at most; part of the `get_bars` description |
| `reconcileMs` | `60000` | fixed | Interval between re-reads of open and in-flight orders |
| `exitRetryMs` | `[500, 1000, 2000]` | fixed | Retries of a crypto exit the broker refused for insufficient balance right after a fill |
| `stopStartDistance` | `0.03` | fixed | Distance below the current price where Add stop's line starts, as a fraction; `0.001`–`0.5` |
| `cryptoStopLimitOffset` | `0.01` | live | Crypto stop-limit offset: limit = trigger × (1 − offset); `0.001`–`0.05` |
| `protectiveAckMs` | `10000` | fixed | How long a protective change waits for the order stream's acknowledgement before one lookup decides; at least `1000` |
| `cancelSettleMs` | `[250, 500, 1000, 2000]` | fixed | Waits between re-reads of open orders after a protective cancel |
| `cancelWatchMs` | `600000` | fixed | How long a protective cancel Alpaca had not confirmed stays watched for a late cancel; at least `1000` |

The nine live fields are read at every check and change through the executor's Loader entry, which Settings → Trading in the [Trading panel](../client-ui-trading/README.md) edits. A change applies to the next proposal and to the re-check of a proposal already waiting for approval, without restarting the executor. The schema refuses out-of-range form input; a negative, non-finite, or out-of-range value present at load fails the plugin with a `RangeError` naming the field, and a live value that later fails the same checks denies every proposal and submission with `the trading limits are misconfigured; ask the user to correct them` and logs the field; an invalid live `cryptoStopLimitOffset` refuses every protective change with `offset-range` and leaves `protectionTerms()` undefined. Limits change only in configuration, never from chat. The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-experimental-tool-trading) is the exhaustive source for every field and its JSDoc.

### What success and failure look like

| Condition | What the model receives |
|---|---|
| A limit fails at the first check | A denial listing each failed check; the user is not asked |
| The user rejects or the approval is cancelled | The generic approval denial; nothing is sent |
| Approval prompts are off (`never`, including `DSH_PERMISSION_MODE=danger-full-access`) or no approval service | `orders need the user's approval, and approval prompts are off in this session` |
| Halted (before or during the approval) | `trading is halted; only the user can resume trading` |
| Blocked: the account cannot be made safe, or the broker blocks trading on it | `new orders are blocked because the account cannot be made safe; …` / `the broker blocks trading on this account` |
| Price moved past the tolerance, or a limit fails, after approval | `price moved; propose again` plus the failed checks |
| A live limit is invalid at the first check or at submission | `the trading limits are misconfigured; ask the user to correct them` |
| Keys missing | `Alpaca keys not configured — add them in Settings → Trading` |
| Submission outcome unknown, or a reused client order id the broker does not show | `the order outcome is unknown; check list_orders before proposing again` / `the broker reports this order id as already used but does not show the order; check list_orders before proposing again`; never "not placed". The broker's own text, which names the client order id, goes only to the warning log |
| A listener ahead of the executor answered without delegating | `no checked proposal for this call` |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Order flow, protective changes, journal, fills, and the source map — click to expand</summary>

### Order flow

1–4 run in the executor's `tools/pre-execute` listener through `proposeOrder` / `proposeCancel`, which also serve the planned MCP endpoint: validate against the broker's rules and the price tick; under the account lock read quote, account, positions, open orders, reservations, and today's count, run `checkRisk`, plan the broker order, and reserve; journal the proposal and append `trading/proposal`; ask with the summary. The listener calls `next()` first and keeps a downstream deny. 5–8 run in the tool body (`execute`): only a proposal whose own `trading/proposal` committed and whose call received `allowed-once` (observed through `approval/asked` / `approval/decided`) is sent; under the lock it is re-snapshotted and re-checked, planned with the re-check's reduce-only answer, and submitted with `client_order_id` = SHA-256 of `sessionId:proposalId`, which stays in the journal and the broker request (a cancellation's `trading/proposal` carries the order without it, and the projection's view drops it from cancellations older builds logged); the entry is journaled as `unknown` just before the request is sent, so after a restart that cut the submission short, reconciliation looks the order up. The `ctx.tools.guard()` denies both order tools while the venue is halted, after the ask resolves. A `tools/result` listener settles whatever the call left reserved. A rejected approval, or a call that ends without sending, marks its proposal rejected; that write runs on the journal update lock and changes only an entry still `proposed`, so a late rejection never overwrites a submitted order.

### Protective changes

`protect(request)` runs the user's protective change: add a stop or a trailing stop, move a stop, trail, or take-profit, or move a stop to break-even (the average entry rounded up to the tick, refused when the stop is already there or above). The executor's account lock covers the read, the check, and the venue call, so a change never interleaves with an agent order between approval and submission; the acknowledgement wait runs outside it. `withLock(section)` runs a user control on the same lock: the trading gateway's Close, Cancel, and Cancel all & flatten use it, so they never interleave with a cancel-then-place. Inside it the venue status gates first (`halted` refuses with `trading is halted`, and stops already at the broker stay open); then positions, open orders, a fresh quote, and the asset are read and `checkProtectiveChange` decides; a passed check sends a new order (client order id = SHA-256 of the user action id) or an atomic replace whose client order id is SHA-256 of the predecessor's client order id, `:replace:`, and the canonical change, so a retried replace reuses it. Two changes cancel before they place. A stop on shares a standalone take-profit holds converts it: the take-profit is cancelled and, once Alpaca no longer lists it, one OCO pair (the take-profit and the new stop) is placed; only the upside is briefly absent, and a refused pair is `refused` with `take-profit-lost`. A crypto stop, which Alpaca cannot replace, changes by cancel-then-place only when the user accepted the brief gap (`briefGap`; without it the change is refused with `replace-unsupported`): the stop is cancelled and, once Alpaca no longer lists it, a stop-limit with the new prices is placed for the same quantity; an insufficient-balance refusal is retried on `exitRetryMs` while Alpaca releases the cancelled stop's coins, a stop still refused is followed by the old stop placed again at its old prices under its own client order id (`refused` with `stop-restored`), and only a refused restore reports `stop-lost`. After a cancel, open orders are re-read after each `cancelSettleMs` wait; a cancel Alpaca did not answer or confirm is re-read the same way. The new order is placed only once Alpaca reports the cancelled order canceled or expired (by the order stream, or a lookup by broker id once it is no longer listed); an order that filled instead places nothing and is refused with `filled-during-cancel`, and after a partial fill the position and open orders are re-read so the new order sells only what is still held and free (`no-position` when nothing is); when that re-read fails, the quantity checked before the cancel, less what the cancelled order filled since, is placed and the failure is logged. A cancel Alpaca still lists after the last wait, or whose end cannot be read, places nothing and returns `uncertain` (`stop-cancel-unconfirmed` or `take-profit-cancel-unconfirmed`); the order stream is watched for `cancelWatchMs`, the watched orders are re-read after every stream gap and once more when the watch ends, and a cancel that applies later is recorded as its own user action with `protect.notice` (`stop-gone`, `take-profit-gone`) and then emitted as `trading/protective-notice`. A placement or restore Alpaca did not confirm is never reported as refused: the acknowledgement wait and the one lookup decide. A new stop or OCO pair the stream later reports not applied is treated like a refused one (the old stop is restored, or `take-profit-lost`), and that restore takes the account lock again and first re-reads what is still held and free: it places at most that, is refused with `no-position` when nothing is, and places the new stop's quantity when the re-read fails (logged); one never decided is `uncertain` naming the cancelled order (`stop-place-unconfirmed`, `oco-place-unconfirmed`), and a restore never decided is `uncertain` with `stop-restore-unconfirmed`. Such an undecided order stays watched for `cancelWatchMs` by its client order id: the order stream, a lookup after every stream gap, and one lookup when the watch ends decide; refused later (rejected, canceled, or expired), it is recorded and emitted like a late cancel (`stop-gone` for the new stop or the restore, `take-profit-gone` for the OCO pair, naming the cancelled order), and live or filled, the watch ends silently. A new order whose outcome stays pending with no order id guards its ticker: a further add there first looks that order up, and is refused with `change-in-progress` while Alpaca still does not know it; the guard ends when the stream decides the order, when the lookup finds it, or after `reconcileMs`. The acknowledgement wait is registered before the venue call and waits outside the lock: the first decisive state the order stream reports for that client order id decides (live or filled means `applied`, rejected, canceled, or expired means `refused` with `not-applied`); after `protectiveAckMs` one lookup by that client order id decides, and otherwise the outcome is `pending`. An applied replace is folded into the journal, so a moved bracket leg's entry follows its successor and its fill reaches the proposing agent once; a fold that fails (the journal closed) is logged with the change's kind, ticker, and order and leaves the outcome `applied`. Disposing the executor ends a pending wait, and a change still running then starts no new wait or watch; no wait or watch timer keeps the process alive. Every run is recorded as a user action (`stop-add` or `order-move`, source `user`) whose `protect` field names the line, the quantity, and the prices or trail before and after; a journal write that fails is logged and leaves the outcome as it is. A venue call Alpaca did not confirm (an unknown outcome) may still have applied, so it stays sent: the wait and the one lookup decide as above, and otherwise the outcome is `pending` on the replaced order (a replace) or with no order id (a new order), recorded as done. Outcomes and records never name a client order id; a refused venue call's message has client order ids removed.

### Journal and fills

The journal is the storage domain `trading_journal` (table `entries`, one record per proposal and per bracket exit leg; table `actions`, one record per user action with source `user`). User actions are kept apart from proposals: they never count toward `maxOrdersPerDay`, and fills of the orders they send are not desk orders, so they produce no `trading/fill` and no agent notice. Bracket exit legs are journaled under their parent proposal (`parentProposalId`, `leg`), appear in `list_orders` labeled as take-profit or stop-loss exits, and their fills are reported to the proposing agent; legs do not count toward `maxOrdersPerDay`. The submit result, order-stream updates, every gap, startup, and a `reconcileMs` timer all go through one fold, serialized on one lock; status never moves backwards (a fill that streams in before the submission returns is not overwritten by the stale submit result), a broker final status (`filled`, `canceled`, `expired`, `rejected`) is never replaced once journaled (only the filled quantity may still grow), and each growth of the cumulative filled quantity is reported once as `trading/fill` and as a notice injected into the proposing session's agent (`dsh-agent` proposals only). Reconciliation runs whatever the venue status, so a halted, blocked, or unconfigured desk still records fills. An in-flight order the broker has no record of, that the broker never reported, and whose entry has not changed for two `reconcileMs` intervals is marked not placed (until then a submission whose outcome was unknown may still be processing at the broker); nothing is resubmitted. A failed lookup leaves that order in flight for the next pass. Reconciliation also resolves replaces the stream missed (a gap, a restart, or a replace made in Alpaca's dashboard) from the venue by broker order id: an entry whose order is `replaced` follows `replacedBy` hop by hop to the last order of the chain (a repeated id or a missing order stops the walk and leaves the entry in flight, with one warning per entry), and an entry whose replacement ended rejected, canceled, or expired without fills goes back to the order it would have replaced when that order is live or filled, or follows that order's chain when a later replace superseded it; each fill is still reported once. A stream update saying the replacement an entry follows ended rejected, canceled, or expired with no fill never finalizes the entry, because the order it would have replaced may still be working: the entry stays in flight and a reconciliation starts, which goes back to that order or records the end. A broker view that moves an entry off `failed` or `unknown` removes its failure note.

### Source map

| File | Owns |
|---|---|
| `src/executor.ts` | The service: proposals, pipeline wiring, execution, fills, reconciliation |
| `src/protect.ts` | The user's protective changes inside the account lock |
| `src/acks.ts` | Order-stream acknowledgements of protective changes |
| `src/tools.ts` | The eight tool definitions (`./tools` plugin) |
| `src/annotations.ts` | `annotate_chart` argument parsing |
| `src/projection.ts` | The `trading` session projection |
| `src/command.ts` | The user's `/trading` command (`./command` plugin) |
| `src/prompt.ts` | The trader's system-prompt filter (`./prompt` plugin) |
| `src/book.ts` | Reservations, proposal states, call and approval links |
| `src/journal.ts` | The `trading_journal` domain |
| `src/snapshot.ts` | One risk snapshot; order planning and the broker request |
| `src/order-args.ts` | Raw argument parsing and the price-tick check |
| `src/bars.ts` | The `get_bars` report and its tool-view copy |
| `src/format.ts` | Model-facing texts and renderers |
| `src/logged.ts` | Venue orders and statuses narrowed to what session events record |
| `src/config.ts`, `src/ids.ts`, `src/lock.ts`, `src/types.ts` | Config, ids and the trading day, the account lock, types and session events |

No runtime invariant companion is published: every relation the executor owns (approval before submission, reservation release, journal monotonicity) is enforced in the operation that makes it and pinned by tests.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Trading subsystem](../../../docs/subsystems/trading.md) — the venue and executor service APIs.
- [trading-venue](../trading-venue/README.md) and [trading-alpaca](../trading-alpaca/README.md) — the broker seam and its provider.
- [trading-gateway](../trading-gateway/README.md) — the Trading panel's Remote, which shows this executor's journal and records the user's controls in it.
- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-experimental-tool-trading) — the exact schemas.
- [Trading desk Agent Note](../../../.agents/notes/proposed/feature/2026-10-05-trading-desk.md) — the design.

-----

<a id="model-experience"></a>
## Model Experience

### Trading tools

#### What the model sees

Eight tool schemas, listed in the [generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-experimental-tool-trading): read tools return compact text (quote, account, positions, open and desk orders, and for `get_bars` a summary with swing points and indicator values followed by a CSV table of at most `barsCap` bars); `place_order` and `cancel_order` return the order id and status or a denial reason; `annotate_chart` draws up to 10 read-only levels, zones, trend lines, or notes with one-line labels of at most 80 code points, control and bidirectional formatting characters removed (or clears the agent's own annotations) on the user's chart of one symbol, records each call as `trading/annotation`, and returns one line such as `Drew 1 annotation on BTC/USD; the chart keeps the 20 most recent per symbol.` It never reaches the executor or the broker. Every order call is followed by a user decision the model does not see except as the tool result. `list_orders` lists every open broker order, including the user's protective orders, so a row's type may be `trailing_stop` (a stock trailing stop the user added in the panel, shown with its current stop level), a type `place_order` cannot place. For a stock, the `get_bars` text names the equity feed on its second line: `Prices are from the IEX exchange feed, not the consolidated tape.` or `Prices are from the SIP consolidated tape.`; crypto bars carry no feed line. `get_bars`, `get_account`, `get_positions`, `place_order`, `cancel_order`, and `annotate_chart` also store a copy of their result as the tool result's `meta` for the Trading panel's tool views (`get_bars` keeps the summary, the indicators, and the last 60 bars); `meta` never reaches the model.

#### Token effect

Fixed schema cost per request for the eight tools. `get_bars` results grow with `limit` (about 40 tokens per bar row); the default is 100 and the cap 500, and a larger `limit` is cut to the cap rather than refused.

#### KV Cache effect

Schemas are stable for a preset generation, so the request prefix is reusable; `barsDefault`/`barsCap` appear in the `get_bars` description, so changing them changes the prefix.

### Trader prompt filter

#### What the model sees

The `./prompt` plugin, mounted only in the `trader` preset, removes from that agent's assemblies the Web app's file-output guidance (`ui:deliverable-file-references`), the harness checkout location (`harness:source`), the Web GUI's development guidance about its URL, reloads, and servers (`app:web-surface`), and the file-sandbox policy context (`sandbox:policy`): the trader has no file, shell, or code tool to act on them. Every other section and context is unchanged.

#### Token effect

Removes about 600 tokens from the system prompt and the file-policy line from each request's runtime context.

#### KV Cache effect

The filtered prompt is stable for a preset generation, so the request prefix stays reusable.

### Fill notices

#### What the model sees

When an order of the agent's own proposals fills, the next request carries a user message whose source kind is `trading-fill`: `Order update: your <side> of <ticker> (order <orderId>) filled <fillQty> at <price>; <filledQty> filled in total, order <status>.` A fill without a reported price reads `at an unreported price`. An idle agent is not woken. Only `dsh-agent` proposals get notices; proposals from the planned Claude Code MCP endpoint will read fills through `list_orders`.

#### Token effect

About 40 tokens per fill.

#### KV Cache effect

Appended after the existing history; no prefix change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **User controls** — Halt, resume, and status are the user's `/trading` command; the trading gateway runs Halt, Resume, Close, cancel, and Cancel all & flatten for the browser's [Trading panel](../client-ui-trading/README.md). No tool lets the agent halt, resume, or flatten.
- **Approval card** — the Trading panel's composer card presents `place_order` and `cancel_order` approvals; without the panel composed, approval uses the generic approval panel, which shows the proposal summary as its headline.
- **Daily order count** — counts orders placed through this desk; orders placed elsewhere with the same keys are not counted.
- **MCP approvals** — the trading-owned approval queue for Claude Code over MCP (events `trading/approval-asked` / `trading/approval-decided`) arrives with `trading-mcp`; until then only in-app approvals release a proposal.
- **Bracket exit legs** — legs are journaled from the submit result only; a bracket whose submission outcome was unknown and that reconciliation later finds at the broker keeps its exits untracked.
- **Unpriced open market buys** — an open market buy without a limit or stop price counts 0 toward committed cash; the broker's own cash check (margin multiplier 1) still applies.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The proposal book is in memory by design: a restart aborts pending tool calls, so a lost entry fails closed. Do not replace it with history scans (`Session.eventAt`/`snapshotEvents` are deprecated outside tests).

</details>
