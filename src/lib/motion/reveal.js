/** Content that takes the place of a loading placeholder fades in (components/ui/skeleton.jsx). */

const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
/** At most this many rows follow each other; the rest arrive with the last one. */
const MAX_STAGGER = 10;

export function reducedMotion() {
  return typeof window === "undefined" || !window.matchMedia || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function fadeIn(node, delay) {
  node.animate?.(
    [{ opacity: 0, translate: "0 6px" }, { opacity: 1, translate: "0 0" }],
    { duration: 260, delay, easing: EASE, fill: "backwards" }
  );
}

/**
 * Called while a placeholder is being removed (it is still in the page): remembers its neighbours, and as soon as the
 * page has changed animates whatever stands between them now. Content of other parts of the page is never touched.
 */
export function revealAfter(el) {
  const parent = el?.parentNode;
  if (!parent || typeof queueMicrotask !== "function" || reducedMotion()) return;
  if (parent.matches?.("main[data-page]")) return; // a whole page: src/motion.css brings it in
  const before = el.previousSibling;
  const after = el.nextSibling;
  queueMicrotask(() => {
    if (el.isConnected || !parent.isConnected) return; // still loading (React re-ran the effect), or the whole page went
    let node = before && before.parentNode === parent ? before.nextSibling : parent.firstChild;
    const end = after && after.parentNode === parent ? after : null;
    const fresh = [];
    for (; node && node !== end; node = node.nextSibling) if (node.nodeType === 1) fresh.push(node);
    for (const n of fresh) {
      if (n.classList.contains("skeleton-group")) continue; // one placeholder after another
      // A table body (or a list) arrives row by row; anything else as one piece.
      const rows = fresh.length === 1 ? n.querySelector("tbody")?.children : null;
      if (rows?.length) [...rows].forEach((r, i) => fadeIn(r, Math.min(i, MAX_STAGGER) * 22));
      else fadeIn(n, Math.min(fresh.indexOf(n), MAX_STAGGER) * 22);
    }
  });
}
