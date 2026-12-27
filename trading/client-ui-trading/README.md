---
description: "Web Trading panel: live chart with agent overlays, watchlist, account, approvals, tool views, and Trading settings."
kind: "package-reference"
---

# @deepseek-ai/dsh-experimental-client-ui-trading

## Summary

`dsh-experimental-client-ui-trading` is the trading desk's browser half. It mounts the [trading gateway](../trading-gateway/README.md)'s `trading` Remote and registers a right-sidebar Trading tab (live chart with the agent's overlays, watchlist, account, positions, orders, today's trades), a composer card for `place_order` and `cancel_order` approvals, views for six trading tools, and Settings → Trading. The panel never sends an order: the agent proposes, the card answers the pending approval, and the user's controls run through the gateway. The [trading profile](../bundle-trading/README.md) composes it as `ui-trading`. It is experimental and carries no stability promise.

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

Compose it in a Web profile beside the trading venue, the executor (`trading-executor`), and the gateway; the `trading` profile layer does so. The browser entry mounts the gateway's Remote contribution itself, then waits for `remote.trading`, `remote.credentials`, and the client services in `inject`.

| Registration | What it does |
|---|---|
| Sidebar tab type `trading` | The Trading tab, one view state per Session (persisted in the browser as `trading.view`). A navigation with params `{ symbol?, timeframe? }` switches the chart once; tool views use it for Open in panel and Show on chart. |
| `conversation.composer` entry at priority 0 | Takes over the composer for a pending `place_order` or `cancel_order` approval, ahead of the generic approval prompt (priority 1); every other approval falls through. |
| `tool.call.toolview` entries | Views for `get_bars`, `place_order`, `cancel_order`, `get_account`, `get_positions`, and `annotate_chart`; `get_quote` and `list_orders` keep the generic tool card. |
| `settings.section` `trading` | Settings → Trading, registered while the Host serves the `trading-executor` or `trading-alpaca` settings. |

### The Trading tab

- **Account bar** — the PAPER or LIVE badge, equity, day P&L, buying power, Halt or Resume, and Cancel all & flatten in its menu. The badge shows the venue's effective mode and stays hidden until the first account snapshot reports it. A halted, blocked, unconfigured, or unreadable desk shows its reason. While the keys are missing, a setup card holds the same key form as Settings → Trading.
- **Watchlist** — last print, percent change, market status, and a stale mark per row; add and remove symbols (written to the gateway's live `watchlist` setting, refused until the setting has loaded); a meter of the stock symbols used against the data plan's limit; collapsible.
- **Chart** — candles and volume at `1m` to `1W`, SMA 20, EMA 20, and Bollinger bands on the price pane, RSI 14 and MACD in their own panes, extended-hours shading on intraday stock charts, and older history loaded a page at a time when scrolled to the left edge. The position's average entry, open orders' limit and stop prices, and a pending proposal's price are drawn as solid or dashed lines; fills are markers on their candle. Notional orders always read as dollars (`Buy $500.00 of AAPL`), never as a quantity.
- **Agent annotations** — the agent's `annotate_chart` levels, zones, trend lines, and notes are drawn dotted, a style no order, position, or proposal line uses, and each label is drawn as `Agent: {label}`. The list under the chart, headed Agent annotations, shows the bare labels and can hide them on the chart.
- **Follow agent** — on by default: the chart switches to the symbol and timeframe of the agent's latest `get_bars` or `place_order` call.
- **Ask about this bar** — in the crosshair legend; inserts a draft describing the bar (prices, volume, the shown indicators) into the composer for the user to edit and send. It never sends; when the composer refuses the draft the panel says so.
- **Positions, Orders, Today's trades** — Close a position after a confirmation, and Cancel an order after a confirmation that describes the whole order; Today's trades lists the desk's orders and the user's own actions, and links each agent order to its proposing message.

Cancel all & flatten asks for confirmation; while it is sending, the dialog cannot be dismissed or confirmed again. Halt is one click and Resume has no confirmation.

### The approval card

The card shows the whole order: side, size (dollars for a notional order), symbol, type, limit and stop prices, time in force, the bracket's take-profit and stop-loss, the price cap or why none applies, estimated cost, percent of equity, bid and ask, the rationale, each risk check, the source, and the PAPER or LIVE badge. A cancellation shows the order's type and prices. Approve is offered only for a complete, readable order; otherwise the card shows the request reason and offers Reject only. Once the session log records a decision, both buttons are locked. The card binds no Enter or Escape shortcut: approving takes a click.

### Tool views

| Tool | View |
|---|---|
| `get_bars` | Mini candle chart, summary, indicator values, the stock feed, and Open in panel |
| `place_order`, `cancel_order` | The whole order and a status chip that follows its fills |
| `get_account` | Account table |
| `get_positions` | Positions table |
| `annotate_chart` | What was drawn or cleared, each label marked as the agent's, and Show on chart |

A denied or failed call shows every reason.

### Settings → Trading

- **Alpaca** — the effective mode (once the desk reports it), the API key id and secret (written through the `credentials` Remote to the references `trading-alpaca` names, `ALPACA_API_KEY` and `ALPACA_SECRET_KEY` by default), and the stock feed (IEX or SIP).
- **Limits** — the executor's live fields: maximum order notional, maximum position and daily loss as percents, orders per day, drift tolerance (at most 5%), stale-quote window in seconds, allowlist, and denylist. Each field refuses a draft outside the bounds the executor enforces and names the bound. Shorting and Margin read `Off (enforced at Alpaca)` and offer no control.
- **Control** — the venue status, Halt or Resume, and Cancel all & flatten.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

**Live sources.** One source per gateway stream (`streamAccount`, `streamWatchlist`, and `streamBars` per symbol and timeframe) opens with its first subscriber, closes after its last, and reopens two seconds after the stream ends while subscribers remain. Up to eight chart sources are cached; beyond that the oldest unsubscribed ones leave the cache.

**Session state.** The chart's agent overlays, fill markers, pending proposals, and Follow agent's target come from the `trading` session projection the executor registers. The approval card reads its proposal from that projection by call id. Tool views read the tool result's persisted `meta`; every reader of persisted payloads tolerates missing or malformed fields. The `annotate_chart` view reads labels from the call's arguments and cleans them as the Host does, because the result carries only a count.

**Chart.** [`surface.ts`](src/client/chart/surface.ts) adapts lightweight-charts; [`model.ts`](src/client/chart/model.ts) turns bars, desk, and projection into series, lines, markers, and shapes; [`shapes.ts`](src/client/chart/shapes.ts) is a series primitive that draws zones, trend lines, notes, and session bands on the canvas. Colors come from `--trading-chart-*` custom properties mapped to theme tokens and are re-read after a theme change. A bar is shaded as extended hours only when its whole period lies outside 09:30–16:00 America/New_York.

**Narrow sidebar.** The tab is one scrolling column; below 520 px of width the watchlist rows and account figures compact, and the bottom tables scroll sideways.

**Privacy.** Client order ids never reach the browser; the gateway strips them.

### Source map

| File | Role |
|---|---|
| [`src/client/index.ts`](src/client/index.ts) | Browser entry: mounts the Remote and the UI |
| [`src/client/mount.ts`](src/client/mount.ts) | Live sources, controls, keys, and every slot registration |
| [`src/client/sources.ts`](src/client/sources.ts) | Stream-backed sources and the bar source with history paging |
| [`src/client/panel/`](src/client/panel) | The Trading tab's sections and confirmations |
| [`src/client/chart/`](src/client/chart) | Chart model, adapter, shapes primitive, and the chart component |
| [`src/client/approval/TradingApproval.tsx`](src/client/approval/TradingApproval.tsx) | The approval card |
| [`src/client/toolviews/`](src/client/toolviews) | Tool views and the persisted-metadata readers |
| [`src/client/settings/`](src/client/settings) | Settings → Trading and its forms |
| [`src/client/order-text.ts`](src/client/order-text.ts) | Shared order descriptions for the card, confirmations, and tool views |
| [`src/client/locales.ts`](src/client/locales.ts) | English and Chinese copy |

### Third-party code

The chart uses [lightweight-charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0) with its TradingView attribution logo left on, and its dependency [fancy-canvas](https://github.com/tradingview/fancy-canvas) (MIT).

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [trading-gateway](../trading-gateway/README.md) — the Remote the panel reads and controls.
- [tool-trading](../tool-trading/README.md) — the executor, the trading tools, and the `trading` projection.
- [bundle-trading](../bundle-trading/README.md) — the profile layer that composes the panel.
- [Trading desk Agent Note](../../../.agents/notes/proposed/feature/2026-10-05-trading-desk.md) — the design.

-----

<a id="model-experience"></a>
## Model Experience

None, as the panel, cards, and settings render Host state for the user; Ask about this bar only drafts text the user sends.

#### KV Cache effect

No direct effect.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No drawing tools** — the user cannot draw; the agent's annotations are read-only.
- **Session shading** — ignores holidays and half-days.
- **No full-screen desk** — the panel lives in the right sidebar; a full-screen view is deferred.
- **Today's trades link** — scrolls to the proposing call only when it is in the loaded part of the transcript.
- **annotate_chart labels** — the chat view cleans labels from the call's arguments; a label the Host refused could still be listed there until the Host records labels per call.
- **Cancel entries** — the user-action log names a cancelled order by its broker order id.
- **Orders table** — may scroll sideways at narrow sidebar widths.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Maintainer details — click to expand</summary>

Tests run in the client lane: `pnpm exec vitest run packages/experimental/client-ui-trading`. The browser entry `src/client/index.ts` is excluded from coverage; every other `src` file is held at 100%.

</details>
