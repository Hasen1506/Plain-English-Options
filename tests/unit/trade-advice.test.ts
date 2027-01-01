// Cost warnings, the same trade across exchanges, and exit plans.
import { describe, expect, it } from "vitest";
import fc from "fast-check";
import fx from "../fixtures/option-feeds.json" with { type: "json" };
import { MAX_COST_SHARE, closeNowCost, entryCost } from "../../src/lib/costs.ts";
import { oddsFor } from "../../src/lib/market.ts";
import { holdingText } from "../../src/ui/perpViews.ts";
import { addPlan, held, reached, readPlans, type Plan } from "../../src/lib/plan.ts";
import { quoteForRisk, selectSpread, type SpreadQuote } from "../../src/lib/spread.ts";
import type { Instrument, Position, Ticker } from "../../src/lib/ticker.ts";
import { compare, type Side } from "../../src/venues/options/compare.ts";
import { parseDeltaProduct, parseDeltaTicker } from "../../src/venues/options/delta.ts";
import { parseDeribitInstrument, parseDeribitTicker } from "../../src/venues/options/deribit.ts";

type Row = Record<string, unknown>;
const now = fx.recordedAt;
const book = (raw: unknown, name: string, parse: (r: Row) => Ticker | null) => Object.fromEntries((raw as Row[]).flatMap((r) => { const t = parse(r); return t ? [[String(r[name]), t]] : []; }));
const list = (raw: unknown, parse: (r: Row) => Instrument | null) => (raw as Row[]).map(parse).filter((i): i is Instrument => i !== null);
const deribit: Side = { id: "deribit", name: "Deribit", endFee: (x, p) => Math.min(0.00015 * x, 0.125 * p), data: { ins: list(fx.deribit.instruments, parseDeribitInstrument), tk: book(fx.deribit.tickers, "instrument_name", parseDeribitTicker) } };
const delta: Side = { id: "delta", name: "Delta India", endFee: (x, p) => Math.min(0.000118 * x, 0.0413 * p), data: { ins: list(fx.delta.products, parseDeltaProduct), tk: book(fx.delta.tickers, "symbol", parseDeltaTicker) } };

function quote(s: Side, target: number, risk = 250): SpreadQuote {
  const { ins, tk } = s.data!;
  const sel = selectSpread(ins, tk, 1613, target, "up", ins[0]!.expiryKey, now);
  if (!sel.ok) throw new Error(sel.reason);
  const r = quoteForRisk(sel.legs, risk);
  if (!r.ok) throw new Error(r.reason);
  return r.quote;
}

describe("chances and holding costs", () => {
  it("any profit is likelier than the full win, and both are real chances", () => {
    const q = quote(deribit, 1750), o = oddsFor(q, deribit.data!.ins, deribit.data!.tk, now);
    expect(o.any!).toBeGreaterThan(o.full!);
    expect(o.full!).toBeGreaterThan(0);
    expect(o.any!).toBeLessThan(1);
    expect(oddsFor(q, deribit.data!.ins, {}, now)).toEqual({ any: null, full: null });
  });
  it("says what holding a future costs in dollars, never $0.00", () => {
    expect(holdingText(-0.005)).toBe("You pay about $0.12 a day, about $3.60 a month");
    expect(holdingText(0.005)).toContain("You receive");
    expect(holdingText(-0.0001)).toBe("You pay under $0.01 a day, about $0.07 a month");
    expect(holdingText(0)).toBe("Nothing right now");
    expect(holdingText(null)).toBe("—");
  });
});

describe("what it costs to get in", () => {
  it("counts fees and the gap to the fair price, and stops above the limit", () => {
    const q = quote(deribit, 1750), c = entryCost(q);
    const fair = q.n * (q.legs.long.ticker.mark - q.legs.short.ticker.mark);
    expect(c.cost).toBeCloseTo(q.maxLoss - fair, 6);
    expect(c.tooMuch).toBe(false);
    expect(entryCost({ ...q, fees: q.maxLoss * MAX_COST_SHARE }).tooMuch).toBe(true);
    expect(entryCost(q, q.maxLoss).tooMuch).toBe(true);
  });
  it("closing straight away loses both gaps and both lots of fees", () => {
    const q = quote(deribit, 1750), l = q.legs.long.ticker, s = q.legs.short.ticker;
    expect(closeNowCost(q)).toBeCloseTo(q.n * (l.ask - l.bid + s.ask - s.bid) + 2 * q.fees, 6);
    expect(closeNowCost(q)!).toBeGreaterThan(entryCost(q).cost);
    expect(closeNowCost({ ...q, legs: { ...q.legs, short: { ...q.legs.short, ticker: { ...s, ask: 0 } } } })).toBeNull();
  });
  it("without a fair price it counts only the fees", () => {
    const q = quote(deribit, 1750), t = { ...q.legs.long.ticker, mark: 0 };
    expect(entryCost({ ...q, legs: { ...q.legs, long: { ...q.legs.long, ticker: t } } }).cost).toBeCloseTo(q.fees, 9);
  });
});

describe("the same trade on every exchange", () => {
  it("compares one size both can sell, cheapest first", () => {
    const q = quote(deribit, 1750), c = compare(q, "deribit", [deribit, delta], now)!;
    expect(Number(c.size)).toBeLessThanOrEqual(q.n);
    expect(Number(c.size) * 10).toBeCloseTo(Math.round(Number(c.size) * 10), 9); // Deribit sells in tenths
    expect(c.rows).toHaveLength(2);
    expect(c.rows[0]!.total!).toBeLessThanOrEqual(c.rows[1]!.total!);
    expect(c.best).toBe(c.rows[0]!.id);
    expect(c.rows.find((r) => r.id === "delta")!.endsLater).toBe(4); // 12:00, not 08:00 UTC
    // the other way round, the same size gives the same totals
    const back = compare({ ...quote(delta, 1750), amount: c.size, n: Number(c.size) }, "delta", [deribit, delta], now)!;
    expect(back.size).toBe(c.size);
    expect(back.rows.map((r) => r.total!.toFixed(6))).toEqual(c.rows.map((r) => r.total!.toFixed(6)));
  });
  it("says why an exchange has no price instead of guessing", () => {
    const q = quote(deribit, 1750);
    const none = (s: Side) => compare(q, "deribit", [deribit, s], now)!.rows.find((r) => r.id === s.id)!;
    expect(none({ ...delta, data: null })).toMatchObject({ total: null, why: "Getting prices…" });
    expect(none({ ...delta, data: { ...delta.data!, ins: delta.data!.ins.filter((i) => i.strike !== q.legs.K2) } }).why).toBe("Doesn’t sell this exact trade");
    expect(none({ ...delta, data: { ...delta.data!, ins: delta.data!.ins.map((i) => ({ ...i, minAmount: "1000" })) } }).why).toContain("Sells this from 1000 ETH");
    const thin = Object.fromEntries(Object.entries(delta.data!.tk).map(([k, t]) => [k, { ...t, askSize: 0, bidSize: 0 }]));
    expect(none({ ...delta, data: { ...delta.data!, tk: thin } }).why).toBe("Not enough on sale right now");
    expect(compare(q, "deribit", [deribit, { ...delta, data: null }], now)!.best).toBeNull();
  });
});

const plan = (o: Partial<Plan> = {}): Plan => ({ net: "testnet", sub: 1, long: "ETH-20270129-1600-C", short: "ETH-20270129-1800-C", n: 1, expiry: 2000, paid: 100, exitFee: 1, most: 100, up: 0.5, down: 0.5, at: 0, hit: null, ...o });
const pos = (instrument: string, amount: number) => ({ instrument, amount }) as Position;

describe("exit plans", () => {
  it("only the chosen lines count, and equal shares are reached symmetrically", () => {
    fc.assert(
      fc.property(fc.double({ min: -100, max: 100, noNaN: true }), (pnl) => {
        const r = reached(plan(), pnl);
        expect(r).toBe(pnl <= -50 ? "down" : pnl >= 50 ? "up" : null);
        expect(reached(plan({ up: 0, down: 0 }), pnl)).toBeNull();
      }),
    );
  });
  it("is over when the trade is closed or has ended", () => {
    const p = plan();
    expect(held(p, [pos(p.long, 1), pos(p.short, -1)])).toBe(true);
    expect(held(p, [pos(p.long, 1)])).toBe(false);
    expect(readPlans(JSON.stringify([p]), 1000)).toEqual([p]);
    expect(readPlans(JSON.stringify([p]), 3000)).toEqual([]);
  });
  it("buying more keeps one plan for the whole position", () => {
    const [p, ...rest] = addPlan([plan()], plan({ paid: 50, most: 30, up: 0.75, n: 2 }));
    expect(rest).toEqual([]);
    expect(p).toMatchObject({ paid: 150, most: 130, n: 3, up: 0.75, exitFee: 2 });
  });
  it("survives junk in storage", () => {
    for (const s of [null, "", "{", "3", "[null]", '[{"net":"testnet"}]']) expect(readPlans(s, 0)).toEqual([]);
  });
});
