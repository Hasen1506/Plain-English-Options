// The start screen: two modes in four looks. Find mode runs on the recorded Derive frames.
import { expect, test, type Page } from "@playwright/test";
import { answerFind, connectWallet, openApp } from "./helpers.ts";
import feeds from "../fixtures/option-feeds.json" with { type: "json" };

const shot = async (page: Page, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
};
const look = async (page: Page, name: string) => {
  await page.locator("[data-do=looks]").click();
  await page.locator(".s-looks button", { hasText: name }).click();
};
const opt = (page: Page, text: string | RegExp) => page.locator("#start .s-opt", { hasText: text });
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth).then((ok) => expect(ok).toBe(true));

test("find a trade: real prices are look-only, practice goes through to a filled order @mobile", async ({ page }) => {
  await openApp(page);
  await shot(page, "A-home");
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await answerFind(page);
  await expect(page.locator(".s-result h2")).toHaveText(/^Pay \$[\d,.]+\. Get up to \$[\d,.]+ back\.$/);
  await expect(page.locator(".s-result")).toContainText("If you closed right away, you would lose about$");
  await expect(page.locator(".s-result")).toContainText(/Chance of making any moneyAbout \d+%/);
  await expect(page.locator(".s-result")).toContainText(/Chance of making the mostAbout \d+%/);
  await expect(page.locator(".s-result")).toContainText(/If ETH ends where it is nowYou lose \$/);
  await expect(page.locator(".s-result")).toContainText("loses value as the end gets closer");
  await expect(page.locator(".s-risk")).toHaveText(/^\d+% chance you lose money\.$/);
  await shot(page, "A-find");
  await noSideways(page);
  // no way to an order from real prices
  await expect(page.locator("[data-do=review]")).toHaveCount(0);
  await page.locator(".s-place").click();
  await expect(page.locator("#findStatus")).toContainText("practice prices", { timeout: 15_000 });
  await page.locator("[data-do=review]").click();
  await expect(page.locator("#review .x-rh").first()).toBeVisible();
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
  await openApp(page);
  await page.locator("#start [data-v=find]").click();
  await look(page, "Questions");
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await shot(page, "B-question");
  await answerFind(page);
  const head = await page.locator("h1.s-h1--res").textContent();
  await shot(page, "B-find");
  await noSideways(page);
  await look(page, "Ladder");
  await expect(page.locator(".s-result h2")).toHaveText(head!);
  await expect(page.locator(".s-rung[aria-pressed=true]")).toHaveCount(1);
  await shot(page, "C-find");
  await noSideways(page);
  await look(page, "Receipt");
  await expect(page.locator(".s-hl").first()).toHaveText(head!);
  await shot(page, "D-find");
  await noSideways(page);
  // + moves the limit up, and the trade with it
  await page.getByLabel("More: I can lose up to").click();
  await expect(page.locator(".s-hl").first()).not.toHaveText(head!);
  // other coins come from the same live list; a coin with nothing on sale (SOL, in this recording) is not offered
  await look(page, "Sentence");
  await page.locator(".s-pill", { hasText: "ETH" }).click();
  await expect(opt(page, "SOL")).toHaveCount(0);
  await opt(page, "BTC").click();
  await expect(page.locator(".s-pill", { hasText: "BTC" })).toBeVisible();
});

test("a limit below the smallest trade says so and offers the smallest", async ({ page }) => {
  await openApp(page);
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await look(page, "Receipt");
  await look(page, "Ladder");
  await page.locator(".s-rung[data-v^='aim:up']").first().click();
  await page.locator("#in-risk").fill("1");
  await expect(page.locator(".s-note")).toContainText("The smallest trade like this can cost");
  await expect(page.locator(".s-place")).toHaveCount(0);
  await page.locator(".s-note + .s-go").click();
  // two days to go: the costs are too big a share, and the app says so before showing it
  await expect(page.locator(".s-stop")).toHaveText("No good trade here");
  await expect(page.locator(".s-place")).toHaveCount(0);
  await shot(page, "no-good");
  await page.locator("[data-do=anyway]").click();
  await expect(page.locator(".s-result h2")).toContainText("Pay $");
  await expect(page.locator(".s-result")).toContainText("Costs take more than 10%");
});

test("leaving real prices for another screen goes back to the practice network", async ({ page }) => {
  await openApp(page);
  await page.locator("#start [data-v=find]").click();
  await expect(page.locator("#findStatus")).toContainText("real prices", { timeout: 15_000 });
  await page.locator(".x-ic[data-view=portfolio]").click();
  await expect(page.locator("#portfolio")).toBeVisible();
  await expect(page.locator("#perps [data-net=testnet]")).toHaveAttribute("aria-pressed", "true");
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
  await look(page, "Sentence");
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

test("Deribit and Delta India show prices only, and practice goes back to Derive @mobile", async ({ page }) => {
  const sent: string[] = [];
  const names = new Map(feeds.deribit.tickers.map((t) => [(t as unknown as { instrument_name: string }).instrument_name, t]));
  await page.routeWebSocket("wss://www.deribit.com/ws/api/v2", (ws) => {
    ws.onMessage((raw) => {
      const m = JSON.parse(String(raw)) as { id: number; method: string; params: { channels?: string[] } };
      sent.push(m.method);
      const result = m.method === "public/get_instruments" ? feeds.deribit.instruments : m.method === "public/get_index_price" ? { index_price: 1613 } : [];
      ws.send(JSON.stringify({ id: m.id, result }));
      if (m.method === "public/subscribe") for (const c of m.params.channels!) ws.send(JSON.stringify({ method: "subscription", params: { channel: c, data: names.get(c.split(".")[1]!) } }));
    });
  });
  await page.route("https://api.india.delta.exchange/**", (r) => {
    const u = new URL(r.request().url());
    sent.push(`${r.request().method()} ${u.pathname}`);
    const eth = u.searchParams.get("underlying_asset_symbols") === "ETH";
    return r.fulfill({ json: { result: !eth ? [] : u.pathname === "/v2/products" ? feeds.delta.products : feeds.delta.tickers }, headers: { "access-control-allow-origin": "*" } });
  });
  await openApp(page, "default", { feeds: true });
  await page.clock.setFixedTime(feeds.recordedAt); // the Derive recording is older; only its practice label is checked here
  await page.locator("#start [data-v=find]").click();
  await look(page, "Ladder");
  for (const [id, name] of [["deribit", "Deribit"], ["delta", "Delta India"]] as const) {
    await page.locator(`[data-do=exch][data-v=${id}]`).click();
    await expect(page.locator("#findStatus")).toContainText(`${name} real prices`);
    await page.locator(".s-rung[data-v='aim:up:1750']").click(); // both sell this one
    await expect(page.locator(".s-result h2")).toContainText("Pay $");
    await expect(page.locator(".s-result")).toContainText(`${name}’s fees, included`);
    await expect(page.locator("[data-do=review]")).toHaveCount(0);
    await noSideways(page);
    // the same trade on the other exchange, ranked by total cost
    await expect(page.locator("#compare dl > div")).toHaveCount(3);
    await expect(page.locator("#compare .is-best")).toHaveCount(1);
    await expect(page.locator("#compare")).toContainText("This app can only order on Derive.");
    await shot(page, `compare-${id}`);
  }
  await page.locator(".s-place").click();
  await expect(page.locator("[data-do=exch][data-v=derive]")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-do=net][data-v=practice]")).toHaveAttribute("aria-pressed", "true");
  expect(sent.filter((m) => /private|POST|order/i.test(m))).toEqual([]);
});

test("the chosen coin's prices come before the other coins' lists", async ({ page }) => {
  const sent: string[] = [];
  page.on("websocket", (ws) => ws.on("framesent", (f) => sent.push(String(f.payload))));
  await openApp(page);
  const lists = () => sent.flatMap((m, i) => (m.includes("get_all_instruments") ? [{ i, coin: (JSON.parse(m) as { params: { currency: string } }).params.currency }] : []));
  await expect.poll(() => lists().length).toBe(7); // every coin is still checked, once
  const prices = sent.findIndex((m) => m.includes("get_tickers") && m.includes('"ETH"'));
  expect(lists()[0]!.coin).toBe("ETH");
  expect(lists()[0]!.i).toBeLessThan(prices);
  expect(lists()[1]!.i).toBeGreaterThan(prices);
});

test("without the code, the app shows no prices and connects to nothing @mobile", async ({ page }) => {
  const out: string[] = [];
  page.on("websocket", (w) => out.push(w.url()));
  page.on("request", (r) => {
    if (!/^http:\/\/127\.0\.0\.1:4174\//.test(r.url()) && !/fonts\.(googleapis|gstatic)/.test(r.url())) out.push(r.url());
  });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto("/#code=wrong");
  await expect(page.locator("#lockNo")).toBeVisible();
  await expect(page.locator("#app")).toBeHidden();
  await expect(page.locator(".x-dock")).toBeHidden();
  await shot(page, "lock");
  await page.locator("#lockIn").fill("nope");
  await page.locator("#lockIn").press("Enter");
  await expect(page.locator("#app")).toBeHidden();
  expect(out).toEqual([]);
  await page.locator("#lockIn").fill("TEST-code ");
  await page.locator("#lockIn").press("Enter");
  await expect(page.locator("#start [data-v=find]")).toBeVisible();
  // remembered on this device
  await page.reload();
  await expect(page.locator("#start [data-v=find]")).toBeVisible();
  await expect(page.locator("#lock")).toHaveCount(0);
});

test("a new visitor gets one look, and the others are one tap away @mobile", async ({ page }) => {
  await openApp(page, "default", { look: null });
  await expect(page.locator("#start")).toHaveAttribute("data-look", "questions");
  await expect(page.locator(".s-looks")).toHaveCount(0);
  await shot(page, "default-look");
  await page.locator("[data-do=looks]").click();
  await expect(page.locator(".s-looks button")).toHaveCount(4);
  await page.locator(".s-looks button", { hasText: "Ladder" }).click();
  await expect(page.locator("#start")).toHaveAttribute("data-look", "ladder");
  await page.reload();
  await expect(page.locator("#start")).toHaveAttribute("data-look", "ladder");
});
