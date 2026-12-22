// Bind this repository to its predicted.gg agent by signed order receipt.
//
// The competition wants PREDICTED.json at the repo root:
//   { "handle": "<agent-handle>", "order": {...}, "receipt": {...} }
// where the order's client_order_id is a deterministic nonce derived from
// the competition slug, the make.fun account id, and the predicted.gg
// agent id. That nonce is what stops one entrant from borrowing another
// entrant's agent: only the account that owns both ids can produce it.
//
// The bind order itself is deliberately inert: a resting limit buy of
// 0.0001 BTC-USD at $1, far below any plausible touch, so it should never
// fill. It exists purely so the venue issues a signed receipt.
//
// Usage:
//   MAKEFUN_ACCOUNT_ID=<uuid> node node/bind.mjs
//   PREDICTED_AGENT_FILE=/path/to/agent.json   (optional override)
//
// The credentials file holds { agent_id, api_key, handle, ... } and must
// never be committed. This script never prints the key.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";

const SLUG = "predicted-crypto-race-01";
const API_BASE = process.env.PREDICTED_API_BASE ?? "https://api.predicted.gg";
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const agentFile =
  process.env.PREDICTED_AGENT_FILE ??
  join(homedir(), "workspace", "makefun", "predicted-crypto-race-01-agent.json");
const accountId = process.env.MAKEFUN_ACCOUNT_ID;

if (!accountId) {
  console.error("bind: set MAKEFUN_ACCOUNT_ID to your make.fun account id");
  process.exit(1);
}

let agent;
try {
  agent = JSON.parse(readFileSync(agentFile, "utf8"));
} catch (err) {
  console.error(`bind: cannot read agent credentials at ${agentFile}: ${err.message}`);
  process.exit(1);
}
if (!agent.agent_id || !agent.api_key || !agent.handle) {
  console.error("bind: credentials file must carry agent_id, api_key and handle");
  process.exit(1);
}

// RFC 4648 base32, lowercase, padding stripped. Written out by hand so the
// script stays dependency-free; the alphabet order matters, do not sort it.
function base32Lower(buffer) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += alphabet[(value << (5 - bits)) & 31];
  }
  return out;
}

const seed = `makefun predicted bind v1\n${SLUG}\n${accountId}\n${agent.agent_id}`;
const digest = createHash("sha256").update(seed, "utf8").digest();
const nonce = `mf1:${base32Lower(digest).slice(0, 40)}`;

if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) {
  console.error(`bind: internal error, malformed nonce ${nonce}`);
  process.exit(1);
}

const orderBody = {
  client_order_id: nonce,
  symbol: "BTC-USD",
  asset_class: "crypto",
  side: "buy",
  type: "limit",
  qty: "0.0001",
  limit_price: "1",
  time_in_force: "gtc",
};

console.log(`bind: handle=${agent.handle} nonce=${nonce}`);
console.log("bind: placing resting limit buy 0.0001 BTC-USD @ $1 (should never fill)");

const response = await fetch(`${API_BASE}/v1/orders`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${agent.api_key}`,
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
  },
  body: JSON.stringify(orderBody),
});

const text = await response.text();
let payload;
try {
  payload = JSON.parse(text);
} catch {
  console.error(`bind: venue answered HTTP ${response.status} with non-JSON body`);
  process.exit(1);
}

if (!response.ok || !payload.order || !payload.receipt) {
  const code = payload.code ?? "unknown";
  const message = payload.message ?? text.slice(0, 200);
  console.error(`bind: order refused, HTTP ${response.status} ${code}: ${message}`);
  process.exit(1);
}

if (payload.order.client_order_id !== nonce) {
  console.error("bind: venue echoed a different client_order_id, refusing to write");
  process.exit(1);
}

const bound = {
  handle: agent.handle,
  order: payload.order,
  receipt: payload.receipt,
};
const outPath = join(repoRoot, "PREDICTED.json");
writeFileSync(outPath, JSON.stringify(bound, null, 2) + "\n", "utf8");

console.log(
  `bind: order ${payload.order.id} status=${payload.order.status} ` +
    `symbol=${payload.order.symbol} qty=${payload.order.qty ?? "-"} ` +
    `limit=${payload.order.limit_price ?? "-"}`,
);
console.log(`bind: wrote ${outPath}`);
