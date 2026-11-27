# Clean Tide

A paper-trading bot for the Pump.fun Sharpe Sprint. It buys only launches whose
opening tape already shows other wallets buying, and gets out fast. The score is
hourly Sharpe, not PnL, so the bot is built for steady small wins and tiny
drawdowns, not moonshots.

[![make.fun](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/dankurniaone/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/rank.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/dankurniaone/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/reward.svg)](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

Entry for [Pump.fun Sharpe Sprint — Cleanest Paper Bot Wins](https://make.fun/competitions/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) on make.fun.

## How it trades

- **Entries.** A coin becomes a buy 1 to 40 slots after its CreateEvent, only when
  the tape already shows at least 2 trades from at least 1 other wallet, the
  creator's own buys total at most 0.5 SOL, the price is still within 25% of its
  create price, real reserves sit between 0.5 and 40 SOL, and the tape is still
  buying (last trade a buy, net flow positive). One entry per coin, at most 4 new
  entries per batch, at most 5 open positions.
- **Size.** Each buy aims for 0.08 SOL, capped at 1% of the curve's real SOL
  reserve, which is what binds in practice.
- **Exits.** Every position is sold whole on the first of: take profit +50%,
  stop loss -10%, a trailing stop that arms at +10% and exits on a 15% give-back
  from the best value, a 30-slot clock, the creator selling, or one big sell on
  the curve.
- **Guardrail pacer.** The run needs round trips on at least 20 distinct mints.
  When the bot's own coins lag 25, it opens tiny 0.01 SOL probe round trips on
  liquid curves (at most one per 1500 slots, 10 in total) and sells each as soon
  as the buy lands.

## Local results

Backtested on the kit's dev window with the local replay engine (the same market
model the grader uses). Numbers are from the offline sim, not the graded run.

| | net PnL | fills | coins | trips | win rate | max drawdown | hourly Sharpe* |
|---|---:|---:|---:|---:|---:|---:|---:|
| Clean Tide (final) | -0.024 SOL | 202 | 100 | 101 | 16.8% | 0.42% | -0.10 |
| House momentum pilot | -9.387 SOL | 410 | 48 | 80 | 6.3% | 95.0% | n/a |
| House reversion pilot | -4.016 SOL | 2316 | 198 | 424 | 26.2% | 48.9% | n/a |
| House sniper pilot | -0.490 SOL | 847 | 353 | n/a | n/a | 5.3% | n/a |

\* Hourly Sharpe here is a local proxy: mean over standard deviation of hourly
returns, trip PnL bucketed by close slot. The graded score is the house scorer's
hourly Sharpe on the 6-hour final window.

The dev window is a hard one: every house pilot loses on it, and so does this
bot, just by far the least, with the smallest drawdown. The edge it keeps is
selectivity: the creator-buy filter alone cut a sibling sniper's losses by an
order of magnitude, and the trailing stop lets the rare runner pay for the
round-trip fees.

## Layout

- `main.ts`: entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts`: the strategy (entry filter, exits, guardrail pacer).
- `vendor/makefun-bot.ts`: the kit SDK shim, copied byte for byte as the kit
  instructs.
- `STRATEGY.md`: the reasoning behind the parameters.

## License

MIT. See `LICENSE`.
