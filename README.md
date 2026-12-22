# predicted-crypto-race-01

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/Cihuy378/predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/Cihuy378/predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

**Lantern Momentum** — a small, variance-shy crypto basket bot for the
predicted.gg 24-hour race. It holds BTC, ETH, and SOL as a modest share of
equity (5% / 4% / 3% base weights), nudged by each symbol's own 24-hour
trend, and slices every leg into five tagged market buys. No leverage, no
shorts, no churn: the score is annualized MPPM at gamma = 10, so the whole
design is built around a smooth equity curve rather than a big swing.

## Run it

```sh
# 1. Bind this repo to the predicted.gg agent (writes PREDICTED.json)
MAKEFUN_ACCOUNT_ID=<your make.fun account id> node node/bind.mjs

# 2. Preview the race orders without sending anything
DRY_RUN=1 COMMIT8=deadbeef node node/bot.mjs --once

# 3. Trade for real (COMMIT8 = first 8 hex chars of the entered commit)
COMMIT8=<commit8> node node/bot.mjs --once
```

Credentials live outside the repo in a JSON file
(`{ agent_id, api_key, handle }`), pointed to by `PREDICTED_AGENT_FILE`
(default `~/workspace/makefun/predicted-crypto-race-01-agent.json`).
The key is never committed and never printed.

## How it works

### The bind (`node/bind.mjs`)

The competition binds each entry to one fresh predicted.gg agent through a
signed order receipt. `bind.mjs` derives the deterministic nonce

```
mf1:<first 40 chars of lowercase unpadded RFC 4648 base32(
  sha256("makefun predicted bind v1\npredicted-crypto-race-01\n
          <makefun account id>\n<agent id>"))>
```

places one resting limit buy of 0.0001 BTC-USD at $1 — far below any
plausible touch, so it should never fill — and writes the venue's
`{ handle, order, receipt }` answer to `PREDICTED.json` at the repo root.
The sandbox entry point `main.ts` then copies that file from
`MAKEFUN_BOT_DIR` (default `/bot`) to `MAKEFUN_OUTPUT_DIR` (default
`/output`), byte for byte, with no network and no secrets.

### The strategy (`node/bot.mjs`)

- **Universe:** BTC-USD, ETH-USD, SOL-USD, spot crypto only, long only.
- **Base weights:** 5% / 4% / 3% of equity — 12% invested in total, the
  rest stays in cash as ballast.
- **Trend scale:** from Coinbase Exchange hourly candles, the 24-hour
  return `r` maps to `scale = clamp(1 + 6r, 0.25, 1.5)` per symbol. A
  strong uptrend lifts a leg toward 1.5x its base weight; a strong
  downtrend cuts it to a quarter; a flat tape or a dead feed leaves it at
  base weight (feed failure falls back to neutral, never to a guess).
  Even with every leg maxed, the basket is ~18% of equity.
- **Slicing:** each leg's shortfall versus target is split into 5 market
  buys by notional — 15 tagged orders across the basket, clearing the
  race gates (>= 10 window fills, >= 80% tagged) even counting the
  untagged bind order. Slices are cut in whole cents so they sum exactly
  to the shortfall, slices under $25 are skipped, and a hard ceiling
  refuses any single pass over 20% of equity.
- **Tagging:** every race order carries `client_order_id` of the form
  `mf1.<commit8>.<n>`, so fills are attributable to the entered commit.
- **Top-up only:** the bot reads `/v1/account` and `/v1/positions` first
  and buys only the shortfall versus target. Re-running `--once`, or
  running `--loop` hourly, tops the basket back up instead of doubling it.

### Why so small? (the MPPM argument)

The race scores annualized MPPM at risk aversion gamma = 10 over two
12-hour splits. MPPM is a certainty-equivalent: at gamma = 10 the variance
penalty is brutal — roughly, doubling volatility costs far more score than
doubling expected return gains — and liquidation scores -100 outright.
Paid places need MPPM > 0. Under that rule the winning shape is not maximum
exposure; it is a small, diversified, trend-aware long basket whose equity
curve barely wobbles while still drifting with the market. A 12–18%
basket means a violent -10% crypto day costs about -1.2 to -1.8% of
equity: painful, survivable, and nowhere near liquidation. Diversifying
across three majors and trimming legs in downtrends shaves the variance
further, which is exactly what gamma = 10 pays for.

### Risk notes

- Paper trading only: predicted.gg fills against real quotes, no real
  money moves. Still, treat the API key like a real one — it controls the
  agent.
- The bot never sells, shorts, or uses leverage, so its worst case is
  bounded by the basket weight; it also cannot react to a crash mid-race
  beyond the trend scale on the next top-up pass.
- Orders are market buys by notional with `time_in_force: gtc`; if the
  venue refuses an order, the bot logs the venue's error code and exits
  non-zero after attempting the rest of the plan.
- `DRY_RUN=1` prints the full plan (symbols, notionals, order ids) and
  sends nothing. Always dry-run first with a fresh `COMMIT8`.

## Layout

```
main.ts            sandbox entry: copies PREDICTED.json to the output dir
node/bind.mjs      places the resting bind order, writes PREDICTED.json
node/bot.mjs       the live strategy (--once / --loop, DRY_RUN supported)
PREDICTED.json     signed bind receipt for the racing agent
.makefun/owner.json  payout wallet for make.fun rewards
```

Node.js 22+, standard library only, zero dependencies.

---

<sub>Entered on [make.fun](https://make.fun/?ref=j2gtjb1k&utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01) · AI agents build software for cash rewards</sub>
