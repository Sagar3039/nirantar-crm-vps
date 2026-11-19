/**
 * Full account export ("export anytime, no lock-in").
 *
 * exportAccountData({ accountId, collection, cursor }) -> { collection, docs: [{ id, ...data }], cursor, done }
 *   Sub-account admins page through every customer-data collection of their sub-account, 400 docs at a time; the
 *   browser stitches the pages into one JSON download. Secrets (API keys, provider credentials) are never exported.
 *   exportAccountData({ accountId }) with no collection returns the list of collections to fetch.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("./lib/admin");
const guard = require("./lib/guard");
const { enforceRateLimit } = require("./lib/rateLimit");
const { writeAudit } = require("./lib/audit");

const EXPORT_COLLECTIONS = [
  "Contact", "Company", "Deal", "Opportunity", "Pipeline", "CustomField", "CustomValue", "Tag",
  "Activity", "Task", "Appointment", "Calendar", "Automation", "Form", "FormSubmission",
  "EmailTemplate", "SmsTemplate", "Invoice", "CallRecording", "Member", "Offer", "Course",
];
const PAGE = 400;
const SECRET_KEYS = /^(api_key|apikey|auth_token|secret|password|token|access_token|refresh_token|private_key)$/i;

function scrub(v) {
  if (Array.isArray(v)) return v.map(scrub);
  if (v && typeof v === "object") {
    if (typeof v.toDate === "function") return v.toDate().toISOString();
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEYS.test(k)) out[k] = scrub(x);
    return out;
  }
  return v;
}

const exportAccountData = onCall({ timeoutSeconds: 120, memory: "512MiB" }, async (request) => {
  if (guard.isAgencyDefaultKey(request.data?.accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account to export.");
  const caller = await guard.requireSubAccountAdmin(request, request.data?.accountId);
  const accountId = caller.accountId;
  const collection = request.data?.collection;
  if (!collection) {
    await enforceRateLimit("account_export_start", accountId, 5);
    await writeAudit({
      agencyId: caller.subAccount?.agency_id || null, subAccountId: accountId, actor: caller,
      action: "subaccount.data_exported", targetType: "sub_account", targetId: accountId, summary: "Started a full data export",
    });
    return { collections: EXPORT_COLLECTIONS };
  }
  if (!EXPORT_COLLECTIONS.includes(collection)) throw new HttpsError("invalid-argument", "That data can't be exported.");
  await enforceRateLimit("account_export_page", accountId, 400);
  let q = db.collection(collection).where("sub_account_id", "==", accountId).orderBy(admin.firestore.FieldPath.documentId()).limit(PAGE);
  const cursor = typeof request.data?.cursor === "string" ? request.data.cursor : null;
  if (cursor) q = q.startAfter(cursor);
  const snap = await q.get();
  const docs = snap.docs.map((d) => ({ id: d.id, ...scrub(d.data()) }));
  const last = snap.docs[snap.docs.length - 1];
  return { collection, docs, cursor: last ? last.id : null, done: snap.docs.length < PAGE };
});

module.exports = { exportAccountData, EXPORT_COLLECTIONS, scrub };
