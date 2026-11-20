/**
 * Payment provider interface for platform billing (levels 1 and 2: platform -> agency, agency -> SaaS client).
 *
 * The billing engine (service.js) is the system of record: it decides WHAT to charge (plans, proration, add-ons,
 * wallet top-ups) and keeps invoices, dunning and wallets. A provider is only the payment rail: it saves a payment
 * method, charges it, refunds, and reports outcomes. Adapters: providers/razorpay.js (the live rail),
 * providers/stripe.js (legacy), providers/mock.js (tests / dev). providers/registry.js picks one.
 *
 * Money: every amount is an integer in minor units (`amountMinor`: paise, cents) with an ISO currency.
 * No method ever receives raw card data. Every method that can move money takes an `idempotencyKey` or a
 * `reference` (our own invoice / attempt id, carried in the provider order's `receipt` and `notes.reference`).
 * Every method accepts an optional `account` (a Razorpay sub-merchant account id, sent as `X-Razorpay-Account`
 * for Partner Auth in a later phase; ignored by providers without connected accounts).
 *
 * @typedef {"card" | "upi" | "emandate"} MethodType
 *
 * @typedef {object} Capabilities
 * @property {string[]} currencies          lowercase ISO codes the provider can charge
 * @property {string}   defaultCurrency     currency for new accounts
 * @property {MethodType[]} methods         payment methods that can be saved for recurring charges
 * @property {boolean}  offSessionCharges   can charge a saved method without the customer
 * @property {boolean}  asyncCharges        an off-session charge may complete later (webhook decides)
 * @property {boolean}  hostedCheckout      on-session payments go through a provider checkout (start/confirm)
 * @property {boolean}  eagerCustomer       create the provider customer when the billing account is created
 * @property {"test_cards" | "stripe_elements" | null} serverCardForm  legacy `add_card` input accepted
 * @property {boolean}  testCardsOnly       mock only: refuse card numbers that are not published test cards
 * @property {number | null} mandateAuthLimitMinor  off-session debits above this (cards, UPI) need the customer
 *                                          (RBI e-mandate rule: INR 15,000 without additional authentication)
 * @property {"provider" | "merchant" | "none"} preDebitNotice  who sends the 24 h pre-debit notice
 * @property {boolean}  partialRefunds
 * @property {boolean}  disputes
 * @property {boolean}  partnerAccounts     supports the per-call `account` (Partner Auth)
 *
 * @typedef {object} Checkout   The exact options object for Razorpay Checkout (`new Razorpay(checkout)`).
 * @property {string} key       public key id
 * @property {string} order_id
 * @property {number} amount    minor units
 * @property {string} currency  "INR"
 * @property {string} name
 * @property {string} description
 * @property {string} [customer_id]
 * @property {string} [recurring]   "1" when the checkout sets up a mandate / token
 * @property {{ name?: string, email?: string, contact?: string }} prefill
 * @property {Record<string, string>} notes   carries `reference`
 *
 * @typedef {object} SavedMethod   result of completePaymentMethodSetup
 * @property {string} tokenId
 * @property {string} customerId
 * @property {MethodType | string} method
 * @property {{ brand?: string, last4?: string, exp_month?: number|null, exp_year?: number|null, issuer?: string|null,
 *              vpa?: string|null, bank?: string|null, label: string }} display
 * @property {number | null} maxAmountMinor
 * @property {number | null} expiresAt   epoch ms
 * @property {"active" | "pending"} status
 * @property {string} paymentId          the authorisation payment
 * @property {string} orderId
 * @property {number} authAmountMinor    amount of the authorisation payment (refunded by the engine)
 * @property {boolean} captured
 *
 * @typedef {object} ChargeResult
 * @property {"succeeded" | "pending" | "failed" | "requires_action"} status
 * @property {string | null} paymentId
 * @property {string | null} orderId
 * @property {string | null} failureCode
 * @property {string | null} failureMessage
 * @property {Checkout} [checkout]       with "requires_action": pay on-session instead
 *
 * @typedef {object} NormalizedEvent
 * @property {"payment.succeeded" | "payment.failed" | "refund.succeeded" | "refund.failed" | "dispute.opened" |
 *            "dispute.closed" | "payment_method.active" | "payment_method.revoked"} type
 * @property {string} provider
 * @property {string | null} eventId
 * @property {string | null} accountId     provider account the event belongs to
 * @property {string} rawType
 * @property {number | null} occurredAt    epoch ms
 * @property {string | null} reference     our reference from the order receipt / payment notes (a hint: the engine
 *                                         resolves the invoice through the order id it stored)
 * @property {string | null} paymentId
 * @property {string | null} orderId
 * @property {number | null} amountMinor
 * @property {string | null} currency      lowercase
 * @property {{ code: string, message: string, reason?: string|null } | null} failure
 * @property {string | null} refundId
 * @property {string | null} disputeId
 * @property {string | null} disputeStatus
 * @property {string | null} disputeReason
 * @property {string | null} tokenId
 * @property {string | null} tokenStatus
 * @property {string | null} customerId
 * @property {string | null} method
 *
 * @typedef {object} PaymentProvider
 * @property {"razorpay" | "stripe" | "mock"} name
 * @property {boolean} configured      false: money methods throw failed-precondition (fail closed)
 * @property {boolean} live            true only when real money moves (live keys)
 * @property {"live" | "test" | "mock"} mode
 * @property {string | null} keyId     public key for Checkout (Razorpay)
 * @property {string | null} [problem] why the provider is not configured
 * @property {Capabilities} capabilities
 * @property {(a: { name?: string, email?: string, contact?: string, reference?: string, account?: string }) => Promise<{ customerId: string }>} createCustomer
 * @property {(a: { customerId: string, reference: string, method?: MethodType, maxAmountMinor: number, currency: string,
 *   frequency?: string, expireAt?: number, description?: string, prefill?: object, account?: string }) => Promise<{ checkout: Checkout, orderId: string, amountMinor: number }>} startPaymentMethodSetup
 * @property {(payload: { orderId: string, paymentId: string, signature?: string, customerId?: string, verified?: boolean, account?: string }) => Promise<SavedMethod>} completePaymentMethodSetup
 * @property {(a: { customerId?: string, amountMinor: number, currency: string, reference: string, description?: string,
 *   prefill?: object, account?: string }) => Promise<{ checkout: Checkout, orderId: string }>} startOneTimePayment
 * @property {(payload: { orderId: string, paymentId: string, signature?: string, expectedAmountMinor: number, currency: string,
 *   verified?: boolean, account?: string }) => Promise<ChargeResult & { amountMinor: number, currency: string }>} confirmOneTimePayment
 * @property {(a: { customerId: string, paymentMethod: object, amountMinor: number, currency: string, reference: string,
 *   idempotencyKey: string, description?: string, email?: string, contact?: string, orderId?: string,
 *   onOrder?: (orderId: string, kind: "recurring" | "checkout") => Promise<void>, account?: string }) => Promise<ChargeResult>} chargeOffSession
 * @property {(a: { paymentId: string, amountMinor?: number, idempotencyKey: string, account?: string }) => Promise<{ refundId: string|null, status: "succeeded"|"pending"|"failed", amountMinor: number|null }>} refund
 * @property {(a: { customerId?: string, tokenId: string, account?: string }) => Promise<{ ok: boolean }>} cancelPaymentMethod
 * @property {(rawBody: string | Buffer, headers: object) => { eventId: string | null, event: object }} verifyWebhook   throws on a bad signature
 * @property {(body: object, opts?: { eventId?: string }) => NormalizedEvent[]} normalizeEvent
 * @property {(a: { paymentId: string, account?: string }) => Promise<object>} [fetchPayment]   latest state (fetch-latest)
 * @property {(a: { from: number, to: number, count?: number, skip?: number, account?: string }) => Promise<{ items: object[] }>} [listPayments]  one page, for reconcile.js
 * @property {(a: { from: number, to: number, count?: number, skip?: number, account?: string }) => Promise<{ items: object[] }>} [listRefunds]   one page, for reconcile.js
 * @property {(a: { orderId: string, account?: string }) => Promise<object[]>} [fetchOrderPayments]   an order's payments, for reconcile.js
 */

const EVENT_TYPES = Object.freeze([
  "payment.succeeded", "payment.failed", "refund.succeeded", "refund.failed",
  "dispute.opened", "dispute.closed", "payment_method.active", "payment_method.revoked",
]);

/** Charge statuses, in the order a payment attempt can move through them. Terminal: succeeded, failed. */
const CHARGE_STATUSES = Object.freeze(["pending", "requires_action", "succeeded", "failed"]);

/** RBI e-mandate rule: recurring card / UPI debits above INR 15,000 need additional authentication. */
const INR_MANDATE_AUTH_LIMIT_MINOR = 1500000;

/**
 * Error thrown by adapters. `name` is "BillingError" so the callable wrapper maps `code` to an HttpsError, like the
 * engine's own errors. `providerCode` / `reason` keep the provider's detail; `retryable` tells the engine whether the
 * same attempt may be re-driven later (network, 5xx, 429).
 */
class ProviderError extends Error {
  constructor(message, { code = "failed-precondition", providerCode = null, reason = null, retryable = false, status = null } = {}) {
    super(message);
    this.name = "BillingError";
    this.code = code;
    this.providerCode = providerCode;
    this.reason = reason;
    this.retryable = retryable;
    this.httpStatus = status;
  }
}

/** A provider that cannot move money (misconfigured, or this function has no access to its secret). */
function unavailableProvider({ name, problem, keyId = null, capabilities = {} }) {
  const fail = async () => {
    throw new ProviderError(`Payments are unavailable right now: ${problem}`, { code: "failed-precondition", providerCode: "provider_unavailable" });
  };
  return {
    name,
    configured: false,
    live: false,
    mode: "test",
    keyId,
    problem,
    capabilities: {
      currencies: [], defaultCurrency: name === "razorpay" ? "inr" : "usd", methods: [], offSessionCharges: false, asyncCharges: false,
      hostedCheckout: name === "razorpay", eagerCustomer: false, serverCardForm: null, testCardsOnly: false,
      mandateAuthLimitMinor: null, preDebitNotice: "none", partialRefunds: false, disputes: false, partnerAccounts: false,
      ...capabilities,
    },
    createCustomer: fail,
    startPaymentMethodSetup: fail,
    completePaymentMethodSetup: fail,
    startOneTimePayment: fail,
    confirmOneTimePayment: fail,
    chargeOffSession: fail,
    refund: fail,
    cancelPaymentMethod: fail,
    verifyWebhook: () => { throw new ProviderError(`Webhook not configured: ${problem}`, { providerCode: "provider_unavailable" }); },
    normalizeEvent: () => [],
  };
}

module.exports = { EVENT_TYPES, CHARGE_STATUSES, INR_MANDATE_AUTH_LIMIT_MINOR, ProviderError, unavailableProvider };
