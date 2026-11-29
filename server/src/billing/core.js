/**
 * The pure billing rules of the Firebase version, vendored unchanged (server/src/billing/vendor/*.cjs, only require
 * paths differ): plans, add-ons, rate card, entitlements (accessFor / subAccountAccess), trial / grace / dunning /
 * retention constants, SMS segments, call minutes, markup (core.cjs); who pays the provider (whoPays.cjs); Indian GST
 * (gst.cjs); the dependency-free PDF writer (taxPdf.cjs, pdf.cjs); the Razorpay adapter (razorpay*.cjs, providerTypes.cjs).
 * Re-copy them from functions/src/billing when the Firebase rules change (docs/vps/BILLING.md).
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
export const core = require("./vendor/core.cjs");
export const whoPaysRules = require("./vendor/whoPays.cjs");
export const gst = require("./vendor/gst.cjs");
export const taxPdf = require("./vendor/taxPdf.cjs");
export const documentPdf = require("./vendor/pdf.cjs");

/** Error with a Firebase callable code (invalid-argument, failed-precondition, ...), like the engine's BillingError. */
export class BillingError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "BillingError";
    this.code = code;
    Object.assign(this, extra);
  }
}
export const bad = (m) => new BillingError("invalid-argument", m);
export const precondition = (m) => new BillingError("failed-precondition", m);

/** Callable code -> HTTP status (what the Firebase callable protocol uses). */
export const STATUS_OF = {
  "invalid-argument": 400, "failed-precondition": 400, "out-of-range": 400, unauthenticated: 401, "permission-denied": 403,
  "not-found": 404, "already-exists": 409, aborted: 409, "resource-exhausted": 429, unavailable: 503, internal: 500,
};

export const MICROS_PER_MINOR = core.MICROS_PER_CENT;
export const agencyKey = (id) => `agency_${id}`;
export const subKey = (id) => `sub_${id}`;
export const curOf = (acc) => String(acc?.currency || "usd").toLowerCase();
export const isoOrNull = (ms) => (ms ? new Date(ms).toISOString() : null);

export function fmtMoney(minor, currency = "usd") {
  const cur = String(currency).toLowerCase();
  const major = (Number(minor) || 0) / 100;
  const n = major.toLocaleString(cur === "inr" ? "en-IN" : "en-US", { maximumFractionDigits: 2 });
  return cur === "usd" ? `$${n}` : cur === "inr" ? `₹${n}` : `${n} ${cur.toUpperCase()}`;
}
