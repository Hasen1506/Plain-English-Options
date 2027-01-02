import { describe, expect, it } from "vitest";
import { compareHtml, perpPositionsHtml, type CompareRow } from "../../src/ui/perpViews.ts";
import { HL_STATUS } from "../../src/venues/hyperliquid/index.ts";

const row = (o: Partial<CompareRow>): CompareRow => ({ venueIdx: 0, venue: "Derive", listed: true, loading: false, mark: 2500, fundingRate: 0.00001, taker: 0.0003, maker: 0.0001, maxLeverage: 10, minOrder: "$10", selected: true, ...o });

describe("venue status in the comparison table (no venue looks proven when it is not)", () => {
  it("a coming-soon venue shows no price, fee or minimum, and cannot be picked", () => {
    const html = compareHtml("ETH", [row({}), row({ venueIdx: 1, venue: "Soon", listed: false, comingSoon: true, mark: null, taker: null, maker: null, minOrder: null, selected: false, note: "not ready" })]);
    const soon = html.slice(html.indexOf('data-cmp="1"'));
    expect(soon).toContain("coming soon: not ready");
    expect(soon).not.toContain("data-cmp-pick");
    expect(soon.split("</tr>")[0]).not.toMatch(/\$|%|×/);
  });
  it("a usable venue's caveat is printed under its name", () => {
    const html = compareHtml("ETH", [row({}), row({ venueIdx: 1, venue: "Hyperliquid", selected: false, note: HL_STATUS.tag })]);
    expect(html).toContain("<small>not live-tested</small>");
  });
  it("Hyperliquid is flagged as not live-tested until a real testnet round trip is recorded", () => {
    expect(HL_STATUS.usable).toBe(true);
    expect(HL_STATUS.tag).toBe("not live-tested");
    expect(HL_STATUS.detail).toMatch(/not yet placed a real Hyperliquid order/);
  });
});

describe("take-profit and stop-loss", () => {
  it("says when one is left over from a closed trade, and stays quiet while the trade is open", () => {
    const t = { orderId: "1", instrument: "HYPE-PERP", direction: "sell" as const, amount: 2.09, triggerType: "stoploss", triggerPrice: 70.617, limitPrice: 68.5, status: "untriggered" };
    const html = (positions: unknown[]) => perpPositionsHtml({ sub: { id: 1, value: 983, maintenanceMargin: 983, positions } as never, triggers: [t], tickers: {} });
    expect(html([])).toContain("Left over from a trade that is closed: HYPE-PERP");
    expect(html([{ instrument: "HYPE-PERP", instrumentType: "perp", amount: 2.09, averagePrice: 71.7, markPrice: 71.9, unrealizedPnl: 0.4, cumulativeFunding: 0, pendingFunding: 0, liquidationPrice: null }])).not.toContain("looseTriggers");
  });
});

describe("an account that is being liquidated", () => {
  it("says so, without a future liquidation price or money left (practice account, 2027-01-01)", () => {
    const pos = { instrument: "ETH-PERP", instrumentType: "perp", amount: 0.359, averagePrice: 1609.97, markPrice: 1568.6, unrealizedPnl: -14.85, cumulativeFunding: -0.07, pendingFunding: 0, liquidationPrice: null };
    const html = perpPositionsHtml({ sub: { id: 1, value: 22.43, maintenanceMargin: -5.73, underLiquidation: true, positions: [pos] } as never, triggers: [], tickers: {} });
    expect(html).toContain("Derive is liquidating this account");
    expect(html).toContain("Adding enough money stops it");
    expect(html).not.toContain("data-perp-close"); // Derive answers 11027 "Subaccount undergoing liquidation"
    expect(html).toContain("$5.73 past the liquidation point");
    expect(html).toContain(">now</td>");
    expect(html).not.toContain("left before liquidation");
  });
});
