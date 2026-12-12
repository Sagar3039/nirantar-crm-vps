/**
 * The marker of the open tab (or of the open page in the sidebar) slides from the old place to the new one instead of
 * jumping. It works for every tab strip, segmented switch and sidebar at once: it watches for the moment one of them
 * moves its "selected" mark, and animates the background or the underline that is already there.
 */
import { reducedMotion } from "./reveal.js";

const ATTRS = ["aria-selected", "aria-checked", "aria-current"];
const ON = { "aria-selected": "true", "aria-checked": "true", "aria-current": "page" };
const GROUP = '[role="tablist"], [role="radiogroup"], nav, aside';
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const DURATION = 240;
/** Bigger things (a chosen card, a tall option) do not slide. */
const MAX_HEIGHT = 48;
const clear = (c) => !c || c === "transparent" || /,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);

/** Pairs each newly selected element with the one in the same strip that stopped being selected. */
export function pairSelections(records) {
  const on = new Map();
  const off = new Map();
  for (const r of records) {
    const want = ON[r.attributeName];
    const now = r.target.getAttribute(r.attributeName) === want;
    const was = r.oldValue === want;
    if (now === was) continue;
    const group = r.target.closest(GROUP);
    if (!group) continue;
    (now ? on : off).set(group, r.target);
  }
  const pairs = [];
  for (const [group, to] of on) { const from = off.get(group); if (from && from !== to && from.isConnected) pairs.push({ from, to }); }
  return pairs;
}

function glide({ from, to }) {
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  if (!a.width || !b.width || b.height > MAX_HEIGHT || a.height > MAX_HEIGHT) return;
  const dx = a.left - b.left;
  const dy = a.top - b.top;
  if (!dx && !dy) return;

  // An underline drawn by ::after (PageTabs): slide that very line.
  const line = getComputedStyle(to, "::after");
  if (line.content !== "none" && parseFloat(line.height) <= 3 && !clear(line.backgroundColor)) {
    to.animate(
      [{ transform: `translateX(${dx}px) scaleX(${a.width / b.width})`, transformOrigin: "left" }, { transform: "none", transformOrigin: "left" }],
      { duration: DURATION, easing: EASE, pseudoElement: "::after" }
    );
    return;
  }

  // A filled marker: draw it under the label and move that. (Read the colour with transitions off: it may be mid-fade.)
  to.setAttribute("data-glide", "measure");
  const fill = getComputedStyle(to).backgroundColor;
  if (clear(fill) || getComputedStyle(to, "::before").content !== "none") { to.removeAttribute("data-glide"); return; }
  to.style.setProperty("--glide-fill", fill);
  to.setAttribute("data-glide", "on");
  const done = () => { to.removeAttribute("data-glide"); to.style.removeProperty("--glide-fill"); };
  const move = to.animate(
    [{ left: `${dx}px`, top: `${dy}px`, width: `${a.width}px`, height: `${a.height}px` }, { left: 0, top: 0, width: `${b.width}px`, height: `${b.height}px` }],
    { duration: DURATION, easing: EASE, pseudoElement: "::before" }
  );
  move.onfinish = done;
  move.oncancel = done;
}

/** Starts watching. Returns a function that stops. */
export function startGlide(root = document.body) {
  if (typeof MutationObserver === "undefined" || !Element.prototype.animate) return () => {};
  const seen = new MutationObserver((records) => {
    if (reducedMotion()) return;
    for (const pair of pairSelections(records)) {
      try { glide(pair); } catch (e) { pair.to.removeAttribute("data-glide"); console.debug("glide:", e); }
    }
  });
  seen.observe(root, { subtree: true, attributes: true, attributeFilter: ATTRS, attributeOldValue: true });
  return () => seen.disconnect();
}
