// Clean Tide: a launch sniper for the pump.fun Sharpe sprint.
// Buys only launches whose opening tape already shows other wallets buying, sells fast
// on take-profit, stop, clock, creator sell or a big sell. See STRATEGY.md.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({ onBatch: createStrategy(DEFAULT_PARAMS).onBatch });
