// "Find me a trade" on a look-only feed: the same questions and the same maths as
// Derive, plus the fee these exchanges take from options that pay out at the end.

import { QUOTE_MAX_AGE_MS } from "../../config.ts";
import { expiriesFor, liveQuote, oddsFor, pickTargets, smileFor, spotOf, targetsFor } from "../../lib/market.ts";
import { profitAt, spreadValue, type PayoffSpec } from "../../lib/payoff.ts";
import { yearsUntil } from "../../lib/pricing.ts";
import type { Asset } from "../../config.ts";
import type { SpreadQuote } from "../../lib/spread.ts";
import type { FindMarket, Want } from "../../start/shell.ts";
import type { OptionFeed } from "./types.ts";

export type FeedMarket = Pick<FindMarket, "coins" | "status" | "spot" | "expiries" | "targets" | "picks" | "want" | "answer">;

/** What the end-of-trade fee does to a quote: profit, break-even and the payoff line. */
export function afterEndFee(q: SpreadQuote, fee: OptionFeed["endFee"]): { quote: SpreadQuote; endFee: number; profitAt: (x: number) => number } {
  const up = q.legs.dir === "up", { K1, K2 } = q.legs;
  const spec: PayoffSpec = { dir: q.legs.dir, K1, K2, n: q.n, cost: q.cost, fees: q.fees };
  const pays = (K: number, x: number) => Math.max(0, up ? x - K : K - x);
  const feeAt = (x: number) => q.n * (fee(x, pays(K1, x)) + fee(x, pays(K2, x)));
  const pnl = (x: number) => profitAt(spec, x) - feeAt(x);
  const endFee = feeAt(2 * K2 - K1); // well past the target, where both options pay out and both are charged
  let breakeven = q.breakeven;
  for (let i = 0; i < 20; i++) breakeven = (up ? 1 : -1) * ((q.cost + q.fees + feeAt(breakeven)) / q.n) + K1;
  return { quote: { ...q, maxProfit: q.n * spreadValue(spec, K2) - q.cost - q.fees - endFee, breakeven }, endFee, profitAt: pnl };
}

export function feedMarket(feed: OptionFeed, now: () => number): FeedMarket {
  let w: Want = { coin: "ETH", dir: "up", target: null, expiryKey: null, risk: 0 };
  const ins = () => feed.instruments(w.coin) ?? [];
  const expiries = () => expiriesFor(ins(), now());
  const book = (key = w.expiryKey) => (key ? feed.prices(w.coin, key) : null);
  const spot = () => {
    const b = book();
    return (b && spotOf(b.tk).spot) ?? feed.coins().find((c) => c.id === w.coin)?.price ?? null;
  };
  const targets: FeedMarket["targets"] = (dir, key) => {
    const b = book(key), sp = b && spotOf(b.tk).spot;
    return b && sp ? targetsFor(ins(), b.tk, sp, dir, key, now()) : [];
  };
  const stale = () => {
    const b = book();
    return !b || now() - b.at > QUOTE_MAX_AGE_MS;
  };
  return {
    coins: feed.coins,
    want(next) {
      w = next;
      feed.watch(w.coin, w.expiryKey);
    },
    status() {
      if (feed.link() !== "open") return { ok: false, down: feed.link() !== "connecting", text: feed.link() === "connecting" ? `Connecting to ${feed.name}…` : `Can’t reach ${feed.name}. Trying again…` };
      const all = feed.instruments(w.coin);
      if (all && !expiries().length) return { ok: false, text: `${feed.name} has no ${w.coin} options on sale right now` };
      if (w.expiryKey === null) return { ok: !!all, text: all ? `${feed.name} is connected` : "Getting the dates on sale…" };
      const b = book();
      if (!b || !Object.keys(b.tk).length) return { ok: false, text: "Getting live prices…" };
      if (stale()) return { ok: false, text: "These prices are old. Getting new ones…" };
      return { ok: true, text: `${feed.name} real prices, ${Math.max(0, Math.round((now() - b.at) / 1000))}s ago` };
    },
    spot,
    expiries,
    targets,
    picks(dir, key) {
      const b = book(key), sp = b && spotOf(b.tk).spot, ex = expiries().find((x) => x.key === key);
      if (!b || !sp || !ex) return [];
      return pickTargets(targets(dir, key), smileFor(ins(), b.tk, key, dir === "up" ? "C" : "P"), sp, dir, yearsUntil(ex.expiryMs, now()));
    },
    answer() {
      const b = book(), ex = expiries().find((x) => x.key === w.expiryKey);
      if (!b || stale() || !ex) return { quote: null, fail: "no-data", profitAt: null };
      const q = liveQuote({ ...w, asset: w.coin as Asset }, ins(), b.tk, ex.expiryMs, now());
      if (!q.quote) return { quote: null, fail: q.fail, smallest: q.smallest, profitAt: null };
      const a = afterEndFee(q.quote, feed.endFee);
      if (!(a.quote.maxProfit > 0)) return { quote: null, fail: "no-edge", profitAt: null };
      return { ...a, fail: null, bookLimited: q.bookLimited, odds: oddsFor(a.quote, ins(), b.tk, now()) };
    },
  };
}
