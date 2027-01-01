// A look-only price feed for options on an exchange other than Derive.
// Feeds turn the exchange's public data into the app's own Instrument and Ticker
// shapes, so the same spread maths prices every exchange. No feed can sign in or
// place an order: there is no code here that could.

import type { Instrument, Ticker } from "../../lib/ticker.ts";

export type FeedId = "deribit" | "delta";

export interface OptionFeed {
  id: FeedId;
  name: string;
  /** Coins with options on sale; empty until the first answer. */
  coins(): { id: string; price: number | null }[];
  /** Null until the list of contracts has arrived. */
  instruments(coin: string): Instrument[] | null;
  /** Keep this date's prices fresh. Cheap to call every second; the feed stops by itself when the calls stop. */
  watch(coin: string, expiryKey: string | null): void;
  /** `at`: when these prices were last known to be current (local ms). */
  prices(coin: string, expiryKey: string): { tk: Record<string, Ticker>; at: number } | null;
  link(): "connecting" | "open" | "down";
  /** What the exchange takes from one contract that pays `payout` when the coin ends at `x`. */
  endFee(x: number, payout: number): number;
}

/** A feed nobody has asked about for this long lets go of its connection. */
export const IDLE_MS = 30_000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
export const obj = (v: unknown): Record<string, unknown> => (isObj(v) ? v : {});
export const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
/** A finite number from a number or numeric string, else null. */
export const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
export const pos = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};
/** A positive number as a plain decimal string (5e-5 → "0.00005"), as the sizing code needs. */
export const dec = (v: unknown): string | null => {
  const n = pos(v);
  return n === null ? null : n.toFixed(12).replace(/\.?0+$/, "");
};
export const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10).replace(/-/g, "");
