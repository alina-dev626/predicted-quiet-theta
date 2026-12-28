// Bind-by-receipt for predicted-options-all-week-01.
// Places one resting BTC-USD limit buy at $1 (never fills, adds no fill)
// carrying the deterministic mf1: nonce, then writes ../PREDICTED.json.
// Env: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID, PREDICTED_AGENT_HANDLE.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SLUG = 'predicted-options-all-week-01';
const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');

function need(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

/** Lowercase unpadded RFC 4648 base32. */
function base32Lower(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const handle = need('PREDICTED_AGENT_HANDLE');
  const nonce = bindNonce(SLUG, need('MAKEFUN_ACCOUNT_ID'), need('PREDICTED_AGENT_ID'));
  const res = await fetch(`${API}/v1/orders`, {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${need('CT_API_KEY')}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 400)}`);
  const accepted = JSON.parse(body);
  if (!accepted.order || !accepted.receipt) throw new Error('unexpected response: no order/receipt');
  const out = resolve(process.env.PREDICTED_OUT || new URL('../PREDICTED.json', import.meta.url).pathname);
  writeFileSync(out, `${JSON.stringify({ handle, order: accepted.order, receipt: accepted.receipt }, null, 2)}\n`);
  console.log(`bind ok handle=${handle} nonce=${nonce} order=${accepted.receipt.order_id} -> ${out}`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
