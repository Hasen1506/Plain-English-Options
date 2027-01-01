import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { initialState, reduce, type Action, type BuilderState } from "../../src/lib/state.ts";
import { ASSETS } from "../../src/config.ts";
import { expiryLabel, money, movePct, pct, price } from "../../src/lib/format.ts";

const num = fc.oneof(fc.double(), fc.double({ min: -1e7, max: 1e7, noNaN: true }));
const key = fc.constantFrom("20261016", "20261127", "20261225");
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ type: fc.constant("find" as const), asset: fc.constantFrom(...ASSETS), dir: fc.constantFrom("up" as const, "down" as const), target: fc.option(num), expiryKey: fc.option(key), risk: num }),
  fc.record({ type: fc.constant("expiries" as const), list: fc.array(fc.record({ key, days: fc.integer({ min: 0, max: 400 }) }), { maxLength: 5 }) }),
  fc.record({ type: fc.constant("spot" as const), spot: fc.double() }),
);
const good = (v: number) => Number.isFinite(v) && v > 0;
const valid = (s: BuilderState) => good(s.risk) && (s.target === null || good(s.target)) && (s.dir === "up" || s.dir === "down") && ASSETS.includes(s.asset);
const find = (o: Partial<Extract<Action, { type: "find" }>>): Action => ({ type: "find", asset: "ETH", dir: "up", target: null, expiryKey: null, risk: 100, ...o });

describe("what the user wants to trade", () => {
  it("any sequence of actions keeps the state valid", () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 40 }), (acts) => {
        let s = initialState();
        for (const a of acts) {
          s = reduce(s, a);
          if (!valid(s)) return false;
        }
        return true;
      }),
      { numRuns: 3000 },
    );
  });
  it("the first live price sets a default target 15% away; a chosen target is kept exactly", () => {
    expect(reduce(initialState(), { type: "spot", spot: 2000 }).target).toBeCloseTo(2300);
    const s = reduce(initialState(), find({ target: 3123.45 }));
    expect(reduce(s, { type: "spot", spot: 2000 }).target).toBe(3123.45);
  });
  it("another coin never keeps the old coin's target or date", () => {
    const s = reduce(initialState(), find({ target: 3000, expiryKey: "20261127" }));
    expect(reduce(s, find({}))).toMatchObject({ target: 3000, expiryKey: "20261127" });
    expect(reduce(s, find({ asset: "SOL" }))).toMatchObject({ target: null, expiryKey: null });
  });
  it("expiries: keeps the chosen date if still listed, else picks the one nearest 45 days", () => {
    let s = reduce(initialState(), { type: "expiries", list: [{ key: "a", days: 8 }, { key: "b", days: 50 }, { key: "c", days: 170 }] });
    expect(s.expiryKey).toBe("b");
    s = reduce(s, find({ expiryKey: "c" }));
    s = reduce(s, { type: "expiries", list: [{ key: "c", days: 169 }, { key: "b", days: 49 }] });
    expect(s.expiryKey).toBe("c");
  });
});

describe("format", () => {
  it("money/price/pct", () => {
    expect(money(1595.4)).toBe("$1,595");
    expect(money(-12.5)).toBe("−$12.50");
    expect(price(96841.2)).toBe("$96,841");
    expect(price(0.7123)).toBe("$0.712");
    expect(price(null)).toBe("…");
    expect(pct(0.204)).toBe("20%");
    expect(movePct(100, 115)).toEqual({ text: "↑15%", down: false });
  });
  it("expiry labels", () => {
    const now = Date.UTC(2026, 9, 8);
    expect(expiryLabel("20261127", Date.UTC(2026, 10, 27, 8), now)).toMatchObject({ short: "Nov 27", long: "Nov 27, 2026", kind: "monthly", days: 50 });
    expect(expiryLabel("20261225", Date.UTC(2026, 11, 25, 8), now).kind).toBe("quarterly");
    expect(expiryLabel("20261016", Date.UTC(2026, 9, 16, 8), now).kind).toBe("weekly");
    expect(expiryLabel("20270326", Date.UTC(2027, 2, 26, 8), now).short).toBe("Mar 26 2027");
  });
});
