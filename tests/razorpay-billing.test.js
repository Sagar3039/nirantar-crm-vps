// Run with: node --test tests/razorpay-billing.test.js
/**
 * Razorpay payments in the billing screens:
 *  - money: INR in Indian grouping (₹1,23,456.00), paise without float drift, USD output unchanged
 *  - checkout.js loader (once, timeout, ad-blocker / offline error, retry) and the Checkout promise with a fake
 *    window.Razorpay (success, dismissed, failed with Razorpay's words, retry inside the window, one window at a time,
 *    focus back to the opener)
 *  - what the screens show per provider and status (AutoPay vs card, Pay Now vs Retry, processing, test mode, locks)
 *  - the wiring: the billing callable's action names, no ad-hoc "$" formatting left in the billing screens
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  currencyExponent, currencySymbol, defaultLocaleFor, formatMicros, formatMoney, fromMinor, minorToDecimalString, normalizeCurrency, toMinor,
} from '../src/lib/money.js';
import {
  CheckoutError, RAZORPAY_CHECKOUT_URL, THEME_COLOR, buildCheckoutOptions, createCheckoutLoader, failureFromRazorpay, isCheckoutError,
  isCheckoutOpen, openCheckout,
} from '../src/lib/razorpayCheckout.js';
import {
  AFA_LIMIT_MINOR_INR, PENDING_MESSAGE, NETWORK_MESSAGE, autoRechargeHints, autopayExplainer, billingCurrency, catalogCurrency, chargeOutcome,
  checkoutLock, describePaymentMethod, invoiceActions, invoiceMatchesFilter, isNetworkError, isRazorpay, normalizeProvider, payableInvoice,
  paymentErrorMessage, paymentSetupUi, providerFrom, runCheckoutFlow, testModeNotice, topUpAmount, topUpCredited, topUpOptions, usageBillingNote,
  actionOutcome, stillProcessing, newRequestId, adjustmentDraft, ADJUST_REASON_MAX, MICROS_PER_MINOR,
} from '../src/lib/billingProviderModel.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const RAZORPAY = normalizeProvider({ name: 'razorpay', keyId: 'rzp_test_abc', currency: 'INR', live: false });
const RAZORPAY_LIVE = normalizeProvider({ name: 'razorpay', keyId: 'rzp_live_abc', currency: 'INR', live: true });
const STRIPE = normalizeProvider({ name: 'stripe', keyId: null, currency: 'USD', live: true });
const MOCK = normalizeProvider({ name: 'mock', currency: 'USD', live: false });
const LEGACY = normalizeProvider(null, { payment_mode: 'test' }); // older server: no provider in summary

/* ==================================================================== money */

describe('money: INR formatting', () => {
  it('groups rupees the Indian way (lakh, crore) with paise', () => {
    assert.equal(formatMoney(12345600, 'INR'), '₹1,23,456.00');
    assert.equal(formatMoney(1000000000, 'INR'), '₹1,00,00,000.00');
    assert.equal(formatMoney(123456789, 'INR'), '₹12,34,567.89');
    assert.equal(formatMoney(99, 'INR'), '₹0.99');
    assert.equal(formatMoney(0, 'INR'), '₹0.00');
    assert.equal(defaultLocaleFor('inr'), 'en-IN');
  });

  it('accepts lower-case codes and handles signs, whole amounts and bad input', () => {
    assert.equal(formatMoney(-150, 'inr'), '-₹1.50');
    assert.equal(formatMoney(250000, 'INR', undefined, { sign: true }), '+₹2,500.00');
    assert.equal(formatMoney(1500000, 'INR', undefined, { trimZeros: true }), '₹15,000');
    assert.equal(formatMoney(1500050, 'INR', undefined, { trimZeros: true }), '₹15,000.50', 'trimZeros only drops .00');
    assert.equal(formatMoney(null, 'INR'), '₹0.00');
    assert.equal(formatMoney('abc', 'INR'), '₹0.00');
    assert.equal(normalizeCurrency('  usd '), 'USD');
    assert.equal(normalizeCurrency('rupees'), 'USD', 'not a currency code: falls back');
  });

  it('rounds half a paisa away from zero instead of leaking fractions', () => {
    assert.equal(formatMoney(12.5, 'INR'), '₹0.13');
    assert.equal(formatMoney(-12.5, 'INR'), '-₹0.13');
  });

  it('knows currencies without (or with three) minor digits', () => {
    assert.equal(currencyExponent('JPY'), 0);
    assert.equal(currencyExponent('KWD'), 3);
    assert.equal(currencyExponent('INR'), 2);
    assert.equal(formatMoney(500, 'JPY'), '¥500');
    assert.equal(toMinor('1.234', 'KWD'), 1234);
  });

  it('gives the bare symbol for input labels', () => {
    assert.equal(currencySymbol('INR'), '₹');
    assert.equal(currencySymbol('USD'), '$');
  });
});

describe('money: USD output is unchanged', () => {
  // The formatter the billing screens used before (src/components/billing/shared.jsx fmtUsd / fmtMicros).
  const oldUsd = (cents, { sign = false } = {}) => {
    const n = (Number(cents) || 0) / 100;
    const s = Math.abs(n).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
    return n < 0 ? `-${s}` : sign && n > 0 ? `+${s}` : s;
  };
  const oldMicros = (micros, digits = 4) => {
    const n = (Number(micros) || 0) / 1e6;
    return `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };

  it('formats cents exactly like before', () => {
    for (const v of [0, 1, -1, 99, 100, -250, 9700, 29700, 123456789, null, undefined, 'abc', 1e9]) {
      for (const sign of [false, true]) assert.equal(formatMoney(v, 'USD', undefined, { sign }), oldUsd(v, { sign }), `${v} sign=${sign}`);
    }
    assert.equal(formatMoney(9700, 'USD', undefined, { trimZeros: true }), oldUsd(9700).replace('.00', ''));
  });

  it('formats wallet micro-dollars like before (but never "-$0.0000")', () => {
    for (const v of [0, 7900, -7900, 12345678, 1e12, 5e6]) {
      for (const d of [2, 4]) assert.equal(formatMicros(v, 'USD', undefined, { digits: d }), oldMicros(v, d), `${v}/${d}`);
    }
    assert.equal(formatMicros(-40, 'USD', undefined, { digits: 4 }), '$0.0000');
    assert.equal(formatMicros(12345600, 'INR'), '₹12.3456');
    assert.equal(formatMicros(1234567890000, 'INR', undefined, { digits: 2 }), '₹12,34,567.89');
  });
});

describe('money: toMinor / fromMinor without float drift', () => {
  it('turns numbers into exact paise', () => {
    assert.equal(toMinor(0.1 + 0.2, 'INR'), 30);
    assert.equal(toMinor(19.99, 'USD'), 1999);
    assert.equal(toMinor(1.005, 'INR'), 101, '1.005 is 1.00499… as a double; still 101 paise');
    assert.equal(toMinor(1234.565, 'INR'), 123457);
    assert.equal(toMinor(15000, 'INR'), AFA_LIMIT_MINOR_INR);
    assert.equal(toMinor(-2.5, 'INR'), -250);
    assert.equal(toMinor(0, 'INR'), 0);
    assert.ok(Object.is(toMinor(-0.001, 'INR'), 0), 'no negative zero');
  });

  it('parses what people type: grouping, symbols, "Rs."', () => {
    assert.equal(toMinor('1,23,456.78', 'INR'), 12345678);
    assert.equal(toMinor('₹ 500', 'INR'), 50000);
    assert.equal(toMinor('Rs. 15,000', 'INR'), 1500000);
    assert.equal(toMinor('INR 250.5', 'INR'), 25050);
    assert.equal(toMinor('$1,000.50', 'USD'), 100050);
    assert.equal(toMinor('.5', 'INR'), 50);
    assert.equal(toMinor('5.', 'INR'), 500);
    assert.equal(toMinor('0.005', 'INR'), 1, 'half a paisa rounds up');
    assert.equal(toMinor('0.004', 'INR'), 0);
    assert.equal(toMinor('-5.555', 'USD'), -556);
  });

  it('refuses anything that is not an amount', () => {
    for (const bad of ['', 'abc', '12abc', '1.2.3', '--5', null, undefined, {}, NaN, Infinity, 1e20, '99999999999999999']) {
      assert.ok(Number.isNaN(toMinor(bad, 'INR')), String(bad));
    }
  });

  it('goes back to major units and to exact input text', () => {
    assert.equal(fromMinor(1999, 'INR'), 19.99);
    assert.equal(fromMinor(1500000, 'INR'), 15000);
    assert.equal(fromMinor(500, 'JPY'), 500);
    assert.ok(Number.isNaN(fromMinor('x', 'INR')));
    assert.equal(minorToDecimalString(5, 'INR'), '0.05');
    assert.equal(minorToDecimalString(-123456, 'INR'), '-1234.56');
    assert.equal(minorToDecimalString(500, 'JPY'), '500');
    for (const m of [0, 1, 10, 99, 101, 1999, 123456789]) assert.equal(toMinor(minorToDecimalString(m, 'INR'), 'INR'), m);
  });
});

/* ========================================================== checkout loader */

function fakeDom({ withRazorpay = false } = {}) {
  const appended = [];
  const win = withRazorpay ? { Razorpay: function Razorpay() {} } : {};
  const head = {
    appendChild(el) { appended.push(el); el.parentNode = head; return el; },
    removeChild(el) { const i = appended.indexOf(el); if (i >= 0) appended.splice(i, 1); el.parentNode = null; },
  };
  const doc = { head, createElement: (tag) => ({ tag, parentNode: null }) };
  return { win, doc, appended };
}

function fakeTimers() {
  const timers = [];
  return {
    setTimer: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length - 1; },
    clearTimer: (id) => { if (timers[id]) timers[id].cleared = true; },
    fire: () => timers.filter((t) => !t.cleared).forEach((t) => { t.cleared = true; t.fn(); }),
    timers,
  };
}

describe('checkout loader', () => {
  it('adds checkout.js once, from Razorpay, even when two buttons ask at the same time', async () => {
    const { win, doc, appended } = fakeDom();
    const t = fakeTimers();
    const loader = createCheckoutLoader({ win, doc, ...t });
    const a = loader.load();
    const b = loader.load();
    assert.equal(a, b);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].src, RAZORPAY_CHECKOUT_URL);
    assert.equal(RAZORPAY_CHECKOUT_URL, 'https://checkout.razorpay.com/v1/checkout.js');
    assert.equal(appended[0].async, true);
    win.Razorpay = function Razorpay() {};
    appended[0].onload();
    assert.equal(await a, win.Razorpay);
    assert.ok(t.timers.every((x) => x.cleared), 'the timeout is cancelled');
    assert.equal(await loader.load(), win.Razorpay);
    assert.equal(appended.length, 1, 'no second script once loaded');
  });

  it('uses window.Razorpay when it is already there', async () => {
    const { win, doc, appended } = fakeDom({ withRazorpay: true });
    assert.equal(await createCheckoutLoader({ win, doc }).load(), win.Razorpay);
    assert.equal(appended.length, 0);
  });

  it('explains a blocked download (ad blocker / offline) and lets the next click try again', async () => {
    const { win, doc, appended } = fakeDom();
    const t = fakeTimers();
    const loader = createCheckoutLoader({ win, doc, ...t });
    const p = loader.load();
    appended[0].onerror();
    await assert.rejects(p, (err) => {
      assert.ok(isCheckoutError(err, 'load_failed'));
      assert.match(err.message, /ad blocker/);
      assert.match(err.message, /checkout\.razorpay\.com/);
      return true;
    });
    assert.equal(appended.length, 0, 'the dead script tag is removed');
    const retry = loader.load();
    assert.equal(appended.length, 1, 'a fresh script on retry');
    win.Razorpay = function Razorpay() {};
    appended[0].onload();
    assert.equal(await retry, win.Razorpay);
  });

  it('gives up after the timeout', async () => {
    const { win, doc, appended } = fakeDom();
    const t = fakeTimers();
    const loader = createCheckoutLoader({ win, doc, timeoutMs: 15000, ...t });
    const p = loader.load();
    assert.equal(t.timers[0].ms, 15000);
    t.fire();
    await assert.rejects(p, (err) => isCheckoutError(err, 'load_failed') && err.timedOut === true);
    assert.equal(appended.length, 0);
  });

  it('treats a script that loads without defining Razorpay as blocked', async () => {
    const { win, doc, appended } = fakeDom();
    const loader = createCheckoutLoader({ win, doc, ...fakeTimers() });
    const p = loader.load();
    appended[0].onload();
    await assert.rejects(p, (err) => isCheckoutError(err, 'load_failed'));
  });

  it('refuses outside a browser', async () => {
    await assert.rejects(createCheckoutLoader({ win: undefined, doc: undefined }).load(), (err) => isCheckoutError(err, 'load_failed'));
  });
});

/* ========================================================= checkout promise */

const SERVER = {
  key: 'rzp_test_abc', order_id: 'order_123', amount: 100000, currency: 'INR', name: 'Nirantar CRM', description: 'Wallet top-up',
  customer_id: 'cust_1', recurring: '1', prefill: { email: 'owner@example.com' }, notes: { account: 'agency_1' }, callback_url: 'https://x.test/cb',
};
const PAID = { razorpay_payment_id: 'pay_1', razorpay_order_id: 'order_123', razorpay_signature: 'sig_1' };

function fakeRazorpay() {
  const made = [];
  class FakeRazorpay {
    constructor(options) { this.options = options; this.events = {}; this.opened = 0; made.push(this); }
    on(evt, fn) { this.events[evt] = fn; }
    open() { this.opened += 1; }
    close() {}
    succeed(resp = PAID) { this.options.handler(resp); }
    dismiss() { this.options.modal.ondismiss(); }
    fail(error) { this.events['payment.failed']({ error }); }
  }
  return { FakeRazorpay, made, load: async () => FakeRazorpay };
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const focusable = () => ({ isConnected: true, focused: 0, focus() { this.focused += 1; } });

describe('openCheckout', () => {
  beforeEach(() => assert.equal(isCheckoutOpen(), false, 'a previous test left a window open'));

  it('resolves with the three fields the server verifies, using the server options and the app colour', async () => {
    const { made, load } = fakeRazorpay();
    const opener = focusable();
    const p = openCheckout(SERVER, { load, returnFocusTo: opener });
    await tick();
    const rzp = made[0];
    assert.equal(rzp.opened, 1);
    assert.equal(rzp.options.key, 'rzp_test_abc');
    assert.equal(rzp.options.order_id, 'order_123');
    assert.equal(rzp.options.amount, 100000);
    assert.equal(rzp.options.recurring, '1');
    assert.equal(rzp.options.customer_id, 'cust_1');
    assert.deepEqual(rzp.options.prefill, { email: 'owner@example.com' });
    assert.deepEqual(rzp.options.notes, { account: 'agency_1' });
    assert.equal(rzp.options.theme.color, THEME_COLOR);
    assert.equal(THEME_COLOR, '#2563EB');
    assert.equal(rzp.options.callback_url, undefined, 'no redirect: the promise needs the handler');
    assert.equal(isCheckoutOpen(), true);
    rzp.succeed({ ...PAID, extra: 'ignored' });
    assert.deepEqual(await p, PAID);
    assert.equal(opener.focused, 1, 'focus goes back to the button that opened it');
    assert.equal(isCheckoutOpen(), false);
  });

  it('rejects "dismissed" when the window is closed without paying', async () => {
    const { made, load } = fakeRazorpay();
    const opener = focusable();
    const p = openCheckout(SERVER, { load, returnFocusTo: opener });
    await tick();
    made[0].dismiss();
    await assert.rejects(p, (err) => isCheckoutError(err, 'dismissed'));
    assert.equal(opener.focused, 1);
  });

  it('reports a failure in Razorpay\'s own words once the window closes', async () => {
    const { made, load } = fakeRazorpay();
    const p = openCheckout(SERVER, { load, returnFocusTo: null });
    await tick();
    made[0].fail({ code: 'BAD_REQUEST_ERROR', description: 'Your bank declined this payment.', reason: 'payment_failed', step: 'payment_authorization', source: 'bank', metadata: { payment_id: 'pay_9', order_id: 'order_123' } });
    let settled = false;
    p.catch(() => {}).finally(() => { settled = true; });
    await tick();
    assert.equal(settled, false, 'Razorpay lets the person retry inside its window');
    made[0].dismiss();
    await assert.rejects(p, (err) => {
      assert.ok(isCheckoutError(err, 'failed'));
      assert.equal(err.message, 'Your bank declined this payment.');
      assert.equal(err.reason, 'payment_failed');
      assert.equal(err.paymentId, 'pay_9');
      return true;
    });
  });

  it('a successful retry after a failed attempt still resolves', async () => {
    const { made, load } = fakeRazorpay();
    const p = openCheckout(SERVER, { load, returnFocusTo: null });
    await tick();
    made[0].fail({ description: 'UPI request expired.' });
    made[0].succeed();
    assert.deepEqual(await p, PAID);
  });

  it('with retries switched off, the first failure rejects at once', async () => {
    const { made, load } = fakeRazorpay();
    const p = openCheckout({ ...SERVER, retry: { enabled: false } }, { load, returnFocusTo: null });
    await tick();
    made[0].fail({ description: 'Card declined.' });
    await assert.rejects(p, (err) => isCheckoutError(err, 'failed') && err.message === 'Card declined.');
  });

  it('settles once: a late success after a dismiss is ignored', async () => {
    const { made, load } = fakeRazorpay();
    const p = openCheckout(SERVER, { load, returnFocusTo: null });
    await tick();
    made[0].dismiss();
    made[0].succeed();
    await assert.rejects(p, (err) => isCheckoutError(err, 'dismissed'));
  });

  it('never opens a second window while one is open', async () => {
    const { made, load } = fakeRazorpay();
    const first = openCheckout(SERVER, { load, returnFocusTo: null });
    await tick();
    await assert.rejects(openCheckout(SERVER, { load, returnFocusTo: null }), (err) => isCheckoutError(err, 'busy'));
    assert.equal(made.length, 1);
    made[0].succeed();
    await first;
  });

  it('a success without a signature is not a success', async () => {
    const { made, load } = fakeRazorpay();
    const p = openCheckout(SERVER, { load, returnFocusTo: null });
    await tick();
    made[0].succeed({ razorpay_payment_id: 'pay_1' });
    await assert.rejects(p, (err) => isCheckoutError(err, 'failed'));
  });

  it('refuses unusable options without opening anything', async () => {
    const { made, load } = fakeRazorpay();
    await assert.rejects(openCheckout({ ...SERVER, key: '' }, { load, returnFocusTo: null }), (err) => isCheckoutError(err, 'invalid_options'));
    await assert.rejects(openCheckout({ ...SERVER, order_id: undefined }, { load, returnFocusTo: null }), (err) => isCheckoutError(err, 'invalid_options'));
    await assert.rejects(openCheckout(null, { load, returnFocusTo: null }), (err) => isCheckoutError(err, 'invalid_options'));
    assert.equal(made.length, 0);
    const { load: load2, made: made2 } = fakeRazorpay();
    const p = openCheckout({ ...SERVER, key: undefined }, { load: load2, keyId: 'rzp_test_fromsummary', returnFocusTo: null });
    await tick();
    assert.equal(made2[0].options.key, 'rzp_test_fromsummary', 'the provider key fills in a missing one');
    made2[0].dismiss();
    await assert.rejects(p);
  });

  it('turns a constructor crash or a failed download into a typed error', async () => {
    const throwing = async () => function Broken() { throw new Error('bad options'); };
    await assert.rejects(openCheckout(SERVER, { load: throwing, returnFocusTo: null }), (err) => isCheckoutError(err, 'invalid_options'));
    const blocked = async () => { throw new CheckoutError('load_failed', 'blocked'); };
    await assert.rejects(openCheckout(SERVER, { load: blocked, returnFocusTo: null }), (err) => isCheckoutError(err, 'load_failed'));
    assert.equal(isCheckoutOpen(), false);
  });

  it('builds options without letting the server replace the handlers', () => {
    const handler = () => {};
    const ondismiss = () => {};
    const o = buildCheckoutOptions({ ...SERVER, handler: 'x', modal: { ondismiss: 'y', confirm_close: true }, theme: { color: '#000000' } }, { handlers: { handler, ondismiss } });
    assert.equal(o.handler, handler);
    assert.equal(o.modal.ondismiss, ondismiss);
    assert.equal(o.modal.confirm_close, true, 'other server modal settings stay');
    assert.equal(o.modal.backdropclose, false, 'a stray click outside does not cancel a payment');
    assert.equal(o.theme.color, '#000000', 'a colour chosen by the server wins');
    assert.equal(failureFromRazorpay({ error: { description: 'undefined' } }).message, "The payment didn't go through. Try again or choose another payment method.");
  });
});

/* ===================================================== provider decisions */

describe('provider from summary', () => {
  it('reads summary.provider and falls back to the catalog for older servers', () => {
    assert.deepEqual(RAZORPAY, { name: 'razorpay', keyId: 'rzp_test_abc', currency: 'INR', live: false, known: true });
    assert.equal(normalizeProvider({ name: 'Razorpay' }).currency, 'INR', 'Razorpay defaults to rupees');
    assert.equal(normalizeProvider({ name: 'razorpay', key_id: 'k' }).keyId, 'k');
    assert.deepEqual(normalizeProvider(null, { payment_mode: 'stripe' }), { name: 'stripe', keyId: null, currency: 'USD', live: true, known: false });
    assert.deepEqual(LEGACY, { name: 'mock', keyId: null, currency: 'USD', live: false, known: false });
    assert.ok(isRazorpay(RAZORPAY) && !isRazorpay(STRIPE) && !isRazorpay(null));
    const p = { name: 'razorpay' };
    assert.equal(providerFrom({ account: {}, provider: p }), p, 'summary.provider (the contract)');
    assert.equal(providerFrom({ account: { provider: p } }), p);
    assert.equal(providerFrom(null, { provider: p }), p);
    assert.equal(providerFrom({ account: {} }), null);
  });

  it('picks the currency of an amount: record, account, provider', () => {
    assert.equal(billingCurrency({ provider: RAZORPAY }), 'INR');
    assert.equal(billingCurrency({ provider: RAZORPAY, account: { currency: 'usd' } }), 'USD');
    assert.equal(billingCurrency({ provider: RAZORPAY, record: { currency: 'inr' }, account: { currency: 'usd' } }), 'INR');
    assert.equal(billingCurrency({}), 'USD');
    assert.equal(catalogCurrency({ currency: 'inr' }, STRIPE), 'INR');
    assert.equal(catalogCurrency({}, RAZORPAY), 'INR');
  });
});

describe('what each provider shows', () => {
  it('test-mode note: only when the server says payments are not live', () => {
    assert.equal(testModeNotice(RAZORPAY).title, 'Payments are in test mode');
    assert.match(testModeNotice(RAZORPAY).body, /no real money moves/i);
    assert.equal(testModeNotice(RAZORPAY_LIVE), null);
    assert.equal(testModeNotice(STRIPE), null);
    assert.equal(testModeNotice(MOCK).title, 'Payments are in test mode');
    const manual = normalizeProvider({ name: 'manual', live: false });
    assert.equal(testModeNotice(manual), null, 'bank transfers are real money');
    assert.match(paymentSetupUi(manual).locked.reason, /isn't available yet/);
    assert.equal(testModeNotice(LEGACY), null, 'older servers: nothing new is shown');
  });

  it('Razorpay sets up AutoPay with the explainer; Stripe and mock keep "Add Card"', () => {
    const rz = paymentSetupUi(RAZORPAY);
    assert.equal(rz.flow, 'razorpay');
    assert.equal(rz.addLabel, 'Set Up AutoPay');
    assert.equal(rz.showAutopayExplainer, true);
    assert.match(rz.panelDesc, /UPI AutoPay/);
    assert.equal(rz.locked, null);
    for (const p of [STRIPE, MOCK, LEGACY, null]) {
      const ui = paymentSetupUi(p);
      assert.equal(ui.flow, 'card');
      assert.equal(ui.addLabel, 'Add Card');
      assert.equal(ui.showAutopayExplainer, false);
      assert.equal(ui.locked, null);
    }
  });

  it('locked actions stay visible with a reason (LockedButton), never hidden', () => {
    const noKey = paymentSetupUi(normalizeProvider({ name: 'razorpay', currency: 'INR', live: true }));
    assert.match(noKey.locked.reason, /aren't switched on/);
    assert.equal(noKey.locked.requestKey, undefined, 'nothing to request: the platform has to finish the setup');
    const staff = paymentSetupUi(RAZORPAY, { canManage: false });
    assert.match(staff.locked.reason, /Only billing admins/);
    assert.equal(staff.locked.requestKey, 'billing:payment_methods');
    assert.equal(paymentSetupUi(STRIPE, { canManage: false }).locked.requestKey, 'billing:payment_methods');
    assert.equal(checkoutLock(RAZORPAY), null);
    assert.equal(checkoutLock(RAZORPAY, { canManage: false }).requestKey, 'billing:pay');
    assert.equal(checkoutLock(STRIPE), null);
  });

  it('explains AutoPay in plain words: ₹15,000 approval, 24 h notice, skipping', () => {
    const e = autopayExplainer();
    const text = e.points.join(' ');
    assert.match(text, /₹15,000/);
    assert.match(text, /24 hours before each automatic debit/);
    assert.match(text, /skip/);
    assert.match(text, /approval each time/);
    assert.match(text, /Pay Now/);
  });
});

describe('invoice actions', () => {
  const inv = (status, extra = {}) => ({ id: `inv_${status}`, number: 'INV-1', status, type: 'subscription', total_cents: 299900, ...extra });

  it('Razorpay: open, failed and requires_action invoices get "Pay Now"', () => {
    for (const s of ['open', 'failed', 'requires_action']) {
      const a = invoiceActions(inv(s), RAZORPAY);
      assert.equal(a.action, 'pay_now', s);
      assert.equal(a.label, 'Pay Now');
      assert.equal(a.locked, null);
    }
    assert.match(invoiceActions(inv('requires_action'), RAZORPAY).note, /approve/);
    assert.equal(invoiceActions(inv('failed', { failure_message: 'Insufficient funds' }), RAZORPAY).note, 'Insufficient funds');
    assert.equal(invoiceActions(inv('open', { type: 'wallet_topup' }), RAZORPAY).action, 'pay_now', 'any invoice type can be paid');
  });

  it('Razorpay: paid, void, draft and zero-amount invoices have no action; pending shows processing', () => {
    for (const s of ['paid', 'void', 'draft', 'refunded']) assert.equal(invoiceActions(inv(s), RAZORPAY).action, null, s);
    assert.equal(invoiceActions(inv('open', { total_cents: 0 }), RAZORPAY).action, null);
    const pending = invoiceActions(inv('pending'), RAZORPAY);
    assert.equal(pending.action, null);
    assert.equal(pending.processing, true);
    assert.equal(pending.note, PENDING_MESSAGE);
    assert.equal(PENDING_MESSAGE, "Payment processing — we'll update this when your bank confirms.");
    assert.equal(invoiceActions(inv('processing'), RAZORPAY).processing, true);
  });

  it('Razorpay: people who cannot pay see a locked Pay Now', () => {
    const a = invoiceActions(inv('open'), RAZORPAY, { canPay: false });
    assert.equal(a.action, 'pay_now');
    assert.equal(a.locked.requestKey, 'billing:pay');
  });

  it('Stripe / mock: unchanged ("Retry Payment" on open subscription and SaaS invoices only)', () => {
    for (const p of [STRIPE, MOCK, LEGACY]) {
      assert.equal(invoiceActions(inv('open'), p).action, 'retry');
      assert.equal(invoiceActions(inv('open'), p).label, 'Retry Payment');
      assert.equal(invoiceActions(inv('open', { type: 'saas' }), p).action, 'retry');
      assert.equal(invoiceActions(inv('open', { type: 'wallet_topup' }), p).action, null);
      assert.equal(invoiceActions(inv('paid'), p).action, null);
      assert.equal(invoiceActions(inv('requires_action'), p).action, null);
    }
  });

  it('"Open" filter covers everything still owed or in flight', () => {
    assert.ok(['open', 'failed', 'requires_action', 'pending'].every((s) => invoiceMatchesFilter(inv(s), 'open')));
    assert.ok(!invoiceMatchesFilter(inv('paid'), 'open'));
    assert.ok(invoiceMatchesFilter(inv('paid'), 'paid'));
    assert.ok(invoiceMatchesFilter(inv('void'), 'all'));
  });

  it('the plan notice pays the newest payable invoice', () => {
    const list = [
      inv('paid', { id: 'a', created_at: '2026-11-01' }),
      inv('failed', { id: 'b', created_at: '2026-10-01' }),
      inv('requires_action', { id: 'c', created_at: '2026-11-15' }),
    ];
    assert.equal(payableInvoice(list, RAZORPAY).id, 'c');
    assert.equal(payableInvoice(list, STRIPE), null);
    assert.equal(payableInvoice([], RAZORPAY), null);
  });
});

describe('charge outcomes and errors', () => {
  it('maps the server\'s status; unknown is "processing", never a made-up success or failure', () => {
    assert.equal(chargeOutcome({ status: 'succeeded', wallet: {} }).kind, 'succeeded');
    assert.equal(chargeOutcome({ ok: true, invoice: { id: 'i', status: 'paid' } }).kind, 'succeeded');
    assert.equal(chargeOutcome({ ok: true }).kind, 'succeeded', 'Stripe/mock calls throw on failure');
    const pending = chargeOutcome({ status: 'pending' });
    assert.equal(pending.kind, 'pending');
    assert.equal(pending.message, PENDING_MESSAGE);
    assert.equal(chargeOutcome({ status: 'something_new' }).kind, 'pending');
    const ra = chargeOutcome({ status: 'requires_action', invoice: { id: 'inv_9' } });
    assert.equal(ra.kind, 'requires_action');
    assert.equal(ra.invoiceId, 'inv_9');
    assert.equal(chargeOutcome({ status: 'failed', invoice: { failure_message: 'Mandate cancelled by customer' } }).message, 'Mandate cancelled by customer');
    assert.match(chargeOutcome({ status: 'failed' }).message, /didn't go through/);
  });

  it('says nothing for a closed window, Razorpay\'s words for a failure, a retry hint for the network', () => {
    assert.equal(paymentErrorMessage(new CheckoutError('dismissed', 'closed')), null);
    assert.equal(paymentErrorMessage(new CheckoutError('failed', 'Your bank declined this payment.')), 'Your bank declined this payment.');
    assert.equal(paymentErrorMessage(Object.assign(new Error('internal'), { code: 'functions/unavailable' })), NETWORK_MESSAGE);
    assert.equal(paymentErrorMessage(new TypeError('Failed to fetch')), NETWORK_MESSAGE);
    assert.match(NETWORK_MESSAGE, /try again/);
    assert.equal(paymentErrorMessage(Object.assign(new Error('Top-up must be between ₹100 and ₹1,00,000.'), { code: 'invalid-argument' })), 'Top-up must be between ₹100 and ₹1,00,000.');
    assert.ok(isNetworkError({ code: 'deadline-exceeded' }));
    assert.ok(!isNetworkError({ code: 'failed-precondition', message: 'No open invoice' }));
  });
});

describe('actions that may need a payment (pause, reactivate, add-ons)', () => {
  it('answers without a status are successes, whatever else they carry (Stripe / mock unchanged)', () => {
    for (const res of [undefined, null, {}, { ok: true }, { ok: true, account: {} }, { ok: true, invoice: { id: 'i', status: 'open' } }, { workflows_drafted: 2 }]) {
      assert.equal(actionOutcome(res).kind, 'succeeded', JSON.stringify(res));
    }
  });

  it('reads Razorpay\'s requires_action / pending answers', () => {
    const ra = actionOutcome({ ok: false, status: 'requires_action', requires_action: true, checkout: { order_id: 'o' }, invoice: { id: 'inv_p' } });
    assert.equal(ra.kind, 'requires_action');
    assert.equal(ra.invoiceId, 'inv_p');
    const pending = actionOutcome({ ok: false, status: 'pending', pending: true, invoice: { id: 'inv_q' } });
    assert.equal(pending.kind, 'pending');
    assert.equal(pending.message, PENDING_MESSAGE);
    assert.equal(actionOutcome({ ok: false, status: 'failed', failure_message: 'Mandate cancelled' }).message, 'Mandate cancelled');
  });

  it('keeps the processing note until the invoice list shows the invoice settled', () => {
    assert.equal(stillProcessing(null, []), false);
    assert.equal(stillProcessing({ id: 'inv_q' }, []), true, 'not in the list yet');
    assert.equal(stillProcessing({ id: 'inv_q' }, [{ id: 'inv_q', status: 'pending' }]), true);
    assert.equal(stillProcessing({ id: 'inv_q' }, [{ id: 'inv_q', status: 'paid' }]), false);
    assert.equal(stillProcessing({}, [{ id: 'x', status: 'paid' }]), true, 'no id: shown until the screen reloads');
  });

  it('request ids are UUIDs, also without crypto.randomUUID (plain http)', () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    assert.match(newRequestId(), uuid);
    assert.notEqual(newRequestId(), newRequestId());
    const viaBytes = newRequestId({ getRandomValues: (b) => { b.fill(0xff); return b; } });
    assert.match(viaBytes, uuid);
    assert.match(newRequestId({}), uuid);
  });
});

describe('platform admin: adjust wallet / credit', () => {
  const form = (over = {}) => ({ kind: 'wallet', direction: 'add', amount: '250.50', reason: 'Goodwill for the outage', ...over });

  it('turns the typed amount into signed integer minor units', () => {
    assert.deepEqual(adjustmentDraft(form(), 'INR'), { amountMinor: 25050, reason: 'Goodwill for the outage', blockers: [], valid: true });
    assert.equal(adjustmentDraft(form({ direction: 'remove' }), 'INR').amountMinor, -25050);
    assert.equal(adjustmentDraft(form({ amount: '1,00,000' }), 'INR').amountMinor, 10000000);
    assert.equal(adjustmentDraft(form({ amount: '0.1' }), 'USD').amountMinor, 10, 'no float drift');
    assert.equal(adjustmentDraft(form({ reason: '  spaced  ' }), 'USD').reason, 'spaced');
  });

  it('says what is missing', () => {
    assert.deepEqual(adjustmentDraft(form({ amount: '', reason: '' }), 'INR').blockers, ['Enter an amount.', 'Add a reason.']);
    for (const amount of ['0', '-5', 'abc', '0.001']) {
      const d = adjustmentDraft(form({ amount }), 'INR');
      assert.equal(d.valid, false, amount);
      assert.equal(d.amountMinor, null, amount);
      assert.match(d.blockers[0], /above zero/, amount);
    }
    assert.match(adjustmentDraft(form({ reason: 'ab' }), 'INR').blockers[0], /at least 3 characters/);
    assert.match(adjustmentDraft(form({ reason: 'x'.repeat(ADJUST_REASON_MAX + 1) }), 'INR').blockers[0], /500 characters or fewer/);
    assert.equal(adjustmentDraft(form({ reason: 'x'.repeat(ADJUST_REASON_MAX) }), 'INR').valid, true);
  });

  it('does not offer to remove more than the balance', () => {
    const balances = { walletMinor: 100000, creditMinor: 5000 };
    assert.equal(adjustmentDraft(form({ direction: 'remove', amount: '1000' }), 'INR', balances).valid, true);
    const over = adjustmentDraft(form({ direction: 'remove', amount: '1000.01' }), 'INR', balances);
    assert.equal(over.valid, false);
    assert.match(over.blockers[0], /wallet balance below zero\. You can remove up to ₹1,000\.00\./);
    assert.match(adjustmentDraft(form({ kind: 'credit', direction: 'remove', amount: '51' }), 'INR', balances).blockers[0], /account credit below zero.*₹50\.00/);
    assert.equal(adjustmentDraft(form({ direction: 'add', amount: '99999' }), 'INR', balances).valid, true, 'adding has no ceiling here');
    assert.equal(adjustmentDraft(form({ direction: 'remove', amount: '99999' }), 'INR').valid, true, 'unknown balance: the server decides');
    assert.equal(MICROS_PER_MINOR, 10000);
  });
});

describe('runCheckoutFlow (start -> Razorpay -> complete)', () => {
  const ok = async () => ({ checkout: SERVER });

  it('completes and hands back the server\'s answer, with the three Razorpay fields', async () => {
    const stages = [];
    let sent = null;
    const out = await runCheckoutFlow({
      start: ok, open: async (c) => { assert.equal(c, SERVER); return PAID; },
      complete: async (resp) => { sent = resp; return { status: 'succeeded' }; }, onStage: (s) => stages.push(s),
    });
    assert.deepEqual(out, { kind: 'completed', result: { status: 'succeeded' } });
    assert.deepEqual(sent, PAID);
    assert.deepEqual(stages, ['starting', 'paying', 'confirming']);
  });

  it('closing the window is quiet and never calls complete', async () => {
    let completed = false;
    const out = await runCheckoutFlow({ start: ok, open: async () => { throw new CheckoutError('dismissed', 'x'); }, complete: async () => { completed = true; } });
    assert.deepEqual(out, { kind: 'dismissed' });
    assert.equal(completed, false);
  });

  it('a failed payment carries Razorpay\'s description', async () => {
    const out = await runCheckoutFlow({ start: ok, open: async () => { throw new CheckoutError('failed', 'UPI app declined.'); }, complete: async () => ({}) });
    assert.equal(out.kind, 'error');
    assert.equal(out.stage, 'checkout');
    assert.equal(out.message, 'UPI app declined.');
  });

  it('a start that cannot reach the server says to retry; a refused start passes the server\'s words', async () => {
    const net = await runCheckoutFlow({ start: async () => { throw Object.assign(new Error('x'), { code: 'unavailable' }); }, open: async () => PAID, complete: async () => ({}) });
    assert.deepEqual([net.kind, net.stage, net.message], ['error', 'start', NETWORK_MESSAGE]);
    const refused = await runCheckoutFlow({ start: async () => { throw Object.assign(new Error('There is no unpaid invoice.'), { code: 'failed-precondition' }); }, open: async () => PAID, complete: async () => ({}) });
    assert.equal(refused.message, 'There is no unpaid invoice.');
    const empty = await runCheckoutFlow({ start: async () => ({}), open: async () => PAID, complete: async () => ({}) });
    assert.equal(empty.kind, 'error');
  });

  it('paid in Razorpay but the server could not be reached: "processing", not an error', async () => {
    const out = await runCheckoutFlow({ start: ok, open: async () => PAID, complete: async () => { throw Object.assign(new Error('internal'), { code: 'internal' }); } });
    assert.equal(out.kind, 'pending');
    assert.ok(out.message.startsWith(PENDING_MESSAGE));
  });

  it('a signature the server rejects is an error with the server\'s words', async () => {
    const out = await runCheckoutFlow({ start: ok, open: async () => PAID, complete: async () => { throw Object.assign(new Error('Payment could not be verified.'), { code: 'invalid-argument' }); } });
    assert.deepEqual([out.kind, out.stage, out.message], ['error', 'complete', 'Payment could not be verified.']);
  });
});

describe('payment methods for display', () => {
  it('UPI AutoPay with its per-debit limit', () => {
    const d = describePaymentMethod({ id: 'pm_1', type: 'upi', vpa: 'name@bank', max_amount: 1500000, status: 'active' }, 'INR');
    assert.equal(d.kind, 'upi');
    assert.equal(d.badge, 'UPI');
    assert.equal(d.label, 'UPI AutoPay · name@bank · up to ₹15,000 per debit');
    assert.equal(d.detail, 'Up to ₹15,000 per debit');
    assert.equal(d.status, 'active');
  });

  it('cards, from Razorpay or from Stripe / mock', () => {
    assert.equal(describePaymentMethod({ type: 'card', network: 'Visa', last4: '4242', exp_month: 12, exp_year: 2034 }).title, 'Visa •••• 4242');
    const legacy = describePaymentMethod({ brand: 'visa', last4: '4242', exp_month: 3, exp_year: 2030, name: 'Jane' }, 'USD');
    assert.equal(legacy.title, 'Visa •••• 4242');
    assert.equal(legacy.detail, 'Expires 03/2030 · Jane');
    assert.equal(legacy.badge, 'visa');
  });

  it('netbanking eMandate, server labels, expiry and pending confirmation', () => {
    const d = describePaymentMethod({ type: 'emandate', bank_name: 'HDFC Bank', last4: '1234', max_amount_minor: 10000000, expire_at: 2051222400, status: 'pending' }, 'INR');
    assert.equal(d.title, 'Netbanking eMandate · HDFC Bank ••1234');
    assert.match(d.detail, /^Up to ₹1,00,000 per debit · Valid until [A-Z][a-z]{2} 2035$/);
    assert.equal(d.status, 'pending');
    assert.equal(describePaymentMethod({ type: 'upi', label: 'UPI AutoPay · a@okhdfc' }).title, 'UPI AutoPay · a@okhdfc');
    assert.equal(describePaymentMethod({ type: 'emandate', label: 'eMandate · SBI' }).title, 'eMandate · SBI');
    assert.equal(describePaymentMethod({ type: 'upi', vpa: 'x@y', status: 'cancelled' }).status, 'inactive');
    assert.equal(describePaymentMethod(null), null);
  });
});

describe('wallet top-up and auto-recharge', () => {
  // The server's limits (catalog.prices.wallet, from BillingConfig/prices), the same numbers top_up_start enforces.
  const INR_LIMITS = { topup_min: 10000, topup_max: 10000000 };

  it('offers amounts in the account currency, within the server limits', () => {
    assert.deepEqual(topUpOptions('INR', INR_LIMITS).presets.map((m) => formatMoney(m, 'INR', undefined, { trimZeros: true })), ['₹500', '₹1,000', '₹2,500', '₹5,000']);
    assert.deepEqual(topUpOptions('INR', { topup_min: 50000, topup_max: 150000 }).presets, [50000, 100000], 'presets outside the limits are dropped');
    assert.deepEqual([topUpOptions('INR', { topup_min: 50000, topup_max: 1500000 }).min, topUpOptions('INR', { topup_min: 50000, topup_max: 1500000 }).max], [50000, 1500000]);
    assert.deepEqual(topUpOptions('USD').presets, [1000, 2500, 5000, 10000], 'USD presets unchanged');
    assert.equal(topUpOptions('USD').min, 500);
  });

  it('says so when the owner has not set INR top-up limits yet (no hard-coded guess)', () => {
    assert.equal(topUpOptions('INR').unavailable, true);
    assert.equal(topUpOptions('INR', { topup_min: 5 }).unavailable, true);
    assert.deepEqual(topUpAmount({ preset: 100000, custom: '' }, 'INR'), { minor: null, error: 'Top-up limits in INR are not set yet. Contact support.' });
  });

  it('validates the custom amount in plain words', () => {
    assert.deepEqual(topUpAmount({ preset: 100000, custom: '' }, 'INR', INR_LIMITS), { minor: 100000, error: null });
    assert.deepEqual(topUpAmount({ preset: 100000, custom: '1,250.50' }, 'INR', INR_LIMITS), { minor: 125050, error: null });
    assert.equal(topUpAmount({ preset: 100000, custom: '50' }, 'INR', INR_LIMITS).error, 'The minimum top-up is ₹100.');
    assert.equal(topUpAmount({ preset: 100000, custom: '5,00,000' }, 'INR', INR_LIMITS).error, 'The maximum top-up is ₹1,00,000.');
    assert.equal(topUpAmount({ preset: 100000, custom: 'abc' }, 'INR', INR_LIMITS).error, 'Enter an amount between ₹100 and ₹1,00,000.');
    assert.equal(topUpAmount({ preset: 100000, custom: '200' }, 'INR', { topup_min: 50000, topup_max: 1500000 }).error, 'The minimum top-up is ₹500.');
    assert.equal(topUpAmount({ preset: 2500, custom: '4' }, 'USD').error, 'The minimum top-up is $5.');
    assert.deepEqual(topUpAmount({ preset: 2500, custom: '' }, 'USD'), { minor: 2500, error: null });
  });

  it('a pending top-up is credited only by its own ledger row, never by a balance change', () => {
    const pending = { invoiceId: 'tu_1', minor: 250000, since: Date.parse('2026-11-20T10:00:00Z') };
    const usage = { type: 'usage', amount_micros: -10000, ref: 'usage:ai:x', created_at: '2026-11-20T10:01:00Z' };
    assert.equal(topUpCredited(pending, [usage]), false);
    assert.equal(topUpCredited(pending, [{ type: 'topup', ref: 'tu_other', amount_micros: 2500000000, created_at: '2026-11-20T10:02:00Z' }]), false, 'another top-up of the same amount');
    assert.equal(topUpCredited(pending, [usage, { type: 'topup', ref: 'tu_1', amount_micros: 2500000000, created_at: '2026-11-20T10:02:00Z' }]), true);
    const noId = { invoiceId: null, minor: 250000, since: Date.parse('2026-11-20T10:00:00Z') };
    assert.equal(topUpCredited(noId, [{ type: 'topup', amount_micros: 2500000000, created_at: '2026-11-20T10:02:00Z' }]), true);
    assert.equal(topUpCredited(noId, [{ type: 'topup', amount_micros: 2500000000, created_at: '2026-11-19T10:00:00Z' }]), false, 'an older top-up');
    assert.equal(topUpCredited(null, []), false);
  });

  it('explains who pays for each usage type (own Twilio / SendGrid usage is not a wallet charge)', () => {
    assert.match(usageBillingNote('own_provider'), /own Twilio/);
    assert.match(usageBillingNote('wallet_when_platform_email'), /platform's email/);
    assert.equal(usageBillingNote('wallet'), null);
    assert.equal(usageBillingNote(undefined), null);
  });

  it('auto-recharge hints follow the e-mandate rules (Razorpay only)', () => {
    assert.deepEqual(autoRechargeHints(STRIPE, { amountMinor: 9999999 }), []);
    const hints = autoRechargeHints(RAZORPAY, { amountMinor: 1000000 });
    assert.equal(hints.length, 1);
    assert.match(hints[0], /24 hours/);
    assert.match(hints[0], /at least 2 days/);
    const over = autoRechargeHints(RAZORPAY, { amountMinor: 1500001 });
    assert.equal(over.length, 2);
    assert.match(over[1], /above ₹15,000 can't run automatically/);
    assert.equal(autoRechargeHints(RAZORPAY, { amountMinor: AFA_LIMIT_MINOR_INR }).length, 1, '₹15,000 itself is fine');
  });
});

/* ================================================================== wiring */

describe('wiring', () => {
  const screens = ['AgencyBilling.jsx', 'panels.jsx', 'SubAccountBilling.jsx', 'StartTrialScreen.jsx', 'razorpay.jsx', 'AccountLockScreen.jsx']
    .map((f) => [f, read(`src/components/billing/${f}`)]);
  const all = screens.map(([, s]) => s).join('\n');

  it('uses exactly the billing callable actions agreed with the server', () => {
    for (const action of ['payment_method_setup_start', 'payment_method_setup_complete', 'top_up_start', 'top_up_complete', 'invoice_pay_start', 'invoice_pay_complete']) {
      assert.ok(all.includes(`"${action}"`), action);
    }
    assert.match(all, /"top_up_start", \{ amount_minor: minor \}/);
    assert.match(all, /"invoice_pay_start", \{ invoice_id: invoice\.id \}/);
    assert.match(all, /bill\(target, "summary"\)/, 'the provider comes from summary');
    const used = new Set([...all.matchAll(/bill\([^,]+,\s*"([a-z_]+)"/g)].map((m) => m[1]));
    for (const a of used) assert.ok(!/razorpay|checkout/.test(a), `no invented action: ${a}`);
  });

  it('billing screens format money through src/lib/money.js (no "$" formatting left)', () => {
    for (const [file, src] of screens) {
      assert.ok(!/fmtUsd\(/.test(src), `${file} still uses fmtUsd`);
      assert.ok(!/\.replace\("\.00", ""\)/.test(src), `${file} trims .00 by hand`);
      assert.ok(!/Math\.round\(Number\([^)]*\) \* 100\)/.test(src), `${file} converts to cents with floats`);
    }
    assert.match(read('src/components/billing/shared.jsx'), /formatMoney/);
  });

  it('loads checkout.js at runtime only: no Razorpay package, no other script source', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((d) => /razorpay/i.test(d)));
    const lib = read('src/lib/razorpayCheckout.js');
    assert.equal([...lib.matchAll(/https:\/\/[a-z.]+razorpay\.com[^"'\s]*/g)].map((m) => m[0]).filter((u) => u.endsWith('.js')).length, 1);
    assert.ok(!/import\s.*razorpay/i.test(read('index.html')));
  });

  it('closes its dialog before opening Razorpay (Radix dialogs would block clicks in the Razorpay window)', () => {
    const panels = read('src/components/billing/panels.jsx');
    assert.match(panels, /beforeOpen: async \(\) => \{ setTopUp\(false\);[^}]*await waitForDialogsToClose\(\); \}/);
    assert.match(read('src/components/billing/AgencyBilling.jsx'), /setConfirmHidden\(true\)/);
  });
});
