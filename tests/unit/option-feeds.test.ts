// Deribit and Delta India price feeds, on real frames recorded 2027-01-01.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import fx from "../fixtures/option-feeds.json" with { type: "json" };
import { parseDeltaProduct, parseDeltaTicker } from "../../src/venues/options/delta.ts";
import { parseDeribitInstrument, parseDeribitTicker } from "../../src/venues/options/deribit.ts";
import { afterEndFee, feedMarket } from "../../src/venues/options/market.ts";
import type { OptionFeed } from "../../src/venues/options/types.ts";
import type { Instrument, Ticker } from "../../src/lib/ticker.ts";

type Row = Record<string, unknown>;
const now = fx.recordedAt;
const rows = (v: unknown) => v as Row[];
const book = (raw: Row[], name: string, parse: (r: Row) => Ticker | null) => Object.fromEntries(raw.flatMap((r) => { const t = parse(r); return t ? [[String(r[name]), t]] : []; }));
const SIDES = {
  deribit: { ins: rows(fx.deribit.instruments).map(parseDeribitInstrument), tk: book(rows(fx.deribit.tickers), "instrument_name", parseDeribitTicker), fee: (x: number, p: number) => Math.min(0.00015 * x, 0.125 * p) },
  delta: { ins: rows(fx.delta.products).map(parseDeltaProduct), tk: book(rows(fx.delta.tickers), "symbol", parseDeltaTicker), fee: (x: number, p: number) => Math.min(0.000118 * x, 0.0413 * p) },
};
const fake = (id: "deribit" | "delta", at = now): OptionFeed => ({
  id, name: id, link: () => "open", watch: () => {}, endFee: SIDES[id].fee,
  coins: () => [{ id: "ETH", price: null }],
  instruments: (c) => (c === "ETH" ? (SIDES[id].ins as Instrument[]) : []),
  prices: () => ({ tk: SIDES[id].tk, at }),
});

describe.each(["deribit", "delta"] as const)("%s", (id) => {
  const { ins, tk } = SIDES[id];
  it("reads every recorded contract and price", () => {
    expect(ins.length).toBeGreaterThan(5);
    expect(ins.every((i) => i && i.currency === "ETH" && i.expiry * 1000 > now && tk[i.name])).toBe(true);
  });
  it.each(["up", "down"] as const)("finds a trade %s that stays inside the limit, end fee included", (dir) => {
    const m = feedMarket(fake(id), () => now);
    const key = m.expiries()[0]!.key;
    const want = { coin: "ETH", dir, target: null, expiryKey: key, risk: 250 };
    m.want(want);
    const far = m.picks(dir, key)[1] ?? m.targets(dir, key)[0]!;
    m.want({ ...want, target: far });
    const a = m.answer(), q = a.quote!;
    expect(a.fail).toBeNull();
    expect(q.worstLoss).toBeLessThanOrEqual(250);
    expect(a.endFee).toBeGreaterThan(0);
    const { K1, K2 } = q.legs;
    expect(a.profitAt!(q.breakeven)).toBeCloseTo(0, 6);
    expect(a.profitAt!(K1)).toBeCloseTo(-q.maxLoss, 6); // options that end worthless pay no end fee
    expect(a.profitAt!(2 * K2 - K1)).toBeCloseTo(q.maxProfit, 6);
    expect(m.status()).toEqual({ ok: true, text: `${id} real prices, 0s ago` });
  });
  it("gives no trade on old prices or an unknown coin", () => {
    const m = feedMarket(fake(id, now - 61_000), () => now);
    const key = m.expiries()[0]!.key;
    m.want({ coin: "ETH", dir: "up", target: m.targets("up", key)[0] ?? 1e6, expiryKey: key, risk: 250 });
    expect(m.answer()).toMatchObject({ quote: null, fail: "no-data" });
    expect(m.status().ok).toBe(false);
    m.want({ coin: "DOGE", dir: "up", target: 1, expiryKey: key, risk: 250 });
    expect(m.answer().quote).toBeNull();
  });
});

describe("parsing", () => {
  it("counts Delta sizes in coins, not contracts, and adds GST to its fees", () => {
    const r = rows(fx.delta.tickers)[0]!, q = r.quotes as Row;
    expect(parseDeltaTicker(r)!.askSize).toBeCloseTo(Number(q.ask_size) * 0.01, 9);
    expect(SIDES.delta.ins[0]!.takerFeeRate).toBeCloseTo(0.0001 * 1.18, 12);
  });
  it("refuses Deribit's coin-settled options, whose dollar loss is not fixed", () => {
    const r = rows(fx.deribit.instruments)[0]!;
    expect(parseDeribitInstrument({ ...r, instrument_type: "reversed", settlement_currency: "ETH" })).toBeNull();
  });
  it("survives junk", () => {
    for (const f of [parseDeribitInstrument, parseDeribitTicker, parseDeltaProduct, parseDeltaTicker]) for (const r of [{}, { strike: "x", quotes: 3 }]) expect(f(r)).toBeNull();
  });
  it("has no way to sign in or order", () => {
    for (const f of ["deribit", "delta", "market", "types"]) expect(readFileSync(`src/venues/options/${f}.ts`, "utf8")).not.toMatch(/private\/|\/v2\/orders|api-key|signature|method: "POST"|net\/(signer|trader)/);
  });
  it("leaves the maximum loss alone when there is no end fee", () => {
    const m = feedMarket({ ...fake("deribit"), endFee: () => 0 }, () => now), key = m.expiries()[0]!.key;
    m.want({ coin: "ETH", dir: "up", target: m.targets("up", key)[1]!, expiryKey: key, risk: 250 });
    const q = m.answer().quote!;
    expect(afterEndFee(q, () => 0).quote.breakeven).toBeCloseTo(q.breakeven, 9);
  });
});
