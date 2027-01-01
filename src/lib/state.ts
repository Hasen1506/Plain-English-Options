// What the user wants to trade, as a pure state machine: (state, action) → state.

import type { Asset } from "../config.ts";
import type { Direction } from "./pricing.ts";
import type { SpreadQuote, SelectFail, QuoteFail } from "./spread.ts";

export interface BuilderState {
  asset: Asset;
  dir: Direction;
  target: number | null; // null until the first live price arrives
  expiryKey: string | null;
  risk: number; // the most the user is willing to lose
}

export type Action =
  | { type: "expiries"; list: { key: string; days: number }[] }
  | { type: "spot"; spot: number }
  | { type: "find"; asset: Asset; dir: Direction; target: number | null; expiryKey: string | null; risk: number };

export const DEFAULT_MOVE = 0.15;
const DEFAULT_DAYS = 45;

export const initialState = (asset: Asset = "ETH"): BuilderState => ({ asset, dir: "up", target: null, expiryKey: null, risk: 250 });

/** Default target, or null when spot is unusable (≤ 0, NaN, or so large the target overflows). */
const autoTarget = (spot: number, dir: Direction): number | null => {
  const t = spot * (dir === "up" ? 1 + DEFAULT_MOVE : 1 - DEFAULT_MOVE);
  return Number.isFinite(t) && t > 0 ? t : null;
};
const good = (v: number | null): v is number => v !== null && Number.isFinite(v) && v > 0;

export function reduce(s: BuilderState, a: Action): BuilderState {
  switch (a.type) {
    case "expiries": {
      if (!a.list.length) return { ...s, expiryKey: null };
      if (s.expiryKey && a.list.some((e) => e.key === s.expiryKey)) return s;
      const best = a.list.reduce((b, e) => (Math.abs(e.days - DEFAULT_DAYS) < Math.abs(b.days - DEFAULT_DAYS) ? e : b));
      return { ...s, expiryKey: best.key };
    }
    case "spot":
      return s.target !== null ? s : { ...s, target: autoTarget(a.spot, s.dir) };
    case "find": {
      const same = a.asset === s.asset; // another coin has other prices and dates
      return { asset: a.asset, dir: a.dir, target: good(a.target) ? a.target : same ? s.target : null, expiryKey: a.expiryKey ?? (same ? s.expiryKey : null), risk: good(a.risk) ? a.risk : s.risk };
    }
  }
}

export interface QuoteResult {
  quote: SpreadQuote | null;
  fail: SelectFail | QuoteFail | "no-data" | null;
  probability: number | null;
  /** What the exchange minimum could cost, when the user's limit is below it. */
  smallest?: number;
  /** The book had less for sale than the user's limit would buy. */
  bookLimited?: boolean;
}
