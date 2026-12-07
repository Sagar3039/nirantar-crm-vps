/**
 * Per-sub-account email sender identities on the VPS (Firebase EmailSettings + EmailDomain, platform SES mode;
 * functions/src/email.js createEmailIdentity / getEmailIdentityStatus / getEmailStatus / saveEmailSettings and
 * lib/emailDomains.js, lib/emailSender.js resolveSender).
 *
 * A workspace claims a domain; the platform's SES account creates the identity (Easy DKIM) and the page shows the
 * three DKIM CNAMEs, an ownership TXT (_nirantar.<domain> = nirantar-verify=<token>) and an optional DMARC record.
 * Verified = SES VerifiedForSendingStatus AND the TXT token in DNS. Unverified domains are re-checked by the worker
 * (startIdentityPoller, every 15 minutes for 7 days) and whenever the page asks.
 *
 * A workspace may also send through its OWN account (mode "own_ses" with its AWS keys, "own_sendgrid" with its API key;
 * src/email/ownProviders.js): saveEmailSettings seals the keys with CREDENTIALS_KEY, getEmailStatus only says whether
 * they are saved, and the validateSendGridKey / validateSesCredentials callables test typed or saved keys.
 *
 * AWS: the identity calls (ses:CreateEmailIdentity, ses:GetEmailIdentity, ses:DeleteEmailIdentity) use their OWN
 * credentials, SES_IDENTITY_ACCESS_KEY_ID / SES_IDENTITY_SECRET_ACCESS_KEY (or SES_IDENTITY_ROLE_ARN with
 * AWS_WEB_IDENTITY_TOKEN_FILE), else the platform's keyless role (AWS_ROLE_ARN + AWS_WEB_IDENTITY_TOKEN_FILE, the
 * role platform email uses), never the send-only key. With none of them the endpoints answer "not set up".
 * The role may only have ses:GetEmailIdentity: then a domain already verified in the platform's SES account can be
 * claimed and checked, and a new one answers "needs ses:CreateEmailIdentity" (docs/vps/MESSAGING_GAPS.md "Email domain verification").
 *
 * Ownership: verified = SES VerifiedForSendingStatus AND (the TXT token, OR ownership_waived: a platform admin claimed
 * a domain that is already verified in the platform's own SES account, OR the row was verified before - a verified
 * domain stays verified while SES says so, so "Check Again" never drops one an admin set up by hand).
 *
 * Sending: the platform sends as a send-only IAM user whose policy lists the From domains it may use. The server
 * mirrors that list in SES_SENDER_ALLOWED_DOMAINS (comma-separated; unset = not checked). A verified domain missing
 * from it is not used as From (mail goes from the platform sender instead of failing), the page says "Ask the
 * platform admin to allow sending from <domain>", and the platform admins get one notification per domain.
 */
import { BRAND } from "../lib/brand.js";
import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { withTx } from "../db/tx.js";
import { hit } from "../lib/rateLimit.js";
import { writeAudit } from "../admin/audit.js";
import { activeCaller } from "../admin/people.js";
import { isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { envCredentials, signRequest } from "../workflows/ses.js";
import { emailKey, isValidEmail } from "./service.js";
import { OwnProviderError, SES_DEFAULT_REGION, checkSendGridKey, checkSesKeys, cleanSesFields } from "./ownProviders.js";

export const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const SHARED = /^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|msn|icloud|me|mac|aol|proton|protonmail|zoho|gmx|mail|yandex|rediffmail)\.[a-z.]+$/;
export const DEFAULT_SENDER_NAME = BRAND.name;
const POLL_FOR_MS = 7 * 24 * 60 * 60 * 1000;

export class IdentityError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const bad = (m) => new IdentityError("invalid-argument", m);

/** "Info@Example.com" | "example.com" -> "example.com" (lower case) or throws. */
export function domainOf(v) {
  const s = String(v || "").trim().toLowerCase();
  const d = s.includes("@") ? s.split("@").pop() : s;
  if (!DOMAIN_RE.test(d)) throw bad("Enter a domain you own, like example.com.");
  if (SHARED.test(d)) throw bad("Use your own domain. Mailbox providers like Gmail or Outlook can't be verified for sending.");
  return d;
}

/** The DNS records the page shows (sesProvider dkim records + ownership + DMARC). */
export function dnsRecords(domain, dkimTokens = [], token = null) {
  return [
    ...dkimTokens.map((t) => ({ type: "CNAME", name: `${t}._domainkey.${domain}`, value: `${t}.dkim.amazonses.com` })),
    ...(token ? [{ type: "TXT", name: `_nirantar.${domain}`, value: `nirantar-verify=${token}` }] : []),
    { type: "TXT", name: `_dmarc.${domain}`, value: "v=DMARC1; p=none;", optional: true },
  ];
}

/**
 * The identity credentials, first found: the identity key / role, the platform's keyless role, else - READ ONLY - the
 * platform's send credentials (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY: the VPS's send-only IAM user). With those
 * the client only reads a domain's status (ses:GetEmailIdentity, which that user needs); it never creates or deletes.
 */
export function identityCredentials(env = process.env, { fetchImpl = fetch } = {}) {
  const own = envCredentials({
    AWS_ACCESS_KEY_ID: env.SES_IDENTITY_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.SES_IDENTITY_SECRET_ACCESS_KEY,
    AWS_ROLE_ARN: env.SES_IDENTITY_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE: env.SES_IDENTITY_ROLE_ARN ? env.AWS_WEB_IDENTITY_TOKEN_FILE : undefined,
  }, { fetchImpl });
  if (own) return { creds: own, source: "identity" };
  const role = envCredentials({ AWS_ROLE_ARN: env.AWS_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE: env.AWS_WEB_IDENTITY_TOKEN_FILE }, { fetchImpl });
  if (role) return { creds: role, source: "platform_role" };
  const sender = env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
    ? envCredentials({ AWS_ACCESS_KEY_ID: env.AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.AWS_SECRET_ACCESS_KEY, AWS_SESSION_TOKEN: env.AWS_SESSION_TOKEN }, { fetchImpl })
    : null;
  return sender ? { creds: sender, source: "platform_sender", readOnly: true } : null;
}

export const READ_PERMISSION_MESSAGE = "The server can't read this domain's status in Amazon SES: its AWS user needs the ses:GetEmailIdentity permission "
  + "(the platform admin adds it in AWS IAM). Sending is not affected.";

/** "a.com, B.com" -> Set(["a.com", "b.com"]), or null when unset (not checked). */
export function allowedSendingDomains(env = process.env) {
  const raw = String(env.SES_SENDER_ALLOWED_DOMAINS || "").trim();
  if (!raw) return null;
  return new Set(raw.split(",").map((d) => d.trim().toLowerCase()).filter(Boolean));
}

export const CREATE_PERMISSION_MESSAGE = "This domain isn't in the platform's Amazon SES account yet, and adding new domains isn't switched on: "
  + "the platform admin has to allow ses:CreateEmailIdentity for the server. Domains already verified in the platform's SES account work now.";

/** SES v2 identity calls with the identity credentials (identityCredentials). null when there are none. */
export function createSesIdentityClient(env = process.env, { fetchImpl = fetch, credentials } = {}) {
  const found = credentials !== undefined ? (credentials ? { creds: credentials, source: "identity" } : null) : identityCredentials(env, { fetchImpl });
  if (!found) return null;
  const creds = found.creds;
  const region = env.SES_REGION || "ap-southeast-2";
  const host = `https://email.${region}.amazonaws.com`;
  async function call(method, path, body = "") {
    const url = `${host}${path}`;
    const signed = signRequest({ method, url, body, region, service: "ses", credentials: await creds() });
    let res;
    try {
      res = await fetchImpl(url, { method, headers: signed, ...(method === "GET" || method === "DELETE" ? {} : { body }), signal: AbortSignal.timeout(15000) });
    } catch (err) {
      throw new IdentityError("unavailable", `Amazon SES could not be reached (${err?.message || "network error"}).`);
    }
    const json = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, json };
  }
  const fail = (r, what) => {
    const msg = String(r.json?.message || r.json?.Message || `HTTP ${r.status}`);
    if (r.status === 403) return new IdentityError("failed-precondition", `Amazon SES refused to ${what}: the platform's identity key is missing a permission (${msg}).`);
    return new IdentityError(r.status >= 500 || r.status === 429 ? "unavailable" : "failed-precondition", `Amazon SES could not ${what}: ${msg}`);
  };
  return {
    region,
    source: found.source,
    readOnly: found.readOnly === true,
    async createIdentity(domain) {
      if (found.readOnly) throw new IdentityError("failed-precondition", CREATE_PERMISSION_MESSAGE);
      const r = await call("POST", "/v2/email/identities", JSON.stringify({ EmailIdentity: domain }));
      if (r.status === 403) throw new IdentityError("failed-precondition", CREATE_PERMISSION_MESSAGE);
      if (!r.ok && !(r.status === 400 && /AlreadyExists/i.test(String(r.json?.__type || r.json?.code || r.json?.message || ""))) && r.status !== 409) throw fail(r, "create the domain");
      return this.getIdentity(domain);
    },
    async getIdentity(domain) {
      const r = await call("GET", `/v2/email/identities/${encodeURIComponent(domain)}`);
      if (r.status === 404) return null;
      if (r.status === 403) throw new IdentityError("failed-precondition", READ_PERMISSION_MESSAGE);
      if (!r.ok) throw fail(r, "check the domain");
      const dk = r.json?.DkimAttributes || {};
      return { verified: r.json?.VerifiedForSendingStatus === true, dkim_status: dk.Status || null, dkim_tokens: Array.isArray(dk.Tokens) ? dk.Tokens : [] };
    },
    async deleteIdentity(domain) {
      if (found.readOnly) throw new IdentityError("failed-precondition", CREATE_PERMISSION_MESSAGE);
      const r = await call("DELETE", `/v2/email/identities/${encodeURIComponent(domain)}`);
      if (!r.ok && r.status !== 404) throw fail(r, "remove the domain");
      return true;
    },
  };
}

/** The TXT ownership check (injectable resolver for tests). */
export async function ownershipOk(domain, token, resolver = resolveTxt) {
  try {
    const recs = await resolver(`_nirantar.${domain}`);
    return recs.some((parts) => (Array.isArray(parts) ? parts.join("") : String(parts)).trim() === `nirantar-verify=${token}`);
  } catch {
    return false;
  }
}

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const AGENCY_PREFIX = "agency_default";
const AGENCY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const agencyKey = (agencyId) => (agencyId ? `agency_default:${agencyId}` : null);

/** The sending side: what From / name / Reply-To a sub-account's email gets (emailSender.resolveSender, platform). */
export function createSenderResolver(pool, { ttlMs = 30000, now = () => Date.now(), env = process.env } = {}) {
  const cache = new Map();
  async function load(accountId) {
    const hitc = cache.get(accountId);
    if (hitc && hitc.until > now()) return hitc.value;
    const { rows: subRows } = await pool.query("SELECT agency_id, name, email, data FROM sub_accounts WHERE id = $1", [accountId]);
    const sub = subRows[0] || null;
    const keys = [accountId, agencyKey(sub?.agency_id)].filter(Boolean);
    const { rows: settings } = await pool.query("SELECT * FROM email_sender_settings WHERE sub_account_id = ANY ($1::text[])", [keys]);
    const own = settings.find((s) => s.sub_account_id === accountId) || null;
    const agency = settings.find((s) => s.sub_account_id !== accountId) || null;
    const { rows: domains } = await pool.query("SELECT domain FROM email_domains WHERE verified AND owner_key = ANY ($1::text[])", [keys]);
    const value = {
      fromEmail: emailKey(own?.from_email || agency?.from_email || "") || null,
      senderName: own?.sender_name || agency?.sender_name || sub?.name || sub?.data?.friendly_business_name || sub?.data?.business_name || null,
      ownName: own?.sender_name || agency?.sender_name || null, // what a send without its own name uses
      replyTo: own?.reply_to || agency?.reply_to || null,
      subEmail: sub?.email || null,
      // a domain the send-only IAM user may not send from is not used as From (SES would refuse every email)
      verified: new Set(domains.map((d) => d.domain).filter((d) => !allowedSendingDomains(env) || allowedSendingDomains(env).has(d))),
    };
    cache.set(accountId, { value, until: now() + ttlMs });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return value;
  }
  return { load, clear: (accountId) => (accountId ? cache.delete(accountId) : cache.clear()) };
}

/* ---- the callables -------------------------------------------------------------------------------------------- */

export function emailIdentityRoutes(api, { pool, HttpError, guard, email, identityClient, resolver = resolveTxt, senders, ownProviders = undefined, env = process.env, notifyAdmins = notifyPlatformAdmins }) {
  const allowList = () => allowedSendingDomains(env);
  const own_ = ownProviders !== undefined ? ownProviders : email?.ownProviders || null;
  const fromDefault = () => email?.defaultFrom || "";
  const platformDomain = () => String(fromDefault()).split("@")[1] || "";
  const wrap = (fn) => async (req) => {
    try {
      return await fn(req, req.body || {});
    } catch (err) {
      if (err instanceof IdentityError || err instanceof OwnProviderError) throw new HttpError({ "invalid-argument": 400, "failed-precondition": 412, unavailable: 503, "already-exists": 409, "permission-denied": 403, "not-found": 404, "resource-exhausted": 429 }[err.code] || 400, err.code, err.message);
      throw err;
    }
  };
  const ctxFor = async (req, d, admin) => {
    const id = String(d.subAccountId || d.accountId || "");
    if (id.startsWith(AGENCY_PREFIX)) return agencyCtx(req, id, d);
    return guard(req, id, { module: "conversations", action: admin ? "edit" : "view", admin });
  };

  /**
   * Agency-level email settings (Agency Settings > Email Services, Agency Launchpad): the `agency_default:<agencyId>`
   * row that sub-accounts without their own settings fall back to (createSenderResolver / ownProviders). Like the
   * agency Twilio record (src/phone/agencyRoutes.js keyFor): an agency owner always works on their own agency's row
   * ("agency_default" or "agency_default:<own agency>"); a platform admin on the agency named (agencyId in the payload
   * or the key), else their own agency. Anyone else: 403. -> a ctx shaped like guard()'s, accountId = the row key.
   */
  async function agencyCtx(req, raw, d) {
    let c;
    try { c = await activeCaller(pool, req); } catch (err) {
      if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
      throw err;
    }
    const platform = isPlatformAdmin(c.profile);
    if (!platform && !isAgencyOwner(c.profile)) throw new HttpError(403, "permission-denied", "Agency email settings require the agency owner or a platform admin.");
    const named = raw.startsWith(`${AGENCY_PREFIX}:`) ? raw.slice(AGENCY_PREFIX.length + 1) : (typeof d.agencyId === "string" ? d.agencyId : "");
    if (named && !AGENCY_ID.test(named)) throw new HttpError(400, "invalid-argument", "agencyId is not valid.");
    const own = c.profile?.agency_id || null;
    if (raw !== AGENCY_PREFIX && !named) throw new HttpError(400, "invalid-argument", "accountId is required.");
    if (!platform && named && named !== own) throw new HttpError(403, "permission-denied", "You do not have access to this agency.");
    const agencyId = (platform ? named || own : own) || null;
    if (!agencyId) throw new HttpError(400, "invalid-argument", "Choose an agency first.");
    const key = `${AGENCY_PREFIX}:${agencyId}`;
    return {
      uid: c.uid, token: c.token, profile: c.profile, accountId: key, agencyLevel: true, subAccount: { id: key, agency_id: agencyId },
      actor: { type: "user", id: c.uid, name: c.profile?.full_name || c.profile?.name || c.token?.email || null, source: "web" },
    };
  }
  // an agency row changes every sub-account that falls back to it: forget them all
  const clearFor = (ctx) => { senders?.clear(ctx.agencyLevel ? undefined : ctx.accountId); own_?.clear(ctx.agencyLevel ? undefined : ctx.accountId); };

  async function check(row) {
    if (!identityClient) return row;
    const ses = await identityClient.getIdentity(row.domain).catch((err) => ({ error: err.message }));
    if (ses?.error) {
      // SES could not be asked (a missing permission, a network error): say so, but never drop a verified domain for it
      const { rows } = await pool.query("UPDATE email_domains SET checked_at = now(), last_error = $2, updated_at = now() WHERE domain = $1 RETURNING *", [row.domain, String(ses.error).slice(0, 500)]);
      return rows[0] || row;
    }
    const owned = await ownershipOk(row.domain, row.token, resolver);
    const sesVerified = Boolean(ses && !ses.error && ses.verified);
    // a verified row (an admin's, or one verified before) stays verified while SES says so: no TXT needed again
    const verified = sesVerified && (owned || row.ownership_waived === true || row.verified === true);
    const { rows } = await pool.query(
      `UPDATE email_domains SET ses_verified = $2, ownership_ok = $3, verified = $4, dkim_status = coalesce($5, dkim_status), dkim_tokens = CASE WHEN cardinality($6::text[]) > 0 THEN $6 ELSE dkim_tokens END,
              verified_at = CASE WHEN $4 AND NOT verified THEN now() ELSE verified_at END, checked_at = now(), last_error = $7, updated_at = now()
        WHERE domain = $1 RETURNING *`,
      [row.domain, sesVerified, owned, verified, ses?.dkim_status || null, ses?.dkim_tokens || [], ses?.error || (ses ? null : "Not created in Amazon SES yet.")],
    );
    senders?.clear();
    if (rows[0]) await alertIfNotAllowed(rows[0]);
    return rows[0];
  }
  /** null = fine (or not checked); else what the page says about sending from this verified domain. */
  const sendingNote = (row) => {
    const list = allowList();
    if (!row?.verified || !list || list.has(row.domain)) return null;
    return `Ask the platform admin to allow sending from ${row.domain}. Until then your emails go out from the platform's sender.`;
  };
  async function alertIfNotAllowed(row) {
    if (!sendingNote(row) || row.sending_alert_at) return;
    const { rows } = await pool.query("UPDATE email_domains SET sending_alert_at = now() WHERE domain = $1 AND sending_alert_at IS NULL RETURNING domain", [row.domain]);
    if (!rows.length) return; // another check told them already
    await notifyAdmins(pool, row).catch(() => null);
  }
  const ownershipDone = (row) => row.ownership_ok || row.ownership_waived === true || (row.verified && row.ses_verified);
  const view = (row) => ({
    identity: row.domain, name: row.domain, verified: row.verified, verifiedForSendingStatus: row.ses_verified, dkim_status: row.dkim_status || null,
    ownership: { verified: Boolean(ownershipDone(row)), name: `_nirantar.${row.domain}`, value: `nirantar-verify=${row.token}`, waived: !row.ownership_ok && Boolean(ownershipDone(row)) },
    records: dnsRecords(row.domain, row.dkim_tokens || [], ownershipDone(row) && !row.ownership_ok ? null : row.token), checked_at: iso(row.checked_at), error: row.last_error || null,
    sending: { allowed: !sendingNote(row), note: sendingNote(row) },
  });

  api.post("/callables/createEmailIdentity", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, true);
    const own = await own_?.load(ctx.accountId).catch(() => null);
    if (own) throw new IdentityError("failed-precondition", own.provider === "ses" ? "This workspace sends with its own AWS account: verify the domain in your AWS console (Amazon SES > Identities)." : "This workspace sends with its own SendGrid account: verify the domain there.");
    if (!identityClient) throw new IdentityError("failed-precondition", "Domain verification isn't set up on this server yet (the platform admin adds the SES identity key). Emails still go out from the platform sender.");
    const domain = domainOf(d.domainOrEmail);
    if (domain === platformDomain()) throw bad("That is the platform's own sending domain. Use your business domain.");
    if (!(await hit(pool, "email_domain", ctx.accountId, 6)).ok) throw new IdentityError("resource-exhausted", "Too many attempts. Try again in a minute.");
    // already in the platform's SES account (and verified there)? Then no CreateEmailIdentity is needed, and a
    // platform admin's claim needs no TXT: SES only verifies a domain when its DKIM records are in that domain's DNS.
    const existing = await identityClient.getIdentity(domain);
    const waive = Boolean(existing?.verified && isPlatformAdmin(ctx.profile));
    const row = await withTx(pool, ctx.actor, async (db) => {
      const cur = (await db.query("SELECT * FROM email_domains WHERE domain = $1 FOR UPDATE", [domain])).rows[0];
      if (cur && cur.owner_key !== ctx.accountId && cur.verified) throw new IdentityError("already-exists", "This domain is already verified by another workspace.");
      const token = cur && cur.owner_key === ctx.accountId && cur.token ? cur.token : randomBytes(16).toString("hex");
      const { rows } = await db.query(
        `INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, claimed_by, ownership_waived) VALUES ($1, $2, $2, $3, $4, $5, $6)
         ON CONFLICT (domain) DO UPDATE SET owner_key = EXCLUDED.owner_key, sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, token = EXCLUDED.token,
           claimed_by = EXCLUDED.claimed_by, claimed_at = CASE WHEN email_domains.owner_key = EXCLUDED.owner_key THEN email_domains.claimed_at ELSE now() END,
           verified = CASE WHEN email_domains.owner_key = EXCLUDED.owner_key THEN email_domains.verified ELSE false END,
           ownership_waived = CASE WHEN email_domains.owner_key = EXCLUDED.owner_key THEN email_domains.ownership_waived OR $6 ELSE $6 END, updated_at = now()
         RETURNING *`,
        [domain, ctx.accountId, ctx.subAccount?.agency_id || null, token, ctx.uid, waive],
      );
      await db.query(
        `INSERT INTO email_sender_settings (sub_account_id, agency_id, domain, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (sub_account_id) DO UPDATE SET domain = EXCLUDED.domain, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [ctx.accountId, ctx.subAccount?.agency_id || null, domain, ctx.uid],
      );
      await writeAudit(db, { agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "settings.email_domain_added", targetType: "email_domain", targetId: domain, summary: `Started verifying ${domain} for email`, metadata: { domain } });
      return rows[0];
    });
    const ses = existing || await identityClient.createIdentity(domain);
    if (ses?.dkim_tokens?.length) await pool.query("UPDATE email_domains SET dkim_tokens = $2, dkim_status = $3 WHERE domain = $1", [domain, ses.dkim_tokens, ses.dkim_status]);
    return view(await check({ ...row, dkim_tokens: ses?.dkim_tokens || row.dkim_tokens }));
  }));

  api.post("/callables/getEmailIdentityStatus", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, false);
    let domain = d.domainOrEmail ? domainOf(d.domainOrEmail) : null;
    if (!domain) {
      const s = (await pool.query("SELECT domain, from_email FROM email_sender_settings WHERE sub_account_id = $1", [ctx.accountId])).rows[0];
      domain = s?.domain || (s?.from_email ? String(s.from_email).split("@")[1] : null);
    }
    if (!domain) return { identity: null, verified: false, records: [] };
    const row = (await pool.query("SELECT * FROM email_domains WHERE domain = $1", [domain])).rows[0];
    if (!row || row.owner_key !== ctx.accountId) return { identity: domain, name: domain, verified: false, dkim_status: null, records: [], claimed: false };
    return view(await check(row));
  }));

  async function status(ctx) {
    const s = (await pool.query("SELECT * FROM email_sender_settings WHERE sub_account_id = $1", [ctx.accountId])).rows[0] || null;
    const eff = senders ? await senders.load(ctx.accountId) : null;
    const own = own_ ? await own_.load(ctx.accountId).catch(() => null) : null;
    const keys = {
      has_sendgrid_key: Boolean(s?.sendgrid_key_enc),
      ses: { auth_mode: s?.ses_key_id_enc ? "byo_keys" : "platform", region: s?.ses_region || (s?.ses_key_id_enc ? SES_DEFAULT_REGION : identityClient?.region || null), identity_domain: s?.ses_identity_domain || s?.domain || null, has_custom_keys: Boolean(s?.ses_key_id_enc && s?.ses_secret_enc) },
      own_accounts_available: Boolean(own_?.box?.configured),
    };
    if (own) {
      // its own SES / SendGrid account carries the mail (the provider checks the From address, not this server)
      return {
        provider: own.provider, mode: own.provider === "ses" ? "own_ses" : "own_sendgrid", level: own.level, connected: !own.problem, inherited: own.level !== "own", platform_available: Boolean(email),
        from_email: s?.from_email || "", sender_name: s?.sender_name || "", reply_to: s?.reply_to || "",
        effective_from: own.from || "", effective_name: own.name || eff?.senderName || DEFAULT_SENDER_NAME, effective_reply_to: own.replyTo || "",
        problem: own.problem || (own.from ? null : "Add the From address your own email account sends from."),
        domain: { name: s?.ses_identity_domain || null, verified: false, dkim_status: null, records: [] },
        domain_verification_available: false, ...keys,
      };
    }
    const d = s?.domain ? (await pool.query("SELECT * FROM email_domains WHERE domain = $1 AND owner_key = $2", [s.domain, ctx.accountId])).rows[0] : null;
    const wanted = eff?.fromEmail || null;
    const ownFrom = wanted && (eff.verified.has(wanted.split("@")[1]) || wanted.split("@")[1] === platformDomain());
    return {
      provider: "ses", mode: "platform", level: s ? "own" : "platform", connected: Boolean(email), inherited: !s, platform_available: Boolean(email),
      from_email: s?.from_email || "", sender_name: s?.sender_name || "", reply_to: s?.reply_to || "",
      effective_from: ownFrom ? wanted : fromDefault(), effective_name: eff?.senderName || DEFAULT_SENDER_NAME,
      effective_reply_to: ownFrom ? eff?.replyTo || "" : eff?.replyTo || wanted || eff?.subEmail || "",
      problem: email ? null : "Email isn't set up yet. The platform admin has to connect AWS in Platform Settings > Email.",
      domain: d ? { name: d.domain, verified: d.verified, dkim_status: d.dkim_status, records: d.verified ? [] : dnsRecords(d.domain, d.dkim_tokens || [], d.token), sending: { allowed: !sendingNote(d), note: sendingNote(d) } } : { name: s?.domain || null, verified: false, dkim_status: null, records: [] },
      domain_verification_available: Boolean(identityClient),
      ...keys,
    };
  }

  api.post("/callables/getEmailStatus", wrap(async (req, d) => status(await ctxFor(req, d, false))));

  api.post("/callables/saveEmailSettings", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, true);
    // emailSettings "wanted" (functions/src/email.js): an explicit mode, else what the provider / keys say, else unchanged
    const ses = d.ses && typeof d.ses === "object" ? cleanSesFields(d.ses) : null;
    const apiKey = typeof d.api_key === "string" ? d.api_key.trim() : "";
    const wanted = ["platform", "own_ses", "own_sendgrid"].includes(d.mode) ? d.mode
      : d.provider === "sendgrid" ? "own_sendgrid"
        : d.provider === "ses" ? (ses?.access_key_id || ses?.auth_mode === "byo_keys" ? "own_ses" : ses?.auth_mode === "platform_managed" ? "platform" : null)
          : null;
    const sealing = Boolean((wanted === "own_ses" && ses?.access_key_id) || (wanted === "own_sendgrid" && apiKey));
    const box = own_?.box;
    if (sealing && !box?.configured) throw new IdentityError("failed-precondition", "Own email accounts can't be saved on this server yet (CREDENTIALS_KEY is not set). Use the platform sender.");
    if (apiKey && apiKey.length > 300) throw bad("That does not look like a SendGrid API key.");
    const fromEmail = d.from_email === undefined ? undefined : emailKey(d.from_email);
    if (fromEmail && !isValidEmail(fromEmail)) throw bad("Enter a valid From address.");
    const replyTo = d.reply_to === undefined ? undefined : emailKey(d.reply_to);
    if (replyTo && !isValidEmail(replyTo)) throw bad("Enter a valid Reply-To address.");
    const name = d.sender_name === undefined ? undefined : String(d.sender_name || "").replace(/[\r\n"<>]/g, " ").trim().slice(0, 100);
    await withTx(pool, ctx.actor, async (db) => {
      const cur = (await db.query("SELECT * FROM email_sender_settings WHERE sub_account_id = $1 FOR UPDATE", [ctx.accountId])).rows[0] || {};
      const next = { from_email: fromEmail === undefined ? cur.from_email || null : fromEmail || null, sender_name: name === undefined ? cur.sender_name || null : name || null, reply_to: replyTo === undefined ? cur.reply_to || null : replyTo || null };
      // keys: typed ones are sealed, blank ones keep what is saved; "platform" keeps them saved but unused
      const k = {
        mode: wanted === "platform" ? "platform" : wanted ? "own" : cur.mode || null,
        provider: wanted === "own_ses" ? "ses" : wanted === "own_sendgrid" ? "sendgrid" : cur.provider || null,
        sendgrid_key_enc: wanted === "own_sendgrid" && apiKey ? box.seal(apiKey) : cur.sendgrid_key_enc || null,
        ses_key_id_enc: wanted === "own_ses" && ses?.access_key_id ? box.seal(ses.access_key_id) : cur.ses_key_id_enc || null,
        ses_secret_enc: wanted === "own_ses" && ses?.secret_access_key ? box.seal(ses.secret_access_key) : cur.ses_secret_enc || null,
        ses_region: (wanted === "own_ses" && ses?.region) || cur.ses_region || null,
        ses_configuration_set: (wanted === "own_ses" && ses?.configuration_set) || cur.ses_configuration_set || null,
        ses_identity_domain: (wanted === "own_ses" && ses?.identity_domain) || cur.ses_identity_domain || null,
      };
      if (wanted === "own_ses" && !(k.ses_key_id_enc && k.ses_secret_enc)) throw bad("Enter the AWS access key ID and secret access key.");
      if (wanted === "own_sendgrid" && !k.sendgrid_key_enc) throw bad("Enter the SendGrid API key.");
      await db.query(
        `INSERT INTO email_sender_settings (sub_account_id, agency_id, from_email, sender_name, reply_to, domain, updated_by, mode, provider, sendgrid_key_enc, ses_key_id_enc, ses_secret_enc, ses_region, ses_configuration_set, ses_identity_domain)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         ON CONFLICT (sub_account_id) DO UPDATE SET from_email = EXCLUDED.from_email, sender_name = EXCLUDED.sender_name, reply_to = EXCLUDED.reply_to,
           domain = coalesce(email_sender_settings.domain, EXCLUDED.domain), updated_by = EXCLUDED.updated_by, updated_at = now(), mode = EXCLUDED.mode, provider = EXCLUDED.provider,
           sendgrid_key_enc = EXCLUDED.sendgrid_key_enc, ses_key_id_enc = EXCLUDED.ses_key_id_enc, ses_secret_enc = EXCLUDED.ses_secret_enc, ses_region = EXCLUDED.ses_region,
           ses_configuration_set = EXCLUDED.ses_configuration_set, ses_identity_domain = EXCLUDED.ses_identity_domain`,
        [ctx.accountId, ctx.subAccount?.agency_id || null, next.from_email, next.sender_name, next.reply_to, next.from_email ? next.from_email.split("@")[1] : null, ctx.uid,
          k.mode, k.provider, k.sendgrid_key_enc, k.ses_key_id_enc, k.ses_secret_enc, k.ses_region, k.ses_configuration_set, k.ses_identity_domain],
      );
      // never the keys themselves: which account carries the mail, and whether keys changed
      const meta = { ...next, mode: k.mode, provider: k.provider, keys_changed: sealing };
      await writeAudit(db, { agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "settings.email_settings_updated", targetType: "sub_account", targetId: ctx.accountId, summary: "Changed email sender settings", metadata: meta });
    });
    clearFor(ctx);
    return { success: true, ...(await status(ctx)) };
  }));

  /** A saved key of this workspace (or, for SendGrid, the agency's it inherits), opened; null when none. */
  async function savedKeys(accountId) {
    const box = own_?.box;
    if (!box?.configured) return {};
    const { rows: subs } = await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
    const keys = [accountId, subs[0]?.agency_id ? `agency_default:${subs[0].agency_id}` : null].filter(Boolean);
    const { rows } = await pool.query("SELECT * FROM email_sender_settings WHERE sub_account_id = ANY ($1::text[])", [keys]);
    const mine = rows.find((r) => r.sub_account_id === accountId) || null;
    const agency = rows.find((r) => r.sub_account_id !== accountId) || null;
    const open = (v) => { try { return v ? box.open(v) : null; } catch { return null; } };
    return {
      sendgrid: open(mine?.sendgrid_key_enc) || (!mine?.sendgrid_key_enc ? open(agency?.sendgrid_key_enc) : null),
      ses: mine?.ses_key_id_enc ? { access_key_id: open(mine.ses_key_id_enc), secret_access_key: open(mine.ses_secret_enc), region: mine.ses_region || null } : null,
    };
  }

  // Checks a typed (or the saved) SendGrid key without sending an email. Anyone in the sub-account, like Firebase.
  api.post("/callables/validateSendGridKey", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, false);
    const apiKey = (typeof d.api_key === "string" ? d.api_key.trim() : "") || (await savedKeys(ctx.accountId)).sendgrid;
    if (!apiKey) throw bad("No SendGrid API key to test - enter one first.");
    return checkSendGridKey(apiKey, { fetchImpl: own_?.fetchImpl || fetch });
  }));

  // Checks typed (or the saved) AWS keys: sending limits and sandbox state. Only the workspace's own keys; admins.
  api.post("/callables/validateSesCredentials", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, true);
    const typed = cleanSesFields({ access_key_id: d.access_key_id, secret_access_key: d.secret_access_key, region: d.region });
    const saved = typed.access_key_id ? null : (await savedKeys(ctx.accountId)).ses;
    const keys = typed.access_key_id ? typed : saved;
    if (!keys?.access_key_id || !keys?.secret_access_key) throw bad("Enter the AWS keys to test first.");
    if (!(await hit(pool, "email_key_check", ctx.accountId, 10)).ok) throw new IdentityError("resource-exhausted", "Too many attempts. Try again in a minute.");
    const result = await checkSesKeys({ accessKeyId: keys.access_key_id, secretAccessKey: keys.secret_access_key, region: typed.region || keys.region }, { fetchImpl: own_?.fetchImpl || fetch });
    if (!result.valid) throw new IdentityError("failed-precondition", `AWS did not accept these keys: ${result.error}`);
    return result;
  }));

  return { check };
}

/** Status polling: unverified domains claimed in the last 7 days, re-checked every `everyMs`. */
export function startIdentityPoller(pool, { identityClient, resolver = resolveTxt, senders = null, everyMs = 15 * 60 * 1000, log = () => {} } = {}) {
  if (!identityClient) return { stop() {}, async runOnce() { return 0; } };
  async function runOnce() {
    const { rows } = await pool.query(
      "SELECT * FROM email_domains WHERE NOT verified AND claimed_at > now() - make_interval(secs => $1) AND (checked_at IS NULL OR checked_at < now() - interval '10 minutes') ORDER BY checked_at NULLS FIRST LIMIT 50",
      [POLL_FOR_MS / 1000],
    );
    let verified = 0;
    for (const row of rows) {
      const ses = await identityClient.getIdentity(row.domain).catch((err) => ({ error: err.message }));
      const owned = await ownershipOk(row.domain, row.token, resolver);
      const ok = Boolean(ses && !ses.error && ses.verified && (owned || row.ownership_waived === true));
      if (ok) verified += 1;
      await pool.query(
        `UPDATE email_domains SET ses_verified = $2, ownership_ok = $3, verified = $4, dkim_status = coalesce($5, dkim_status), checked_at = now(),
                verified_at = CASE WHEN $4 THEN now() ELSE verified_at END, last_error = $6, updated_at = now() WHERE domain = $1`,
        [row.domain, Boolean(ses?.verified), owned, ok, ses?.dkim_status || null, ses?.error || null],
      );
    }
    if (verified) senders?.clear();
    return verified;
  }
  const timer = setInterval(() => runOnce().catch((e) => log(`[email] domain check failed: ${e.message}`)), everyMs);
  return { stop: () => clearInterval(timer), runOnce };
}

/** Firebase emailProvider.ownProvider on an EmailSettings document: "ses" | "sendgrid" | null. */
export function firestoreOwnProvider(d) {
  if (!d || d.mode === "platform") return null;
  const hasSes = Boolean(d.ses?.access_key_id && d.ses?.secret_access_key);
  const named = String(d.provider || "").trim().toLowerCase();
  if (named === "ses") return hasSes ? "ses" : null;
  if (named === "sendgrid") return d.api_key ? "sendgrid" : null;
  if (d.api_key) return "sendgrid";
  return hasSes ? "ses" : null;
}

/**
 * The importer: EmailSettings documents. The workspace's own SendGrid key / AWS keys (stored in clear in Firestore) are
 * sealed with the target's CREDENTIALS_KEY (`box`); a document with keys and no key to seal them is refused.
 * mode: "platform" stays, a document whose own account Firebase would use becomes "own", anything else NULL (inherits).
 */
export async function upsertEmailSettingsDoc(db, d, { box = null } = {}) {
  if (!d?.sub_account_id) return;
  const ses = d.ses && typeof d.ses === "object" ? d.ses : {};
  const hasKeys = Boolean(d.api_key || ses.access_key_id || ses.secret_access_key);
  if (hasKeys && !box?.configured) throw new Error("CREDENTIALS_KEY is not set: own email keys cannot be stored.");
  const own = firestoreOwnProvider(d);
  const mode = d.mode === "platform" ? "platform" : own ? "own" : null;
  const seal = (v) => (v ? box.seal(String(v)) : null);
  await db.query(
    `INSERT INTO email_sender_settings (sub_account_id, agency_id, from_email, sender_name, reply_to, domain, updated_at, mode, provider, sendgrid_key_enc, ses_key_id_enc, ses_secret_enc, ses_region, ses_configuration_set, ses_identity_domain)
     VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()), $8, $9, $10, $11, $12, $13, $14, $15)
     ON CONFLICT (sub_account_id) DO UPDATE SET from_email = EXCLUDED.from_email, sender_name = EXCLUDED.sender_name, reply_to = EXCLUDED.reply_to, domain = EXCLUDED.domain, updated_at = EXCLUDED.updated_at,
       mode = EXCLUDED.mode, provider = EXCLUDED.provider, sendgrid_key_enc = EXCLUDED.sendgrid_key_enc, ses_key_id_enc = EXCLUDED.ses_key_id_enc, ses_secret_enc = EXCLUDED.ses_secret_enc,
       ses_region = EXCLUDED.ses_region, ses_configuration_set = EXCLUDED.ses_configuration_set, ses_identity_domain = EXCLUDED.ses_identity_domain`,
    [d.sub_account_id, d.agency_id || null, d.from_email || null, d.sender_name || null, d.reply_to || null, d.domain || ses.identity_domain || null, d.updated_at || null,
      mode, own || (d.provider ? String(d.provider).toLowerCase().slice(0, 20) : null), hasKeys ? seal(d.api_key) : null, hasKeys ? seal(ses.access_key_id) : null, hasKeys ? seal(ses.secret_access_key) : null,
      ses.region || null, ses.configuration_set || null, ses.identity_domain || null],
  );
}
export async function upsertEmailDomainDoc(db, domain, d) {
  await db.query(
    `INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, verified, dkim_status, claimed_by, claimed_at, checked_at)
     VALUES (lower($1), $2, $3, $4, $5, false, $6, $7, coalesce($8::timestamptz, now()), $9)
     ON CONFLICT (domain) DO UPDATE SET owner_key = EXCLUDED.owner_key, token = EXCLUDED.token, dkim_status = EXCLUDED.dkim_status`,
    // verified starts false: the VPS re-checks SES and DNS itself before a domain is used as a From
    [domain, d.owner_key, d.sub_account_id || null, d.agency_id || null, d.token, d.dkim_status || null, d.claimed_by || null, d.claimed_at || null, d.checked_at || null],
  );
}

/** Tells every active platform admin (in-app notification) that a verified domain is not on the sending list yet. */
export async function notifyPlatformAdmins(pool, row) {
  const { writeNotification } = await import("../admin/extras.js");
  const { getUserDoc } = await import("../repo/tenancy.js");
  const { rows } = await pool.query("SELECT id FROM users WHERE status = 'active' AND role IN ('platform_admin', 'platformAdmin') LIMIT 50");
  for (const { id } of rows) {
    const user = await getUserDoc(pool, id).catch(() => null);
    if (!user) continue;
    await writeNotification(pool, { ...user, uid: id }, {
      type: "email_domain_sending", sub_account_id: String(row.owner_key || "").startsWith("agency_default") ? null : row.owner_key, agency_id: row.agency_id || null,
      title: `Allow sending from ${row.domain}`,
      body: `A workspace verified ${row.domain}. Add it to the From domains of IAM user nirantar-vps-ses-sender and to SES_SENDER_ALLOWED_DOMAINS, then restart the API.`,
      link: "/platform/settings", extra: { domain: row.domain },
    }, `email_domain_sending_${row.domain}_${id}`);
  }
}
