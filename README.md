# btc-ledger-bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Ezreal23/btc-ledger-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/Ezreal23/btc-ledger-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A make.fun entry for [BTC Ledger: Trade 3 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4): a Node 22 program (standard library only) that trades ETH, SOL and RAY against BTC on 15-minute candles. It is long-only on confirmed uptrends and otherwise sits in BTC, with a trailing stop under each position — because the score is final BTC × (1 − worst drawdown), cutting losers matters as much as riding winners.

## How it works

- **Entry**: fast EMA (6 steps) above slow EMA (24 steps) by ≥ 0.5%, close above the slow EMA, fast EMA rising, 4-step return positive, 8-step cooldown after an exit. Size 40% of total holdings, at most 75% invested.
- **Exit**: sell 100% when the close falls 6% below the higher of the entry price and the highest close since entry (trailing stop). No exit on the EMA cross — tested, it only whipsaws.
- **Portfolio**: the bot simulates its own BTC balance and positions exactly (fills at the next candle's open, 0.3% fee, integer math), so sizing uses true total holdings.

`STRATEGY.md` has the full reasoning, parameters, and practice-window results.

## Practice-window results

Local replay with the exact ledger rules, practice window 1–4 Dec 2026 (288 steps):

| | Score | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| This bot | **1.0541** | 1.0748 | 1.93% | 3 |
| Kit momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |
| Hold (no trades) | 1.0000 | 1.0000 | 0% | 0 |

## Run it

```sh
node main.ts
```

It reads one JSON candle per line on stdin and writes exactly one JSON decision per line on stdout (`{"action":"hold"}`, `{"action":"buy","pct":N}`, `{"action":"sell","pct":N}`), then exits at end of input. No network, no randomness, no clock — the same input always gives the same decisions.

## License

MIT — see `LICENSE`.
