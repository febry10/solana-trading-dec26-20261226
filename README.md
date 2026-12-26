[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/febry10/solana-trading-dec26-20261226/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/febry10/solana-trading-dec26-20261226/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

# Rally Rider — Hourly Solana Trading Bot

A deterministic TypeScript trading bot for the make.fun
[Hourly Solana Trading Bot Sprint (Dec 26)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
(`bars-replay/v1`, 7 Solana tokens, hourly bars, long only, $10,000 USDC).

## Strategy

Hourly crypto moves cluster into short, market-wide rallies inside longer
drifts. The bot sits in cash and waits for a **broad rally bar** — at least 5
of the 7 symbols up more than 0.5% in the same hour, with the symbol itself up
more than 0.6% — rides it for at most 4 bars, and exits on any of:

- a sharp reversal bar (this hour down more than 0.8%),
- a trailing give-back (price falls 0.6% off its peak once it ran 1.0%),
- a 1.2% stop loss from the fill price,
- the 4-bar time limit.

Position size is 25% of equity per symbol (the harness weight cap), at most 5
open positions, with a 2-bar cooldown per symbol after an exit and a 12%
equity-drawdown brake on new entries. Fully deterministic: no clock, no
environment, no randomness — two runs produce byte-identical action logs.

## Why this shape

On the frozen dev window (136 hourly bars, every symbol down 3–14% overall)
dip-buying fails — drops keep dropping — while a strong up-hour is followed by
more up-hours (+0.7% mean next hour, 78% win rate after a +1.5% hour). All
house baselines lose on that window (buy-and-hold −8.7%, best baseline
macd-cci −0.2%).

## Local results (kit `grade-local`, dev window)

| Metric | Value |
| --- | --- |
| Net PnL | **+$492.52** (+4.93%) |
| Trades | 43 |
| Win rate | 60.9% |
| Max drawdown | 1.91% |
| Sharpe (per bar) | 0.11 |
| 90% interval | +$199.96 … +$791.14 |
| Buy-and-hold baseline | −$869.34 |

That PnL would rank ~#5 on the live development leaderboard (top entry
+$704.85). The parameters were picked for robustness across split-half and
leave-one-rally-out cuts of the dev window, not for the single best
full-window number. The final window (28–31 Dec) is unseen; past-window
scores do not predict it.

## Layout

- `main.ts` — the bot (strategy + wire loop via the vendored SDK)
- `vendor/makefun-bars.ts` — the house `bars-replay/v1` SDK, byte-identical
  to the kit's `sdk/makefun-bars.ts`

## Grade locally

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

Requires Node 22.18+ (the grader runs Node 22.23.4; `main.ts` runs as-is via
type stripping, no install step).
