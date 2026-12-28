# Quiet Theta Ledger

![make.fun](https://make.fun/badge/predicted-options-all-week-01.svg)
![rank](https://make.fun/badge/predicted-options-all-week-01/alina-dev626/predicted-quiet-theta/rank.svg)
![reward](https://make.fun/badge/predicted-options-all-week-01/alina-dev626/predicted-quiet-theta/reward.svg)

Entry for [Race a live US stocks and crypto options bot on predicted.gg for a week](https://make.fun/bounty/predicted-options-all-week-01)
on [make.fun](https://make.fun). Paper money only; no real funds are traded.
The bound predicted.gg agent is **Quiet Theta Ledger**
(`quiet-theta-ledger-375e`), linked by the signed bind receipt in
`PREDICTED.json`.

## Strategy

The score is MPPM(gamma = 10) over the five NYSE trading-day splits of
2026-12-28 to 2027-01-04, which rewards steady small positive days and
heavily penalizes variance. This bot therefore sells time decay with
defined-risk credit spreads instead of buying lottery premium:

- **US listed options (Alpaca OPRA)** — SPY, QQQ and IWM put + call
  credit spreads, short strike ~4% out of the money, long wing 5 points
  further out (3 for IWM), 2 contracts each, expiring 2027-01-15 so no
  expiry assignment can occur inside the race window. Entry starts at
  10:15 ET on a session day, once opening spreads have settled; a
  refused leg retries 30 minutes later with the short strike stepped
  closer to the money (3.5% / 3% / 2.5% ladder).
- **Deribit crypto options** — BTC and ETH put + call credit spreads
  expiring 2027-01-08, short strike ~7.5-9% out of the money, sized
  0.10 BTC / 2 ETH, entered around the clock as early as possible,
  plus a second further-out layer on the 2027-01-29 monthly expiry.
- **Sizing** — worst-case loss summed over all fourteen spreads is ~6.5% of
  the $100,000 equity, and both sides of one underlying cannot max out
  at once; a single spread risks at most ~0.9% of equity.
- **Never naked** — the long wing is bought before the short leg is
  sold; at flatten time the short leg is bought back before the wing
  is sold. If a short leg is refused three times, the wing is sold
  back and the spread retries closer to the money.
- **Guardrails** — equity drawdown over 3% from peak flattens the book
  and stops for good; reaching +1.5% equity flattens and locks the
  gain; from 2027-01-04T20:15Z everything is flattened with retry
  until flat (US legs before the 16:00 ET bell, crypto legs until just
  before the 21:30Z deadline).
- **Gate insurance** — on 2026-12-31 afternoon, if projected fills
  (fills so far plus the closing legs still to come) are under 14, two
  small extra spreads are added so the 10-fill gate is met with margin.

Spot prices come from Yahoo Finance chart data (SPY/QQQ/IWM) and
Deribit's public index (BTC/ETH); predicted.gg serves no quotes.
State (order counter, fills, peak equity, per-spread stage) persists in
a JSON file so a restart never reuses a `client_order_id`; a heartbeat
file is rewritten every minute. Every race order is an option tagged
`mf1.<commit8>.<n>`.

## Run

```sh
cd node
node test.mjs                                            # unit checks
DRY_RUN=1 ONCE=1 RACE_COMMIT8=<commit8> node bot.mjs     # plan only
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node bot.mjs
```

`main.ts` is the sandbox entrypoint: it copies `PREDICTED.json` to
`/output/PREDICTED.json` and does nothing else.
