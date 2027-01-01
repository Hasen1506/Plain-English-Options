// Turn "make $X if ASSET hits/drops to TARGET by DATE" into a listed debit spread.
//   up   → bull call spread: buy call K1 (highest strike ≤ spot), sell call K2 (> spot, nearest target)
//   down → bear put spread:  buy put  K1 (lowest strike ≥ spot),  sell put  K2 (< spot, nearest target)
// Prices are the real book (ask for the leg we buy, bid for the leg we sell),
// tick-aligned; size is floored to amount_step and at least minimum_amount.

import type { Instrument, Ticker } from "./ticker.ts";
import type { Direction } from "./pricing.ts";
import { alignDown, alignUp, toE18, fromE18 } from "./units.ts";
import { SLIPPAGE } from "../config.ts";

export interface Leg {
  instrument: Instrument;
  ticker: Ticker;
  side: "buy" | "sell";
}

export interface SpreadLegs {
  dir: Direction;
  long: Leg; // K1, bought
  short: Leg; // K2, sold
  K1: number;
  K2: number;
  width: number;
}

export type SelectFail = "no-instruments" | "wrong-side" | "no-long-strike" | "no-short-strike";

/** Instruments that can be traded right now for this expiry/direction. */
export function tradable(instruments: Instrument[], expiryKey: string, dir: Direction, now: number): Instrument[] {
  const type = dir === "up" ? "C" : "P";
  return instruments.filter(
    (i) => i.expiryKey === expiryKey && i.type === type && i.isActive && i.expiry * 1000 > now && i.deactivation * 1000 > now,
  );
}

export function selectSpread(
  instruments: Instrument[],
  tickers: Record<string, Ticker>,
  spot: number,
  target: number,
  dir: Direction,
  expiryKey: string,
  now: number,
): { ok: true; legs: SpreadLegs } | { ok: false; reason: SelectFail } {
  const cands = tradable(instruments, expiryKey, dir, now).filter((i) => tickers[i.name]);
  if (!cands.length || !(spot > 0)) return { ok: false, reason: "no-instruments" };
  if (!(target > 0) || (dir === "up" ? target <= spot : target >= spot)) return { ok: false, reason: "wrong-side" };
  const up = dir === "up";
  const longs = cands.filter((i) => (up ? i.strike <= spot : i.strike >= spot));
  const shorts = cands.filter((i) => (up ? i.strike > spot : i.strike < spot));
  if (!longs.length) return { ok: false, reason: "no-long-strike" };
  if (!shorts.length) return { ok: false, reason: "no-short-strike" };
  const L = longs.reduce((a, b) => (up ? (b.strike > a.strike ? b : a) : b.strike < a.strike ? b : a));
  const S = shorts.reduce((a, b) => {
    const da = Math.abs(a.strike - target), db = Math.abs(b.strike - target);
    // tie → the strike closer to spot (cheaper to reach)
    return db < da || (db === da && (up ? b.strike < a.strike : b.strike > a.strike)) ? b : a;
  });
  return {
    ok: true,
    legs: {
      dir,
      long: { instrument: L, ticker: tickers[L.name]!, side: "buy" },
      short: { instrument: S, ticker: tickers[S.name]!, side: "sell" },
      K1: L.strike,
      K2: S.strike,
      width: Math.abs(S.strike - L.strike),
    },
  };
}

export interface SpreadQuote {
  legs: SpreadLegs;
  amount: string; // contracts per leg, multiple of amount_step, >= minimum_amount
  n: number;
  longPrice: string; // tick-aligned book price of the buy leg (ask)
  shortPrice: string; // tick-aligned book price of the sell leg (bid)
  longLimit: string; // fill-or-kill limit actually signed: ask + slippage
  shortLimit: string; // bid − slippage
  worstLoss: number; // n × (longLimit − shortLimit) + fees: the most Confirm can cost
  halfLoss: number; // the most the first order alone can lose, if the second fails and nobody buys the first back
  debit: number; // per spread, = longPrice - shortPrice
  cost: number; // n × debit (premium paid)
  fees: number; // estimated Derive taker fees, both legs
  maxLoss: number; // cost + fees
  maxProfit: number; // n × width − cost − fees
  breakeven: number;
  priced: "book" | "mark"; // "mark" = a side of the book is empty; display-only, cannot be confirmed
  belowMinimum: boolean; // requested profit needed fewer contracts than the minimum
  depthOk: boolean; // the top of book can fill n on both legs
}

/** "risk-too-small" and "no-book" only come from quoteForRisk (the "Find me a trade" screen). */
export type QuoteFail = "no-price" | "no-edge" | "too-large" | "risk-too-small" | "no-book";

/** Derive's taker fee for one fill: n × min(rate × index, cap × price) + base fee. */
export function takerFee(inst: Instrument, index: number, price: number, n: number): number {
  return n * Math.min(inst.takerFeeRate * index, inst.markFeeCap * price) + inst.baseFee;
}

function legPrice(leg: Leg): { px: number; mark: boolean } {
  const t = leg.ticker;
  const book = leg.side === "buy" ? t.ask : t.bid;
  // an offer outside the exchange's own price band can't be traded against: the order is rejected
  const reachable = leg.side === "buy" ? t.maxPrice === null || book <= t.maxPrice : t.minPrice === null || book >= t.minPrice;
  if (book > 0 && reachable) return { px: book, mark: false };
  return { px: t.mark, mark: true };
}

/** Round x up to the instrument's amount step, honouring the minimum. Returns a decimal string. */
export function sizeContracts(x: number, inst: Instrument): { amount: string; belowMinimum: boolean } | null {
  if (!(x > 0) || !Number.isFinite(x)) return null;
  // round UP to the step: the payout must reach the amount the user asked for
  const floored = alignUp(Math.min(x, 1e9), inst.amountStep);
  const min = inst.minAmount;
  // the minimum itself rounded UP to a step multiple, so the result is always both
  const minAligned = alignUp(Number(min), inst.amountStep);
  if (toE18(floored) < toE18(minAligned)) return { amount: minAligned, belowMinimum: true };
  if (toE18(floored) > toE18(inst.maxAmount)) return null;
  return { amount: fromE18(toE18(floored)), belowMinimum: false };
}

interface Priced {
  longPrice: string;
  shortPrice: string;
  hasShort: boolean;
  debit: number;
  mark: boolean;
  idx: number;
  edge: number; // what one contract pair makes at best, after its per-contract fees
  baseFees: number; // flat fee per order, both legs
  sizing: Instrument; // the coarser amount step and the larger minimum of the two legs
}

/** Both legs at the book, tick-aligned. Shared by the profit-sized and the risk-sized quote. */
function priceLegs(legs: SpreadLegs): { ok: true; p: Priced } | { ok: false; reason: QuoteFail } {
  const l = legPrice(legs.long), s = legPrice(legs.short);
  if (!(l.px > 0) || !(s.px >= 0)) return { ok: false, reason: "no-price" };
  const li = legs.long.instrument, si = legs.short.instrument;
  const longPrice = alignUp(l.px, li.tickSize);
  const shortPrice = s.px > 0 ? alignDown(s.px, si.tickSize) : "0";
  const debit = Number(longPrice) - Number(shortPrice);
  const W = legs.width;
  if (!(debit > 0) || !(W - debit > 0)) return { ok: false, reason: "no-edge" };
  const step = toE18(li.amountStep) > toE18(si.amountStep) ? li : si;
  const idx = legs.long.ticker.index || legs.short.ticker.index;
  const hasShort = Number(shortPrice) > 0;
  const perUnitFees = takerFee(li, idx, Number(longPrice), 1) - li.baseFee + (hasShort ? takerFee(si, idx, Number(shortPrice), 1) - si.baseFee : 0);
  const edge = W - debit - perUnitFees;
  if (!(edge > 0)) return { ok: false, reason: "no-edge" };
  return {
    ok: true,
    p: { longPrice, shortPrice, hasShort, debit, mark: l.mark || s.mark, idx, edge, baseFees: li.baseFee + (hasShort ? si.baseFee : 0), sizing: { ...step, minAmount: maxDec(li.minAmount, si.minAmount) } },
  };
}

/** Everything about the spread at one exact size. */
function quoteAt(legs: SpreadLegs, p: Priced, amount: string, belowMinimum: boolean, slippage: number): SpreadQuote {
  const { longPrice, shortPrice, hasShort, debit, idx } = p;
  const li = legs.long.instrument, si = legs.short.instrument;
  const W = legs.width;
  const n = Number(amount);
  const cost = n * debit;
  const fees = takerFee(li, idx, Number(longPrice), n) + (hasShort ? takerFee(si, idx, Number(shortPrice), n) : 0);
  const per = (cost + fees) / n;
  const lt = legs.long.ticker, st = legs.short.ticker;
  const longLimit = alignUp(Math.min(Number(longPrice) * (1 + slippage), lt.maxPrice ?? Infinity), li.tickSize);
  const shortLimit = hasShort ? alignDown(Math.max(Number(shortPrice) * (1 - slippage), st.minPrice ?? 0, Number(si.tickSize)), si.tickSize) : "0";
  const worstFees = takerFee(li, idx, Number(longLimit), n) + (hasShort ? takerFee(si, idx, Number(shortLimit), n) : 0);
  const worstLoss = Math.max(cost + fees, n * (Number(longLimit) - Number(shortLimit)) + worstFees);
  return {
    legs,
    amount,
    n,
    longPrice,
    shortPrice,
    longLimit: toE18(longLimit) < toE18(longPrice) ? longPrice : longLimit,
    shortLimit: hasShort && toE18(shortLimit) > toE18(shortPrice) ? shortPrice : shortLimit,
    worstLoss,
    halfLoss: Math.max(Number(longPrice), Number(longLimit)) * n + takerFee(li, idx, Math.max(Number(longPrice), Number(longLimit)), n),
    debit,
    cost,
    fees,
    maxLoss: cost + fees,
    maxProfit: n * W - cost - fees,
    breakeven: legs.dir === "up" ? legs.K1 + per : legs.K1 - per,
    priced: p.mark ? "mark" : "book",
    belowMinimum,
    depthOk: n <= lt.askSize && (Number(shortPrice) === 0 || n <= st.bidSize),
  };
}

export function quoteSpread(legs: SpreadLegs, profitWanted: number, slippage = SLIPPAGE): { ok: true; quote: SpreadQuote } | { ok: false; reason: QuoteFail } {
  const r = priceLegs(legs);
  if (!r.ok) return r;
  // size so that the payout AFTER fees is at least what the user asked for
  const sized = sizeContracts((profitWanted + r.p.baseFees) / r.p.edge, r.p.sizing);
  if (!sized) return { ok: false, reason: "too-large" };
  return { ok: true, quote: quoteAt(legs, r.p, sized.amount, sized.belowMinimum, slippage) };
}

/** The spread at one exact size, which must already fit both instruments' steps. */
export function quoteAmount(legs: SpreadLegs, amount: string, slippage = SLIPPAGE): { ok: true; quote: SpreadQuote } | { ok: false; reason: QuoteFail } {
  const r = priceLegs(legs);
  return r.ok ? { ok: true, quote: quoteAt(legs, r.p, amount, false, slippage) } : r;
}

/**
 * The biggest spread that can never cost more than `risk`, counting fees and the
 * worst price the signed orders allow, and no bigger than what is on the book.
 * `smallest` is what the exchange minimum could cost, when that is above `risk`.
 */
export function quoteForRisk(legs: SpreadLegs, risk: number, slippage = SLIPPAGE): { ok: true; quote: SpreadQuote; bookLimited: boolean } | { ok: false; reason: QuoteFail; smallest?: number } {
  const r = priceLegs(legs);
  if (!r.ok) return r;
  const { p } = r;
  if (p.mark) return { ok: false, reason: "no-book" };
  const { amountStep, minAmount, maxAmount } = p.sizing;
  const min = alignUp(Number(minAmount), amountStep);
  const least = quoteAt(legs, p, min, false, slippage);
  if (!least.depthOk) return { ok: false, reason: "no-book" };
  if (!(risk >= least.worstLoss)) return { ok: false, reason: "risk-too-small", smallest: least.worstLoss };
  const perContract = (least.worstLoss - p.baseFees) / least.n;
  const wanted = (risk - p.baseFees) / perContract;
  const depth = Math.min(legs.long.ticker.askSize, legs.short.ticker.bidSize);
  let amount = alignDown(Math.min(wanted, depth, Number(maxAmount)), amountStep);
  if (toE18(amount) < toE18(min)) amount = min;
  let quote = quoteAt(legs, p, amount, false, slippage);
  // float rounding can land one step over the limit; never let it
  while (quote.worstLoss > risk && toE18(amount) > toE18(min)) {
    amount = fromE18(toE18(amount) - toE18(amountStep));
    quote = quoteAt(legs, p, amount, false, slippage);
  }
  return { ok: true, quote, bookLimited: Math.min(depth, Number(maxAmount)) < wanted };
}

const maxDec = (a: string, b: string): string => (toE18(a) >= toE18(b) ? a : b);

/**
 * Per-unit max fee to sign. The exchange requires at least
 * 2 × taker rate × max(index, price) + base fee ÷ amount (the base fee is per
 * order, so it weighs more per unit on small orders; testnet rejected 0.1-lot
 * orders signed without the ÷ amount term). Signed with 2× headroom.
 */
export function maxFeePerUnit(inst: Pick<Instrument, "takerFeeRate" | "baseFee">, index: number, price: number, amount: number): string {
  const v = 2 * (2 * Math.max(index, price) * inst.takerFeeRate + inst.baseFee / Math.max(amount, 1e-9));
  return alignUp(v, "0.000001");
}

/** Protective limit for unwinding/closing: cross the book by `slip` but stay inside the exchange band. */
export function protectiveLimit(side: "buy" | "sell", t: Ticker, inst: Instrument, slip = 0.2): string {
  const ref = side === "sell" ? (t.bid > 0 ? t.bid : t.mark) : t.ask > 0 ? t.ask : t.mark;
  let px = side === "sell" ? ref * (1 - slip) : ref * (1 + slip);
  if (t.minPrice !== null) px = Math.max(px, t.minPrice);
  if (t.maxPrice !== null) px = Math.min(px, t.maxPrice);
  px = Math.max(px, Number(inst.tickSize));
  return side === "sell" ? alignUp(px, inst.tickSize) : alignDown(px, inst.tickSize);
}
