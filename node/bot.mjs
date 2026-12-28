// Quiet Theta Ledger — live bot for make.fun predicted-options-all-week-01.
//
// Strategy: defined-risk short-volatility credit spreads, sized for
// MPPM(gamma=10), which rewards steady small positive days and punishes
// variance hard. The book sells time decay on both sides of liquid index
// underlyings while every spread's worst case is capped by a long wing:
//
//   - US listed (Alpaca OPRA): SPY, QQQ, IWM put + call credit spreads,
//     short strike ~4% out of the money, wing 5 points further out
//     (3 for IWM), 2 contracts, expiring 2027-01-15 (after the race, so
//     no expiry assignment inside the window; flattened on 2027-01-04).
//   - Deribit crypto: BTC and ETH put + call credit spreads expiring
//     2027-01-08, short strike ~7.5-9% out of the money, sized
//     0.10 BTC / 2 ETH.
//
// Worst-case loss summed over every spread is ~6.5% of the $100k equity
// (both sides of one underlying cannot max out at once); a single spread
// risks at most ~0.9% of equity. The long wing is always bought before
// the short leg is sold, and the short leg is bought back before the
// wing is sold, so the book is never naked short.
//
// Guardrails:
//   - equity drawdown > 3% from peak   -> flatten everything, stop
//   - equity >= +1.5%                  -> flatten, lock the gain, stop
//   - from 2027-01-04T20:15Z           -> flatten with retry until flat
//     (US legs must close before the 16:00 ET bell; crypto legs can
//     keep retrying until just before the 21:30Z deadline)
//   - gate insurance: on 2026-12-31 afternoon, if projected fills
//     (fills so far + closing legs still to come) are under 14, add two
//     small extra spreads so the 10-fill gate is met with margin.
//
// Every order is asset_class "option", tagged client_order_id
// "mf1.<commit8>.<n>" with n persisted across restarts. State and a
// heartbeat file are rewritten every tick.
//
// Env: CT_API_KEY, RACE_COMMIT8, STATE_FILE, HEARTBEAT_FILE,
//      DRY_RUN=1 (plan only, place nothing), ONCE=1 (single cycle).

import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PARAMS = {
  usExpiry: '270115', // 2027-01-15 OCC date code
  usOtmLadder: [0.04, 0.035, 0.03, 0.025], // move closer if refused
  cryptoExpiry: '8JAN27',
  drawdownStop: 0.03,
  profitLock: 101_500,
  flattenFrom: Date.parse('2027-01-04T20:15:00Z'),
  raceEnd: Date.parse('2027-01-04T21:30:00Z'),
  usEntryDeadline: Date.parse('2026-12-31T20:00:00Z'), // Dec 31 15:00 ET
  cryptoEntryDeadline: Date.parse('2027-01-01T00:00:00Z'),
  insuranceFrom: Date.parse('2026-12-31T19:00:00Z'), // Dec 31 14:00 ET
  retryMs: 30 * 60_000,
  tickMs: 60_000,
};

export const US_BOOK = [
  { id: 'spy-put', venue: 'us', underlying: 'SPY', type: 'P', width: 5, qty: '2' },
  { id: 'spy-call', venue: 'us', underlying: 'SPY', type: 'C', width: 5, qty: '2' },
  { id: 'qqq-put', venue: 'us', underlying: 'QQQ', type: 'P', width: 5, qty: '2' },
  { id: 'qqq-call', venue: 'us', underlying: 'QQQ', type: 'C', width: 5, qty: '2' },
  { id: 'iwm-put', venue: 'us', underlying: 'IWM', type: 'P', width: 3, qty: '2' },
  { id: 'iwm-call', venue: 'us', underlying: 'IWM', type: 'C', width: 3, qty: '2' },
];

export const CRYPTO_BOOK = [
  { id: 'btc-put', venue: 'deribit', coin: 'BTC', type: 'P', otm: 0.925, width: 3000, qty: '0.10', strikeStep: 1000 },
  { id: 'btc-call', venue: 'deribit', coin: 'BTC', type: 'C', otm: 1.085, width: 3000, qty: '0.10', strikeStep: 1000 },
  { id: 'eth-put', venue: 'deribit', coin: 'ETH', type: 'P', otm: 0.93, width: 100, qty: '2', strikeStep: 50 },
  { id: 'eth-call', venue: 'deribit', coin: 'ETH', type: 'C', otm: 1.09, width: 100, qty: '2', strikeStep: 50 },
  // Second, further-out layer on the January monthly expiry: slower
  // decay, smaller credit, and a strike grid the first layer does not
  // touch, so a sharp move cannot max out both layers at once.
  { id: 'btc-put-far', venue: 'deribit', coin: 'BTC', type: 'P', otm: 0.88, width: 3000, qty: '0.10', strikeStep: 1000, expiry: '29JAN27' },
  { id: 'btc-call-far', venue: 'deribit', coin: 'BTC', type: 'C', otm: 1.15, width: 3000, qty: '0.10', strikeStep: 1000, expiry: '29JAN27' },
  { id: 'eth-put-far', venue: 'deribit', coin: 'ETH', type: 'P', otm: 0.89, width: 100, qty: '2', strikeStep: 50, expiry: '29JAN27' },
  { id: 'eth-call-far', venue: 'deribit', coin: 'ETH', type: 'C', otm: 1.16, width: 100, qty: '2', strikeStep: 50, expiry: '29JAN27' },
];

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const DRY = process.env.DRY_RUN === '1';
const log = (...a) => console.log(`[${new Date().toISOString()}]`, ...a);

// ---------- pure helpers (unit-tested in test.mjs) ----------

export function occSymbol(underlying, expiryCode, type, strike) {
  return `${underlying}${expiryCode}${type}${String(Math.round(strike * 1000)).padStart(8, '0')}`;
}

export function deribitSymbol(coin, expiryCode, type, strike) {
  return `${coin}_USDC-${expiryCode}-${Math.round(strike)}-${type}`;
}

/** Short/wing strikes for a credit spread at the given spot. */
export function pickStrikes(def, spot, otmFrac) {
  if (def.venue === 'us') {
    const raw = def.type === 'P' ? spot * (1 - otmFrac) : spot * (1 + otmFrac);
    const short = Math.round(raw);
    const wing = def.type === 'P' ? short - def.width : short + def.width;
    return { short, wing };
  }
  const step = def.strikeStep;
  const short = Math.round((spot * def.otm) / step) * step;
  const wing = def.type === 'P' ? short - def.width : short + def.width;
  return { short, wing };
}

export function spreadSymbols(def, strikes) {
  if (def.venue === 'us') {
    return {
      short: occSymbol(def.underlying, PARAMS.usExpiry, def.type, strikes.short),
      wing: occSymbol(def.underlying, PARAMS.usExpiry, def.type, strikes.wing),
    };
  }
  const expiry = def.expiry || PARAMS.cryptoExpiry;
  return {
    short: deribitSymbol(def.coin, expiry, def.type, strikes.short),
    wing: deribitSymbol(def.coin, expiry, def.type, strikes.wing),
  };
}

/** 'flatten-stop' | 'flatten-end' | 'trade' for this tick. */
export function guardrail({ now, equity, peakEquity, stopped }) {
  if (now >= PARAMS.flattenFrom) return 'flatten-end';
  if (stopped) return 'flatten-stop';
  if (peakEquity > 0 && equity < peakEquity * (1 - PARAMS.drawdownStop)) return 'flatten-stop';
  if (equity >= PARAMS.profitLock) return 'flatten-stop';
  return 'trade';
}

/** Fills expected by the deadline if every open leg is later closed. */
export function projectedFills(fills, openLegs) {
  return fills + openLegs;
}

/** New York wall-clock parts for session gating. */
export function nyParts(now = Date.now()) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: p.weekday,
  };
}

const SESSION_DATES = new Set(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-04']);

/** US entry window: a session day, 10:15-15:30 ET (spreads settled). */
export function usEntryOpen(now = Date.now()) {
  const ny = nyParts(now);
  return SESSION_DATES.has(ny.date) && ny.minutes >= 10 * 60 + 15 && ny.minutes < 15 * 60 + 30;
}

// ---------- IO ----------

async function fetchJson(url, init = {}, timeoutMs = 30_000) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${new URL(url).pathname}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

function api(path, init = {}) {
  return fetchJson(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${process.env.CT_API_KEY}`,
      ...(init.headers || {}),
    },
  });
}

async function spotUs(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`;
  const doc = await fetchJson(url, { headers: { 'user-agent': 'Mozilla/5.0' } }, 20_000);
  const price = Number(doc?.chart?.result?.[0]?.meta?.regularMarketPrice);
  if (!(price > 0)) throw new Error(`no Yahoo spot for ${symbol}`);
  return price;
}

async function spotCrypto(coin) {
  const doc = await fetchJson(
    `https://www.deribit.com/api/v2/public/get_index_price?index_name=${coin.toLowerCase()}_usdc`,
    {}, 20_000,
  );
  const price = Number(doc?.result?.index_price);
  if (!(price > 0)) throw new Error(`no Deribit index for ${coin}`);
  return price;
}

// ---------- state ----------

const STATE_FILE = process.env.STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;
const HEARTBEAT_FILE = process.env.HEARTBEAT_FILE || new URL('./bot-heartbeat.json', import.meta.url).pathname;

function loadState() {
  if (existsSync(STATE_FILE)) {
    try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { /* fall through */ }
  }
  return {
    seq: 0, fills: 0, orders: 0, peakEquity: 0, stopped: false,
    spreads: {}, insuranceDone: false, flattenAttempts: 0,
  };
}

function saveState(state) {
  const tmp = `${STATE_FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  renameSync(tmp, STATE_FILE);
}

function heartbeat(state, extra = {}) {
  try {
    writeFileSync(HEARTBEAT_FILE, JSON.stringify({
      ts: new Date().toISOString(), pid: process.pid, dry: DRY,
      seq: state.seq, fills: state.fills, orders: state.orders,
      stopped: state.stopped, ...extra,
    }, null, 2));
  } catch (err) { log(`heartbeat write failed: ${err.message}`); }
}

// ---------- trading ----------

async function placeOrder(state, { symbol, side, qty }) {
  state.seq += 1;
  state.orders += 1;
  saveState(state); // persist seq before sending: a crash never reuses an id
  const clientOrderId = `mf1.${process.env.RACE_COMMIT8}.${state.seq}`;
  const body = {
    client_order_id: clientOrderId, symbol, asset_class: 'option',
    side, type: 'market', qty, time_in_force: 'day',
  };
  if (DRY) {
    log(`DRY ${side} ${qty} ${symbol} id=${clientOrderId}`);
    state.fills += 1;
    saveState(state);
    return { dry: true, filled: true, clientOrderId };
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  let order = accepted.order || {};
  // Fills land asynchronously (~1s after acceptance): poll the order
  // until it reports filled or a terminal non-fill status, so the
  // spread state machine never re-buys a leg that already filled.
  for (let i = 0; i < 12 && Number(order.filled_qty || 0) === 0 && order.id; i += 1) {
    if (['cancelled', 'canceled', 'rejected', 'expired'].includes(order.status)) break;
    await new Promise((r) => setTimeout(r, 1500));
    try { order = await api(`/v1/orders/${order.id}`); } catch { break; }
  }
  const filled = Number(order.filled_qty || 0) > 0;
  if (filled) state.fills += 1;
  saveState(state);
  log(`${side} ${qty} ${symbol} id=${clientOrderId} status=${order.status} filled=${order.filled_qty} price=${order.filled_avg_price ?? order.price ?? 'n/a'}`);
  return { ...accepted, filled, clientOrderId };
}

async function accountAndPositions() {
  if (DRY && !process.env.CT_API_KEY) return { equity: 100_000, positions: new Map() };
  const [account, pos] = await Promise.all([api('/v1/account'), api('/v1/positions')]);
  const positions = new Map();
  for (const p of pos.items || []) {
    const qty = Number(p.qty || 0);
    if (qty !== 0) positions.set(String(p.symbol), { qty, qtyText: String(p.qty) });
  }
  return { equity: Number(account.equity), positions };
}

/**
 * Advance one spread toward open: buy the wing first, then sell the
 * short leg. Refusals advance the OTM ladder (US) on the next attempt.
 */
async function openSpread(state, def, positions) {
  const st = state.spreads[def.id] || (state.spreads[def.id] = {
    stage: 'new', attempts: 0, shortFails: 0, lastAttemptAt: 0, ladder: 0,
  });
  if (st.stage === 'open' || st.stage === 'failed') return;
  if (Date.now() - st.lastAttemptAt < PARAMS.retryMs && st.attempts > 0) return;

  // Reconcile with reality: a leg we think is open but is not (or the
  // reverse) resets the stage from the actual position book.
  if (st.symbols) {
    const wingQty = positions.get(st.symbols.wing)?.qty || 0;
    const shortQty = positions.get(st.symbols.short)?.qty || 0;
    if (wingQty > 0 && shortQty < 0) { st.stage = 'open'; saveState(state); return; }
    if (wingQty > 0 && shortQty === 0 && st.stage === 'new') st.stage = 'wing-open';
    if (wingQty === 0 && st.stage === 'wing-open') st.stage = 'new';
  }

  st.attempts += 1;
  st.lastAttemptAt = Date.now();
  saveState(state);

  if (st.stage === 'new') {
    const spot = def.venue === 'us' ? await spotUs(def.underlying) : await spotCrypto(def.coin);
    const otm = PARAMS.usOtmLadder[Math.min(st.ladder, PARAMS.usOtmLadder.length - 1)];
    const strikes = pickStrikes(def, spot, otm);
    st.symbols = spreadSymbols(def, strikes);
    st.spot = spot;
    log(`${def.id}: spot=${spot} short=${st.symbols.short} wing=${st.symbols.wing} qty=${def.qty}`);
    try {
      const r = await placeOrder(state, { symbol: st.symbols.wing, side: 'buy', qty: def.qty });
      if (!r.filled) { log(`${def.id}: wing not filled, will reconcile`); return; }
      st.stage = 'wing-open';
      st.shortFails = 0;
      saveState(state);
    } catch (err) {
      log(`${def.id}: wing refused (${err.message}); ladder ${st.ladder} -> ${st.ladder + 1}`);
      st.ladder += 1;
      if (st.ladder >= PARAMS.usOtmLadder.length && def.venue === 'us') st.stage = 'failed';
      saveState(state);
      return;
    }
  }

  if (st.stage === 'wing-open') {
    try {
      const r = await placeOrder(state, { symbol: st.symbols.short, side: 'sell', qty: def.qty });
      if (!r.filled) { log(`${def.id}: short not filled, will reconcile`); return; }
      st.stage = 'open';
      saveState(state);
      log(`${def.id}: spread open`);
    } catch (err) {
      st.shortFails += 1;
      log(`${def.id}: short refused (${err.message}), fail ${st.shortFails}/3`);
      saveState(state);
      if (st.shortFails >= 3) {
        // Never sit on a lone wing hoping: sell it back and retry the
        // whole spread closer to the money on a later attempt.
        try {
          await placeOrder(state, { symbol: st.symbols.wing, side: 'sell', qty: def.qty });
          st.stage = 'new';
          st.ladder += 1;
          if (st.ladder >= PARAMS.usOtmLadder.length && def.venue === 'us') st.stage = 'failed';
        } catch (err2) {
          log(`${def.id}: wing unwind refused (${err2.message}); keeping wing-open`);
        }
        saveState(state);
      }
    }
  }
}

/** Close every open option position: shorts first, then longs. */
async function flatten(state, positions) {
  const entries = [...positions.entries()].sort((a, b) => a[1].qty - b[1].qty);
  for (const [symbol, pos] of entries) {
    try {
      await placeOrder(state, {
        symbol,
        side: pos.qty > 0 ? 'sell' : 'buy',
        qty: String(Math.abs(pos.qty)),
      });
    } catch (err) {
      log(`flatten ${symbol} failed: ${err.message}`);
    }
  }
  if (DRY) return true;
  const after = await accountAndPositions();
  return after.positions.size === 0;
}

async function tick(state) {
  const now = Date.now();
  const { equity, positions } = await accountAndPositions();
  if (!(equity > 0)) throw new Error(`bad equity ${equity}`);
  state.peakEquity = Math.max(state.peakEquity, equity);

  const decision = guardrail({ now, equity, peakEquity: state.peakEquity, stopped: state.stopped });
  if (decision !== 'trade') {
    if (decision === 'flatten-stop') state.stopped = true;
    // Throttle flatten retries to every 5 minutes outside the final
    // window (US legs cannot fill while the market is shut anyway).
    const throttleMs = decision === 'flatten-end' ? 60_000 : 5 * 60_000;
    if (positions.size > 0 && now - (state.lastFlattenAt || 0) >= throttleMs) {
      state.lastFlattenAt = now;
      state.flattenAttempts += 1;
      log(`${decision}: flattening ${positions.size} position(s), attempt ${state.flattenAttempts}, equity=$${equity.toFixed(2)}`);
      const flat = await flatten(state, positions);
      log(`${decision}: flat=${flat}`);
      if (flat) state.flattenAttempts = 0;
    }
    saveState(state);
    heartbeat(state, { equity, decision, positions: positions.size });
    return;
  }

  // Crypto spreads trade around the clock; enter as early as possible.
  if (now < PARAMS.cryptoEntryDeadline) {
    for (const def of CRYPTO_BOOK) {
      try { await openSpread(state, def, positions); }
      catch (err) { log(`${def.id} error: ${err.message}`); }
    }
  }

  // US spreads only inside the regular session entry window.
  if (now < PARAMS.usEntryDeadline && usEntryOpen(now)) {
    for (const def of US_BOOK) {
      try { await openSpread(state, def, positions); }
      catch (err) { log(`${def.id} error: ${err.message}`); }
    }
  }

  // Gate insurance: projected fills (incl. future closing legs) < 14.
  if (!state.insuranceDone && now >= PARAMS.insuranceFrom && now < PARAMS.usEntryDeadline && usEntryOpen(now)) {
    const projected = projectedFills(state.fills, positions.size);
    if (projected >= 14) {
      state.insuranceDone = true;
      log(`gate insurance not needed: fills=${state.fills} openLegs=${positions.size} projected=${projected}`);
    } else {
      log(`gate insurance: projected=${projected} < 14, adding extra spreads`);
      const extra = [
        { id: 'ins-spy-put', venue: 'us', underlying: 'SPY', type: 'P', width: 5, qty: '1' },
        { id: 'ins-qqq-call', venue: 'us', underlying: 'QQQ', type: 'C', width: 5, qty: '1' },
      ];
      for (const def of extra) {
        // Start closer to the money so the legs are liquid.
        const st = state.spreads[def.id] || (state.spreads[def.id] = { stage: 'new', attempts: 0, shortFails: 0, lastAttemptAt: 0, ladder: 2 });
        try { await openSpread(state, def, positions); }
        catch (err) { log(`${def.id} error: ${err.message}`); }
      }
      if (extra.every((d) => state.spreads[d.id]?.stage === 'open' || state.spreads[d.id]?.stage === 'failed')) {
        state.insuranceDone = true;
      }
    }
    saveState(state);
  }

  saveState(state);
  heartbeat(state, { equity, decision, positions: positions.size });
}

async function main() {
  if (!/^[0-9a-f]{8}$/i.test(process.env.RACE_COMMIT8 || '')) {
    throw new Error('RACE_COMMIT8 must be 8 hex chars');
  }
  if (!DRY && !process.env.CT_API_KEY) throw new Error('CT_API_KEY required');
  const state = loadState();
  log(`Quiet Theta Ledger starting dry=${DRY} commit8=${process.env.RACE_COMMIT8} seq=${state.seq} fills=${state.fills}`);
  heartbeat(state, { decision: 'start' });
  for (;;) {
    try { await tick(state); } catch (err) { log(`tick error: ${err.message}`); heartbeat(state, { error: err.message }); }
    if (process.env.ONCE === '1') break;
    // An hour past the deadline the window is locked; stop retrying.
    if (Date.now() > PARAMS.raceEnd + 3600_000) { log('race over, exiting'); break; }
    await new Promise((r) => setTimeout(r, PARAMS.tickMs));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
