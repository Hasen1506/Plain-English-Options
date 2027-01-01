// The start screen: two modes in four looks. Find mode runs on the recorded Derive frames.
import { expect, test, type Page } from "@playwright/test";
import { connectWallet, openApp } from "./helpers.ts";

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};
const look = (page: Page, name: string) => page.locator(".s-looks button", { hasText: name }).click();
const opt = (page: Page, text: string | RegExp) => page.locator("#start .s-opt", { hasText: text });
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth).then((ok) => expect(ok).toBe(true));

async function answerFind(page: Page) {
  await opt(page, "ETH").click();
  await opt(page, "Up").click();
  await opt(page, /Oct 30|Nov 27/).first().click();
  await opt(page, "A fair bit").click();
  await opt(page, "$250").click();
}

test("find a trade: real prices are look-only, practice goes through to a filled order @mobile", async ({ page }) => {
  await openApp(page, "default", { start: true });
  await shot(page, "A-home");
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await answerFind(page);
  await expect(page.locator(".s-result h2")).toHaveText(/^Pay \$[\d,.]+\. Get up to \$[\d,.]+ back\.$/);
  await shot(page, "A-find");
  await noSideways(page);
  // no way to an order from real prices
  await expect(page.locator("[data-do=review]")).toHaveCount(0);
  await page.locator(".s-place").click();
  await expect(page.locator("#findStatus")).toContainText("practice prices", { timeout: 15_000 });
  await page.locator("[data-do=review]").click();
  await expect(page.locator("#review .x-rh")).toBeVisible();
  await connectWallet(page);
  const worst = await page.evaluate(() => (window as unknown as { __peo: { state(): { q: { quote: { worstLoss: number } }; net: string } } }).__peo.state());
  expect(worst.net).toBe("testnet");
  expect(worst.q.quote.worstLoss).toBeLessThanOrEqual(250);
  await page.locator("#agree").check();
  await page.locator("#confirm").click();
  await expect(page.locator("#done")).toBeVisible();
  await page.locator("#again").click();
  await expect(page.locator("#start")).toBeVisible();
});

test("every look finds the same trade @mobile", async ({ page }) => {
  await openApp(page, "default", { start: true });
  await page.locator("#start [data-v=find]").click();
  await look(page, "Questions");
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await shot(page, "B-question");
  await answerFind(page);
  const head = await page.locator(".s-h1--res").textContent();
  await shot(page, "B-find");
  await noSideways(page);
  await look(page, "Ladder");
  await expect(page.locator(".s-result h2")).toHaveText(head!);
  await expect(page.locator(".s-rung[aria-pressed=true]")).toHaveCount(1);
  await shot(page, "C-find");
  await noSideways(page);
  await look(page, "Receipt");
  await expect(page.locator(".s-hl")).toHaveText(head!);
  await shot(page, "D-find");
  await noSideways(page);
  // + moves the limit up, and the trade with it
  await page.getByLabel("More: I can lose up to").click();
  await expect(page.locator(".s-hl")).not.toHaveText(head!);
  // other coins, Solana included, come from the same live list
  await look(page, "Sentence");
  await page.locator(".s-pill", { hasText: "ETH" }).click();
  await opt(page, "SOL").click();
  await expect(page.locator(".s-pill", { hasText: "SOL" })).toBeVisible();
});

test("a limit below the smallest trade says so and offers the smallest", async ({ page }) => {
  await openApp(page, "default", { start: true });
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await look(page, "Receipt");
  await look(page, "Ladder");
  await page.locator(".s-rung[data-v^='aim:up']").first().click();
  await page.locator("#in-risk").fill("1");
  await expect(page.locator(".s-note")).toContainText("The smallest trade like this can cost");
  await expect(page.locator(".s-place")).toHaveCount(0);
  await page.locator(".s-note + .s-go").click();
  await expect(page.locator(".s-result h2")).toContainText("Pay $");
});

test("leaving real prices for an older screen goes back to the practice network", async ({ page }) => {
  await openApp(page, "default", { start: true });
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await page.locator(".x-ic[data-view=portfolio]").click();
  await expect(page.locator("#portfolio")).toBeVisible();
  await expect(page.locator("#builder [data-net=testnet]")).toHaveAttribute("aria-pressed", "true");
});

test("public page: check a typed trade in all four looks, with no connection to anything @mobile", async ({ page }) => {
  const out: string[] = [];
  page.on("websocket", (w) => out.push(w.url()));
  page.on("request", (r) => {
    if (!/^http:\/\/127\.0\.0\.1:4174\//.test(r.url()) && !/fonts\.(googleapis|gstatic)/.test(r.url())) out.push(r.url());
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto("/check.html");
  await expect(page.getByText("Find me a trade")).toHaveCount(0);
  await opt(page, "Nifty 50").click();
  await page.locator("#in-now").pressSequentially("25,080");
  await page.locator(".s-go").click();
  await opt(page, "CE (call)").click();
  await opt(page, "25,200").click();
  await page.locator("#in-price").fill("250");
  await page.locator("#in-price").press("Enter");
  await page.locator("#in-lots").fill("1");
  await page.locator(".s-go").click();
  await expect(page.locator(".s-result h2")).toHaveText("Nifty 50 must end above 25,452 to break even.");
  await shot(page, "A-check");
  for (const [name, id] of [["Questions", "B"], ["Ladder", "C"], ["Receipt", "D"]] as const) {
    await look(page, name);
    await expect(page.locator("#start")).toContainText("must end above 25,452");
    await expect(page.locator(".s-place")).toHaveCount(0);
    await shot(page, `${id}-check`);
    await noSideways(page);
  }
  // the broker's fee is the user's to change
  await page.locator("#in-brok").fill("0");
  await expect(page.locator("#start")).toContainText("must end above 25,451");
  // a pasted tip fills the numbers
  await page.reload();
  await page.locator("[data-do=tip]").click();
  await page.locator("#in-tip").fill("BANKNIFTY 58500 PE buy at 320 sl 250");
  await page.locator("#in-tip").press("Enter");
  await expect(page.locator("#in-strike")).toHaveValue("58500");
  await expect(page.locator(".s-note").first()).toContainText("stop loss");
  expect(out).toEqual([]);
});
