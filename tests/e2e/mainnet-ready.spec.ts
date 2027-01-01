import { expect, test } from "@playwright/test";
import { connectWallet, openApp, toMainnet, toReview } from "./helpers.ts";

test.describe("one-tap trading (session key)", () => {
  test("one wallet signature enables it; the spread then needs no wallet prompt; disconnect revokes it", async ({ page }) => {
    const app = await openApp(page);
    await connectWallet(page, { oneTap: "enable" });
    await expect(page.locator("#balNet")).toContainText("one-tap");
    const signed = app.wallet!.typedData.length;
    expect(signed).toBe(1); // only the set_session_key action
    await toReview(page, "$100");
    await expect(page.locator("#signedBy")).toHaveText("One-tap key (your wallet won’t ask)");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    expect(app.wallet!.typedData.length).toBe(signed); // no wallet prompt for the orders
    const st = (await app.mock("mock/state")) as { orderSigners: string[]; keyCalls: { key: string; expiry: number }[] };
    const key = await page.evaluate(() => (window as unknown as { __peo: { state: () => { wallet: { sessionKey: string } } } }).__peo.state().wallet.sessionKey);
    expect(st.orderSigners).toEqual([key, key]);
    expect(st.keyCalls).toHaveLength(1);

    // disconnect revokes (one more wallet signature) and forgets the key
    await page.locator("#balBtn").click();
    await expect(page.locator("#tapState")).toContainText("One-tap trading on until");
    await page.locator("#signOut").click();
    await expect(page.locator("#bal")).toHaveText("Connect wallet");
    const st2 = (await app.mock("mock/state")) as { keyCalls: { key: string; expiry: number }[] };
    expect(st2.keyCalls).toHaveLength(2);
    expect(st2.keyCalls[1]!.key).toBe(key);
    expect(st2.keyCalls[1]!.expiry).toBeLessThan(st2.keyCalls[0]!.expiry);
    expect(app.wallet!.typedData.length).toBe(signed + 1);
  });

  test("switching network drops the one-tap key: it was registered on the other network", async ({ page }) => {
    await openApp(page);
    await connectWallet(page, { oneTap: "enable" });
    await expect(page.locator("#balNet")).toContainText("one-tap");
    await toMainnet(page);
    const st = () => page.evaluate(() => (window as unknown as { __peo: { state: () => { wallet: { oneTap: boolean; sessionKey: string | null } } } }).__peo.state().wallet);
    expect(await st()).toMatchObject({ oneTap: false, sessionKey: null });
    // signing in there does not bring the old one back
    await page.locator("#balBtn").click();
    await page.locator("#signIn").click();
    await expect(page.locator("#balNet")).toContainText("#87139");
    await expect(page.locator("#balNet")).not.toContainText("one-tap");
  });

  test("without one-tap every order is a wallet prompt (3 signatures)", async ({ page }) => {
    const app = await openApp(page);
    await connectWallet(page);
    await toReview(page, "$100");
    await expect(page.locator("#signedBy")).toHaveText("Your wallet (it asks 3 times)");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    expect(app.wallet!.typedData.length).toBe(3);
  });
});

test.describe("onboarding, deposit and withdraw", () => {
  test("a wallet with no Derive account is guided through approve + deposit into a new RU1 subaccount, then signs in", async ({ page }) => {
    const app = await openApp(page, "noaccount");
    await page.locator("#balBtn").click();
    await page.locator("#signIn").click();
    await expect(page.locator("#sheetBody h2")).toHaveText("Add practice money");
    await expect(page.locator("#noAccountNote")).toBeVisible();
    await expect(page.locator("#sheetBody")).not.toContainText(/risk universe|subaccount|Sepolia/i);
    await expect(page.locator("#depWallet")).toContainText("5000 USDC");
    await page.locator("#depAmt").fill("4");
    await expect(page.locator("#depStep")).toContainText("Minimum deposit is $5");
    await expect(page.locator("#depGo")).toBeDisabled();
    await page.locator("#depAmt").fill("750");
    await page.locator("#depGo").click();
    await expect(page.locator("#depSteps li")).toHaveCount(2);
    await expect(page.locator("#depSteps li").nth(0)).toContainText("Allow Derive to take 750 USDC");
    await expect(page.locator("#depSteps li").nth(1)).toContainText("new account");
    await expect(page.locator("#depGas")).toContainText("free test money, not real"); // the deposit cannot be simulated before its approve
    await expect(page.locator("#depGo")).toHaveText("Add practice money");
    await page.locator("#depGo").click();
    await expect(page.locator("#depStep")).toContainText("Sent. It reaches your account", { timeout: 15_000 });
    await expect(page.locator("#depSteps li.is-done")).toHaveCount(2);
    expect(app.wallet!.usdcLeft()).toBe(4250n * 10n ** 6n);
    await expect(page.locator("#depPending")).toContainText("confirmed");
    await page.locator("#depSignIn").click();
    await expect(page.locator("#bal")).toHaveText("$750.00");
    await expect(page.locator("#balNet")).toContainText("Practice money");
  });

  test("practice money: where to get test ETH, and test USDC from the app itself", async ({ page }) => {
    const app = await openApp(page, "noaccount", { usdc: 0 });
    await page.locator("#balBtn").click();
    await page.locator("#signIn").click();
    await expect(page.locator("#practiceHelp a")).toHaveCount(2);
    await expect(page.locator("#practiceHelp")).toContainText(app.wallet!.address);
    await expect(page.locator("#depWallet")).toContainText("0 USDC");
    await page.locator("#mintBtn").click();
    await expect(page.locator("#mintStep")).toContainText("Done", { timeout: 15_000 });
    await expect(page.locator("#depWallet")).toContainText("1000 USDC");
    await expect(page.locator("#depAmt")).toHaveValue("1000"); // the next step is filled in
    await expect(page.locator("#depGo")).toBeEnabled();
  });

  test("deposit into the existing subaccount, then withdraw with a wallet signature", async ({ page }) => {
    await openApp(page);
    await connectWallet(page);
    await expect(page.locator("#bal")).toHaveText("$2,000.00");
    await page.locator("#balBtn").click();
    await page.locator("#depBtn").click();
    await expect(page.locator("#sheetBody h2")).toHaveText("Add practice money");
    await page.locator("#depAmt").fill("50");
    await page.locator("#depGo").click();
    await expect(page.locator("#depSteps li")).toHaveCount(2);
    await page.locator("#depGo").click();
    await expect(page.locator("#depStep")).toContainText("The money is in your account", { timeout: 15_000 });
    await expect(page.locator("#bal")).toHaveText("$2,050.00");
    await page.locator("#sheetClose").click();

    await page.locator("#balBtn").click();
    await page.locator("#wdBtn").click();
    await page.locator("#wdAmt").fill("10");
    await page.locator("#wdGo").click();
    await expect(page.locator("#wdStep")).toContainText("Withdrawal accepted · operation mock-withdraw-", { timeout: 10_000 });
    await expect(page.locator("#bal")).toHaveText("$2,040.00", { timeout: 10_000 });
  });

  test("mainnet deposits show the network fee and need REAL MONEY typed", async ({ page }) => {
    await openApp(page);
    await toMainnet(page);
    await expect(page.locator("#balNet .x-chip-real")).toHaveText("REAL MONEY");
    await connectWallet(page);
    await page.locator("#balBtn").click();
    await page.locator("#depBtn").click();
    await expect(page.locator("#sheet .x-real")).toContainText("real money");
    await page.locator("#depAmt").fill("25");
    await page.locator("#depGo").click();
    await expect(page.locator("#depGas")).toContainText("ETH");
    await expect(page.locator("#depGas")).toContainText("paid to the network");
    await expect(page.locator("#depGo")).toHaveText("Type REAL MONEY to add money");
    await expect(page.locator("#depGo")).toBeDisabled();
    await page.locator("#depReal").fill("real money");
    await expect(page.locator("#depGo")).toHaveText("Add real money");
    await expect(page.locator("#depGo")).toBeEnabled();
    // never pressed: tests do not move mainnet funds
  });
});

test.describe("dry run, kill switch, history, limits", () => {
  test("Check order (no trade) proves both signatures with order_debug and sends no order", async ({ page }) => {
    const app = await openApp(page);
    await connectWallet(page);
    await toReview(page);
    await page.locator("#contracts summary").click();
    await page.locator("#checkOrder").click();
    await expect(page.locator("#checkStep")).toContainText("Derive verified both signatures on testnet. No order was sent.");
    const st = (await app.mock("mock/state")) as { orderSigners: string[]; debugCalls: number };
    expect(st.debugCalls).toBe(2);
    expect(st.orderSigners).toEqual([]);
  });

  test("Cancel all clears every open order", async ({ page }) => {
    await openApp(page, "openorder");
    await connectWallet(page);
    await page.locator("[data-view=portfolio]").click();
    await expect(page.locator("#orders tbody tr")).toHaveCount(1);
    await page.locator("#cancelAll").click();
    await expect(page.locator("#portStep")).toContainText("All open orders cancelled");
    await expect(page.locator("#portfolio")).toContainText("No open orders.", { timeout: 10_000 });
  });

  test("History shows trades, orders and the realised P&L of a closed spread", async ({ page }) => {
    await openApp(page);
    await connectWallet(page, { oneTap: "enable" });
    await toReview(page, "$100");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    await page.locator("#toPort").click();
    await page.locator("[data-close-spread]").click();
    await expect(page.locator("#portfolio")).toContainText("You have no open trades.", { timeout: 10_000 });
    await page.locator("[data-view=history]").click();
    await expect(page.locator("#closedSpreads tbody tr")).toHaveCount(1);
    await expect(page.locator("#trades tbody tr")).toHaveCount(4);
    await expect(page.locator("#orderHistory tbody tr")).toHaveCount(4);
    await expect(page.locator("#pnlTotal")).toContainText("Lost in total: −$");
  });

  test("History counts a spread held to the end, and names what it can't count", async ({ page }) => {
    await openApp(page, "expired");
    await connectWallet(page);
    await page.locator("[data-view=history]").click();
    await expect(page.locator("#closedSpreads tbody tr")).toHaveCount(1);
    await expect(page.locator("#closedSpreads")).toContainText("Held to the end");
    await expect(page.locator("#pnlTotal")).toContainText("$67.00"); // worth 100, paid 30, fees 3
    await expect(page.locator("#histNote")).toContainText("BTC-20261002-90000-C");
  });
});

test.describe("MetaMask mobile in-app browser behaviour @mobile", () => {
  test("lowercase account, Sepolia added on demand, hex login, strict typed data: one-tap + trade works", async ({ page }) => {
    const app = await openApp(page, "default", { flavour: "metamask-mobile" });
    await connectWallet(page, { oneTap: "enable" });
    expect(app.wallet!.calls).toContain("wallet_addEthereumChain");
    await toReview(page, "$100");
    await page.locator("#agree").check();
    await page.locator("#confirm").click();
    await expect(page.locator("#done h2")).toHaveText("You own it", { timeout: 15_000 });
    const td = app.wallet!.typedData[0] as { domain: { chainId: number }; primaryType: string; types: Record<string, unknown> };
    expect(td.primaryType).toBe("Action");
    expect(td.domain.chainId).toBe(11155111);
    expect(Object.keys(td.types)).toEqual(["EIP712Domain", "Action"]);
  });

  test("the no-wallet sheet links to the MetaMask app", async ({ page }) => {
    await openApp(page, "default", { wallet: false });
    await page.locator("#balBtn").click();
    await expect(page.locator("#mmLink")).toHaveAttribute("href", /^https:\/\/metamask\.app\.link\/dapp\//);
    // the private code is copied, never put in MetaMask's link
    expect(await page.locator("#mmLink").getAttribute("href")).not.toMatch(/code/);
    await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void ((window as unknown as { copied: string }).copied = t) } }));
    await page.locator("#copyLink").click();
    await expect(page.locator("#copyStep")).toContainText("Copied");
    const link = await page.evaluate(() => (window as unknown as { copied: string }).copied);
    expect(link).toMatch(/#code=testcode$/);
    // and the lock takes the whole link
    await page.evaluate(() => localStorage.removeItem("peo-code"));
    await page.reload();
    await page.locator("#lockIn").fill(link);
    await page.locator("#lock .s-go").click();
    await expect(page.locator("#start [data-v=find]")).toBeVisible();
  });
});
