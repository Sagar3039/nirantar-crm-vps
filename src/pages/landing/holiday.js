/**
 * The movement of /holiday-offer that CSS cannot start by itself (styles and keyframes:
 * public/taste/assets/home/holiday.css). MarketingPage calls initHoliday once the page is in the DOM; on any other page
 * it does nothing. It returns a function that stops everything.
 *
 *  - The clock counts down to the end of the offer, its digits rolling over.
 *  - Baubles, doors, the tree and the gift boxes wait (.hm-wait) until they are on screen, then play once (.hm-in).
 *  - The snow leans with the mouse; scenes out of sight stand still; pointing at the present throws its confetti again.
 */
import { initOffer } from "./pricing.js";

const WAITING = ".hol-gift__words > *, .hol-bauble, .hol-door, .hol-tier, .hol-star, .hol-box, .hol-end__words > *";

/** ["20", "07", "33", "09"]: days, hours, minutes and seconds left, or null when the time is up. */
export function countdown(endsAt, now = Date.now()) {
  const left = Math.ceil((Date.parse(endsAt) - now) / 1000);
  if (!(left > 0)) return null;
  return [Math.floor(left / 86400), Math.floor(left / 3600) % 24, Math.floor(left / 60) % 60, left % 60].map((v) => String(v).padStart(2, "0"));
}

export function initHoliday(host) {
  const page = host.querySelector(".holiday-hero");
  if (!page) return () => {};
  const offs = [];
  const on = (target, type, fn) => { target.addEventListener(type, fn); offs.push(() => target.removeEventListener(type, fn)); };
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- the clock
  const clock = page.querySelector("[data-countdown]");
  const digits = [...clock.querySelectorAll("b")];
  const set = (box, to) => {
    const was = box.lastElementChild;
    if (was.textContent === to) return;
    if (still || !was.animate || !clock.classList.contains("is-on")) { was.textContent = to; return; }
    const next = was.cloneNode();
    next.textContent = to;
    box.append(next);
    const roll = { duration: 420, easing: "cubic-bezier(.3, 1.2, .4, 1)" };
    next.animate([{ transform: "translateY(-105%)" }, { transform: "none" }], roll);
    was.animate([{ transform: "none" }, { transform: "translateY(105%)" }], roll);
    setTimeout(() => was.remove(), 400);
  };
  const tick = () => {
    if (document.hidden) return;
    const left = countdown(page.getAttribute("data-offer-ends"));
    if (!left) { clearInterval(timer); initOffer(host); return; }
    // a number of days in three digits would not fit: the words above already say how many are left
    left.map((v) => v.slice(-2)).join("").split("").forEach((d, i) => set(digits[i], d));
    clock.classList.add("is-on");
  };
  const timer = setInterval(tick, 1000);
  offs.push(() => clearInterval(timer));
  on(document, "visibilitychange", tick);
  tick();

  if (still || typeof IntersectionObserver === "undefined") return () => offs.forEach((off) => off());

  // ---------- parts that play when they arrive
  const parts = [...host.querySelectorAll(WAITING)].filter((el) => el.getBoundingClientRect().top >= window.innerHeight * 0.9);
  parts.forEach((el) => el.classList.add("hm-wait"));
  const seen = new IntersectionObserver((entries) => {
    const together = new Map(); // how many neighbours arrived in this batch
    entries.filter((e) => e.isIntersecting).forEach(({ target }) => {
      const n = together.get(target.parentElement) || 0;
      together.set(target.parentElement, n + 1);
      seen.unobserve(target);
      target.style.setProperty("--n", n);
      target.classList.replace("hm-wait", "hm-in");
    });
  }, { rootMargin: "0px 0px -12% 0px" });
  parts.forEach((el) => seen.observe(el));
  offs.push(() => seen.disconnect());

  // ---------- scenes out of sight stand still
  const scenes = [...host.querySelectorAll(".hol-scene")];
  const near = new IntersectionObserver((entries) => entries.forEach((e) => e.target.classList.toggle("hol-off", !e.isIntersecting)), { rootMargin: "200px" });
  scenes.forEach((el) => near.observe(el));
  offs.push(() => near.disconnect());

  if (matchMedia("(hover: hover) and (pointer: fine)").matches) {
    scenes.forEach((el) => {
      const snow = el.querySelector(".hol-snow");
      if (snow) on(el, "pointermove", (e) => snow.style.setProperty("--wind", ((e.clientX / window.innerWidth - 0.5) * 2).toFixed(2)));
    });
    const present = page.querySelector(".hol-art");
    on(present, "pointerenter", () => present.querySelectorAll(".hol-conf").forEach((bit) => bit.getAnimations?.().forEach((a) => {
      if (a.playState !== "finished") return; // still bursting
      a.currentTime = a.effect.getTiming().delay;
      a.play();
    })));
  }
  return () => offs.forEach((off) => off());
}
