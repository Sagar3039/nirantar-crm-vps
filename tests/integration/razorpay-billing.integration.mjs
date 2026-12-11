/**
 * Integration test: the billing screens with a Razorpay account, mounted for real in jsdom (billing callable mocked,
 * window.Razorpay faked). Walks through what a person does and sees:
 *   AutoPay set-up (mandate) -> saved method shown with its per-debit limit, focus back on the button
 *   wallet top-up in rupees -> Razorpay opens after the dialog closes -> "Payment processing" when the bank is slow
 *   Pay Now on an invoice that needs approval -> failure in Razorpay's words, quiet dismiss, then paid
 *   start the free trial with AutoPay; test-mode note; locked button when Razorpay keys are missing
 *   Stripe / older servers: the card flows exactly as before
 *   Pause / Reactivate / add-ons / SaaS reactivation / lock screen answering "approve in Razorpay" (requires_action)
 *   -> Checkout for the returned invoice -> completed; "processing" (pending) -> processing note, never a success
 *   platform admin "Adjust balance" (wallet / credit, reason, request_id reused on retry) and SaaS "Add client"
 *   (request_id, pending first payment)
 * Run: node tests/integration/razorpay-billing.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
// Node has its own Event / CustomEvent; dialogs dispatch them on jsdom elements, which only accept jsdom's.
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const BILLING = here('./billing-api-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    ...(await import('./vps-test-aliases.mjs')).vpsAliases(),
    { find: /^@\/lib\/billingApi$/, replacement: BILLING },
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
    { find: /^@\/lib\/EntitlementsContext$/, replacement: here('./entitlements-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const api = await server.ssrLoadModule(BILLING);
const { default: AgencyBilling } = await server.ssrLoadModule('/src/components/billing/AgencyBilling.jsx');
const { default: StartTrialScreen } = await server.ssrLoadModule('/src/components/billing/StartTrialScreen.jsx');
const { MemoryRouter } = await server.ssrLoadModule('react-router-dom');
const { toasts: toastLog } = await server.ssrLoadModule(SONNER);
const h = React.createElement;

const results = [];
const check = (name, ok, detail = '') => results.push([ok ? 'PASS' : 'FAIL', name, ok ? '' : detail]);
const errors = [];
const origError = console.error; console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); };
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 15)); }); };
const body = () => document.body.textContent.replace(/\s+/g, ' ');
const buttons = () => [...document.querySelectorAll('button')];
const btn = (label) => buttons().find((b) => b.textContent.replace(/\s+/g, ' ').trim().includes(label));
const click = async (el) => { await act(async () => { el.click(); }); await settle(); };
const typeInto = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(4);
};
const typeText = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  });
  await settle(4);
};
const callsOf = (action) => api.calls.filter((c) => c.action === action && !c.saas);
const toasts = (type) => toastLog.list.filter((t) => !type || t.type === type).map((t) => ({ textContent: t.message }));

/* ---- fake Razorpay ---- */
const rz = [];
class FakeRazorpay {
  constructor(options) { this.options = options; this.events = {}; this.opened = false; rz.push(this); }
  on(evt, fn) { this.events[evt] = fn; }
  open() { this.opened = true; }
  close() {}
}
w.Razorpay = FakeRazorpay;
const PAID = (n) => ({ razorpay_payment_id: `pay_${n}`, razorpay_order_id: `order_${n}`, razorpay_signature: `sig_${n}` });
const lastRz = () => rz[rz.length - 1];
const pay = async (n) => { await act(async () => { lastRz().options.handler(PAID(n)); }); await settle(); };
const dismiss = async () => { await act(async () => { lastRz().options.modal.ondismiss(); }); await settle(); };
const fail = async (description) => { await act(async () => { lastRz().events['payment.failed']({ error: { description, reason: 'payment_failed' } }); }); await settle(4); };

/* ---- fake billing server ---- */
const iso = (d) => new Date(Date.now() + d * 86400000).toISOString();
const RZP = { name: 'razorpay', keyId: 'rzp_test_1', currency: 'INR', live: false };
const CATALOG_INR = {
  plans: [
    { id: 'package_1', name: 'Package 1', tagline: 'Two sub-accounts', price_monthly: 299900, price_quarterly: 809700, price_yearly: 2999000, limits: { sub_accounts: 2, users: -1, contacts: 100000 }, modules: [], features: {} },
    { id: 'package_2', name: 'Package 2', tagline: 'Five sub-accounts', price_monthly: 999900, price_quarterly: 2699700, price_yearly: 9999000, limits: { sub_accounts: 5, users: -1, contacts: 200000 }, modules: [], features: {} },
  ],
  intervals: ['monthly', 'quarterly', 'yearly'],
  addons: [], rate_card: { sms_outbound: { label: 'SMS', unit: 'message', micros: 790000 } }, test_cards: {}, trial_days: 14, yearly_discount_months: 2,
  currency: 'INR', payment_mode: 'test',
  // The owner's INR top-up limits (BillingConfig/prices): the dialog uses exactly what the server enforces.
  prices: { wallet: { topup_min: 10000, topup_max: 10000000 } },
};
const CATALOG_USD = { ...CATALOG_INR, prices: null, currency: undefined, payment_mode: 'test', test_cards: { 4242424242424242: { note: 'Succeeds' } } };

function makeAccount(over = {}) {
  return {
    key: 'agency_ag1', scope: 'agency', status: 'trialing', plan_kind: 'platform', plan_id: 'unlimited', plan_name: 'Unlimited', interval: 'monthly',
    price_cents: 999900, addons_cents: 0, addons: [], trial_end: iso(10), current_period_end: iso(10), credit_cents: 0, default_payment_method_id: null,
    billing_details: {}, wallet: { balance_micros: 1000e6, auto_recharge: { enabled: false, threshold_cents: 100000, amount_cents: 500000 }, block_on_empty: false },
    rebilling: { enabled: false, markup_percent: 0 }, earnings_micros: 0, pause_price_cents: 270000,
    entitlements: { trial_days_left: 10, features: { rebilling: false, saas_mode: false }, state: 'trial' },
    ...over,
  };
}

function server_({ provider = RZP, catalog = CATALOG_INR, account = makeAccount(), methods = [], invoices = [], extra = {} } = {}) {
  const db = { account, methods: [...methods], invoices: [...invoices] };
  api.calls.length = 0;
  api.state.handler = async (action, data) => {
    if (extra[action]) return extra[action](data, db);
    switch (action) {
      case 'catalog': return catalog;
      case 'summary': return provider ? { account: db.account, provider } : { account: db.account };
      case 'overview': return { account: db.account, payment_methods: db.methods, invoices: db.invoices };
      case 'invoices': return { invoices: db.invoices };
      case 'transactions': return { transactions: [] };
      case 'founding_offer': return { enabled: false };
      case 'payment_method_setup_start': return { checkout: { key: 'rzp_test_1', order_id: 'order_m1', amount: 100, currency: 'INR', customer_id: 'cust_1', recurring: '1', name: 'Nirantar CRM', description: 'Set up AutoPay' } };
      case 'payment_method_setup_complete': {
        const pm = { id: 'pm_1', type: 'upi', vpa: 'owner@okhdfc', max_amount: 1500000, status: 'active', is_default: true };
        db.methods.push(pm); db.account = { ...db.account, default_payment_method_id: 'pm_1' };
        return { paymentMethod: pm };
      }
      case 'top_up_start': return { checkout: { key: 'rzp_test_1', order_id: 'order_t1', amount: data.amount_minor, currency: 'INR', name: 'Nirantar CRM', description: 'Wallet top-up' } };
      case 'top_up_complete': return { status: 'pending', wallet: db.account.wallet };
      case 'invoice_pay_start': return { checkout: { key: 'rzp_test_1', order_id: `order_${data.invoice_id}`, amount: 2000000, currency: 'INR', name: 'Nirantar CRM' } };
      case 'invoice_pay_complete': {
        db.invoices = db.invoices.map((i) => (i.id === 'inv_7' ? { ...i, status: 'paid' } : i));
        return { status: 'succeeded', invoice: db.invoices.find((i) => i.id === 'inv_7') };
      }
      case 'start_trial': return { ok: true };
      default: return {};
    }
  };
  return db;
}

let root = null;
const mount = async (el) => {
  if (root) await act(async () => { root.unmount(); });
  document.body.innerHTML = '<div id="root"></div>';
  rz.length = 0;
  toastLog.list.length = 0;
  root = createRoot(document.getElementById('root'));
  await act(async () => { root.render(h(MemoryRouter, null, el)); });
  await settle(16);
};

/* ================================================================ scenarios */

// 1. Plan tab: test mode, AutoPay explainer, rupee prices
server_();
await mount(h(AgencyBilling, { initialTab: 'plan' }));
check('test-mode note is shown when Razorpay is not live', body().includes('Payments are in test mode') && body().includes('no real money moves'));
check('plan prices are in rupees with Indian grouping', body().includes('₹9,999') && body().includes('₹2,999'), body().slice(0, 400));
check('AutoPay explainer: ₹15,000 approval and 24-hour notice', body().includes('How AutoPay works') && body().includes('Debits above ₹15,000 need your approval each time') && body().includes('24 hours before each automatic debit'));
check('no "$" amounts on a rupee account', !/\$\d/.test(body()));

// 2. Payment methods: AutoPay mandate set-up
server_();
await mount(h(AgencyBilling, { initialTab: 'payment-methods' }));
check('Payment Methods offers "Set Up AutoPay", not the card form', Boolean(btn('Set Up AutoPay')) && !btn('Add Card'));
const setUpBtn = btn('Set Up AutoPay');
await act(async () => { setUpBtn.click(); setUpBtn.click(); });
await settle();
check('a double click starts one set-up', callsOf('payment_method_setup_start').length === 1 && rz.length === 1, `starts=${callsOf('payment_method_setup_start').length} windows=${rz.length}`);
check('Razorpay gets the server mandate options and the app colour', lastRz()?.opened && lastRz().options.order_id === 'order_m1' && lastRz().options.recurring === '1' && lastRz().options.customer_id === 'cust_1' && lastRz().options.theme.color === '#2563EB');
check('the button says what is happening while Razorpay is open', setUpBtn.textContent.includes('Waiting for Razorpay') && setUpBtn.getAttribute('aria-busy') === 'true');
await pay('m1');
const complete = callsOf('payment_method_setup_complete')[0];
check('payment_method_setup_complete gets exactly the three Razorpay fields', complete && JSON.stringify(complete.data) === JSON.stringify(PAID('m1')), JSON.stringify(complete?.data));
check('the saved AutoPay shows with its per-debit limit', body().includes('UPI AutoPay · owner@okhdfc') && body().includes('Up to ₹15,000 per debit'));
check('a success toast names the method', toasts('success').some((t) => t.textContent.includes('AutoPay set up: UPI AutoPay · owner@okhdfc · up to ₹15,000 per debit')));
check('focus is back on the button that opened Razorpay', document.activeElement === setUpBtn, document.activeElement?.outerHTML?.slice(0, 120));
check('card is the default AutoPay kind and sends no extra data', complete && !callsOf('payment_method_setup_start')[0]?.data?.method, JSON.stringify(callsOf('payment_method_setup_start')[0]?.data));

// 2b. Choosing UPI AutoPay asks the server for a UPI authorisation
server_();
await mount(h(AgencyBilling, { initialTab: 'payment-methods' }));
const methodSelect = document.querySelector('select[id^="autopay-method-"]');
check('the AutoPay kind can be chosen (card, UPI AutoPay, bank eMandate)', methodSelect && [...methodSelect.options].map((o) => o.value).join(',') === 'card,upi,emandate');
await act(async () => {
  const setValue = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
  setValue.call(methodSelect, 'upi');
  methodSelect.dispatchEvent(new window.Event('change', { bubbles: true }));
});
await act(async () => { btn('Set Up AutoPay').click(); });
await settle();
check('UPI AutoPay is requested from the server', callsOf('payment_method_setup_start')[0]?.data?.method === 'upi', JSON.stringify(callsOf('payment_method_setup_start')[0]?.data));
await dismiss();

// 3. Wallet top-up -> pending
const walletDb = server_({ extra: {
  transactions: (data, db) => ({ transactions: db.tx || [], next_cursor: null }),
  top_up_start: (data) => ({ invoice_id: 'tu_1', checkout: { key: 'rzp_test_1', order_id: 'order_t1', amount: data.amount_minor, currency: 'INR', name: 'Nirantar CRM', description: 'Wallet top-up' } }),
} });
await mount(h(AgencyBilling, { initialTab: 'wallet' }));
// Balances show 2 decimals (sub-cent precision is only for single usage charges in the ledger).
check('wallet balance is in rupees', body().includes('₹1,000.00') && !body().includes('₹1,000.0000'));
check('auto-recharge fields are labelled in rupees, with the e-mandate hint', body().includes('When balance falls below (₹)') && body().includes('2 days of usage'));
const addFunds = btn('Add Funds');
await click(addFunds);
check('top-up dialog: rupee presets, rupee range, no card picker', ['₹500', '₹1,000', '₹2,500', '₹5,000'].every((a) => buttons().some((b) => b.textContent === a)) && body().includes('Custom amount (₹100 to ₹1,00,000)') && !body().includes('Pay with'));
const custom = document.getElementById('topup-custom');
await typeInto(custom, '50');
check('too small a custom amount is explained and blocks paying', body().includes('The minimum top-up is ₹100.') && btn('Continue to Pay')?.disabled === true);
await typeInto(custom, '');
await click(buttons().find((b) => b.textContent === '₹2,500'));
await click(btn('Continue to Pay ₹2,500.00'));
check('top_up_start gets the amount in paise', callsOf('top_up_start')[0]?.data?.amount_minor === 250000, JSON.stringify(callsOf('top_up_start')[0]?.data));
check('the dialog closes before Razorpay opens', !document.querySelector('[role="dialog"]') && lastRz()?.opened === true && lastRz().options.amount === 250000);
await pay('t1');
check('top_up_complete gets the three Razorpay fields', JSON.stringify(callsOf('top_up_complete')[0]?.data) === JSON.stringify(PAID('t1')));
check('a pending top-up says "Payment processing — we\'ll update this when your bank confirms"', /Payment processing — we.ll update this when your bank confirms/.test(body()) && body().includes('₹2,500.00 top-up'));
check('no success is claimed for a pending top-up', !toasts('success').length && !body().includes('added to wallet'));
check('focus is back on Add Funds', document.activeElement === addFunds, document.activeElement?.outerHTML?.slice(0, 120));
// A usage debit that moves the balance meanwhile is not the top-up: only its own ledger credit is announced.
walletDb.account = { ...walletDb.account, wallet: { ...walletDb.account.wallet, balance_micros: 999e6 } };
walletDb.tx = [{ id: 'u1', type: 'usage', description: 'Conversation AI message: 1 message', amount_micros: -1e6, balance_after_micros: 999e6, created_at: new Date().toISOString() }];
await click(btn('Refresh'));
check('a usage debit during a pending top-up is not announced as the top-up', !toasts('success').length && /Payment processing/.test(body()), JSON.stringify(toasts('success')));
walletDb.account = { ...walletDb.account, wallet: { ...walletDb.account.wallet, balance_micros: 3499e6 } };
walletDb.tx = [{ id: 'wtx_tu_1', type: 'topup', ref: 'tu_1', description: 'Manual top-up', amount_micros: 250000 * 10000, balance_after_micros: 3499e6, created_at: new Date().toISOString() }, ...walletDb.tx];
await click(btn('Refresh'));
check('the top-up is announced once its own credit is in the ledger', toasts('success').some((t) => t.textContent.includes('₹2,500.00 added to wallet')) && !/Payment processing/.test(body()), JSON.stringify(toasts()));

// 4. Invoices: Pay Now on an invoice that needs approval
const INVOICES = [
  { id: 'inv_7', number: 'INV-7', status: 'requires_action', type: 'subscription', description: 'Unlimited plan, yearly', total_cents: 2000000, created_at: iso(-1) },
  { id: 'inv_6', number: 'INV-6', status: 'paid', type: 'subscription', description: 'Unlimited plan', total_cents: 999900, created_at: iso(-30) },
  { id: 'inv_8', number: 'INV-8', status: 'pending', type: 'wallet_topup', description: 'Wallet top-up', total_cents: 250000, created_at: iso(0) },
];
server_({ invoices: INVOICES });
await mount(h(AgencyBilling, { initialTab: 'history' }));
check('statuses read "Approval needed" and "Processing"', body().includes('Approval needed') && body().includes('Processing'));
check('amounts are in rupees', body().includes('₹20,000.00') && body().includes('₹9,999.00'));
check('a processing invoice shows the processing note', /Payment processing — we.ll update this when your bank confirms/.test(body()));
const payNow = buttons().filter((b) => b.textContent.trim() === 'Pay Now');
check('only the invoice that needs paying has Pay Now', payNow.length === 1 && payNow[0].getAttribute('aria-label') === 'Pay Now: invoice INV-7', String(payNow.length));
await click(payNow[0]);
check('invoice_pay_start gets the invoice id', callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_7');
await fail('Your bank declined this payment.');
await dismiss();
check('a failed payment shows Razorpay\'s description', toasts('error').some((t) => t.textContent.includes('Your bank declined this payment.')));
check('nothing is confirmed after a failure', callsOf('invoice_pay_complete').length === 0);
const errorsBefore = toasts('error').length;
await click(payNow[0]);
await dismiss();
check('closing the window says nothing', toasts('error').length === errorsBefore && callsOf('invoice_pay_complete').length === 0);
await click(payNow[0]);
await pay('i3');
check('a paid invoice is confirmed and announced', callsOf('invoice_pay_complete').length === 1 && toasts('success').some((t) => t.textContent.includes('Invoice INV-7 paid')));

// 5. Plan tab notice for a debit above ₹15,000 that needs approval
server_({ invoices: INVOICES, account: makeAccount({ status: 'active', default_payment_method_id: 'pm_1' }), methods: [{ id: 'pm_1', type: 'upi', vpa: 'owner@okhdfc', max_amount: 1500000, is_default: true }] });
await mount(h(AgencyBilling, { initialTab: 'plan' }));
check('plan tab asks to approve the payment above ₹15,000', body().includes('Approve your payment') && Boolean(btn('Pay ₹20,000.00 Now')));

// 6. Start the trial with AutoPay
const trialDb = server_();
await mount(h(StartTrialScreen));
check('trial screen asks for AutoPay, not a card', Boolean(btn('Set Up AutoPay and Start Trial')) && !btn('Add Card and Start Trial') && body().includes('How AutoPay works'));
await click(btn('Set Up AutoPay and Start Trial'));
await pay('m1');
const trial = callsOf('start_trial')[0];
check('the trial starts with the new AutoPay method', trial?.data?.paymentMethodId === 'pm_1' && trial?.data?.planId === 'package_2', JSON.stringify(trial?.data));
check('trial start is announced', toasts('success').some((t) => t.textContent.includes('14-day free trial has started')));
void trialDb;

// 7. Razorpay keys missing: visible, locked, explained
server_({ provider: { name: 'razorpay', keyId: null, currency: 'INR', live: true } });
await mount(h(AgencyBilling, { initialTab: 'payment-methods' }));
const locked = buttons().find((b) => (b.getAttribute('title') || '').includes('Set up AutoPay - locked'));
check('Set Up AutoPay stays visible but locked', Boolean(locked) && !body().includes('Payments are in test mode'));
if (locked) await click(locked);
check('the lock explains why', body().includes("Online payments aren't switched on for this account yet."));
check('no Razorpay window without keys', rz.length === 0 && callsOf('payment_method_setup_start').length === 0);

// 8. Stripe and older servers: unchanged card flows
for (const [label, provider] of [['Stripe', { name: 'stripe', keyId: null, currency: 'USD', live: true }], ['older server (no provider)', null]]) {
  server_({ provider, catalog: CATALOG_USD, account: makeAccount({ price_cents: 29700 }), methods: [{ id: 'pm_s', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2034, is_default: true }],
    invoices: [{ id: 'inv_s', number: 'INV-S', status: 'open', type: 'subscription', description: 'Unlimited plan', total_cents: 29700, created_at: iso(-1) }] });
  await mount(h(AgencyBilling, { initialTab: 'payment-methods' }));
  check(`${label}: "Add Card", no AutoPay`, Boolean(btn('Add Card')) && !body().includes('AutoPay') && body().includes('Visa •••• 4242'));
  await mount(h(AgencyBilling, { initialTab: 'history' }));
  check(`${label}: open invoice keeps "Retry Payment" in dollars`, Boolean(btn('Retry Payment')) && !buttons().some((b) => b.textContent.trim() === 'Pay Now') && body().includes('$297.00'));
  await mount(h(AgencyBilling, { initialTab: 'wallet' }));
  await click(btn('Add Funds'));
  check(`${label}: top-up dialog keeps the card picker and dollar amounts`, body().includes('Pay with') && Boolean(btn('Pay $25.00')) && buttons().some((b) => b.textContent === '$100'));
  check(`${label}: no test-mode note unless the server says so`, provider ? !body().includes('Payments are in test mode') : !body().includes('Payments are in test mode'));
}

/* ---- actions whose answer is "pay in Razorpay" (requires_action) or "processing" (pending) ---- */
const UPI = [{ id: 'pm_1', type: 'upi', vpa: 'owner@okhdfc', max_amount: 1500000, is_default: true }];
const activeAccount = (over = {}) => makeAccount({ status: 'active', default_payment_method_id: 'pm_1', current_period_end: iso(20), entitlements: { trial_days_left: 0, features: { rebilling: false, saas_mode: false }, state: 'active' }, ...over });
const pausedAccount = () => activeAccount({ status: 'paused', pause: { active: true } });
const raInvoice = (id, description, total) => ({ id, number: id.toUpperCase().replace('_', '-'), status: 'requires_action', type: 'subscription', description, total_cents: total, created_at: iso(0) });
// The server's answer when the customer has to approve the debit in Razorpay (e.g. above ₹15,000).
const needsApproval = (inv) => ({ ok: false, status: 'requires_action', requires_action: true, checkout: { key: 'rzp_test_1', order_id: `order_${inv.id}`, amount: inv.total_cents, currency: 'INR', name: 'Nirantar CRM' }, invoice: inv });
const stillPending = (id) => ({ ok: false, status: 'pending', pending: true, invoice: { id, status: 'pending', total_cents: 270000, created_at: iso(0) } });
const waitForRazorpay = async () => { for (let i = 0; i < 40 && !lastRz()?.opened; i++) await settle(2); };
const PENDING_RE = /Payment processing — we.ll update this when your bank confirms/;

// 9. Pause: the Pause plan's first charge needs approval -> dialog closes, Razorpay opens, then the pause completes
{
  const inv = raInvoice('inv_p1', 'Pause Account plan', 270000);
  server_({ account: activeAccount(), methods: UPI, extra: {
    pause: (d, db) => { db.invoices = [inv]; return needsApproval(inv); },
    invoice_pay_complete: (d, db) => {
      db.invoices = [{ ...inv, status: 'paid' }]; db.account = { ...db.account, status: 'paused', pause: { active: true } };
      return { status: 'succeeded', invoice: db.invoices[0] };
    },
  } });
  await mount(h(AgencyBilling, { initialTab: 'plan' }));
  await click(btn('Pause Account'));
  await click(btn('Pause for ₹2,700.00/mo'));
  await waitForRazorpay();
  check('Pause needing approval: one pause call, no "Account paused" yet', callsOf('pause').length === 1 && !toasts('success').length, JSON.stringify(toastLog.list));
  check('Pause needing approval: the dialog closes and Razorpay opens for the returned invoice',
    !document.querySelector('[role="dialog"]') && callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_p1' && lastRz()?.opened === true && lastRz().options.order_id === 'order_inv_p1',
    JSON.stringify(callsOf('invoice_pay_start')));
  await pay('p1');
  check('Pause needing approval: invoice_pay_complete gets the Razorpay fields, then "Account paused"',
    JSON.stringify(callsOf('invoice_pay_complete')[0]?.data) === JSON.stringify(PAID('p1')) && toasts('success').some((t) => t.textContent === 'Account paused'),
    JSON.stringify(toastLog.list));
  check('Pause needing approval: the plan tab shows the paused account afterwards', body().includes('Your account is paused'));
}

// 10. Reactivate a paused account: needs approval -> Razorpay from the Reactivate button, which says what is happening
{
  const inv = raInvoice('inv_r1', 'Unlimited plan', 2000000);
  server_({ account: pausedAccount(), methods: UPI, extra: {
    resume: (d, db) => { db.invoices = [inv]; return needsApproval(inv); },
    invoice_pay_complete: (d, db) => {
      db.invoices = [{ ...inv, status: 'paid' }]; db.account = { ...db.account, status: 'active', pause: null };
      return { status: 'succeeded', invoice: db.invoices[0] };
    },
  } });
  await mount(h(AgencyBilling, { initialTab: 'plan' }));
  const reactivate = btn('Reactivate Account');
  await click(reactivate);
  await waitForRazorpay();
  check('Reactivate needing approval: Razorpay opens for the returned invoice, no success yet',
    callsOf('resume').length === 1 && callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_r1' && lastRz()?.opened === true && !toasts('success').length);
  check('Reactivate needing approval: the button says Razorpay is open and stays focusable',
    reactivate.textContent.includes('Waiting for Razorpay') && reactivate.getAttribute('aria-busy') === 'true' && !reactivate.disabled, reactivate.outerHTML.slice(0, 200));
  await pay('r1');
  check('Reactivate needing approval: completed, then "Account reactivated"',
    callsOf('invoice_pay_complete').length === 1 && toasts('success').some((t) => t.textContent === 'Account reactivated') && !body().includes('Your account is paused'),
    JSON.stringify(toastLog.list));
}

// 11. Add-on that needs approval: Razorpay, then enabled; focus back on the add-on's button
{
  const inv = raInvoice('inv_a1', 'Add-on: Extra Phone Numbers', 99900);
  const catalog = { ...CATALOG_INR, addons: [{ id: 'extra_numbers', name: 'Extra Phone Numbers', desc: 'Ten more numbers', price_monthly: 99900 }] };
  server_({ catalog, account: activeAccount(), methods: UPI, extra: {
    set_addon: () => needsApproval(inv),
    invoice_pay_complete: (d, db) => { db.account = { ...db.account, addons: ['extra_numbers'] }; return { status: 'succeeded', invoice: { ...inv, status: 'paid' } }; },
  } });
  await mount(h(AgencyBilling, { initialTab: 'addons' }));
  const enable = btn('Enable Add-on');
  await click(enable);
  await waitForRazorpay();
  check('Add-on needing approval: set_addon, then Razorpay for its invoice, no "enabled" yet',
    JSON.stringify(callsOf('set_addon')[0]?.data) === JSON.stringify({ addonId: 'extra_numbers', enabled: true }) && callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_a1' && lastRz()?.opened === true && !toasts('success').length);
  await pay('a1');
  check('Add-on needing approval: completed, "Extra Phone Numbers enabled", button now removes it',
    callsOf('invoice_pay_complete').length === 1 && toasts('success').some((t) => t.textContent === 'Extra Phone Numbers enabled') && Boolean(btn('Remove Add-on')),
    JSON.stringify(toastLog.list));
  check('Add-on needing approval: focus is back on the add-on button', document.activeElement === enable, document.activeElement?.outerHTML?.slice(0, 120));
}

// 12. Pending answers: "Payment processing" note, never a success toast, no Razorpay
{
  server_({ account: pausedAccount(), methods: UPI, extra: { resume: () => stillPending('inv_r2') } });
  await mount(h(AgencyBilling, { initialTab: 'plan' }));
  await click(btn('Reactivate Account'));
  check('Reactivate still processing: processing note shown, no success toast, no Razorpay',
    PENDING_RE.test(body()) && Boolean(document.querySelector('[role="status"]')) && !toasts('success').length && rz.length === 0 && toasts('default').some((t) => PENDING_RE.test(t.textContent)),
    JSON.stringify(toastLog.list));

  const catalog = { ...CATALOG_INR, addons: [{ id: 'extra_numbers', name: 'Extra Phone Numbers', desc: 'Ten more numbers', price_monthly: 99900 }] };
  server_({ catalog, account: activeAccount(), methods: UPI, extra: { set_addon: () => stillPending('inv_a2') } });
  await mount(h(AgencyBilling, { initialTab: 'addons' }));
  await click(btn('Enable Add-on'));
  check('Add-on still processing: processing note shown, no "enabled" toast', PENDING_RE.test(body()) && !toasts('success').length && rz.length === 0, JSON.stringify(toastLog.list));
}

// 13. SaaS client reactivation (sub-account billing): pending -> processing note; requires_action -> Razorpay
{
  const { default: SubAccountBilling } = await server.ssrLoadModule('/src/components/billing/SubAccountBilling.jsx');
  const saasAccount = () => makeAccount({ key: 'sub_s1', scope: 'subaccount', plan_kind: 'saas', status: 'canceled', plan_name: 'Growth', price_cents: 499900, default_payment_method_id: 'pm_1' });
  server_({ account: saasAccount(), methods: UPI, extra: { saas_reactivate: () => stillPending('inv_s1') } });
  await mount(h(SubAccountBilling, { accountId: 's1' }));
  await click(btn('Reactivate Subscription'));
  check('SaaS reactivation still processing: processing note, no "Subscription reactivated"',
    callsOf('saas_reactivate')[0]?.target?.accountId === 's1' && PENDING_RE.test(body()) && !toasts('success').length, JSON.stringify(toastLog.list));

  const inv = raInvoice('inv_s2', 'Growth (monthly)', 499900);
  server_({ account: saasAccount(), methods: UPI, extra: {
    saas_reactivate: () => needsApproval(inv),
    invoice_pay_complete: (d, db) => { db.account = { ...db.account, status: 'active' }; return { status: 'succeeded', invoice: { ...inv, status: 'paid' } }; },
  } });
  await mount(h(SubAccountBilling, { accountId: 's1' }));
  await click(btn('Reactivate Subscription'));
  await waitForRazorpay();
  check('SaaS reactivation needing approval: Razorpay opens for the invoice', callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_s2' && lastRz()?.opened === true);
  await pay('s2');
  check('SaaS reactivation needing approval: completed, then "Subscription reactivated"', toasts('success').some((t) => t.textContent === 'Subscription reactivated'), JSON.stringify(toastLog.list));
}

// 14. Lock screen of a paused agency: Reactivate needing approval -> Razorpay -> back in
{
  const { default: AccountLockScreen } = await server.ssrLoadModule('/src/components/billing/AccountLockScreen.jsx');
  const { entitlements } = await server.ssrLoadModule(here('./entitlements-mock.jsx'));
  const before = { lockReason: entitlements.lockReason, refresh: entitlements.refresh };
  let refreshed = 0;
  Object.assign(entitlements, { lockReason: 'paused', refresh: () => { refreshed++; } });
  const inv = raInvoice('inv_l1', 'Unlimited plan', 2000000);
  server_({ extra: {
    resume: () => needsApproval(inv),
    invoice_pay_complete: () => ({ status: 'succeeded', invoice: { ...inv, status: 'paid' } }),
  } });
  await mount(h(AccountLockScreen));
  await click(btn('Reactivate Account'));
  await waitForRazorpay();
  check('Lock screen: resume for the agency, then Razorpay for the invoice', callsOf('resume')[0]?.target?.agencyId === 'ag1' && callsOf('invoice_pay_start')[0]?.data?.invoice_id === 'inv_l1' && lastRz()?.opened === true && !toasts('success').length);
  await pay('l1');
  check('Lock screen: completed, "welcome back", entitlements refreshed', toasts('success').some((t) => t.textContent === 'Account reactivated - welcome back') && refreshed >= 2, `refreshed=${refreshed} ${JSON.stringify(toastLog.list)}`);

  server_({ extra: { resume: () => stillPending('inv_l2') } });
  await mount(h(AccountLockScreen));
  await click(btn('Reactivate Account'));
  check('Lock screen still processing: processing note, no success', PENDING_RE.test(body()) && !toasts('success').length && rz.length === 0);
  Object.assign(entitlements, before);
}

// 15. Stripe / mock answers (no status) behave exactly as before
{
  server_({ provider: { name: 'stripe', keyId: null, currency: 'USD', live: true }, catalog: CATALOG_USD, account: activeAccount({ price_cents: 29700, pause_price_cents: 2700 }),
    methods: [{ id: 'pm_1', brand: 'visa', last4: '4242', exp_month: 12, exp_year: 2034, is_default: true }],
    extra: { pause: (d, db) => { db.account = { ...db.account, status: 'paused', pause: { active: true } }; return { ok: true, account: db.account, invoice: { id: 'inv_x', status: 'paid' } }; } } });
  await mount(h(AgencyBilling, { initialTab: 'plan' }));
  await click(btn('Pause Account'));
  await click(btn('Pause for $27.00/mo'));
  check('Stripe pause: "Account paused" straight away, no Razorpay, no Pay Now',
    toasts('success').some((t) => t.textContent === 'Account paused') && rz.length === 0 && !callsOf('invoice_pay_start').length && !document.querySelector('[role="dialog"]') && !PENDING_RE.test(body()),
    JSON.stringify(toastLog.list));
}

/* ---- platform admin: adjust an agency's wallet / credit ---- */
{
  const fb = await server.ssrLoadModule(FIREBASE);
  const { default: PlatformAgencies } = await server.ssrLoadModule('/src/pages/PlatformAgencies.jsx');
  fb.callables.listAgencies = () => ({ agencies: [{ id: 'ag9', name: 'Apex Media', owner_email: 'owner@apex.in', status: 'active' }] });
  const ledger = [{ id: 'adj_0', kind: 'credit', amount_minor: 50000, currency: 'INR', reason: 'Launch offer', admin_uid: 'u0', admin_email: 'ops@nirantar.in', created_at: iso(-3), balance_after_minor: 50000 }];
  const net = { failNext: 0, reject: null };
  server_({ account: makeAccount({ currency: 'INR', credit_cents: 50000 }), extra: {
    admin_adjustments: () => ({ adjustments: [...ledger] }),
    admin_adjust: (d, db) => {
      if (net.failNext > 0) { net.failNext--; throw Object.assign(new Error("We couldn't reach the server. Try again."), { code: 'unavailable' }); }
      if (net.reject) { const m = net.reject; net.reject = null; throw Object.assign(new Error(m), { code: 'invalid-argument' }); }
      const dup = ledger.find((a) => a.request_id === d.request_id);
      if (dup) return { ok: true, duplicate: true, adjustment: dup, account: db.account };
      const wallet = d.kind === 'wallet';
      if (wallet) db.account = { ...db.account, wallet: { ...db.account.wallet, balance_micros: db.account.wallet.balance_micros + d.amount_minor * 10000 } };
      else db.account = { ...db.account, credit_cents: db.account.credit_cents + d.amount_minor };
      const adjustment = { id: `adj_${ledger.length}`, kind: d.kind, amount_minor: d.amount_minor, currency: 'INR', reason: d.reason, admin_uid: 'u1', admin_email: 'owner@example.com', created_at: new Date().toISOString(),
        balance_after_minor: wallet ? db.account.wallet.balance_micros / 10000 : db.account.credit_cents };
      ledger.unshift({ ...adjustment, request_id: d.request_id });
      return { ok: true, duplicate: false, adjustment, account: db.account };
    },
  } });
  await mount(h(PlatformAgencies));
  const open = document.querySelector('button[aria-label="Adjust balance for Apex Media"]');
  check('Adjust balance: a per-agency action next to edit / suspend / delete', Boolean(open) && open.getAttribute('title') === 'Adjust balance');
  if (open) await click(open);
  const dialog = () => document.querySelector('[role="dialog"]');
  const text = () => (dialog()?.textContent || '').replace(/\s+/g, ' ');
  check('Adjust balance: loads this agency\'s summary and adjustments', callsOf('summary')[0]?.target?.agencyId === 'ag9' && callsOf('admin_adjustments')[0]?.target?.agencyId === 'ag9',
    JSON.stringify(api.calls.map((c) => [c.action, c.target])));
  check('Adjust balance: current wallet and credit in rupees', text().includes('Wallet balance₹1,000.00') && text().includes('Account credit₹500.00'), text().slice(0, 300));
  check('Adjust balance: says every adjustment is recorded with your name', text().includes('Every adjustment is recorded in the agency’s ledger and audit log with your name.'));
  check('Adjust balance: recent adjustments with date, kind, signed amount, reason and admin',
    text().includes('Credit') && text().includes('+₹500.00') && text().includes('Launch offer') && text().includes('By ops@nirantar.in'), text());

  const submit = () => dialog()?.querySelector('button[type="submit"]');
  const why = () => document.getElementById(submit()?.getAttribute('aria-describedby') || '__none')?.textContent || '';
  check('Adjust balance: submit stays visible but disabled, and says what is missing',
    submit()?.getAttribute('aria-disabled') === 'true' && why().includes('Enter an amount.') && why().includes('Add a reason.'), `${submit()?.outerHTML?.slice(0, 200)} | ${why()}`);
  await click(submit());
  check('Adjust balance: nothing is sent while something is missing', callsOf('admin_adjust').length === 0);

  const amount = dialog().querySelector('input[name="amount"]');
  const reason = dialog().querySelector('textarea[name="reason"]');
  check('Adjust balance: amount and reason are labelled (amount in ₹)', document.querySelector(`label[for="${amount?.id}"]`)?.textContent === 'Amount (₹)' && Boolean(document.querySelector(`label[for="${reason?.id}"]`)));
  await typeText(amount, '250.50');
  check('Adjust balance: the button names the adjustment; a missing reason is still explained',
    submit().textContent.includes('Add ₹250.50 to Wallet') && submit().getAttribute('aria-disabled') === 'true' && why() === 'Add a reason.', `${submit().textContent} | ${why()}`);
  await typeText(reason, '  Goodwill for the SMS outage  ');
  check('Adjust balance: ready once amount and reason are valid', !submit().hasAttribute('aria-disabled') && !submit().hasAttribute('aria-describedby'));

  net.failNext = 1;
  await act(async () => { submit().click(); submit().click(); });
  await settle();
  const first = callsOf('admin_adjust');
  check('Adjust balance: a double click sends one request', first.length === 1, String(first.length));
  check('Adjust balance: a network error is shown in the dialog and nothing is claimed', text().includes("We couldn't reach the server. Try again.") && !toasts('success').length);
  await click(submit());
  const [a1, a2] = callsOf('admin_adjust');
  check('Adjust balance: sends kind, signed integer minor units, trimmed reason and a UUID request_id',
    a1?.data?.kind === 'wallet' && a1.data.amount_minor === 25050 && a1.data.reason === 'Goodwill for the SMS outage' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a1.data.request_id || ''),
    JSON.stringify(a1?.data));
  check('Adjust balance: the retry reuses the same request_id', Boolean(a2) && a2.data.request_id === a1.data.request_id, JSON.stringify([a1?.data?.request_id, a2?.data?.request_id]));
  check('Adjust balance: success toast, balances and list refreshed, form cleared',
    toasts('success').some((t) => t.textContent === 'Wallet balance adjusted: +₹250.50') && text().includes('Wallet balance₹1,250.50') && text().includes('Goodwill for the SMS outage') && amount.value === '' && reason.value === '',
    `${JSON.stringify(toastLog.list)} | ${text().slice(0, 300)}`);

  const radio = (label) => [...dialog().querySelectorAll('[role="radio"]')].find((b) => b.textContent === label);
  await click(radio('Account credit'));
  await click(radio('Remove'));
  await typeText(amount, '600');
  await typeText(reason, 'Correction');
  check('Adjust balance: removing more than the credit is explained, not sent', submit().getAttribute('aria-disabled') === 'true' && why().includes('below zero') && why().includes('₹500.00'), why());
  net.reject = 'Adjustments need a reason of 3 to 500 characters.';
  await typeText(amount, '100');
  await click(submit());
  check('Adjust balance: the server\'s refusal is shown as it says', text().includes('Adjustments need a reason of 3 to 500 characters.') && callsOf('admin_adjust').length === 3);
  await click(submit());
  const a4 = callsOf('admin_adjust')[3];
  check('Adjust balance: removing credit sends a negative amount', a4?.data?.kind === 'credit' && a4.data.amount_minor === -10000 && a4.data.reason === 'Correction', JSON.stringify(a4?.data));
  check('Adjust balance: a new request_id after a success', a4 && a4.data.request_id !== a1.data.request_id && a4.data.request_id === callsOf('admin_adjust')[2].data.request_id);
  const list = [...dialog().querySelectorAll('li')].map((li) => li.textContent.replace(/\s+/g, ' '));
  check('Adjust balance: newest adjustment listed first with a minus sign',
    list.length === 3 && list[0].includes('-₹100.00') && list[0].includes('Correction') && list[1].includes('Goodwill for the SMS outage') && list[2].includes('Launch offer'), JSON.stringify(list));
  delete fb.callables.listAgencies;
}

/* ---- SaaS: add a client with an idempotency key; a pending first payment is not "added" ---- */
{
  const { default: Reselling } = await server.ssrLoadModule('/src/pages/Reselling.jsx');
  const plan = { id: 'plan_g', name: 'Growth', description: '', is_active: true, price_monthly_cents: 9700, price_yearly_cents: 97000, trial_days: 7, setup_fee_cents: 0, features: {}, rebilling: { enabled: false } };
  const overview = { entitlements: { features: { saas_mode: true } }, stripe_connect: { connected: true }, plans: [plan], subscriptions: [], saas_settings: {},
    stats: { mrr_cents: 0, arr_cents: 0, revenue_cents: 0, active: 0, trialing: 0, past_due: 0, rebilling_earnings_micros: 0 } };
  const answers = [];
  server_();
  api.state.saasHandler = async (action) => {
    if (action === 'overview') return overview;
    if (action === 'create_client') { const next = answers.shift(); if (next instanceof Error) throw next; return next; }
    return {};
  };
  const createCalls = () => api.calls.filter((c) => c.saas && c.action === 'create_client');
  const fill = async () => {
    const inputs = [...document.querySelectorAll('[role="dialog"] input')];
    await typeText(inputs[0], 'Sharma Dental');
    await typeText(inputs[3], 'dr@sharmadental.in');
  };
  await mount(h(Reselling));
  await click(btn('Add SaaS Client'));
  await fill();
  answers.push(Object.assign(new Error("We couldn't reach the server. Try again."), { code: 'unavailable' }), { ok: false, status: 'pending', sub_account_id: 'sub_new' });
  await click(btn('Start Trial Without Card'));
  await click(btn('Start Trial Without Card'));
  const [c1, c2] = createCalls();
  check('Add client: create_client carries a UUID request_id, reused for the retry',
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(c1?.data?.request_id || '') && c2?.data?.request_id === c1.data.request_id && c1.data.client?.email === 'dr@sharmadental.in',
    JSON.stringify([c1?.data, c2?.data]));
  check('Add client: a pending first payment gets the neutral note, not "Client added"',
    toasts('default').some((t) => t.textContent === "Payment processing — the client is created as soon as it's confirmed.") && !toasts('success').some((t) => t.textContent.includes('Client added')),
    JSON.stringify(toastLog.list));
  await click(btn('Add SaaS Client'));
  await fill();
  answers.push({ ok: true, sub_account_id: 'sub_2' });
  await click(btn('Start Trial Without Card'));
  const c3 = createCalls()[2];
  check('Add client: a new submission gets a new request_id; a completed one says "Client added and subscribed"',
    c3 && c3.data.request_id !== c1.data.request_id && toasts('success').some((t) => t.textContent === 'Client added and subscribed'), JSON.stringify([c3?.data?.request_id, toastLog.list]));
  api.state.saasHandler = null;
}

/* ---- SaaS: the VPS answers stripe_connect: null; the page must not crash (QA 2026-12-06) ---- */
{
  const { default: Reselling } = await server.ssrLoadModule('/src/pages/Reselling.jsx');
  const overview = { entitlements: { features: { saas_mode: true } }, stripe_connect: null, plans: [], subscriptions: [], saas_settings: {},
    stats: { mrr_cents: 0, arr_cents: 0, revenue_cents: 0, active: 0, trialing: 0, past_due: 0, rebilling_earnings_micros: 0 } };
  server_();
  api.state.saasHandler = async (action) => (action === 'overview' ? overview : {});
  const before = errors.length;
  await mount(h(Reselling));
  const body = document.body.textContent;
  check('Reselling: stripe_connect null renders the page (no crash panel), Stripe shows as not connected',
    body.includes('Reselling') && !/ran into a problem|Cannot read properties/.test(body) && body.includes('Not connected') && errors.length === before,
    body.slice(0, 300) + ' | ' + errors.slice(before).join(' | ').slice(0, 300));
  api.state.saasHandler = null;
}

await act(async () => { root.unmount(); });
console.error = origError;
await server.close();

const reactErrors = errors.filter((e) => !/Download the React DevTools|act\(/.test(e));
check('no React errors or unhandled rejections', reactErrors.length === 0, reactErrors.join('\n'));
for (const [s, n, d] of results) console.log(`${s} - ${n}${d ? `\n       ${d}` : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
