/**
 * The home page's movement that CSS cannot start by itself. MarketingPage calls initMotion once the page is in the
 * DOM; it returns a function that stops everything. All the keyframes are in public/taste/assets/home/motion.css.
 *
 *  - Every part listed in SINGLES waits (.hm-wait) until it is on screen, then plays once (.hm-in). A GROUP plays as one
 *    when a good part of it is on screen, its items one after another (--n 0, 1, 2 ...); on a narrow screen, where
 *    the items are stacked, each plays by itself. What is already on screen when the page starts is left alone, so
 *    nothing a visitor is reading ever blinks; without this script everything is simply there.
 *  - The suitcase leans a little towards the mouse.
 */
const SINGLES = [
  ".hm-list__head > *", ".hm-day__head > *", ".hm-inbox__head > *", ".hm-tags h2", ".hm-tags__foot > p", ".hm-fares__head > *",
  ".hm-ask__head > *", ".hm-ask__list > *",
  ".pg-head > *", ".pg-tile", ".pg-card", ".pg-rows > li", ".pg-half", ".pg-split__words > *", ".pg-show__words > *", ".pg-show__art", ".pg-ticks__head > *",
  ".pg-ask .faq__item", ".pg-counts > div", ".pg-sheet", ".pg-receipt", ".pg-plans__head > *", ".pg-panel", ".pg-s .cmp",
  ".closing__cta .section-head--split > *", ".close__word",
];
const GROUPS = [
  [".hm-pack", ":scope > li"], [".hm-stairs", ".hm-rail > li, :scope > .hm-rail__bag"], [".hm-rack", ":scope > li"], [".hm-tickets", ":scope > li"],
  [".pg-board", ".pg-board__row"], [".pg-pass", ":scope > *"], [".pg-panel", ".pg-sw"], [".pg-leaves", ":scope > li"], [".pg-trail", ":scope > li"],
  [".pg-ticks", ":scope > li"], [".pg-suits", ":scope > article"],
];

export function initMotion(host) {
  if (typeof IntersectionObserver === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches) return () => {};
  const offs = [];
  const all = (sel) => [...host.querySelectorAll(sel)];
  const below = (el) => el.getBoundingClientRect().top >= window.innerHeight * 0.9;
  const play = (el, n) => {
    el.style.setProperty("--n", n);
    el.classList.replace("hm-wait", "hm-in");
  };
  /** Calls show(element, its place among the neighbours that came into view with it) once, when the element is far enough into the window. */
  const watch = (els, options, show) => {
    const seen = new IntersectionObserver((entries) => {
      const together = new Map(); // how many of the same list arrived in this batch
      entries.filter((e) => e.isIntersecting).forEach(({ target }) => {
        const n = together.get(target.parentElement) || 0;
        together.set(target.parentElement, n + 1);
        seen.unobserve(target);
        show(target, n);
      });
    }, options);
    els.forEach((el) => seen.observe(el));
    offs.push(() => seen.disconnect());
  };

  const stacked = matchMedia("(max-width: 1023px)").matches;
  const singles = SINGLES.flatMap(all);
  const groups = [];
  GROUPS.forEach(([box, items]) => all(box).forEach((el) => {
    const list = [...el.querySelectorAll(items)];
    if (stacked) singles.push(...list);
    else if (below(el)) groups.push({ el, list });
  }));
  const waiting = singles.filter(below);
  [...waiting, ...groups.flatMap((g) => g.list)].forEach((el) => el.classList.add("hm-wait"));
  watch(waiting, { rootMargin: "0px 0px -3% 0px" }, play);
  watch(groups.map((g) => g.el), { threshold: 0.35 }, (el) => groups.find((g) => g.el === el).list.forEach((item, n) => play(item, item.tagName === "LI" ? [...item.parentElement.children].indexOf(item) : n)));

  // A tag that has swung to rest is free to move under the mouse again.
  // (Giving a waiting tag its delay fires the same event, at 0 seconds.)
  const onEnd = (e) => { if (e.animationName === "hm-hang" && e.elapsedTime > 1) e.target.classList.remove("hm-in"); };
  host.addEventListener("animationend", onEnd);
  offs.push(() => host.removeEventListener("animationend", onEnd));

  const hero = host.querySelector(".hm-hero");
  const suitcase = host.querySelector(".hm-case");
  if (hero && suitcase && matchMedia("(hover: hover) and (pointer: fine)").matches) {
    let frame = 0;
    const at = { x: 0, y: 0 };
    const to = { x: 0, y: 0 };
    const step = () => {
      at.x += (to.x - at.x) * 0.09;
      at.y += (to.y - at.y) * 0.09;
      suitcase.style.setProperty("--tx", at.x.toFixed(3));
      suitcase.style.setProperty("--ty", at.y.toFixed(3));
      frame = Math.abs(to.x - at.x) + Math.abs(to.y - at.y) > 0.002 ? requestAnimationFrame(step) : 0;
    };
    const aim = (x, y) => { to.x = x; to.y = y; if (!frame) frame = requestAnimationFrame(step); };
    const onMove = (e) => aim((e.clientX / window.innerWidth - 0.5) * 2, (e.clientY / window.innerHeight - 0.5) * 2);
    const onLeave = () => aim(0, 0);
    hero.addEventListener("pointermove", onMove);
    hero.addEventListener("pointerleave", onLeave);
    offs.push(() => { cancelAnimationFrame(frame); hero.removeEventListener("pointermove", onMove); hero.removeEventListener("pointerleave", onLeave); });
  }
  return () => offs.forEach((off) => off());
}

/**
 * The prerendered page starts the suitcase's opening at its first paint; when the app takes the page over it builds the
 * same markup again, which would start the opening over. --hm-t0 (minus the time already played) makes it carry on.
 */
export function carryOnOpening() {
  const paint = performance.getEntriesByName?.("first-contentful-paint")[0];
  if (paint) document.documentElement.style.setProperty("--hm-t0", `${-Math.round(performance.now() - paint.startTime)}ms`);
}
