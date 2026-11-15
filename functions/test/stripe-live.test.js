// Run with: cd functions && node --test test/stripe-live.test.js
// Live Stripe paths without network: the real provider and billing service against a fake Stripe client.
const test = require("node:test");
const assert = require("node:assert");
const { createStripeProvider } = require("../src/billing/stripeProvider");
const { createBillingService } = require("../src/billing/service");

function fakeStripe() {
  const calls = [];
  const pms = { pm_new: { id: "pm_new", customer: null, card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2031 } } };
  const raw = {
    customers: { create: async (p) => { calls.push(["customer", p]); return { id: `cus_${calls.length}` }; } },
    paymentMethods: {
      retrieve: async (id) => { if (!pms[id]) throw new Error("No such payment_method"); return { ...pms[id] }; },
      attach: async (id, { customer }) => { calls.push(["attach", id, customer]); pms[id].customer = customer; return { ...pms[id] }; },
      detach: async () => ({}),
    },
    setupIntents: { create: async (p) => { calls.push(["setup", p]); return { id: "seti_1", client_secret: "seti_1_secret" }; } },
    paymentIntents: { create: async (p, o) => { calls.push(["charge", p, o]); return { id: "pi_1", status: "succeeded" }; } },
    refunds: { create: async () => ({ id: "re_1", status: "succeeded" }) },
  };
  return { calls, pms, gateway: { raw: () => raw } };
}

test("live provider: customer-less SetupIntent; card details read from Stripe; destination charge for SaaS", async () => {
  const fake = fakeStripe();
  const p = createStripeProvider(fake.gateway);
  const si = await p.createSetupIntent(null);
  assert.equal(si.client_secret, "seti_1_secret");
  assert.deepEqual(fake.calls.find((c) => c[0] === "setup")[1], { usage: "off_session", payment_method_types: ["card"] });
  await assert.rejects(p.attachCard("cus_1", { number: "4242424242424242" }), /never accepted/);
  const att = await p.attachCard("cus_1", { payment_method_id: "pm_new" });
  assert.deepEqual(att.card, { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2031, behavior: "ok" });
  await assert.rejects(p.attachCard("cus_other", { payment_method_id: "pm_new" }), /another customer/);
  await p.charge({ customerId: "cus_1", paymentMethodId: "pm_new", amount: 4900, transferTo: "acct_agency" });
  const [, params] = fake.calls.find((c) => c[0] === "charge");
  assert.deepEqual(params.transfer_data, { destination: "acct_agency" });
  assert.equal(params.on_behalf_of, "acct_agency");
  assert.equal(params.off_session, true);
});

test("live billing: cards are added by pm_ id only, with brand/last4 from Stripe", async () => {
  const fake = fakeStripe();
  const provider = createStripeProvider(fake.gateway);
  const store = new Map();
  let n = 0;
  const ref = (c, id) => ({ id, get: async () => ({ id, exists: store.has(`${c}/${id}`), data: () => JSON.parse(JSON.stringify(store.get(`${c}/${id}`))) }), set: async (d, o) => { const k = `${c}/${id}`; store.set(k, o?.merge && store.has(k) ? { ...store.get(k), ...d } : JSON.parse(JSON.stringify(d))); }, create: async (d) => { const k = `${c}/${id}`; if (store.has(k)) throw new Error("exists"); store.set(k, JSON.parse(JSON.stringify(d))); }, delete: async () => store.delete(`${c}/${id}`) });
  const q = (c, f = [], lim = Infinity) => ({ where: (a, _op, v) => q(c, [...f, [a, v]], lim), limit: (x) => q(c, f, x), orderBy: () => q(c, f, lim), get: async () => { const docs = [...store.entries()].filter(([k, v]) => k.startsWith(`${c}/`) && f.every(([a, val]) => v[a] === val)).slice(0, lim).map(([k, v]) => ({ id: k.split("/")[1], data: () => JSON.parse(JSON.stringify(v)) })); return { docs, empty: !docs.length }; } });
  const db = { collection: (c) => ({ doc: (id) => ref(c, id ?? `auto${++n}`), add: async (d) => { const id = `auto${++n}`; store.set(`${c}/${id}`, d); return { id }; }, where: (...a) => q(c).where(...a), limit: (x) => q(c).limit(x) }), runTransaction: async (fn) => fn({ get: (r) => r.get(), set: (r, d, o) => r.set(d, o) }) };
  store.set("Agency/A", { name: "A" });
  const svc = createBillingService({ db, provider, clock: () => Date.UTC(2026, 10, 1) });
  await assert.rejects(svc.addPaymentMethod("agency_A", { number: "4242 4242 4242 4242", exp_month: 12, exp_year: 2031, cvc: "123" }), /secure card form/);
  const pm = await svc.addPaymentMethod("agency_A", { payment_method_id: "pm_new" });
  assert.deepEqual([pm.brand, pm.last4, pm.provider_id], ["visa", "4242", "pm_new"]);
  assert.ok(fake.calls.some((c) => c[0] === "attach" && c[1] === "pm_new"));
});
