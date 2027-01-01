import { describe, expect, it } from "vitest";
import { changeText, parseIndexChart, sparkPath, sparkSvg, indexChartParams } from "../../src/lib/spark.ts";
import rec from "../fixtures/index-chart-testnet.json" with { type: "json" };

describe("sparklines", () => {
  it("parses recorded testnet index candles oldest first", () => {
    const eth = parseIndexChart((rec.series as Record<string, unknown>).ETH);
    expect(eth.length).toBe(24);
    expect(eth.every((p) => p > 100)).toBe(true);
  });
  it("drops junk and sorts by time", () => {
    expect(parseIndexChart([{ close_price: "2", timestamp: 2 }, { close_price: "x", timestamp: 3 }, { close_price: "1", timestamp: 1 }, null])).toEqual([1, 2]);
    expect(parseIndexChart({ error: "nope" })).toEqual([]);
  });
  it("draws nothing without data, a path inside the box with data", () => {
    expect(sparkPath([])).toBeNull();
    expect(sparkPath([5])).toBeNull();
    expect(sparkSvg([])).toBe("");
    const d = sparkPath([1, 3, 2], 60, 20)!;
    for (const [, x, y] of d.matchAll(/[ML]([\d.]+) ([\d.]+)/g)) {
      expect(+x!).toBeGreaterThanOrEqual(0);
      expect(+x!).toBeLessThanOrEqual(60);
      expect(+y!).toBeGreaterThanOrEqual(0);
      expect(+y!).toBeLessThanOrEqual(20);
    }
    expect(sparkSvg([1, 2])).toContain("#22a45a");
    expect(sparkSvg([2, 1])).toContain("#d0453a");
  });
  it("formats the 24h change without a sign on a flat 0.0", () => {
    expect(changeText(0.0123)).toBe("+1.2%");
    expect(changeText(-0.007)).toBe("-0.7%");
    expect(changeText(0.0001)).toBe("0.0%");
    expect(changeText(-0.0001)).toBe("0.0%");
  });
  it("asks for the last 24 h of hourly candles in seconds", () => {
    expect(indexChartParams("ETH", 1_791_451_828_000)).toEqual({ currency: "ETH", start_timestamp: 1_791_365_428, end_timestamp: 1_791_451_828, period: 3600 });
  });
});
