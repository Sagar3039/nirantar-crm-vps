import { functions } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";

/**
 * Every Twilio settings screen used to define its own copy of
 * _getDocs/_addDoc/_updateDoc/_deleteDoc and talk to the TwilioCredentials
 * Firestore collection directly - which is also how raw Account SIDs and
 * Auth Tokens ended up loaded into the browser in five different places.
 * This module is the one place that talks to Twilio settings now; every
 * settings screen calls these functions instead of Firestore.
 */

/** Masked status for one account: connected state, masked SID, numbers, etc. Never includes secrets. */
export async function getTwilioStatus(accountId) {
  const res = await httpsCallable(functions, "getTwilioStatus")({ accountId });
  return res.data;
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
  const res = await httpsCallable(functions, "validateTwilioCredentials")({
    accountId,
    account_sid,
    auth_token,
    api_key_sid,
    api_secret,
  });
  return res.data;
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
  const res = await httpsCallable(functions, "saveTwilioCredentials")({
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
  return res.data;
}

export async function reprovisionTwilioVoice(accountId) {
  const res = await httpsCallable(functions, "reprovisionTwilioVoice")({ accountId });
  return res.data;
}

export async function deleteTwilioCredentials(accountId) {
  const res = await httpsCallable(functions, "deleteTwilioCredentials")({ accountId });
  return res.data;
}

export async function assignTwilioNumber(accountId, phoneNumber) {
  const res = await httpsCallable(functions, "assignTwilioNumber")({ accountId, phoneNumber });
  return res.data;
}

export async function unassignTwilioNumber(accountId, phoneNumber) {
  const res = await httpsCallable(functions, "unassignTwilioNumber")({ accountId, phoneNumber });
  return res.data;
}

export async function setDefaultTwilioNumber(accountId, phoneNumber) {
  const res = await httpsCallable(functions, "setDefaultTwilioNumber")({ accountId, phoneNumber });
  return res.data;
}

export async function setDefaultCountryCode(accountId, countryCode) {
  const res = await httpsCallable(functions, "setDefaultCountryCode")({ accountId, countryCode });
  return res.data;
}

export async function syncTwilioNumberWebhooks(accountId) {
  const res = await httpsCallable(functions, "syncTwilioNumberWebhooks")({ accountId });
  return res.data;
}
