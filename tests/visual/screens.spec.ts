// Visual regression helper (not part of CI): screenshots the start screen,
// the review screen and the perps screen against the mock exchange with
// the clock pinned, so a before/after pair must be pixel-identical.
//   VD_OUT=/abs/dir npx playwright test -c playwright.visual.config.ts
import { test } from "@playwright/test";
import { openApp, toReview } from "../e2e/helpers.ts";

const OUT = process.env.VD_OUT ?? "test-results/visual/";
const still = async (page: import("@playwright/test").Page) => {
  await page.addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}" });
  await page.waitForTimeout(400);
};

test("screens", async ({ page }) => {
  await openApp(page);
  await page.waitForTimeout(1500);
  await still(page);
  await page.screenshot({ path: OUT + "start.png" });
  await page.screenshot({ path: OUT + "start-full.png", fullPage: true });
  await toReview(page);
  await page.waitForTimeout(800);
  await page.screenshot({ path: OUT + "review.png" });
  await page.screenshot({ path: OUT + "review-full.png", fullPage: true });
  await page.goto("about:blank");
});

test("perps screen", async ({ page }) => {
  await openApp(page);
  await page.locator('[data-view="perps"]').first().click();
  await page.waitForTimeout(2500);
  await still(page);
  await page.screenshot({ path: OUT + "perps.png" });
  await page.screenshot({ path: OUT + "perps-full.png", fullPage: true });
});
