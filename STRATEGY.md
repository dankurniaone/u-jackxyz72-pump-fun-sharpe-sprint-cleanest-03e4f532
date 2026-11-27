# Clean Tide: why it trades the way it does

## The scoring reality

Places go by hourly Sharpe on a 6-hour forward window, and a prize needs net PnL
above zero after fees. Fees are the whole game: each round trip pays 1.25% of
stake in curve fees plus 105,000 lamports in tx fees per order. On a 0.08 SOL
stake that is about 2.8% per round trip, so a trade has to earn more than that
just to break even. Chasing every launch loses slowly; holding for moonshots
loses fast when the dump comes. The bot is built to lose the least while it
waits for the few runners.

## What the dev window taught

Backtested on the kit's 24-hour dev window (1,222 sampled launches) with the
local replay engine, alongside the three house pilots:

- The momentum pilot (-9.39 SOL, 95% drawdown) chases runs and rides them down.
- The reversion pilot (-4.02 SOL) buys dips that keep dipping.
- The sniper pilot (-0.49 SOL) is closest to breakeven: tiny stakes, fast exits.
- A sibling sniper ("Low Tide", buy 2-15 slots after creation, exit +50%/-20%)
  lost only -0.054 SOL over 147 round trips.

Two filters mattered most. First, the creator's own buy: coins where the
creator bought more than 0.5 SOL in the opening tape dump far more often, and
capping it there cut losses by more than half. Second, the run-up: buying a
coin that already ran more than 25% above its create price is chasing, and the
losses grow fast past that line (run-up 1.4-1.6 lost 0.14-0.31 SOL in the same
sweep where 1.25 lost 0.017).

## Parameters, and why

- **Age 1-40 slots.** Old enough for the opening tape to form, young enough
  that the move is still ahead. Wider than 40 slots the tape goes stale and
  losses grow; narrower than 20 the bot sees too few coins for the guardrail.
- **Run-up at most 1.25x create price.** The sharp edge of the grid: 1.2 and
  1.3 are both clearly worse on this window, so 1.25 is kept and not pushed.
- **Real reserves 0.5-40 SOL.** Below 0.5 the 1% size cap buys dust that the
  tx fee eats; above 40 the coin is usually mid-dump already.
- **Take profit +50%, stop -10%, trailing stop 15% armed at +10%.** The fixed
  take-profit almost never binds; the trailing stop does the work, letting a
  runner pay for a dozen fee-eaten flats. The 30-slot clock cuts the slow bleed.
- **Creator sell / big sell exit.** The creator selling after entry is the most
  reliable dump signal in the tape. One sell of 0.5 SOL or more ends the trade.
- **Probe pacer.** The run needs 20 distinct mints, and the strict entry
  filter only finds about 17 in a 6-hour window on its own. Ten 0.01 SOL
  probes on liquid curves close that gap for roughly 0.006 SOL in fees.

## What it does not do

No pyramiding, no holding through dumps, no buying a coin twice, no leverage,
no shorts, no clock, no randomness, no network. Every decision is a pure
function of the batches the harness sends, so the two graded executions produce
identical action logs.
