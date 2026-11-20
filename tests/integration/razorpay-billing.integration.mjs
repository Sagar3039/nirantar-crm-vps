/**
 * Integration test: the billing screens with a Razorpay account, mounted for real in jsdom (billing callable mocked,
 * window.Razorpay faked). Walks through what a person does and sees:
 *   AutoPay set-up (mandate) -> saved method shown with its per-debit limit, focus back on the button
 *   wallet top-up in rupees -> Razorpay opens after the dialog closes -> "Payment processing" when the bank is slow
 *   Pay Now on an invoice that needs approval -> failure in Razorpay's words, quiet dismiss, then paid
 *   start the free trial with AutoPay; test-mode note; locked button when Razorpay keys are missing
 *   Stripe / older servers: the card flows exactly as before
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
  root: process.cwd(), server: { middlewareMode: true, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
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
const callsOf = (action) => api.calls.filter((c) => c.action === action);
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
    { id: 'starter', name: 'Starter', tagline: 'For small agencies', price_monthly: 299900, price_yearly: 2999000, limits: { sub_accounts: 3, users: -1, contacts: -1 }, modules: [], features: {} },
    { id: 'unlimited', name: 'Unlimited', tagline: 'Most agencies', price_monthly: 999900, price_yearly: 9999000, limits: { sub_accounts: -1, users: -1, contacts: -1 }, modules: [], features: {} },
  ],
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
check('wallet balance is in rupees', body().includes('₹1,000.0000'));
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
check('the trial starts with the new AutoPay method', trial?.data?.paymentMethodId === 'pm_1' && trial?.data?.planId === 'unlimited', JSON.stringify(trial?.data));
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

await act(async () => { root.unmount(); });
console.error = origError;
await server.close();

const reactErrors = errors.filter((e) => !/Download the React DevTools|act\(/.test(e));
check('no React errors or unhandled rejections', reactErrors.length === 0, reactErrors.join('\n'));
for (const [s, n, d] of results) console.log(`${s} - ${n}${d ? `\n       ${d}` : ''}`);
const failed = results.filter((r) => r[0] === 'FAIL').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
