// The same trade on every exchange: same coin, direction, date, both prices and size.
// Only the total cost differs, so the totals can be ranked.

import { quoteAmount, tradable, type SpreadLegs, type SpreadQuote } from "../../lib/spread.ts";
import type { Instrument, Ticker } from "../../lib/ticker.ts";
import { alignDown, fromE18, toE18 } from "../../lib/units.ts";
import { afterEndFee } from "./market.ts";

export interface Side {
  id: string;
  name: string;
  /** Null while contracts or prices are on their way, or too old to use. */
  data: { ins: Instrument[]; tk: Record<string, Ticker> } | null;
  why?: string; // why there is no data
  endFee(x: number, payout: number): number;
}
export interface Priced {
  id: string;
  name: string;
  total: number | null; // everything paid if the trade wins, every fee in
  why: string; // when there is no total
  endsLater: number; // hours after the trade being compared; 0 = same moment
}
export interface Comparison {
  size: string;
  rows: Priced[]; // cheapest first, then the ones without a price
  best: string | null; // null unless one is really cheaper than the rest
  saving: number; // against the exchange being looked at
}

const lcm = (a: bigint, b: bigint) => {
  let x = a, y = b;
  while (y) [x, y] = [y, x % y];
  return (a / x) * b;
};

function legsOn(s: NonNullable<Side["data"]>, q: SpreadQuote, now: number): SpreadLegs | null {
  const { dir, K1, K2, width } = q.legs, key = q.legs.long.instrument.expiryKey;
  const all = tradable(s.ins, key, dir, now);
  const leg = (K: number, side: "buy" | "sell") => {
    const i = all.find((x) => x.strike === K), t = i && s.tk[i.name];
    return i && t ? { instrument: i, ticker: t, side } : null;
  };
  const long = leg(K1, "buy"), short = leg(K2, "sell");
  return long && short ? { dir, long, short, K1, K2, width } : null;
}

export function compare(q: SpreadQuote, from: string, sides: Side[], now: number): Comparison | null {
  const coin = q.legs.long.instrument.currency, t0 = q.legs.long.instrument.expiry;
  let size = q.amount, step = toE18(q.legs.long.instrument.amountStep);
  const rows = sides.map((s) => {
    const none = (why: string) => ({ s, legs: null, why });
    if (!s.data) return none(s.why ?? "Getting prices…");
    const legs = s.id === from ? q.legs : legsOn(s.data, q, now);
    if (!legs) return none("Doesn’t sell this exact trade");
    // exchanges sell in different steps: use the largest size they all can sell
    for (const i of [legs.long.instrument, legs.short.instrument]) {
      const both = lcm(step, toE18(i.amountStep)), fits = alignDown(Number(size), fromE18(both));
      if (toE18(fits) < toE18(i.minAmount) || toE18(fits) <= 0n) return none(`Sells this from ${Number(i.minAmount)} ${coin} up`);
      step = both;
      size = fits;
    }
    return { s, legs, why: "" };
  });
  const priced = rows.map(({ s, legs, why }): Priced => {
    const base = { id: s.id, name: s.name, total: null, why, endsLater: 0 };
    if (!legs) return base;
    const r = quoteAmount(legs, size);
    if (!r.ok || r.quote.priced !== "book" || !r.quote.depthOk) return { ...base, why: "Not enough on sale right now" };
    const a = afterEndFee(r.quote, s.endFee);
    return { ...base, total: a.quote.maxLoss + a.endFee, endsLater: Math.round((legs.long.instrument.expiry - t0) / 3600) };
  });
  const ok = priced.filter((p) => p.total !== null).sort((a, b) => a.total! - b.total!);
  const here = ok.find((p) => p.id === from);
  if (!here || priced.length < 2) return null;
  const clear = ok.length > 1 && Math.round(ok[1]!.total! * 100) > Math.round(ok[0]!.total! * 100);
  return { size, rows: [...ok, ...priced.filter((p) => p.total === null)], best: clear ? ok[0]!.id : null, saving: here.total! - ok[0]!.total! };
}
