// Records a small real sample of Deribit and Delta Exchange India public option
// data (ETH, one date about four weeks out) into tests/fixtures/option-feeds.json.
//   NODE_USE_ENV_PROXY=1 node --experimental-strip-types scripts/record-option-feeds.ts
import { writeFileSync } from "node:fs";

type Row = Record<string, unknown>;
const get = async (u: string) => ((await (await fetch(u)).json()) as { result: Row[] }).result;
const now = Date.now();
const best = (ms: number[]) => [...new Set(ms)].sort((a, b) => Math.abs(a - now - 28 * 864e5) - Math.abs(b - now - 28 * 864e5))[0]!;

const D = "https://www.deribit.com/api/v2/public/";
const all = (await get(D + "get_instruments?currency=USDC&kind=option&expired=false")).filter((i) => i.base_currency === "ETH");
const end = best(all.map((i) => Number(i.expiration_timestamp)));
const spot = Number((await get(D + "get_index_price?index_name=eth_usdc") as unknown as { index_price: number }).index_price);
const near = (k: unknown) => Math.abs(Number(k) / spot - 1) < 0.15;
const instruments = all.filter((i) => i.expiration_timestamp === end && near(i.strike));
const tickers: unknown[] = [];
for (const i of instruments) {
  let t = await get(`${D}ticker?instrument_name=${String(i.instrument_name)}`);
  for (let n = 0; !t && n < 5; n++) {
    await new Promise((r) => setTimeout(r, 2000));
    t = await get(`${D}ticker?instrument_name=${String(i.instrument_name)}`);
  }
  if (!t) throw new Error("Deribit refused a ticker: run again");
  tickers.push(t);
  await new Promise((r) => setTimeout(r, 250)); // stay under the public rate limit
}

const X = "https://api.india.delta.exchange/v2/";
const Q = "contract_types=call_options,put_options&underlying_asset_symbols=ETH";
const prods = await get(`${X}products?${Q}&states=live&page_size=1000`);
const dEnd = best(prods.map((p) => Date.parse(String(p.settlement_time))));
const keep = (o: Row, ks: string[]) => Object.fromEntries(ks.map((k) => [k, o[k]]));
const products = prods
  .filter((p) => Date.parse(String(p.settlement_time)) === dEnd && near(p.strike_price))
  .map((p) => ({ ...keep(p, ["symbol", "settlement_time", "strike_price", "contract_value", "tick_size", "contract_type", "taker_commission_rate", "state", "trading_status", "position_size_limit"]), underlying_asset: { symbol: "ETH" }, product_specs: keep(p.product_specs as Row, ["premium_commission_rate"]) }));
const [y, m, d] = new Date(dEnd).toISOString().slice(0, 10).split("-");
const names = new Set(products.map((p) => (p as Row).symbol));
const deltaTickers = (await get(`${X}tickers?${Q}&expiry_date=${d}-${m}-${y}`)).filter((t) => names.has(t.symbol));
writeFileSync(new URL("../tests/fixtures/option-feeds.json", import.meta.url), JSON.stringify({ recordedAt: now, deribit: { instruments, tickers }, delta: { products, tickers: deltaTickers } }, null, 1) + "\n");
console.log(instruments.length, tickers.length, products.length, deltaTickers.length);
