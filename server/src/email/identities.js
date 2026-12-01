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
 * AWS: the identity calls (ses:CreateEmailIdentity, ses:GetEmailIdentity, ses:DeleteEmailIdentity) use their OWN
 * credentials, SES_IDENTITY_ACCESS_KEY_ID / SES_IDENTITY_SECRET_ACCESS_KEY (or SES_IDENTITY_ROLE_ARN with
 * AWS_WEB_IDENTITY_TOKEN_FILE), never the send-only key. Without them the endpoints answer "not set up"
 * (docs/vps/MESSAGING_GAPS.md has the IAM policy the owner adds). Sending keeps the send-only key.
 */
import { BRAND } from "../lib/brand.js";
import { randomBytes } from "node:crypto";
import { resolveTxt } from "node:dns/promises";
import { withTx } from "../db/tx.js";
import { hit } from "../lib/rateLimit.js";
import { writeAudit } from "../admin/audit.js";
import { envCredentials, signRequest } from "../workflows/ses.js";
import { emailKey, isValidEmail } from "./service.js";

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

/** SES v2 identity calls with the identity-only credentials. null when they are not configured. */
export function createSesIdentityClient(env = process.env, { fetchImpl = fetch, credentials } = {}) {
  const creds = credentials !== undefined ? credentials : envCredentials({
    AWS_ACCESS_KEY_ID: env.SES_IDENTITY_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: env.SES_IDENTITY_SECRET_ACCESS_KEY,
    AWS_ROLE_ARN: env.SES_IDENTITY_ROLE_ARN, AWS_WEB_IDENTITY_TOKEN_FILE: env.SES_IDENTITY_ROLE_ARN ? env.AWS_WEB_IDENTITY_TOKEN_FILE : undefined,
  }, { fetchImpl });
  if (!creds) return null;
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
    async createIdentity(domain) {
      const r = await call("POST", "/v2/email/identities", JSON.stringify({ EmailIdentity: domain }));
      if (!r.ok && !(r.status === 400 && /AlreadyExists/i.test(String(r.json?.__type || r.json?.code || r.json?.message || ""))) && r.status !== 409) throw fail(r, "create the domain");
      return this.getIdentity(domain);
    },
    async getIdentity(domain) {
      const r = await call("GET", `/v2/email/identities/${encodeURIComponent(domain)}`);
      if (r.status === 404) return null;
      if (!r.ok) throw fail(r, "check the domain");
      const dk = r.json?.DkimAttributes || {};
      return { verified: r.json?.VerifiedForSendingStatus === true, dkim_status: dk.Status || null, dkim_tokens: Array.isArray(dk.Tokens) ? dk.Tokens : [] };
    },
    async deleteIdentity(domain) {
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
const agencyKey = (agencyId) => (agencyId ? `agency_default:${agencyId}` : null);

/** The sending side: what From / name / Reply-To a sub-account's email gets (emailSender.resolveSender, platform). */
export function createSenderResolver(pool, { ttlMs = 30000, now = () => Date.now() } = {}) {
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
      verified: new Set(domains.map((d) => d.domain)),
    };
    cache.set(accountId, { value, until: now() + ttlMs });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
    return value;
  }
  return { load, clear: (accountId) => (accountId ? cache.delete(accountId) : cache.clear()) };
}

/* ---- the callables -------------------------------------------------------------------------------------------- */

export function emailIdentityRoutes(api, { pool, HttpError, guard, email, identityClient, resolver = resolveTxt, senders }) {
  const fromDefault = () => email?.defaultFrom || "";
  const platformDomain = () => String(fromDefault()).split("@")[1] || "";
  const wrap = (fn) => async (req) => {
    try {
      return await fn(req, req.body || {});
    } catch (err) {
      if (err instanceof IdentityError) throw new HttpError({ "invalid-argument": 400, "failed-precondition": 412, unavailable: 503, "already-exists": 409, "permission-denied": 403, "not-found": 404, "resource-exhausted": 429 }[err.code] || 400, err.code, err.message);
      throw err;
    }
  };
  const ctxFor = async (req, d, admin) => {
    const id = String(d.subAccountId || d.accountId || "");
    if (id.startsWith("agency_default")) throw new HttpError(400, "invalid-argument", "Open a sub-account to change its email settings.");
    return guard(req, id, { module: "conversations", action: admin ? "edit" : "view", admin });
  };

  async function check(row) {
    if (!identityClient) return row;
    const ses = await identityClient.getIdentity(row.domain).catch((err) => ({ error: err.message }));
    const owned = await ownershipOk(row.domain, row.token, resolver);
    const sesVerified = Boolean(ses && !ses.error && ses.verified);
    const verified = sesVerified && owned;
    const { rows } = await pool.query(
      `UPDATE email_domains SET ses_verified = $2, ownership_ok = $3, verified = $4, dkim_status = coalesce($5, dkim_status), dkim_tokens = CASE WHEN cardinality($6::text[]) > 0 THEN $6 ELSE dkim_tokens END,
              verified_at = CASE WHEN $4 AND NOT verified THEN now() ELSE verified_at END, checked_at = now(), last_error = $7, updated_at = now()
        WHERE domain = $1 RETURNING *`,
      [row.domain, sesVerified, owned, verified, ses?.dkim_status || null, ses?.dkim_tokens || [], ses?.error || (ses ? null : "Not created in Amazon SES yet.")],
    );
    senders?.clear();
    return rows[0];
  }
  const view = (row) => ({
    identity: row.domain, name: row.domain, verified: row.verified, verifiedForSendingStatus: row.ses_verified, dkim_status: row.dkim_status || null,
    ownership: { verified: row.ownership_ok, name: `_nirantar.${row.domain}`, value: `nirantar-verify=${row.token}` },
    records: dnsRecords(row.domain, row.dkim_tokens || [], row.token), checked_at: iso(row.checked_at), error: row.last_error || null,
  });

  api.post("/callables/createEmailIdentity", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, true);
    if (!identityClient) throw new IdentityError("failed-precondition", "Domain verification isn't set up on this server yet (the platform admin adds the SES identity key). Emails still go out from the platform sender.");
    const domain = domainOf(d.domainOrEmail);
    if (domain === platformDomain()) throw bad("That is the platform's own sending domain. Use your business domain.");
    if (!(await hit(pool, "email_domain", ctx.accountId, 6)).ok) throw new IdentityError("resource-exhausted", "Too many attempts. Try again in a minute.");
    const row = await withTx(pool, ctx.actor, async (db) => {
      const cur = (await db.query("SELECT * FROM email_domains WHERE domain = $1 FOR UPDATE", [domain])).rows[0];
      if (cur && cur.owner_key !== ctx.accountId && cur.verified) throw new IdentityError("already-exists", "This domain is already verified by another workspace.");
      const token = cur && cur.owner_key === ctx.accountId ? cur.token : randomBytes(16).toString("hex");
      const { rows } = await db.query(
        `INSERT INTO email_domains (domain, owner_key, sub_account_id, agency_id, token, claimed_by) VALUES ($1, $2, $2, $3, $4, $5)
         ON CONFLICT (domain) DO UPDATE SET owner_key = EXCLUDED.owner_key, sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, token = EXCLUDED.token,
           claimed_by = EXCLUDED.claimed_by, claimed_at = CASE WHEN email_domains.owner_key = EXCLUDED.owner_key THEN email_domains.claimed_at ELSE now() END,
           verified = CASE WHEN email_domains.owner_key = EXCLUDED.owner_key THEN email_domains.verified ELSE false END, updated_at = now()
         RETURNING *`,
        [domain, ctx.accountId, ctx.subAccount?.agency_id || null, token, ctx.uid],
      );
      await db.query(
        `INSERT INTO email_sender_settings (sub_account_id, agency_id, domain, updated_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (sub_account_id) DO UPDATE SET domain = EXCLUDED.domain, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [ctx.accountId, ctx.subAccount?.agency_id || null, domain, ctx.uid],
      );
      await writeAudit(db, { agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "settings.email_domain_added", targetType: "email_domain", targetId: domain, summary: `Started verifying ${domain} for email`, metadata: { domain } });
      return rows[0];
    });
    const ses = await identityClient.createIdentity(domain);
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
    const d = s?.domain ? (await pool.query("SELECT * FROM email_domains WHERE domain = $1 AND owner_key = $2", [s.domain, ctx.accountId])).rows[0] : null;
    const wanted = eff?.fromEmail || null;
    const ownFrom = wanted && (eff.verified.has(wanted.split("@")[1]) || wanted.split("@")[1] === platformDomain());
    return {
      provider: "ses", mode: "platform", level: s ? "own" : "platform", connected: Boolean(email), inherited: !s, platform_available: Boolean(email),
      from_email: s?.from_email || "", sender_name: s?.sender_name || "", reply_to: s?.reply_to || "",
      effective_from: ownFrom ? wanted : fromDefault(), effective_name: eff?.senderName || DEFAULT_SENDER_NAME,
      effective_reply_to: ownFrom ? eff?.replyTo || "" : eff?.replyTo || wanted || eff?.subEmail || "",
      problem: email ? null : "Email isn't set up yet. The platform admin has to connect AWS in Platform Settings > Email.",
      has_sendgrid_key: false,
      domain: d ? { name: d.domain, verified: d.verified, dkim_status: d.dkim_status, records: d.verified ? [] : dnsRecords(d.domain, d.dkim_tokens || [], d.token) } : { name: s?.domain || null, verified: false, dkim_status: null, records: [] },
      ses: { auth_mode: "platform", region: identityClient?.region || null, identity_domain: s?.domain || null, has_custom_keys: false },
      domain_verification_available: Boolean(identityClient),
    };
  }

  api.post("/callables/getEmailStatus", wrap(async (req, d) => status(await ctxFor(req, d, false))));

  api.post("/callables/saveEmailSettings", wrap(async (req, d) => {
    const ctx = await ctxFor(req, d, true);
    const mode = String(d.mode || "platform");
    if (mode !== "platform") throw new IdentityError("failed-precondition", "Own Amazon SES keys or SendGrid aren't available on this server yet. Use the platform sender with your own verified domain.");
    const fromEmail = d.from_email === undefined ? undefined : emailKey(d.from_email);
    if (fromEmail && !isValidEmail(fromEmail)) throw bad("Enter a valid From address.");
    const replyTo = d.reply_to === undefined ? undefined : emailKey(d.reply_to);
    if (replyTo && !isValidEmail(replyTo)) throw bad("Enter a valid Reply-To address.");
    const name = d.sender_name === undefined ? undefined : String(d.sender_name || "").replace(/[\r\n"<>]/g, " ").trim().slice(0, 100);
    await withTx(pool, ctx.actor, async (db) => {
      const cur = (await db.query("SELECT * FROM email_sender_settings WHERE sub_account_id = $1 FOR UPDATE", [ctx.accountId])).rows[0] || {};
      const next = { from_email: fromEmail === undefined ? cur.from_email || null : fromEmail || null, sender_name: name === undefined ? cur.sender_name || null : name || null, reply_to: replyTo === undefined ? cur.reply_to || null : replyTo || null };
      await db.query(
        `INSERT INTO email_sender_settings (sub_account_id, agency_id, from_email, sender_name, reply_to, domain, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (sub_account_id) DO UPDATE SET from_email = EXCLUDED.from_email, sender_name = EXCLUDED.sender_name, reply_to = EXCLUDED.reply_to,
           domain = coalesce(email_sender_settings.domain, EXCLUDED.domain), updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [ctx.accountId, ctx.subAccount?.agency_id || null, next.from_email, next.sender_name, next.reply_to, next.from_email ? next.from_email.split("@")[1] : null, ctx.uid],
      );
      await writeAudit(db, { agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "settings.email_settings_updated", targetType: "sub_account", targetId: ctx.accountId, summary: "Changed email sender settings", metadata: next });
    });
    senders?.clear(ctx.accountId);
    return { success: true, ...(await status(ctx)) };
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
      const ok = Boolean(ses && !ses.error && ses.verified && owned);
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

/** The importer: EmailSettings (platform mode only: no keys are copied) and EmailDomain docs. */
export async function upsertEmailSettingsDoc(db, d) {
  if (!d?.sub_account_id) return;
  await db.query(
    `INSERT INTO email_sender_settings (sub_account_id, agency_id, from_email, sender_name, reply_to, domain, updated_at) VALUES ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()))
     ON CONFLICT (sub_account_id) DO UPDATE SET from_email = EXCLUDED.from_email, sender_name = EXCLUDED.sender_name, reply_to = EXCLUDED.reply_to, domain = EXCLUDED.domain, updated_at = EXCLUDED.updated_at`,
    [d.sub_account_id, d.agency_id || null, d.from_email || null, d.sender_name || null, d.reply_to || null, d.domain || d.ses?.identity_domain || null, d.updated_at || null],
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
