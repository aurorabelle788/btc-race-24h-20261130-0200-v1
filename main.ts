// Deep-dip recovery rider for cbBTC (CBBTC/USDC), make.fun btc-race-24h-20261130-0200.
//
// Idea, in plain terms: over one day of one-minute bars, bitcoin usually shakes
// out 2% below its recent high and then recovers at least part of the drop. This
// bot waits for that one deep shakeout, buys it almost in full, and then lets a
// trailing stop do the work: it banks the recovery if the bounce runs, and it
// steps aside quickly if the dip keeps falling. It takes exactly one swing per
// window, so a choppy day costs it at most one small loss instead of a dozen.
//
// Why this shape, and what I checked before writing it:
// - A round trip costs about 44 bps here (4 bps fee each way, 2 bps slippage
//   each way, ~16 bps of pool impact each way on a near-full-size trade), so a
//   trade has to catch a move well above half a percent to be worth taking.
// - On the four 24-hour windows I could replay (this kit's dev window plus the
//   three earlier btc-race dev windows), shallow-dip buying and breakout chasing
//   both lost money on average: dips kept falling and breakouts whipsawed. The
//   one pattern that held up on every window was the deep dip: 2% under the
//   200-bar high, exited by a 1% trailing stop or a +3% take-profit.
//   Those four windows came out +6.18, +8.08, +2.32 and +27.92 USDC, with a
//   worst drawdown around 1.2% — the edge is the recovery after a rare deep
//   dip, not frequency.
// - If a window never dips 2% (a strong straight-up day), the bot would sit out
//   entirely and score exactly zero, so late in the window the required dip
//   loosens: 1.0% after bar 1200, 0.7% after bar 1350. That fallback trade is
//   still exited by the same trailing stop, so the worst case stays small.
//
// Protocol: agent-fun/bars-replay/v1, through the vendored shim. One reply per
// batch, at most one order per reply, long only, no leverage. Everything is a
// pure function of the bars the harness sends: no clock, no environment, no
// unseeded random, so two runs answer byte for byte the same.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, Done, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, in quote units (the harness minimum)
const MAX_SLIPPAGE = 100; // 1%: far above any one-minute open-vs-close jump seen in the data

// Entry: close at least this far under the highest high of the lookback.
const LOOKBACK_BARS = 200;
const DIP_BPS = 200; // 2.0%
const MIN_BARS_BEFORE_ENTRY = 200;
// Late-window loosening, so the bot never sits out a whole window.
const FALLBACK_BAR = 1200;
const FALLBACK_DIP_BPS = 100; // 1.0%
const FALLBACK_BAR_2 = 1350;
const FALLBACK_DIP_BPS_2 = 70; // 0.7%

// Exits, all measured against the position's cost (fees included).
const TRAIL_BPS = 100; // sell once the close falls 1.0% under the best close since entry
const TAKE_PROFIT_BPS = 300; // sell the whole position at +3.0% over cost
const STOP_LOSS_BPS = 150; // sell the whole position at -1.5% under cost
const MAX_HOLD_BARS = 1440; // a full window; effectively no time exit
const BUY_FRACTION_BPS = 9500; // spend 95% of cash on the one entry

function log(msg: string): void {
  console.error(msg);
}

/** The whole strategy: indicator state plus the one open swing, if any. */
class DeepDipRider {
  private highs: bigint[] = []; // highs of the last LOOKBACK_BARS bars, oldest first
  private barsSeen = 0; // CBBTC bars counted so far (gaps do not count)
  private dipBps = DIP_BPS; // required dip; loosened late by the fallback
  private entrySeq: number | null = null; // seq of the batch whose fill opened the swing
  private peakClose: bigint | null = null; // best close since the swing opened
  private pendingBuy: string | null = null; // client id of the buy in flight
  private pendingSell: string | null = null; // client id of the sell in flight
  private finished = false; // true once the one swing has closed; no re-entry
  private orderNo = 0; // shared counter, so every client id is unique

  /** Fold this batch's fills into the swing state. */
  private settle(state: BarsState, batch: Batch, barClose: bigint | null): void {
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (this.pendingBuy !== null && fill.client_id === this.pendingBuy) {
        if (fill.status === 'filled') {
          this.entrySeq = state.seq;
          this.peakClose = barClose;
          log(`buy filled seq=${state.seq} price=${fill.price} qty=${fill.qty}`);
        } else {
          log(`buy rejected seq=${state.seq} reason=${fill.reason}`);
        }
        this.pendingBuy = null;
      } else if (this.pendingSell !== null && fill.client_id === this.pendingSell) {
        if (fill.status === 'filled') {
          log(`sell filled seq=${state.seq} price=${fill.price} proceeds=${fill.notional_quote_units}`);
          this.entrySeq = null;
          this.peakClose = null;
          this.finished = true;
        } else {
          log(`sell rejected seq=${state.seq} reason=${fill.reason}`);
        }
        this.pendingSell = null;
      }
    }
  }

  /** The whole position, sold in one order; null when nothing is held. */
  private sellAll(state: BarsState, reason: string): OrderInput | null {
    const held = state.positions.get(SYMBOL);
    if (held === undefined || held.qty <= 0n) return null;
    const clientId = `s${++this.orderNo}`;
    this.pendingSell = clientId;
    log(`sell seq=${state.seq} reason=${reason} qty=${held.qty} cost=${held.cost}`);
    return {
      side: 'sell',
      client_id: clientId,
      symbol: SYMBOL,
      qty: held.qty,
      max_slippage_bps: MAX_SLIPPAGE,
    };
  }

  /** Which exit, if any, this bar calls for: trailing stop first, then the
   * hard stop, the take-profit, and finally the time cap. */
  private exitReason(close: bigint, worth: bigint, cost: bigint, heldBars: number): string | null {
    if (this.peakClose !== null && close * 10000n <= this.peakClose * BigInt(10000 - TRAIL_BPS)) {
      return 'trailing-stop';
    }
    if (worth * 10000n <= cost * BigInt(10000 - STOP_LOSS_BPS)) return 'stop-loss';
    if (worth * 10000n >= cost * BigInt(10000 + TAKE_PROFIT_BPS)) return 'take-profit';
    if (heldBars >= MAX_HOLD_BARS) return 'time-exit';
    return null;
  }

  /** Bars counted so far, for the done summary. */
  get barsSeenCount(): number {
    return this.barsSeen;
  }

  decide(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    const barClose = bar === undefined ? state.close(SYMBOL) : BigInt(bar.c);
    this.settle(state, batch, barClose);
    if (bar === undefined) return []; // a gap minute: no new information, no orders
    if (state.warmingUp) return [];

    // The loosening uses how many bars came before this one; the count itself
    // moves after, so the fallback switches on exactly at its bar.
    if (this.entrySeq === null && this.pendingBuy === null && state.positions.get(SYMBOL) === undefined) {
      if (this.barsSeen >= FALLBACK_BAR_2) this.dipBps = FALLBACK_DIP_BPS_2;
      else if (this.barsSeen >= FALLBACK_BAR) this.dipBps = FALLBACK_DIP_BPS;
    }
    this.barsSeen += 1;
    this.highs.push(BigInt(bar.h));
    if (this.highs.length > LOOKBACK_BARS) this.highs.shift();

    const close = BigInt(bar.c);
    const held = state.positions.get(SYMBOL);

    if (held !== undefined && held.qty > 0n) {
      if (this.pendingSell !== null) return []; // a sell is already in flight
      if (this.entrySeq === null) {
        const orphan = this.sellAll(state, 'orphan');
        return orphan === null ? [] : [orphan];
      }
      if (this.peakClose !== null && close > this.peakClose) this.peakClose = close;
      const worth = state.value(SYMBOL, held.qty, close);
      const heldBars = state.seq - this.entrySeq;
      const exit = this.exitReason(close, worth, held.cost, heldBars);
      if (exit === null) return [];
      const order = this.sellAll(state, exit);
      return order === null ? [] : [order];
    }

    // Flat: look for the one entry.
    if (this.pendingBuy !== null || this.finished) return [];
    if (this.barsSeen < MIN_BARS_BEFORE_ENTRY) return [];
    let top: bigint | null = null;
    for (const h of this.highs) if (top === null || h > top) top = h;
    if (top === null) return [];
    if (close * 10000n > top * BigInt(10000 - this.dipBps)) return []; // not deep enough
    let spend = (state.cash * BigInt(BUY_FRACTION_BPS)) / 10000n;
    const room = state.weightRoom(SYMBOL);
    if (spend > room) spend = room;
    if (spend < MIN_NOTIONAL) return [];
    const clientId = `b${++this.orderNo}`;
    this.pendingBuy = clientId;
    log(`entry seq=${state.seq} close=${close} high=${top} dip_bps=${this.dipBps} spend=${spend}`);
    return [
      {
        side: 'buy',
        client_id: clientId,
        symbol: SYMBOL,
        notional_quote_units: spend,
        max_slippage_bps: MAX_SLIPPAGE,
      },
    ];
  }
}

const RIDER = new DeepDipRider();

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  try {
    return RIDER.decide(state, batch);
  } catch (err) {
    // The protocol demands exactly one reply per batch; never let a surprise
    // turn into a missing reply.
    log(`decide error seq=${state.seq} ${String(err)}`);
    return [];
  }
}

await runBars({
  onBatch,
  onHello(state: BarsState): void {
    log(`hello seed=${state.hello.seed} warmup=${state.warmupBars}`);
  },
  onDone(state: BarsState, _done: Done): void {
    log(`done equity=${state.equity} cash=${state.cash} bars_seen=${RIDER.barsSeenCount}`);
  },
});
