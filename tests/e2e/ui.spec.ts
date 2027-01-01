// The two-column review, empty states, and the perps venue picker. Against the mock exchange.
import { expect, test } from "@playwright/test";
import { connectWallet, openApp, toReview } from "./helpers.ts";

test.describe("review", () => {
  test("position card, outcomes, chart tooltips, collapsible contracts, details list, countdown ring", async ({ page }) => {
    await openApp(page);
    await connectWallet(page);
    await toReview(page, "$100");
    const left = page.locator("#review .x-pos-card");
    await expect(left).toContainText("Your trade");
    await expect(left.locator(".x-rh mark")).toHaveCount(3);
    await expect(left.locator(".x-rh--risk")).toHaveText(/^Lose up to \$[\d.,]+ if it ends below .* \d+% chance you lose money\.$/);
    await expect(left.locator(".x-axis span")).toHaveCount(4);
    // hover a bar (desktop) shows the tooltip
    await page.locator("#chart rect").nth(12).hover();
    await expect(page.locator("#tip")).toBeVisible();
    await expect(page.locator("#tip")).toContainText("+$");
    // contracts collapsed by default, open on tap
    await expect(page.locator("#contracts")).not.toHaveAttribute("open", "");
    await page.locator("#contracts summary").click();
    await expect(page.locator("#contracts")).toHaveAttribute("open", "");
    await expect(page.locator("#contracts")).toContainText("Buy");
    await expect(page.locator("#contracts")).toContainText("-C");
    // on the right: what it costs first; a refresh must not close what the user opened
    const rows = page.locator("#review .x-det-card .x-rows > div");
    await expect(rows.first()).toContainText("You pay now");
    // one worst case everywhere: the headline, the list and the box to tick
    const worst = (await rows.nth(1).locator("dd").textContent())!;
    await expect(page.locator(".x-agree")).toContainText(`up to ${worst}, or up to $`);
    const half = (await page.locator("#halfNote b").textContent())!;
    await expect(page.locator("#halfNote")).toContainText(`instead of ${worst}.`);
    await expect(page.locator(".x-agree")).toContainText(`up to ${half} if only the first order goes through`);
    await expect(page.locator("#contracts")).toContainText("0x");
    await page.clock.runFor(21_000);
    await expect(page.locator("#contracts")).toHaveAttribute("open", "");
    // two columns side by side on desktop
    const [a, b] = await Promise.all([left.boundingBox(), page.locator("#review .x-rcol").boundingBox()]);
    expect(b!.x).toBeGreaterThan(a!.x + a!.width - 1);
    await page.locator("#agree").check();
    await expect(page.locator("#confirm")).toContainText("Confirm and pay $");
    await expect(page.locator("#confirm .x-ring__fg")).toHaveCount(1);
    await expect(page.locator("#confirm .x-ring b")).toHaveText(/^\d+$/);
  });

  test("stacks on a phone @mobile", async ({ page }) => {
    test.skip((page.viewportSize()?.width ?? 0) > 700, "phone layout only");
    await openApp(page);
    await toReview(page);
    const [a, b] = await Promise.all([page.locator("#review .x-pos-card").boundingBox(), page.locator("#review .x-rcol").boundingBox()]);
    expect(b!.y).toBeGreaterThanOrEqual(a!.y + a!.height - 1);
    await expect(page.locator("#confirm")).toHaveText("Connect your wallet");
  });
});

test.describe("portfolio and history without a wallet", () => {
  test("one empty state each, with a Connect wallet button that opens the wallet sheet @mobile", async ({ page }) => {
    await openApp(page);
    await page.locator("[data-view=portfolio]").click();
    await expect(page.locator("#portfolio .x-card")).toHaveCount(1);
    await expect(page.locator("#history")).toBeHidden();
    await expect(page.locator("#portfolioEmpty")).toContainText("Connect a wallet");
    await page.locator("[data-view=history]").click();
    await expect(page.locator("#portfolio")).toBeHidden();
    await expect(page.locator("#history .x-card")).toHaveCount(1);
    await expect(page.locator("main .x-card:visible")).toHaveCount(1);
    await page.locator("#historyEmpty [data-connect]").click();
    await expect(page.locator("#signIn")).toBeVisible();
  });
});

test.describe("perps venue picker", () => {
  test("segmented picker with status dots, status one tap away, no placeholder text, dock clears the cards @mobile", async ({ page }) => {
    await openApp(page);
    await page.locator("[data-view=perps]").click();
    await expect(page.locator("#perpMarkets tbody tr").first()).toBeVisible({ timeout: 10_000 });
    const btns = page.locator("#venuePick button");
    await expect(btns).toHaveCount(2);
    await expect(page.locator("#venuePick .x-dot")).toHaveCount(2);
    await expect(btns.nth(0).locator(".x-dot")).toHaveClass(/is-ok/);
    await expect(btns.nth(1).locator(".x-dot")).toHaveClass(/is-warn/);
    // labels stay on one line
    for (let i = 0; i < 2; i++) {
      const bb = await btns.nth(i).boundingBox();
      expect(bb!.height).toBeLessThan(44);
    }
    await expect(page.locator("#venueStatus")).toBeHidden(); // Derive: nothing to warn about
    await expect(page.locator("#perpLoss")).toContainText("Connect a wallet to see where Derive would liquidate.");
    await expect(page.locator("#perps")).not.toContainText("${");
    await btns.nth(1).click();
    await expect(page.locator("#venueStatus")).toBeVisible();
    await expect(page.locator("#venueStatus summary")).toContainText("Hyperliquid is not live-tested");
    await expect(page.locator("#venueStatus details p")).toBeHidden();
    await page.locator("#venueStatus summary").click();
    await expect(page.locator("#venueStatus details p")).toBeVisible();
    await expect(page.locator("#perpLoss")).not.toContainText("${");
    // at the bottom of the page the dock sits below the last card
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForTimeout(200);
    const dockTop = (await page.locator(".x-dock").boundingBox())!.y;
    const lastCard = await page.locator("#perps .x-card:visible").last().boundingBox();
    expect(lastCard!.y + lastCard!.height).toBeLessThanOrEqual(dockTop);
  });
});
