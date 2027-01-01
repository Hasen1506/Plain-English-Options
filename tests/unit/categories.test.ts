// Trading categories: only from venue data; display order; Derive's one gold perp.
import { describe, expect, it } from "vitest";
import { CATEGORY_LABEL, CATEGORY_ORDER, categoriesOf, categoryFromDerive, categoryFromHl, categoryOf } from "../../src/lib/categories.ts";

describe("categories", () => {
  it("Hyperliquid deployer categories (free text) → ours; others dropped", () => {
    expect(categoryFromHl("commodities")).toBe("commodities");
    expect(categoryFromHl("stock")).toBe("stocks");
    expect(categoryFromHl("FX")).toBe("fx");
    expect(categoryFromHl(" indices ")).toBe("indices");
    expect(categoryFromHl("crypto")).toBe("crypto");
    for (const x of ["preipo", "rates", "", "BIG MEONG", null, 3]) expect(categoryFromHl(x)).toBeNull();
  });
  it("Derive: XAUT-PERP (Tether Gold) is a commodity, everything else crypto", () => {
    expect(categoryFromDerive("XAUT-PERP")).toBe("commodities");
    expect(categoryFromDerive("ETH-PERP")).toBe("crypto");
  });
  it("only the categories present, in display order; crypto-only lists have just crypto", () => {
    expect(categoriesOf([{ category: "fx" }, {}, { category: "stocks" }])).toEqual(["crypto", "stocks", "fx"]);
    expect(categoriesOf([{}, {}])).toEqual(["crypto"]);
    expect(categoriesOf([])).toEqual([]);
    expect(categoryOf({})).toBe("crypto");
    expect(CATEGORY_ORDER.map((c) => CATEGORY_LABEL[c])).toEqual(["Crypto", "Commodities", "Stocks", "Indices", "FX"]);
  });
});
