---
description: "Alpaca Service Provider for ctx.tradingVenue: paper and live trading, account safety with a persisted Halt, idempotent order submission, order updates, and streamed market data."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-trading-alpaca

## Summary

`dsh-experimental-trading-alpaca` provides `ctx.tradingVenue` (the [`TradingVenueGateway`](../trading-venue/README.md) Service Definition) on Alpaca. It reads accounts, positions, orders, assets, quotes, bars, and the market clock over Alpaca's REST APIs; submits orders without duplicates; holds the account to no shorting and no margin; persists the desk's Halt in the `trading_alpaca_safety` storage domain; streams order updates from the account's trade-updates WebSocket; and streams stock and crypto trades and quotes from Alpaca's market-data WebSockets. It trades paper by default; any other trading host needs `DSH_TRADING_LIVE=1` at launch. It is published under its experimental name and carries no stability promise.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Load the plugin after the storage stack that provides `storageDomain` and, optionally, a credentials provider:

```yaml
- name: '@deepseek-ai/dsh-storage'
- name: '@deepseek-ai/dsh-storage-json'
  config:
    root: /var/lib/dsh/data
- name: '@deepseek-ai/dsh-storage-domain'
  config:
    backend: json
- name: '@deepseek-ai/dsh-experimental-trading-alpaca'
  config:
    mode: paper
```

The plugin injects `storageDomain`. Consumers read `ctx.tradingVenue` and depend only on the Service Definition.

### Configuration

| Field | Default | Meaning |
|---|---|---|
| `mode` | `paper` | `paper` or `live` account; live also needs `DSH_TRADING_LIVE=1` at launch. |
| `apiKeyEnv` | `ALPACA_API_KEY` | Credential name holding the API key id. |
| `secretKeyEnv` | `ALPACA_SECRET_KEY` | Credential name holding the secret key. |
| `keychainService` | `''` | macOS only. Keychain item (this service, account `alpaca`) holding `KEYID:SECRET`. When set, the keys come only from it: read once per launch after you click **Allow** (never **Always Allow**, which would let any process running as you read it silently), kept in memory, and a refusal is not asked again until dsh restarts. Create the item with no trusted apps: `security add-generic-password -s dsh-alpaca -a alpaca -T "" -w` (it prompts for the value). |
| `feed` | `iex` | Equity data feed, `iex` or `sip`; the free plan serves only `iex`. A live setting: a change applies to the next REST request and reconnects the stock market-data socket without reloading the plugin. |
| `driftCheckMs` | `60000` | Interval between account-settings drift checks; minimum 5000. |
| `requestTimeoutMs` | `15000` | Per-request timeout for REST calls; minimum 1000. |
| `rateLimitRetryMs` | `[1000, 2000, 4000]` | Waits before retrying a rate-limited `GET`; one retry per entry. Writes are never retried. |
| `streamBackoffMs` | `[1000, 2000, 5000, 10000, 30000]` | Waits before trade-stream and market-data reconnect attempts; the last entry repeats. At least one entry. |
| `suspendRetryMs` | `[500, 1000, 2000]` | Waits before retrying an unconfirmed broker suspension during Halt; one retry per entry. |
| `lookupConfirmMs` | `2000` | Wait before the second confirming lookup after a submission failed in transit or hit a used client order id. |
| `closeSettleMs` | `500` | Wait between checks that a symbol's cancelled orders are gone before closing its position. |
| `closeSettleChecks` | `10` | Maximum such checks before closing anyway. |
| `pendingReplaceCancelRetryMs` | `5000` | How long Close and Cancel all & flatten keep retrying a cancel Alpaca refuses while an order is `pending_replace`, milliseconds. |
| `cryptoMinNotional` | `10` | Alpaca's minimum crypto order value in dollars, reported as every crypto asset's `minNotional`; Alpaca rejects smaller crypto orders but does not publish the minimum on the asset. Minimum 0. Equities carry no minimum value. |
| `tradingUrl` | `''` | Trading API base URL; empty selects `https://paper-api.alpaca.markets` or `https://api.alpaca.markets` for `mode`. |
| `dataUrl` | `https://data.alpaca.markets` | Market data API base URL. |
| `tradeStreamUrl` | `''` | Trade-updates stream URL; empty selects `wss://<trading host>/stream` for `mode`. |
| `marketStreamUrl` | `wss://stream.data.alpaca.markets` | Market-data WebSocket base URL; stocks connect to `<url>/v2/<feed>`, crypto to `<url>/v1beta3/crypto/us`. |
| `equitySymbolLimit` | `30` | Most stock symbols subscribed at once, matching Alpaca's free plan; minimum 1. Crypto pairs are not counted. |

### API keys

Keys resolve on every request and every stream connection, never cached: through the credentials service when one is loaded, otherwise from the launch environment (`ALPACA_API_KEY` and `ALPACA_SECRET_KEY` under the default names). Without both keys the venue reports `unconfigured`, or `halted` when a saved Halt is set (the status table below decides), and every broker call throws `unconfigured`, except `halt`. Setup runs at start, again when a credentials provider becomes available after this service, when the credentials service reports a changed reference (`credentials/reference-updated`), and on the next venue call while it has not completed.

### Paper and live

The trading host decides. Any trading host other than `paper-api.alpaca.markets` or loopback (`127.0.0.1`, `localhost`, `[::1]`), and any `mode: live`, needs `DSH_TRADING_LIVE=1` in the launch environment; otherwise the plugin fails at load. `mode()` reports `paper` only for `mode: paper` against the paper host or loopback, and `live` for every other trading host, whatever `mode` says. The lock checks the trading host only: `dataUrl` and `tradeStreamUrl` overrides receive the API keys without `DSH_TRADING_LIVE`, so point them only at hosts you trust. Every request uses `redirect: 'error'`, so key headers never follow a redirect to another host.

### Status

`status()` is derived on each call:

| Status | When |
|---|---|
| `halted` | The saved Halt flag is set, whatever else holds. |
| `blocked` | The account cannot be made safe: Alpaca refused the safety settings (`rejected` or `auth` on the write) or did not keep them. It stays blocked until the service restarts. |
| `ready` | Setup verified the safety settings. |
| `unconfigured` | Keys are missing or setup has not completed yet, for example because Alpaca was unavailable or rate-limited; the next venue call retries setup. |

`statusReason()` returns the saved Halt reason while `halted`, the block reason while `blocked`, `setup deferred: <cause>` while `unconfigured` after a setup attempt with keys present failed, the missing-keys message otherwise while `unconfigured`, and an empty string while `ready`. Every change and setup result is published as `trading/venue-status`. `submitOrder` refuses while `halted` (`halted`) or `blocked` (`blocked`); `resume` refuses while `unconfigured` or `blocked`. Reads, `cancelOrder`, `closePosition`, and `flatten` run while halted or blocked.

### Account safety

At setup the provider reads `/v2/account/configurations`, applies `no_shorting=true` and `max_margin_multiplier="1"` when they differ, and reads them back. When Alpaca refuses the write (`rejected` or `auth`) or does not keep the settings, the venue is `blocked`; exits still run. When the write fails transiently (`unavailable` or `rate-limited`), setup stays incomplete and runs again on the next venue call. Setup also restores a Halt from saved state, or adopts one when Alpaca reports `suspend_trade=true`.

`halt(reason)` saves the Halt locally before contacting Alpaca, so an outage or missing keys never leave the desk running, then sets `suspend_trade=true`, retrying per `suspendRetryMs`. An unconfirmed suspension stays pending and the drift watch retries it. When saving fails, `halt` throws the storage error and the desk is still halted in memory. `resume()` re-applies the safety settings, lifts the suspension, and clears the Halt; it refuses while `unconfigured` or `blocked`. A Halt requested after the user asked to resume wins: `resume()` then resolves with the desk still halted and the suspension restored, so callers check `status()` once it resolves.

Every `driftCheckMs` the provider first retries a pending suspension, then compares `no_shorting`, `max_margin_multiplier`, and `suspend_trade` with the expected values and halts on any difference. A pending suspension is never reported as drift. Checks never overlap and run only once setup has succeeded or the desk is halted.

While halted, `closePosition` and `flatten` run inside a flatten window: the provider saves that the window is open, lifts the suspension, runs the closes, then restores the suspension (or leaves it pending). Safety operations run one at a time, so windows never overlap. When the process stops inside a window, the next setup halts with "the desk stopped while closing positions" and suspends trading at Alpaca before doing anything else.

### Order submission

Numbers are sent as plain decimal strings, never in exponent notation, and every order carries its `client_order_id`, so a retry never duplicates:

- A duplicate-id rejection (Alpaca code `40010001`, or a `rejected` error whose message contains `client_order_id must be unique`, which Alpaca sends under its generic validation code `42210000`) triggers two lookups by client order id, `lookupConfirmMs` apart, and returns the existing order; when neither finds it, `submitOrder` throws `unknown-outcome` naming the client order id.
- The Halt is checked again immediately before the order is sent, after the keys resolve, so a Halt that arrives while the request is being prepared sends nothing and `submitOrder` throws `halted`.
- A failure in transit (`unavailable`) triggers two lookups by client order id, `lookupConfirmMs` apart; when neither finds the order, `submitOrder` throws `unavailable` "the order was not placed".
- A 2xx response that cannot be read, or that names a different client order id, triggers the same two lookups; when neither finds the order, `submitOrder` throws `unknown-outcome`.
- A lookup that fails, or returns an order with a different client order id, throws `unknown-outcome`.

`order(clientOrderId)` reads `GET /v2/orders:by_client_order_id` and `orderById(id)` reads `GET /v2/orders/{id}`; for both a 404 is `undefined`, and an answer naming another order throws `unknown-outcome`.

### Order replacement

Replace uses `PATCH /v2/orders/{id}` with the caller's deterministic `client_order_id`. A duplicate-id refusal, a failure in transit, or an unreadable 2xx is settled by looking the successor up by that id: live means applied; rejected, canceled, or expired means not applied. `replaced` maps to its own status with `replacedBy`; the successor carries `replaces`. Crypto replace is reported unsupported until the [protective paper e2e](#paper-e2e) confirms it.

- Like submission, `replaceOrder` is refused while blocked or halted, and the Halt is checked again immediately before the PATCH is sent.
- A successor found `rejected`, `canceled`, or `expired` throws `rejected` "Alpaca did not apply the change"; no successor after a duplicate-id refusal or an accepted response throws `unknown-outcome`; no successor after a failure in transit throws `unavailable` "the change was not applied".
- Any other refusal (such as replacing an order Alpaca still holds as `accepted`) is passed through unchanged, and nothing is sent twice.
- `replaceSupported(assetClass)` is `true` for equities and `CRYPTO_REPLACE_SUPPORTED` (shipped `false`) for crypto.

### Closing positions

`positions()` reports Alpaca's `qty_available` as `qtyAvailable`, signed like `qty`. Right after a crypto buy fills, Alpaca reports the position with `qty_available` of 0 for a moment and rejects a sell for more than it, so a partial sell or cover is sized from `qtyAvailable`.

`closePosition(symbol)` cancels the symbol's resting orders, which hold the shares (a per-order cancel failure is tolerated), checks up to `closeSettleChecks` times, `closeSettleMs` apart, that they are gone, then closes the position at market. Alpaca refuses to cancel an order while it is `pending_replace`, so such an order, and its successor once Alpaca lists it, is cancelled again every `closeSettleMs` for up to `pendingReplaceCancelRetryMs`; an order still being replaced after that throws `rejected` (`Alpaca is still changing order …; nothing was closed — try again in a moment`) without closing. While Alpaca rejects the close with insufficient balance or qty because it has not yet released the coins held by the cancelled orders, the close is retried up to `closeSettleChecks` times, `closeSettleMs` apart, before that rejection is thrown. The resting orders are cancelled even when Alpaca then reports no position and `closePosition` throws `not-found`. `flatten()` first re-reads open orders every `closeSettleMs` until none is `pending_replace` or `pendingReplaceCancelRetryMs` passes, then cancels every order and closes every position in one request; when any position fails or an order was still being replaced, it throws `rejected` naming every failed instrument with its HTTP status and every order still changing.

### Order updates

The trade-updates stream connects while at least one listener is subscribed, authenticates, and listens to `trade_updates`. It decodes Alpaca's binary frames and reconnects with `streamBackoffMs`. A `gap` event is delivered after the stream listens again following a reconnect, after an order update that cannot be read, after an Alpaca stream error, and once when Alpaca rejects the keys, which stops the stream. A frame that is not valid JSON is reported as an error without a gap event, so consumers should also re-read open orders and positions on a timer. An outage is logged once until the stream listens again. After Alpaca rejects the keys, the stream starts again on the next `subscribeOrderUpdates` call, or when the credentials service reports a changed reference (`credentials/reference-updated`) while listeners remain. Each listener is called separately: one that throws is logged and does not keep the event from the others.

### Market data stream

`subscribeMarket(symbol, listener)` streams trades and quotes. Alpaca serves stocks and crypto on separate WebSockets, so the provider keeps one socket per asset class: the first listener of the class opens it, and the socket closes after its last listener disposes. Listeners are reference-counted per symbol: a symbol stays subscribed while any listener holds it, and further listeners on a held symbol share its subscription. Each listener receives its symbol's `trade`, `quote`, and `refused` events and every `gap` and `stopped` event of its socket; one that throws is logged and does not keep the event from the others. `marketUsage()` reports the subscribed stock and crypto symbol counts and `equitySymbolLimit`.

Alpaca's free plan allows 30 stock symbols at once, so `equitySymbolLimit` defaults to 30. `subscribeMarket` throws `rejected` for a new stock symbol past it, with a readable reason: "the market-data plan allows 30 stock symbols at once; remove one from the watchlist or close a chart before adding NVDA". More listeners on a held symbol and any number of crypto pairs are accepted.

Each socket authenticates with the current keys at every connection and reconnects with `streamBackoffMs`. After it subscribes again following a reconnect, every listener receives a `gap`; prints sent while it was disconnected are not replayed. Alpaca's error frames are handled as follows:

| Code | Meaning | Behavior |
|---|---|---|
| 402 | Rejected keys | The socket stops and every listener receives `stopped` with the reason. It connects again when new keys arrive (`credentials/reference-updated`), when `feed` changes (stock socket), or when the symbol set changes; it then reports a `gap`. |
| 409 | The plan does not include the feed | The same stop, with the reason "choose the IEX feed in Settings → Trading". |
| 405 | Symbol limit reached | Only the symbols of the request that hit the limit are refused: their listeners receive `refused`, the socket keeps streaming the others, and a refused symbol is retried after it is removed and added again or the socket restarts. Each later `gap` is followed by `refused` again for symbols still refused. |
| 406 | Alpaca still counts an earlier connection | Every listener receives `refused`, and the socket keeps reconnecting at the longest `streamBackoffMs` interval until Alpaca releases the old connection; the next subscription reports a `gap`. |

When every wanted symbol is still refused at a reconnect, nothing is subscribed, so no subscription confirmation and no `gap` follow until a symbol is added. New keys restart only stopped sockets; running sockets keep their connection. A `feed` change reconnects the stock socket on the new feed.

### Errors

HTTP 401, and 403 without a broker code, map to `auth`; 404 to `not-found`; 429 to `rate-limited` (reads retry per `rateLimitRetryMs` first; writes report it on the first 429); 5xx, network failures, and malformed responses to `unavailable`; other 4xx to `rejected`. Assets outside US equities and crypto are `rejected`.

### Egress

REST requests and the WebSocket both go through the configured HTTP proxy (`tests/egress.spec.ts` observes a REST request and a `CONNECT` for the stream at a fake proxy).

<a id="paper-e2e"></a>
### Paper e2e

Two opt-in tests run against Alpaca's paper API and skip unless `ALPACA_API_KEY`, `ALPACA_SECRET_KEY`, and `DSH_ALPACA_PAPER_E2E=1` are all set; the e2e config also loads the repository root `.env`. The keys go only into request headers and are never printed. Run one file at a time, against a paper account, reading the keys without echo so they stay out of shell history, and unset them afterwards:

```sh
read -rs 'ALPACA_API_KEY?Paper key id: ' && echo && read -rs 'ALPACA_SECRET_KEY?Paper secret key: ' && echo  # zsh
# bash: read -rsp 'Paper key id: ' ALPACA_API_KEY && echo && read -rsp 'Paper secret key: ' ALPACA_SECRET_KEY && echo
export ALPACA_API_KEY ALPACA_SECRET_KEY
DSH_ALPACA_PAPER_E2E=1 pnpm exec vitest run --config vitest.e2e.config.ts packages/experimental/trading-alpaca/tests/protective-paper.e2e.ts
unset ALPACA_API_KEY ALPACA_SECRET_KEY
```

- `tests/alpaca-paper.e2e.ts` asserts account safety, an idempotent far BTC/USD limit order and its cancel through the trade-updates stream, and closing a BTC/USD position whose coins a resting sell holds.
- `tests/protective-paper.e2e.ts` asserts nothing about Alpaca: it records the broker behavior the protective-orders design relies on as `[protect-paper] <case>: <result>` lines, which settle `CRYPTO_REPLACE_SUPPORTED`, the duplicate-id handling of replace, the held-leg counting of bracket and OCO exits, and the `exitRetryMs` default. Crypto cases run in any session; stock cases need regular US hours and the `accepted-phase` cases need the market closed, so run it once in each session. Every case that cannot run prints why it skipped.

The protective e2e sets `no_shorting=true` and `max_margin_multiplier=1`; places, replaces, and cancels far BTC/USD buy limits worth about $12; buys at least 0.0002 BTC (roughly $20–25 at recent prices) and places, replaces, cancels, and places again a sell stop-limit on it, first retrying under one client order id as the desk does; during regular hours, unless the market closes within 10 minutes, places and replaces far F (Ford) buy limits, buys 1.5 F and places fractional stops and a trailing stop one at a time on free shares, places an unfilled and a filled F bracket, an OCO pair on 1 held F, and up to three marketable 2-share F buys looking for a partial fill (at most about $30 of F at a time); while closed it queues one far F buy limit. It refuses to start when the account already holds F or BTC/USD or has open F or BTC/USD orders. Every client order id starts with a per-run prefix. Cleanup runs even when a case fails: it cancels every open F and BTC/USD order (retrying one Alpaca is still replacing), closes both positions, re-reads until they are gone (closing again a position no order is closing), prints `cleanup` (`NOT verified` when cleanup itself failed), and fails the test when the account is not flat.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `AlpacaVenue` service, the `trading_alpaca_safety` storage domain, key resolution, and setup on start and on credentials availability |
| [`src/config.ts`](src/config.ts) | `Config` schema and endpoint resolution with the live lock |
| [`src/http.ts`](src/http.ts) | REST client: per-request keys, timeouts, rate-limit retries for reads, refused redirects, and error mapping; `AcceptedUnreadableError` |
| [`src/map.ts`](src/map.ts) | Alpaca JSON to domain values with checked numbers, symbols, and timestamps |
| [`src/market.ts`](src/market.ts) | Latest quotes, paged bar history, the market clock, and assets |
| [`src/market-hub.ts`](src/market-hub.ts) | `MarketHub`: one market-data socket per asset class, per-symbol listener counts, and the stock-symbol limit |
| [`src/market-stream.ts`](src/market-stream.ts) | One market-data WebSocket: trade and quote subscriptions, reconnect, gaps, and 402/405/406/409 handling |
| [`src/orders.ts`](src/orders.ts) | Account reads, idempotent submission and replace with confirming lookups, cancel, close, and flatten |
| [`src/safety.ts`](src/safety.ts) | Safety settings, local-first Halt, resume, flatten window, crash recovery, and drift checks |
| [`src/stream.ts`](src/stream.ts) | Trade-updates WebSocket with reconnect and gap events; `sendAuth`, shared with the market-data socket |
| [`src/venue.ts`](src/venue.ts) | `VenueCore`: derived status, order gating, drift watch, listener-counted streaming; `orderedStore` |
| [`src/types.ts`](src/types.ts) | Key pair and raw record types |
| — | No runtime invariant companion is published; every observable relation (Halt before submission, safety settings, suspension) is checked by the operation that makes it. |

### Persisted state

The `trading_alpaca_safety` domain holds one global record: `halted`, `haltReason`, `flattenWindowOpen`, and `suspendPending`. The provider writes it through an ordered store: reads reflect a write immediately, writes persist one at a time in call order, the last write wins, and a failed write neither stops later ones nor rolls back the in-memory value. When the plugin is disposed, the provider waits for every pending write before it closes the domain, so a Halt clicked just before a reload survives it.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [`dsh-experimental-trading-venue`](../trading-venue/README.md) — the Service Definition this package provides.
- [`dsh-experimental-trading-gateway`](../trading-gateway/README.md) — the Trading panel's Remote, whose charts and watchlist read this provider's market data.
- [Trading desk Agent Note](../../../.agents/notes/proposed/feature/2026-10-05-trading-desk.md) — the design, including the execution boundary these settings bound.

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- **One-cent tick for equities** — `asset()` reports a 0.01 price increment for every equity, including sub-dollar equities that Alpaca allows to trade in finer increments.
- **The crypto minimum value is configured, not read** — Alpaca enforces a minimum crypto order value (currently $10) that `GET /v2/assets` does not publish, so `cryptoMinNotional` carries it; a change at Alpaca needs a config change. Validation checks it only for notional and priced orders; Alpaca rejects a quantity-based crypto market order below it.
- **Account settings are bounded, not locked** — an agent holding the keys can change `no_shorting`, `max_margin_multiplier`, or `suspend_trade`; the drift check detects the change within one `driftCheckMs` and halts, but cannot prevent it.
- **No dead-connection detection on the streams** — neither the trade-updates stream nor the market-data sockets send pings or have an idle timeout; a silently dropped connection is noticed only when the socket closes.
- **Missed order updates are not replayed** — after a `gap`, consumers re-read open orders and positions.
- **Missed market prints are not replayed** — prints that arrive while a socket reconnects are not replayed; consumers backfill from REST bars after the gap.
- **Disposing the storage stack with the venue can drop a queued Halt write** — the venue flushes its pending writes before closing its domain, but when the storage plugins are disposed in the same teardown they close the storage under it; a write still queued behind another can then be lost. Reloading the venue alone keeps every write.

-----

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
