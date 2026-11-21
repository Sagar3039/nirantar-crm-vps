/**
 * Documents & Contracts - Cloud Functions (registered through functions/src/wave/documents.js; regions in
 * functions/src/functionRegions.json: all in us-west1, documentsPublic also listed in "_http_outside_central").
 *
 * Callables (signed in; sub-account access + My Staff > Payments "Record manual payments and invoices"):
 *   documentSend({ accountId, documentId, origin })                     -> { status: "sent", sent, failed? }
 *   documentVoid({ accountId, documentId, reason, notify? })            -> { status: "voided", notified? }
 *   documentRemind({ accountId, documentId, recipientId? })             -> { reminded }
 *   documentSigningLink({ accountId, documentId, recipientId, origin }) -> { url }   (replaces that recipient's links)
 *   origin = window.location.origin: https, or http://localhost / 127.0.0.1 (emulator). Links: `${origin}/sign/<token>`.
 *
 * Public HTTPS endpoint (no sign-in, the token is the credential): documentsPublic - see ./public.js.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const guard = require("../lib/guard");
const { DocError } = require("./model");
const { getService } = require("./service");

const wrap = (fn) => async (request) => {
  try {
    return await fn(request);
  } catch (err) {
    if (err instanceof HttpsError) throw err;
    if (err instanceof DocError) throw new HttpsError(err.code, err.message, err.reason ? { reason: err.reason } : undefined);
    console.error("[documents]", err);
    throw new HttpsError("internal", "Something went wrong with Documents. Please try again.");
  }
};

const displayName = (p, fallback = "") =>
  String(p?.display_name || p?.full_name || p?.name || [p?.first_name, p?.last_name].filter(Boolean).join(" ") || fallback).trim();

/** Sub-account access + the Payments "record" permission (viewers and staff without it are refused). */
async function documentsCaller(request, accountId) {
  // The profile and sub-account requireAccountAccess read are reused for this request (guard.loadSubAccountFor).
  const accId = await guard.requireAccountAccess(request, accountId);
  const caller = await guard.requireActiveUser(request);
  const sub = await guard.loadSubAccountFor(request, accId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  guard.assertStaffCan({ ...caller.profile, uid: caller.uid }, accId, "payments", "record_payments", "send or manage documents", sub);
  const p = caller.profile || {};
  const email = String(p.email || caller.token?.email || "").toLowerCase();
  return { accountId: accId, uid: caller.uid, sender: { uid: caller.uid, name: displayName(p, email.split("@")[0]), email, profile: p } };
}

const rateLimit = (bucket, key, perMinute) => require("../lib/rateLimit").enforceRateLimit(bucket, key, perMinute);
const docId = (v) => String(v || "").trim();

const documentSend = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const c = await documentsCaller(request, data.accountId);
    await rateLimit("documents_send", c.accountId, 30);
    return getService().send({ accountId: c.accountId, documentId: docId(data.documentId), origin: data.origin, sender: c.sender });
  })
);

const documentVoid = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const c = await documentsCaller(request, data.accountId);
    await rateLimit("documents_manage", c.accountId, 60);
    return getService().voidDocument({ accountId: c.accountId, documentId: docId(data.documentId), reason: data.reason || "", actor: { uid: c.uid }, notify: data.notify === true });
  })
);

const documentRemind = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const c = await documentsCaller(request, data.accountId);
    await rateLimit("documents_send", c.accountId, 30);
    return getService().remind({ accountId: c.accountId, documentId: docId(data.documentId), recipientId: data.recipientId ? String(data.recipientId) : null, actor: { uid: c.uid } });
  })
);

const documentSigningLink = onCall(
  wrap(async (request) => {
    const data = request.data || {};
    const c = await documentsCaller(request, data.accountId);
    await rateLimit("documents_manage", c.accountId, 60);
    return getService().signingLink({ accountId: c.accountId, documentId: docId(data.documentId), recipientId: String(data.recipientId || ""), origin: data.origin, actor: { uid: c.uid } });
  })
);

// cors: false - the handler sets CORS itself (any https origin, never credentials); the global option would allow all.
const documentsPublic = onRequest(
  { cors: false, timeoutSeconds: 60, maxInstances: 3 },
  (req, res) => getService().http.handle(req, res)
);

module.exports = {
  documentsCaller,
  cloudFunctions: { documentSend, documentVoid, documentRemind, documentSigningLink, documentsPublic },
};
