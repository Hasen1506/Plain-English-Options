import { describe, expect, it } from "vitest";
import { axisHtml, chartSvg, connectEmptyHtml, describeOption, historyHtml, pairSpreads, portfolioHtml, resultHtml, reviewHtml, ringHtml, soldText } from "../../src/ui/views.ts";
import { quoteSpread } from "../../src/lib/spread.ts";
import { mkInst, mkTicker } from "./gen.ts";
import type { OrderOutcome, SpreadResult } from "../../src/net/trader.ts";
import type { Position } from "../../src/lib/ticker.ts";

const pos = (instrument: string, amount: number): Position => ({ instrument, amount, averagePrice: 1, markPrice: 1, unrealizedPnl: 0, totalFees: 0, instrumentType: "option", liquidationPrice: null, cumulativeFunding: 0, pendingFunding: 0, leverage: null, realizedPnl: 0 });
const M = { maintenanceMargin: 0, collateralsValue: 0, underLiquidation: false };

describe("views", () => {
  it("pairs a long and short of the same expiry/type into a spread", () => {
    const r = pairSpreads([pos("ETH-20261016-2600-C", 1), pos("ETH-20261016-2700-C", -1), pos("BTC-20261016-90000-P", 2)]);
    expect(r.pairs.map(([a, b]) => [a.instrument, b.instrument])).toEqual([["ETH-20261016-2600-C", "ETH-20261016-2700-C"]]);
    expect(r.singles.map((p) => p.instrument)).toEqual(["BTC-20261016-90000-P"]);
  });
  it("two trades that share a contract stay two spreads, as the plans say, and nothing is lost", () => {
    const [L, A, B] = ["ETH-20270104-1600-C", "ETH-20270104-1650-C", "ETH-20270104-1700-C"];
    const all = [{ ...pos(L, 3.21), unrealizedPnl: -3.21 }, pos(A, -1.83), pos(B, -1.38)];
    for (const plans of [[], [{ long: L, short: B, n: 1.38 }, { long: L, short: A, n: 1.83 }]]) {
      const r = pairSpreads(all, plans);
      expect(r.singles).toEqual([]);
      expect(new Map(r.pairs.map(([a, b]) => [b.instrument, +a.amount.toFixed(9)]))).toEqual(new Map([[A, 1.83], [B, 1.38]]));
      expect(r.pairs.reduce((s, [a]) => s + a.unrealizedPnl, 0)).toBeCloseTo(-3.21, 9);
    }
    // bought more than was sold: the rest stands alone
    const extra = pairSpreads([pos(L, 2), pos(A, -0.5)]);
    expect(extra.pairs.map(([a, b]) => [a.amount, b.amount])).toEqual([[0.5, -0.5]]);
    expect(extra.singles.map((p) => p.amount)).toEqual([1.5]);
  });
  it("escapes everything that comes from the network", () => {
    const html = portfolioHtml({ id: 1, riskUniverse: 1, managerId: 1, value: 1, ...M, initialMargin: 0, positions: [pos('<img src=x onerror="1">', 1)], openOrders: [] }, "Testnet", true);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
  it("review shows the create-subaccount hint when no subaccount is in the asset's universe", () => {
    const L = mkInst({ strike: 2500, type: "C" }), S = mkInst({ strike: 3000, type: "C" });
    const r = quoteSpread({ dir: "up", long: { instrument: L, ticker: mkTicker({ ask: 233.7 }), side: "buy" }, short: { instrument: S, ticker: mkTicker({ bid: 58.3 }), side: "sell" }, K1: 2500, K2: 3000, width: 500 }, 1000);
    if (!r.ok) throw new Error();
    const m = { q: r.quote, asset: "ETH", target: 3000, dateLong: "Nov 27, 2026", probability: 0.2, netName: "Testnet", mainnet: false, subs: [{ id: 87138, riskUniverse: 0, managerId: 0, value: 0, initialMargin: 0, ...M, positions: [], openOrders: [] }], selectedSub: null, assetRU: 1, connected: true, balance: null, plan: { up: 0.5, down: 0.5 }, preTrade: null, createUrl: "https://testnet.app.derive.xyz" };
    expect(reviewHtml(m)).toContain('id="noSubHint"');
    expect(reviewHtml({ ...m, subs: [{ ...m.subs[0]!, id: 87139, riskUniverse: 1 }] })).not.toContain('id="noSubHint"');
    expect(reviewHtml({ ...m, mainnet: true })).toContain("This is real money");
  });
  it("names option legs in plain words, and leaves other names alone", () => {
    expect(describeOption("ETH-20261127-2500-C")).toEqual({ asset: "ETH", date: "Nov 27", strike: 2500, type: "C" });
    expect(describeOption("ADA-20261030-0_25-P")).toEqual({ asset: "ADA", date: "Oct 30", strike: 0.25, type: "P" });
    expect(describeOption("ETH-PERP")).toBeNull();
    expect(describeOption("ETH-20261327-2500-C")).toBeNull();
  });
  it("portfolio: one card per spread with both legs, a single empty state without a wallet", () => {
    const sub = { id: 1, riskUniverse: 1, managerId: 1, value: 1, ...M, initialMargin: 0, positions: [pos("ETH-20261127-2500-C", 1), pos("ETH-20261127-3000-C", -1)], openOrders: [] };
    const html = portfolioHtml(sub, "Testnet", true);
    expect(html.match(/class="x-pos"/g)).toHaveLength(1);
    expect(html.match(/data-leg/g)).toHaveLength(2);
    expect(html).toContain("ETH goes up to $3,000");
    expect(html).toContain('data-close-spread="ETH-20261127-2500-C|ETH-20261127-3000-C"');
    const empty = portfolioHtml(null, "Testnet", false);
    expect(empty.match(/class="x-card/g)).toHaveLength(1);
    expect(empty).toContain("data-connect");
    expect(empty).toBe(connectEmptyHtml("portfolio"));
    const h = historyHtml({ connected: false, netName: "Mainnet", subId: null, spreads: [], closedSingles: [], trades: [], orders: [], loading: false, error: null });
    expect(h).toContain("historyEmpty");
  });
  it("history: halves that were sold back count in the total too", () => {
    const leg = (instrument: string, pnl: number) => ({ instrument, bought: 1, sold: 1, net: 0, cash: 0, fees: 0, pnl, firstSide: "buy" as const, openedAt: 1, closedAt: 2 });
    const long = leg("ETH-20270129-1600-C", -5), short = leg("ETH-20270129-1700-C", -4.74);
    const h = historyHtml({ connected: true, netName: "Testnet", subId: 1, spreads: [{ long, short, size: 1, pnl: -9.74, fees: 2.22, openedAt: 1, closedAt: 2, heldToEnd: false }], closedSingles: [leg("ETH-20270103-1575-P", -12.87)], trades: [], orders: [], loading: false, error: null });
    expect(h).toContain("−$22.61</b> (after fees)");
  });
  it("review: wallet row, collapsible contracts, axis under the strikes, countdown ring", () => {
    const L = mkInst({ strike: 2500, type: "C" }), S = mkInst({ strike: 3000, type: "C" });
    const r = quoteSpread({ dir: "up", long: { instrument: L, ticker: mkTicker({ ask: 233.7 }), side: "buy" }, short: { instrument: S, ticker: mkTicker({ bid: 58.3 }), side: "sell" }, K1: 2500, K2: 3000, width: 500 }, 1000);
    if (!r.ok) throw new Error();
    const m = { q: r.quote, asset: "ETH", target: 3000, dateLong: "Nov 27, 2026", probability: 0.2, netName: "Testnet", mainnet: false, subs: [], selectedSub: null, assetRU: 1, connected: false, balance: null, plan: { up: 0.5, down: 0.5 }, preTrade: null, createUrl: "" };
    expect(reviewHtml(m)).toContain("Not connected");
    const on = reviewHtml({ ...m, connected: true, wallet: "0x95B0000000000000000000000000000000008Da8" });
    expect(on).toContain("0x95B0…8Da8");
    expect(on).toMatch(/<details class="x-ctr" id="contracts"><summary>More details/);
    expect(on.slice(0, on.indexOf('id="contracts"'))).not.toMatch(/margin|strike|spread|subaccount|unwind/i); // trading words only under "More details"
    const ch = chartSvg(r.quote);
    const ax = axisHtml(r.quote, ch.from, ch.to);
    expect(ax.match(/<span/g)).toHaveLength(4);
    const lefts = [...ax.matchAll(/left:([\d.]+)%/g)].map((x) => Number(x[1]));
    expect(lefts[0]).toBeLessThan(lefts[1]!);
    expect(lefts[1]).toBeLessThan(100);
    expect(ringHtml(10)).toContain('stroke-dashoffset="0.00"');
    expect(ringHtml(0)).toMatch(/stroke-dashoffset="69\.1/);
    expect(ringHtml(4)).toContain("<b>4</b>");
  });

  const order = (direction: "buy" | "sell", filled: number, avgPrice: number, fee = 1, error: string | null = null): OrderOutcome => ({ instrument: "ETH-20261127-2500-C", direction, amount: 2, orderId: "x", status: "filled", filled, avgPrice, fee, fills: [], error });
  it("says what a sale brought back and what the trade won or lost", () => {
    const both = [order("buy", 2, 10), order("sell", 2, 50)]; // −20 −1 and +100 −1
    expect(soldText(both, [-2, 2], 90)).toBe("Sold. You got back $78.00. You lost $12.00 on this trade, fees included.");
    expect(soldText(both, [-2, 2], 60)).toBe("Sold. You got back $78.00. You made $18.00 on this trade, fees included.");
    expect(soldText([order("buy", 2, 10)], [-2, 2], 90)).toContain("Only part of it was sold. You still own the rest");
    expect(soldText([order("sell", 1, 50)], [2], 90)).toContain("Only part of it was sold");
    expect(soldText([order("buy", 0, 0, 0, "no liquidity")], [-2, 2], 90)).toBe("Nothing was sold: no liquidity. You still own the trade. Try again in a moment.");
  });
  it("says what an undone trade cost, and never that a half trade is fine", () => {
    const r: SpreadResult = { status: "unwound", long: order("buy", 2, 50), short: null, unwind: order("sell", 2, 44), fees: 2, netDebit: 12, message: "" };
    expect(resultHtml(r, "Nov 27")).toContain("It cost you $14.00 to undo.");
    expect(resultHtml({ ...r, status: "exposed" }, "Nov 27")).toContain("You still own one option");
  });
});
