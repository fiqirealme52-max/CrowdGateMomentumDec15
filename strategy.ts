// Crowd-gated momentum ladder with a completion rider and a guardrail filler.
//
// Why this shape: the order cap is 1% of real reserve per reply, so size only
// exists where reserve already exists. A probe on a young coin can never grow
// into a position that matters; the right tail lives in coins that already
// carry 10-85 SOL of reserve and keep pulling a crowd in. So entries wait for
// reserve plus crowd evidence (many unique buyers, strong net inflow over a
// short slot window, reserve rising in both halves of the window, no single
// wallet dominating, sell pressure contained), start near the cap, and then
// pyramid: every further reserve step up earns another near-cap add, only
// while the position is in profit. Winners therefore accumulate many fills
// and several SOL of budget; losers are cut by a hard stop, a stale stop, or
// rotation. Harvests bank a slice at staged multiples so a runner that dies
// still leaves its cost behind, and the rest rides a loose trailing stop.
//
// A separate small-probe filler sleeve keeps the distinct-mints guardrail
// (>=20 round trips of >=0.01 SOL) on pace without touching main sizing: it
// only opens when the counted pace falls behind the slot clock.
//
// Deterministic: decisions depend only on batch contents and parameters.

import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  // --- main sleeve entry band (real reserve, SOL) ---
  minRqSol: number;
  maxRqSol: number;
  // --- crowd / momentum gates over the trailing window ---
  momWindowSlots: number;
  minBuyers: number;
  minNetInflowSol: number;
  minNetFracOfRq: number;
  minGrowth: number;
  maxSellRatio: number;
  maxWalletShare: number;
  requireBothHalves: boolean;
  maxCreatorSellSol: number;
  // --- extra selection gates (0 disables) ---
  maxAgeSlots: number;
  minCumBuyers: number;
  minSecondHalfNetSol: number;
  firstHalfMinNetSol: number;
  pullbackMin: number;
  pullbackMax: number;
  // --- completion rider sleeve ---
  riderMinRqSol: number;
  riderMinBuyers: number;
  riderMinNetSol: number;
  riderMinGrowth: number;
  riderMaxSellRatio: number;
  // --- sizing / pyramid ---
  entryCapFrac: number;
  entryMaxSol: number;
  addCapFrac: number;
  addMaxSol: number;
  addStep: number;
  addMinMultiple: number;
  maxAdds: number;
  coinBudgetSol: number;
  reserveSol: number;
  maxMainPositions: number;
  // --- exits ---
  harvest: Array<[number, number]>;
  trailArmMultiple: number;
  trailKeepFrac: number;
  rqTrailFrac: number;
  hardStopMultiple: number;
  loserTimeStopSlots: number;
  loserTimeStopMultiple: number;
  timeStopSlots: number;
  timeStopMultiple: number;
  staleSlots: number;
  staleMultiple: number;
  hardTimeStopSlots: number;
  breakerDrawdown: number;
  breakerPauseSlots: number;
  cooldownSlots: number;
  // --- guardrail filler ---
  fillerEnabled: boolean;
  fillerSol: number;
  fillerMinRqSol: number;
  fillerMaxRqSol: number;
  fillerMinBuyers: number;
  fillerMinNetSol: number;
  fillerTarget: number;
  fillerPaceSlots: number;
  fillerTakeProfit: number;
  fillerStopMultiple: number;
  fillerTimeStopSlots: number;
  fillerMaxOpen: number;
  // --- execution ---
  buySlippageBps: number;
  sellSlippageBps: number;
}

// Chosen by a 100+ variant sweep on the dev window (four quarter-span folds
// plus the full window): sustained crowd inflow over a long window is the
// only entry shape that survived; short-window momentum and bounce entries
// lost heavily in every fold. A second optimization round then paired the
// fast staged harvest (bank 55% at 1.18x, 30% at 1.45x) with the loose trailing
// stop, near-cap sizing, and a mid-reserve filler band: that combination
// kept the right tail while lifting the full-window dev grade positive.
// See the benchmark notes shipped with the entry.
export const DEFAULT_PARAMS: Params = {
  minRqSol: 10,
  maxRqSol: 45,
  momWindowSlots: 3000,
  minBuyers: 6,
  minNetInflowSol: 1.2,
  minNetFracOfRq: 0.12,
  minGrowth: 1.35,
  maxSellRatio: 0.3,
  maxWalletShare: 0.45,
  requireBothHalves: true,
  maxCreatorSellSol: 0.5,
  maxAgeSlots: 8000,
  minCumBuyers: 0,
  minSecondHalfNetSol: 0,
  firstHalfMinNetSol: 0,
  pullbackMin: 0,
  pullbackMax: 0,
  riderMinRqSol: 55,
  riderMinBuyers: 6,
  riderMinNetSol: 4,
  riderMinGrowth: 1.12,
  riderMaxSellRatio: 0.3,
  entryCapFrac: 0.98,
  entryMaxSol: 0.6,
  addCapFrac: 0.98,
  addMaxSol: 0.85,
  addStep: 1.25,
  addMinMultiple: 1.08,
  maxAdds: 24,
  coinBudgetSol: 4,
  reserveSol: 0.15,
  maxMainPositions: 5,
  harvest: [
    [1.18, 0.55],
    [1.45, 0.3],
    [2.2, 0.15],
  ],
  trailArmMultiple: 1.4,
  trailKeepFrac: 0.7,
  rqTrailFrac: 0.65,
  hardStopMultiple: 0.82,
  loserTimeStopSlots: 1200,
  loserTimeStopMultiple: 1.02,
  timeStopSlots: 4000,
  timeStopMultiple: 1.1,
  staleSlots: 600,
  staleMultiple: 1.15,
  hardTimeStopSlots: 12000,
  breakerDrawdown: 0.42,
  breakerPauseSlots: 4000,
  cooldownSlots: 3000,
  fillerEnabled: true,
  fillerSol: 0.015,
  fillerMinRqSol: 8,
  fillerMaxRqSol: 20,
  fillerMinBuyers: 8,
  fillerMinNetSol: 1,
  fillerTarget: 24,
  fillerPaceSlots: 2200,
  fillerTakeProfit: 1.15,
  fillerStopMultiple: 0.8,
  fillerTimeStopSlots: 800,
  fillerMaxOpen: 1,
  buySlippageBps: 900,
  sellSlippageBps: 1600,
};

const SOL = 1_000_000_000;
const solOf = (lamports: bigint): number => Number(lamports) / SOL;
const lamportsOf = (sol: number): bigint => BigInt(Math.max(0, Math.floor(sol * SOL)));

interface TradeRec {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
  rqAfter: number;
}

interface MintTrack {
  creator: string | null;
  createdSlot: number | null;
  trades: TradeRec[];
  head: number;
  lastRq: number;
  lastTradeSlot: number;
  peakRq: number;
  cumBuyers: Set<string>;
}

interface PositionTrack {
  sleeve: 'main' | 'rider' | 'filler';
  entrySlot: number;
  adds: number;
  lastAddRq: number;
  peakRq: number;
  peakMultiple: number;
  harvestStage: number;
  boughtSol: number;
  promoted: boolean;
}

interface Features {
  buyers: number;
  buySol: number;
  sellSol: number;
  net: number;
  growth: number;
  sellRatio: number;
  maxWalletShare: number;
  creatorSellSol: number;
  bothHalvesPositive: boolean;
  recentNet: number;
  secondHalfNet: number;
  cumBuyers: number;
  ageSlots: number | null;
  pullback: number;
}

export class CrowdLadderBot {
  private readonly p: Params;
  private readonly tracks = new Map<string, MintTrack>();
  private readonly held = new Map<string, PositionTrack>();
  private readonly cooldownUntil = new Map<string, number>();
  private readonly boughtThisTrip = new Map<string, number>();
  private readonly counted = new Set<string>();
  private firstSlot: number | null = null;
  private peakEquitySol = 10;
  private breakerUntilSlot = -1;
  private sizeFactor = 1;

  constructor(params: Params = DEFAULT_PARAMS) {
    this.p = params;
  }

  decide(state: BotState, batch: Batch): OrderInput[] {
    const p = this.p;
    const slot = batch.slot;
    if (this.firstSlot === null) this.firstSlot = slot;
    this.ingest(state, batch);

    const orders: OrderInput[] = [];
    const pendingBuy = new Set<string>();
    const pendingSell = new Set<string>();
    for (const pend of state.pending.values()) {
      if (pend.order.side === 'buy') pendingBuy.add(pend.order.mint);
      else pendingSell.add(pend.order.mint);
    }
    const acted = new Set<string>();
    let freeCash = solOf(state.freeCashLamports());
    const spendCash = (sol: number): void => {
      freeCash -= sol + 0.000105;
    };

    // Portfolio drawdown breaker: mark equity, pause and de-risk on a deep slide.
    const equity = this.equitySol(state);
    if (equity > this.peakEquitySol) this.peakEquitySol = equity;
    const drawdown = this.peakEquitySol > 0 ? 1 - equity / this.peakEquitySol : 0;
    if (drawdown >= p.breakerDrawdown && slot >= this.breakerUntilSlot) {
      this.breakerUntilSlot = slot + p.breakerPauseSlots;
      this.sizeFactor = Math.max(0.4, this.sizeFactor * 0.6);
      this.peakEquitySol = equity;
    }
    const breakerActive = slot < this.breakerUntilSlot;

    // ---- exits and pyramid adds on held positions ----
    for (const [mint, holding] of state.positions) {
      const track = this.tracks.get(mint);
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const rq = solOf(curve.real_quote_reserves);
      let pos = this.held.get(mint);
      if (!pos) {
        pos = {
          sleeve: 'main', entrySlot: slot, adds: 0, lastAddRq: rq, peakRq: rq,
          peakMultiple: 1, harvestStage: 0, boughtSol: solOf(holding.cost_lamports),
          promoted: false,
        };
        this.held.set(mint, pos);
      }
      if (rq > pos.peakRq) pos.peakRq = rq;
      const multiple = this.positionMultiple(state, mint);
      if (multiple > pos.peakMultiple) pos.peakMultiple = multiple;
      if (pendingSell.has(mint) || acted.has(mint)) continue;

      const age = slot - pos.entrySlot;
      const staleFor = track ? slot - track.lastTradeSlot : age;
      let exitAll = false;
      let harvestFrac = 0;

      if (pos.sleeve === 'filler' && !pos.promoted) {
        if (multiple >= p.fillerTakeProfit || multiple <= p.fillerStopMultiple ||
            age >= p.fillerTimeStopSlots || staleFor >= p.staleSlots) {
          exitAll = true;
        }
        // A filler that starts running graduates to the main exit rules.
        if (!exitAll && multiple >= 1.6 && rq >= p.minRqSol) pos.promoted = true;
      } else {
        if (multiple <= p.hardStopMultiple) exitAll = true;
        else if (pos.peakMultiple >= p.trailArmMultiple &&
                 multiple <= pos.peakMultiple * p.trailKeepFrac) exitAll = true;
        else if (pos.peakMultiple >= 1.3 && pos.peakRq > 0 &&
                 rq <= pos.peakRq * p.rqTrailFrac) exitAll = true;
        else if (age >= p.loserTimeStopSlots && multiple < p.loserTimeStopMultiple) exitAll = true;
        else if (age >= p.timeStopSlots && multiple < p.timeStopMultiple) exitAll = true;
        else if (staleFor >= p.staleSlots && multiple < p.staleMultiple) exitAll = true;
        else if (age >= p.hardTimeStopSlots && multiple < 2) exitAll = true;
        else if (breakerActive && multiple < 1.3) exitAll = true;

        if (!exitAll && pos.harvestStage < p.harvest.length) {
          const [atMultiple, frac] = p.harvest[pos.harvestStage];
          if (multiple >= atMultiple) harvestFrac = frac;
        }
      }

      if (exitAll) {
        orders.push({
          side: 'sell', mint, token_amount: holding.token_amount,
          max_slippage_bps: p.sellSlippageBps,
        });
        acted.add(mint);
        this.cooldownUntil.set(mint, slot + p.cooldownSlots);
        continue;
      }
      if (harvestFrac > 0) {
        const amount = (holding.token_amount * BigInt(Math.round(harvestFrac * 1000))) / 1000n;
        if (amount > 0n) {
          orders.push({
            side: 'sell', mint, token_amount: amount,
            max_slippage_bps: p.sellSlippageBps,
          });
          acted.add(mint);
          pos.harvestStage += 1;
          continue;
        }
      }

      // Pyramid add: reserve stepped up from the last add and the position is
      // earning its size. Fillers never pyramid unless promoted.
      const canPyramid = pos.sleeve !== 'filler' || pos.promoted;
      if (canPyramid && !breakerActive && !pendingBuy.has(mint) &&
          pos.adds < p.maxAdds && pos.boughtSol < p.coinBudgetSol &&
          rq >= pos.lastAddRq * p.addStep && multiple >= p.addMinMultiple) {
        const cap = solOf(state.maxBuyLamports(mint));
        const size = Math.min(
          cap * p.addCapFrac, p.addMaxSol,
          p.coinBudgetSol - pos.boughtSol, freeCash - p.reserveSol,
        ) * this.sizeFactor;
        if (size >= 0.02) {
          orders.push({
            side: 'buy', mint, quote_lamports: lamportsOf(size),
            max_slippage_bps: p.buySlippageBps,
          });
          acted.add(mint);
          pos.adds += 1;
          pos.lastAddRq = rq;
          spendCash(size);
        }
      }
    }

    // ---- fresh entries from this slot's traded mints ----
    const tradedNow: string[] = [];
    const seenNow = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'TradeEvent' && !seenNow.has(e.mint)) {
        seenNow.add(e.mint);
        tradedNow.push(e.mint);
      }
    }

    const openCount = state.committedPositionCount();
    const mainOpen = [...this.held.values()].filter(
      (h) => h.sleeve !== 'filler' || h.promoted,
    ).length;
    let slotsFree = 5 - openCount - orders.filter((o) => o.side === 'sell').length * 0;
    // A sell decided now frees its slot only after it fills, so do not count it.
    slotsFree = 5 - openCount;

    interface Candidate { mint: string; sleeve: 'main' | 'rider'; score: number; rq: number }
    const candidates: Candidate[] = [];
    if (!breakerActive && slotsFree > 0 && mainOpen < p.maxMainPositions) {
      for (const mint of tradedNow) {
        if (state.positions.has(mint) || pendingBuy.has(mint) || acted.has(mint)) continue;
        if ((this.cooldownUntil.get(mint) ?? -1) > slot) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const rq = solOf(curve.real_quote_reserves);
        const isRiderBand = rq >= p.riderMinRqSol && rq <= 84.5;
        const isMainBand = rq >= p.minRqSol && rq <= p.maxRqSol;
        if (!isRiderBand && !isMainBand) continue;
        const f = this.features(mint, slot);
        if (!f) continue;
        if (f.creatorSellSol > p.maxCreatorSellSol) continue;
        if (f.maxWalletShare > p.maxWalletShare) continue;
        if (f.recentNet <= 0) continue;
        if (p.maxAgeSlots > 0 && (f.ageSlots === null || f.ageSlots > p.maxAgeSlots)) continue;
        if (f.cumBuyers < p.minCumBuyers) continue;
        if (f.secondHalfNet < p.minSecondHalfNetSol) continue;
        if (p.pullbackMax > 0 && (f.pullback < p.pullbackMin || f.pullback > p.pullbackMax)) continue;
        if (isMainBand &&
            f.buyers >= p.minBuyers &&
            f.net >= Math.max(p.minNetInflowSol, p.minNetFracOfRq * rq) &&
            f.growth >= p.minGrowth &&
            f.sellRatio <= p.maxSellRatio &&
            (!p.requireBothHalves || f.bothHalvesPositive)) {
          candidates.push({ mint, sleeve: 'main', rq, score: f.net * Math.min(f.buyers, 30) });
        } else if (isRiderBand &&
            f.buyers >= p.riderMinBuyers &&
            f.net >= p.riderMinNetSol &&
            f.growth >= p.riderMinGrowth &&
            f.sellRatio <= p.riderMaxSellRatio &&
            (!p.requireBothHalves || f.bothHalvesPositive)) {
          candidates.push({ mint, sleeve: 'rider', rq, score: f.net * Math.min(f.buyers, 30) * 1.2 });
        }
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      for (const cand of candidates) {
        if (slotsFree <= 0 || orders.length >= 14) break;
        const cap = solOf(state.maxBuyLamports(cand.mint));
        const size = Math.min(cap * p.entryCapFrac, p.entryMaxSol, freeCash - p.reserveSol) *
          this.sizeFactor;
        if (size < 0.05) continue;
        orders.push({
          side: 'buy', mint: cand.mint, quote_lamports: lamportsOf(size),
          max_slippage_bps: p.buySlippageBps,
        });
        acted.add(cand.mint);
        slotsFree -= 1;
        spendCash(size);
        this.held.set(cand.mint, {
          sleeve: cand.sleeve, entrySlot: slot, adds: 0, lastAddRq: cand.rq,
          peakRq: cand.rq, peakMultiple: 1, harvestStage: 0, boughtSol: 0,
          promoted: false,
        });
      }
    }

    // ---- guardrail filler: only when the counted pace is behind ----
    if (p.fillerEnabled && slotsFree > 0 && orders.length < 14) {
      const elapsed = slot - (this.firstSlot ?? slot);
      const desired = Math.min(p.fillerTarget, 3 + Math.floor(elapsed / p.fillerPaceSlots));
      const fillerOpen = [...this.held.entries()].filter(
        ([mint, h]) => h.sleeve === 'filler' && !h.promoted && state.positions.has(mint),
      ).length;
      const inFlight = this.counted.size + state.positions.size + pendingBuy.size;
      if (inFlight < desired && fillerOpen < p.fillerMaxOpen) {
        let best: { mint: string; rq: number; score: number } | null = null;
        for (const mint of tradedNow) {
          if (state.positions.has(mint) || pendingBuy.has(mint) || acted.has(mint)) continue;
          if ((this.cooldownUntil.get(mint) ?? -1) > slot) continue;
          if (this.counted.has(mint)) continue;
          const curve = state.curves.get(mint);
          if (!curve || curve.complete) continue;
          const rq = solOf(curve.real_quote_reserves);
          if (rq < p.fillerMinRqSol || rq > p.fillerMaxRqSol) continue;
          const f = this.features(mint, slot);
          if (!f) continue;
          if (f.buyers < p.fillerMinBuyers || f.net < p.fillerMinNetSol) continue;
          if (f.sellRatio > 0.5 || f.recentNet <= 0) continue;
          const score = f.net * Math.min(f.buyers, 20);
          if (!best || score > best.score) best = { mint, rq, score };
        }
        if (best) {
          const cap = solOf(state.maxBuyLamports(best.mint));
          const size = Math.min(p.fillerSol, cap * 0.92, freeCash - p.reserveSol);
          if (size >= 0.015) {
            orders.push({
              side: 'buy', mint: best.mint, quote_lamports: lamportsOf(size),
              max_slippage_bps: p.buySlippageBps,
            });
            acted.add(best.mint);
            spendCash(size);
            this.held.set(best.mint, {
              sleeve: 'filler', entrySlot: slot, adds: 0, lastAddRq: best.rq,
              peakRq: best.rq, peakMultiple: 1, harvestStage: 0, boughtSol: 0,
              promoted: false,
            });
          }
        }
      }
    }

    return orders.slice(0, 16);
  }

  private ingest(state: BotState, batch: Batch): void {
    const slot = batch.slot;
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      const quote = solOf(BigInt(fill.quote_lamports));
      if (fill.side === 'buy') {
        this.boughtThisTrip.set(fill.mint, (this.boughtThisTrip.get(fill.mint) ?? 0) + quote);
        const pos = this.held.get(fill.mint);
        if (pos) pos.boughtSol += quote;
      } else if (!state.positions.has(fill.mint)) {
        if ((this.boughtThisTrip.get(fill.mint) ?? 0) >= 0.01) this.counted.add(fill.mint);
        this.boughtThisTrip.delete(fill.mint);
        this.held.delete(fill.mint);
      }
    }
    // Positions closed by the harness (complete/flatten) also end their trip.
    for (const mint of [...this.held.keys()]) {
      if (!state.positions.has(mint) &&
          ![...state.pending.values()].some((x) => x.order.mint === mint && x.order.side === 'buy')) {
        const bought = this.boughtThisTrip.get(mint) ?? 0;
        if (bought >= 0.01) this.counted.add(mint);
        this.boughtThisTrip.delete(mint);
        // Drop the track once the trip is over or the entry buy never filled
        // (a rejected/failed buy leaves no position and no pending order).
        const track = this.held.get(mint);
        if (bought > 0 || (track && batch.slot - track.entrySlot > 60)) {
          this.held.delete(mint);
        }
      }
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!this.tracks.has(e.mint)) {
          this.tracks.set(e.mint, {
            creator: e.creator, createdSlot: e.slot, trades: [], head: 0,
            lastRq: 0, lastTradeSlot: e.slot, peakRq: 0, cumBuyers: new Set(),
          });
        }
      } else if (e.event === 'TradeEvent') {
        let track = this.tracks.get(e.mint);
        if (!track) {
          track = {
            creator: e.creator, createdSlot: null, trades: [], head: 0,
            lastRq: 0, lastTradeSlot: e.slot, peakRq: 0, cumBuyers: new Set(),
          };
          this.tracks.set(e.mint, track);
        }
        const rq = solOf(BigInt(e.real_quote_reserves));
        track.trades.push({
          slot: e.slot, isBuy: e.is_buy, sol: solOf(BigInt(e.quote_amount)),
          user: e.user, rqAfter: rq,
        });
        track.lastRq = rq;
        track.lastTradeSlot = e.slot;
        if (rq > track.peakRq) track.peakRq = rq;
        if (e.is_buy && track.cumBuyers.size < 300) track.cumBuyers.add(e.user);
        // Prune trades older than the feature window plus slack.
        const cutoff = slot - this.p.momWindowSlots * 3;
        while (track.head < track.trades.length && track.trades[track.head].slot < cutoff) {
          track.head += 1;
        }
        if (track.head > 512) {
          track.trades = track.trades.slice(track.head);
          track.head = 0;
        }
      }
    }
  }

  private features(mint: string, slot: number): Features | null {
    const track = this.tracks.get(mint);
    if (!track) return null;
    const window = this.p.momWindowSlots;
    const from = slot - window;
    const mid = slot - window / 2;
    const recentFrom = slot - window / 3;
    const buyers = new Set<string>();
    const buyByWallet = new Map<string, number>();
    let buySol = 0;
    let sellSol = 0;
    let netFirst = 0;
    let netSecond = 0;
    let recentNet = 0;
    let creatorSellSol = 0;
    let rqStart: number | null = null;
    for (let i = track.head; i < track.trades.length; i++) {
      const t = track.trades[i];
      if (t.slot < from) {
        rqStart = t.rqAfter;
        continue;
      }
      if (rqStart === null) rqStart = Math.max(0, t.rqAfter - (t.isBuy ? t.sol : -t.sol));
      const signed = t.isBuy ? t.sol : -t.sol;
      if (t.isBuy) {
        buySol += t.sol;
        buyers.add(t.user);
        buyByWallet.set(t.user, (buyByWallet.get(t.user) ?? 0) + t.sol);
      } else {
        sellSol += t.sol;
        if (track.creator !== null && t.user === track.creator) creatorSellSol += t.sol;
      }
      if (t.slot < mid) netFirst += signed;
      else netSecond += signed;
      if (t.slot >= recentFrom) recentNet += signed;
    }
    if (buySol <= 0) return null;
    const net = buySol - sellSol;
    let maxWallet = 0;
    for (const v of buyByWallet.values()) if (v > maxWallet) maxWallet = v;
    const start = rqStart ?? 0;
    return {
      buyers: buyers.size,
      buySol,
      sellSol,
      net,
      growth: start > 0.25 ? track.lastRq / start : (track.lastRq > 2 ? 3 : 1),
      sellRatio: sellSol / buySol,
      maxWalletShare: maxWallet / buySol,
      creatorSellSol,
      bothHalvesPositive: netFirst > this.p.firstHalfMinNetSol && netSecond > 0,
      recentNet,
      secondHalfNet: netSecond,
      cumBuyers: track.cumBuyers.size,
      ageSlots: track.createdSlot === null ? null : slot - track.createdSlot,
      pullback: track.peakRq > 0 ? 1 - track.lastRq / track.peakRq : 0,
    };
  }

  private positionMultiple(state: BotState, mint: string): number {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!holding || !curve || holding.cost_lamports === 0n) return 1;
    const value = this.sellValueSol(state, mint);
    return value / solOf(holding.cost_lamports);
  }

  private sellValueSol(state: BotState, mint: string): number {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!holding || !curve) return 0;
    const vq = solOf(curve.virtual_quote_reserves);
    const vt = Number(curve.virtual_token_reserves);
    const tokens = Number(holding.token_amount);
    if (vt <= 0 || tokens <= 0) return 0;
    const gross = (tokens * vq) / (vt + tokens);
    const capped = Math.min(gross, solOf(curve.real_quote_reserves));
    return Math.max(0, capped * 0.9875 - 0.000105);
  }

  private equitySol(state: BotState): number {
    let equity = solOf(state.cash);
    for (const mint of state.positions.keys()) equity += this.sellValueSol(state, mint);
    return equity;
  }
}

// Alias kept so local benchmark harnesses can import either name.
export const LadderBot = CrowdLadderBot;
