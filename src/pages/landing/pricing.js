/**
 * Plain-DOM behaviour of the prices (home, /pricing) and the holiday offer. MarketingPage calls these once the page is
 * in the DOM; each returns a function that removes the listeners. The prerendered page already shows the annual prices
 * and the offer as it stands.
 */

/** [data-pricing]: the Monthly / Quarterly / Annual switch fills every element with data-cycle-* texts. */
export function initPricing(host) {
  const offs = [];
  host.querySelectorAll("[data-pricing]").forEach((box) => {
    const buttons = [...box.querySelectorAll("[data-cycle]")];
    const onClick = (e) => {
      const cycle = e.currentTarget.getAttribute("data-cycle");
      buttons.forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-cycle") === cycle)));
      box.querySelectorAll("[data-cycle-monthly]").forEach((el) => { el.textContent = el.getAttribute(`data-cycle-${cycle}`); });
    };
    buttons.forEach((b) => b.addEventListener("click", onClick));
    offs.push(() => buttons.forEach((b) => b.removeEventListener("click", onClick)));
  });
  return () => offs.forEach((off) => off());
}

/** "20 days left", "Last day" or null when the offer is over. */
export function offerTimeLeft(endsAt, now = Date.now()) {
  const ms = Date.parse(endsAt) - now;
  if (!(ms > 0)) return null;
  const days = Math.ceil(ms / 86400000);
  return days === 1 ? "Last day" : `${days} days left`;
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
