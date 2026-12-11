/**
 * The floating navbar: it takes the colour of whatever screen is under it, and one highlight slides between its words. MarketingPage calls initNav once the page is in the DOM; it returns
 * a function that stops it. Styles: public/taste/assets/home/chrome.css.
 */

const parse = (css) => {
  const n = String(css).match(/[\d.]+/g)?.map(Number);
  return n && (n.length < 4 || n[3] > 0.5) ? n.slice(0, 3) : null;
};
const mix = (a, b, share) => a.map((v, i) => Math.round(v * share + b[i] * (1 - share)));
const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The bar's look over a ground: lifted a little off a dark one, nearly white on a light one, deeper on a strong colour. */
export function navLook(ground) {
  const light = luminance(ground);
  const spread = Math.max(...ground) - Math.min(...ground);
  const css = (rgb) => `rgb(${rgb.join(", ")})`;
  if (light > 0.36) return { tone: "light", c: css(mix(ground, [255, 255, 255], 0.28)), ink: "#1c150b", cta: "#1c150b", ctaInk: "#ffffff" };
  if (spread > 90) return { tone: "colour", c: css(mix(ground, [8, 9, 10], 0.62)), ink: "#ffffff", cta: "#ffffff", ctaInk: "#14171c" };
  return { tone: "dark", c: css(mix(ground, [255, 255, 255], 0.9)), ink: "#f7f8f8", cta: "#f59e0b", ctaInk: "#1c150b" };
}

export function initNav(host) {
  const nav = host.querySelector(".nav");
  const bar = nav?.querySelector(".nav__bar");
  const links = nav?.querySelector(".nav__links");
  if (!nav || !bar || !links) return () => {};
  const offs = [];
  const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); offs.push(() => target.removeEventListener(type, fn, opts)); };

  const grounds = [...host.querySelectorAll("main > section, .footer, .closing__links")];
  const colourOf = (el) => {
    if (el.matches(".closing__links")) return parse(getComputedStyle(el, "::before").backgroundColor);
    return parse(getComputedStyle(el).backgroundColor);
  };
  let shown = null;
  let frame = 0;
  const paint = () => {
    frame = 0;
    nav.classList.toggle("is-scrolled", window.scrollY > 0);
    const box = bar.getBoundingClientRect();
    const y = box.top + box.height / 2;
    let under = null;
    grounds.forEach((el) => { const r = el.getBoundingClientRect(); if (r.top <= y && r.bottom > y) under = el; });
    if (under === shown) return;
    shown = under;
    const look = navLook((under && colourOf(under)) || [8, 9, 10]);
    nav.dataset.tone = look.tone;
    nav.style.setProperty("--nav-c", look.c);
    nav.style.setProperty("--nav-ink", look.ink);
    nav.style.setProperty("--nav-cta", look.cta);
    nav.style.setProperty("--nav-cta-ink", look.ctaInk);
  };
  const soon = () => { if (!frame) frame = requestAnimationFrame(paint); };
  on(window, "scroll", soon, { passive: true });
  on(window, "resize", soon);
  offs.push(() => cancelAnimationFrame(frame));
  paint();

  // While the phone menu is open, the page under it can't be reached with Tab or a screen reader.
  const behind = [...host.querySelectorAll("main, .footer")];
  const sheet = new MutationObserver(() => behind.forEach((el) => { el.inert = nav.classList.contains("is-open"); }));
  sheet.observe(nav, { attributes: true, attributeFilter: ["class"] });
  offs.push(() => sheet.disconnect());

  const pill = document.createElement("span");
  pill.className = "nav__pill";
  pill.setAttribute("aria-hidden", "true");
  bar.append(pill);
  offs.push(() => pill.remove());
  const follow = (e) => {
    const word = e.target.closest?.(".nav__item")?.querySelector(".nav__link");
    if (!word) return;
    pill.style.setProperty("--x", `${word.offsetLeft}px`);
    pill.style.setProperty("--w", `${word.offsetWidth}px`);
  };
  on(links, "pointerover", follow);
  on(links, "focusin", follow);
  return () => offs.forEach((off) => off());
}
