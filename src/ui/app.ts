// DOM controller: wires the pure modules to the page.

import { ASSETS, LEVERAGE_DEFAULT_CAP, LEVERAGE_STORAGE_KEY, LEVERAGE_UI_MAX, MAINNET_PHRASE, MAX_COST_STORAGE_KEY, NETWORKS, QUOTE_MAX_AGE_MS, SESSION_TTL_SEC, TICKER_REFRESH_MS, type Asset, type NetworkId } from "../config.ts";
import { DeriveClient, DeriveRpcError, retryAfterMs, type Status } from "../net/client.ts";
import { ensureChain, friendlyWalletError, walletSigner, type ActionSigner, type Eip1193 } from "../net/signer.ts";
import { cancelOrder, closePosition, closeSpread, placeSpread, preTradeCheck, type PreTrade, type SpreadResult } from "../net/trader.ts";
import { registerSessionKey, revokeSessionKey, sessionKeyUsable, sessionSigner, type SessionKeyHandle } from "../net/sessionKey.ts";
import { checkDepositAmount, collateralFor, depositRoute, estimateDepositGas, fromUnits, mintTestUsdc, parseRiskUniverses, planDeposit, readToken, calldata, riskUniverseForOptions, sendStep, waitReceipt, withdraw, type DepositPlan, type RiskUniverse } from "../net/onchain.ts";
import { ReadOnlyRpc, debugSpread } from "../net/dryrun.ts";
import { isNoAccount } from "../net/account.ts";
import { closedSpreads, parseOrders, parseSettlements, parseTrades, settledAsTrades, type ClosedSpread, type LegSummary, type OrderRow, type TradeRow } from "../lib/history.ts";
import { parseLeverageCap, parseMaxCost } from "../lib/guards.ts";
import { cancelEverything, closeAll, type KillLeg } from "../net/perpTrader.ts";
import { isPerpName } from "../lib/perp.ts";
import type { VenueTrigger } from "../venues/types.ts";
import { parseFunding, parseLiquidations, perpHistoryRows, type Liquidations, type PerpHistoryRow } from "../lib/perpHistory.ts";
import { createPerps } from "./perps.ts";
import { createVenues, type PerpVenue } from "../venues/index.ts";
import { perpHistoryHtml, perpPositionsHtml } from "./perpViews.ts";
import {
  parseCurrencies,
  parseInstrument,
  parseInstruments,
  parseSubaccount,
  parseTicker,
  parseTickers,
  type CurrencyInfo,
  type Instrument,
  type SubaccountInfo,
  type Ticker,
} from "../lib/ticker.ts";
import { initialState, reduce, type Action, type BuilderState, type QuoteResult } from "../lib/state.ts";
import { expiriesFor, liveQuote, oddsFor, pickTargets, smileFor, spotOf, targetsFor } from "../lib/market.ts";
import { confirmState } from "../lib/guards.ts";
import { privateLink } from "../lock.ts";
import { escapeHtml as h, localTime, money, price, signedMoney, usd2, type ExpiryLabel } from "../lib/format.ts";
import { createShell, type FindMarket } from "../start/shell.ts";
import { createDeribitFeed } from "../venues/options/deribit.ts";
import { createDeltaFeed } from "../venues/options/delta.ts";
import { feedMarket, type FeedMarket } from "../venues/options/market.ts";
import { PLAN_KEY, addPlan, held, reached, readPlans, samePlan, type Plan } from "../lib/plan.ts";
import { compare, type Side } from "../venues/options/compare.ts";
import { profitAt } from "../lib/payoff.ts";
import { yearsUntil } from "../lib/pricing.ts";
import { alertHtml, chartSvg, ringHtml, specOf, depositSheetHtml, historyHtml, oneTapHtml, planHtml, portfolioHtml, resultHtml, reviewHtml, soldText, withdrawSheetHtml } from "./views.ts";

type View = "start" | "review" | "done" | "portfolio" | "history" | "perps";
type WalletSt = "none" | "busy" | "on" | "reconnect" | "err" | "nosub" | "noaccount";

interface TkEntry {
  tk: Record<string, Ticker>;
  at: number; // local fetch time
  busy: boolean;
  failed: boolean;
}

export interface AppOptions {
  wsOverride?: string | null; // e2e builds only
  hlOverride?: string | null; // e2e builds only: Hyperliquid mock base URL
  now?: () => number;
  ethereum?: Eip1193 | null;
}

/** Replace a screen's contents without closing the details the user has opened. */
function swap(root: HTMLElement, html: string) {
  const id = (d: HTMLDetailsElement) => d.dataset.keep ?? d.id;
  const open = new Set([...root.querySelectorAll<HTMLDetailsElement>("details[open]")].map(id));
  root.innerHTML = html;
  root.querySelectorAll("details").forEach((d) => {
    if (id(d) && open.has(id(d))) d.open = true;
  });
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function startApp(opts: AppOptions = {}) {
  const now = opts.now ?? Date.now;
  const eth = () => (opts.ethereum !== undefined ? opts.ethereum : ((window as unknown as { ethereum?: Eip1193 }).ethereum ?? null));

  let net: NetworkId = "testnet";
  let client: DeriveClient;
  let wsStatus: Status = "connecting";
  let S: BuilderState = initialState("ETH");
  let view: View = "start";
  let lookedAtReal = false; // the start screen switched to real prices by itself
  let gen = 0;

  const currencies: Record<string, CurrencyInfo> = {};
  const inst: Partial<Record<Asset, Instrument[]>> = {};
  const instLoaded: Partial<Record<Asset, boolean>> = {};
  const perp: Partial<Record<Asset, Ticker>> = {};
  const TK: Record<string, TkEntry> = {};
  let universes: RiskUniverse[] = [];

  const W = {
    st: "none" as WalletSt,
    account: "",
    owner: "", // Derive wallet, also known before the account exists
    provider: null as Eip1193 | null,
    signer: null as ActionSigner | null, // the wallet itself
    session: null as SessionKeyHandle | null, // one-tap key, memory only
    tap: null as ActionSigner | null,
    addAsked: false,
    subs: [] as SubaccountInfo[],
    sel: null as number | null,
    msg: "",
  };
  const storage = (() => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  })();
  const settings = { maxCost: parseMaxCost(storage?.getItem(MAX_COST_STORAGE_KEY)), leverageCap: parseLeverageCap(storage?.getItem(LEVERAGE_STORAGE_KEY), LEVERAGE_UI_MAX, LEVERAGE_DEFAULT_CAP) };
  // Futures can lose money much faster, so a new user has to switch them on.
  // Anyone who holds one always sees them, to be able to close it.
  let advanced = storage?.getItem("peo.advanced") === "1";
  const futuresOn = () => advanced || W.subs.some((s) => [...s.positions, ...s.openOrders].some((x) => isPerpName(x.instrument)));
  function setAdvanced(on: boolean) {
    advanced = on;
    try {
      storage?.setItem("peo.advanced", on ? "1" : "0");
    } catch {
      /* private mode */
    }
    renderBal();
  }
  /** Orders are signed by the one-tap key while it is valid, otherwise by the wallet. */
  const orderSigner = (): ActionSigner | null => (W.session && W.tap && sessionKeyUsable(W.session.expirySec, now()) ? W.tap : W.signer);
  const R = { agreed: false, typed: "", busy: false, pre: null as PreTrade | null, preKey: "", step: "", plan: { up: 0.5, down: 0.5 } };

  // ---------- market data ----------
  const expiries = (): ExpiryLabel[] => expiriesFor(inst[S.asset] ?? [], now());
  const curExpiry = (): ExpiryLabel | null => expiries().find((e) => e.key === S.expiryKey) ?? null;
  const tkKey = (a: string, k: string) => `${a}|${k}`;
  const curTk = (): TkEntry | null => (S.expiryKey ? (TK[tkKey(S.asset, S.expiryKey)] ?? null) : null);
  // the universe whose managers list <ASSET>-OPTION (get_all_currencies lists ETH as collateral in every universe)
  const assetRU = (a: Asset = S.asset): number | null => riskUniverseForOptions(universes, a) ?? currencies[a]?.riskUniverse ?? null;
  const ruName = (id: number | null) => universes.find((u) => u.id === id)?.name ?? "";

  function spotFor(a: Asset): number | null {
    const e = S.asset === a ? curTk() : null;
    const s = e ? spotOf(e.tk).spot : null;
    return s ?? perp[a]?.index ?? currencies[a]?.spot ?? null;
  }

  function quote(): QuoteResult & { spot: number | null } {
    const e = curTk(), ex = curExpiry();
    const r = liveQuote(S, inst[S.asset] ?? [], e && Object.keys(e.tk).length ? e.tk : null, ex ? ex.expiryMs : null, now());
    return { ...r, spot: r.spot ?? spotFor(S.asset) };
  }

  function fetchTk(a: Asset, key: string, force = false) {
    const k = tkKey(a, key);
    const e = (TK[k] ??= { tk: {}, at: 0, busy: false, failed: false });
    if (e.busy || (!force && now() - e.at < TICKER_REFRESH_MS)) return;
    e.busy = true;
    const g = gen;
    client
      .call("public/get_tickers", { currency: a, instrument_type: "option", expiry_date: Number(key) })
      .then((r) => {
        if (g !== gen) return;
        e.tk = parseTickers(r);
        e.at = now();
        e.failed = false;
        void loadRest();
        const sp = spotOf(e.tk).spot;
        if (a === S.asset && sp) dispatch({ type: "spot", spot: sp });
        else if (a === S.asset) refresh();
      })
      .catch(() => {
        if (g !== gen) return;
        e.failed = true;
        e.at = now();
        if (a === S.asset) refresh();
      })
      .finally(() => {
        e.busy = false;
      });
  }

  const loading = new Set<string>(); // "<gen>|<coin>"
  function loadInstruments(a: Asset): Promise<void> {
    const g = gen, k = `${g}|${a}`;
    if (loading.has(k)) return Promise.resolve();
    loading.add(k);
    return client
      .getAllInstruments(a)
      .then((raw) => {
        if (g !== gen) return;
        inst[a] = parseInstruments({ instruments: raw });
        instLoaded[a] = true;
        if (a === S.asset) syncExpiries();
      })
      .catch((e) => {
        if (g === gen && e instanceof DeriveRpcError) instLoaded[a] = true; // refused: not sold here. Anything else is retried
      })
      .finally(() => loading.delete(k));
  }
  /**
   * The other coins' lists, one at a time, so coins with nothing on sale are not offered.
   * They are big: on a slow phone they must not hold up the prices of the coin in use.
   */
  let restBusy = -1;
  async function loadRest() {
    const g = gen;
    if (restBusy === g || wsStatus !== "open") return;
    restBusy = g;
    for (const a of ASSETS) if (g === gen && !instLoaded[a]) await loadInstruments(a);
    if (restBusy === g) restBusy = -1;
  }

  function loadPerp(a: Asset) {
    const g = gen;
    client
      .call("public/get_ticker", { instrument_name: `${a}-PERP` })
      .then((r) => {
        if (g !== gen) return;
        const t = parseTicker(r);
        if (t) perp[a] = t;
        if (a === S.asset) refresh();
      })
      .catch(() => {});
  }

  function loadCurrencies() {
    const g = gen;
    client
      .call("public/get_all_currencies", {})
      .then((r) => {
        if (g !== gen) return;
        Object.assign(currencies, parseCurrencies(r));
        refresh();
      })
      .catch(() => {});
  }

  function loadUniverses() {
    const g = gen;
    client
      .call("public/get_risk_universes", {})
      .then((r) => {
        if (g !== gen) return;
        universes = parseRiskUniverses(r);
        refresh();
      })
      .catch(() => {});
  }

  function syncExpiries() {
    dispatch({ type: "expiries", list: expiries().map((e) => ({ key: e.key, days: e.days })) });
  }

  // ---------- state ----------
  function dispatch(a: Action) {
    const prevKey = S.expiryKey, prevAsset = S.asset;
    S = reduce(S, a);
    if (S.asset !== prevAsset) {
      if (!inst[S.asset]) void loadInstruments(S.asset);
      else syncExpiries();
    }
    if (S.expiryKey && (S.expiryKey !== prevKey || S.asset !== prevAsset)) fetchTk(S.asset, S.expiryKey, true);
    refresh();
  }

  // ---------- review ----------
  const rv = $("review");
  let countdown = 10, cdTimer: ReturnType<typeof setInterval> | null = null, rvAt = 0;
  const sub = () => W.subs.find((s) => s.id === W.sel) ?? null;

  function confirmInput() {
    const q = quote(), e = curTk();
    return confirmState({
      quote: q.quote,
      quoteAgeMs: e && e.at ? now() - e.at : null,
      connected: W.st === "on",
      balance: sub()?.value ?? null,
      subaccountRU: sub()?.riskUniverse ?? null,
      assetRU: assetRU(),
      agreed: R.agreed,
      network: net,
      typed: R.typed,
      busy: R.busy,
      maxCost: settings.maxCost,
    });
  }

  function renderReview() {
    const q = quote(), ex = curExpiry();
    if (!q.quote || !ex || !S.target) {
      rv.innerHTML = `<div class="x-card"><p class="x-empty">This price is no longer available.</p><button type="button" class="x-edit" id="edit">Back</button></div>`;
      $("edit").onclick = toStart;
      return;
    }
    const focusId = document.activeElement && rv.contains(document.activeElement) ? document.activeElement.id : null;
    const sp = sub();
    swap(rv, reviewHtml({
      q: q.quote,
      asset: S.asset,
      target: S.target,
      dateLong: ex.long,
      probability: q.probability,
      chanceAny: oddsFor(q.quote, inst[S.asset] ?? [], curTk()?.tk ?? {}, now()).any,
      netName: NETWORKS[net].name,
      mainnet: net === "mainnet",
      subs: W.subs,
      selectedSub: W.sel,
      assetRU: assetRU(),
      connected: W.st === "on",
      balance: sp?.value ?? null,
      preTrade: R.pre,
      createUrl: NETWORKS[net].appUrl,
      oneTap: !!(W.session && sessionKeyUsable(W.session.expirySec, now())),
      maxCost: net === "mainnet" ? settings.maxCost : null,
      plan: R.plan,
      wallet: W.owner || null,
    }));
    for (const k of ["up", "down"] as const) {
      const el = $<HTMLSelectElement>(k === "up" ? "planUp" : "planDown");
      el.onchange = () => (R.plan[k] = Number(el.value));
    }
    rvAt = curTk()?.at ?? 0;
    const ag = $<HTMLInputElement>("agree");
    ag.checked = R.agreed;
    ag.onchange = () => {
      R.agreed = ag.checked;
      countdown = 10;
      setConfirm();
    };
    const real = document.getElementById("realIn") as HTMLInputElement | null;
    if (real) {
      real.value = R.typed;
      real.oninput = () => {
        R.typed = real.value;
        setConfirm();
      };
    }
    const pick = document.getElementById("subPick") as HTMLSelectElement | null;
    if (pick) {
      if (W.sel === null || !W.subs.some((s) => s.id === W.sel && s.riskUniverse === assetRU())) W.sel = Number(pick.value);
      pick.onchange = () => {
        W.sel = Number(pick.value);
        R.pre = null;
        renderBal();
        renderReview();
      };
    }
    $("edit").onclick = toStart;
    $<HTMLButtonElement>("confirm").onclick = () => void doConfirm();
    const chk = document.getElementById("checkOrder") as HTMLButtonElement | null;
    if (chk) chk.onclick = () => void doCheckOrder();
    const mk = document.getElementById("newSubBtn");
    if (mk) mk.onclick = () => void openDepositSheet("new");
    const tip = $("tip"), chart = $("chart"), ch = chartSvg(q.quote);
    const showTip = (r: SVGRectElement) => {
      const p = ch.pts[+r.dataset.i!]!, cr = chart.getBoundingClientRect(), rr = r.getBoundingClientRect();
      tip.hidden = false;
      tip.textContent = price(p.x) + " · " + signedMoney(p.pl);
      tip.classList.toggle("is-dn", p.pl < 0);
      tip.style.left = Math.min(Math.max(rr.left + rr.width / 2 - cr.left, 60), cr.width - 60) + "px";
      tip.style.top = "-34px";
      chart.querySelectorAll("rect.is-hot").forEach((x) => x.classList.remove("is-hot"));
      r.classList.add("is-hot");
      chart.classList.add("is-hovering");
    };
    chart.querySelectorAll<SVGRectElement>("rect").forEach((r) => {
      r.onclick = (e) => {
        e.stopPropagation();
        showTip(r);
      };
      r.onpointerenter = (e) => {
        if (e.pointerType === "mouse") showTip(r);
      };
    });
    chart.onpointerleave = (e) => {
      if (e.pointerType !== "mouse") return;
      tip.hidden = true;
      chart.classList.remove("is-hovering");
      chart.querySelectorAll("rect.is-hot").forEach((x) => x.classList.remove("is-hot"));
    };
    $("step").textContent = R.step;
    setConfirm();
    if (focusId) document.getElementById(focusId)?.focus();
    maybePreTrade();
  }

  function maybePreTrade() {
    const q = quote().quote, s = sub();
    if (!q || !s || W.st !== "on" || s.riskUniverse !== assetRU()) return;
    const key = `${s.id}|${q.legs.long.instrument.name}|${q.legs.short.instrument.name}|${q.amount}`;
    if (key === R.preKey) return;
    R.preKey = key;
    const g = gen;
    preTradeCheck(client, s.id, q)
      .then((p) => {
        if (g !== gen || R.preKey !== key) return;
        R.pre = p;
        if (view === "review" && !R.busy) renderReview();
      })
      .catch(() => {});
  }

  function setConfirm() {
    const b = document.getElementById("confirm") as HTMLButtonElement | null;
    if (!b) return;
    const c = confirmInput();
    // what is missing can be fixed from this button
    b.disabled = !c.enabled && !(["wallet", "wrong-universe", "balance"] as string[]).includes(c.reason);
    b.dataset.reason = c.reason;
    const ring = b.querySelector<HTMLElement>(".x-ring");
    if (c.enabled && ring && b.dataset.label === c.label) {
      // same label: only the countdown moves (the arc eases between seconds)
      const fg = ring.querySelector<SVGCircleElement>(".x-ring__fg")!;
      const C = Number(fg.getAttribute("stroke-dasharray"));
      const prev = Number(ring.querySelector("b")!.textContent);
      fg.style.transition = countdown > prev ? "none" : "";
      fg.setAttribute("stroke-dashoffset", (C * (1 - countdown / 10)).toFixed(2));
      ring.querySelector("b")!.textContent = String(countdown);
      ring.setAttribute("aria-label", `The price is checked again in ${countdown} seconds`);
      return;
    }
    b.dataset.label = c.enabled ? c.label : "";
    b.innerHTML = c.enabled ? `<span>${h(c.label)}</span> ${ringHtml(countdown)}` : h(c.label);
  }

  function startCountdown() {
    if (cdTimer) clearInterval(cdTimer);
    countdown = 10;
    cdTimer = setInterval(() => {
      if (R.busy) return;
      countdown--;
      if (countdown <= 0) {
        countdown = 10;
        if (S.expiryKey) fetchTk(S.asset, S.expiryKey, true);
      }
      setConfirm();
    }, 1000);
  }

  /** Sign both legs and send them ONLY to private/order_debug: proves signatures with zero risk. */
  async function doCheckOrder() {
    const q = quote().quote, s = sub(), signer = orderSigner();
    const out = document.getElementById("checkStep");
    const say = (t: string) => {
      if (out) out.textContent = t;
    };
    if (!q || !s || !signer || W.st !== "on") return say("Connect your wallet and add money first");
    say(signer.silent ? "Checking with your one-tap key…" : "Sign the two check orders in your wallet (nothing is traded)…");
    try {
      const r = await debugSpread(new ReadOnlyRpc(client), signer, NETWORKS[net], s.id, q);
      const ok = r.every((x) => x.ok);
      say(ok ? `Derive verified both signatures on ${NETWORKS[net].name.toLowerCase()}. No order was sent.` : "Check failed: " + r.map((x) => `${x.instrument}: ${x.error ?? (x.exchangeHash === x.ourDigest ? "signer mismatch" : "hash mismatch")}`).join(" · "));
      if (out) out.dataset.ok = String(ok);
    } catch (e) {
      say("Check failed: " + friendlyWalletError(e).message);
    }
  }

  async function doConfirm() {
    const c = confirmInput(), q = quote().quote, s = sub();
    if (c.reason === "wallet") return void openWallet();
    if (c.reason === "wrong-universe") return void openDepositSheet("new");
    if (c.reason === "balance") return void openDepositSheet("existing");
    const signer = orderSigner();
    if (!c.enabled || !q || !s || !signer) return;
    R.busy = true;
    R.step = "";
    setConfirm();
    const step = (t: string) => {
      R.step = t;
      const el = document.getElementById("step");
      if (el) el.textContent = t;
    };
    let res: SpreadResult;
    try {
      res = await placeSpread({ rpc: client, signer, net: NETWORKS[net], subaccountId: s.id, now }, q, step);
    } catch (e) {
      R.busy = false;
      step("Not sent: " + friendlyWalletError(e).message);
      setConfirm();
      return;
    }
    if (res.status === "filled") {
      const { long, short, width } = q.legs, paid = res.netDebit + res.fees;
      savePlans(addPlan(plans(), { net, sub: s.id, long: long.instrument.name, short: short.instrument.name, n: q.n, expiry: long.instrument.expiry * 1000, paid, exitFee: res.fees, most: q.n * width - paid, ...R.plan, at: now(), hit: null }));
    }
    R.busy = false;
    R.step = "";
    R.agreed = false;
    R.typed = "";
    showResult(res);
    void loadSubs();
  }

  const quoteEnd = (r: SpreadResult) => {
    const m = /-(\d{8})-/.exec(r.long.instrument);
    return m ? Date.UTC(+m[1]!.slice(0, 4), +m[1]!.slice(4, 6) - 1, +m[1]!.slice(6), 8) : 0;
  };
  function showResult(res: SpreadResult) {
    $("done").innerHTML = resultHtml(res, localTime(quoteEnd(res)));
    showView("done");
    $("again").onclick = () => {
      showView("start");
      if (res.status === "filled" || res.status === "exposed") shell.again();
    };
    // asked only once the user has seen what the wallet questions are like
    if (res.status === "filled" && !(W.session && sessionKeyUsable(W.session.expirySec, now()))) {
      $("doneTap").innerHTML = `<p class="x-step">Your wallet asked you three times. You can make that one tap for the next trades.</p><div class="x-sheet__btns" style="justify-content:center"><button type="button" class="x-edit x-small" id="offerTap">Tell me more</button></div>`;
      $("offerTap").onclick = openOneTapSheet;
    }
    $("toPort").onclick = () => showView("portfolio");
  }

  // ---------- exit plans ----------
  // kept on this device, so a plan made elsewhere is unknown here
  let planStore: string | null = null; // used when the browser keeps nothing
  const plans = (): Plan[] => readPlans(storage?.getItem(PLAN_KEY) ?? planStore, now());
  function savePlans(l: Plan[]) {
    planStore = JSON.stringify(l);
    try {
      storage?.setItem(PLAN_KEY, planStore);
    } catch {
      /* private mode */
    }
    renderAlerts();
    if (view === "portfolio") renderPortfolio();
  }
  const near = new Map<string, "up" | "down">(); // reached at the last check: one price spike is not enough
  const seenHeld = new Set<string>(); // plans whose positions have shown up in the account
  const planId = (p: Plan) => `${p.net}|${p.sub}|${p.long}|${p.short}`;
  /** A closed trade's plan goes at once, so that buying the same trade again starts a new one. */
  function dropClosed() {
    const over = plans().filter((p) => {
      const s = p.net === net ? W.subs.find((x) => x.id === p.sub) : undefined;
      if (!s) return false; // another wallet's trade
      const id = planId(p);
      if (held(p, s.positions)) return void seenHeld.add(id), false;
      // a trade just opened can take a moment to show up in the account
      return seenHeld.delete(id) || now() - p.at > 120_000;
    });
    if (over.length) savePlans(plans().filter((x) => !over.some((p) => samePlan(x, p))));
  }
  let planBusy = false;
  const sale = new Map<string, number>(); // what selling each planned trade would bring, from the last check
  async function checkPlans() {
    if (W.st !== "on") return;
    dropClosed();
    if (planBusy) return;
    planBusy = true;
    const g = gen;
    try {
      for (const p of plans().filter((x) => x.net === net)) {
        const s = W.subs.find((x) => x.id === p.sub);
        if (!s) continue; // another wallet's trade
        const save = (next: Plan) => savePlans(plans().map((x) => (samePlan(x, p) ? next : x)));
        if (!held(p, s.positions)) continue;
        const [l, sh] = (await Promise.all([p.long, p.short].map((n) => client.call("public/get_ticker", { instrument_name: n })))).map(parseTicker);
        if (g !== gen) return;
        if (!l || !sh || !((l.bid || l.mark) > 0)) continue;
        // what selling now would bring, fees included, not the exchange's in-between price
        const pnl = p.n * ((l.bid || l.mark) - (sh.ask || sh.mark)) - p.exitFee - p.paid;
        sale.set(planId(p), pnl);
        if (p.hit) continue; // each trade alerts only once
        const side = reached(p, pnl), key = `${p.sub}|${p.long}|${p.short}`;
        if (side && near.get(key) === side) save({ ...p, hit: { side, pnl, seen: false } });
        if (side) near.set(key, side);
        else near.delete(key);
      }
    } catch {
      /* the next check tries again */
    } finally {
      planBusy = false;
      renderAlerts();
      if (view === "portfolio" && g === gen) renderPortfolio();
    }
  }
  function renderAlerts() {
    const all = plans(), hits = all.filter((p) => p.hit && !p.hit.seen && p.net === net && W.st === "on" && W.subs.some((s) => s.id === p.sub));
    const box = $("alerts"), html = alertHtml(hits, W.st === "none" || W.st === "reconnect" ? all.filter((p) => !p.hit?.seen).length : 0);
    if (box.dataset.html === html) return;
    box.dataset.html = html;
    box.innerHTML = html;
  }
  $("alerts").onclick = (e) => {
    const what = (e.target as HTMLElement).closest<HTMLElement>("[data-alert]")?.dataset.alert;
    if (!what) return;
    e.stopPropagation();
    if (what === "connect") {
      const p = plans()[0];
      if (p && p.net !== net) setNet(p.net as NetworkId);
      return void openWallet();
    }
    const first = [...plans()].filter((p) => p.hit && !p.hit.seen).sort((a, b) => Number(a.hit!.side === "up") - Number(b.hit!.side === "up"))[0];
    if (first) savePlans(plans().map((p) => (samePlan(p, first) ? { ...p, hit: { ...p.hit!, seen: true } } : p)));
    if (what === "see" && first) {
      W.sel = first.sub;
      renderBal();
      showView("portfolio");
    }
  };

  // ---------- portfolio ----------
  const port = $("portfolio");
  let portMsg = "";
  // eslint-disable-next-line prefer-const -- assigned once the venues exist, further down
  let derive: PerpVenue;
  let portTriggers: VenueTrigger[] = [];
  let portTrigSub: number | null = null;
  function loadTriggers() {
    const id = W.sel, g = gen;
    if (W.st !== "on" || id === null) return;
    const acct = sub();
    if (!acct) return;
    derive
      .triggers(acct)
      .then((r) => {
        if (g !== gen || W.sel !== id) return;
        portTriggers = r;
        portTrigSub = id;
        if (view === "portfolio") renderPortfolio();
      })
      .catch(() => {});
  }
  const DRAFT_INPUTS = ["maxCostIn", "levCapIn"];
  function renderPortfolio() {
    const s = sub();
    const optionView = s ? { ...s, positions: s.positions.filter((p) => !isPerpName(p.instrument)) } : null;
    // A refresh re-renders this card at any moment (positions, triggers, prices). Keep what
    // the user is typing into the settings fields instead of resetting it to the saved value,
    // so "type 2, tap Save cap" can never save the old cap.
    // Focus and selection are kept too, so typing that straddles a re-render lands in the new field.
    const drafts = DRAFT_INPUTS.flatMap((id) => {
      const el = document.getElementById(id) as HTMLInputElement | null;
      if (!el) return [];
      const focused = document.activeElement === el;
      if (el.value === el.defaultValue && !focused) return [];
      return [{ id, value: el.value, focused, sel: [el.selectionStart, el.selectionEnd] as const }];
    });
    swap(port, portfolioHtml(optionView, NETWORKS[net].name, W.st === "on", { mainnet: net === "mainnet", maxCost: settings.maxCost, leverageCap: settings.leverageCap, leverageMax: LEVERAGE_UI_MAX, hasPositions: !!s?.positions.length, plans: plans().filter((p) => p.net === net && p.sub === s?.id), saleNow: (p) => sale.get(planId(p)), advanced: futuresOn() }));
    if (s && W.st === "on" && futuresOn()) port.querySelector(".x-card")!.insertAdjacentHTML("afterend", perpPositionsHtml({ sub: s, triggers: portTrigSub === s.id ? portTriggers : [], tickers: perps.data().tk }));
    const st = (t: string) => {
      portMsg = t; // survives the re-render that follows every refresh
      const el = document.getElementById("portStep");
      if (el) el.textContent = t;
    };
    st(portMsg);
    for (const d of drafts) {
      const el = document.getElementById(d.id) as HTMLInputElement | null;
      if (!el) continue;
      el.value = d.value;
      if (d.focused) {
        el.focus();
        if (d.sel[0] !== null && d.sel[1] !== null) el.setSelectionRange(d.sel[0], d.sel[1]);
      }
    }
    port.querySelectorAll<HTMLButtonElement>("[data-cancel]").forEach(
      (b) =>
        (b.onclick = async () => {
          const [id, ins] = b.dataset.cancel!.split("|");
          b.disabled = true;
          try {
            await cancelOrder(client, W.sel!, id!, ins!);
            st("Order cancelled");
          } catch (e) {
            st("Cancel failed: " + (e as Error).message);
          }
          await loadSubs();
        }),
    );
    port.querySelectorAll<HTMLButtonElement>("[data-cancel-trigger]").forEach(
      (b) =>
        (b.onclick = async () => {
          b.disabled = true;
          try {
            await derive.cancelTrigger(sub()!, b.dataset.cancelTrigger!);
            st("Take-profit / stop-loss cancelled");
          } catch (e) {
            st("Cancel failed: " + (e as Error).message);
          }
          loadTriggers();
        }),
    );
    const legData = async (name: string) => {
      const cached = Object.values(inst).flat().find((x) => x?.name === name) ?? null;
      const [ri, rt] = await Promise.all([cached ?? client.call("public/get_instrument", { instrument_name: name }), client.call("public/get_ticker", { instrument_name: name })]);
      const i = cached ?? parseInstrument(ri), t = parseTicker(rt);
      if (!i || !t) throw new Error("no market data for " + name);
      return { i, t };
    };
    const killBtn = document.getElementById("cancelAll") as HTMLButtonElement | null;
    if (killBtn)
      killBtn.onclick = async () => {
        killBtn.disabled = true;
        st("Cancelling every open order, take-profit and stop-loss…");
        try {
          await derive.cancelAll(sub()!);
          st("All open orders cancelled, take-profits and stop-losses too");
        } catch (e) {
          st("Cancel all failed: " + (e as Error).message);
        }
        await loadSubs();
        loadTriggers();
      };
    const capIn = document.getElementById("maxCostIn") as HTMLInputElement | null;
    const capSave = document.getElementById("maxCostSave");
    if (capIn && capSave)
      capSave.onclick = () => {
        capIn.defaultValue = capIn.value; // saved: no longer a draft
        settings.maxCost = parseMaxCost(capIn.value);
        if (settings.maxCost === null) storage?.removeItem(MAX_COST_STORAGE_KEY);
        else storage?.setItem(MAX_COST_STORAGE_KEY, String(settings.maxCost));
        st(settings.maxCost === null ? "Mainnet limit off" : `Mainnet trades are limited to ${money(settings.maxCost)} each`);
        renderPortfolio();
      };
    const levIn = document.getElementById("levCapIn") as HTMLInputElement | null;
    const levSave = document.getElementById("levCapSave");
    if (levIn && levSave)
      levSave.onclick = () => {
        levIn.defaultValue = levIn.value; // saved: no longer a draft
        settings.leverageCap = parseLeverageCap(levIn.value, LEVERAGE_UI_MAX, LEVERAGE_DEFAULT_CAP);
        storage?.setItem(LEVERAGE_STORAGE_KEY, String(settings.leverageCap));
        st(`Perp leverage capped at ${settings.leverageCap}×`);
        renderPortfolio();
      };
    const ctx = () => ({ rpc: client, signer: orderSigner()!, net: NETWORKS[net], subaccountId: W.sel!, now });
    const confirmMain = (what: string) => net !== "mainnet" || window.confirm(`${what} with real money on mainnet?`);
    port.querySelectorAll<HTMLButtonElement>("[data-close]").forEach(
      (b) =>
        (b.onclick = async () => {
          const name = b.dataset.close!, all = sub()?.positions.find((x) => x.instrument === name);
          if (!all || !orderSigner()) return;
          const p = { ...all, amount: Math.sign(all.amount) * Math.min(Number(b.dataset.n), Math.abs(all.amount)) }; // the rest belongs to a spread
          if (!confirmMain("Sell this")) return;
          b.disabled = true;
          st(orderSigner()!.silent ? "Selling…" : "Say yes in your wallet to sell it");
          try {
            const { i, t } = await legData(name);
            const r = await closePosition(ctx(), i, t, p.amount);
            st(soldText([r], [p.amount], p.amount > 0 ? p.amount * p.averagePrice : null));
          } catch (e) {
            st("Close failed: " + (e as Error).message);
          }
          await loadSubs();
        }),
    );
    const perpAct = (attr: string, what: string, run: (name: string, amount: number) => Promise<string>) =>
      port.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach(
        (b) =>
          (b.onclick = async () => {
            const name = b.getAttribute(attr)!, p = sub()?.positions.find((x) => x.instrument === name);
            if (!p || !derive.signer()) return;
            if (!confirmMain(what)) return;
            b.disabled = true;
            st(derive.signer()!.oneTap ? "Sending…" : "Say yes in your wallet");
            try {
              st(await run(name, p.amount));
            } catch (e) {
              st(what + " failed: " + friendlyWalletError(e).message);
            }
            await loadSubs();
            loadTriggers();
          }),
      );
    const said = (r: { status: string; filled: number; amount: number; orderId: string | null; error: string | null }) => `${r.status}: ${r.filled} of ${r.amount} · order ${r.orderId ?? "—"}${r.error ? " · " + r.error : ""}`;
    perpAct("data-perp-close", "Close this perp", async (name, amt) => said(await derive.close(sub()!, name, amt, 1)));
    perpAct("data-perp-half", "Close half of this perp", async (name, amt) => said(await derive.close(sub()!, name, amt, 0.5, "peo-close-half")));
    perpAct("data-perp-flip", "Flip this perp", async (name, amt) => {
      const r = await derive.flip(sub()!, name, amt);
      return `${r.message} · orders ${[r.close.orderId, r.open?.orderId].filter(Boolean).join(", ")}`;
    });
    const allBtn = document.getElementById("closeAllPos") as HTMLButtonElement | null;
    if (allBtn)
      allBtn.onclick = async () => {
        const s0 = sub();
        if (!s0 || !orderSigner()) return;
        if (!window.confirm(`Cancel every order and close all ${s0.positions.length} position${s0.positions.length === 1 ? "" : "s"} on #${s0.id}${net === "mainnet" ? " with real money" : ""}?`)) return;
        allBtn.disabled = true;
        const legs: KillLeg[] = s0.positions.map((p) =>
          derive.isPerp(p.instrument)
            ? { name: p.instrument, amount: p.amount, kind: "perp", close: (a) => derive.close(s0, p.instrument, a, 1, "peo-kill") }
            : { name: p.instrument, amount: p.amount, kind: "option", close: async (a) => { const { i, t } = await legData(p.instrument); return closePosition(ctx(), i, t, a); } },
        );
        const r = await closeAll(client, s0.id, legs, st);
        const left = r.results.filter((x) => Math.abs(x.outcome.filled) + 1e-9 < Math.abs(legs.find((l) => l.name === x.name)!.amount));
        st(`${r.cancelled ? "All orders cancelled. " : "Cancel all failed. "}${r.results.length - left.length} of ${r.results.length} positions closed${left.length ? ` · still open: ${left.map((x) => `${x.name} (${x.outcome.error ?? x.outcome.status})`).join(", ")}` : ""}`);
        await loadSubs();
        loadTriggers();
      };
    port.querySelectorAll<HTMLButtonElement>("[data-close-spread]").forEach(
      (b) =>
        (b.onclick = async () => {
          const names = b.dataset.closeSpread!.split("|");
          // only this trade's share: another trade may use the same contract
          const size = Number(b.dataset.n), ps = names.map((n, k) => {
            const p = sub()?.positions.find((x) => x.instrument === n);
            return p && { ...p, amount: (k ? -1 : 1) * Math.min(size, Math.abs(p.amount)) };
          });
          if (ps.some((p) => !p) || !orderSigner()) return;
          if (!confirmMain("Sell this trade")) return;
          b.disabled = true;
          st(orderSigner()!.silent ? "Selling…" : "Say yes in your wallet, twice, to sell it");
          const plan = plans().find((p) => p.net === net && p.sub === W.sel && p.long === names[0] && p.short === names[1]);
          // the plan holds the exact price paid with fees, if the whole trade is still there
          const whole = plan && Math.abs(plan.n - ps[0]!.amount) < 1e-9;
          const paid = whole ? plan.paid : ps.reduce((t, p) => t + p!.amount * p!.averagePrice, 0);
          try {
            const legs = await Promise.all(names.map(async (n, k) => ({ ...(await legData(n)), amount: ps[k]!.amount })));
            const out = await closeSpread(ctx(), legs.map((l) => ({ inst: l.i, ticker: l.t, amount: l.amount })));
            // the exchange sells the short leg first, so compare each order with its own position
            st(soldText(out, out.length === ps.length ? out.map((r) => ps.find((p) => p!.instrument === r.instrument)!.amount) : ps.map((p) => p!.amount), paid));
          } catch (e) {
            st("Close failed: " + (e as Error).message);
          }
          await loadSubs();
        }),
    );
  }

  // ---------- history ----------
  const hist = $("history");
  const H = { spreads: [] as ClosedSpread[], singles: [] as LegSummary[], trades: [] as TradeRow[], orders: [] as OrderRow[], perps: [] as PerpHistoryRow[], perpTotal: 0, liquidations: undefined as Liquidations | undefined, fundingError: null as string | null, note: null as string | null, loading: false, error: null as string | null, sub: null as number | null };
  function renderHistory() {
    const mine = H.sub === W.sel;
    swap(hist, historyHtml({ connected: W.st === "on", netName: NETWORKS[net].name, subId: W.sel, spreads: mine ? H.spreads : [], closedSingles: mine ? H.singles.filter((l) => !isPerpName(l.instrument)) : [], trades: mine ? H.trades : [], orders: mine ? H.orders : [], loading: H.loading, error: H.error, note: mine ? H.note : null }));
    if (W.st === "on" && W.sel !== null && mine && (futuresOn() || H.perps.length)) hist.querySelector(".x-card")!.insertAdjacentHTML("afterend", perpHistoryHtml(H.perps, H.perpTotal, H.fundingError, H.liquidations));
  }
  async function loadHistory() {
    if (W.st !== "on" || W.sel === null) return renderHistory();
    const id = W.sel, g = gen;
    H.loading = true;
    H.error = null;
    renderHistory();
    try {
      const [t, o] = await Promise.all([client.call("private/get_trade_history", { subaccount_id: id, page_size: 200 }), client.call("private/get_order_history", { subaccount_id: id, page_size: 100 })]);
      if (g !== gen) return;
      const trades = parseTrades(t), optionTrades = trades.filter((x) => !isPerpName(x.instrument));
      let ended: ReturnType<typeof settledAsTrades> = { closing: [], unknown: [] };
      let note: string | null = null;
      try {
        ended = settledAsTrades(optionTrades, parseSettlements(await client.call("private/get_option_settlement_history", { subaccount_id: id })));
        if (ended.unknown.length) note = `Not counted, because what was paid for them is not in the latest trades: ${ended.unknown.join(", ")}.`;
      } catch (e) {
        note = "Trades held to the end are missing here: " + (e as Error).message;
      }
      if (g !== gen) return;
      const cs = closedSpreads([...optionTrades, ...ended.closing]);
      let funding: ReturnType<typeof parseFunding> = [];
      H.fundingError = null;
      try {
        const acct = W.subs.find((x) => x.id === id);
        if (acct) funding = (await derive.history(acct)).funding;
      } catch (e) {
        H.fundingError = "Funding history unavailable: " + (e as Error).message;
      }
      if (g !== gen) return;
      const ph = perpHistoryRows(trades, funding);
      let liquidations: Liquidations | undefined;
      if (ph.rows.length)
        try {
          liquidations = parseLiquidations(await client.call("public/get_liquidation_history", { subaccount_id: id, page_size: 100 }), id);
        } catch (e) {
          H.fundingError = "A liquidation fee, if there was one, is missing here: " + (e as Error).message;
        }
      if (g !== gen) return;
      Object.assign(H, { trades, orders: parseOrders(o), spreads: cs.spreads, singles: cs.closedSingles, perps: ph.rows, perpTotal: ph.total - (liquidations?.fees ?? 0), liquidations, note, sub: id });
    } catch (e) {
      H.error = "Could not load history: " + (e as Error).message;
    }
    H.loading = false;
    if (view === "history") renderHistory();
  }

  // ---------- views ----------
  /** From the review back to the answer it came from. */
  const toStart = () => void (shell.back() || showView("start"));
  function showView(v: View, how: "new" | "back" = "new") {
    // the other screens start on the practice network unless the user switched themselves
    if (view === "start" && v !== "start" && lookedAtReal) {
      lookedAtReal = false;
      view = v;
      setNet("testnet");
    }
    view = v;
    // a finished order replaces its review in the history: Back must not lead to sending it again
    if (how === "new") shell.moved(v, v !== "done");
    $("start").hidden = v !== "start";
    renderBal();
    if (v === "start") shell.render();
    else shell.hide();
    rv.hidden = v !== "review";
    $("done").hidden = v !== "done";
    port.hidden = v !== "portfolio";
    hist.hidden = v !== "history";
    $("perps").hidden = v !== "perps";
    if (v === "perps") perps.show();
    else perps.hide();
    document.querySelectorAll<HTMLElement>(".x-ic").forEach((b) => b.classList.toggle("is-on", b.dataset.view === (v === "review" || v === "done" ? "start" : v)));
    if (cdTimer && v !== "review") {
      clearInterval(cdTimer);
      cdTimer = null;
    }
    if (v === "review") {
      R.agreed = false;
      R.typed = "";
      R.pre = null;
      R.preKey = "";
      renderReview();
      startCountdown();
    }
    if (v === "portfolio") {
      renderPortfolio();
      void loadSubs();
      loadTriggers();
    }
    if (v === "history") {
      renderHistory();
      void loadHistory();
    }
    window.scrollTo(0, 0);
  }
  function refresh() {
    if (view === "start") shell.render();
    else if (view === "review" && !R.busy && (curTk()?.at ?? 0) !== rvAt) renderReview();
    else if (view === "review") setConfirm();
  }
  document.querySelectorAll<HTMLElement>(".x-ic").forEach(
    (b) =>
      (b.onclick = (e) => {
        e.stopPropagation();
        const v = b.dataset.view;
        if (v === "start") {
          showView("start", "back"); // going home is the step
          shell.home();
        } else showView(v as View);
      }),
  );

  // ---------- wallet ----------
  const isMain = () => net === "mainnet";
  function renderBal() {
    renderAlerts();
    const s = sub();
    // just looking at real prices from the start screen puts no money at stake
    const looking = view === "start" && lookedAtReal && W.st === "none";
    const t: Record<WalletSt, string> = { none: "Connect wallet", busy: "Signing in…", reconnect: "Reconnect wallet", nosub: "Add money to start", noaccount: "Add money to start", err: W.msg, on: "" };
    $("bal").textContent = W.st === "on" ? (s ? usd2(s.value) : "Pick an account") : t[W.st];
    const tap = W.session && sessionKeyUsable(W.session.expirySec, now()) ? " · one-tap" : "";
    $("balNet").innerHTML = W.st === "on" && s ? `${isMain() ? "" : "Practice money"}${W.subs.length > 1 ? `${isMain() ? "" : " · "}#${s.id}` : ""}${tap}${isMain() ? '<span class="x-chip-real">REAL MONEY</span>' : ""}` : isMain() && !looking ? '<span class="x-chip-real">REAL MONEY</span>' : "";
    $("balBtn").setAttribute("aria-label", W.st === "on" && s ? `Your balance: ${usd2(s.value)}, ${isMain() ? "real money" : "practice money"}, account ${s.id}` : ($("bal").textContent ?? ""));
    document.querySelector<HTMLElement>(".x-ic[data-view=perps]")!.hidden = !futuresOn();
    document.body.classList.toggle("is-mainnet", isMain() && !looking);
  }
  function forgetSession() {
    W.session = null; // the private key is dropped with the object
    W.tap = null;
  }
  function walletLost() {
    const had = W.st === "on" || W.st === "nosub" || W.st === "reconnect";
    W.signer = null;
    forgetSession();
    W.subs = [];
    W.sel = null;
    W.st = had ? "reconnect" : "none";
    renderBal();
    if (view === "review") renderReview();
    if (view === "portfolio") renderPortfolio();
    if (view === "history") renderHistory();
    perps.walletChanged();
  }
  let errT: ReturnType<typeof setTimeout> | null = null;
  function flashErr(e: unknown) {
    W.signer = null;
    forgetSession();
    W.subs = [];
    W.sel = null;
    W.msg = friendlyWalletError(e).message;
    W.st = "err";
    renderBal();
    if (errT) clearTimeout(errT);
    errT = setTimeout(() => {
      if (W.st === "err") {
        W.st = "none";
        renderBal();
      }
    }, 4000);
  }
  const sheet = $("sheet"), sheetBody = $("sheetBody");
  let sheetGen = 0;
  let opener: HTMLElement | null = null;
  function closeSheet() {
    sheetGen++;
    sheet.hidden = true;
    const to = opener && document.contains(opener) ? opener : (opener?.id && document.getElementById(opener.id)) || $("balBtn");
    to.focus();
  }
  function openSheet(html: string) {
    sheetGen++;
    if (sheet.hidden) opener = document.activeElement as HTMLElement | null;
    sheetBody.innerHTML = html + '<div class="x-sheet__btns"><button class="x-edit" type="button" id="sheetClose">Close</button></div>';
    sheet.hidden = false;
    $("sheetClose").onclick = closeSheet;
    sheetBody.tabIndex = -1;
    // steps to read first: do not jump past them to the amount, with the phone's keyboard over the rest
    if (sheetBody.querySelector("#practiceHelp")) sheetBody.focus();
    else ((sheetBody.querySelector("input, .x-buy, select") as HTMLElement | null) ?? $("sheetClose")).focus();
    return sheetGen;
  }
  sheet.onclick = (e) => {
    if (e.target === sheet) closeSheet();
  };
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !sheet.hidden) closeSheet();
  });

  let listening = false;
  function listenWallet(p: Eip1193) {
    const ev = p as Eip1193 & { on?: (e: string, f: (x: unknown) => void) => void };
    if (listening || typeof ev.on !== "function") return;
    listening = true;
    // a different account in the wallet must never keep trading as the old one
    ev.on("accountsChanged", (a) => {
      const next = Array.isArray(a) && typeof a[0] === "string" ? a[0].toLowerCase() : "";
      if (W.account && next !== W.account.toLowerCase()) {
        W.st = W.st === "none" ? "none" : "reconnect";
        W.signer = null;
        forgetSession();
        W.subs = [];
        W.sel = null;
        W.account = "";
        renderBal();
        toast("Wallet account changed · connect again");
        if (view !== "start") showView("start");
      }
    });
  }

  async function openWallet() {
    if (W.st === "busy") return;
    if (W.st === "on") return openSubSheet();
    if (W.st === "noaccount" && W.provider) return void openDepositSheet("new");
    const p = eth();
    if (!p) {
      const here = location.host + location.pathname; // never the private code: this link goes through MetaMask's server
      openSheet(
        `<h2>No wallet found</h2><p>A wallet is a free app that holds your money and asks you before anything is paid. This app never holds your money. To place a trade, even with practice money, you need one.</p><p><b>1. Get a wallet.</b> MetaMask is a common one. Install it only from its own site: <a id="getWallet" href="https://metamask.io/download" target="_blank" rel="noopener">metamask.io/download</a>.</p><p class="x-warn">It will show you 12 secret words. Write them on paper. Never type them into any website, including this one. Anyone who asks for them is stealing from you.</p><p><b>2. Open this page with it.</b> On a computer, reload this page. On a phone:</p><ol class="x-prac"><li><button type="button" class="x-edit x-small" id="copyLink">Copy your private link</button></li><li><a id="mmLink" href="https://metamask.app.link/dapp/${h(here)}" rel="noopener">Open this page in the MetaMask app</a></li><li>Paste the link where it asks for your code</li></ol><p class="x-step" id="copyStep" role="status"></p>`,
      );
      $("copyLink").onclick = async () => {
        const say = $("copyStep");
        try {
          await navigator.clipboard.writeText(privateLink());
          say.textContent = "Copied. Keep this link to yourself.";
        } catch {
          say.textContent = "Copy this yourself, and keep it to yourself: " + privateLink();
        }
      };
      return;
    }
    let accounts: unknown;
    try {
      accounts = await p.request({ method: "eth_requestAccounts" });
    } catch (e) {
      return flashErr(e);
    }
    const acct = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : null;
    if (!acct) return flashErr(new Error("No account shared by the wallet"));
    listenWallet(p);
    openSheet(
      `<h2>Sign in</h2><p>Your wallet will ask you to sign a message. It is free and only proves the wallet is yours. Nothing is bought until you confirm a trade.</p><p>${isMain() ? "This is <b>real money</b>." : "This is <b>practice money</b>. Nothing real can be lost."} The trades happen on an exchange called Derive.</p><details class="x-prac"><summary>I already use Derive with another address</summary><label for="walletIn">Derive wallet address</label><input id="walletIn" autocomplete="off" spellcheck="false"></details><div class="x-sheet__btns" style="margin-bottom:8px"><button class="x-buy" type="button" id="signIn">Sign in</button></div>`,
    );
    $<HTMLInputElement>("walletIn").value = acct;
    $("signIn").onclick = () => void signIn(p, acct, $<HTMLInputElement>("walletIn").value.trim());
  }

  function openSubSheet() {
    const ru = assetRU();
    const s = sub();
    const opts = W.subs
      .map((x) => `<option value="${x.id}"${x.id === W.sel ? " selected" : ""}>#${x.id} · ${h(usd2(x.value))}${x.riskUniverse === ru ? " · for " + h(S.asset) : ""}</option>`)
      .join("");
    const live = W.session && sessionKeyUsable(W.session.expirySec, now());
    const tapRow = live
      ? `<div class="x-tap" id="tapState"><span>One-tap trading on until ${h(localTime(W.session!.expirySec * 1000, now()))}</span><button class="x-edit x-small" type="button" id="tapOff">Turn off</button></div>`
      : `<div class="x-tap" id="tapState"><span>One-tap trading is off. Your wallet asks before every order</span><button class="x-edit x-small" type="button" id="tapEnable">Enable</button></div>`;
    openSheet(
      `<h2>Your account</h2><p>${isMain() ? "Real money." : "Practice money."} Derive keeps separate accounts for different coins.</p><label for="subSheet">Account</label><select id="subSheet" class="x-pick">${opts}</select>` +
        tapRow +
        `<div class="x-sheet__btns" style="margin:12px 0 8px;flex-wrap:wrap"><button class="x-edit" type="button" id="depBtn"${s ? "" : " disabled"}>Add money</button><button class="x-edit" type="button" id="wdBtn"${s ? "" : " disabled"}>Take money out</button><button class="x-edit" type="button" id="newSub">New ${h(S.asset)} account</button><button class="x-edit x-kill" type="button" id="killAll"${s ? "" : " disabled"}>Cancel all orders</button><button class="x-edit" type="button" id="signOut">Disconnect</button></div><p class="x-step" id="subStep" role="status"></p>`,
    );
    const sel = $<HTMLSelectElement>("subSheet");
    sel.onchange = () => {
      W.sel = Number(sel.value);
      renderBal();
      refresh();
    };
    $("depBtn").onclick = () => void openDepositSheet("existing");
    $("wdBtn").onclick = () => openWithdrawSheet();
    $("newSub").onclick = () => void openDepositSheet("new");
    $("killAll").onclick = async () => {
      const say = (t: string) => ($("subStep").textContent = t);
      try {
        await cancelEverything(client, W.sel!);
        say(`All waiting orders on #${W.sel} cancelled`);
        void loadSubs();
      } catch (e) {
        say("Cancel all failed: " + (e as Error).message);
      }
    };
    const on = document.getElementById("tapEnable");
    if (on) on.onclick = () => openOneTapSheet();
    const off = document.getElementById("tapOff");
    if (off) off.onclick = () => void revokeTap($("subStep")).then(() => openSubSheet());
    $("signOut").onclick = () => void disconnect();
  }

  async function revokeTap(out: HTMLElement | null): Promise<void> {
    const h0 = W.session;
    if (!h0 || !W.signer) return forgetSession();
    if (out) out.textContent = "Sign in your wallet to revoke the one-tap key…";
    try {
      await revokeSessionKey(client, W.signer, h0, now());
      if (out) out.textContent = "One-tap key revoked (Derive retires it within 6 minutes)";
      toast("One-tap key revoked");
    } catch (e) {
      if (out) out.textContent = "Not revoked (" + friendlyWalletError(e).message + "). The key is forgotten here and expires on its own.";
    }
    forgetSession();
    renderBal();
  }

  async function disconnect() {
    if (W.session) await revokeTap(document.getElementById("subStep"));
    W.st = "none";
    W.signer = null;
    forgetSession();
    W.subs = [];
    W.sel = null;
    W.provider = null;
    renderBal();
    closeSheet();
    refresh();
    perps.walletChanged();
    if (view === "portfolio" || view === "history") showView(view);
  }

  function openOneTapSheet() {
    const ids = W.subs.filter((x) => x.riskUniverse !== 0 && x.value > 0).map((x) => x.id);
    const subIds = ids.length ? ids : W.sel !== null ? [W.sel] : [];
    if (!subIds.length || !W.signer) return;
    openSheet(oneTapHtml({ subIds, hours: Math.round(SESSION_TTL_SEC / 3600), mainnet: isMain() }));
    $("tapLater").onclick = closeSheet;
    $("tapOn").onclick = async () => {
      const say = (t: string) => ($("tapStep").textContent = t);
      ($("tapOn") as HTMLButtonElement).disabled = true;
      say("Sign once in your wallet…");
      try {
        const hnd = await registerSessionKey(client, W.signer!, subIds, now());
        W.session = hnd;
        W.tap = sessionSigner(hnd, W.signer!.owner, NETWORKS[net], now);
        renderBal();
        toast("One-tap trading on");
        closeSheet();
        refresh();
      } catch (e) {
        ($("tapOn") as HTMLButtonElement).disabled = false;
        say("Not enabled: " + friendlyWalletError(e).message);
      }
    };
  }

  // ---------- deposit / withdraw ----------
  const ethUsd = () => perp.ETH?.index ?? currencies.ETH?.spot ?? null;
  function gasText(wei: bigint, approx: boolean): string {
    const eth = Number(wei) / 1e18;
    const usd = ethUsd();
    if (!isMain()) return `${approx ? "about " : "≈ "}${eth < 0.0001 ? eth.toExponential(2) : eth.toFixed(5)} test ETH. That is free test money, not real.`;
    return `${approx ? "about " : "≈ "}${eth < 0.0001 ? eth.toExponential(2) : eth.toFixed(5)} ETH${usd ? ` (${usd2(eth * usd)})` : ""} paid to the network from your wallet`;
  }

  async function openDepositSheet(mode: "new" | "existing", forRU?: { ru: number; product: string }) {
    const p = W.provider, owner = W.signer?.owner ?? W.owner, from = W.account;
    if (!p || !owner || !from) return;
    const NET = NETWORKS[net];
    const target = sub();
    const ru = forRU ? forRU.ru : assetRU();
    const assetName = forRU ? forRU.product : S.asset;
    let route: { managerId: number; collateral: ReturnType<typeof collateralFor> };
    try {
      if (!universes.length) universes = parseRiskUniverses(await client.call("public/get_risk_universes", {}));
      if (mode === "new") {
        if (ru === null) throw new Error(`Derive has no account type for ${assetName}${forRU ? "" : " options"}`);
        route = depositRoute(universes, NET, ru);
      } else {
        if (!target || target.managerId === null) throw new Error("Pick an account first");
        route = { managerId: target.managerId, collateral: collateralFor(universes, NET, target.managerId) };
      }
    } catch (e) {
      openSheet(`<h2>Add money</h2><p class="x-warn">${h((e as Error).message)}</p>`);
      return;
    }
    const c = route.collateral;
    const my = openSheet(depositSheetHtml({ mode, netName: NET.name, mainnet: isMain(), asset: assetName, riskUniverse: ru, riskUniverseName: ruName(ru), subId: target?.id ?? null, walletUsdc: null, minDeposit: c.minDepositUsd, noAccount: W.st === "noaccount", wallet: from }));
    const live = () => my === sheetGen;
    const amt = $<HTMLInputElement>("depAmt"), go = $<HTMLButtonElement>("depGo"), step = $("depStep");
    const real = document.getElementById("depReal") as HTMLInputElement | null;
    let walletUnits: bigint | null = null;
    let plan: DepositPlan | null = null;
    let phase: "input" | "review" | "sending" | "sent" = "input";
    const before = W.subs.map((x) => x.id);
    const v0 = target?.value ?? 0;
    const mint = document.getElementById("mintBtn") as HTMLButtonElement | null;
    if (mint)
      mint.onclick = async () => {
        const say = (t: string) => live() && ($("mintStep").textContent = t);
        mint.disabled = true;
        say("Say yes in your wallet. This is practice money.");
        try {
          const hash = await mintTestUsdc(p, NET, from);
          say("Waiting for the test network…");
          await waitReceipt(p, hash);
          walletUnits = await readToken(p, c.erc20, calldata.balanceOf(from));
          if (!live()) return;
          $("depWallet").textContent = `In your wallet: ${fromUnits(walletUnits, c.decimals)} USDC`;
          if (!amt.value) amt.value = "1000";
          say("Done. Now go to step 3.");
          sync();
        } catch (e) {
          say("No practice dollars yet: " + friendlyWalletError(e).message + ". If you have no test ETH, do step 1 first.");
        }
        mint.disabled = false;
      };
    const sync = () => {
      if (phase === "input") {
        const r = checkDepositAmount(amt.value, c, walletUnits);
        go.disabled = !r.ok;
        go.textContent = "Continue";
        step.textContent = amt.value.trim() && !r.ok ? r.reason! : "";
      } else if (phase === "review") {
        const phraseOk = !isMain() || (real?.value.trim().toUpperCase() ?? "") === MAINNET_PHRASE;
        go.disabled = !phraseOk;
        go.textContent = !phraseOk ? `Type ${MAINNET_PHRASE} to add money` : isMain() ? "Add real money" : "Add practice money";
      }
    };
    amt.oninput = () => {
      if (phase === "review") {
        phase = "input";
        plan = null;
        $("depPlan").innerHTML = "";
      }
      sync();
    };
    if (real) real.oninput = sync;
    try {
      await ensureChain(p, NET.chainId); // reads on the wrong chain would show the wrong balance
      walletUnits = await readToken(p, c.erc20, calldata.balanceOf(from));
      if (!live()) return;
      $("depWallet").textContent = `In your wallet: ${fromUnits(walletUnits, c.decimals)} USDC`;
    } catch (e) {
      if (!live()) return;
      $("depWallet").textContent = "Could not read your wallet: " + friendlyWalletError(e).message;
    }
    sync();
    const steps = (states: ("todo" | "now" | "done")[], hashes: string[], gas: string | null) =>
      ($("depPlan").innerHTML = planHtml(plan!.steps.map((x, i) => ({ label: x.label, state: states[i]!, hash: hashes[i], explorer: NET.explorer })), gas));
    let gasLine: string | null = null;
    go.onclick = async () => {
      if (phase === "input") {
        go.disabled = true;
        step.textContent = "Preparing…";
        try {
          plan = await planDeposit(p, NET, from, c, route.managerId, amt.value, mode === "new" ? { kind: "new", managerId: route.managerId, owner } : { kind: "existing", subaccountId: target!.id, fallback: owner });
          const g = await estimateDepositGas(p, plan);
          gasLine = gasText(g.totalWei, g.approximate);
          if (!live()) return;
          phase = "review";
          steps(plan.steps.map(() => "todo"), [], gasLine);
          step.textContent = isMain() ? "Check the amount and network fee. This moves real money." : "";
        } catch (e) {
          step.textContent = friendlyWalletError(e).message;
        }
        return sync();
      }
      if (phase !== "review" || !plan) return;
      phase = "sending";
      go.disabled = true;
      amt.disabled = true;
      const st = plan.steps.map(() => "todo" as "todo" | "now" | "done"), hs: string[] = [];
      try {
        for (let i = 0; i < plan.steps.length; i++) {
          st[i] = "now";
          steps(st, hs, gasLine);
          step.textContent = `Say yes in your wallet (${i + 1} of ${plan.steps.length})`;
          const hash = await sendStep(p, NET, from, plan.steps[i]!);
          hs[i] = hash;
          steps(st, hs, gasLine);
          step.textContent = "Waiting for the network…";
          await waitReceipt(p, hash);
          st[i] = "done";
          steps(st, hs, gasLine);
        }
      } catch (e) {
        phase = "review";
        amt.disabled = false;
        step.textContent = "Stopped: " + friendlyWalletError(e).message;
        return sync();
      }
      phase = "sent";
      go.hidden = true;
      step.textContent = "Sent. It reaches your account in about 2 minutes.";
      if (W.st === "noaccount") {
        step.insertAdjacentHTML("afterend", `<div class="x-sheet__btns" style="margin:8px 0"><button class="x-buy" type="button" id="depSignIn">Sign in to your new account</button></div><p class="x-step" id="depPending"></p>`);
        $("depSignIn").onclick = () => void signIn(p, from, owner);
        void pollPending(owner, live);
        return;
      }
      // signed in: wait for the credit, then refresh
      for (let i = 0; i < 90 && live(); i++) {
        try {
          const r = await client.call<{ subaccount_ids?: number[] }>("private/get_subaccounts", { wallet: owner });
          const ids = r?.subaccount_ids ?? [];
          let done = mode === "new" ? ids.some((id) => !before.includes(id)) : false;
          if (mode === "existing" && target) {
            const x = parseSubaccount(await client.call("private/get_subaccount", { subaccount_id: target.id }));
            done = !!x && x.value > v0 + 1e-9;
          }
          if (done) {
            await loadSubs();
            if (mode === "new") {
              const fresh = W.subs.filter((x) => !before.includes(x.id) && x.riskUniverse === ru);
              if (fresh[0]) W.sel = fresh[0].id;
              renderBal();
            }
            if (live()) step.textContent = "The money is in your account. You can close this and trade.";
            return;
          }
        } catch {
          /* keep polling */
        }
        await new Promise((r) => setTimeout(r, i < 3 ? 1500 : 10_000));
      }
    };
  }

  async function pollPending(owner: string, live: () => boolean) {
    for (let i = 0; i < 60 && live(); i++) {
      try {
        const r = await client.call<{ pending_deposits?: { status?: string }[] }>("public/get_pending_deposits", { wallet: owner });
        const list = r?.pending_deposits ?? [];
        const el = document.getElementById("depPending");
        if (el) el.textContent = list.length ? `Derive has seen your money: ${list.map((d) => d.status ?? "pending").join(", ")}` : "Waiting for Derive to see your money…";
        if (list.some((d) => d.status && d.status !== "pending")) return;
      } catch {
        /* public call; keep trying */
      }
      await new Promise((r) => setTimeout(r, i < 3 ? 1500 : 10_000));
    }
  }

  function openWithdrawSheet() {
    const s = sub();
    if (!s || !W.signer || s.managerId === null) return;
    let c: ReturnType<typeof collateralFor>;
    try {
      c = collateralFor(universes, NETWORKS[net], s.managerId);
    } catch (e) {
      openSheet(`<h2>Withdraw</h2><p class="x-warn">${h((e as Error).message)}</p>`);
      return;
    }
    openSheet(withdrawSheetHtml({ subId: s.id, balance: s.value, owner: W.signer.owner, mainnet: isMain(), netName: NETWORKS[net].name }));
    const amt = $<HTMLInputElement>("wdAmt"), go = $<HTMLButtonElement>("wdGo"), out = $("wdStep");
    const real = document.getElementById("wdReal") as HTMLInputElement | null;
    const sync = () => {
      const n = Number(amt.value);
      const okAmt = /^\d+(\.\d{1,6})?$/.test(amt.value.trim()) && n > 0 && n <= s.value;
      const okPhrase = !isMain() || (real?.value.trim().toUpperCase() ?? "") === MAINNET_PHRASE;
      go.disabled = !okAmt || !okPhrase;
      go.textContent = !okPhrase && okAmt ? `Type ${MAINNET_PHRASE} to withdraw` : isMain() ? "Withdraw real money" : "Withdraw";
    };
    amt.oninput = sync;
    if (real) real.oninput = sync;
    sync();
    go.onclick = async () => {
      go.disabled = true;
      out.textContent = "Sign the withdrawal in your wallet…";
      try {
        const r = (await withdraw(client, W.signer!, { subaccountId: s.id, collateral: c, amount: amt.value.trim(), recipient: W.signer!.owner, maxFeeUsd: "1" }, now())) as { operation_id?: unknown; op_uuid?: unknown };
        out.textContent = `Withdrawal accepted · operation ${String(r?.op_uuid ?? r?.operation_id ?? "")}. It is paid to your wallet when Derive settles the batch.`;
        void loadSubs();
      } catch (e) {
        go.disabled = false;
        out.textContent = "Withdrawal failed: " + friendlyWalletError(e).message;
      }
    };
  }

  async function signIn(p: Eip1193, account: string, wallet: string) {
    closeSheet();
    if (!/^0x[0-9a-fA-F]{40}$/.test(wallet)) return flashErr(new Error("Enter a valid wallet address"));
    let signer: ActionSigner;
    try {
      signer = walletSigner(p, account, NETWORKS[net], wallet);
    } catch (e) {
      return flashErr(e);
    }
    W.st = "busy";
    W.provider = p;
    W.account = account;
    W.owner = signer.owner;
    renderBal();
    const g = gen;
    try {
      const ts = String(now());
      const sig = await signer.signLogin(ts);
      await client.call("public/login", { wallet: signer.owner, timestamp: ts, signature: sig });
      if (g !== gen) return;
      W.signer = signer;
      await loadSubs(true);
    } catch (e) {
      if (g !== gen) return;
      if (isNoAccount(e)) {
        // a wallet that never deposited: guide it through the first deposit
        W.st = "noaccount";
        W.signer = null;
        renderBal();
        void openDepositSheet("new");
        return;
      }
      flashErr(e);
    }
  }

  async function loadSubs(first = false) {
    if (!W.signer) return;
    const g = gen;
    try {
      const r = await client.call<{ subaccount_ids?: number[] }>("private/get_subaccounts", { wallet: W.signer.owner });
      const ids = (r?.subaccount_ids ?? []).slice(0, 20);
      // one that can't be read right now keeps its last known state instead of disappearing
      const last = (id: number) => W.subs.find((s) => s.id === id) ?? null;
      const subs = (await Promise.all(ids.map((id) => client.call("private/get_subaccount", { subaccount_id: id }).then((x) => parseSubaccount(x) ?? last(id), () => last(id))))).filter(
        (s): s is SubaccountInfo => s !== null,
      );
      if (g !== gen) return;
      W.subs = subs;
      if (!subs.length) {
        W.st = "nosub";
      } else {
        W.st = "on";
        if (first || !subs.some((s) => s.id === W.sel)) {
          const ru = assetRU();
          const inRu = subs.filter((s) => s.riskUniverse === ru).sort((a, b) => b.value - a.value);
          W.sel = (inRu[0] ?? subs[0]!).id;
        }
      }
      renderBal();
      void checkPlans();
      if (view === "review" && !R.busy) renderReview();
      if (view === "portfolio") renderPortfolio();
      perps.walletChanged();
      if (first && W.st === "on" && !W.addAsked && sheet.hidden) {
        W.addAsked = true;
        const ru = assetRU();
        if (!subs.some((s) => s.riskUniverse === ru)) void openDepositSheet("new"); // signed in, but nothing in this asset's universe yet
      }
    } catch (e) {
      // a busy or silent exchange is asked again later: it must not sign the user out
      const passing = retryAfterMs(e) !== null || !(e instanceof DeriveRpcError);
      if (g === gen && (first || W.st !== "on" || !passing)) flashErr(e);
    }
  }
  $("balBtn").onclick = (e) => {
    e.stopPropagation();
    void openWallet();
  };
  // the empty states' "Connect wallet" buttons do what the balance pill does
  document.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest?.("[data-connect]");
    if (!b) return;
    e.stopPropagation();
    void openWallet();
  });

  // ---------- network ----------
  function connect() {
    // e2e builds only: the mock is told which network the app thinks it is on
    const url = opts.wsOverride ? `${opts.wsOverride}${opts.wsOverride.includes("?") ? "&" : "?"}net=${net}` : NETWORKS[net].wsUrl;
    client = new DeriveClient(url, {
      // after a dropped connection, a live one-tap key logs back in silently (no wallet prompt)
      onOpen: async (c) => {
        const k = W.tap, hnd = W.session;
        if (!k || !hnd || !sessionKeyUsable(hnd.expirySec, now()) || W.st !== "on") return;
        const ts = String(now());
        await c.callRaw("public/login", { wallet: k.owner, timestamp: ts, signature: await k.signLogin(ts) });
      },
      onStatus: (s) => {
        wsStatus = s;
        if (s === "closed" && W.signer && !(W.session && sessionKeyUsable(W.session.expirySec, now()))) walletLost();
        if (s === "open") {
          loadCurrencies();
          loadUniverses();
          ASSETS.forEach(loadPerp);
          if (!inst[S.asset]) void loadInstruments(S.asset); // the others follow once this coin has prices
          if (S.expiryKey) fetchTk(S.asset, S.expiryKey, true);
          if (W.st === "on" && W.session) void loadSubs();
          perps.onOpen();
        }
      },
    });
    client.connect();
  }
  function setNet(n: NetworkId) {
    lookedAtReal = false; // a deliberate choice, until the start screen says otherwise
    if (n === net) {
      if (S.expiryKey) fetchTk(S.asset, S.expiryKey, true);
      toast(`Already on ${NETWORKS[n].name} · quotes refreshed`);
      return;
    }
    net = n;
    gen++;
    document.querySelectorAll<HTMLElement>("[data-net]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.net === n)));
    client.close();
    for (const k of Object.keys(TK)) delete TK[k];
    for (const a of ASSETS) {
      delete inst[a];
      delete instLoaded[a];
      delete perp[a];
    }
    for (const k of Object.keys(currencies)) delete currencies[k];
    const hadWallet = W.st !== "none";
    W.signer = null;
    forgetSession(); // the one-tap key was registered on the network we are leaving
    W.addAsked = false;
    W.subs = [];
    W.sel = null;
    W.st = hadWallet ? "reconnect" : "none";
    renderBal();
    S = { ...S, expiryKey: null, target: null };
    connect();
    perps.reset();
    portTriggers = [];
    portTrigSub = null;
    if (view === "perps") perps.walletChanged();
    else if (view === "start") shell.render();
    else showView("start");
  }
  document.querySelectorAll<HTMLElement>("[data-net]").forEach(
    (b) =>
      (b.onclick = (e) => {
        e.stopPropagation();
        setNet(b.dataset.net as NetworkId);
      }),
  );

  let toastT: ReturnType<typeof setTimeout> | null = null;
  function toast(t: string) {
    const el = $("toast");
    el.textContent = t;
    el.hidden = false;
    if (toastT) clearTimeout(toastT);
    toastT = setTimeout(() => (el.hidden = true), 2200);
  }

  // ---------- timers ----------
  setInterval(() => {
    perps.tick();
    if (view === "start") shell.render();
    if (S.expiryKey && wsStatus === "open") fetchTk(S.asset, S.expiryKey);
    if (view === "review") setConfirm();
  }, 1000);
  setInterval(() => {
    if (wsStatus !== "open") return;
    loadCurrencies();
    ASSETS.forEach(loadPerp);
  }, 300_000);
  setInterval(() => {
    void loadRest();
  }, 15_000);
  setInterval(() => {
    if (W.st === "on" && !R.busy) void loadSubs();
  }, 30_000);

  // perp venues: Derive shares this app's connection, wallet, one-tap key and deposits;
  // Hyperliquid connects the same injected wallet on its own
  let venueChanged = () => {};
  const venues = createVenues({
    hyperliquid: {
      net: () => net,
      now,
      eth,
      apiOverride: () => (opts.hlOverride ? opts.hlOverride.replace("{net}", net) : null),
      apiOverrideFor: (n) => (opts.hlOverride ? opts.hlOverride.replace("{net}", n) : null),
      sheet: { open: (html) => openSheet(html), close: () => closeSheet() },
      changed: () => venueChanged(),
    },
    derive: {
      client: () => client,
      net: () => net,
      now,
      wsOpen: () => wsStatus === "open",
      wallet: () => ({ on: W.st === "on", subs: W.subs, sel: W.sel, signer: W.signer, session: W.session, tap: W.tap }),
      setSel: (id) => {
        if (W.sel === id) return;
        W.sel = id;
        renderBal();
      },
      universes: () => universes,
      loadSubs: () => loadSubs(),
      newSubaccount: (ru, product) => void openDepositSheet("new", { ru, product }),
      depositTo: (id) => {
        W.sel = id;
        renderBal();
        void openDepositSheet("existing");
      },
      withdrawFrom: (id) => {
        W.sel = id;
        renderBal();
        openWithdrawSheet();
      },
    },
  });
  derive = venues.find((v) => v.id === "derive")!;
  const perps = createPerps({ venues, now, settings: () => settings, toast });
  venueChanged = () => perps.venueChanged();

  // ---------- start screen ----------
  // Real prices are look-only here: orders from this screen go to the practice network.
  const derivePrices: FeedMarket = {
    coins: () => ASSETS.filter((a) => !instLoaded[a] || (inst[a]?.length ?? 0) > 0).map((id) => ({ id, price: spotFor(id) })),
    status: () => {
      const e = curTk(), where = net === "mainnet" ? "real prices" : "practice prices";
      if (wsStatus !== "open") return { ok: false, text: wsStatus === "connecting" ? "Connecting to Derive…" : "Can’t reach Derive. Trying again…" };
      if (instLoaded[S.asset] && !expiries().length) return { ok: false, text: `Derive has no ${S.asset} options on sale here right now` };
      if (!e || !Object.keys(e.tk).length) return { ok: false, text: e?.failed ? "No prices for this date. Trying again…" : "Getting live prices…" };
      const s = Math.max(0, Math.round((now() - e.at) / 1000));
      return s * 1000 > QUOTE_MAX_AGE_MS ? { ok: false, text: "These prices are old. Getting new ones…" } : { ok: true, text: `Derive ${where}, ${s}s ago` };
    },
    spot: () => spotFor(S.asset),
    expiries,
    targets: (dir, key) => {
      const e = TK[tkKey(S.asset, key)], sp = e ? spotOf(e.tk).spot : null;
      return e && sp ? targetsFor(inst[S.asset] ?? [], e.tk, sp, dir, key, now()) : [];
    },
    picks: (dir, key) => {
      const e = TK[tkKey(S.asset, key)], sp = e ? spotOf(e.tk).spot : null, ex = expiries().find((x) => x.key === key);
      if (!e || !sp || !ex) return [];
      return pickTargets(derivePrices.targets(dir, key), smileFor(inst[S.asset] ?? [], e.tk, key, dir === "up" ? "C" : "P"), sp, dir, yearsUntil(ex.expiryMs, now()));
    },
    want: (w) => {
      const asset = ASSETS.find((a) => a === w.coin) ?? "ETH";
      const same = S.asset === asset && S.dir === w.dir && S.risk === w.risk && (w.target === null || S.target === w.target) && (w.expiryKey === null || S.expiryKey === w.expiryKey);
      if (!same) dispatch({ type: "find", asset, dir: w.dir, target: w.target, expiryKey: w.expiryKey, risk: w.risk });
    },
    answer: () => {
      const e = curTk(), stale = !e || !e.at || now() - e.at > QUOTE_MAX_AGE_MS;
      const q = stale ? null : quote();
      if (!q?.quote) return { quote: null, fail: q?.fail ?? "no-data", smallest: q?.smallest, profitAt: null };
      const spec = specOf(q.quote);
      return { quote: q.quote, fail: null, bookLimited: q.bookLimited, odds: oddsFor(q.quote, inst[S.asset] ?? [], e!.tk, now()), profitAt: (x) => profitAt(spec, x) };
    },
  };
  // Deribit and Delta India are prices only. Nothing connects to them until they are picked,
  // or there is a trade on real prices to compare.
  const redraw = () => {
    if (view === "start") shell.render();
  };
  const DERIVE = { id: "derive", name: "Derive" };
  const feeds = [createDeribitFeed(now, redraw), createDeltaFeed(now, redraw)].map((f) => ({ f, id: f.id as string, name: f.name, market: feedMarket(f, now) }));
  let feed: (typeof feeds)[number] | null = null;
  /** Every exchange's prices for one coin and date. Asking is what makes the other feeds connect. */
  function sides(i: Instrument): Side[] {
    const a = ASSETS.find((x) => x === i.currency), key = i.expiryKey, fresh = (at: number) => now() - at <= QUOTE_MAX_AGE_MS;
    if (a && net === "mainnet" && feed) {
      if (!instLoaded[a]) void loadInstruments(a);
      else if (inst[a]?.some((x) => x.expiryKey === key)) fetchTk(a, key);
    }
    const e = a && TK[tkKey(a, key)];
    const derive: Side = {
      ...DERIVE,
      data: net === "mainnet" && a && inst[a] && e && fresh(e.at) && !e.failed ? { ins: inst[a], tk: e.tk } : null,
      why: net !== "mainnet" ? "Showing practice prices" : instLoaded[a!] && !inst[a!]?.some((x) => x.expiryKey === key) ? "Doesn’t sell this exact trade" : undefined,
      endFee: () => 0,
    };
    return [
      derive,
      ...feeds.map(({ f }): Side => {
        f.watch(i.currency, key);
        const ins = f.instruments(i.currency), b = f.prices(i.currency, key);
        const sold = ins?.some((x) => x.expiryKey === key);
        return { id: f.id, name: f.name, endFee: f.endFee, data: ins && b && fresh(b.at) ? { ins, tk: b.tk } : null, why: f.link() === "down" ? "Can’t be reached right now" : ins && !sold ? "Doesn’t sell this exact trade" : undefined };
      }),
    ];
  }
  const prices = () => feed?.market ?? derivePrices;
  const market: FindMarket = {
    exchanges: () => [DERIVE, ...feeds.map(({ id, name }) => ({ id, name }))],
    exchange: () => feed ?? DERIVE,
    setExchange: (id) => {
      feed = feeds.find((f) => f.id === id) ?? null;
    },
    enter: () => {
      if (W.st === "none") market.setReal(true); // switching networks signs the wallet out, so not when one is connected
    },
    real: () => feed !== null || net === "mainnet",
    setReal: (real) => {
      if (feed && real) return;
      feed = null; // only Derive has a practice network here
      if (real === (net === "mainnet")) return;
      setNet(real ? "mainnet" : "testnet");
      lookedAtReal = real;
      renderBal();
    },
    coins: () => prices().coins(),
    status: () => prices().status(),
    spot: () => prices().spot(),
    expiries: () => prices().expiries(),
    targets: (dir, key) => prices().targets(dir, key),
    picks: (dir, key) => prices().picks(dir, key),
    want: (w) => prices().want(w),
    answer: () => {
      const a = prices().answer();
      return a.quote && market.real() ? { ...a, compare: compare(a.quote, market.exchange().id, sides(a.quote.legs.long.instrument), now()) } : a;
    },
    review: () => {
      if (!feed && net === "testnet" && quote().quote) showView("review");
    },
  };
  const shell = createShell({
    root: $("start"),
    market,
    storage,
    advanced: { on: () => advanced, set: setAdvanced },
    onBack: () => {
      if (!sheet.hidden) {
        closeSheet();
        return true;
      }
      return R.busy; // an order is on its way: stay and show what happened
    },
    go: (v) => {
      if (v === "start" ? view !== "start" : v !== view) showView(v === "perps" && !futuresOn() ? "start" : (v as View), "back");
    },
  });

  connect();
  renderBal();
  const at = shell.saved(); // a refresh: the same screen, as far as it can be brought back
  showView("start", "back");
  shell.start();
  if (at === "portfolio" || at === "history" || (at === "perps" && futuresOn())) showView(at);

  // test hook: lets e2e read state without scraping
  (window as unknown as { __peo?: unknown }).__peo = { state: () => ({ S, net, view, wallet: { st: W.st, sel: W.sel, oneTap: !!W.session, sessionKey: W.session?.address ?? null, scopes: W.session?.scopes ?? [] }, q: quote(), maxCost: settings.maxCost, leverageCap: settings.leverageCap, perps: perps.state() }) };
}

export { money };
