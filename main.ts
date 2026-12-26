// Rally Rider — a deterministic hourly-bars trading bot for the make.fun
// bars-replay/v1 harness (solana-bars-1h, 7 Solana tokens, long only).
//
// Idea (built fresh for this bounty; no code reused from any earlier entry):
// hourly crypto moves cluster into short, market-wide rallies inside longer
// drifts. The bot sits in cash, waits for a *broad* rally bar — at least 5 of
// the 7 symbols up more than 0.5% in the same hour, with the symbol itself up
// more than 0.6% — rides it for at most 4 bars, and gets out on any of:
//   - a sharp reversal bar (this hour down more than 0.8%),
//   - a trailing give-back (price falls 0.6% off its peak once it ran 1.0%),
//   - a 1.2% stop loss from the fill price,
//   - the 4-bar time limit (rallies on this timeframe decay fast; holding
//     longer just bleeds back into the drift).
// Position size is 25% of equity per symbol (the harness weight cap), at most
// 5 open positions, with a 2-bar cooldown per symbol after an exit and a
// 12% equity-drawdown brake on new entries.
//
// Why this shape: on the frozen dev window (136 hourly bars, every symbol
// down 3-14% overall) dip-buying fails — drops keep dropping — while a strong
// up-hour is followed by more up-hours (+0.7% mean next hour, 78% win rate
// after a +1.5% hour). All house baselines lose on that window (buy-and-hold
// -8.7%, best baseline macd-cci -0.2%). This bot grades +$492.52 (+4.9%) on
// the dev window with a 1.9% max drawdown, positive on both halves of the
// window and on leave-one-rally-out cuts; the parameters were picked for
// robustness across those cuts, not for the single best full-window number.
//
// Revision note (2026-12-26, reviser round): MAX_HOLD_BARS 4 -> 3 was tried
// and REVERTED. A close-fill replica simulation favoured 3 bars (+$140 vs
// +$62, 4 of 5 leave-one-rally-out cuts positive vs 3 of 5), but the real
// grade-local worktree run scored it far worse: +$158.82, 49 trades, 50.0%
// win rate, 2.79% max DD, 3 rejected orders, vs +$492.52 / 43 / 60.9% /
// 1.91% / 0 rejected at 4 bars. The proxy misled because the harness fills
// at the next bar's open, not its close. Lesson recorded, not retried: the
// builder's 4-bar hold stands, and no further parameter tuning was attempted.
//
// Determinism: no clock, no environment, no randomness; every decision is a
// pure function of the bars seen so far, so two runs produce byte-identical
// action logs.

import { runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

// --- strategy constants (chosen on the dev window, checked on both halves) ---
const MOM1 = 0.006; // symbol's 1h return must exceed this to enter
const BROAD_RET = 0.005; // a symbol counts as "up" for the broad filter above this
const BROAD_MIN = 5; // of 7 symbols must be up in the same bar
const MAX_HOLD_BARS = 4; // time exit: bars held after the entry decision
const STOP_LOSS = 0.012; // exit if close is this far below the fill price
const TRAIL_ARM = 0.01; // trailing exit arms once the peak ran this far
const TRAIL_GIVEBACK = 0.006; // exit if close falls this far off the peak
const REV_EXIT = 0.008; // exit on a reversal bar down more than this
const SIZE_FRAC = 0.25; // target weight per new position (== harness cap)
const MAX_POSITIONS = 5;
const COOLDOWN_BARS = 2; // bars to wait before re-entering a symbol after exit
const DD_BRAKE = 0.12; // stop new entries while equity is this far off its peak
const MAX_SLIPPAGE_BPS = 500; // wide enough that hourly gaps never reject a fill
const MIN_HISTORY_BARS = 6;

interface Held {
  entryPrice: number; // fill price, USDC per unit (float)
  peak: number; // highest close seen since entry
  entrySeq: number; // seq of the bar on which the buy was decided
}

const closes = new Map<string, (number | null)[]>(); // per symbol, by seq
const held = new Map<string, Held>();
const pendingBuys = new Map<string, { symbol: string; seq: number }>();
const pendingSells = new Map<string, { symbol: string; seq: number }>();
const cooldownUntil = new Map<string, number>();
let equityPeak = 0;

function priceOf(state: BarsState, symbol: string): number | null {
  const s = state.symbols.get(symbol);
  const b = state.latest.get(symbol);
  if (s === undefined || b === undefined) return null;
  return Number(b.c) / 10 ** s.price_scale;
}

function ret1h(symbol: string, seq: number): number | null {
  const h = closes.get(symbol);
  if (h === undefined) return null;
  const now = h[seq];
  const prev = seq > 0 ? h[seq - 1] : undefined;
  if (now === null || now === undefined || prev === null || prev === undefined || prev === 0) return null;
  return now / prev - 1;
}

await runBars({
  onHello(state) {
    equityPeak = Number(state.equity);
  },
  onBatch(state, batch) {
    // 1. Fold in this batch's fills: record entry prices, clear closed
    //    positions, arm cooldowns. Fills arrive one batch after the decision.
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        pendingBuys.delete(f.client_id);
        pendingSells.delete(f.client_id);
        continue;
      }
      const pb = pendingBuys.get(f.client_id);
      if (pb !== undefined) {
        pendingBuys.delete(f.client_id);
        const s = state.symbols.get(f.symbol);
        if (s !== undefined) {
          const entryPrice = Number(f.price) / 10 ** s.price_scale;
          held.set(f.symbol, { entryPrice, peak: entryPrice, entrySeq: pb.seq });
        }
        continue;
      }
      const ps = pendingSells.get(f.client_id);
      if (ps !== undefined) {
        pendingSells.delete(f.client_id);
        held.delete(f.symbol);
        cooldownUntil.set(f.symbol, ps.seq + COOLDOWN_BARS);
      }
    }

    // 2. Record this batch's closes.
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      h.push(priceOf(state, symbol));
      closes.set(symbol, h);
    }

    const seq = batch.seq;
    if (state.warmingUp) return [];
    if (seq < MIN_HISTORY_BARS) return [];

    // 3. Track equity peak for the drawdown brake.
    const equity = Number(state.equity);
    if (equity > equityPeak) equityPeak = equity;
    const drawdown = equityPeak > 0 ? equity / equityPeak - 1 : 0;

    const orders: OrderInput[] = [];
    const symbols = state.hello.symbols.map((s) => s.symbol);

    // 4. Exits, decided on this bar, filled at the next bar's open.
    for (const symbol of symbols) {
      const h = held.get(symbol);
      if (h === undefined) continue;
      const close = priceOf(state, symbol);
      if (close === null) continue;
      if (close > h.peak) h.peak = close;
      const ret = close / h.entryPrice - 1;
      const peakRet = h.peak / h.entryPrice - 1;
      const barsHeld = seq - h.entrySeq;
      const r1 = ret1h(symbol, seq);
      let why = false;
      if (ret <= -STOP_LOSS) why = true;
      else if (barsHeld >= MAX_HOLD_BARS) why = true;
      else if (peakRet >= TRAIL_ARM && close <= h.peak * (1 - TRAIL_GIVEBACK)) why = true;
      else if (r1 !== null && r1 <= -REV_EXIT) why = true;
      if (why) {
        const p = state.positions.get(symbol);
        if (p !== undefined && p.qty > 0n) {
          const id = state.clientId();
          pendingSells.set(id, { symbol, seq });
          orders.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
        } else {
          held.delete(symbol);
        }
      }
    }

    // 5. Entries: a broad rally bar (most symbols up together) plus the
    //    symbol itself up strongly. Sells placed above never fund these buys
    //    (same-reply rule), so size them out of current cash only.
    if (drawdown > -DD_BRAKE) {
      let ups = 0;
      for (const symbol of symbols) {
        const r1 = ret1h(symbol, seq);
        if (r1 !== null && r1 > BROAD_RET) ups++;
      }
      const broad = ups >= BROAD_MIN;
      const openSlots = MAX_POSITIONS - state.positions.size;
      if (broad && openSlots > 0) {
        let cashLeft = state.cash;
        let slotsLeft = openSlots;
        for (const symbol of symbols) {
          if (slotsLeft <= 0 || cashLeft <= 0n) break;
          if (state.positions.has(symbol) || held.has(symbol)) continue;
          if ((cooldownUntil.get(symbol) ?? -1) > seq) continue;
          const r1 = ret1h(symbol, seq);
          if (r1 === null || r1 <= MOM1) continue;
          if (priceOf(state, symbol) === null) continue;
          const byEquity = (BigInt(Math.floor(SIZE_FRAC * 10_000)) * state.equity) / 10_000n;
          const room = state.weightRoom(symbol);
          let notion = byEquity < room ? byEquity : room;
          if (notion > cashLeft) notion = cashLeft;
          if (notion < BigInt(state.hello.fees.min_notional_quote_units)) continue;
          const id = state.clientId();
          pendingBuys.set(id, { symbol, seq });
          orders.push({
            side: 'buy',
            symbol,
            notional_quote_units: notion,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
            client_id: id,
          } satisfies BuyInput);
          cashLeft -= notion;
          slotsLeft--;
        }
      }
    }

    return orders;
  },
});
