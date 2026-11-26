/**
 * Thin client for the billing Cloud Functions (see functions/src/billing/api.js).
 * The browser never touches billing collections directly - all reads/writes go
 * through these callables so tenant isolation + validation live on the server.
 *
 * A "target" identifies whose billing we operate on:
 *   { scope: "agency", agencyId }      or      { scope: "subaccount", accountId }
 */
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";

const callable = (name) => httpsCallable(functions, name);

async function invoke(name, payload) {
  try {
    const res = await callable(name)(payload);
    return res.data;
  } catch (err) {
    const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "") || "Something went wrong. Please try again.");
    e.code = err?.code;
    throw e;
  }
}

/** Anything that can change what the user is allowed to use re-fetches entitlements app-wide. */
const READ_ONLY = new Set([
  "overview", "summary", "catalog", "invoices", "transactions", "usage", "events", "preview_plan_change", "list", "status", "admin_adjustments",
  "credit_notes", "invoice_pdf", "credit_note_pdf", "gstr1_export", "tax_profile", "trial_policy",
]);
const notifyChanged = () => { try { window.dispatchEvent(new Event("billing:changed")); } catch (err) { console.debug("billingApi notifyChanged non-browser:", err); } };

export const agencyTarget = (user) => ({ scope: "agency", agencyId: user?.agencyId || user?.agency_id || undefined });
export const subTarget = (accountId) => ({ scope: "subaccount", accountId });

export const bill = async (target, action, data = {}) => {
  const res = await invoke("billing", { ...target, action, ...data });
  if (!READ_ONLY.has(action)) notifyChanged();
  return res;
};
export const catalog = () => invoke("billing", { action: "catalog" });
/** Live Stripe card form: { mode: "stripe", client_secret, publishable_key } or { mode: "test" }. */
export const cardSetup = () => invoke("billing", { action: "card_setup" });
export const saas = async (target, action, data = {}) => {
  const res = await invoke("saas", { agencyId: target?.agencyId, action, ...data });
  if (action !== "overview") notifyChanged();
  return res;
};
export const fetchAccess = (payload = {}) => invoke("access", payload);
export const createSubAccountApi = async (payload) => {
  const res = await invoke("createSubAccount", payload);
  notifyChanged();
  return res;
};
export const pay = (accountId, action, data = {}) => invoke("payments", { accountId, action, ...data });
export const publicPay = (action, data) => invoke("publicPayments", { action, ...data });

/* ---- Sub-account Payments (wave "payments" functions; see functions/src/wave/payments.js) ---- */
/** Signed-in Payments page: status, CRUD (product/invoice/estimate/link/coupon/...), actions, settings, Stripe connect, PDFs. */
export const payHub = (accountId, action, data = {}) => invoke("paymentsHub", { accountId, action, ...data });
/** Public hosted page /pay/:type/:token (type = invoice | link | estimate). */
export const payPublic = (action, data) => invoke("paymentsPublic", { action, ...data });
/**
 * Text-to-pay: creates a payable invoice (or a payment link for recurring products) for a contact.
 * -> { ok, type, id, url, amount_cents, token, number?, delivery? }
 */
export const createPaymentLinkForContact = (payload) => invoke("createPaymentLinkForContact", payload);
/** Saves a { filename, base64 } file returned by the payments / billing functions (PDF by default). */
export const saveBase64File = ({ filename, base64 }, type = "application/pdf") => {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || (type === "application/zip" ? "download.zip" : "document.pdf");
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};
/** Saves a { filename, base64 } PDF returned by the payments functions. */
export const saveBase64Pdf = (file) => saveBase64File(file, "application/pdf");
