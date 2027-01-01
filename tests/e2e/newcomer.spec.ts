// What a first-time user does: press Back, reload, use large text or a keyboard, and not know any of the words.
import { expect, test, type Page } from "@playwright/test";
import { answerFind, connectWallet, openApp } from "./helpers.ts";

const q = (page: Page, k: string) => page.locator(`#ask-${k}`);
const ready = (page: Page) => expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("the phone's Back button goes back one step, and a reload keeps the answers @mobile", async ({ page }) => {
  await openApp(page, "default", { look: "questions", newcomer: true });
  await page.locator("#start [data-v=find]").click();
  await ready(page);
  await expect(page.locator(".s-live [data-do=net]")).toHaveCount(0); // no switches before there is an answer
  await expect(q(page, "coin").locator("h2")).toBeFocused();
  await q(page, "coin").locator(".s-opt", { hasText: "Ethereum" }).click();
  await expect(q(page, "dir").locator("h2")).toBeFocused();
  await q(page, "dir").locator(".s-opt", { hasText: "Up" }).click();
  await expect(q(page, "when")).toBeVisible();
  await page.goBack();
  await expect(q(page, "dir")).toBeVisible();
  await page.locator(".s-back").click(); // the app's own button does the same
  await expect(q(page, "coin")).toBeVisible();
  await page.goForward();
  await page.goForward();
  await expect(q(page, "when")).toBeVisible();
  await page.reload();
  await expect(q(page, "when")).toBeVisible();
  await ready(page);
  await page.goBack();
  await page.goBack();
  await page.goBack();
  await expect(page.locator("#start [data-v=find]")).toBeVisible();

  // all the way to the order, and back out of it
  await page.locator("#start [data-v=find]").click();
  await ready(page);
  await answerFind(page, "$100");
  await expect(page.locator("h1.s-h1--res")).toContainText("Pay $");
  await expect(page.locator("p.s-risk")).toHaveText(/^\d+% chance you lose money\.$/);
  await expect(page.locator(".s-live [data-do=net]")).toHaveCount(2);
  await page.reload();
  await expect(page.locator("h1.s-h1--res")).toContainText("Pay $", { timeout: 15_000 });
  await page.locator(".s-place").click();
  await page.locator("[data-do=review]").click({ timeout: 15_000 });
  await expect(page.locator("#review")).toBeVisible();
  await page.locator("#confirm").click();
  await expect(page.locator("#sheet")).toBeVisible();
  await page.goBack(); // closes the sheet, not the order
  await expect(page.locator("#sheet")).toBeHidden();
  await expect(page.locator("#review")).toBeVisible();
  await page.goBack();
  await expect(page.locator("h1.s-h1--res")).toContainText("Pay $");
});

test("Back after an order does not return to the order screen, and one-tap is offered only now", async ({ page }) => {
  await openApp(page, "default", { look: "questions", newcomer: true });
  await connectWallet(page);
  await page.locator("#start [data-v=find]").click();
  await answerFind(page, "$100");
  await page.locator("[data-do=review]").click({ timeout: 15_000 });
  await page.locator("#agree").check();
  await page.locator("#confirm").click();
  await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
  await page.locator("#offerTap").click();
  await expect(page.locator("#tapLater")).toBeVisible();
  await page.locator("#tapLater").click();
  await page.locator("#toPort").click();
  await expect(page.locator("#positions .x-pos")).toHaveCount(1);
  await expect(page.locator("#portfolio")).not.toContainText(/liquidation|perpetual|leverage/i);
  await page.goBack();
  await expect(page.locator("#done h2")).toHaveText("You own it");
  await page.goBack();
  await expect(page.locator("#start")).toBeVisible();
  await expect(page.locator("#review")).toBeHidden();
});

test("futures are off until switched on, except for someone who holds one @mobile", async ({ page }) => {
  await openApp(page, "default", { look: "questions", newcomer: true });
  const dock = page.locator(".x-ic[data-view=perps]");
  await expect(dock).toBeHidden();
  await page.locator("[data-do=looks]").click();
  await page.locator("[data-adv]").check();
  await expect(dock).toBeVisible();
  await page.reload();
  await expect(dock).toBeVisible();
});
test("an open futures position always shows the futures screen", async ({ page }) => {
  await openApp(page, "perppos", { newcomer: true });
  await expect(page.locator(".x-ic[data-view=perps]")).toBeHidden();
  await connectWallet(page);
  await expect(page.locator(".x-ic[data-view=perps]")).toBeVisible();
  await page.locator("[data-view=portfolio]").click();
  await expect(page.locator("#perpPositions")).toContainText("Long 0.5");
});

test("text at twice the size fits a small phone, and the bottom bar still works", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await openApp(page, "default", { look: "questions", newcomer: true });
  await page.locator("#start [data-v=find]").click();
  await ready(page);
  await answerFind(page, "$100");
  // what a phone's large-text setting does: every size doubles, the screen does not
  const double = () =>
    page.evaluate(() => {
      const all = [...document.querySelectorAll<HTMLElement>("body *")].filter((e) => !e.dataset.big).map((e) => [e, parseFloat(getComputedStyle(e).fontSize)] as const);
      for (const [e, px] of all) {
        e.style.fontSize = px * 2 + "px";
        e.dataset.big = "1";
      }
    });
  await expect(page.locator("h1.s-h1--res")).toBeVisible();
  await double();
  expect(await wide(page)).toBeLessThanOrEqual(0);
  await page.locator(".s-place").click();
  await page.locator("[data-do=review]").click({ timeout: 15_000 });
  await expect(page.locator("#confirm")).toBeVisible();
  await double();
  expect(await wide(page)).toBeLessThanOrEqual(0);
  await page.locator(".x-ic[data-view=portfolio]").click();
  await expect(page.locator("#portfolio")).toBeVisible();
});

test("the public page says what it is for, and shows how a tip was read", async ({ page }) => {
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto("/check.html");
  await expect(page.locator(".s-about")).toContainText("before you buy it");
  await page.locator("[data-do=tip]").click();
  await page.locator("#in-tip").fill("BUY RELIANCE 1500 CE 22");
  await page.locator("#in-tip").press("Enter");
  await expect(page.locator(".s-note").first()).toContainText("only covers Nifty 50 and Bank Nifty");
  await page.locator("#in-tip").fill("nifty 25500 ce buy at 250");
  await page.locator("#in-tip").press("Enter");
  await expect(page.locator(".s-note").first()).toContainText("We read: buy Nifty 50 25,500 CE at ₹250, 1 lot.");
  await expect(page.locator(".s-tip")).toHaveCount(0);
});
