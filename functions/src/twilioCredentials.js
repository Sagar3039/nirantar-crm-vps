const { onCall, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { db } = require("./lib/admin");
const {
  requireAccountAccess,
  requireSubAccountAdmin,
  isAgencyDefaultKey,
  requireAdmin,
  isPlatformAdmin,
  agencyDefaultKey,
  requireString,
  assignedSubaccountsOf,
} = require("./lib/guard");
const { maskSecret } = require("./lib/mask");
const { functionsOrigin } = require("./lib/appUrls");
const {
  agencyIdForKey,
  getTwilioCredDocExact,
  listTwilioCredDocs,
  upsertTwilioCredDoc,
  patchTwilioCredDoc,
  deleteTwilioCredDoc,
} = require("./lib/credentialsStore");

/**
 * Auto-provisions the browser-calling resources the Twilio Voice SDK
 * requires (an API Key + a TwiML App) using nothing but the master
 * Account SID + Auth Token. This mirrors what GoHighLevel does behind
 * the scenes for LC Phone: the user only ever pastes two values from
 * their Twilio console, never an SK.../AP... SID.
 *
 * The API Secret is only ever returned once by Twilio at creation time,
 * so it must be captured and stored right here.
 */
async function autoProvisionVoice(accountSid, authToken) {
  const client = twilio(accountSid, authToken, { timeout: 15000 });

  const region = process.env.FUNCTION_REGION || "us-central1";
  const voiceUrl = `${functionsOrigin(region)}/voiceOutbound`;
  console.log(`[autoProvisionVoice] Configuring TwiML App Voice URL: ${voiceUrl}`);

  const key = await client.newKeys.create({ friendlyName: "Nirantar CRM - Browser Dialer" });
  const app = await client.applications.create({
    friendlyName: "Nirantar CRM - Browser Dialer",
    voiceUrl,
    voiceMethod: "POST",
  });

  return { api_key_sid: key.sid, api_secret: key.secret, twiml_app_sid: app.sid };
}

/** Fetches the Twilio account with these credentials; throws failed-precondition unless they open exactly `sid`. */
async function verifyTwilioAccount(sid, token) {
  let account;
  try {
    account = await twilio(sid, token, { timeout: 15000 }).api.v2010.accounts(sid).fetch();
  } catch (err) {
    console.warn("[saveTwilioCredentials] Twilio refused the credentials:", err?.status, err?.code, err?.message);
    const status = err?.status || err?.code;
    const reason = status === 401 || status === 20003 || status === 404 || status === 20404
      ? "Twilio did not accept this Account SID and Auth Token. Copy both again from console.twilio.com."
      : "Could not reach Twilio to check these credentials. Try again in a moment.";
    throw new HttpsError("failed-precondition", reason);
  }
  if (account?.sid !== sid) {
    throw new HttpsError("failed-precondition", "This Auth Token does not belong to that Twilio Account SID.");
  }
  return account;
}

function toStatus(cred) {
  if (!cred) {
    return {
      connected: false,
      account_sid_masked: null,
      voice_configured: false,
      whatsapp_configured: false,
      default_number: null,
      default_country_code: "91",
      assigned_numbers: [],
      cached_numbers: [],
    };
  }
  return {
    connected: Boolean(cred.account_sid && cred.auth_token),
    account_sid_masked: maskSecret(cred.account_sid),
    voice_configured: Boolean(cred.twiml_app_sid && cred.api_key_sid && cred.api_secret),
    whatsapp_configured: Boolean(cred.whatsapp_number),
    default_number: cred.default_number || cred.assigned_numbers?.[0] || null,
    default_country_code: cred.default_country_code || "91",
    assigned_numbers: cred.assigned_numbers || [],
    cached_numbers: cred.phone_numbers || [],
  };
}

/**
 * Twilio credentials are account settings: sub-account admins (and the agency owner / platform admin,
 * whom requireSubAccountAdmin also admits) only. Agency-level keys are already restricted to the agency
 * owner by requireAccountAccess.
 */
async function requireTwilioAdmin(request, rawAccountId) {
  const accountId = await requireAccountAccess(request, rawAccountId);
  if (!isAgencyDefaultKey(accountId) && accountId !== "validate") {
    await requireSubAccountAdmin(request, accountId);
  }
  return accountId;
}

/** Masked status for one account - safe to send to the client. */
const getTwilioStatus = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const cred = await getTwilioCredDocExact(accountId);
  return toStatus(cred);
});

/**
 * Agency-admin view: masked status for every sub-account at once.
 * Agency owners only ever see their own agency's sub-accounts plus their own
 * agency default (returned under the plain "agency_default" key the UI uses).
 * Records with no owner information are hidden from agency owners.
 */
const listTwilioStatuses = onCall(async (request) => {
  const caller = await requireAdmin(request);
  const docs = await listTwilioCredDocs();
  const platformAdmin = isPlatformAdmin(caller.profile);

  let allowedAccountIds = null;
  const callerAgencyId = request.data?.agencyId || caller.profile?.agency_id || null;
  if (!platformAdmin) {
    if (!callerAgencyId) return { bySubAccount: {} };
    const subSnap = await db.collection("SubAccount").where("agency_id", "==", callerAgencyId).get();
    allowedAccountIds = new Set(subSnap.docs.map((d) => d.id));
    allowedAccountIds.add(agencyDefaultKey(callerAgencyId));
    // Also include any sub-accounts assigned to this caller
    for (const id of assignedSubaccountsOf(caller.profile)) {
      allowedAccountIds.add(id);
    }
    // Also include any sub-accounts owned by this caller
    if (caller.uid) {
      try {
        const ownedSnap = await db.collection("SubAccount").where("owner_uid", "==", caller.uid).get();
        ownedSnap.docs.forEach((d) => allowedAccountIds.add(d.id));
      } catch (e) {
        // Index may not exist, safe to ignore
      }
    }
  }

  const bySubAccount = {};
  for (const cred of docs) {
    const key = cred.sub_account_id;
    if (!key) continue;
    if (allowedAccountIds && !allowedAccountIds.has(key)) continue;
    // Present the agency's own default under the UI's well-known key.
    const isAgencyDef =
      key === "agency_default" ||
      (callerAgencyId && key === agencyDefaultKey(callerAgencyId));
    const outKey = isAgencyDef ? "agency_default" : key;
    bySubAccount[outKey] = toStatus(cred);
    if (isAgencyDef && key !== "agency_default") {
      bySubAccount[key] = toStatus(cred);
    }
  }
  return { bySubAccount };
});

/**
 * Creates or updates Twilio credentials for a sub-account (or the agency
 * default). Fields left blank keep their previously saved value.
 */
const saveTwilioCredentials = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const {
    accountName,
    account_sid,
    auth_token,
    twiml_app_sid,
    api_key_sid,
    api_secret,
    whatsapp_number,
    default_number,
    phone_numbers,
  } = request.data || {};

  const existing = await getTwilioCredDocExact(accountId);
  const sid = account_sid?.trim() || existing?.account_sid;
  const token = auth_token?.trim() || existing?.auth_token;
  if (!sid || !token) {
    throw new HttpsError("invalid-argument", "Account SID and Auth Token are required.");
  }
  // Inbound webhooks and number assignment trust account_sid, so only a SID whose token really opens that Twilio
  // account may be stored (a bare SID let anyone claim another tenant's Twilio account).
  if (sid !== existing?.account_sid || token !== existing?.auth_token) {
    await verifyTwilioAccount(sid, token);
  }

  // If the user pasted in their own API Key / TwiML App (the "advanced"
  // path, for people with an existing Twilio voice setup), respect that
  // and skip auto-provisioning entirely.
  const manualVoiceFields = Boolean(twiml_app_sid?.trim() || api_key_sid?.trim() || api_secret?.trim());
  let voiceFields = {
    twiml_app_sid: twiml_app_sid?.trim(),
    api_key_sid: api_key_sid?.trim(),
    api_secret: api_secret?.trim(),
  };
  let warning = null;

  const forceReprovision = Boolean(request.data?.forceReprovisionVoice);
  const alreadyVoiceConfigured = Boolean(existing?.twiml_app_sid && existing?.api_key_sid && existing?.api_secret);
  const credsChanged =
    Boolean(account_sid?.trim() && account_sid.trim() !== existing?.account_sid) ||
    Boolean(auth_token?.trim() && auth_token.trim() !== existing?.auth_token);

  if (!manualVoiceFields && (!alreadyVoiceConfigured || credsChanged || forceReprovision)) {
    try {
      voiceFields = await autoProvisionVoice(sid, token);
    } catch (err) {
      console.error("Twilio voice auto-provisioning failed:", err.status, err.code, err.message);
      const isSuspended = err?.code === 20003 || /not active|suspended/i.test(err?.message || "");
      warning = isSuspended
        ? `Saved credentials, but Twilio account (${sid}) is suspended or inactive on Twilio. Please check console.twilio.com.`
        : `Saved credentials, but couldn't automatically set up browser calling (${err.message || "unknown Twilio error"}).`;
      if (!forceReprovision) {
        voiceFields = {}; // don't clobber any existing voice config unless explicitly forced
      }
    }
  }

  const defNum = default_number?.trim() || existing?.default_number || null;
  const assignedNums = Array.isArray(existing?.assigned_numbers) ? [...existing.assigned_numbers] : [];
  if (defNum && !assignedNums.includes(defNum)) {
    assignedNums.push(defNum);
  }

  let verifyServiceSid = existing?.verify_service_sid || null;
  if (!verifyServiceSid && sid && token) {
    try {
      const client = twilio(sid, token, { timeout: 15000 });
      const services = await client.verify.v2.services.list({ limit: 10 });
      let service = services.find((s) => s.friendlyName === "Nirantar CRM" || s.friendlyName === "Nirantar") || services[0];
      if (!service) {
        service = await client.verify.v2.services.create({
          friendlyName: "Nirantar CRM",
          codeLength: 6,
        });
      }
      verifyServiceSid = service.sid;
    } catch (vErr) {
      console.warn("Twilio Verify auto-provisioning note:", vErr.message);
    }
  }

  const saved = await upsertTwilioCredDoc(
    accountId,
    accountName,
    {
      account_sid: account_sid?.trim(),
      auth_token: auth_token?.trim(),
      ...voiceFields,
      ...(verifyServiceSid ? { verify_service_sid: verifyServiceSid } : {}),
      whatsapp_number: whatsapp_number?.trim(),
      ...(defNum ? { default_number: defNum } : {}),
      ...(assignedNums.length > 0 ? { assigned_numbers: assignedNums } : {}),
      ...(Array.isArray(phone_numbers) && phone_numbers.length > 0 ? { phone_numbers } : {}),
    },
    await agencyIdForKey(accountId)
  );
  // Audit log (Settings > Audit Logs > Integrations). Never the credentials themselves.
  await require("./audit/events").integrationChanged({
    accountId, actor: request.auth, action: existing ? "integration.updated" : "integration.connected", name: "Twilio",
    summary: `Twilio ${existing ? "settings saved" : "connected"} (account ${String(sid).slice(0, 6)}…)`, request,
  });

  return { ...toStatus(saved), warning };
});

/**
 * Explicitly regenerates / reprovisions WebRTC API Key, Secret, and TwiML App
 * directly from Twilio using the stored Account SID and Auth Token.
 */
const reprovisionTwilioVoice = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const existing = await getTwilioCredDocExact(accountId);
  if (!existing?.account_sid || !existing?.auth_token) {
    throw new HttpsError("failed-precondition", "Twilio Account SID and Auth Token are required. Please save credentials first.");
  }

  try {
    const voiceFields = await autoProvisionVoice(existing.account_sid.trim(), existing.auth_token.trim());
    const saved = await upsertTwilioCredDoc(accountId, existing.sub_account_name || accountId, voiceFields);
    return { success: true, ...toStatus(saved) };
  } catch (err) {
    console.error("Manual voice reprovisioning failed:", err);
    const msg = err?.message || "Unknown error";
    if (err?.code === 20003 || /not active|suspended/i.test(msg)) {
      throw new HttpsError(
        "failed-precondition",
        `Twilio account ${existing.account_sid} is currently suspended or inactive on Twilio (status 4). Please log in to console.twilio.com to activate your account.`
      );
    }
    throw new HttpsError("failed-precondition", `Could not re-provision Twilio Voice: ${msg}`);
  }
});

const deleteTwilioCredentials = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const existing = await getTwilioCredDocExact(accountId);
  if (existing) {
    await deleteTwilioCredDoc(existing.id);
    await require("./audit/events").integrationChanged({ accountId, actor: request.auth, action: "integration.disconnected", name: "Twilio", summary: "Twilio disconnected", request });
  }
  return { success: true };
});

const setDefaultCountryCode = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const countryCode = requireString(request.data?.countryCode, "countryCode");
  const existing = await getTwilioCredDocExact(accountId);
  if (!existing) throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
  await patchTwilioCredDoc(existing.id, { default_country_code: countryCode });
  return toStatus({ ...existing, default_country_code: countryCode });
});

module.exports = {
  getTwilioStatus,
  listTwilioStatuses,
  saveTwilioCredentials,
  reprovisionTwilioVoice,
  deleteTwilioCredentials,
  setDefaultCountryCode,
};
