# STRATEGY.md — Trend Rider (BTC Ledger)

A long-only trend bot for ETH, SOL and RAY quoted in BTC. It starts with 1 BTC of
paper money and trades 15-minute candles. The score is **final BTC × (1 − worst
drawdown)**, so the bot is built to do two things at once: ride uptrends, and cut
losers fast. Everything below was chosen on the practice window (1–4 Dec 2026,
288 steps) and checked on its two halves separately, so the choices are plateaus,
not a single lucky peak.

## How it decides

One decision per candle line, for that line's asset only. It keeps, per asset:

- **EMA pair on the BTC-quoted closes**: fast span 6 steps (1.5 h), slow span 24
  steps (6 h). All comparisons use exact integer prices (BigInt) except the EMAs,
  which are float on the price level — deterministic on the same runtime.
- **Its own portfolio, simulated exactly**: BTC balance and positions, fills at the
  next candle's open, 0.3% fee, exact integer math, same rules as the replay. A
  pending order is applied when the asset's next line arrives (its open is the
  fill price); if the next line is later than one step, the order never filled
  and is dropped. This simulation is what sizing uses: a buy is a percent of true
  total holdings E (BTC balance + positions at latest closes).

**Enter** (only when it holds none of the asset):

1. Uptrend: fast EMA above slow EMA by at least **0.5%**, and the close above the
   slow EMA. The 0.5% margin is the single most valuable filter: on the practice
   window it kept the bot out of the worst choppy-half entry (first-half score
   0.991 with it, 0.977 without) while keeping the full-window gain.
2. Rising: fast EMA above its previous value, and the last 4-step return positive.
3. Cooldown: after an exit, wait 8 steps (2 h) before re-entering the same asset,
   unless the fast EMA is more than 2% above the slow (a strong trend overrides).
4. Size: **40% of total holdings**, never letting total invested exceed **75%** —
   at least a quarter stays in BTC as a drawdown cushion. A buy smaller than 20%
   of holdings is skipped (it would be an invalid order), and a buy is sized down
   if the free BTC balance cannot cover it.

**Exit** (only when it holds the asset): sell 100% when the close falls below a
**trailing stop, 6% under the higher of the entry price and the highest close
since entry**. Nothing else exits a position — deliberately. Exiting on the EMA
cross (fast below slow) was tested and rejected: on the practice window it
whipsawed the bot into 38 trades, a 6.4% drawdown and a score of 0.94; exiting
on the trailing stop alone gave 3 trades, a 1.9% drawdown and a score of 1.054.

**End of window**: no new trades from step 287 on (an order decided on the last
step can never fill). Positions left open are liquidated by the replay at their
latest close, as the rules provide.

## What it does not do

- No network, no clock, no randomness, no Date: the same candles always give the
  same decisions, so the two grading runs agree byte for byte.
- No shorting, no leverage, no pyramiding: one entry per asset per trend.
- No reading of anything outside the candle lines it is sent.

## Practice-window results (local replay, exact ledger rules)

| Variant | Full window (288 steps) | First half | Second half | Trades |
|---|---|---|---|---|
| This bot (shipped) | score **1.0541**, final 1.0748 BTC, DD 1.93% | 0.9913 | 1.0357 | 3 |
| Same, no entry margin | 1.0405, final 1.0586, DD 1.71% | 0.9772 | 1.0429 | 2 |
| Same, exit on EMA cross | 0.9379, final 1.0020, DD 6.40% | — | — | 38 |
| Kit momentum baseline | 0.6209, final 0.7880, DD 21.20% | 0.9424 | 1.0112 | 440 |
| Hold (no trades) | 1.0000 (ineligible for prizes) | — | — | 0 |

The stop level (4–10%) never bound on the practice window — no position fell
that far from its peak — so 6% is chosen as the middle of a flat plateau, not a
fitted peak: it caps a failed entry at ~6% of the position (≈2.4% of holdings at
40% sizing). In a steady downtrend the entry filters keep the bot in BTC
(fast EMA stays below slow), so the worst case is a few stopped-out bounces,
each bounded by the stop and separated by the 8-step cooldown.

## Files

- `main.ts` — the whole bot, Node 22 TypeScript, standard library only. Run as
  `node main.ts`. An optional JSON config path may be passed as argv[2] for local
  tuning; with no argument the built-in defaults above apply.
- `STRATEGY.md` — this file.
- `README.md`, `LICENSE` (MIT).
