const { onCall, HttpsError } = require("firebase-functions/v2/https");
const twilio = require("twilio");
const { requireAccountAccess, requireSubAccountAdmin, isAgencyDefaultKey } = require("./lib/guard");
const { getTwilioCredDocExact, patchTwilioCredDoc, listTwilioCredDocs, agencyIdForKey } = require("./lib/credentialsStore");
const { numberWebhooks, repairNumberWebhooks, repairVoiceApp } = require("./lib/twilioWebhooks");

// Bumped when the dialer's TwiML App address changes: each Twilio record re-checks its app once after that.
const VOICE_APP_CHECK = 2;

function twilioClientFor(cred) {
  if (!cred?.account_sid) return null;
  if (cred.api_key_sid && cred.api_secret) {
    return twilio(cred.api_key_sid.trim(), cred.api_secret.trim(), {
      accountSid: cred.account_sid.trim(),
      timeout: 15000,
    });
  }
  if (cred.auth_token) {
    return twilio(cred.account_sid.trim(), cred.auth_token.trim(), { timeout: 15000 });
  }
  return null;
}

function friendlyTwilioAuthError(err) {
  const status = err.status || err.code;
  if (status === 401 || err.code === 20003 || (err.message && /authenticat/i.test(err.message))) {
    return (
      "Twilio authentication failed (Error 20003). Check: 1) you copied the current Auth Token from " +
      "console.twilio.com, 2) it's the primary Auth Token (not an API Key secret), 3) the account isn't suspended."
    );
  }
  if (status === 404) {
    return "Twilio account not found. Verify you copied the full Account SID.";
  }
  if (err.message && /ENOTFOUND|ETIMEDOUT|ECONNREFUSED/i.test(err.message)) {
    return "Could not reach the Twilio API. Check your internet connection and try again.";
  }
  return err.message || "Could not connect to Twilio with these credentials.";
}

/** Validates SID/token by listing numbers, without saving anything. */
const validateTwilioCredentials = onCall(async (request) => {
  // Testing credentials is part of saving them: the same people only (agency owner / platform admin for "validate"
  // and agency-level keys, the sub-account's admins for a sub-account). No "any signed-in user" fallback - it made
  // this a free Twilio credential checker for everyone.
  await requireTwilioAdmin(request, request.data?.accountId || "validate");
  const { account_sid, auth_token, api_key_sid, api_secret } = request.data || {};
  if (!account_sid?.trim()) throw new HttpsError("invalid-argument", "Account SID is required.");
  if (!auth_token?.trim() && (!api_key_sid?.trim() || !api_secret?.trim())) {
    throw new HttpsError("invalid-argument", "Auth Token (or API Key SID + Secret) is required.");
  }

  try {
    const client =
      api_key_sid?.trim() && api_secret?.trim()
        ? twilio(api_key_sid.trim(), api_secret.trim(), { accountSid: account_sid.trim(), timeout: 15000 })
        : twilio(account_sid.trim(), auth_token.trim(), { timeout: 15000 });

    const numbers = await client.incomingPhoneNumbers.list({ limit: 100 });
    return {
      valid: true,
      numbers: numbers.map((n) => ({
        sid: n.sid,
        phone_number: n.phoneNumber,
        friendly_name: n.friendlyName || n.phoneNumber,
      })),
    };
  } catch (err) {
    console.error("Twilio validate error:", err.status, err.code, err.message);
    throw new HttpsError("failed-precondition", friendlyTwilioAuthError(err));
  }
});

/** Live-syncs numbers from Twilio for an already-configured account. */
const getTwilioNumbers = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const cred = await getTwilioCredDocExact(accountId);
  if (!cred) return { all: [], assigned: [], available: [], defaultNumber: null };

  const client = twilioClientFor(cred);
  let all = (cred.phone_numbers || []).map((n) => ({
    sid: n.sid,
    phone_number: n.phone_number || n.phoneNumber,
    friendly_name: n.friendly_name || n.friendlyName || n.phone_number,
  }));

  // Whether each of the sub-account's numbers sends its texts to the CRM: "ok" | "repaired" (just re-pointed) |
  // "elsewhere" (another system's address: replies don't show here) | "unknown" (Twilio not reachable).
  const receiving = {};
  if (client) {
    try {
      const live = await client.incomingPhoneNumbers.list({ limit: 200 });
      all = live.map((n) => ({
        sid: n.sid,
        phone_number: n.phoneNumber,
        friendly_name: n.friendlyName || n.phoneNumber,
      }));
      await patchTwilioCredDoc(cred.id, { phone_numbers: all });
      const repaired = await repairWebhooks(client, cred, live);
      const want = numberWebhooks().smsUrl;
      for (const n of live) {
        receiving[n.phoneNumber] = repaired.includes(n.phoneNumber) ? "repaired" : String(n.smsUrl || "").trim() === want ? "ok" : "elsewhere";
      }
    } catch {
      // Twilio unreachable or creds invalid - fall back to the cache above.
    }
  }

  const assigned = cred.assigned_numbers || [];
  const defaultNumber = cred.default_number || assigned[0] || null;
  const sortedAssigned = defaultNumber && assigned.includes(defaultNumber)
    ? [defaultNumber, ...assigned.filter((n) => n !== defaultNumber)]
    : assigned;
  const available = all.filter((n) => !sortedAssigned.includes(n.phone_number));
  const receivingAssigned = Object.fromEntries(sortedAssigned.map((n) => [n, receiving[n] || "unknown"]));
  return { all, assigned: sortedAssigned, available, defaultNumber, receiving: receivingAssigned };
});

async function configureTwilioNumber(client, phoneNumber) {
  if (!client || !phoneNumber) return;
  try {
    const list = await client.incomingPhoneNumbers.list({ phoneNumber, limit: 1 });
    if (list && list.length > 0) {
      await client.incomingPhoneNumbers(list[0].sid).update(numberWebhooks());
      console.log(`[configureTwilioNumber] Successfully configured webhooks for ${phoneNumber} (${list[0].sid})`);
    }
  } catch (err) {
    console.warn(`[configureTwilioNumber] Warning: Could not configure ${phoneNumber} on Twilio:`, err.message);
  }
}

/**
 * This sub-account's numbers (and its dialer's TwiML App, once per VOICE_APP_CHECK) point at the CRM's real webhook
 * addresses: numbers set up while the setup callables built the address from their own region pointed at a function that
 * does not exist, so their replies and calls were lost. Runs whenever the numbers are loaded (Conversations, a contact,
 * the dialer, Settings), and every hour for every Twilio account (sms/inboundHealth.js). Never throws.
 * Returns the numbers it re-pointed.
 */
async function repairWebhooks(client, cred, live) {
  let repaired = [];
  try {
    repaired = (await repairNumberWebhooks(client, live, [cred.default_number, ...(cred.assigned_numbers || [])])).repaired;
    if (cred.twiml_app_sid && cred.voice_app_checked !== VOICE_APP_CHECK && await repairVoiceApp(client, cred.twiml_app_sid)) {
      await patchTwilioCredDoc(cred.id, { voice_app_checked: VOICE_APP_CHECK });
    }
  } catch (err) {
    console.warn("[getTwilioNumbers] Webhook check failed:", err?.message);
  }
  return repaired;
}

/**
 * Changing which numbers a sub-account uses is an account setting: sub-account admins (and the
 * agency owner / platform admin, whom requireSubAccountAdmin also admits) only. Agency-level keys are
 * already restricted to the agency owner by requireAccountAccess.
 */
async function requireTwilioAdmin(request, rawAccountId) {
  const accountId = await requireAccountAccess(request, rawAccountId);
  if (!isAgencyDefaultKey(accountId) && accountId !== "validate") {
    await requireSubAccountAdmin(request, accountId);
  }
  return accountId;
}

async function requireExistingCred(accountId) {
  const cred = await getTwilioCredDocExact(accountId);
  if (!cred) throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
  return cred;
}

/**
 * The number as it is in the Twilio account these credentials open, or a failed-precondition: a number is only ever
 * assigned (and taken from other sub-accounts) when that account really holds it.
 */
async function requireOwnedNumber(cred, phoneNumber) {
  const client = twilioClientFor(cred);
  if (!client) throw new HttpsError("failed-precondition", "Twilio is not configured for this account.");
  let found;
  try {
    found = await client.incomingPhoneNumbers.list({ phoneNumber, limit: 1 });
  } catch (err) {
    throw new HttpsError("failed-precondition", friendlyTwilioAuthError(err));
  }
  const digits = (v) => String(v || "").replace(/\D/g, "");
  if (!found?.length || digits(found[0].phoneNumber) !== digits(phoneNumber)) {
    throw new HttpsError("failed-precondition", `${phoneNumber} is not a number of this sub-account's Twilio account.`);
  }
  return client;
}

/** Agency of a credentials doc: stamped on it, else the agency of its key (sub-account / agency default). */
async function credAgencyId(cred) {
  return cred.agency_id || (await agencyIdForKey(cred.sub_account_id)) || null;
}

const assignTwilioNumber = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const phoneNumber = request.data?.phoneNumber;
  if (!phoneNumber) throw new HttpsError("invalid-argument", "phoneNumber is required.");

  const cred = await requireExistingCred(accountId);
  const client = await requireOwnedNumber(cred, phoneNumber);

  // Exclusivity: unassign this number from the agency's other sub-accounts sharing this Twilio account. Never across
  // agencies: someone else's agency is not ours to change, whatever SID its records carry.
  try {
    const agencyId = await credAgencyId(cred);
    const allCreds = agencyId ? await listTwilioCredDocs() : [];
    for (const other of allCreds) {
      const sharesTwilioAccount = Boolean(cred.account_sid && other.account_sid === cred.account_sid);
      if (other.id !== cred.id && sharesTwilioAccount && (other.assigned_numbers || []).includes(phoneNumber)
        && (await credAgencyId(other)) === agencyId) {
        const remaining = (other.assigned_numbers || []).filter((n) => n !== phoneNumber);
        const patch = { assigned_numbers: remaining };
        if (other.default_number === phoneNumber) {
          patch.default_number = remaining[0] || "";
        }
        await patchTwilioCredDoc(other.id, patch);
        console.log(`[assignTwilioNumber] Removed ${phoneNumber} from other sub_account ${other.sub_account_id}`);
      }
    }
  } catch (err) {
    console.warn("[assignTwilioNumber] Error checking other sub-accounts:", err.message);
  }

  const assigned = cred.assigned_numbers || [];
  if (!assigned.includes(phoneNumber)) {
    await patchTwilioCredDoc(cred.id, { assigned_numbers: [...assigned, phoneNumber] });
  }

  // Auto-configure Twilio incoming webhook so SMS & calls reach Nirantar CRM
  await configureTwilioNumber(client, phoneNumber);

  return { success: true };
});

const unassignTwilioNumber = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const phoneNumber = request.data?.phoneNumber;
  if (!phoneNumber) throw new HttpsError("invalid-argument", "phoneNumber is required.");

  const cred = await requireExistingCred(accountId);
  const assigned = (cred.assigned_numbers || []).filter((n) => n !== phoneNumber);
  const patch = { assigned_numbers: assigned };
  if (cred.default_number === phoneNumber) patch.default_number = assigned[0] || "";
  await patchTwilioCredDoc(cred.id, patch);
  return { success: true };
});

const setDefaultTwilioNumber = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const phoneNumber = request.data?.phoneNumber;
  if (!phoneNumber) throw new HttpsError("invalid-argument", "phoneNumber is required.");

  const cred = await requireExistingCred(accountId);
  const assigned = Array.isArray(cred.assigned_numbers) ? cred.assigned_numbers : [];
  // Making a number the default also assigns it: the same ownership check as assignTwilioNumber.
  if (!assigned.includes(phoneNumber)) await requireOwnedNumber(cred, phoneNumber);
  const otherAssigned = assigned.filter((n) => n !== phoneNumber);
  const patch = {
    default_number: phoneNumber,
    assigned_numbers: [phoneNumber, ...otherAssigned],
  };
  await patchTwilioCredDoc(cred.id, patch);
  // A number that was not assigned before is set up like assignTwilioNumber does, so its replies reach the CRM.
  if (!assigned.includes(phoneNumber)) await configureTwilioNumber(twilioClientFor(cred), phoneNumber);
  return { success: true };
});

const syncTwilioNumberWebhooks = onCall(async (request) => {
  const accountId = await requireTwilioAdmin(request, request.data?.accountId);
  const cred = await requireExistingCred(accountId);
  const client = twilioClientFor(cred);
  if (!client) throw new HttpsError("failed-precondition", "Twilio client not available.");

  const live = await client.incomingPhoneNumbers.list({ limit: 100 });
  const configured = [];
  for (const n of live) {
    await configureTwilioNumber(client, n.phoneNumber);
    configured.push(n.phoneNumber);
  }
  return { success: true, count: configured.length, numbers: configured };
});

module.exports = {
  twilioClientFor,
  validateTwilioCredentials,
  getTwilioNumbers,
  assignTwilioNumber,
  unassignTwilioNumber,
  setDefaultTwilioNumber,
  syncTwilioNumberWebhooks,
};
