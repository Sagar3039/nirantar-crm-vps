/**
 * Agency-level Phone Integration on the VPS: the Firebase callables of functions/src/twilioCredentials.js for the
 * agency's default Twilio account (the "Agency" tab of Settings > Phone Integration) and the agency overview. Same
 * payloads and answers, so src/lib/twilioCredentialsService.js keeps working unchanged:
 *
 *   POST /v1/callables/listTwilioStatuses        { agencyId? }  -> { bySubAccount: { <sub-account id> | agency_default: status } }
 *   POST /v1/callables/getTwilioStatus           { accountId: "agency_default" }                 -> status
 *   POST /v1/callables/validateTwilioCredentials { accountId: "agency_default" | "validate", account_sid, auth_token }
 *                                                -> { valid, numbers: [{ sid, phone_number, friendly_name }] }
 *   POST /v1/callables/saveTwilioCredentials     { accountId: "agency_default", account_sid?, auth_token?, ... }
 *   POST /v1/callables/deleteTwilioCredentials   { accountId: "agency_default" }
 *   POST /v1/callables/setDefaultTwilioNumber    { accountId: "agency_default", phoneNumber }
 *   POST /v1/callables/setDefaultCountryCode     { accountId: "agency_default", countryCode }
 *   POST /v1/callables/reprovisionTwilioVoice    { accountId: "agency_default" }
 *   POST /v1/callables/getTwilioNumbers          { accountId: "agency_default" }                 -> { numbers }
 * Sub-account ids are answered by /v1/accounts/:a/phone/* (src/phone/routes.js); here they get 404.
 *
 * Keys (functions/src/lib/guard.js requireAccountAccess): an agency owner always works on `agency_default:<own agency>`
 * ("agency_default", their agency id or that key); a platform admin on the key named (plain "agency_default" = the
 * legacy platform record, or `agencyId` in the payload). Everyone else: 403.
 */
import { InputError } from "../lib/contactModel.js";
import { isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { activeCaller } from "../admin/people.js";
import * as repo from "../conversations/repo.js";
import { createPhoneClient } from "./twilioRest.js";
import * as P from "./provisioning.js";

const PREFIX = "agency_default";
const SID = /^AC[0-9a-fA-F]{32}$/;
const E164 = /^\+[1-9]\d{6,14}$/;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const isAgencyKey = (k) => k === PREFIX || (typeof k === "string" && k.startsWith(`${PREFIX}:`));
const strOr = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const maskSecret = (s) => (s ? `${String(s).slice(0, 4)}${"•".repeat(6)}${String(s).slice(-4)}` : null);

/** functions/src/twilioCredentials.js toStatus. */
export function agencyStatus(cred) {
  if (!cred) {
    return { connected: false, account_sid_masked: null, voice_configured: false, whatsapp_configured: false, default_number: null, default_country_code: "91", assigned_numbers: [], cached_numbers: [] };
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

export function agencyPhoneRoutes(api, { pool, HttpError, cx }) {
  const fail = (status, code, message) => new HttpError(status, code, message);
  async function caller(req) {
    try { return await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw fail(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
  }

  /** The credentials key this caller may use for `raw` (see the header). `allowValidate`: "validate" passes. */
  async function keyFor(req, { allowValidate = false } = {}) {
    const c = await caller(req);
    const raw = String(req.body?.accountId ?? "").trim();
    if (!raw || !ID.test(raw.replace(":", "_"))) throw fail(400, "invalid-argument", "accountId is required.");
    const agencyId = c.profile?.agency_id || null;
    if (!isPlatformAdmin(c.profile) && !isAgencyOwner(c.profile)) throw fail(403, "permission-denied", "Agency-level settings require the agency owner or a platform admin.");
    const agencyLevel = isAgencyKey(raw) || raw === "validate" || (agencyId && raw === agencyId);
    // a sub-account id: its phone settings are /v1/accounts/:accountId/phone/* (no agency-level record here)
    if (!agencyLevel) throw fail(404, "not-found", "Sub-account phone settings are under /v1/accounts/:accountId/phone.");
    if (isPlatformAdmin(c.profile)) {
      if (raw === "validate") return allowValidate ? { c, key: raw } : (() => { throw fail(400, "invalid-argument", "accountId is required."); })();
      if (raw === PREFIX && typeof req.body?.agencyId === "string" && ID.test(req.body.agencyId)) return { c, key: `${PREFIX}:${req.body.agencyId}` };
      return { c, key: raw };
    }
    if (!isAgencyOwner(c.profile) || !agencyId) throw fail(403, "permission-denied", "Agency-level settings require the agency owner or a platform admin.");
    if (raw === "validate") {
      if (!allowValidate) throw fail(400, "invalid-argument", "accountId is required.");
      return { c, key: raw };
    }
    if (raw !== PREFIX && raw !== agencyId && raw !== `${PREFIX}:${agencyId}`) throw fail(403, "permission-denied", "You do not have access to this agency.");
    return { c, key: `${PREFIX}:${agencyId}` };
  }
  const agencyOfKey = (key) => (key.startsWith(`${PREFIX}:`) ? key.slice(PREFIX.length + 1) || null : null);
  const twilioErr = (err, what) => {
    if (err?.statusCode) return err;
    if (err?.status === 401 || Number(err?.code) === 20003) return fail(412, "failed-precondition", "Twilio did not accept this Account SID and Auth Token. Copy both again from console.twilio.com.");
    return fail(502, "unavailable", `${what}: ${err?.message || "Twilio failed."}`);
  };
  const limit = (key, n) => {
    if (cx.rateLimit && !cx.rateLimit.take(`phone-agency:${key}`, n)) throw fail(429, "resource-exhausted", "Too many requests. Try again in a minute.");
  };

  /* ---- the overview ---------------------------------------------------------------------------------------------- */

  api.post("/callables/listTwilioStatuses", async (req) => {
    const c = await caller(req);
    const platform = isPlatformAdmin(c.profile);
    if (!platform && !isAgencyOwner(c.profile)) throw fail(403, "permission-denied", "This action requires an agency admin or platform admin.");
    const agencyId = platform ? (typeof req.body?.agencyId === "string" && ID.test(req.body.agencyId) ? req.body.agencyId : c.profile?.agency_id || null) : c.profile?.agency_id || null;
    if (!platform && !agencyId) return { bySubAccount: {} };
    let rows;
    if (platform && !agencyId) {
      rows = (await pool.query("SELECT * FROM twilio_credentials ORDER BY cred_key")).rows;
    } else {
      const assigned = Array.isArray(c.profile?.assigned_subaccounts) ? c.profile.assigned_subaccounts.map(String) : [];
      ({ rows } = await pool.query(
        `SELECT t.* FROM twilio_credentials t
          WHERE t.cred_key = $2
             OR t.cred_key IN (SELECT id FROM sub_accounts WHERE agency_id = $1 OR owner_uid = $3)
             OR t.cred_key = ANY($4::text[])
          ORDER BY t.cred_key`,
        [agencyId, `${PREFIX}:${agencyId}`, c.uid, assigned],
      ));
    }
    const bySubAccount = {};
    for (const r of rows) {
      const cred = repo.credFromRow(r, cx.box);
      const key = cred.sub_account_id;
      const isOwnDefault = key === PREFIX || (agencyId && key === `${PREFIX}:${agencyId}`);
      bySubAccount[isOwnDefault ? PREFIX : key] = agencyStatus(cred);
      if (isOwnDefault && key !== PREFIX) bySubAccount[key] = agencyStatus(cred);
    }
    return { bySubAccount };
  });

  /* ---- the agency's default Twilio account ----------------------------------------------------------------------- */

  api.post("/callables/getTwilioStatus", async (req) => {
    const { key } = await keyFor(req);
    return agencyStatus(await repo.getCredExact(pool, cx.box, key));
  });

  api.post("/callables/validateTwilioCredentials", async (req) => {
    const { key } = await keyFor(req, { allowValidate: true });
    limit(`validate:${key}`, 20);
    const b = req.body || {};
    const sid = strOr(b.account_sid);
    if (!sid || !SID.test(sid) || !strOr(b.auth_token)) throw new InputError("Account SID (AC...) and Auth Token are required.");
    try {
      const nums = await createPhoneClient({ accountSid: sid, authToken: b.auth_token.trim(), fetchImpl: cx.fetchImpl }).listNumbers({ pageSize: 100 });
      return { valid: true, numbers: nums.map((n) => ({ sid: n.sid, phone_number: n.phone_number, friendly_name: n.friendly_name })) };
    } catch (err) { throw twilioErr(err, "Checking the credentials"); }
  });

  api.post("/callables/saveTwilioCredentials", async (req) => {
    const { c, key } = await keyFor(req);
    limit(`credentials:${key}`, 20);
    const b = req.body || {};
    const prev = await repo.getCredExact(pool, cx.box, key);
    const accountSid = strOr(b.account_sid) || prev?.account_sid;
    const authToken = strOr(b.auth_token) || prev?.auth_token;
    if (!accountSid || !authToken) throw new InputError("Account SID and Auth Token are required.");
    if (!SID.test(accountSid)) throw new InputError("The Account SID starts with AC and has 34 characters.");
    for (const [k, re, msg] of [["api_key_sid", /^SK[0-9a-fA-F]{32}$/, "API Key SID must start with 'SK'."], ["twiml_app_sid", /^AP[0-9a-fA-F]{32}$/, "TwiML App SID must start with 'AP'."]]) {
      if (strOr(b[k]) && !re.test(b[k].trim())) throw new InputError(msg);
    }
    for (const k of ["default_number", "whatsapp_number"]) if (strOr(b[k]) && !E164.test(b[k].trim().replace(/^whatsapp:/, ""))) throw new InputError(`${b[k]} is not a phone number in international format.`);
    const changed = !prev || accountSid !== prev.account_sid || authToken !== prev.auth_token;
    if (changed) {
      try {
        const acct = await createPhoneClient({ accountSid, authToken, fetchImpl: cx.fetchImpl }).fetchAccount();
        if (acct?.sid && acct.sid !== accountSid) throw fail(412, "failed-precondition", "This Auth Token does not belong to that Twilio Account SID.");
      } catch (err) { throw twilioErr(err, "Checking the credentials"); }
    }
    const manualVoice = Boolean(strOr(b.api_key_sid) || strOr(b.api_secret) || strOr(b.twiml_app_sid));
    const def = strOr(b.default_number) || prev?.default_number || undefined;
    const cred = await repo.upsertTwilioCredDoc(pool, cx.box, prev?.id || null, {
      sub_account_id: key, agency_id: agencyOfKey(key) || prev?.agency_id || null, sub_account_name: strOr(b.accountName) || "Agency default", status: "active",
      account_sid: accountSid, auth_token: strOr(b.auth_token), api_key_sid: strOr(b.api_key_sid), api_secret: strOr(b.api_secret), twiml_app_sid: strOr(b.twiml_app_sid),
      whatsapp_number: strOr(b.whatsapp_number), default_number: def,
      ...(def ? { assigned_numbers: [...new Set([def, ...(prev?.assigned_numbers || [])])] } : {}),
      ...(Array.isArray(b.phone_numbers) ? { phone_numbers: b.phone_numbers.slice(0, 500) } : {}),
    });
    let warning = null;
    const voiceReady = cred.api_key_sid && cred.api_secret && cred.twiml_app_sid;
    if (!manualVoice && (!voiceReady || changed || b.forceReprovisionVoice)) {
      const blocked = agencyWriteBlock(cx);
      if (blocked) warning = `Saved. Browser calling was not set up automatically: ${blocked}`;
      else {
        try { await P.ensureVoice(cx, { accountId: key, cred, actor: c.uid, forceKey: Boolean(b.forceReprovisionVoice) }); } catch (err) {
          warning = /suspended|inactive/i.test(err.message || "") ? `Saved credentials, but Twilio account (${accountSid}) is suspended or inactive.` : `Saved credentials, but couldn't automatically set up browser calling (${err.message}).`;
        }
      }
    }
    return { success: true, warning, ...agencyStatus(await repo.getCredExact(pool, cx.box, key)) };
  });

  api.post("/callables/deleteTwilioCredentials", async (req) => {
    const { key } = await keyFor(req);
    await pool.query("DELETE FROM twilio_credentials WHERE cred_key = $1", [key]);
    return { success: true };
  });

  api.post("/callables/setDefaultTwilioNumber", async (req) => {
    const { key } = await keyFor(req);
    const num = strOr(req.body?.phoneNumber);
    if (!num || !E164.test(num)) throw new InputError("phoneNumber must be in international format (+...).");
    const cred = await repo.getCredExact(pool, cx.box, key);
    if (!cred?.account_sid) throw fail(412, "failed-precondition", "Twilio is not configured for this account.");
    await pool.query("UPDATE twilio_credentials SET default_number = $2, assigned_numbers = (SELECT array_agg(DISTINCT n) FROM unnest(array_prepend($2::text, assigned_numbers)) n), updated_at = now() WHERE cred_key = $1", [key, num]);
    return { success: true, default_number: num };
  });

  api.post("/callables/setDefaultCountryCode", async (req) => {
    const { key } = await keyFor(req);
    const cc = String(req.body?.countryCode ?? "").replace(/\D/g, "");
    if (!cc || cc.length > 4) throw new InputError("countryCode must be 1 to 4 digits.");
    const { rowCount } = await pool.query("UPDATE twilio_credentials SET default_country_code = $2, updated_at = now() WHERE cred_key = $1", [key, cc]);
    if (!rowCount) throw fail(412, "failed-precondition", "Twilio is not configured for this account.");
    return { success: true, default_country_code: cc };
  });

  api.post("/callables/reprovisionTwilioVoice", async (req) => {
    const { c, key } = await keyFor(req);
    const cred = await repo.getCredExact(pool, cx.box, key);
    if (!cred?.account_sid || !cred.auth_token) throw fail(412, "failed-precondition", "Twilio Account SID and Auth Token are required. Please save credentials first.");
    const blocked = agencyWriteBlock(cx);
    if (blocked) throw fail(412, "failed-precondition", blocked);
    try {
      await P.ensureVoice(cx, { accountId: key, cred, actor: c.uid, forceKey: true });
    } catch (err) { throw twilioErr(err, "Could not re-provision Twilio Voice"); }
    return { success: true, ...agencyStatus(await repo.getCredExact(pool, cx.box, key)) };
  });

  api.post("/callables/getTwilioNumbers", async (req) => {
    const { key } = await keyFor(req);
    const cred = await repo.getCredExact(pool, cx.box, key);
    if (!cred?.account_sid || !cred.auth_token) return { numbers: [], default_number: null };
    try {
      const nums = await createPhoneClient({ accountSid: cred.account_sid, authToken: cred.auth_token, fetchImpl: cx.fetchImpl }).listNumbers({ pageSize: 100 });
      return { numbers: nums.map((n) => ({ sid: n.sid, phone_number: n.phone_number, friendly_name: n.friendly_name })), default_number: cred.default_number || null };
    } catch (err) { throw twilioErr(err, "Listing the numbers"); }
  });
}

/** provisioning.writeBlock without the sub-account check (the agency default serves every sub-account of the agency). */
function agencyWriteBlock(cx) {
  if (!cx.twilioWrites) return "Automatic Twilio changes are switched off on this server (TWILIO_WRITES).";
  const base = String(cx.publicBase || "");
  if (!/^https:\/\//.test(base) || /\/staging(\/|$)/.test(base)) return "This server has no public https address for Twilio (PUBLIC_BASE_URL), so Twilio was not changed.";
  return null;
}
