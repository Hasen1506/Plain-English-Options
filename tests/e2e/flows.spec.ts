import { expect, test } from "@playwright/test";
import { answerFind, connectWallet, openApp, toMainnet, toReview } from "./helpers.ts";

test.describe("reviewing a position", () => {
  test("the review shows the contracts, the maximum loss and every outcome; Edit goes back to the same trade @mobile", async ({ page }) => {
    await openApp(page);
    await toReview(page);
    await expect(page.locator("#review")).toContainText(/ETH-2026(1030|1127)-/);
    await expect(page.locator("#review")).toContainText("Most you can lose");
    await expect(page.locator("#chart rect")).toHaveCount(14);
    await page.locator("#chart rect").nth(13).click();
    await expect(page.locator("#tip")).toContainText("+$");
    await expect(page.locator("#confirm")).toHaveText("Connect your wallet");
    await page.locator("#confirm").click(); // the next step is this button, not the pill at the top
    await expect(page.locator("#signIn")).toBeVisible();
    await page.locator("#sheetClose").click();
    await expect(page.locator("#confirm")).toBeFocused();
    await page.locator("#edit").click();
    await expect(page.locator("#start [data-do=review]")).toBeVisible();
  });

  test("with a wallet on real money, the start screen shows prices but never an order; switching network signs out", async ({ page }) => {
    await openApp(page);
    await toMainnet(page);
    await expect(page.locator("#perpNetNote")).toBeVisible();
    await connectWallet(page);
    await expect(page.locator("#balNet")).toContainText("#87139");
    await expect(page.locator("#balNet .x-chip-real")).toHaveText("REAL MONEY");
    await page.locator(".x-ic[data-view=start]").click();
    await page.locator("#start [data-v=find]").click();
    await answerFind(page);
    await expect(page.locator(".s-result h2")).toContainText("Pay $");
    await expect(page.locator("#findStatus")).toContainText("real prices");
    await expect(page.locator("[data-do=review]")).toHaveCount(0);
    await page.locator(".s-place").click();
    await expect(page.locator("#findStatus")).toContainText("practice prices", { timeout: 15_000 });
    await expect(page.locator("#bal")).toHaveText("Reconnect wallet");
  });
});

test.describe("trading against the mock exchange", () => {
  test("connect wallet, confirm, see fills, then close from Portfolio", async ({ page }) => {
    await openApp(page);
    await connectWallet(page);
    await expect(page.locator("#bal")).toHaveText("$2,000.00");
    await expect(page.locator("#balNet")).toHaveText("Practice money · #87139");
    await toReview(page, "$100");
    await expect(page.locator("#subPick")).toHaveValue("87139");
    await expect(page.locator("#contracts")).toContainText("Derive’s checkPassed");
    await expect(page.locator("#confirm")).toHaveText("Tick the box to continue");
    await page.locator("#agree").check();
    await expect(page.locator("#confirm")).toContainText("Confirm and pay $");
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    await expect(page.locator("#doneMsg")).toHaveText(/^You paid \$[\d.]+, fees included\. That is the most you can lose\. It ends (Oct|Nov) \d+, .*[AP]M\.$/);
    await expect(page.locator("#done .x-buy")).toHaveText(/See my trade/); // not another trade
    await expect(page.locator("#orders")).not.toHaveAttribute("open", "");
    const fills = page.locator("#fills tbody tr");
    await expect(fills).toHaveCount(2);
    await expect(fills.nth(0)).toContainText("filled");
    await expect(fills.nth(0)).toContainText("mock-");
    await expect(fills.nth(1)).toContainText("filled");

    await page.locator("#toPort").click();
    await expect(page.locator("#positions [data-leg]")).toHaveCount(2);
    await expect(page.locator("#positions .x-pos")).toHaveCount(1); // one card per spread
    await page.locator("[data-close-spread]").click();
    await expect(page.locator("#portStep")).toHaveText(/^Sold\. You got back \$[\d.]+\. You lost \$[\d.]+ on this trade, fees included\.$/, { timeout: 10_000 });
    await expect(page.locator("#portfolio")).toContainText("You have no open trades.", { timeout: 10_000 });
    // its plan is over at once, so buying the same trade again starts a new one
    expect(await page.evaluate(() => localStorage.getItem("peo.plans"))).toBe("[]");
  });

  test("the exit plan alerts once when it is reached, stays quiet before that, and never repeats @mobile", async ({ page }) => {
    await openApp(page);
    await connectWallet(page);
    await toReview(page, "$100");
    await expect(page.locator("#planUp")).toHaveValue("0.5");
    await expect(page.locator("#planDown")).toHaveValue("0.5"); // the loss side is on by default too
    await page.locator("#planUp").selectOption("0.75");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    await page.locator("#toPort").click();
    await expect(page.locator("[data-plan]")).toContainText(/take the win at \+\$.*cut the loss at −\$/);
    await page.clock.runFor(65_000);
    await expect(page.locator("#alerts")).toBeEmpty(); // nothing reached, nothing said
    await expect(page.locator("[data-sale]")).toContainText(/If you sell it now, you would be down about \$\d/);
    // move the loss line up to where the price already is
    const plan = await page.evaluate(() => {
      const l = JSON.parse(localStorage.getItem("peo.plans")!);
      l[0].down = 0.01;
      localStorage.setItem("peo.plans", JSON.stringify(l));
      return l[0];
    });
    expect(plan.up).toBe(0.75);
    await page.clock.runFor(31_000);
    await expect(page.locator("#alerts")).toBeEmpty(); // one look is not enough
    await page.clock.runFor(31_000);
    await expect(page.locator("#alerts [role=alert]")).toContainText("you said you would cut the loss here");
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/alert.png` });
    await page.locator("[data-alert=ok]").click();
    await expect(page.locator("#alerts")).toBeEmpty();
    await page.clock.runFor(95_000);
    await expect(page.locator("#alerts")).toBeEmpty();
    // reopened without a wallet, nothing needs checking: that plan is done
    await expect(page.locator("[data-plan]")).toContainText("Your plan was reached");
  });

  test("insufficient balance asks for more money instead of ordering", async ({ page }) => {
    await openApp(page, "poor");
    await connectWallet(page);
    await expect(page.locator("#bal")).toHaveText("$5.00");
    await toReview(page);
    await page.locator("#agree").check();
    await expect(page.locator("#confirm")).toHaveText("Not enough money. Add some");
    await page.locator("#confirm").click();
    await expect(page.locator("#sheetBody h2")).toHaveText("Add practice money");
    await page.locator("#sheetClose").click();
    await expect(page.locator("[data-bal] dd")).toHaveText("Not enough money");
  });

  test("leg 2 failure unwinds leg 1 straight away", async ({ page }) => {
    await openApp(page, "leg2fail");
    await connectWallet(page);
    await toReview(page, "$100");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("The trade did not go through", { timeout: 15_000 });
    await expect(page.locator("#doneMsg")).toHaveText(/It cost you \$[\d.]+ to undo\.$/);
    const rows = page.locator("#fills tbody tr");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1)).toContainText("cancelled");
    await expect(rows.nth(2)).toContainText("Sold back");
    await expect(rows.nth(2)).toContainText("filled");
    await page.locator("#toPort").click();
    await expect(page.locator("#portfolio")).toContainText("You have no open trades.");
  });

  test("a subaccount in the wrong risk universe cannot trade and the app says how to fix it", async ({ page }) => {
    await openApp(page, "wrongru");
    await connectWallet(page, { oneTap: "none" });
    // signed in but nothing in ETH's universe: the app offers the deposit that creates one
    await expect(page.locator("#sheetBody h2")).toHaveText("Add practice money");
    await page.locator("#sheetClose").click();
    await expect(page.locator("#balNet")).toContainText("Practice money");
    await toReview(page);
    await expect(page.locator("#noSubHint")).toContainText("separate account for ETH");
    await expect(page.locator("#newSubBtn")).toBeVisible();
    await page.locator("#agree").check();
    await expect(page.locator("#confirm")).toHaveText("Add money to trade this coin");
  });

  test("open orders can be cancelled", async ({ page }) => {
    await openApp(page, "openorder");
    await connectWallet(page);
    await page.locator("[data-view=portfolio]").click();
    await expect(page.locator("#orders tbody tr")).toHaveCount(1);
    await page.locator("[data-cancel]").click();
    await expect(page.locator("#portfolio")).toContainText("No open orders.", { timeout: 10_000 });
  });

  test("without an injected wallet the app explains what to do", async ({ page }) => {
    await openApp(page, "default", { wallet: false });
    await page.locator("#balBtn").click();
    await expect(page.locator("#sheetBody")).toContainText("No wallet found");
    await expect(page.locator("#sheetBody")).toContainText("Never type them into any website");
    await expect(page.locator("#getWallet")).toHaveAttribute("href", "https://metamask.io/download");
  });
});
