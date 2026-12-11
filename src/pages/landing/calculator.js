/**
 * The "separate tools vs Inasuitcase" calculator on /compare (markup in pages/compare.html, inside [data-calc]).
 * Plain DOM, no React state: MarketingPage calls initCalculators(host) once the page is in the DOM, and the
 * returned function removes the listeners. The prerendered page already shows the result for the default inputs
 * (calcTotals below is shared with tests/landing-calculator.test.js, which checks the two agree).
 *
 * Example prices are ours, not quotes from any vendor: the page says so and every one is editable.
 */
import { LANDING_PRICES, LANDING_SUB_ACCOUNTS } from "../../lib/landingPlanPrices.js";

const PACKAGE_NAMES = { package_1: "Package 1", package_2: "Package 2", package_3: "Package 3", package_4: "Package 4" };

/**
 * The cheapest package with enough client sub-accounts, at its pay-monthly price (prices from
 * landingPlanPrices.js). Every package has every tool, so only the number of clients decides.
 */
export function planFor(clients) {
  const ids = Object.keys(LANDING_PRICES);
  const id = ids.find((k) => LANDING_SUB_ACCOUNTS[k] === -1 || clients <= LANDING_SUB_ACCOUNTS[k]) || ids[ids.length - 1];
  return { name: PACKAGE_NAMES[id] || id, price: LANDING_PRICES[id].monthly };
}

/** tools: [{ cost, on }] (monthly price per client). Returns the monthly totals. */
export function calcTotals(clients, tools) {
  const n = Math.max(1, Math.min(1000, Math.round(Number(clients) || 1)));
  const used = tools.filter((t) => t.on);
  const perClient = used.reduce((s, t) => s + Math.max(0, Number(t.cost) || 0), 0);
  const separate = perClient * n;
  const plan = planFor(n);
  return { clients: n, perClient, separate, plan, saving: Math.max(0, separate - plan.price), yearly: Math.max(0, separate - plan.price) * 12 };
}

export const usd = (v) => `$${Math.round(v).toLocaleString("en-US")}`;

export function initCalculators(host) {
  const offs = [];
  host.querySelectorAll("[data-calc]").forEach((form) => {
    const out = (name) => form.querySelector(`[data-calc-out="${name}"]`);
    const update = () => {
      const tools = [...form.querySelectorAll("[data-calc-tool]")].map((row) => ({
        on: row.querySelector('input[type="checkbox"]')?.checked !== false,
        cost: row.querySelector('input[type="number"]')?.value,
      }));
      const t = calcTotals(form.querySelector("[data-calc-clients]")?.value, tools);
      const set = (name, text) => { const el = out(name); if (el) el.textContent = text; };
      set("separate", usd(t.separate));
      set("plan", `${usd(t.plan.price)}`);
      set("plan-name", t.plan.name);
      set("saving", usd(t.saving));
      set("yearly", usd(t.yearly));
      set("clients", String(t.clients));
    };
    const onSubmit = (e) => e.preventDefault();
    form.addEventListener("input", update);
    form.addEventListener("change", update);
    form.addEventListener("submit", onSubmit);
    update();
    offs.push(() => {
      form.removeEventListener("input", update);
      form.removeEventListener("change", update);
      form.removeEventListener("submit", onSubmit);
    });
  });
  return () => offs.forEach((off) => off());
}
