# Trading desk (experimental)

A trading desk for a crew profile: a **Trader** preset that proposes stock and crypto orders, a **Trading** tab, and an Alpaca connection. Paper trading is the default. This folder is source only and is not published to npm.

- Only the Trader preset gets the order tools, and every order waits for your approval in the app.
- Default limits: $1,000 per order, 20% of the account per position, a 3% daily loss, 20 orders a day, no shorting or margin.
- Live trading also needs `DSH_TRADING_LIVE=1` at launch.
- Run Trader chats on a dsh model, not the Claude Code provider, which cannot show dsh's approval cards.

## Packages

| Package | What it does |
| --- | --- |
| [crew-trading](crew-trading) | The bundle to add next to Crew; it leaves the crew's presets and tools in place |
| [bundle-trading](bundle-trading) | A locked-down profile with only the Trader; use it instead of, not together with, crew-trading |
| [trading](trading) | Orders, symbols and risk rules |
| [trading-venue](trading-venue) | The broker interface |
| [trading-alpaca](trading-alpaca) | The Alpaca broker and market data |
| [tool-trading](tool-trading) | The order executor, journal and model tools |
| [trading-gateway](trading-gateway) | Data and controls for the browser |
| [client-ui-trading](client-ui-trading) | The Trading tab and approval card |

Desk records (`trading/proposal`, `trading/order`, `trading/fill`, `trading/annotation`) are stored as `plugin:tool-trading/*` plugin records, so a dsh without these packages can still open the chat.

## Build

From the root of a [tusharcora/deepseek-harness](https://github.com/tusharcora/deepseek-harness) checkout, with this repository beside it:

```sh
for p in ../dsh-agent-crew/trading/*/; do cp -R "${p%/}" packages/experimental/; done
git apply ../dsh-agent-crew/trading/dsh-root.patch
pnpm install --no-frozen-lockfile
pnpm run build
dsh plugin --profile web add link:$PWD/packages/experimental/crew-trading
```

`dsh-root.patch` registers the packages in dsh's root TypeScript and bundler configuration.

## Keys

`crew-trading` reads the Alpaca keys from the macOS Keychain item `dsh-alpaca`, account `alpaca`, whose password is `KEYID:SECRET`. Create it with no trusted apps; the command asks for the password, so the keys stay out of your shell history:

```sh
security add-generic-password -s dsh-alpaca -a alpaca -T "" -w
```

macOS asks once each time dsh starts. Choose **Allow**, not **Always Allow**, or other programs could read the keys without asking. On other systems set `keychainService: ''` on the `trading-alpaca` plugin and supply `ALPACA_API_KEY` and `ALPACA_SECRET_KEY`.
