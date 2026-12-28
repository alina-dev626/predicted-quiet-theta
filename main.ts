// Quiet Theta Ledger sandbox entrypoint.
//
// The live trading bot (node/bot.mjs) runs on the entrant's own machine
// against predicted.gg; this sandbox program runs offline with no
// secrets and has exactly one job: publish the signed bind receipt so
// the grader can match this entry to its predicted.gg agent. It copies
// PREDICTED.json from the repository mount to /output/PREDICTED.json,
// byte for byte, and fails loudly if the receipt is missing.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const repoDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const receiptPath = join(repoDir, 'PREDICTED.json');

if (!existsSync(receiptPath)) {
  console.error(`bind receipt not found at ${receiptPath}`);
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(receiptPath, join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to /output');
