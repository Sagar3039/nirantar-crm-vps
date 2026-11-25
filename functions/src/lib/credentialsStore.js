const { db } = require("./admin");
const { agencyDefaultKey, isAgencyDefaultKey } = require("./guard");

const TWILIO_COLLECTION = "TwilioCredentials";
const EMAIL_COLLECTION = "EmailSettings";
// Platform-level default (also used for OTP login SMS). Individual agencies
// keep their own default under agencyDefaultKey(agencyId) = "agency_default:<id>".
const AGENCY_DEFAULT = "agency_default";

/** Agency that owns a credentials key: "agency_default:<id>" or a sub-account id. */
async function agencyIdForKey(key) {
  if (typeof key === "string" && key.startsWith(`${AGENCY_DEFAULT}:`)) {
    return key.slice(AGENCY_DEFAULT.length + 1) || null;
  }
  return agencyIdOfSubAccount(key);
}

/** agency_id of a sub-account, or null when unknown / not stamped yet. */
async function agencyIdOfSubAccount(accountId) {
  if (!accountId || isAgencyDefaultKey(accountId)) return null;
  const snap = await db.collection("SubAccount").doc(accountId).get();
  return snap.exists ? snap.data().agency_id || null : null;
}

// ---- Twilio (Voice / SMS / WhatsApp share one credentials doc) ----

/**
 * Loads a sub-account's Twilio doc, falling back to the default of the
 * sub-account's OWN agency. The old unscoped fallback let every agency use
 * (and bill) whichever single "agency_default" record existed.
 *
 * Fallback order for a real sub-account:
 *   1. its own doc
 *   2. "agency_default:<its agency>"
 *   3. the legacy platform-level "agency_default" doc, but only if it is not
 *      owned by a different agency (unstamped legacy data keeps working).
 * Asking for a default key directly never falls through to another record.
 */
async function getTwilioCredDoc(accountId) {
  if (accountId && isAgencyDefaultKey(accountId)) {
    return getTwilioCredDocExact(accountId);
  }
  if (accountId) {
    const own = await getTwilioCredDocExact(accountId);
    if (own) return own;
    const agencyId = await agencyIdOfSubAccount(accountId);
    if (agencyId) {
      const scoped = await getTwilioCredDocExact(agencyDefaultKey(agencyId));
      if (scoped) return scoped;
    }
    const legacy = await getTwilioCredDocExact(AGENCY_DEFAULT);
    if (legacy && (!legacy.agency_id || legacy.agency_id === agencyId)) return legacy;
    return null;
  }
  return getTwilioCredDocExact(AGENCY_DEFAULT);
}

/** Loads the doc for exactly this sub-account, no agency fallback. */
async function getTwilioCredDocExact(accountId) {
  const snap = await db
    .collection(TWILIO_COLLECTION)
    .where("sub_account_id", "==", accountId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

async function listTwilioCredDocs() {
  const snap = await db.collection(TWILIO_COLLECTION).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Used by public Twilio webhooks (voice/SMS/WhatsApp), which have no
 * signed-in user - only whatever Twilio Account SID placed the request.
 * Every sub-account's Twilio Account SID is unique, so this routes an
 * inbound call/message back to the right sub-account.
 */
async function getTwilioCredDocByAccountSid(twilioAccountSid) {
  const snap = await db
    .collection(TWILIO_COLLECTION)
    .where("account_sid", "==", twilioAccountSid)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ...snap.docs[0].data() };
}

/**
 * Used by public Twilio webhooks (voice/SMS/WhatsApp), which have no
 * signed-in user. Looks up the credentials doc for the Twilio account SID.
 * When multiple sub-accounts share the same Twilio master account, it uses
 * the inbound recipient number (`toPhone`) to match the exact sub-account
 * that has that number assigned.
 */
async function getTwilioCredDocForInbound(twilioAccountSid, toPhone, fromPhone) {
  if (!twilioAccountSid) return null;
  const snap = await db
    .collection(TWILIO_COLLECTION)
    .where("account_sid", "==", twilioAccountSid)
    .get();
  if (snap.empty) return null;

  const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));

  if (toPhone) {
    const cleanTo = (toPhone || "").replace("whatsapp:", "").replace(/\D/g, "");

    // 1. Check assigned_numbers
    const assignedMatches = docs.filter((d) => {
      if (isAgencyDefaultKey(d.sub_account_id)) return false;
      const assigned = d.assigned_numbers || [];
      return assigned.some((n) => (n || "").replace(/\D/g, "") === cleanTo);
    });

    if (assignedMatches.length === 1) return assignedMatches[0];

    if (assignedMatches.length > 1) {
      // Multiple sub-accounts match this assigned number. Disambiguate using sender (fromPhone):
      if (fromPhone) {
        const cleanFrom = (fromPhone || "").replace("whatsapp:", "").replace(/\D/g, "");
        for (const candidate of assignedMatches) {
          const accId = candidate.sub_account_id;
          if (!accId) continue;
          try {
            // Check if this sub-account has a contact with fromPhone
            const cSnap = await db.collection("Contact").where("sub_account_id", "==", accId).get();
            const hasContact = cSnap.docs.some((d) => {
              const p = (d.data().phone || "").replace(/\D/g, "");
              return p && cleanFrom && (p.includes(cleanFrom) || cleanFrom.includes(p));
            });
            if (hasContact) return candidate;

            // Check if this sub-account sent recent outbound activity to fromPhone
            const aSnap = await db.collection("Activity")
              .where("sub_account_id", "==", accId)
              .where("direction", "==", "outbound")
              .limit(10)
              .get();
            const hasOutbound = aSnap.docs.some((d) => {
              const num = (d.data().to_number || "").replace(/\D/g, "");
              return num && cleanFrom && (num.includes(cleanFrom) || cleanFrom.includes(num));
            });
            if (hasOutbound) return candidate;
          } catch (e) {
            console.warn(`[getTwilioCredDocForInbound] Error checking candidate ${accId}:`, e.message);
          }
        }
      }
      // If no disambiguation succeeded, pick the most recently updated credential doc
      assignedMatches.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      return assignedMatches[0];
    }

    // 2. Check default_number or whatsapp_number
    const defaultMatches = docs.filter((d) => {
      if (isAgencyDefaultKey(d.sub_account_id)) return false;
      const defNum = (d.default_number || "").replace(/\D/g, "");
      const waNum = (d.whatsapp_number || "").replace(/\D/g, "");
      return (defNum && defNum === cleanTo) || (waNum && waNum === cleanTo);
    });
    if (defaultMatches.length === 1) return defaultMatches[0];
    if (defaultMatches.length > 1) {
      defaultMatches.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      return defaultMatches[0];
    }

    // 3. Check cached phone_numbers list
    const cachedMatches = docs.filter((d) => {
      if (isAgencyDefaultKey(d.sub_account_id)) return false;
      const list = d.phone_numbers || [];
      return list.some((n) => ((n.phone_number || n.phoneNumber || "").replace(/\D/g, "") === cleanTo));
    });
    if (cachedMatches.length > 0) {
      cachedMatches.sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
      return cachedMatches[0];
    }
  }

  // 4. Non-agency_default doc fallback
  const subDoc = docs.find((d) => d.sub_account_id && !isAgencyDefaultKey(d.sub_account_id));
  if (subDoc) return subDoc;

  // 5. Fallback to first doc
  return docs[0];
}

/** Merge-updates only the fields provided; never overwrites a secret with an empty value. */
async function upsertTwilioCredDoc(accountId, accountName, fields, agencyId = null) {
  const existing = await getTwilioCredDocExact(accountId);
  const patch = { updated_at: new Date().toISOString() };
  if (agencyId && (!existing || !existing.agency_id)) {
    patch.agency_id = agencyId;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && value !== "") patch[key] = value;
  }

  if (existing) {
    await db.collection(TWILIO_COLLECTION).doc(existing.id).set(patch, { merge: true });
    return { id: existing.id, ...existing, ...patch };
  }

  const data = {
    sub_account_id: accountId,
    sub_account_name: accountName || accountId,
    status: "active",
    ...(agencyId ? { agency_id: agencyId } : {}),
    ...patch,
  };
  const ref = await db.collection(TWILIO_COLLECTION).add(data);
  return { id: ref.id, ...data };
}

async function patchTwilioCredDoc(docId, patch) {
  await db
    .collection(TWILIO_COLLECTION)
    .doc(docId)
    .set({ ...patch, updated_at: new Date().toISOString() }, { merge: true });
}

async function deleteTwilioCredDoc(docId) {
  await db.collection(TWILIO_COLLECTION).doc(docId).delete();
}

// ---- Email accounts (AWS SES / SendGrid), same per-sub-account / agency-default pattern ----

async function getEmailSettingsExact(accountId) {
  const snap = await db
    .collection(EMAIL_COLLECTION)
    .where("sub_account_id", "==", accountId)
    .limit(1)
    .get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

/** The record a sub-account inherits from: its agency's default, else the unowned legacy platform default. */
async function getInheritedEmailSettings(accountId) {
  const agencyId = await agencyIdOfSubAccount(accountId);
  if (agencyId) {
    const scoped = await getEmailSettingsExact(agencyDefaultKey(agencyId));
    if (scoped) return scoped;
  }
  const legacy = await getEmailSettingsExact(AGENCY_DEFAULT);
  if (legacy && (!legacy.agency_id || legacy.agency_id === agencyId)) return legacy;
  return null;
}

async function getEmailSettingsDoc(accountId) {
  if (accountId && isAgencyDefaultKey(accountId)) {
    return getEmailSettingsExact(accountId);
  }
  if (accountId) {
    const own = await getEmailSettingsExact(accountId);
    // A sub-account that only set its own sender name / address keeps sending with the inherited
    // (agency-level) SendGrid key. The key is read live, never copied, so rotating it at the agency applies.
    if (own && !own.api_key) {
      const inherited = await getInheritedEmailSettings(accountId);
      // api_key_source / api_key_agency_id: whose SendGrid account the key is (billing/whoPays.js emailAccountOf).
      return inherited?.api_key
        ? { ...own, api_key: inherited.api_key, api_key_inherited: true, api_key_source: inherited.sub_account_id || null, api_key_agency_id: inherited.agency_id || null }
        : own;
    }
    if (own) return own;
    return getInheritedEmailSettings(accountId);
  }
  return getEmailSettingsExact(AGENCY_DEFAULT);
}

/** The PLATFORM's own record: the "agency_default" one no agency owns. */
async function getPlatformEmailRecord() {
  const snap = await db.collection(EMAIL_COLLECTION).where("sub_account_id", "==", AGENCY_DEFAULT).limit(5).get();
  const doc = snap.docs.find((d) => !d.data().agency_id);
  return doc ? { id: doc.id, ...doc.data() } : null;
}

/**
 * The records an email of this workspace can use, each exactly as stored (nothing inherited into another):
 * { own, agency, platform }. accountId null: only the platform's; an "agency_default:<id>" key: own = that record.
 */
async function loadEmailRecords(accountId, { agencyId = null } = {}) {
  if (!accountId || accountId === AGENCY_DEFAULT) return { own: null, agency: null, platform: await getPlatformEmailRecord() };
  if (isAgencyDefaultKey(accountId)) return { own: await getEmailSettingsExact(accountId), agency: null, platform: null };
  const [own, scoped] = await Promise.all([getEmailSettingsExact(accountId), agencyId ? getEmailSettingsExact(agencyDefaultKey(agencyId)) : null]);
  if (scoped || !agencyId) return { own, agency: scoped, platform: null };
  // Older data: the agency's record saved under the bare key.
  const legacy = await getEmailSettingsExact(AGENCY_DEFAULT);
  return { own, agency: legacy?.agency_id === agencyId ? legacy : null, platform: null };
}

/** The platform's record, created on first save. `patch` values of undefined are left alone. `touch: false`: not an edit by a person. */
async function savePlatformEmailRecord(patch, { touch = true } = {}) {
  const existing = await getPlatformEmailRecord();
  const data = { ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), ...(touch ? { updated_at: new Date().toISOString() } : {}) };
  if (existing) await db.collection(EMAIL_COLLECTION).doc(existing.id).update(data);
  else await db.collection(EMAIL_COLLECTION).add({ sub_account_id: AGENCY_DEFAULT, ...data });
  return getPlatformEmailRecord();
}

/** Fields that may be emptied; every other blank value means "keep what is saved". */
const CLEARABLE_EMAIL_FIELDS = new Set(["reply_to", "from_email", "sender_name"]);

async function upsertEmailSettingsDoc(accountId, fields, agencyId = null) {
  const existing = await getEmailSettingsDoc(accountId);
  const patch = { updated_at: new Date().toISOString() };
  if (agencyId && (!existing || existing.sub_account_id !== accountId || !existing.agency_id)) {
    patch.agency_id = agencyId;
  }
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== null && (value !== "" || CLEARABLE_EMAIL_FIELDS.has(key))) patch[key] = value;
  }

  // Merge nested ses config if both existing and patch have it
  // (the workspace's own one: an inherited record's keys are never copied into it).
  if (existing?.ses && existing.sub_account_id === accountId && patch.ses && typeof patch.ses === "object") {
    patch.ses = { ...existing.ses, ...patch.ses };
  }

  if (existing && existing.sub_account_id === accountId) {
    await db.collection(EMAIL_COLLECTION).doc(existing.id).set(patch, { merge: true });
    // existing.api_key may be the inherited one (see getEmailSettingsDoc); it is returned, never written here.
    return { id: existing.id, ...existing, ...patch, ...(patch.api_key ? { api_key_inherited: false } : {}) };
  }

  // First save for a sub-account that was inheriting the agency's settings (e.g. only the sender name was
  // changed): the new record has no key of its own, so report the inherited key it keeps sending with.
  const defaultProvider = process.env.DEFAULT_EMAIL_PROVIDER || (patch.api_key ? "sendgrid" : "ses");
  const data = { sub_account_id: accountId, provider: patch.provider || defaultProvider, ...patch };
  const ref = await db.collection(EMAIL_COLLECTION).add(data);
  if (!data.api_key && existing?.api_key) {
    return { id: ref.id, ...data, api_key: existing.api_key, api_key_inherited: true };
  }
  return { id: ref.id, ...data };
}

module.exports = {
  AGENCY_DEFAULT,
  agencyIdOfSubAccount,
  agencyIdForKey,
  getTwilioCredDoc,
  getTwilioCredDocExact,
  getTwilioCredDocByAccountSid,
  getTwilioCredDocForInbound,
  listTwilioCredDocs,
  upsertTwilioCredDoc,
  patchTwilioCredDoc,
  deleteTwilioCredDoc,
  getEmailSettingsDoc,
  upsertEmailSettingsDoc,
  getEmailSettingsExact,
  getPlatformEmailRecord,
  savePlatformEmailRecord,
  loadEmailRecords,
};
