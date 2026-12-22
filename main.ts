// Lantern Momentum — sandbox entry point for predicted-crypto-race-01.
//
// The make.fun harness (program/v1) runs this file with no network and no
// secrets. Its whole job is deterministic: copy the committed bind receipt
// PREDICTED.json from the bot directory into the output directory, byte for
// byte, so the grader can verify the predicted.gg agent binding.
//
//   MAKEFUN_BOT_DIR     where the repository snapshot lives (default /bot)
//   MAKEFUN_OUTPUT_DIR  where the result must land       (default /output)

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const botDir: string = process.env.MAKEFUN_BOT_DIR ?? "/bot";
const outputDir: string = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const source: string = join(botDir, "PREDICTED.json");
const destination: string = join(outputDir, "PREDICTED.json");

if (!existsSync(source)) {
  console.error(`main.ts: bind receipt not found at ${source}`);
  console.error("main.ts: run node/bind.mjs first to create PREDICTED.json");
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(source, destination);
console.log(`main.ts: copied ${source} -> ${destination}`);
