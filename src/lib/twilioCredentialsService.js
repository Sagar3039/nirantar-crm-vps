import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { callConversations, usesPostgresConversations } from "@/lib/conversationsApi";

/**
 * Every Twilio settings screen used to define its own copy of
 * _getDocs/_addDoc/_updateDoc/_deleteDoc and talk to the TwilioCredentials
 * Firestore collection directly - which is also how raw Account SIDs and
 * Auth Tokens ended up loaded into the browser in five different places.
 * This module is the one place that talks to Twilio settings now; every
 * settings screen calls these functions instead of Firestore.
 *
 * A sub-account served from PostgreSQL (the live backend switch) goes to the VPS API (server/src/phone/routes.js,
 * routed by conversationsApiModel.phoneCallableRoute); every other one keeps the Firebase callables. The functions
 * marked "VPS only" have no Firebase counterpart: the page shows them only when usesPostgresPhone(accountId).
 */

const call = async (name, payload) => (await callConversations(name, payload)).data;

export const usesPostgresPhone = (accountId) => usesPostgresConversations(accountId);

/** Masked status for one account: connected state, masked SID, numbers, etc. Never includes secrets. */
export async function getTwilioStatus(accountId) {
  return call("getTwilioStatus", { accountId });
}

/** Agency-admin only: masked status for every sub-account at once. */
export async function listTwilioStatuses(params = {}) {
  const res = await httpsCallable(functions, "listTwilioStatuses")(params || {});
  return res?.data?.bySubAccount || {};
}

/**
 * Validates an Account SID / Auth Token pair against the live Twilio API
 * before anything is saved - used by "Fetch Numbers" during setup.
 */
export async function validateTwilioCredentials({ accountId, account_sid, auth_token, api_key_sid, api_secret }) {
  return call("validateTwilioCredentials", { accountId, account_sid, auth_token, api_key_sid, api_secret });
}

/**
 * Creates or updates Twilio credentials for an account. Any field left
 * blank keeps its previously saved value server-side - the form never
 * needs to know the existing secret to update just, say, the phone number.
 */
export async function saveTwilioCredentials({
  accountId,
  accountName,
  account_sid,
  auth_token,
  twiml_app_sid,
  api_key_sid,
  api_secret,
  forceReprovisionVoice,
  whatsapp_number,
  default_number,
  phone_numbers,
}) {
  return call("saveTwilioCredentials", {
    accountId,
    accountName,
    account_sid,
    auth_token,
    twiml_app_sid,
    api_key_sid,
    api_secret,
    forceReprovisionVoice,
    whatsapp_number,
    default_number,
    phone_numbers,
  });
}

export async function reprovisionTwilioVoice(accountId) {
  return call("reprovisionTwilioVoice", { accountId });
}

export async function deleteTwilioCredentials(accountId) {
  return call("deleteTwilioCredentials", { accountId });
}

/** Live numbers of the Twilio account + whether each assigned one reaches the CRM (`receiving`). */
export async function getTwilioNumbers(accountId) {
  return call("getTwilioNumbers", { accountId });
}

export async function assignTwilioNumber(accountId, phoneNumber) {
  return call("assignTwilioNumber", { accountId, phoneNumber });
}

export async function unassignTwilioNumber(accountId, phoneNumber) {
  return call("unassignTwilioNumber", { accountId, phoneNumber });
}

export async function setDefaultTwilioNumber(accountId, phoneNumber) {
  return call("setDefaultTwilioNumber", { accountId, phoneNumber });
}

export async function setDefaultCountryCode(accountId, countryCode) {
  return call("setDefaultCountryCode", { accountId, countryCode });
}

export async function syncTwilioNumberWebhooks(accountId) {
  return call("syncTwilioNumberWebhooks", { accountId });
}

/* ---- VPS only ------------------------------------------------------------------------------------------------- */

/** { country, type, area_code, contains, sms, voice, mms } -> { numbers, price: { monthly, unit } | null } */
export async function searchTwilioNumbers(accountId, filters = {}) {
  return call("searchTwilioNumbers", { accountId, ...filters });
}

export async function buyTwilioNumber(accountId, { phoneNumber, country, type, address_sid, bundle_sid }) {
  return call("buyTwilioNumber", { accountId, phoneNumber, country, type, address_sid, bundle_sid, confirm: true });
}

/** confirm: the number typed again. Cannot be undone at Twilio. */
export async function releaseTwilioNumber(accountId, phoneNumber, confirm) {
  return call("releaseTwilioNumber", { accountId, phoneNumber, confirm });
}

export async function createTwilioSubaccount(accountId, friendlyName) {
  return call("createTwilioSubaccount", { accountId, friendly_name: friendlyName || undefined });
}

export async function getCallSettings(accountId) {
  return call("getCallSettings", { accountId });
}

export async function saveCallSettings(accountId, patch) {
  return call("saveCallSettings", { accountId, ...patch });
}
