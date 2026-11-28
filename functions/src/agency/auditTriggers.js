/**
 * Pure builders that turn a Firestore before/after pair into a writeAudit() entry (or null = nothing to log).
 * Wired as triggers in functions/src/wave/agency.js.
 */

const IGNORED_KEYS = new Set(["updated_at", "updated_date", "updatedAt", "last_used_at", "last_activity_at", "last_activity_type", "conversation_number"]);
// Field-level before / after for settings changes (values cut, secret-looking fields hidden): audit/model.js.
const { diffFields } = require("../audit/model");

/** Top-level keys whose value differs (deep compare via JSON). */
function changedKeys(before, after) {
  const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  const out = [];
  for (const k of keys) {
    if (IGNORED_KEYS.has(k)) continue;
    if (JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null)) out.push(k);
  }
  return out.sort();
}

/** Did a person (not a Cloud Function / system job) make this write? */
function isClientWrite(authType) {
  return Boolean(authType) && !["service_account", "system"].includes(authType);
}

function apiKeyEntry(id, before, after) {
  if (!after && !before) return null;
  const doc = after || before;
  if (!before && after) {
    return {
      agencyId: doc.agency_id, subAccountId: doc.sub_account_id || null, action: "api_key.created",
      targetType: "api_key", targetId: id, summary: `API key "${doc.name || id}" created (${doc.prefix || ""}…${doc.last4 || ""})`,
      metadata: { permissions: doc.permissions || [] },
    };
  }
  if (before && !after) {
    return { agencyId: doc.agency_id, action: "api_key.deleted", targetType: "api_key", targetId: id, summary: `API key "${doc.name || id}" deleted` };
  }
  if (!before.revoked_at && after.revoked_at) {
    return { agencyId: doc.agency_id, action: "api_key.revoked", targetType: "api_key", targetId: id, summary: `API key "${doc.name || id}" revoked` };
  }
  return null;
}

// Agency keys changed by server code that is already audited elsewhere (or is not a setting).
const AGENCY_SKIP_KEYS = new Set(["status", "referral_code"]);

function agencyEntry(id, before, after, { clientWrite }) {
  if (!before || !after) return null; // create/delete are audited by the createAgency / deleteAgency callables
  if (!clientWrite) return null;
  const keys = changedKeys(before, after).filter((k) => !AGENCY_SKIP_KEYS.has(k));
  if (!keys.length) return null;
  const subKeys = [];
  if (keys.includes("company_settings")) {
    subKeys.push(...changedKeys(before.company_settings, after.company_settings).map((k) => `company_settings.${k}`));
  }
  return {
    agencyId: id, action: "settings.agency_updated", targetType: "agency", targetId: id, documentName: after.name || id,
    changes: diffFields(before, after, { ignore: AGENCY_SKIP_KEYS }),
    summary: `Agency settings changed: ${(subKeys.length ? [...keys.filter((k) => k !== "company_settings"), ...subKeys] : keys).slice(0, 12).join(", ")}`,
    metadata: { keys, sub_keys: subKeys },
  };
}

const SUBACCOUNT_LIFECYCLE_KEYS = new Set(["lifecycle_status", "paused_at", "purge_at", "deletion_requested_at", "previous_lifecycle_status", "paused_by", "pause_reason", "deletion_requested_by"]);

function subAccountEntry(id, before, after, { clientWrite }) {
  const doc = after || before || {};
  const name = doc.name || doc.business_name || id;
  if (!before && after) {
    return { agencyId: doc.agency_id, subAccountId: id, action: "subaccount.created", targetType: "subaccount", targetId: id, summary: `Sub-account "${name}" created`, metadata: { created_via: doc.created_via || null } };
  }
  if (before && !after) {
    return { agencyId: doc.agency_id, subAccountId: id, action: "subaccount.deleted", targetType: "subaccount", targetId: id, summary: `Sub-account "${name}" deleted` };
  }
  if ((before.lifecycle_status || "active") !== (after.lifecycle_status || "active")) {
    return {
      agencyId: doc.agency_id, subAccountId: id, action: `subaccount.${after.lifecycle_status || "active"}`, targetType: "subaccount", targetId: id,
      summary: `Sub-account "${name}" ${before.lifecycle_status || "active"} -> ${after.lifecycle_status || "active"}`,
      metadata: { from: before.lifecycle_status || "active", to: after.lifecycle_status || "active" },
    };
  }
  if (!clientWrite) return null;
  const keys = changedKeys(before, after).filter((k) => !SUBACCOUNT_LIFECYCLE_KEYS.has(k));
  if (!keys.length) return null;
  return {
    agencyId: doc.agency_id, subAccountId: id, action: "settings.subaccount_updated", targetType: "subaccount", targetId: id, documentName: name,
    changes: diffFields(before, after, { ignore: SUBACCOUNT_LIFECYCLE_KEYS }),
    summary: `Sub-account settings changed: ${keys.slice(0, 12).join(", ")}`, metadata: { keys },
  };
}

/** BillingAccount ids are agency_<agencyId> or sub_<subAccountId>. */
function billingEntry(id, before, after) {
  if (!after) return null;
  const isAgency = id.startsWith("agency_");
  const agencyId = after.agency_id || (isAgency ? id.slice("agency_".length) : null);
  const subAccountId = after.sub_account_id || (id.startsWith("sub_") ? id.slice("sub_".length) : null);
  const changes = [];
  if (!before) {
    if (!after.plan_id && !after.status) return null;
    changes.push(`billing account opened${after.plan_id ? ` on ${after.plan_id}` : ""}`);
  } else {
    if ((before.plan_id || null) !== (after.plan_id || null)) changes.push(`plan ${before.plan_id || "none"} -> ${after.plan_id || "none"}`);
    if ((before.status || null) !== (after.status || null)) changes.push(`status ${before.status || "none"} -> ${after.status || "none"}`);
    if ((before.interval || null) !== (after.interval || null)) changes.push(`interval ${before.interval || "none"} -> ${after.interval || "none"}`);
    if (Boolean(before.cancel_at_period_end) !== Boolean(after.cancel_at_period_end)) changes.push(after.cancel_at_period_end ? "set to cancel at period end" : "cancellation withdrawn");
    const ba = Object.keys(before.addons || {}).sort().join(",");
    const aa = Object.keys(after.addons || {}).sort().join(",");
    if (ba !== aa) changes.push(`add-ons [${ba || "none"}] -> [${aa || "none"}]`);
  }
  if (!changes.length) return null;
  if (!agencyId && !subAccountId) return null;
  return {
    agencyId, subAccountId: isAgency ? null : subAccountId, action: "billing.account_changed", targetType: "billing_account", targetId: id,
    summary: `Billing: ${changes.join("; ")}`, metadata: { plan_id: after.plan_id || null, status: after.status || null },
  };
}

/** SystemSettings/platform_config - logged against no agency, so it goes to a platform pseudo-agency "platform". */
function platformEntry(id, before, after) {
  if (!after) return null;
  const keys = changedKeys(before, after).filter((k) => k !== "updated_by" && !/token|secret|password/i.test(k));
  const secretChanged = changedKeys(before, after).some((k) => /token|secret|password/i.test(k));
  if (!keys.length && !secretChanged) return null;
  const parts = [];
  if (keys.includes("maintenanceMode")) parts.push(`maintenance mode ${after.maintenanceMode ? "on" : "off"}`);
  if (keys.includes("allowSelfRegistration")) parts.push(`self sign-up ${after.allowSelfRegistration === false ? "closed" : "open"}`);
  const rest = keys.filter((k) => !["maintenanceMode", "allowSelfRegistration"].includes(k));
  if (rest.length) parts.push(`changed ${rest.join(", ")}`);
  if (secretChanged) parts.push("credentials changed");
  return {
    agencyId: "platform", action: "platform.settings_updated", targetType: "system_settings", targetId: id,
    summary: `Platform settings: ${parts.join("; ")}`, metadata: { keys },
    documentName: id === "platform_config" ? "Platform settings" : id,
    changes: platformChanges(before, after),
    // Who saved it, when the write itself carries no sign-in: Platform Settings stamps updated_by with each save
    // (firestore.rules: only platform admins write here, and only their own uid). An older stamp is never reused.
    actorUid: typeof after.updated_by === "string" && after.updated_by && after.updated_at !== before?.updated_at ? after.updated_by : null,
  };
}

/** Field-level rows; secret-looking fields (old plain-text Twilio keys) become one "Credentials" row, never named. */
function platformChanges(before, after) {
  const rows = labelled(diffFields(before, after, { nested: PLATFORM_NESTED }));
  const secret = (r) => /token|secret|password/i.test(r.field);
  const out = rows.filter((r) => !secret(r));
  if (rows.some(secret)) out.push({ field: "credentials", label: "Credentials", before: "[hidden]", after: "[hidden]" });
  return out;
}

/** Maps saved as one object whose fields are listed one by one (support_contact.email ...). */
const PLATFORM_NESTED = new Set(["support_contact", "legal"]);

/** Plain names for the Change History (Platform Settings) instead of "Allow Self Registration". */
const PLATFORM_LABELS = {
  allowSelfRegistration: "Allow agency sign-ups", maintenanceMode: "Maintenance mode", maintenanceMessage: "Maintenance message",
  "support_contact.email": "Support email", "support_contact.phone": "Support phone", "support_contact.whatsapp": "Support WhatsApp",
  "support_contact.help_url": "Help centre link", "support_contact.hours": "Support hours",
  "legal.terms_url": "Terms of service link", "legal.privacy_url": "Privacy policy link", "legal.refund_url": "Refund policy link",
  app_id: "App ID", app_secret: "App Secret", verify_token: "Verify token", graph_version: "Graph API version",
  lead_ads_enabled: "Lead Ads for every sub-account", embedded_signup_config_id: "Embedded Signup configuration ID",
  twilioAccountSid: "Old Twilio account SID", twilioAuthToken: "Old Twilio auth token", defaultSmsSender: "Old default SMS sender",
  platformName: "Old platform name", supportEmail: "Old support email",
};
const labelled = (rows) => rows.map((r) => (PLATFORM_LABELS[r.field] ? { ...r, label: PLATFORM_LABELS[r.field] } : r));

/** What each server-only platform document is, for the log. Social Planner apps log themselves. */
const SECRET_DOCS = { meta: "Meta (Facebook & Instagram) app", whatsapp: "WhatsApp settings" };
const SECRET_SKIP = new Set(["updated_by", "lead_ads_updated_by", "lead_ads_updated_at"]);

/**
 * PlatformSecret/{meta|whatsapp}: which fields changed (secret values hidden) and who saved them (the `updated_by` /
 * `lead_ads_updated_by` the callable stores; the trigger itself only sees the Admin SDK). null when nothing a person
 * changed (a server-side refresh of the same values) or for documents that log themselves.
 */
function platformSecretEntry(id, before, after) {
  if (!SECRET_DOCS[id] || !after) return null;
  const changes = labelled(diffFields(before, after, { ignore: SECRET_SKIP }));
  if (!changes.length) return null;
  const actorUid = (after.lead_ads_updated_by && after.lead_ads_updated_at !== before?.lead_ads_updated_at ? after.lead_ads_updated_by : null)
    || (after.updated_by && after.updated_at !== before?.updated_at ? after.updated_by : null)
    || null;
  const parts = [];
  if (changes.some((c) => c.field === "lead_ads_enabled")) parts.push(`Lead Ads turned ${after.lead_ads_enabled ? "on" : "off"}`);
  const rest = changes.filter((c) => c.field !== "lead_ads_enabled").map((c) => c.label);
  if (rest.length) parts.push(`changed ${rest.join(", ")}`);
  return {
    agencyId: "platform", action: "platform.settings_updated", targetType: "platform_secret", targetId: id, documentName: SECRET_DOCS[id],
    summary: `${SECRET_DOCS[id]}: ${parts.join("; ")}`, changes, actorUid: typeof actorUid === "string" ? actorUid : null,
  };
}

module.exports = { changedKeys, isClientWrite, apiKeyEntry, agencyEntry, subAccountEntry, billingEntry, platformEntry, platformSecretEntry };
