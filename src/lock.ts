// The full app is for its owner only: the exchanges allow their prices for personal use,
// so visitors to the public site must not see them. Nothing loads or connects until the code matches.
// Only the code's hash is here; the code is 20 random characters, so it can't be worked out from it.
const HASH = "d0fe563f65114495ccb335b92ccc5e8d9e37c1097cb3c6869777fd4eb1235220";
const E2E_HASH = "5ebdb838e9935ea19ceb413a868058a4be487fae08f37d92bc0cc05d74052adb"; // "testcode", used only by the e2e build
const KEY = "peo-code";

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

async function matches(code: string): Promise<boolean> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("plain-english-options:" + clean(code)));
  const hex = [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex === (import.meta.env.VITE_E2E === "1" ? E2E_HASH : HASH);
}

/** The code on its own, or from a pasted private link. */
const fromInput = (s: string) => s.split("#code=").pop()!;

/** This page's address with the code in it, for the user's other browser. Never send it anywhere. */
export function privateLink(): string {
  let code: string | null = null;
  try {
    code = window.localStorage.getItem(KEY);
  } catch {
    /* the plain address, then */
  }
  return location.origin + location.pathname + (code ? "#code=" + code : "");
}

/** Resolves once the right code was given: in the link (#code=…), saved on this device, or typed. */
export async function unlocked(): Promise<void> {
  let store: Storage | null = null;
  try {
    store = window.localStorage;
  } catch {
    /* private mode: ask every time */
  }
  const inLink = /^#code=(.+)$/.exec(location.hash)?.[1];
  if (inLink) history.replaceState(null, "", location.pathname + location.search); // not left in the address bar
  for (const c of [inLink, store?.getItem(KEY)]) if (c && (await matches(c))) return open(c);

  const box = document.getElementById("lock")!;
  const input = box.querySelector("input")!, wrong = document.getElementById("lockNo")!;
  box.hidden = false;
  wrong.hidden = !inLink;
  return new Promise((done) => {
    box.querySelector("form")!.onsubmit = async (e) => {
      e.preventDefault();
      const code = fromInput(input.value);
      if (await matches(code)) done(open(code));
      else wrong.hidden = false;
    };
  });

  function open(code: string) {
    try {
      store?.setItem(KEY, clean(code));
    } catch {
      /* not remembered */
    }
    document.getElementById("lock")!.remove();
    document.body.classList.remove("is-locked");
  }
}
