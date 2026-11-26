/**
 * Wave module "agency": Cloud Functions added by the agency build agent. Every export here is
 * re-exported from functions/index.js automatically (see the wave block at the bottom of index.js).
 *
 * Callables
 *   listAuditLogs({ scope: "agency"|"sub_account", agencyId?, accountId?, category?, search?, pageSize?, cursor? })
 *       -> { items: AuditLog[], nextCursor }
 *   revokeMySessions() -> { ok, revokedAt }
 *   getPlatformStatus() (public, no sign-in) -> { maintenanceMode, maintenanceMessage, allowSelfRegistration, legal }
 *   platformHealth() (platform admins) -> facts about every platform service for Platform Settings > Overview
 *   getStorageUsage({ accountId? }) -> { totalBytes, fileCount, byType, subAccounts? }
 *   ideas({ action, ... }) - suggestions board and the team's console; actions are listed in ../agency/ideasApi.js
 *   agencyAffiliate({ action: "get", agencyId? }) -> { code, link, signups, total, active }
 *   recomputeContactScores({ accountId }) -> { scanned, updated }
 * HTTP
 *   api  - public REST API (see functions/src/agency/publicApi.js)
 * Triggers
 *   agencyContactScore                 Contact/{id}    -> Contact.score from SubAccount.scoring_rules
 *   agencyAuditApiKey / agencyAuditAgency / agencyAuditSubAccount / agencyAuditBilling / agencyAuditPlatform -> AuditLog
 *   agencyAuditPlatformSecret          PlatformSecret/{meta|whatsapp} -> AuditLog (which fields changed; secrets hidden)
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten, onDocumentWrittenWithAuthContext } = require("firebase-functions/v2/firestore");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const { writeAudit } = require("../lib/audit");
const { getPlatformConfig } = require("../agency/platform");
const { createAuditQuery } = require("../agency/auditQuery");
const auditTriggers = require("../agency/auditTriggers");
const { handleIdeas } = require("../agency/ideasApi");
const { createAffiliateService } = require("../agency/affiliate");
const { createStorageService } = require("../agency/storage");
const { scoreUpdate } = require("../agency/scoring");
const { createApiHandler } = require("../agency/publicApi");

// ---------------------------------------------------------------- helpers --

/** Agency id the caller acts on: their own; a platform admin may pass one. */
function agencyIdFor(caller, requested) {
  if (guard.isPlatformAdmin(caller.profile)) {
    const id = String(requested || caller.profile.agency_id || "").trim();
    if (!id) throw new HttpsError("invalid-argument", "agencyId is required.");
    return id;
  }
  const own = caller.profile.agency_id;
  if (!own) throw new HttpsError("failed-precondition", "Your account is not linked to an agency.");
  if (requested && requested !== own) throw new HttpsError("permission-denied", "You do not have access to this agency.");
  return own;
}

// ------------------------------------------------------------- audit logs --

const auditQuery = createAuditQuery({ db });

const listAuditLogs = onCall(async (request) => {
  const data = request.data || {};
  const scope = data.scope === "sub_account" ? "sub_account" : "agency";
  let field;
  let value;
  if (scope === "sub_account") {
    const accountId = guard.requireString(data.accountId, "accountId");
    await guard.requireSubAccountAdmin(request, accountId);
    field = "sub_account_id";
    value = accountId;
  } else {
    const caller = await guard.requireActiveUser(request);
    // "platform" holds Platform Settings changes; only platform admins can read it.
    if (data.agencyId === "platform") {
      if (!guard.isPlatformAdmin(caller.profile)) throw new HttpsError("permission-denied", "Platform admins only.");
      value = "platform";
    } else {
      value = agencyIdFor(caller, data.agencyId);
      await guard.requireAgencyOwner(request, value);
    }
    field = "agency_id";
  }
  try {
    const out = await auditQuery.list({
      field,
      value,
      category: typeof data.category === "string" ? data.category : null,
      search: typeof data.search === "string" ? data.search : null,
      pageSize: data.pageSize,
      cursor: typeof data.cursor === "string" ? data.cursor : null,
    });
    return { items: out.items, nextCursor: out.nextCursor };
  } catch (err) {
    console.error("listAuditLogs failed", err);
    throw new HttpsError("internal", "Could not load the audit log. Try again.");
  }
});

// --------------------------------------------------------------- sessions --

const revokeMySessions = onCall(async (request) => {
  const caller = await guard.requireActiveUser(request);
  await admin.auth().revokeRefreshTokens(caller.uid);
  const revokedAt = new Date().toISOString();
  await writeAudit({
    agencyId: caller.profile.agency_id || (guard.isPlatformAdmin(caller.profile) ? "platform" : null),
    actor: caller,
    action: "auth.sessions_revoked",
    targetType: "user",
    targetId: caller.uid,
    summary: `${caller.profile.email || caller.uid} signed out of every device`,
  });
  return { ok: true, revokedAt };
});

// -------------------------------------------------------- platform status --

const getPlatformStatus = onCall(async () => {
  const cfg = await getPlatformConfig(db);
  return {
    maintenanceMode: cfg.maintenanceMode,
    maintenanceMessage: cfg.maintenanceMode ? cfg.maintenanceMessage : "",
    allowSelfRegistration: cfg.allowSelfRegistration,
    // Public links (Platform Settings > Legal Links): shown where agencies start a trial, pay, and ask for support.
    legal: cfg.legal,
  };
});

/**
 * Platform Settings > Overview (platform admins only): the state of email, SMS, payments, webhooks, apps, GST and the
 * last billing check in one answer (functions/src/agency/health.js). Facts only, never a secret.
 */
const platformHealth = onCall(async (request) => {
  const caller = await guard.requirePlatformAdmin(request);
  await enforceRateLimit("platform_health", caller.uid || request.auth?.uid, 60);
  const credentials = require("../lib/credentialsStore");
  return require("../agency/health").gatherHealth({ db, env: process.env, credentials });
});

// ---------------------------------------------------------- storage usage --

const storageService = createStorageService({ db });

const getStorageUsage = onCall(async (request) => {
  const data = request.data || {};
  if (data.accountId) {
    const accId = await guard.requireAccountAccess(request, data.accountId);
    return storageService.forSubAccount(accId);
  }
  const caller = await guard.requireActiveUser(request);
  const agencyId = agencyIdFor(caller, data.agencyId);
  await guard.requireAgencyOwner(request, agencyId);
  return storageService.forAgency(agencyId);
});

// ------------------------------------------------------------------ ideas --

// Suggestions board + the team's console (functions/src/agency/ideasApi.js). Every user searches it while typing, so it
// gets a few more instances than the global default of 2.
const ideas = onCall({ maxInstances: 4 }, handleIdeas);

// -------------------------------------------------------------- affiliate --

const affiliateService = createAffiliateService({ db });

const agencyAffiliate = onCall(async (request) => {
  const caller = await guard.requireActiveUser(request);
  const data = request.data || {};
  const agencyId = agencyIdFor(caller, data.agencyId);
  await guard.requireAgencyOwner(request, agencyId);
  if ((data.action || "get") !== "get") throw new HttpsError("invalid-argument", `Unknown affiliate action "${data.action}".`);
  try {
    return await affiliateService.get(agencyId);
  } catch (err) {
    throw new HttpsError("failed-precondition", err.message);
  }
});

// ---------------------------------------------------------------- scoring --

const rulesCache = new Map(); // subAccountId -> { at, rules }
const RULES_CACHE_MS = 60 * 1000;

async function scoringRulesFor(subAccountId, { fresh = false } = {}) {
  const hit = rulesCache.get(subAccountId);
  if (!fresh && hit && Date.now() - hit.at < RULES_CACHE_MS) return hit.rules;
  const snap = await db.collection("SubAccount").doc(subAccountId).get();
  const rules = snap.exists && Array.isArray(snap.data().scoring_rules) ? snap.data().scoring_rules : [];
  rulesCache.set(subAccountId, { at: Date.now(), rules });
  return rules;
}

const agencyContactScore = onDocumentWritten({ document: "Contact/{docId}", retry: false }, async (event) => {
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  if (!after || !after.sub_account_id) return;
  try {
    const rules = await scoringRulesFor(after.sub_account_id);
    const patch = scoreUpdate(after, rules);
    if (!patch) return;
    await event.data.after.ref.set({ score: patch.score, lead_score: patch.lead_score, score_updated_at: new Date().toISOString() }, { merge: true });
  } catch (err) {
    console.error("agencyContactScore failed", event.params?.docId, err);
  }
});

const recomputeContactScores = onCall({ timeoutSeconds: 300 }, async (request) => {
  const accountId = guard.requireString(request.data?.accountId, "accountId");
  const caller = await guard.requireSubAccountAdmin(request, accountId);
  await enforceRateLimit("score_recompute", accountId, 3);
  const rules = await scoringRulesFor(accountId, { fresh: true });
  const snap = await db.collection("Contact").where("sub_account_id", "==", accountId).limit(5000).get();
  const now = new Date().toISOString();
  let updated = 0;
  let batch = db.batch();
  let inBatch = 0;
  for (const d of snap.docs) {
    const patch = scoreUpdate(d.data(), rules, { clearWhenNoRules: true });
    if (!patch) continue;
    batch.set(d.ref, { score: patch.score, lead_score: patch.lead_score, score_updated_at: now }, { merge: true });
    updated++;
    if (++inBatch >= 400) {
      await batch.commit();
      batch = db.batch();
      inBatch = 0;
    }
  }
  if (inBatch) await batch.commit();
  await writeAudit({
    agencyId: caller.subAccount?.agency_id, subAccountId: accountId, actor: caller, action: "settings.scores_recomputed",
    targetType: "subaccount", targetId: accountId, summary: `Recomputed contact scores (${updated} of ${snap.size} changed)`,
  });
  return { scanned: snap.size, updated, truncated: snap.size >= 5000 };
});

// --------------------------------------------------------------- REST API --

const apiHandler = createApiHandler({
  db,
  docIdField: require("firebase-admin/firestore").FieldPath.documentId(),
  planAccess: (agencyId) => require("../billing/hooks").billingService().agencyAccess(agencyId),
});
const api = onRequest({ cors: false, timeoutSeconds: 30 }, (req, res) => apiHandler.handle(req, res));

// ---------------------------------------------------------- audit triggers --

async function actorFromAuth(event) {
  if (!auditTriggers.isClientWrite(event.authType) || !event.authId) return null;
  try {
    const snap = await db.collection("Users").doc(event.authId).get();
    return { uid: event.authId, email: snap.exists ? snap.data().email || null : null, profile: snap.exists ? snap.data() : null };
  } catch {
    return { uid: event.authId };
  }
}

const dataOf = (s) => (s && s.exists ? s.data() : null);

const agencyAuditApiKey = onDocumentWritten({ document: "ApiKey/{docId}", retry: false }, async (event) => {
  const entry = auditTriggers.apiKeyEntry(event.params.docId, dataOf(event.data?.before), dataOf(event.data?.after));
  if (entry) await writeAudit(entry);
});

const agencyAuditAgency = onDocumentWrittenWithAuthContext({ document: "Agency/{docId}", retry: false }, async (event) => {
  const clientWrite = auditTriggers.isClientWrite(event.authType);
  const entry = auditTriggers.agencyEntry(event.params.docId, dataOf(event.data?.before), dataOf(event.data?.after), { clientWrite });
  if (entry) await writeAudit({ ...entry, actor: await actorFromAuth(event) });
});

const agencyAuditSubAccount = onDocumentWrittenWithAuthContext({ document: "SubAccount/{docId}", retry: false }, async (event) => {
  const clientWrite = auditTriggers.isClientWrite(event.authType);
  const before = dataOf(event.data?.before);
  const after = dataOf(event.data?.after);
  const entry = auditTriggers.subAccountEntry(event.params.docId, before, after, { clientWrite });
  if (entry) await writeAudit({ ...entry, actor: await actorFromAuth(event) });
  // New sub-account -> the agency owners' bell (not whoever created it). Never throws.
  if (!before && after) {
    await require("../lib/notifyEvents").subAccountCreated(event.params.docId, before, after, { actorUid: clientWrite ? event.authId || null : null });
  }
});

const agencyAuditBilling = onDocumentWritten({ document: "BillingAccount/{docId}", retry: false }, async (event) => {
  const before = dataOf(event.data?.before);
  const after = dataOf(event.data?.after);
  const entry = auditTriggers.billingEntry(event.params.docId, before, after);
  if (entry) await writeAudit(entry);
  // Subscription payment failed / account locked -> the agency owners' bell. Never throws.
  await require("../lib/notifyEvents").billingAccountChanged(event.params.docId, before, after);
});

/** The person behind a uid, for the log (null when it can't be read). */
async function actorFromUid(uid) {
  if (!uid) return null;
  try {
    const snap = await db.collection("Users").doc(uid).get();
    return { uid, profile: snap.exists ? snap.data() : null, email: snap.exists ? snap.data().email || null : null };
  } catch {
    return { uid };
  }
}

const agencyAuditPlatform = onDocumentWrittenWithAuthContext({ document: "SystemSettings/{docId}", retry: false }, async (event) => {
  const entry = auditTriggers.platformEntry(event.params.docId, dataOf(event.data?.before), dataOf(event.data?.after));
  if (!entry) return;
  const { actorUid, ...rest } = entry;
  // The signed-in writer when the event names a person we know; else the platform admin Platform Settings stamped on
  // the save (firestore.rules only lets them stamp their own uid); else whatever the event said.
  const fromAuth = await actorFromAuth(event);
  const actor = fromAuth?.profile ? fromAuth : (await actorFromUid(actorUid)) || fromAuth;
  await writeAudit({ ...rest, actor });
});

/**
 * The Meta app (and its Lead Ads switch) and the WhatsApp settings are saved by callables through the Admin SDK, so the
 * write itself has no person on it: the saving admin is the `updated_by` the callable stores. Social Planner apps log
 * themselves (platform.social_app_saved) and are skipped here.
 */
const agencyAuditPlatformSecret = onDocumentWritten({ document: "PlatformSecret/{docId}", retry: false }, async (event) => {
  const before = dataOf(event.data?.before);
  const after = dataOf(event.data?.after);
  const entry = auditTriggers.platformSecretEntry(event.params.docId, before, after);
  if (!entry) return;
  const { actorUid, ...rest } = entry;
  await writeAudit({ ...rest, actor: await actorFromUid(actorUid) });
});

module.exports = {
  listAuditLogs,
  revokeMySessions,
  getPlatformStatus,
  platformHealth,
  getStorageUsage,
  ideas,
  agencyAffiliate,
  recomputeContactScores,
  agencyContactScore,
  api,
  agencyAuditApiKey,
  agencyAuditAgency,
  agencyAuditSubAccount,
  agencyAuditBilling,
  agencyAuditPlatform,
  agencyAuditPlatformSecret,
};
