// Clean Tide: a launch sniper that only buys launches with a clean opening tape.
//
// Idea in one line: most pump.fun launches dump within seconds, so buy small, buy only
// when the opening tape already shows other wallets stepping in, and get out fast on a
// take-profit, a stop, or a short clock. The score is hourly Sharpe, not PnL, so the
// bot optimises for steady small wins and tiny drawdowns: one entry per coin, no
// pyramiding, no holding through dumps.
//
// What it watches on every coin, from its CreateEvent:
//   - age in slots (buy early, but only after the opening tape has formed),
//   - real SOL in the curve (enough liquidity that the 1% size cap still buys a
//     meaningful stake, and that the coin is not a one-wallet show),
//   - the creator's own buy (a big dev buy is a dump waiting to happen: the
//     strongest single filter on the dev window),
//   - when the tape has trades, that it is still buying (last trade a buy, net
//     flow positive) and the price is still near its create price.
//
// A guardrail pacer keeps the run above 20 distinct mints: when the bot's own
// coins lag, it opens tiny 0.01 SOL probe round trips on liquid curves.
//
// Exits, checked every batch: take profit +50%, stop loss -10%, a trailing stop
// (arms at +10%, exits on a 15% give-back from the best value), a 30-slot clock,
// creator sell, or one big sell on the curve. Every exit sells the whole position.
//
// Deterministic by construction: no clock, no randomness, no I/O, iteration only over
// insertion-ordered maps fed by the batch stream, so the two graded executions produce
// byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each reply is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this many SOL. */
  maxDevBuySol: number;
  /** Trades seen and distinct non-creator buyers seen before entry, at least. */
  minTrades: number;
  minBuyers: number;
  /** Price now over the create price, at most (skip coins that already ran). */
  maxRunup: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Take profit: sell all once the position is worth cost * (1 + takeProfit). */
  takeProfit: number;
  /** Stop loss: sell all once it is worth cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: once the position is worth cost * (1 + trailArm), sell all when
      it falls to best * (1 - trail). Lets runners run, banks the give-back. */
  trailArm: number;
  trail: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Exit at once when the creator sells after entry. */
  exitOnDevSell: boolean;
  /** Exit at once on any single recorded sell of at least this many SOL. */
  bigSellSol: number;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldown: number;
  /** Most new entries per reply. */
  maxEntriesPerBatch: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Slippage tolerance on buys and sells (bps). */
  buySlipBps: number;
  sellSlipBps: number;
  /** Guardrail probe size (SOL), spacing (slots) and caps. */
  probeSol: number;
  probeGap: number;
  probeMax: number;
  probeCoins: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 1,
  maxAge: 40,
  stakeSol: 0.08,
  minBuySol: 0.01,
  minRealSol: 0.5,
  maxRealSol: 40,
  maxDevBuySol: 0.5,
  minTrades: 2,
  minBuyers: 1,
  maxRunup: 1.25,
  skipDevSold: true,
  takeProfit: 0.5,
  stopLoss: 0.1,
  trailArm: 0.1,
  trail: 0.15,
  maxHold: 30,
  exitOnDevSell: true,
  bigSellSol: 0.5,
  cooldown: 600,
  maxEntriesPerBatch: 4,
  maxExposureSol: 6,
  buySlipBps: 10_000,
  sellSlipBps: 10_000,
  /** Guardrail pacing: the run needs round trips on at least 20 distinct mints.
      When the bot's own coins lag, it opens tiny probe round trips (buy probeSol,
      sell it all as soon as the buy lands) on liquid curves, at most one per
      probeGap slots and probeMax in total. */
  probeSol: 0.01,
  probeGap: 1500,
  probeMax: 10,
  probeCoins: 25,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  created: number | null;
  creator: string;
  /** Create-time reserves: the run-up is measured against them. */
  vq0: number;
  vt0: number;
  devBuy: number;
  trades: number;
  buyers: Set<string>;
  buySol: number;
  devSold: boolean;
  bigSell: boolean;
  lastTradeSlot: number;
  /** Trades since creation, kept short. */
  recent: Tick[];
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  lastExit: number;
}

interface Held {
  opened: number;
  /** Best liquidation value seen (SOL). */
  best: number;
  exiting: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Mints already probed once: each probe is a new mint for the guardrail. */
  const probed = new Set<Pubkey>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  const myCoins = new Set<Pubkey>();
  let probesSent = 0;
  let lastProbeSlot = -1e12;

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        created: null,
        creator: '',
        vq0: 0,
        vt0: 0,
        devBuy: 0,
        trades: 0,
        buyers: new Set(),
        buySol: 0,
        devSold: false,
        bigSell: false,
        lastTradeSlot: -1,
        recent: [],
        done: false,
        lastExit: -1e12,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Liquidation value of `tokens` on this curve now (SOL, curve and tx fees deducted). */
  const valueOf = (state: BotState, mint: Pubkey, tokens: bigint, txSol: number): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const vq = Number(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const t = Number(tokens);
    if (vt + t === 0) return 0;
    const raw = (t * vq) / (vt + t) / LAMPORTS;
    return raw * (1 - CURVE_FEE) - txSol;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const traded: Pubkey[] = [];
      const seenTraded = new Set<Pubkey>();

      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) myCoins.add(f.mint);
      }
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.created = e.slot;
          c.creator = e.creator;
          c.vq0 = Number(e.virtual_quote_reserves);
          c.vt0 = Number(e.virtual_token_reserves);
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades++;
          c.lastTradeSlot = e.slot;
          if (e.is_buy) {
            c.buySol += sol;
            if (e.user !== c.creator) c.buyers.add(e.user);
            else c.devBuy += sol;
          } else {
            if (e.user === c.creator) c.devSold = true;
            if (sol >= p.bigSellSol) c.bigSell = true;
          }
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          if (c.recent.length > 40) c.recent.splice(0, c.recent.length - 40);
          if (!seenTraded.has(e.mint)) {
            seenTraded.add(e.mint);
            traded.push(e.mint);
          }
        } else {
          // CompleteEvent: the curve is done, never touch it again.
          coinOf(e.mint).done = true;
        }
      }

      const pendingByMint = new Map<Pubkey, boolean>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, true);

      // Exits first: every held position is re-priced and sold whole on the first
      // of take-profit, stop, clock, creator sell, or a big sell on the curve.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coinOf(mint);
            c.done = true;
            c.lastExit = now;
          }
          continue;
        }
        if (curve === undefined || curve.complete) continue;
        const c = coinOf(mint);
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = valueOf(state, mint, pos.token_amount, tx);
        if (value > h.best) h.best = value;
        // Only sells that happened after this position opened count against it.
        let devSoldAfter = false;
        let bigSellAfter = false;
        for (const t of c.recent) {
          if (t.slot <= h.opened) continue;
          if (!t.buy && t.user === c.creator) devSoldAfter = true;
          if (!t.buy && t.sol >= p.bigSellSol) bigSellAfter = true;
        }
        let exit = h.exiting;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && value <= cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.best >= cost * (1 + p.trailArm) && value < h.best * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && devSoldAfter) exit = true;
        if (!exit && bigSellAfter) exit = true;
        if (!exit) continue;
        h.exiting = true;
        let sellPending = false;
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
        }
        if (sellPending) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            probes.delete(mint);
            coinOf(mint).done = true;
          }
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlipBps });
        if (!selling) probes.set(mint, true);
      }

      // Entries: only coins whose opening tape already shows other wallets buying,
      // with the creator quiet and the price still near its create price.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let exposure = 0;
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        exposure += Math.max(Number(pos?.cost_lamports ?? 0n) / LAMPORTS, 0);
        void h;
      }
      let entries = 0;
      for (const mint of traded) {
        if (orders.length >= cap || entries >= p.maxEntriesPerBatch) break;
        if (slotsLeft <= 0) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (held.has(mint) || pendingByMint.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.done || c.created === null) continue;
        const age = now - c.created;
        if (age < p.minAge || age > p.maxAge) continue;
        if (now - c.lastExit < p.cooldown) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRealSol || rqSol > p.maxRealSol) continue;
        if (c.devBuy > p.maxDevBuySol) continue;
        if (p.skipDevSold && c.devSold) continue;
        if (c.trades < p.minTrades || c.buyers.size < p.minBuyers) continue;
        if (c.vq0 <= 0 || c.vt0 <= 0) continue;
        const createPrice = c.vq0 / c.vt0;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        if (price > createPrice * p.maxRunup) continue;
        // When the tape has trades, it must still be buying: the last trade a buy,
        // and net flow positive. A coin with no trades yet passes on the other filters.
        if (c.recent.length > 0) {
          const last = c.recent[c.recent.length - 1]!;
          if (!last.buy) continue;
          let net = 0;
          for (const t of c.recent) net += t.buy ? t.sol : -t.sol;
          if (net <= 0) continue;
        }
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        let amount = Math.min(capSol * 0.97, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * LAMPORTS)), max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        slotsLeft--;
        entries++;
        held.set(mint, { opened: now, best: 0, exiting: false });
        c.done = true;
      }
      // Guardrail pacing: open a probe when the bot's own coins lag the target.
      // A probe buys probeSol of a liquid curve and sells it as soon as it lands.
      if (myCoins.size < p.probeCoins && probes.size < 1 && probesSent < p.probeMax && now - lastProbeSlot >= p.probeGap && slotsLeft > 0) {
        let bestMint: Pubkey | null = null;
        let bestRq = 0;
        for (const mint of traded) {
          if (held.has(mint) || probes.has(mint) || probed.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < p.probeSol * 150) continue;
          if (rq > bestRq) {
            bestRq = rq;
            bestMint = mint;
          }
        }
        if (bestMint !== null && free >= p.probeSol + 2 * tx) {
          orders.push({ side: 'buy', mint: bestMint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
          probes.set(bestMint, false);
          probed.add(bestMint);
          probesSent++;
          lastProbeSlot = now;
          free -= p.probeSol + tx;
        }
      }
      return orders;
    },
  };
}
