/**
 * Razorpay Checkout in the browser, as a promise.
 *
 *   const { razorpay_payment_id, razorpay_order_id, razorpay_signature } = await openCheckout(checkoutFromServer);
 *
 * - checkout.js is loaded from Razorpay once, on first use (never bundled, never on pages that do not pay), with a
 *   timeout and a plain error when an ad blocker or the network stops it. A failed load can be retried.
 * - The promise resolves only from Razorpay's success handler. It rejects with a CheckoutError:
 *     code "dismissed"        the person closed the window without paying (callers stay quiet)
 *     code "failed"           Razorpay reported a failed payment; `message` is Razorpay's own description
 *     code "load_failed"      checkout.js could not be downloaded (blocked, offline, timed out)
 *     code "invalid_options"  the server's options are unusable (no key / no order)
 *     code "busy"             another Razorpay window is already open on this page
 * - Razorpay lets the person retry inside its window after a failed attempt, so a failure is remembered and only
 *   reported when the window closes; a later success still resolves.
 * - Focus goes back to the element that opened the window.
 *
 * The verification of the signature happens on the server (`*_complete` actions); nothing here is trusted.
 * Pure parts take their window/document/timers as arguments so Node tests can drive them with fakes.
 */

export const RAZORPAY_CHECKOUT_URL = "https://checkout.razorpay.com/v1/checkout.js";
export const LOAD_TIMEOUT_MS = 15000;
/** The app's one accent colour (DESIGN-SYSTEM.md: bg-primary, --primary 221 83% 53%). */
export const THEME_COLOR = "#2563EB";

export class CheckoutError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "CheckoutError";
    this.code = code;
    Object.assign(this, details);
  }
}

export const isCheckoutError = (err, code) => Boolean(err) && err.name === "CheckoutError" && (!code || err.code === code);

const LOAD_FAILED_MESSAGE =
  "The secure payment window couldn't load. Check your internet connection. If you use an ad blocker or strict privacy settings, allow checkout.razorpay.com and try again.";

/**
 * Loader for checkout.js. One instance per page; `load()` resolves with the Razorpay constructor.
 * deps: { win, doc, url, timeoutMs, setTimer, clearTimer }
 */
export function createCheckoutLoader({
  win = typeof window !== "undefined" ? window : undefined,
  doc = typeof document !== "undefined" ? document : undefined,
  url = RAZORPAY_CHECKOUT_URL,
  timeoutMs = LOAD_TIMEOUT_MS,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
} = {}) {
  let pending = null;

  const load = () => {
    if (win && typeof win.Razorpay === "function") return Promise.resolve(win.Razorpay);
    if (pending) return pending;
    if (!win || !doc || typeof doc.createElement !== "function") {
      return Promise.reject(new CheckoutError("load_failed", "Payments can only be made in a web browser."));
    }
    pending = new Promise((resolve, reject) => {
      const script = doc.createElement("script");
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimer(timer);
        script.onload = null;
        script.onerror = null;
        if (err) {
          // Take the dead tag out and forget the attempt, so the next click downloads it again.
          try { script.parentNode?.removeChild(script); } catch { /* already gone */ }
          pending = null;
          reject(err);
        } else {
          resolve(win.Razorpay);
        }
      };
      const timer = setTimer(() => finish(new CheckoutError("load_failed", LOAD_FAILED_MESSAGE, { timedOut: true })), timeoutMs);
      script.src = url;
      script.async = true;
      script.onload = () => {
        if (typeof win.Razorpay === "function") finish(null);
        else finish(new CheckoutError("load_failed", LOAD_FAILED_MESSAGE));
      };
      script.onerror = () => finish(new CheckoutError("load_failed", LOAD_FAILED_MESSAGE));
      (doc.head || doc.body).appendChild(script);
    });
    return pending;
  };

  return { load, url };
}

let defaultLoader = null;
/** The page-wide loader (created on first use so importing this module touches nothing). */
export function loadRazorpay() {
  if (!defaultLoader) defaultLoader = createCheckoutLoader();
  return defaultLoader.load();
}

/** Options the server must not hand to a promise-based checkout (they replace the handler with a page redirect). */
const REDIRECT_OPTIONS = ["callback_url", "redirect"];

/**
 * Server options -> the object given to `new Razorpay()`. Everything the server sent is kept (amount, currency,
 * order, customer, recurring, prefill, notes, ...), minus redirect options; the theme colour is the app's accent
 * unless the server chose one. `handlers` = { handler, ondismiss } are wired in last so they cannot be overridden.
 */
export function buildCheckoutOptions(server, { keyId = null, themeColor = THEME_COLOR, handlers = {} } = {}) {
  if (!server || typeof server !== "object") {
    throw new CheckoutError("invalid_options", "The payment could not be prepared. Try again in a moment.");
  }
  const opts = { ...server };
  for (const k of REDIRECT_OPTIONS) delete opts[k];
  opts.key = server.key || keyId || undefined;
  if (!opts.key || !(opts.order_id || opts.subscription_id)) {
    throw new CheckoutError("invalid_options", "Online payments aren't set up correctly for this account. Contact support.");
  }
  opts.theme = { ...(server.theme || {}), color: server.theme?.color || themeColor };
  opts.modal = { escape: true, backdropclose: false, ...(server.modal || {}) };
  if (handlers.ondismiss) opts.modal.ondismiss = handlers.ondismiss;
  if (handlers.handler) opts.handler = handlers.handler;
  return opts;
}

/** Razorpay's `payment.failed` payload -> a CheckoutError with Razorpay's own words. */
export function failureFromRazorpay(response) {
  const e = response?.error || {};
  const description = String(e.description || "").trim();
  const message = description && !/^undefined$/i.test(description)
    ? description
    : "The payment didn't go through. Try again or choose another payment method.";
  return new CheckoutError("failed", message, {
    reason: e.reason || null,
    step: e.step || null,
    source: e.source || null,
    providerCode: e.code || null,
    paymentId: e.metadata?.payment_id || null,
    orderId: e.metadata?.order_id || null,
  });
}

/** One Razorpay window per page: a second openCheckout while one is open is refused (no double payments). */
let windowOpen = false;
export const isCheckoutOpen = () => windowOpen;

function restoreFocus(el) {
  if (!el || typeof el.focus !== "function") return;
  if (el.isConnected === false) return;
  try { el.focus({ preventScroll: true }); } catch { /* element went away */ }
}

/**
 * Opens Razorpay Checkout with the server's options.
 * Resolves { razorpay_payment_id, razorpay_order_id, razorpay_signature }; rejects with a CheckoutError.
 * deps: { load, keyId, themeColor, returnFocusTo, doc }
 */
export async function openCheckout(serverOptions, {
  load = loadRazorpay,
  keyId = null,
  themeColor = THEME_COLOR,
  returnFocusTo,
  doc = typeof document !== "undefined" ? document : undefined,
} = {}) {
  const focusBack = returnFocusTo !== undefined ? returnFocusTo : doc?.activeElement || null;
  if (windowOpen) throw new CheckoutError("busy", "A payment window is already open. Finish or close it first.");
  const Razorpay = await load();
  if (windowOpen) throw new CheckoutError("busy", "A payment window is already open. Finish or close it first.");
  windowOpen = true;

  return new Promise((resolve, reject) => {
    let settled = false;
    let lastFailure = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      windowOpen = false;
      restoreFocus(focusBack);
      fn(value);
    };

    let options;
    try {
      options = buildCheckoutOptions(serverOptions, {
        keyId,
        themeColor,
        handlers: {
          handler: (response) => {
            const out = {
              razorpay_payment_id: response?.razorpay_payment_id || "",
              razorpay_order_id: response?.razorpay_order_id || serverOptions?.order_id || "",
              razorpay_signature: response?.razorpay_signature || "",
            };
            if (!out.razorpay_payment_id || !out.razorpay_signature) {
              settle(reject, new CheckoutError("failed", "Razorpay didn't confirm the payment. If money left your account, it will show here once your bank confirms."));
              return;
            }
            settle(resolve, out);
          },
          ondismiss: () => settle(reject, lastFailure || new CheckoutError("dismissed", "Payment window closed.")),
        },
      });
    } catch (err) {
      settle(reject, err);
      return;
    }

    let rzp;
    try {
      rzp = new Razorpay(options);
    } catch (err) {
      settle(reject, new CheckoutError("invalid_options", "The payment window couldn't start. Try again or contact support.", { cause: err }));
      return;
    }
    if (typeof rzp?.on === "function") {
      rzp.on("payment.failed", (response) => {
        lastFailure = failureFromRazorpay(response);
        // With retries switched off Razorpay is done after one failure; otherwise wait for a retry or the close.
        if (options.retry && options.retry.enabled === false) settle(reject, lastFailure);
      });
    }
    try {
      rzp.open();
    } catch (err) {
      settle(reject, new CheckoutError("invalid_options", "The payment window couldn't start. Try again or contact support.", { cause: err }));
    }
  });
}
