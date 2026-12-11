/**
 * Plain-DOM behaviour of the prices (home, /pricing) and the holiday offer. MarketingPage calls these once the page is
 * in the DOM; each returns a function that removes the listeners. The prerendered page already shows the annual prices
 * and the offer as it stands.
 */

const lessMotion = () => globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;

/** [data-pricing]: the Monthly / Quarterly / Annual switch fills every element with data-cycle-* texts. */
export function initPricing(host) {
  const offs = [];
  host.querySelectorAll("[data-pricing]").forEach((box) => {
    const buttons = [...box.querySelectorAll("[data-cycle]")];
    const onClick = (e) => {
      const cycle = e.currentTarget.getAttribute("data-cycle");
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-cycle") === cycle)));
      box.querySelectorAll("[data-cycle-monthly]").forEach((el) => {
        const text = el.getAttribute(`data-cycle-${cycle}`);
        if (el.textContent === text) return;
        el.textContent = text;
        if (!lessMotion()) el.animate?.([{ opacity: 0, transform: "translateY(.45em)" }, { opacity: 1, transform: "none" }], { duration: 380, easing: "cubic-bezier(.16, 1, .3, 1)" });
      });
    };
    buttons.forEach((b) => b.addEventListener("click", onClick));
    offs.push(() => buttons.forEach((b) => b.removeEventListener("click", onClick)));
  });
  return () => offs.forEach((off) => off());
}

/** "20 days left", "1 day left", "Last day" or null when the offer is over. */
export function offerTimeLeft(endsAt, now = Date.now()) {
  const end = Date.parse(endsAt);
  if (!(end > now)) return null;
  // Counted on the visitor's calendar to the date the page names (the offer ends at midnight in the last US time
  // zone, so twelve hours before the end is that date everywhere we show it).
  const last = new Date(end - 12 * 3600000);
  const today = new Date(now);
  const days = Math.round((Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), last.getUTCDate()) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  return days < 1 ? "Last day" : days === 1 ? "1 day left" : `${days} days left`;
}

/**
 * Any element with data-offer-ends inside or on the host: past that time its [data-offer-live] parts are hidden and
 * its [data-offer-over] parts shown; until then [data-offer-left] counts the days.
 */
export function initOffer(host, now = Date.now()) {
  host.querySelectorAll("[data-offer-ends]").forEach((box) => {
    const left = offerTimeLeft(box.getAttribute("data-offer-ends"), now);
    const all = (sel) => [...(box.matches(sel) ? [box] : []), ...box.querySelectorAll(sel)];
    all("[data-offer-live]").forEach((el) => { el.hidden = left === null; });
    all("[data-offer-over]").forEach((el) => { el.hidden = left !== null; });
    all("[data-offer-left]").forEach((el) => { el.textContent = left || ""; });
  });
}
