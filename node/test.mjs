// Unit checks for the pure strategy helpers. Run: node test.mjs
import assert from 'node:assert';
import {
  occSymbol, deribitSymbol, pickStrikes, spreadSymbols,
  guardrail, projectedFills, usEntryOpen, US_BOOK, CRYPTO_BOOK, PARAMS,
} from './bot.mjs';

// OCC symbol format: underlying + YYMMDD + C/P + strike*1000 padded to 8.
assert.equal(occSymbol('SPY', '270115', 'P', 711), 'SPY270115P00711000');
assert.equal(occSymbol('IWM', '270115', 'C', 279), 'IWM270115C00279000');
assert.equal(deribitSymbol('BTC', '8JAN27', 'P', 45000), 'BTC_USDC-8JAN27-45000-P');
assert.equal(deribitSymbol('ETH', '8JAN27', 'C', 1700), 'ETH_USDC-8JAN27-1700-C');

// US strikes: ~4% OTM at the spots seen at build time.
const spyPut = US_BOOK.find((d) => d.id === 'spy-put');
assert.deepEqual(pickStrikes(spyPut, 740.23, 0.04), { short: 711, wing: 706 });
const spyCall = US_BOOK.find((d) => d.id === 'spy-call');
assert.deepEqual(pickStrikes(spyCall, 740.23, 0.04), { short: 770, wing: 775 });
const iwmPut = US_BOOK.find((d) => d.id === 'iwm-put');
assert.deepEqual(pickStrikes(iwmPut, 268.07, 0.04), { short: 257, wing: 254 });

// Crypto strikes round to the listed grid.
const btcPut = CRYPTO_BOOK.find((d) => d.id === 'btc-put');
assert.deepEqual(pickStrikes(btcPut, 48662, 0), { short: 45000, wing: 42000 });
const btcCall = CRYPTO_BOOK.find((d) => d.id === 'btc-call');
assert.deepEqual(pickStrikes(btcCall, 48662, 0), { short: 53000, wing: 56000 });
const ethPut = CRYPTO_BOOK.find((d) => d.id === 'eth-put');
assert.deepEqual(pickStrikes(ethPut, 1562, 0), { short: 1450, wing: 1350 });
const ethCall = CRYPTO_BOOK.find((d) => d.id === 'eth-call');
assert.deepEqual(pickStrikes(ethCall, 1562, 0), { short: 1700, wing: 1800 });

// Symbols for a full spread.
assert.deepEqual(spreadSymbols(spyPut, { short: 711, wing: 706 }), {
  short: 'SPY270115P00711000', wing: 'SPY270115P00706000',
});

// Guardrails.
const t0 = Date.parse('2026-12-29T15:00:00Z');
assert.equal(guardrail({ now: t0, equity: 100_000, peakEquity: 100_000, stopped: false }), 'trade');
assert.equal(guardrail({ now: t0, equity: 96_900, peakEquity: 100_000, stopped: false }), 'flatten-stop');
assert.equal(guardrail({ now: t0, equity: 101_600, peakEquity: 101_600, stopped: false }), 'flatten-stop');
assert.equal(guardrail({ now: PARAMS.flattenFrom, equity: 100_100, peakEquity: 100_100, stopped: false }), 'flatten-end');

// Gate projection counts closing legs still to come.
assert.equal(projectedFills(12, 12), 24);
assert.equal(projectedFills(4, 4), 8);

// US entry window: Mon Dec 28 2026 10:15 ET = 15:15Z open; 09:00 ET shut;
// Sat Dec 26 shut; Jan 1 (holiday) shut.
assert.equal(usEntryOpen(Date.parse('2026-12-28T15:15:00Z')), true);
assert.equal(usEntryOpen(Date.parse('2026-12-28T14:00:00Z')), false);
assert.equal(usEntryOpen(Date.parse('2026-12-26T15:15:00Z')), false);
assert.equal(usEntryOpen(Date.parse('2027-01-01T15:15:00Z')), false);
assert.equal(usEntryOpen(Date.parse('2027-01-04T15:15:00Z')), true);

console.log('all tests passed');
