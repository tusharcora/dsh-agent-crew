---
description: "Typed trading Remote for the browser at ctx.tradingGateway: chart bars, the account stream, watchlist rows, and the user's controls."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-trading-gateway

## Summary

`dsh-experimental-trading-gateway` is the trading desk's typed Remote for the browser, the Cordis service `TradingGateway` at `ctx.tradingGateway` under the Remote namespace `trading`. `bars()` and `streamBars()` serve chart history and live candles with `stale`/`fresh` marks; charts of one symbol and timeframe share one series. `streamAccount()` streams the account, positions, orders, and today's journal; `streamWatchlist()` streams watchlist rows; `halt()`, `resume()`, `flatten()`, `closePosition()`, and `cancelOrder()` run the user's controls; `addStop()`, `moveOrder()`, and `breakEven()` pass protective changes to the executor. It is published under its experimental name and carries no stability promise.

## Table of Contents

- [Use this package](#use-this-package)
- [Configuration](#configuration)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose with a trading venue (`ctx.tradingVenue`) and the Typert registry. When the trading executor (`ctx.tradingExecutor`) is composed, its journal fills the desk snapshot and each control is recorded there with source `user`, including failures and refused arguments. A browser package mounts the generated Remote contribution, the default export of `@deepseek-ai/dsh-experimental-trading-gateway/remote`, with `await ctx.remote.$mount(tradingRemote)` and then calls `ctx.remote.trading`, as the [Trading panel](../client-ui-trading/README.md) does; on the client, calls resolve to a `RemoteResult` and stream methods return a `RemoteStreamHandle`.

### Methods

Symbols are typed as the user writes them (`AAPL`, `BTC/USD`, `btcusd`); timeframes are `1m`, `5m`, `15m`, `1h`, `4h`, `1D`, and `1W`. A stream ends when its client aborts its `signal` or when the gateway is disposed (a reload or its entry disabled).

| Method | Result |
|---|---|
| `bars(symbol, timeframe, before?)` | One `BarPage` of `historyBars` bars, oldest first, ending before `before` (UTC epoch milliseconds) or at the latest bar; `complete` is true once the start of history is reached. |
| `streamBars(symbol, timeframe, signal)` | `BarStreamEvent`s: `history` once history loads, `bar` for each new or updated candle, `stale` with a readable reason after a gap, refusal, stop, or failed read, then a backfilled `history`, and `fresh` with the next live print. A client too slow for 500 events receives the current `history` and mark instead. |
| `streamAccount(signal)` | `DeskSnapshot`s: mode, venue status and reason, feed, market-data usage against the stock-symbol limit, the account with day P/L, positions, open orders with their bracket legs, today's journal entries (each with its session and call), today's user actions, `protection` (the executor's `stopStartDistance` and `cryptoStopLimitOffset` with the venue's `cryptoReplace`; absent without the executor or while its live offset is invalid), `assets` (the broker facts of every symbol held since the feed started, by ticker), `closed` (the final state of the last `closedOrdersKept` orders that left the open orders, newest first), and `error` when the broker could not be read; neither `account` nor `error` while the first read is pending. |
| `streamWatchlist(signal)` | `WatchRow[]` in watchlist order: last print, percent change from the previous daily close, market status, a stale mark with the broker's reason, or the row's `error`. |
| `halt()` | Halts through the venue's Halt with the reason `halted from the Trading panel` (`PANEL_HALT_REASON`). |
| `resume()` | Resumes through the venue's Resume; a Halt requested meanwhile wins. |
| `flatten()` | Cancels every open order and closes every position through the venue's flatten; returns the number of closing orders. Runs while halted. |
| `closePosition(symbol)` | Closes one position at market through the venue's Close. Runs while halted. |
| `cancelOrder(orderId)` | Cancels one open order; refused with `trading/venue` code `halted` while halted, when only Close and Cancel all & flatten run. |
| `addStop(symbol, stop)` | Adds a sell stop to a held long position: `stop` is `{ qty, trigger }` or `{ qty, trail }` (a trailing stop, stocks only). Returns a `ProtectiveOutcome`. |
| `moveOrder(orderId, change, options?)` | Moves an open stop, trailing stop, or take-profit: `change` is exactly one of `{ stopPrice }`, `{ limitPrice }`, or `{ trail }`; `options.lower` lets a stop move down (Edit stop), and `options.briefGap` accepts a crypto cancel-then-place where the venue cannot replace. Returns a `ProtectiveOutcome`. |
| `breakEven(orderId)` | Moves a stop to the position's average entry. Returns a `ProtectiveOutcome`. |
| `quote(symbol)` | The latest `Quote` (bid, ask, time), for the confirm dialogs' crossed-trigger check. |

`flatten()`, `closePosition()`, and `cancelOrder()` send their venue calls under the executor's account lock (`withLock`), so they wait for an agent submission or a protective change already in progress and never interleave with a cancel-then-place; without a composed executor they call the venue directly.

### Protective controls

`addStop()`, `moveOrder()`, and `breakEven()` validate their wire arguments and pass the request to the executor's `protect()`, which runs it inside the account lock, checks it against a fresh read, sends it to the venue, and records it as a user action. The gateway returns the executor's `ProtectiveOutcome` unchanged: `applied` with the new or successor order, `pending` while Alpaca has not acknowledged it, `refused` with a readable `code`, `message`, and `params`, or `uncertain` when Alpaca has not confirmed a cancel or the order placed after it. Refusals and unconfirmed outcomes are values, not Remote errors, and none names a client order id. Without a composed executor every protective control returns `refused` with code `unavailable`. Malformed arguments (a non-finite or non-positive quantity or price, a trail that is not a positive `percent` or `price`, both or neither of `trigger` and `trail`, a move with other than exactly one field, a non-boolean option, an empty order id) are refused as `trading/invalid` before the executor sees them. When a cancel the executor reported as `uncertain` applies later, or the order placed after that cancel is refused later, the executor records the notice as a user action and emits `trading/protective-notice`; the desk re-reads at once, so the notice reaches `actions` without waiting for `refreshMs`.

### Errors

| Remote error | Details | When |
|---|---|---|
| `trading/venue` | `code`: the venue's `VenueErrorCode` | The venue refused or failed the call, for example `unconfigured` without keys or `halted` for a cancel while halted. |
| `trading/invalid` | `reason` | An argument is not a symbol, timeframe, time, order id, stop, move, or move option the desk accepts. |

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `watchlist` | `[]` (the profile sets `BTC/USD`, `ETH/USD`, `AAPL`, `NVDA`) | Watchlist symbols in display order. Live: a change through the gateway's Loader entry reaches open watchlist streams without reloading the gateway. |
| `historyBars` | `500` (50–10 000) | Bars per history page and per backfill. |
| `refreshMs` | `15000` (≥ 1 000) | Interval of account re-reads while a client listens. |
| `slowRefreshMs` | `60000` (≥ 5 000) | Interval of daily and weekly candle re-reads, watchlist reference re-reads, and load retries. |
| `closedOrdersKept` | `50` (1–1 000) | Recently closed orders the desk snapshot keeps in `closed`, newest first. |

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Shared series.** One series per symbol and timeframe serves every chart showing it, with one market-data subscription; the last chart to leave closes it. Intraday series load REST history, then fold each live trade into the forming candle. After a stream gap the series sends `stale`, re-reads the REST bars from its last bar (the full latest history when the gap fills a whole page), sends the merged `history` (at most twice `historyBars` bars), and sends `fresh` with the next print. A broker refusal or stop sends `stale` with its reason; a failed REST read sends `stale` until the next successful read and retries every `slowRefreshMs`. Daily and weekly series do not subscribe; they re-read their latest bars every `slowRefreshMs`.

**Desk.** One shared read of the account, positions, open orders, the journal, and user actions serves every account stream. Orders and journal entries reach the browser without their client order ids, which stay in the journal and the broker request. Each read also looks up, by broker order id, the final state of every order that left the open orders since the last successful read (one the broker cannot find or still lists as open is left out; a failed lookup is logged), and reads the broker facts of each newly held symbol once (a failed read is logged and retried on the next read). It is re-read on order updates, `trading/venue-status`, `trading/protective-notice`, the session events `trading/proposal`, `trading/order`, `trading/fill`, and `approval/decided`, after every user control, and every `refreshMs`; overlapping triggers coalesce. A failed journal read shows an empty journal and is logged once per outage; a failed broker read sets `error` and keeps status, journal, and usage.

**Watch rows.** One row per instrument, at its first position, so spellings of one instrument share a row. Each row subscribes market data and re-reads the latest two daily bars and the market clock every `slowRefreshMs`. A symbol that does not parse gets a row `error`. A new stock symbol past the data plan's limit (`equitySymbolLimit` on the venue, 30 for Alpaca's Basic plan) is refused: at subscription it becomes the row's `error`, and when Alpaca refuses it with 405 it becomes a `stale` row with the refusal as `reason`. A row refused at subscription is retried on the next watchlist change; a row Alpaca refused with 405 keeps its subscription and is not re-sent until the symbol leaves the list. A chart refused the same way shows `stale` with that reason.

**Controls.** Each control runs through the venue and is recorded in the executor's journal with source `user`, whether it succeeded or failed; the record never counts toward the daily order limit and never produces an agent fill notice. A journal write failure is logged and does not change the control's outcome.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `TradingGateway`, its `Config`, the Remote methods, the controls, the protective controls, and `PANEL_HALT_REASON` |
| [`src/series.ts`](src/series.ts) | Shared bar series: history, live folding, backfill, stale and fresh marks, daily and weekly re-reads |
| [`src/controls.ts`](src/controls.ts) | Wire validation of the protective controls' arguments |
| [`src/desk.ts`](src/desk.ts) | The shared account read behind `streamAccount()` |
| [`src/watch.ts`](src/watch.ts) | Watchlist rows |
| [`src/streams.ts`](src/streams.ts) | Async-iterable helpers for the stream methods |
| [`src/types.ts`](src/types.ts) | Wire types, the protective controls' arguments, and the `trading/venue` and `trading/invalid` error details |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-experimental-client-ui-trading`](../client-ui-trading/README.md) — the Trading panel, the browser client of this Remote.
- [`dsh-experimental-trading-venue`](../trading-venue/README.md) — the venue seam the gateway reads and controls.
- [`dsh-experimental-tool-trading`](../tool-trading/README.md) — the executor whose journal the desk shows.
- [Trading subsystem](../../../docs/subsystems/trading.md) — how the trading packages compose.

-----

<a id="model-experience"></a>
## Model Experience

None, as the gateway serves the browser and never enters a model request.

#### KV Cache effect

No direct effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Missed prints are backfilled, not replayed** — prints sent while the market-data stream reconnects are lost; the series re-reads REST bars after the gap.
- **Daily and weekly candles lag** — they are re-read every `slowRefreshMs` instead of folded from live prints.
- **Percent change can use an older close** — the watchlist's percent change is against the latest completed daily bar before today's first print; until the next re-read returns today's daily bar, today's prints are compared with the close one session earlier.

-----

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

The opt-in market-data e2e records Alpaca's symbol limit and its 406 refusals after an abrupt drop against a paper account: `DSH_ALPACA_PAPER_E2E=1 pnpm exec vitest run --config vitest.e2e.config.ts packages/experimental/trading-gateway/tests/market-paper.e2e.ts` with `ALPACA_API_KEY` and `ALPACA_SECRET_KEY` set to paper keys. Stop any running desk that uses the same keys first: the free plan allows one stock market-data connection, so a running desk makes the symbol-limit case fail to authenticate and the drop case record that desk's 406s.

</details>
