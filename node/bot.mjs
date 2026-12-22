// Lantern Momentum — live race bot for predicted-crypto-race-01.
//
// Strategy in one breath: hold a modest, diversified long crypto basket
// (BTC / ETH / SOL) sized as a small share of equity, nudged up or down by
// each symbol's own 24-hour trend. The race is scored by annualized MPPM at
// gamma = 10 over two 12-hour splits, which punishes variance hard and
// treats liquidation as -100, so this bot deliberately stays far from
// leverage, concentration, and churn. Paid places need MPPM > 0: the job is
// a smooth, slightly positive equity curve, not a lottery ticket.
//
// Base target weights (share of equity, before the trend scale):
//   BTC-USD 5%   ETH-USD 4%   SOL-USD 3%        (12% total)
// Trend scale per symbol, from the 24h return r:
//   scale = clamp(1 + 6r, 0.25, 1.5)
// so a strong uptrend lifts a leg toward 1.5x its base weight, a strong
// downtrend cuts it to a quarter, and a flat tape leaves it at base. Even
// with every leg maxed the basket is ~18% of equity.
//
// Each symbol's shortfall versus target is sliced into 5 market buys
// (15 tagged orders across the basket), which clears the race gates of
// >= 10 window fills and >= 80% tagged orders even counting the untagged
// bind order. Existing positions are respected: the bot only tops up the
// shortfall, so re-running it does not double the position.
//
// Usage:
//   COMMIT8=<first 8 of the entered commit sha> node node/bot.mjs --once
//   DRY_RUN=1 COMMIT8=deadbeef node node/bot.mjs --once   # plan only
//   COMMIT8=<...> node node/bot.mjs --loop               # hourly top-ups
//
// Environment:
//   PREDICTED_AGENT_FILE  credentials JSON { agent_id, api_key, handle }
//   COMMIT8               required for live orders; tags every order id
//   DRY_RUN=1             print the plan, send nothing
//   START_N               first order counter (default 1)
//   LOOP_SECONDS          --loop cadence (default 3600)
//
// The API key is read from the credentials file and never logged.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const API_BASE = process.env.PREDICTED_API_BASE ?? "https://api.predicted.gg";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LEGS = [
  { symbol: "BTC-USD", baseWeight: 0.05 },
  { symbol: "ETH-USD", baseWeight: 0.04 },
  { symbol: "SOL-USD", baseWeight: 0.03 },
];
const SLICES_PER_LEG = 5;
const MIN_SLICE_USD = 25;
// Hard ceiling on one pass, whatever the trend scales say: the base basket
// is 12% and the max scaled basket ~18%, so 20% only trips if the weights
// above are ever edited carelessly. MPPM gamma=10 does not forgive sizing
// accidents.
const MAX_PLAN_FRACTION = 0.2;

const dryRun = process.env.DRY_RUN === "1";
const commit8 = (process.env.COMMIT8 ?? "").toLowerCase();
let nextN = Number.parseInt(process.env.START_N ?? "1", 10);

if (!/^[0-9a-f]{8}$/.test(commit8)) {
  console.error("bot: COMMIT8 must be the first 8 hex chars of the entered commit");
  process.exit(1);
}
if (!Number.isInteger(nextN) || nextN < 1) {
  console.error("bot: START_N must be a positive integer");
  process.exit(1);
}

const agentFile =
  process.env.PREDICTED_AGENT_FILE ??
  join(homedir(), "workspace", "makefun", "predicted-crypto-race-01-agent.json");

let agent;
try {
  agent = JSON.parse(readFileSync(agentFile, "utf8"));
} catch (err) {
  console.error(`bot: cannot read agent credentials at ${agentFile}: ${err.message}`);
  process.exit(1);
}
if (!agent.api_key || !agent.handle) {
  console.error("bot: credentials file must carry api_key and handle");
  process.exit(1);
}

async function venue(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${agent.api_key}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    /* handled by caller via status */
  }
  return { status: response.status, ok: response.ok, payload, text };
}

// 24h return from Coinbase Exchange hourly candles:
// rows are [time, low, high, open, close, volume], newest first.
// Any failure (network, shape, thin data) falls back to a neutral signal:
// a missing feed must never become a reason to size up or down blindly.
async function trendScale(symbol) {
  try {
    const url =
      `https://api.exchange.coinbase.com/products/${symbol}/candles` +
      `?granularity=3600`;
    const response = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length < 25) {
      throw new Error("not enough candles");
    }
    const latestClose = Number(rows[0][4]);
    const dayAgoClose = Number(rows[24][4]);
    if (!(latestClose > 0) || !(dayAgoClose > 0)) {
      throw new Error("bad candle closes");
    }
    const ret24 = latestClose / dayAgoClose - 1;
    const scale = Math.min(1.5, Math.max(0.25, 1 + 6 * ret24));
    return { ret24, scale, source: "coinbase-1h" };
  } catch (err) {
    console.log(`bot: ${symbol} trend feed unavailable (${err.message}), neutral scale`);
    return { ret24: 0, scale: 1, source: "neutral-fallback" };
  }
}

function positionValueUsd(position) {
  // Prefer the venue's marked value; fall back to qty * mark, then cost.
  const marked = Number(position.market_value);
  if (Number.isFinite(marked)) return marked;
  const qty = Number(position.qty);
  const mark = Number(position.mark_price);
  if (Number.isFinite(qty) && Number.isFinite(mark)) return qty * mark;
  const cost = Number(position.cost_basis);
  return Number.isFinite(cost) ? cost : 0;
}

async function planOnce() {
  const accountRes = await venue("/v1/account");
  if (!accountRes.ok || !accountRes.payload) {
    throw new Error(`GET /v1/account failed: HTTP ${accountRes.status}`);
  }
  const equity = Number(accountRes.payload.equity);
  if (!(equity > 0)) throw new Error("account equity is not positive");

  const positionsRes = await venue("/v1/positions");
  if (!positionsRes.ok || !positionsRes.payload) {
    throw new Error(`GET /v1/positions failed: HTTP ${positionsRes.status}`);
  }
  const rawPositions = Array.isArray(positionsRes.payload)
    ? positionsRes.payload
    : (positionsRes.payload.items ?? positionsRes.payload.positions ?? []);
  const held = new Map();
  for (const position of rawPositions) {
    if (!position.symbol) continue;
    held.set(
      position.symbol,
      (held.get(position.symbol) ?? 0) + positionValueUsd(position),
    );
  }

  console.log(
    `bot: handle=${agent.handle} equity=$${equity.toFixed(2)} ` +
      `cash=$${Number(accountRes.payload.cash ?? 0).toFixed(2)} ` +
      `positions=${rawPositions.length} mode=${dryRun ? "DRY_RUN" : "LIVE"}`,
  );

  const orders = [];
  for (const leg of LEGS) {
    const trend = await trendScale(leg.symbol);
    const targetWeight = leg.baseWeight * trend.scale;
    const targetUsd = equity * targetWeight;
    const heldUsd = Math.max(0, held.get(leg.symbol) ?? 0);
    const shortfall = targetUsd - heldUsd;
    console.log(
      `bot: ${leg.symbol} 24h=${(trend.ret24 * 100).toFixed(2)}% ` +
        `scale=${trend.scale.toFixed(3)} (${trend.source}) ` +
        `target=${(targetWeight * 100).toFixed(2)}% ($${targetUsd.toFixed(2)}) ` +
        `held=$${heldUsd.toFixed(2)} shortfall=$${shortfall.toFixed(2)}`,
    );
    if (shortfall <= 0) {
      console.log(`bot: ${leg.symbol} already at/above target, no top-up`);
      continue;
    }
    // Slice in whole cents so the five notionals sum exactly to the
    // shortfall: floor each slice, hand the leftover cents to the last one.
    const shortfallCents = Math.round(shortfall * 100);
    const baseCents = Math.floor(shortfallCents / SLICES_PER_LEG);
    for (let i = 0; i < SLICES_PER_LEG; i += 1) {
      const sliceCents =
        i === SLICES_PER_LEG - 1
          ? shortfallCents - baseCents * (SLICES_PER_LEG - 1)
          : baseCents;
      const sliceUsd = sliceCents / 100;
      if (sliceUsd < MIN_SLICE_USD) {
        console.log(
          `bot: ${leg.symbol} slice $${sliceUsd.toFixed(2)} under ` +
            `$${MIN_SLICE_USD} minimum, skipped`,
        );
        continue;
      }
      orders.push({
        client_order_id: `mf1.${commit8}.${nextN}`,
        symbol: leg.symbol,
        asset_class: "crypto",
        side: "buy",
        type: "market",
        notional: sliceUsd.toFixed(2),
        time_in_force: "gtc",
      });
      nextN += 1;
    }
  }
  return { orders, equity };
}

async function runOnce() {
  const { orders, equity } = await planOnce();
  const totalUsd = orders.reduce((sum, o) => sum + Number(o.notional), 0);
  console.log(
    `bot: plan = ${orders.length} tagged market buys, ` +
      `total notional $${totalUsd.toFixed(2)} ` +
      `(${((totalUsd / equity) * 100).toFixed(2)}% of equity)`,
  );
  if (totalUsd > equity * MAX_PLAN_FRACTION) {
    console.error(
      `bot: plan exceeds ${(MAX_PLAN_FRACTION * 100).toFixed(0)}% of equity, ` +
        `refusing to send anything`,
    );
    return 1;
  }

  if (dryRun) {
    for (const order of orders) {
      console.log(
        `bot: DRY ${order.client_order_id} buy ${order.symbol} ` +
          `notional=$${order.notional}`,
      );
    }
    console.log("bot: DRY_RUN, nothing sent");
    return 0;
  }

  let failures = 0;
  for (const order of orders) {
    const res = await venue("/v1/orders", {
      method: "POST",
      body: JSON.stringify(order),
    });
    if (res.ok && res.payload?.order) {
      const placed = res.payload.order;
      console.log(
        `bot: ${order.client_order_id} buy ${order.symbol} ` +
          `notional=$${order.notional} -> id=${placed.id} status=${placed.status}`,
      );
    } else {
      failures += 1;
      const code = res.payload?.code ?? "unknown";
      const message = res.payload?.message ?? res.text.slice(0, 200);
      console.error(
        `bot: ${order.client_order_id} buy ${order.symbol} ` +
          `notional=$${order.notional} -> REFUSED HTTP ${res.status} ${code}: ${message}`,
      );
    }
  }
  console.log(
    `bot: done, ${orders.length - failures}/${orders.length} orders accepted`,
  );
  return failures === 0 ? 0 : 1;
}

const mode = process.argv.includes("--loop") ? "loop" : "once";
try {
  if (mode === "once") {
    process.exit(await runOnce());
  } else {
    const loopSeconds = Number.parseInt(process.env.LOOP_SECONDS ?? "3600", 10);
    console.log(`bot: loop mode, every ${loopSeconds}s (top-up only)`);
    for (;;) {
      const code = await runOnce();
      if (code !== 0) console.error("bot: pass finished with failures, continuing loop");
      await new Promise((resolve) => setTimeout(resolve, loopSeconds * 1000));
    }
  }
} catch (err) {
  console.error(`bot: fatal: ${err.message}`);
  process.exit(1);
}
