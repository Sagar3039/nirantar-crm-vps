/**
 * The billing-period switch above the plan cards (home page and /pricing, inside [data-plan-periods]).
 * Each card carries its price for every period, marked data-period="yearly|quarterly|monthly"; the page is
 * prerendered with yearly showing and the others hidden. Picking a period shows that period's lines.
 * Plain DOM like the /compare calculator: MarketingPage calls initPlanPeriods(host) once the page is in the
 * DOM, and the returned function removes the listeners.
 */
export function initPlanPeriods(host) {
  const offs = [];
  host.querySelectorAll("[data-plan-periods]").forEach((box) => {
    const show = () => {
      const period = box.querySelector('input[type="radio"]:checked')?.value || "yearly";
      box.querySelectorAll("[data-period]").forEach((el) => { el.hidden = el.getAttribute("data-period") !== period; });
    };
    box.addEventListener("change", show);
    show();
    offs.push(() => box.removeEventListener("change", show));
  });
  return () => offs.forEach((off) => off());
}
