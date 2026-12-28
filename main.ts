// Sandbox entrypoint: copy the bind receipt to /output/PREDICTED.json.
// The live bot (node/bot.mjs) runs on the entrant's own machine; this
// sandbox has no network and takes no secrets.

import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json copy failed from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
