// Glue between parsed market data and the builder: expiries, spot, and the live quote.

import { MIN_EXPIRY_MS } from "../config.ts";
import type { Instrument, Ticker } from "./ticker.ts";
import type { BuilderState, QuoteResult } from "./state.ts";
import { interpolateIv, probabilityAt, yearsUntil, type Direction, type SmilePoint } from "./pricing.ts";
import { quoteForRisk, selectSpread, tradable, type SpreadQuote } from "./spread.ts";
import { expiryLabel, type ExpiryLabel } from "./format.ts";

/** Expiries with at least one active, not-yet-deactivated option, far enough out. */
export function expiriesFor(instruments: Instrument[], now: number): ExpiryLabel[] {
  const seen = new Map<string, number>();
  for (const i of instruments) {
    const ms = i.expiry * 1000;
    if (!i.isActive || i.deactivation * 1000 <= now || ms - now < MIN_EXPIRY_MS) continue;
    if (!seen.has(i.expiryKey)) seen.set(i.expiryKey, ms);
  }
  return [...seen.entries()].sort((a, b) => a[1] - b[1]).map(([k, ms]) => expiryLabel(k, ms, now));
}

/** Spot (index) and forward for one expiry's ticker set. */
export function spotOf(tickers: Record<string, Ticker>): { spot: number | null; forward: number | null } {
  const ts = Object.values(tickers);
  if (!ts.length) return { spot: null, forward: null };
  const idx = ts.map((t) => t.index).filter((v) => v > 0).sort((a, b) => a - b);
  const fw = ts.map((t) => t.forward).filter((v): v is number => v !== null && v > 0).sort((a, b) => a - b);
  const med = (a: number[]) => (a.length ? a[Math.floor(a.length / 2)]! : null);
  const spot = med(idx);
  return { spot, forward: med(fw) ?? spot };
}

export function smileFor(instruments: Instrument[], tickers: Record<string, Ticker>, expiryKey: string, type: "C" | "P"): SmilePoint[] {
  const pts: SmilePoint[] = [];
  for (const i of instruments) {
    if (i.expiryKey !== expiryKey || i.type !== type) continue;
    const iv = tickers[i.name]?.iv;
    if (iv && iv > 0) pts.push({ strike: i.strike, iv });
  }
  return pts;
}

export function probabilityFor(
  s: Pick<BuilderState, "dir" | "target">,
  instruments: Instrument[],
  tickers: Record<string, Ticker>,
  expiryKey: string,
  expiryMs: number,
  now: number,
): number | null {
  const { forward } = spotOf(tickers);
  if (!forward || !s.target) return null;
  const smile = smileFor(instruments, tickers, expiryKey, s.dir === "up" ? "C" : "P");
  return probabilityAt(s.dir, forward, s.target, yearsUntil(expiryMs, now), smile);
}

export function liveQuote(
  s: BuilderState,
  instruments: Instrument[],
  tickers: Record<string, Ticker> | null,
  expiryMs: number | null,
  now: number,
): QuoteResult & { spot: number | null } {
  if (!tickers || !s.expiryKey || expiryMs === null) return { quote: null, fail: "no-data", probability: null, spot: null };
  const { spot } = spotOf(tickers);
  if (!spot || !s.target) return { quote: null, fail: "no-data", probability: null, spot };
  const probability = probabilityFor(s, instruments, tickers, s.expiryKey, expiryMs, now);
  const sel = selectSpread(instruments, tickers, spot, s.target, s.dir, s.expiryKey, now);
  if (!sel.ok) return { quote: null, fail: sel.reason, probability, spot };
  const r = quoteForRisk(sel.legs, s.risk);
  if (!r.ok) return { quote: null, fail: r.reason, probability, spot, smallest: r.smallest };
  return { quote: r.quote, fail: null, probability, spot, bookLimited: r.bookLimited };
}

export interface Odds {
  any: number | null; // ends past break-even: any profit at all
  full: number | null; // ends past the target: the most it can make
}

/** What the option prices themselves say about a trade's chances. */
export function oddsFor(q: SpreadQuote, instruments: Instrument[], tickers: Record<string, Ticker>, now: number): Odds {
  const { forward } = spotOf(tickers), { dir, K2, long } = q.legs, i = long.instrument;
  if (!forward) return { any: null, full: null };
  const smile = smileFor(instruments, tickers, i.expiryKey, i.type);
  const at = (x: number) => probabilityAt(dir, forward, x, yearsUntil(i.expiry * 1000, now), smile);
  return { any: at(q.breakeven), full: at(K2) };
}

/** Listed strikes past the current price, nearest first: the prices a spread can be aimed at. */
export function targetsFor(instruments: Instrument[], tickers: Record<string, Ticker>, spot: number, dir: Direction, expiryKey: string, now: number): number[] {
  const up = dir === "up";
  const ks = tradable(instruments, expiryKey, dir, now).filter((i) => tickers[i.name] && (up ? i.strike > spot : i.strike < spot)).map((i) => i.strike);
  return [...new Set(ks)].sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot));
}

/**
 * "A little", "a fair bit" and "a lot", as listed strikes: half, one and two times the
 * move the option prices themselves imply by that date. Fewer when fewer are listed.
 */
export function pickTargets(targets: number[], smile: SmilePoint[], spot: number, dir: Direction, years: number): number[] {
  if (!targets.length || !(spot > 0)) return [];
  const iv = interpolateIv(smile, spot);
  if (!iv) return targets.slice(0, 3);
  const sd = iv * Math.sqrt(years), g = dir === "up" ? 1 : -1;
  const out: number[] = [];
  for (const m of [0.5, 1, 2]) {
    const want = spot * Math.exp(g * m * sd);
    const k = targets.reduce((a, b) => (Math.abs(b - want) < Math.abs(a - want) ? b : a));
    if (!out.includes(k)) out.push(k);
  }
  return out;
}
