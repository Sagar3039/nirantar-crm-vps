/**
 * A workspace's OWN email account on the VPS (Firebase EmailSettings mode "own": provider "ses" with its own AWS keys,
 * or "sendgrid" with its own API key; functions/src/lib/emailProvider.js ownProvider, emailSender.resolveSender, the
 * validateSendGridKey / validateSesCredentials callables).
 *
 * Keys live in email_sender_settings (996_email_own_provider.sql), sealed with the CREDENTIALS_KEY secret box
 * (src/lib/secretBox.js): ses_key_id_enc, ses_secret_enc, sendgrid_key_enc. They are never returned to a browser.
 *
 *   createOwnProviders(pool, { box, fetchImpl, ttlMs })
 *     .load(accountId) -> null (the platform sends) | { level: "own" | "agency", provider, transport, from, name, replyTo, problem }
 *       the workspace's own record in mode "own" with usable keys, else its agency's (agency_default:<agencyId>), as
 *       resolveSender picks them. `problem` (and no transport) when the record says "own" but the keys cannot be used.
 *     .clear(accountId?)
 *   createSendGridTransport({ apiKey, defaultFrom }, { fetchImpl })   POST /v3/mail/send
 *   checkSendGridKey(apiKey, { fetchImpl })     GET /v3/user/account -> { valid: true } | throws OwnProviderError
 *   checkSesKeys({ accessKeyId, secretAccessKey, region }, { fetchImpl })   SES GetAccount -> the Firebase
 *       SesV2EmailProvider.validateCredentials() answer { valid, sendingEnabled, productionAccess, ... }
 *   cleanSesFields(ses)   the Firebase cleanSesFields checks (key / secret / region formats)
 */
import { createSesTransport } from "./transport.js";
import { signRequest } from "../workflows/ses.js";

export const SES_DEFAULT_REGION = "us-east-1"; // SesV2EmailProvider.DEFAULT_REGION
const REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

export class OwnProviderError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** SES fields a person may save, checked; blank ones are left out (keep what is saved). */
export function cleanSesFields(ses = {}) {
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const out = {};
  const key = text(ses.access_key_id);
  const secret = text(ses.secret_access_key);
  const region = text(ses.region);
  if (key && !/^[A-Z0-9]{16,128}$/.test(key)) throw new OwnProviderError("invalid-argument", "That does not look like an AWS access key ID.");
  if (secret && !/^[A-Za-z0-9/+=]{30,128}$/.test(secret)) throw new OwnProviderError("invalid-argument", "That does not look like an AWS secret access key.");
  if (Boolean(key) !== Boolean(secret) && key) throw new OwnProviderError("invalid-argument", "Enter the secret access key that belongs to this access key ID.");
  if (region && !REGION.test(region)) throw new OwnProviderError("invalid-argument", "Choose an AWS region.");
  if (key) out.access_key_id = key;
  if (secret) out.secret_access_key = secret;
  if (region) out.region = region;
  if (text(ses.configuration_set)) out.configuration_set = text(ses.configuration_set).slice(0, 64);
  if (text(ses.auth_mode)) out.auth_mode = text(ses.auth_mode).slice(0, 40);
  if (text(ses.identity_domain)) out.identity_domain = text(ses.identity_domain).toLowerCase().slice(0, 253);
  return out;
}

/** Which own provider a settings row sends with (emailProvider.ownProvider on the row's columns). */
export function ownProviderOf(row) {
  if (!row || row.mode !== "own") return null;
  const hasSes = Boolean(row.ses_key_id_enc && row.ses_secret_enc);
  const provider = String(row.provider || "").trim().toLowerCase();
  if (provider === "ses") return hasSes ? "ses" : null;
  if (provider === "sendgrid") return row.sendgrid_key_enc ? "sendgrid" : null;
  if (row.sendgrid_key_enc) return "sendgrid";
  return hasSes ? "ses" : null;
}

/* ---- SendGrid ---------------------------------------------------------------------------------------------------- */

const SG = "https://api.sendgrid.com";

export function createSendGridTransport({ apiKey, defaultFrom = "" }, { fetchImpl = fetch } = {}) {
  return {
    provider: "sendgrid",
    defaultFrom,
    defaultName: "",
    async send({ from, fromName, to, cc = [], bcc = [], replyTo, subject, html, text, headers = {}, tags = {}, attachments = [] }) {
      const customArgs = Object.fromEntries(Object.entries(tags).filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => [k, String(v).slice(0, 200)]));
      const body = {
        personalizations: [{ to: [{ email: to }], ...(cc.length ? { cc: cc.map((email) => ({ email })) } : {}), ...(bcc.length ? { bcc: bcc.map((email) => ({ email })) } : {}), ...(Object.keys(customArgs).length ? { custom_args: customArgs } : {}) }],
        from: { email: from || defaultFrom, ...(fromName ? { name: String(fromName).replace(/["\r\n<>]/g, "") } : {}) },
        ...(replyTo ? { reply_to: { email: replyTo } } : {}),
        subject,
        content: [...(text ? [{ type: "text/plain", value: text }] : []), ...(html ? [{ type: "text/html", value: html }] : [])],
        ...(Object.keys(headers).length ? { headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])) } : {}),
        ...(attachments.length ? { attachments: attachments.map((a) => ({ content: Buffer.from(a.content).toString("base64"), filename: a.filename || "attachment", type: a.contentType || "application/octet-stream", disposition: "attachment" })) } : {}),
      };
      let res;
      try {
        res = await fetchImpl(`${SG}/v3/mail/send`, { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
      } catch (err) {
        throw Object.assign(new Error(`Email not sent: could not reach SendGrid (${err?.message || "network error"}).`), { retryable: true, uncertain: true });
      }
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        const msg = String(json?.errors?.[0]?.message || `HTTP ${res.status}`);
        throw Object.assign(new Error(`Email not sent: SendGrid said ${msg.replace(/\.$/, "")}.`), {
          status: res.status, retryable: res.status === 429 || res.status >= 500, throttled: res.status === 429, permanent: res.status === 400 || res.status === 401 || res.status === 403,
        });
      }
      const id = (typeof res.headers?.get === "function" ? res.headers.get("x-message-id") : res.headers?.["x-message-id"]) || null;
      return { id, from: from || defaultFrom, provider: "sendgrid" };
    },
    async account() { return null; },
  };
}

export async function checkSendGridKey(apiKey, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(`${SG}/v3/user/account`, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10000) });
  } catch (err) {
    throw new OwnProviderError("unavailable", `Could not verify SendGrid key (${err?.message || "network error"}).`);
  }
  if (res.status === 200) return { valid: true };
  if (res.status === 401 || res.status === 403) throw new OwnProviderError("failed-precondition", "SendGrid rejected this API key - check it's correct and has at least 'Read' account access.");
  throw new OwnProviderError("unavailable", `Could not verify SendGrid key (HTTP ${res.status}).`);
}

/* ---- Amazon SES with the workspace's own keys -------------------------------------------------------------------- */

export function createOwnSesTransport({ accessKeyId, secretAccessKey, region, configurationSet, defaultFrom }, { fetchImpl = fetch } = {}) {
  const t = createSesTransport(
    { EMAIL_FROM: defaultFrom || "own-account@invalid.example", SES_REGION: region || SES_DEFAULT_REGION, ...(configurationSet ? { SES_CONFIGURATION_SET: configurationSet } : {}) },
    { fetchImpl, credentials: async () => ({ accessKeyId, secretAccessKey, sessionToken: null }) },
  );
  return t ? { ...t, defaultFrom: defaultFrom || "" } : null;
}

/** SES GetAccount with the given keys (SesV2EmailProvider.validateCredentials). */
export async function checkSesKeys({ accessKeyId, secretAccessKey, region }, { fetchImpl = fetch } = {}) {
  const r = region || SES_DEFAULT_REGION;
  const url = `https://email.${r}.amazonaws.com/v2/email/account`;
  const headers = signRequest({ method: "GET", url, body: "", region: r, service: "ses", credentials: { accessKeyId, secretAccessKey, sessionToken: null } });
  let res;
  try {
    res = await fetchImpl(url, { method: "GET", headers, signal: AbortSignal.timeout(10000) });
  } catch (err) {
    return { valid: false, code: "network", error: err?.message || "AWS SES did not answer." };
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { valid: false, code: res.status === 403 || res.status === 401 ? "credentials" : "unknown", error: String(json?.message || json?.Message || `HTTP ${res.status}`) };
  return {
    valid: true, sendingEnabled: Boolean(json.SendingEnabled), productionAccess: Boolean(json.ProductionAccessEnabled), reviewStatus: json.Details?.ReviewDetails?.Status || null,
    max24HourSend: json.SendQuota?.Max24HourSend || 0, maxSendRate: json.SendQuota?.MaxSendRate || 0, sentLast24Hours: json.SendQuota?.SentLast24Hours || 0,
  };
}

/* ---- the resolver the email service asks ------------------------------------------------------------------------- */

export function createOwnProviders(pool, { box, fetchImpl = fetch, ttlMs = 30000, now = () => Date.now() } = {}) {
  const cache = new Map();
  const open = (v) => (v && box?.configured ? box.open(v) : null);

  function senderFrom(row, level) {
    const provider = ownProviderOf(row);
    if (!provider) return null;
    const base = { level, provider, from: row.from_email || "", name: row.sender_name || null, replyTo: row.reply_to || null };
    try {
      if (provider === "sendgrid") {
        const apiKey = open(row.sendgrid_key_enc);
        if (!apiKey) return { ...base, problem: "The saved SendGrid key can't be read on this server. Enter it again in Settings > Email Services." };
        return { ...base, transport: createSendGridTransport({ apiKey, defaultFrom: base.from }, { fetchImpl }) };
      }
      const accessKeyId = open(row.ses_key_id_enc);
      const secretAccessKey = open(row.ses_secret_enc);
      if (!accessKeyId || !secretAccessKey) return { ...base, problem: "The saved AWS keys can't be read on this server. Enter them again in Settings > Email Services." };
      return { ...base, region: row.ses_region || SES_DEFAULT_REGION, transport: createOwnSesTransport({ accessKeyId, secretAccessKey, region: row.ses_region, configurationSet: row.ses_configuration_set, defaultFrom: base.from }, { fetchImpl }) };
    } catch {
      return { ...base, problem: "The saved keys of your own email account can't be read on this server. Enter them again in Settings > Email Services." };
    }
  }

  async function load(accountId) {
    if (!accountId) return null;
    const hit = cache.get(accountId);
    if (hit && hit.until > now()) return hit.value;
    const { rows: subs } = await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
    const agencyKey = subs[0]?.agency_id ? `agency_default:${subs[0].agency_id}` : null;
    const { rows } = await pool.query("SELECT * FROM email_sender_settings WHERE sub_account_id = ANY ($1::text[])", [[accountId, agencyKey].filter(Boolean)]);
    const own = rows.find((r) => r.sub_account_id === accountId) || null;
    const agency = rows.find((r) => r.sub_account_id !== accountId) || null;
    // the workspace's own record decides first: "platform" there means the platform, even when the agency has keys
    let value = null;
    if (own && own.mode === "own") value = senderFrom(own, "own");
    else if (!own || own.mode !== "platform") value = agency && agency.mode === "own" ? senderFrom(agency, "agency") : null;
    if (value && value.level === "agency" && own) value = { ...value, from: own.from_email || value.from, name: own.sender_name || value.name, replyTo: own.reply_to || value.replyTo };
    cache.set(accountId, { value, until: now() + ttlMs });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return value;
  }

  return { load, clear: (accountId) => (accountId ? cache.delete(accountId) : cache.clear()), box, fetchImpl };
}
