// The public page: "Check my trade" only. No prices, no wallet, no orders, no network.
import "./start/start.css";
import { createShell } from "./start/shell.ts";

let storage: Storage | null = null;
try {
  storage = window.localStorage;
} catch {
  /* private mode */
}
createShell({ root: document.getElementById("start")!, market: null, storage }).render();
