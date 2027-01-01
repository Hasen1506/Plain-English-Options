// Smallest possible DOM update: prices tick every few seconds, and replacing the
// whole screen would drop the keyboard focus and the number being typed.

export function patch(root: Element, html: string) {
  const next = document.createElement(root.tagName);
  next.innerHTML = html;
  children(root, next);
}

function children(a: Node, b: Node) {
  const want = [...b.childNodes];
  want.forEach((n, i) => {
    const old = a.childNodes[i];
    if (!old) a.appendChild(n);
    else if (old.nodeType !== n.nodeType || old.nodeName !== n.nodeName || key(old) !== key(n)) a.replaceChild(n, old);
    else if (n.nodeType === 1) element(old as Element, n as Element);
    else if (old.nodeValue !== n.nodeValue) old.nodeValue = n.nodeValue;
  });
  while (a.childNodes.length > want.length) a.removeChild(a.lastChild!);
}

const key = (n: Node) => (n as Element).id ?? "";

function element(a: Element, b: Element) {
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && name !== "open" && !(name === "tabindex" && a === document.activeElement)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a instanceof window.HTMLInputElement) {
    // never rewrite the field being typed in
    const v = b.getAttribute("value") ?? "";
    if (a !== document.activeElement && a.value !== v) a.value = v;
  } else children(a, b);
}
