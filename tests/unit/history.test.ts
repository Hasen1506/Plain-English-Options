import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { closedSpreads, parseOrders, parseSettlements, parseTrades, settledAsTrades, summariseLegs, type TradeRow } from "../../src/lib/history.ts";

const tr = (p: Partial<TradeRow> & { instrument: string; direction: "buy" | "sell"; price: number; amount: number }, i: number): TradeRow => ({ tradeId: `t${i}`, orderId: `o${i}`, fee: 0, timestamp: 1000 + i, realizedPnl: null, ...p });

describe("history parsing", () => {
  it("parses trade and order history frames, skipping junk, newest first", () => {
    const t = parseTrades({ trades: [{ instrument_name: "ETH-20261016-2600-C", direction: "buy", trade_price: "51.5", trade_amount: "1", trade_fee: "1.27", timestamp: 5, trade_id: "a", order_id: "x" }, { instrument_name: "X", trade_amount: "0" }, null, { instrument_name: "ETH-20261016-2700-C", direction: "sell", trade_price: "17.7", trade_amount: "1", trade_fee: "1.28", timestamp: 6, trade_id: "b" }] });
    expect(t.map((x) => x.tradeId)).toEqual(["b", "a"]);
    expect(t[1]).toMatchObject({ price: 51.5, amount: 1, fee: 1.27, direction: "buy" });
    const o = parseOrders({ orders: [{ order_id: "1", instrument_name: "I", direction: "sell", amount: "2", filled_amount: "1", limit_price: "3", average_price: "3", order_status: "cancelled", creation_timestamp: 9, label: "peo" }, { order_id: 5 }] });
    expect(o).toEqual([{ orderId: "1", instrument: "I", direction: "sell", amount: 2, filled: 1, limitPrice: 3, avgPrice: 3, status: "cancelled", timestamp: 9, label: "peo" }]);
    expect(parseTrades(null)).toEqual([]);
  });

  it("the first live testnet spread: open 2600/2700 at 51.5/17.7, close at 22.8/110.9 style numbers", () => {
    const trades = [
      tr({ instrument: "ETH-20261016-2500-C", direction: "buy", price: 114.9, amount: 0.1, fee: 0.577 }, 0),
      tr({ instrument: "ETH-20261016-2700-C", direction: "sell", price: 18.8, amount: 0.1, fee: 0.577 }, 1),
      tr({ instrument: "ETH-20261016-2700-C", direction: "buy", price: 22.8, amount: 0.1, fee: 0.577 }, 2),
      tr({ instrument: "ETH-20261016-2500-C", direction: "sell", price: 110.9, amount: 0.1, fee: 0.577 }, 3),
    ];
    const { spreads, open } = closedSpreads(trades);
    expect(open).toEqual([]);
    expect(spreads).toHaveLength(1);
    // (110.9 − 114.9) × 0.1 + (18.8 − 22.8) × 0.1 − 4 × 0.577
    expect(spreads[0]!.pnl).toBeCloseTo(-0.4 - 0.4 - 2.308, 9);
    expect(spreads[0]!.size).toBeCloseTo(0.1, 12);
    expect(spreads[0]!.long.instrument).toBe("ETH-20261016-2500-C");
  });

  it("buying the same spread again after closing it is a second row, not one bigger one", () => {
    const L = "ETH-20270129-1600-C", S = "ETH-20270129-1750-C";
    const trip = (n: number, k: number) => [
      tr({ instrument: L, direction: "buy", price: 119, amount: n, fee: 1 }, k),
      tr({ instrument: S, direction: "sell", price: 53, amount: n, fee: 1 }, k + 1),
      tr({ instrument: S, direction: "buy", price: 56, amount: n, fee: 1 }, k + 2),
      tr({ instrument: L, direction: "sell", price: 116, amount: n, fee: 1 }, k + 3),
    ];
    const reopened = trip(0.5, 8).slice(0, 2);
    const { spreads, open } = closedSpreads([...trip(0.71, 0), ...trip(1.43, 4), ...reopened]);
    expect(spreads.map((s) => s.size)).toEqual([1.43, 0.71]); // newest first
    expect(spreads[0]!.pnl).toBeCloseTo(-6 * 1.43 - 4, 9);
    expect(spreads[1]!.pnl).toBeCloseTo(-6 * 0.71 - 4, 9);
    expect(open.map((l) => l.net)).toEqual([0.5, -0.5]);
  });

  it("two spreads that share a contract stay two rows, with Derive's own numbers", () => {
    // practice account, 2027-01-01: 1600/1700 x 0.94 and 1600/1800 x 0.60, sold one after the other
    const [A, B, C] = ["ETH-20270129-1600-C", "ETH-20270129-1700-C", "ETH-20270129-1800-C"];
    const t = (instrument: string, direction: "buy" | "sell", amount: number, price: number, i: number) => tr({ instrument, direction, amount, price }, i);
    const open = [t(A, "buy", 0.94, 118.3, 0), t(B, "sell", 0.94, 70, 1), t(A, "buy", 0.6, 118.4, 2), t(C, "sell", 0.6, 40, 3)];
    const closed = [t(B, "buy", 0.94, 74, 4), t(A, "sell", 0.94, 114, 5), t(C, "buy", 0.6, 44, 6), t(A, "sell", 0.6, 114, 7)];
    const r = closedSpreads([...open, ...closed]);
    expect(r.closedSingles).toEqual([]);
    expect(r.spreads.map((s) => [s.short.instrument, +s.size.toFixed(6), +s.pnl.toFixed(4)])).toEqual([[C, 0.6, -5.04], [B, 0.94, -7.802]]);
    // held to the end instead: one payout for the combined amount
    const end = settledAsTrades(open, [{ instrument: A, amount: 1.54, value: 154, expiry: 9e6 }, { instrument: B, amount: -0.94, value: 0, expiry: 9e6 }, { instrument: C, amount: -0.6, value: 0, expiry: 9e6 }]);
    expect(end.unknown).toEqual([]);
    const held = closedSpreads([...open, ...end.closing]);
    expect(held.closedSingles).toEqual([]);
    expect(held.spreads).toHaveLength(2);
    expect(held.spreads.every((s) => s.heldToEnd)).toBe(true);
  });

  it("reads Derive's own settlement record (practice account, 2 January 2027)", () => {
    const end = { expiry: 1798876800, settlement_price: "46782.522429066358", subaccount_id: 92029 };
    const L = "BTC-20270102-49500-P", S = "BTC-20270102-48500-P";
    const raw = {
      settlements: [
        { ...end, amount: "0.0696", instrument_name: L, option_settlement_pnl: "159.260582731228", settlement_value: "189.136438936981" },
        { ...end, amount: "-0.0696", instrument_name: S, option_settlement_pnl: "-114.338138936981", settlement_value: "-119.536438936982" },
      ],
    };
    // entry prices and fees implied by Derive's P&L with and without fees
    const open = [tr({ instrument: L, direction: "buy", amount: 0.0696, price: 413, fee: 1.131056205753 }, 0), tr({ instrument: S, direction: "sell", amount: 0.0696, price: 87, fee: 0.856899999999 }, 1)];
    const r = closedSpreads([...open, ...settledAsTrades(open, parseSettlements(raw)).closing]);
    expect(r.closedSingles).toEqual([]);
    expect(r.spreads).toHaveLength(1);
    expect(r.spreads[0]!.heldToEnd).toBe(true);
    expect(r.spreads[0]!.pnl).toBeCloseTo(159.260582731228 - 114.338138936981, 1); // the app showed $44.92
  });

  it("legs that are still open are not counted as closed", () => {
    const { spreads, open } = closedSpreads([tr({ instrument: "A-20261016-1-C", direction: "buy", price: 1, amount: 1 }, 0), tr({ instrument: "A-20261016-2-C", direction: "sell", price: 0.5, amount: 1 }, 1)]);
    expect(spreads).toEqual([]);
    expect(open.map((l) => l.instrument).sort()).toEqual(["A-20261016-1-C", "A-20261016-2-C"]);
  });
});

describe("spreads held to the end", () => {
  const L = "ETH-20261016-2500-C", S = "ETH-20261016-2700-C", expiry = 1_792_137_600;
  const open = (n: number, k = 0) => [tr({ instrument: L, direction: "buy", price: 50, amount: n, fee: 1 }, k), tr({ instrument: S, direction: "sell", price: 20, amount: n, fee: 1 }, k + 1)];
  const row = (instrument_name: string, amount: number, at: number) => ({ instrument_name, amount: String(amount), expiry, settlement_price: String(at), settlement_value: String(amount * Math.max(0, at - Number(instrument_name.split("-")[2]))) });

  it("pays out what the two options were worth, less what was paid", () => {
    for (const [at, worth] of [[2400, 0], [2600, 100], [2900, 200]] as const) {
      const trades = open(2), s = settledAsTrades(trades, parseSettlements({ settlements: [row(L, 2, at), row(S, -2, at)] }));
      expect(s.unknown).toEqual([]);
      const r = closedSpreads([...trades, ...s.closing]);
      expect(r.spreads).toHaveLength(1);
      expect(r.spreads[0]).toMatchObject({ heldToEnd: true, closedAt: expiry * 1000 });
      expect(r.spreads[0]!.pnl).toBeCloseTo(2 * (worth - 30) - 2, 9);
    }
  });
  it("an earlier round trip in the same spread keeps its own row", () => {
    const first = [...open(1), tr({ instrument: L, direction: "sell", price: 60, amount: 1 }, 2), tr({ instrument: S, direction: "buy", price: 25, amount: 1 }, 3)];
    const trades = [...first, ...open(2, 4)];
    const r = closedSpreads([...trades, ...settledAsTrades(trades, parseSettlements({ settlements: [row(L, 2, 2600), row(S, -2, 2600)] })).closing]);
    expect(r.spreads.map((x) => [x.size, x.heldToEnd])).toEqual([[2, true], [1, false]]);
  });
  it("without the opening trades it says so instead of inventing a profit", () => {
    expect(settledAsTrades([], parseSettlements({ settlements: [row(L, 2, 2600), { instrument_name: "X" }, null] }))).toEqual({ closing: [], unknown: [L] });
    expect(parseSettlements(null)).toEqual([]);
  });
});

describe("P&L math (properties)", () => {
  const legArb = fc.record({
    n: fc.integer({ min: 1, max: 10_000 }).map((x) => x / 100),
    open1: fc.integer({ min: 1, max: 100_000 }).map((x) => x / 10),
    open2: fc.integer({ min: 0, max: 100_000 }).map((x) => x / 10),
    close1: fc.integer({ min: 0, max: 100_000 }).map((x) => x / 10),
    close2: fc.integer({ min: 0, max: 100_000 }).map((x) => x / 10),
    fee: fc.integer({ min: 0, max: 1000 }).map((x) => x / 100),
    k: fc.integer({ min: 1, max: 9 }),
  });

  it("a closed spread's P&L = n × ((close long − open long) − (close short − open short)) − all fees", () => {
    fc.assert(
      fc.property(legArb, ({ n, open1, open2, close1, close2, fee, k }) => {
        const L = `ETH-2026101${k}-2500-C`, S = `ETH-2026101${k}-2700-C`;
        const trades = [
          tr({ instrument: L, direction: "buy", price: open1, amount: n, fee }, 0),
          tr({ instrument: S, direction: "sell", price: open2, amount: n, fee }, 1),
          tr({ instrument: S, direction: "buy", price: close2, amount: n, fee }, 2),
          tr({ instrument: L, direction: "sell", price: close1, amount: n, fee }, 3),
        ];
        const { spreads } = closedSpreads(trades);
        const want = n * (close1 - open1 - (close2 - open2)) - 4 * fee;
        return spreads.length === 1 && Math.abs(spreads[0]!.pnl - want) < 1e-6 * Math.max(1, Math.abs(want));
      }),
      { numRuns: 1500 },
    );
  });

  it("conservation: total P&L of closed legs equals spreads + unmatched closed legs, for any shuffled history", () => {
    const histArb = fc.array(
      fc.record({ inst: fc.constantFrom("ETH-20261016-2500-C", "ETH-20261016-2700-C", "BTC-20261016-90000-P", "ETH-20261023-2500-C"), side: fc.constantFrom<"buy" | "sell">("buy", "sell"), px: fc.integer({ min: 1, max: 5000 }), amt: fc.integer({ min: 1, max: 5 }), fee: fc.integer({ min: 0, max: 50 }) }),
      { maxLength: 40 },
    );
    fc.assert(
      fc.property(histArb, (h) => {
        const trades = h.map((x, i) => tr({ instrument: x.inst, direction: x.side, price: x.px / 10, amount: x.amt / 10, fee: x.fee / 100 }, i));
        const legs = summariseLegs(trades);
        const closedTotal = legs.filter((l) => Math.abs(l.net) < 1e-9).reduce((s, l) => s + l.pnl, 0);
        const r = closedSpreads(trades);
        const parts = r.spreads.reduce((s, x) => s + x.pnl, 0) + r.closedSingles.reduce((s, l) => s + l.pnl, 0);
        const allFees = trades.reduce((s, t) => s + t.fee, 0);
        const legFees = legs.reduce((s, l) => s + l.fees, 0);
        return Math.abs(closedTotal - parts) < 1e-6 && Math.abs(allFees - legFees) < 1e-9 && r.spreads.every((s) => s.long !== s.short);
      }),
      { numRuns: 1500 },
    );
  });
});
