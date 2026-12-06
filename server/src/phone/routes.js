/**
 * Phone System API (signed-in, /v1; the VPS counterpart of the Firebase callables getTwilioStatus,
 * saveTwilioCredentials, validateTwilioCredentials, deleteTwilioCredentials, reprovisionTwilioVoice,
 * getTwilioNumbers, assignTwilioNumber, unassignTwilioNumber, setDefaultTwilioNumber, setDefaultCountryCode,
 * syncTwilioNumberWebhooks, plus number search / purchase / release, Twilio subaccounts and call handling settings).
 * The browser reaches them through src/lib/conversationsApiModel.js callableRoute for sub-accounts on PostgreSQL.
 *
 *   GET    /accounts/:a/phone/status                         masked status (no secrets) + server write gate + health
 *   POST   /accounts/:a/phone/credentials                    connect / update own Twilio (verified, sealed)      admin
 *   DELETE /accounts/:a/phone/credentials                    disconnect (nothing removed at Twilio)               admin
 *   POST   /accounts/:a/phone/validate                       check SID + token, list numbers (nothing saved)      admin
 *   POST   /accounts/:a/phone/twilio-subaccount              new Twilio subaccount under the agency's Twilio      agency owner
 *   POST   /accounts/:a/phone/voice-app                      API key + own TwiML App (browser dialer)             admin
 *   GET    /accounts/:a/phone/numbers                        live numbers + receiving state (repairs safe fields)
 *   POST   /accounts/:a/phone/numbers/assign|unassign|default { phoneNumber }                                     admin
 *   POST   /accounts/:a/phone/country { countryCode }                                                           admin
 *   GET    /accounts/:a/phone/available?country&type&area_code&contains&sms&voice&mms&in_region&limit            admin
 *   POST   /accounts/:a/phone/numbers/buy { phoneNumber, country, type, address_sid?, bundle_sid?, confirm }    admin
 *   POST   /accounts/:a/phone/numbers/release { phoneNumber, confirm: phoneNumber }                             admin
 *   POST   /accounts/:a/phone/webhooks/repair                (re)point the sub-account's own numbers at the VPS   admin
 *   GET    /accounts/:a/phone/call-settings, PATCH (admin)   ring mode, business hours, menu, voicemail, text-back
 */
import { InputError } from "../lib/contactModel.js";
import { isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { BillingError } from "../billing/core.js";
import { twilioAccountOf } from "../billing/hooks.js";
import * as repo from "../conversations/repo.js";
import { digitsOf } from "../conversations/model.js";
import { createPhoneClient, NUMBER_TYPES } from "./twilioRest.js";
import { vpsNumberWebhooks } from "./webhookConfig.js";
import { callSettings, parseCallSettingsPatch } from "./routingModel.js";
import { callTakers } from "./callRouting.js";
import * as P from "./provisioning.js";
import { createNumbersCache, credVersion } from "./numbersCache.js";

const VIEW = { module: "conversations", action: "view" };
const ADMIN = { module: "conversations", action: "edit", admin: true };
const SID = /^AC[0-9a-fA-F]{32}$/;
const E164 = /^\+[1-9]\d{6,14}$/;
const mask = (sid) => (sid ? `${sid.slice(0, 6)}${"•".repeat(8)}${sid.slice(-4)}` : null);
const strOr = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Twilio's answer -> what the admin reads (twilioNumbers.friendlyTwilioAuthError + purchase errors). */
function twilioMessage(err, what = "Twilio") {
  const code = Number(err?.code) || null;
  if (err?.status === 401 || code === 20003) return "Twilio did not accept this Account SID and Auth Token. Copy both again from console.twilio.com.";
  if (err?.status === 404 || code === 20404) return `${what}: Twilio could not find it (Error 20404).`;
  if (code === 21422) return "That number is no longer available. Search again and pick another one.";
  if ([21631, 21649, 21615, 21651, 21658].includes(code)) {
    return `This country needs an address or a regulatory bundle before Twilio sells you a number (Error ${code}: ${err.message}). `
      + "Create it in the Twilio console under Phone Numbers > Regulatory Compliance, then paste its Address SID (AD...) or Bundle SID (BU...) here.";
  }
  if (code === 20008 || /suspended|inactive/i.test(err?.message || "")) return "This Twilio account is suspended or inactive. Reactivate it in the Twilio console.";
  if (err?.code === "ETIMEDOUT") return "Could not reach Twilio. Try again in a moment.";
  return err?.message ? `${what}: ${err.message}` : `${what} failed.`;
}
const tw = (HttpError, err, what) => new HttpError(err?.status === 401 ? 412 : 502, err?.status === 401 ? "failed-precondition" : "unavailable", twilioMessage(err, what));

export function phoneRoutes(api, { pool, HttpError, guard, cx }) {
  const actorOf = (ctx) => ctx.uid;
  // GET .../phone/numbers is loaded by the dialer on every page: a 60 s cache spares the Twilio round trips (numbersCache.js).
  const numbersCache = createNumbersCache({ ttlMs: Number(process.env.PHONE_NUMBERS_CACHE_MS ?? 60_000) });
  const own = (ctx) => repo.getCredExact(pool, cx.box, ctx.accountId);
  const needOwn = async (ctx) => {
    const c = await own(ctx);
    if (!c?.account_sid) throw new HttpError(412, "failed-precondition", "Twilio is not configured for this account.");
    return c;
  };
  const limit = (ctx, key, n) => {
    if (!cx.rateLimit.take(`phone:${key}:${ctx.accountId}`, n)) throw new HttpError(429, "resource-exhausted", "Too many requests. Try again in a minute.");
  };

  async function status(ctx) {
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
    const blocked = await P.writeBlock(cx, ctx.accountId);
    const { rows: health } = await pool.query("SELECT phone_number, state, detail, checked_at FROM phone_webhook_health WHERE sub_account_id = $1", [ctx.accountId]);
    const acct = cred?.account_sid ? (await pool.query("SELECT error, checked_at FROM twilio_account_health WHERE account_sid = $1", [cred.account_sid])).rows[0] : null;
    const assigned = cred?.sub_account_id === ctx.accountId ? cred.assigned_numbers || [] : [];
    return {
      connected: Boolean(cred?.account_sid && (cred.auth_token || (cred.api_key_sid && cred.api_secret))),
      own_credentials: cred?.sub_account_id === ctx.accountId,
      shared_from: cred && cred.sub_account_id !== ctx.accountId ? "agency_default" : null,
      account_sid_masked: mask(cred?.account_sid),
      parent_account_sid_masked: mask(cred?.parent_account_sid || null),
      voice_configured: Boolean(cred?.twiml_app_sid && cred?.api_key_sid && cred?.api_secret),
      whatsapp_configured: Boolean(cred?.whatsapp_number),
      default_number: cred?.default_number || assigned[0] || null,
      // The code numbers without "+" are read with: the sub-account's location (repo.getCredFor, lib/phoneDefault.js).
      default_country_code: cred?.default_country_code || "1",
      saved_country_code: cred?.stored_default_country_code || null,
      assigned_numbers: assigned,
      cached_numbers: cred?.phone_numbers || [],
      platform_managed: cred?.platform_managed === true,
      backend: "vps",
      twilio_changes: blocked ? { allowed: false, reason: blocked } : { allowed: true, reason: null },
      account_error: acct?.error || null,
      receiving: Object.fromEntries(health.map((h) => [h.phone_number, h.state])),
      health: health.map((h) => ({ phone_number: h.phone_number, state: h.state, messaging_service: h.detail?.messaging_service || null, checked_at: h.checked_at })),
    };
  }

  api.get("/accounts/:accountId/phone/status", async (req) => status(await guard(req, req.params.accountId, VIEW)));

  /* ---- credentials ---------------------------------------------------------------------------------------------- */

  async function verifyCreds(accountSid, authToken) {
    const c = createPhoneClient({ accountSid, authToken, fetchImpl: cx.fetchImpl });
    let acct;
    try { acct = await c.fetchAccount(); } catch (err) {
      if (err.status === 401 || err.status === 404 || [20003, 20404].includes(Number(err.code))) throw new HttpError(412, "failed-precondition", "Twilio did not accept this Account SID and Auth Token. Copy both again from console.twilio.com.");
      throw new HttpError(502, "unavailable", "Could not reach Twilio to check these credentials. Try again in a moment.");
    }
    if (acct?.sid && acct.sid !== accountSid) throw new HttpError(412, "failed-precondition", "This Auth Token does not belong to that Twilio Account SID.");
    return acct;
  }

  api.post("/accounts/:accountId/phone/validate", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "validate", 20);
    const b = req.body || {};
    const sid = strOr(b.account_sid);
    if (!sid || !SID.test(sid) || !strOr(b.auth_token)) throw new InputError("Account SID (AC...) and Auth Token are required.");
    try {
      const nums = await createPhoneClient({ accountSid: sid, authToken: b.auth_token.trim(), fetchImpl: cx.fetchImpl }).listNumbers({ pageSize: 100 });
      return { valid: true, numbers: nums.map((n) => ({ sid: n.sid, phone_number: n.phone_number, friendly_name: n.friendly_name })) };
    } catch (err) { throw tw(HttpError, err, "Checking the credentials"); }
  });

  api.post("/accounts/:accountId/phone/credentials", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "credentials", 20);
    const b = req.body || {};
    const prev = await own(ctx);
    const accountSid = strOr(b.account_sid) || prev?.account_sid;
    const authToken = strOr(b.auth_token) || prev?.auth_token;
    if (!accountSid || !authToken) throw new InputError("Account SID and Auth Token are required.");
    if (!SID.test(accountSid)) throw new InputError("The Account SID starts with AC and has 34 characters.");
    for (const [k, re, msg] of [["api_key_sid", /^SK[0-9a-fA-F]{32}$/, "API Key SID must start with 'SK'."], ["twiml_app_sid", /^AP[0-9a-fA-F]{32}$/, "TwiML App SID must start with 'AP'."]]) {
      if (strOr(b[k]) && !re.test(b[k].trim())) throw new InputError(msg);
    }
    for (const k of ["default_number", "whatsapp_number"]) if (strOr(b[k]) && !E164.test(b[k].trim().replace(/^whatsapp:/, ""))) throw new InputError(`${b[k]} is not a phone number in international format.`);
    const changed = !prev || accountSid !== prev.account_sid || authToken !== prev.auth_token;
    if (changed) await verifyCreds(accountSid, authToken);
    if (prev && accountSid !== prev.account_sid && (prev.assigned_numbers || []).length) {
      throw new HttpError(409, "failed-precondition", "This sub-account still has numbers of its current Twilio account. Disconnect them first, then connect the other account.");
    }
    const manualVoice = Boolean(strOr(b.api_key_sid) || strOr(b.api_secret) || strOr(b.twiml_app_sid));
    const def = strOr(b.default_number);
    const doc = {
      sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, sub_account_name: ctx.subAccount?.name || null, status: "active",
      account_sid: accountSid, auth_token: strOr(b.auth_token), api_key_sid: strOr(b.api_key_sid), api_secret: strOr(b.api_secret), twiml_app_sid: strOr(b.twiml_app_sid),
      whatsapp_number: strOr(b.whatsapp_number), default_number: def,
      ...(def ? { assigned_numbers: [...new Set([def, ...(prev?.assigned_numbers || [])])] } : {}),
    };
    const cred = await repo.upsertTwilioCredDoc(pool, cx.box, prev?.id || null, doc);
    let warning = null;
    const voiceReady = cred.api_key_sid && cred.api_secret && cred.twiml_app_sid;
    if (!manualVoice && (!voiceReady || changed || b.forceReprovisionVoice)) {
      const blocked = await P.writeBlock(cx, ctx.accountId);
      if (blocked) warning = `Saved. Browser calling was not set up automatically: ${blocked}`;
      else {
        try { await P.ensureVoice(cx, { accountId: ctx.accountId, cred, actor: actorOf(ctx), forceKey: Boolean(b.forceReprovisionVoice) }); } catch (err) {
          warning = /suspended|inactive/i.test(err.message || "") ? `Saved credentials, but Twilio account (${accountSid}) is suspended or inactive.` : `Saved credentials, but couldn't automatically set up browser calling (${err.message}).`;
        }
      }
    }
    return { success: true, warning, status: await status(ctx) };
  });

  api.delete("/accounts/:accountId/phone/credentials", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    await pool.query("DELETE FROM phone_number_assignments WHERE sub_account_id = $1", [ctx.accountId]);
    await pool.query("DELETE FROM phone_webhook_health WHERE sub_account_id = $1", [ctx.accountId]);
    await pool.query("DELETE FROM twilio_credentials WHERE cred_key = $1", [ctx.accountId]);
    return { success: true };
  });

  api.post("/accounts/:accountId/phone/twilio-subaccount", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const agency = ctx.subAccount?.agency_id || null;
    if (!isPlatformAdmin(ctx.profile) && !(isAgencyOwner(ctx.profile) && agency && ctx.profile?.agency_id === agency)) {
      throw new HttpError(403, "permission-denied", "Only the agency owner can create a Twilio subaccount.");
    }
    if (await own(ctx)) throw new HttpError(409, "already-exists", "This sub-account already has its own Twilio account.");
    const blocked = await P.writeBlock(cx, ctx.accountId);
    if (blocked) throw new HttpError(412, "failed-precondition", blocked);
    const parent = agency ? await repo.getCredExact(pool, cx.box, `agency_default:${agency}`) : null;
    if (!parent?.account_sid || !parent.auth_token) throw new HttpError(412, "failed-precondition", "Connect the agency's Twilio account (with its Auth Token) in Agency Settings > Phone Integration first.");
    let created;
    try {
      created = await createPhoneClient({ accountSid: parent.account_sid, authToken: parent.auth_token, fetchImpl: cx.fetchImpl }).createSubaccount(String(strOr(req.body?.friendly_name) || ctx.subAccount?.name || ctx.accountId).slice(0, 64));
    } catch (err) { throw tw(HttpError, err, "Creating the Twilio subaccount"); }
    await P.logChange(pool, { accountId: ctx.accountId, accountSid: created.sid, action: "subaccount", target: created.sid, after: { parent: parent.account_sid, friendly_name: created.friendly_name }, actor: actorOf(ctx) });
    const cred = await repo.upsertTwilioCredDoc(pool, cx.box, null, {
      sub_account_id: ctx.accountId, agency_id: agency, sub_account_name: ctx.subAccount?.name || null, status: "active",
      account_sid: created.sid, auth_token: created.auth_token, parent_account_sid: parent.account_sid, default_country_code: parent.default_country_code || undefined,
    });
    let warning = null;
    try { await P.ensureVoice(cx, { accountId: ctx.accountId, cred, actor: actorOf(ctx) }); } catch (err) { warning = `The Twilio subaccount was created, but browser calling was not set up (${err.message}).`; }
    return { success: true, account_sid_masked: mask(created.sid), warning, status: await status(ctx) };
  });

  api.post("/accounts/:accountId/phone/voice-app", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const cred = await needOwn(ctx);
    if (!cred.auth_token) throw new HttpError(412, "failed-precondition", "Twilio Account SID and Auth Token are required. Please save credentials first.");
    const blocked = await P.writeBlock(cx, ctx.accountId);
    if (blocked) throw new HttpError(412, "failed-precondition", blocked);
    try {
      const r = await P.ensureVoice(cx, { accountId: ctx.accountId, cred, actor: actorOf(ctx), forceKey: Boolean(req.body?.regenerate_key) });
      return { success: true, twiml_app_sid: r.twiml_app_sid, created: r.created };
    } catch (err) {
      if (err.statusCode) throw err;
      throw tw(HttpError, err, "Could not re-provision Twilio Voice");
    }
  });

  /* ---- numbers ----------------------------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/phone/numbers", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    limit(ctx, "numbers", 30);
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
    if (!cred?.account_sid) throw new HttpError(412, "failed-precondition", "Twilio is not configured for this account.");
    // ?fresh=1 (a "refresh" button) skips the cache; any change to the credentials row is a miss anyway (credVersion).
    if (["1", "true"].includes(String(req.query?.fresh || ""))) numbersCache.clear(ctx.accountId);
    try {
      return await numbersCache.get(ctx.accountId, credVersion(cred), () => P.liveNumbers(cx, { accountId: ctx.accountId, cred: cred.sub_account_id === ctx.accountId ? cred : { ...cred, assigned_numbers: [], default_number: null }, actor: actorOf(ctx) }));
    } catch (err) { throw tw(HttpError, err, "Could not load numbers from Twilio"); }
  });

  /** The Twilio number object of `phoneNumber` in the sub-account's Twilio account, or a 400. */
  async function ownedLive(client, phoneNumber) {
    let list;
    try { list = await client.listNumbers({ phoneNumber, pageSize: 5 }); } catch (err) { throw tw(HttpError, err, "Checking the number"); }
    const n = list.find((x) => digitsOf(x.phone_number) === digitsOf(phoneNumber));
    if (!n) throw new InputError(`${phoneNumber} is not a number of this sub-account's Twilio account.`);
    return n;
  }
  const number = (b) => {
    const n = strOr(b?.phoneNumber) || strOr(b?.phone_number);
    if (!n || !E164.test(n.replace(/[\s()-]/g, ""))) throw new InputError("phoneNumber (international format, e.g. +14155550100) is required.");
    return n.replace(/[\s()-]/g, "");
  };

  async function saveNumbers(db, accountId, patch) {
    numbersCache.clear(accountId);
    const sets = [];
    const p = [accountId];
    for (const [k, v] of Object.entries(patch)) { p.push(v); sets.push(`${k} = $${p.length}`); }
    const { rows } = await db.query(`UPDATE twilio_credentials SET ${sets.join(", ")}, updated_at = now() WHERE cred_key = $1 RETURNING *`, p);
    await repo.syncAssignments(db, rows[0]);
    return repo.credFromRow(rows[0], cx.box);
  }

  /** assignTwilioNumber: ownership at Twilio, exclusivity, then point it at the VPS (write gate). */
  async function assign(ctx, cred, n, { makeDefault = false } = {}) {
    const set = await P.vpsAccounts(pool);
    const others = await P.otherOwners(pool, cred.account_sid, n.phone_number, ctx.accountId, set);
    const firebaseOwner = others.find((o) => !o.vps);
    if (firebaseOwner) {
      throw new HttpError(409, "failed-precondition", `${n.phone_number} is used by another sub-account that still runs on the old system. Disconnect it there first.`);
    }
    for (const o of others) {
      const oc = await repo.getCredExact(pool, cx.box, o.id);
      if (!oc || (oc.agency_id || null) !== (cred.agency_id || null)) throw new HttpError(409, "failed-precondition", `${n.phone_number} is used by a sub-account of another agency.`);
      const rest = (oc.assigned_numbers || []).filter((x) => digitsOf(x) !== digitsOf(n.phone_number));
      await saveNumbers(pool, o.id, { assigned_numbers: rest, default_number: digitsOf(oc.default_number) === digitsOf(n.phone_number) ? rest[0] || null : oc.default_number });
    }
    const list = [...new Set([...(makeDefault ? [n.phone_number] : []), ...(cred.assigned_numbers || []), n.phone_number])];
    const next = await saveNumbers(pool, ctx.accountId, { assigned_numbers: list, ...(makeDefault || !cred.default_number ? { default_number: n.phone_number } : {}) });
    const blocked = await P.writeBlock(cx, ctx.accountId, set);
    if (blocked) {
      await P.saveHealth(pool, ctx.accountId, cred.account_sid, n.phone_number, "not_configured", { reason: blocked });
      return { success: true, state: "not_configured", warning: blocked };
    }
    let r;
    try { r = await P.configureNumber(cx, { accountId: ctx.accountId, cred: next, number: n, mode: "assign", actor: actorOf(ctx) }); } catch (err) {
      return { success: true, state: "error", warning: `Assigned, but Twilio did not accept the webhook change: ${twilioMessage(err)}` };
    }
    await P.saveHealth(pool, ctx.accountId, cred.account_sid, n.phone_number, r.changed && r.state === "repaired" ? "ok" : r.state, { ...r.detail, messaging_service: r.messaging_service });
    return { success: true, state: r.state === "repaired" ? "ok" : r.state, warning: r.warning, messaging_service: r.messaging_service };
  }

  api.post("/accounts/:accountId/phone/numbers/assign", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const cred = await needOwn(ctx);
    const n = await ownedLive(P.phoneClient(cx, cred), number(req.body));
    return assign(ctx, cred, n);
  });

  api.post("/accounts/:accountId/phone/numbers/unassign", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const cred = await needOwn(ctx);
    const n = number(req.body);
    const rest = (cred.assigned_numbers || []).filter((x) => digitsOf(x) !== digitsOf(n));
    await saveNumbers(pool, ctx.accountId, { assigned_numbers: rest, default_number: digitsOf(cred.default_number) === digitsOf(n) ? rest[0] || null : cred.default_number });
    await pool.query("DELETE FROM phone_webhook_health WHERE sub_account_id = $1 AND digits = $2", [ctx.accountId, digitsOf(n)]);
    return { success: true };
  });

  api.post("/accounts/:accountId/phone/numbers/default", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const cred = await needOwn(ctx);
    const n = number(req.body);
    if (!(cred.assigned_numbers || []).some((x) => digitsOf(x) === digitsOf(n))) {
      const live = await ownedLive(P.phoneClient(cx, cred), n);
      return assign(ctx, cred, live, { makeDefault: true });
    }
    const list = [n, ...(cred.assigned_numbers || []).filter((x) => digitsOf(x) !== digitsOf(n))];
    await saveNumbers(pool, ctx.accountId, { default_number: n, assigned_numbers: list });
    return { success: true };
  });

  api.post("/accounts/:accountId/phone/country", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    await needOwn(ctx);
    const code = String(req.body?.countryCode ?? "").replace(/\D/g, "");
    if (!code || code.length > 4) throw new InputError("countryCode must be a calling code like 1 or 91.");
    await saveNumbers(pool, ctx.accountId, { default_country_code: code });
    return { success: true };
  });

  api.get("/accounts/:accountId/phone/available", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "search", 30);
    const cred = await needOwn(ctx);
    const q = req.query || {};
    const country = String(q.country || "US").toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new InputError("country must be a two-letter ISO code like US or GB.");
    const type = Object.prototype.hasOwnProperty.call(NUMBER_TYPES, q.type) ? q.type : "local";
    const yes = (v) => (v === "1" || v === "true" ? "true" : undefined);
    const area = String(q.area_code || "").replace(/\D/g, "");
    const contains = String(q.contains || "").replace(/[^0-9A-Za-z*]/g, "").slice(0, 16);
    const client = P.phoneClient(cx, cred);
    let found;
    try {
      found = await client.searchAvailable(country, type, {
        AreaCode: area || undefined, Contains: contains || undefined, SmsEnabled: yes(q.sms), VoiceEnabled: yes(q.voice), MmsEnabled: yes(q.mms),
        InRegion: String(q.in_region || "").slice(0, 40) || undefined, PageSize: Math.min(Math.max(Number(q.limit) || 20, 1), 50),
      });
    } catch (err) { throw tw(HttpError, err, "Searching numbers"); }
    let price = null;
    try {
      const p = await client.numberPricing(country);
      const want = { local: "local", toll_free: "toll free", mobile: "mobile" }[type];
      const row = (p.phone_number_prices || []).find((x) => String(x.number_type).toLowerCase() === want);
      if (row) price = { monthly: Number(row.current_price ?? row.base_price), unit: p.price_unit || "USD" };
    } catch { /* price unknown: the page says "see Twilio pricing" */ }
    return {
      country, type, price,
      numbers: found.map((n) => ({
        phone_number: n.phone_number, friendly_name: n.friendly_name, locality: n.locality || null, region: n.region || null, iso_country: n.iso_country || country,
        capabilities: { sms: Boolean(n.capabilities?.SMS ?? n.capabilities?.sms), mms: Boolean(n.capabilities?.MMS ?? n.capabilities?.mms), voice: Boolean(n.capabilities?.voice ?? n.capabilities?.Voice) },
        address_requirements: n.address_requirements || "none", beta: n.beta === true,
      })),
    };
  });

  api.post("/accounts/:accountId/phone/numbers/buy", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "buy", 10);
    const cred = await needOwn(ctx);
    const b = req.body || {};
    const n = number(b);
    if (b.confirm !== true) throw new InputError("Confirm the purchase (the number is billed monthly by Twilio).");
    const blocked = await P.writeBlock(cx, ctx.accountId);
    if (blocked) throw new HttpError(412, "failed-precondition", blocked);
    // Who pays (billing/vendor/whoPays.cjs): a number on the customer's own Twilio is paid to Twilio by them; numbers on
    // a platform-managed account would be wallet-billed monthly, which is not built, so they are refused.
    if (twilioAccountOf(cred) === "platform") throw new HttpError(412, "failed-precondition", "Numbers on the platform's Twilio account are billed from the wallet every month, which is not available yet. Buy the number on the agency's own Twilio account.");
    // The account locks (paused / being deleted / agency subscription inactive), like a send (src/billing/hooks.js).
    if (cx.billing) {
      try { await cx.billing.checkCanSend(ctx.accountId, { wallet: false }); } catch (err) {
        if (err instanceof BillingError) throw new HttpError(412, "failed-precondition", err.message);
      }
    }
    for (const [k, re] of [["address_sid", /^AD[0-9a-fA-F]{32}$/], ["bundle_sid", /^BU[0-9a-fA-F]{32}$/]]) if (strOr(b[k]) && !re.test(b[k].trim())) throw new InputError(`${k} does not look like a Twilio ${k === "address_sid" ? "Address SID (AD...)" : "Bundle SID (BU...)"}.`);
    const client = P.phoneClient(cx, cred);
    let bought;
    try {
      bought = await client.buyNumber({
        PhoneNumber: n, FriendlyName: String(ctx.subAccount?.name || ctx.accountId).slice(0, 60), ...vpsNumberWebhooks(cx.publicBase),
        AddressSid: strOr(b.address_sid), BundleSid: strOr(b.bundle_sid),
      });
    } catch (err) { throw tw(HttpError, err, "Buying the number"); }
    await P.logChange(pool, { accountId: ctx.accountId, accountSid: cred.account_sid, action: "buy_number", target: bought.phone_number || n, after: { sid: bought.sid, country: b.country || null, type: b.type || null }, actor: actorOf(ctx) });
    const r = await assign(ctx, cred, { ...bought, phone_number: bought.phone_number || n }, { makeDefault: !(cred.assigned_numbers || []).length });
    return { ...r, phone_number: bought.phone_number || n, sid: bought.sid };
  });

  api.post("/accounts/:accountId/phone/numbers/release", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "release", 10);
    const cred = await needOwn(ctx);
    const n = number(req.body);
    if (String(req.body?.confirm || "").replace(/[\s()-]/g, "") !== n) throw new InputError("Type the number again to confirm: releasing gives it back to Twilio and it cannot be undone.");
    if (!(cred.assigned_numbers || []).some((x) => digitsOf(x) === digitsOf(n)) && digitsOf(cred.default_number) !== digitsOf(n)) throw new InputError(`${n} is not one of this sub-account's numbers.`);
    const set = await P.vpsAccounts(pool);
    if ((await P.otherOwners(pool, cred.account_sid, n, ctx.accountId, set)).length) throw new HttpError(409, "failed-precondition", `${n} is also used by another sub-account, so it can't be released here.`);
    const blocked = await P.writeBlock(cx, ctx.accountId, set);
    if (blocked) throw new HttpError(412, "failed-precondition", blocked);
    const client = P.phoneClient(cx, cred);
    const live = await ownedLive(client, n);
    try { await client.releaseNumber(live.sid); } catch (err) { throw tw(HttpError, err, "Releasing the number"); }
    await P.logChange(pool, { accountId: ctx.accountId, accountSid: cred.account_sid, action: "release_number", target: n, before: { sid: live.sid, sms_url: live.sms_url, voice_url: live.voice_url }, actor: actorOf(ctx) });
    const rest = (cred.assigned_numbers || []).filter((x) => digitsOf(x) !== digitsOf(n));
    await saveNumbers(pool, ctx.accountId, {
      assigned_numbers: rest, default_number: digitsOf(cred.default_number) === digitsOf(n) ? rest[0] || null : cred.default_number,
      whatsapp_number: digitsOf(cred.whatsapp_number) === digitsOf(n) ? null : cred.whatsapp_number,
    });
    await pool.query("DELETE FROM phone_webhook_health WHERE sub_account_id = $1 AND digits = $2", [ctx.accountId, digitsOf(n)]);
    return { success: true };
  });

  api.post("/accounts/:accountId/phone/webhooks/repair", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    limit(ctx, "repair", 10);
    const cred = await needOwn(ctx);
    numbersCache.clear(ctx.accountId);
    const set = await P.vpsAccounts(pool);
    const blocked = await P.writeBlock(cx, ctx.accountId, set);
    if (blocked) throw new HttpError(412, "failed-precondition", blocked);
    const client = P.phoneClient(cx, cred);
    let live;
    try { live = await client.listNumbers({ pageSize: 1000 }); } catch (err) { throw tw(HttpError, err, "Could not load numbers from Twilio"); }
    const services = await P.messagingServiceMap(client);
    const out = {};
    const warnings = {};
    for (const num of P.ownedNumbers(cred)) {
      const n = live.find((x) => digitsOf(x.phone_number) === digitsOf(num));
      if (!n) { out[num] = "missing"; continue; }
      if ((await P.otherOwners(pool, cred.account_sid, num, ctx.accountId, set)).some((o) => !o.vps)) { out[num] = "shared_with_firebase"; continue; }
      try {
        const r = await P.configureNumber(cx, { accountId: ctx.accountId, cred, number: n, mode: "assign", actor: actorOf(ctx), client, services });
        out[num] = r.state === "repaired" ? "ok" : r.state;
        if (r.warning) warnings[num] = r.warning;
        await P.saveHealth(pool, ctx.accountId, cred.account_sid, num, out[num], { ...r.detail, messaging_service: r.messaging_service });
      } catch (err) { out[num] = "error"; warnings[num] = twilioMessage(err); }
    }
    return { success: true, count: Object.keys(out).length, receiving: out, warnings };
  });

  /* ---- call handling ----------------------------------------------------------------------------------------------- */

  async function callSettingsView(ctx) {
    const { rows } = await pool.query("SELECT settings, timezone FROM sub_accounts WHERE id = $1", [ctx.accountId]);
    const s = rows[0]?.settings || {};
    const takers = await callTakers(cx, ctx.accountId, ctx.subAccount);
    return {
      settings: callSettings(s, { timezone: rows[0]?.timezone }),
      stored: {
        incoming_call_timeout: s.incoming_call_timeout ?? null, voicemail_message: s.voicemail_message ?? "", voicemail_greeting_url: s.voicemail_greeting_url ?? "",
        voicemail_enabled: s.voicemail_enabled !== false, auto_missed_call_text_back: s.auto_missed_call_text_back === true,
        missed_call_text_back_message: s.missed_call_text_back_message ?? "",
      },
      timezone: rows[0]?.timezone || null,
      people: takers.map((t) => ({
        uid: t.uid, name: t.data?.full_name || t.data?.name || t.data?.email || t.uid, email: t.data?.email || null,
        forwards_to_phone: Array.isArray(t.data?.call_settings?.forward_calls_to) && t.data.call_settings.forward_calls_to.includes("my_phone"),
      })),
    };
  }

  api.get("/accounts/:accountId/phone/call-settings", async (req) => callSettingsView(await guard(req, req.params.accountId, VIEW)));

  api.patch("/accounts/:accountId/phone/call-settings", async (req) => {
    const ctx = await guard(req, req.params.accountId, ADMIN);
    const patch = parseCallSettingsPatch(req.body || {});
    if (Object.keys(patch).length) {
      await pool.query("UPDATE sub_accounts SET settings = coalesce(settings, '{}'::jsonb) || $2::jsonb, updated_at = now() WHERE id = $1", [ctx.accountId, JSON.stringify(patch)]);
    }
    return callSettingsView(ctx);
  });
}
