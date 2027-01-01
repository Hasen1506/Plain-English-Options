import fc from "fast-check";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import pub from "../fixtures/testnet-public.json" with { type: "json" };
import { parseInstruments, parseTickers } from "../../src/lib/ticker.ts";
import { expiriesFor, pickTargets, smileFor, spotOf, targetsFor } from "../../src/lib/market.ts";
import { quoteForRisk, selectSpread } from "../../src/lib/spread.ts";
import { yearsUntil } from "../../src/lib/pricing.ts";
import { checkTrade, readTip } from "../../src/start/charges.ts";

describe("check my trade", () => {
  const t = { call: true, strike: 25500, price: 250, lots: 1, size: 65, brokerage: 20 };
  it("matches the charge list worked by hand", () => {
    const c = checkTrade(t)!;
    // 250 × 65 = 16,250 premium; exchange+SEBI 5.79; GST 18% on 25.79 = 4.64; stamp 0.49; ₹23.60 at expiry
    expect(c.premium).toBe(16250);
    expect(c.maxLoss).toBeCloseTo(16250 + 20 + 5.789875 + 4.6421775 + 0.4875 + 23.6, 4);
  });
  it("breakeven is where profit is zero, and nothing loses more than maxLoss", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.integer({ min: 1000, max: 90000 }), fc.integer({ min: 1, max: 900 }), fc.integer({ min: 1, max: 50 }), fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 120000 }), (call, strike, price, lots, brokerage, level) => {
        const c = checkTrade({ call, strike, price, lots, size: 65, brokerage });
        if (!c) return;
        expect(Math.abs(c.profitAt(c.breakeven))).toBeLessThan(0.01);
        expect(c.profitAt(level)).toBeGreaterThanOrEqual(-c.maxLoss);
        expect(c.exitPrice).toBeGreaterThan(price);
      }),
    );
  });
  it("refuses numbers that make no trade", () => {
    for (const bad of [{ price: 0 }, { strike: NaN }, { lots: 0 }, { brokerage: -1 }]) expect(checkTrade({ ...t, ...bad })).toBeNull();
    expect(checkTrade({ ...t, call: false, strike: 100, price: 200 })).toBeNull();
  });
  it("reads tips, and says no to what it does not cover", () => {
    expect(readTip("BANKNIFTY 58,500 PE buy at 320.5 tgt 400, 2 lots")).toMatchObject({ ok: true, index: "bank", call: false, strike: 58500, price: 320.5 });
    expect(readTip("nifty 25500 ce").ok && readTip("nifty 25500 ce")).toMatchObject({ price: null, lots: 1 });
    for (const no of ["", "sell nifty 25500 ce @ 100", "ETH 3000 call", "sensex 80000 ce", "hello"]) expect(readTip(no).ok).toBe(false);
    const why = (t: string) => { const r = readTip(t); return r.ok ? "" : r.note; };
    for (const t of ["exit NIFTY 25500 CE at 90", "book profit NIFTY 25500 CE"]) expect(why(t), t).toContain("close a trade");
    for (const t of ["MIDCAP NIFTY 12000 CE 90", "FINNIFTY 24000 CE"]) expect(why(t), t).toContain("only covers Nifty 50 and Bank Nifty");
    expect(why("buy NIFTY 25500 CE 100 sell 25700 CE 40")).toContain("more than one option");
    // a share's tip is never read as an index, whatever else the message says
    for (const no of ["BUY RELIANCE 1500 CE 22", "1500 CE 22", "FINNIFTY 24000 CE", "MIDCAP NIFTY 12000 CE 90", "exit NIFTY 25500 CE at 90", "NIFTY 25500 CE exit at 90", "Hedge: buy NIFTY 25500 CE 100 sell 25700 CE 40", "MIDCPNIFTY 12000 PE at 90", "Nifty is weak today, buy TCS 4000 PE at 50"]) expect(readTip(no).ok, no).toBe(false);
    for (const [t, index] of [["limit NIFTY 25500 CE buy at 100", "nifty"], ["buy nifty 25500 ce at 90, sell at 120", "nifty"], ["Buy Nifty 30 Jan 25500 CE @ 250", "nifty"], ["NIFTY 50 25500 CE at 250", "nifty"], ["bank nifty 29th jan 58500 pe 320", "bank"], ["nifty bank weekly 58500 ce", "bank"]]) expect(readTip(t!), t).toMatchObject({ ok: true, index });
  });
});

describe("find me a trade", () => {
  const now = pub.recordedAt;
  const frames = pub.frames as { method: string; params: Record<string, unknown>; result: unknown }[];
  const eth = (m: string) => frames.filter((f) => f.method === m && f.params.currency === "ETH");
  const ins = parseInstruments(eth("public/get_all_instruments")[0]!.result);
  const exs = expiriesFor(ins, now);
  const tk = (key: string) => parseTickers(eth("public/get_tickers").find((f) => String(f.params.expiry_date) === key)?.result);
  const live = exs.map((e) => ({ e, t: tk(e.key) })).filter((x) => Object.keys(x.t).length);

  it("never costs more than the limit, and aims only at listed prices", () => {
    expect(live.length).toBeGreaterThan(0);
    let quoted = 0;
    fc.assert(
      fc.property(fc.constantFrom(...live), fc.constantFrom("up" as const, "down" as const), fc.nat(30), fc.integer({ min: 1, max: 20000 }), ({ e, t }, dir, pick, risk) => {
        const spot = spotOf(t).spot!, all = targetsFor(ins, t, spot, dir, e.key, now);
        if (!all.length) return;
        const target = all[pick % all.length]!;
        const sel = selectSpread(ins, t, spot, target, dir, e.key, now);
        expect(sel.ok).toBe(true);
        if (!sel.ok) return;
        expect(sel.legs.K2).toBe(target);
        const r = quoteForRisk(sel.legs, risk);
        if (!r.ok) {
          if (r.reason === "risk-too-small") expect(r.smallest!).toBeGreaterThan(risk);
          return;
        }
        quoted++;
        expect(r.quote.worstLoss).toBeLessThanOrEqual(risk);
        expect(r.quote.maxLoss).toBeLessThanOrEqual(r.quote.worstLoss);
        expect(r.quote.depthOk && r.quote.priced === "book").toBe(true);
        expect(r.quote.maxProfit).toBeGreaterThan(-r.quote.maxLoss);
      }),
      { numRuns: 400 },
    );
    expect(quoted).toBeGreaterThan(20);
  });
  it("offers up to three targets on the right side, nearest first", () => {
    for (const { e, t } of live)
      for (const dir of ["up", "down"] as const) {
        const spot = spotOf(t).spot!, all = targetsFor(ins, t, spot, dir, e.key, now);
        const p = pickTargets(all, smileFor(ins, t, e.key, dir === "up" ? "C" : "P"), spot, dir, yearsUntil(e.expiryMs, now));
        expect(p.length).toBeLessThanOrEqual(3);
        expect(p.every((k) => all.includes(k) && (dir === "up" ? k > spot : k < spot))).toBe(true);
        expect([...p].sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot))).toEqual(p);
      }
  });
});

describe("public page", () => {
  it("cannot reach network, wallet or order code", () => {
    const seen = new Set<string>();
    const walk = (f: string) => {
      if (seen.has(f)) return;
      seen.add(f);
      if (!f.endsWith(".ts")) return;
      for (const m of readFileSync(f, "utf8").matchAll(/^import (?!type )[^;]*?"(\.[^"]+)";/gm)) walk(resolve(dirname(f), m[1]!));
    };
    walk(resolve("src/check.ts"));
    expect([...seen].filter((f) => /\/(net|venues|ui)\//.test(f))).toEqual([]);
    for (const f of seen) expect(readFileSync(f, "utf8")).not.toMatch(/WebSocket|fetch\(|ethereum|wss?:\/\//);
  });
});
