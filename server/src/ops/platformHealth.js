/**
 * Two agency / platform callables of functions/src/wave/agency.js on the VPS:
 *
 *   POST /v1/callables/platformHealth   platform admins (60 a minute): Platform Settings > Overview, the state of
 *     every platform-wide service in one answer (functions/src/agency/health.js, vendored as ops/vendor/health.cjs for
 *     the pure fact builders). Facts only, never a secret. Read here from what the VPS keeps:
 *       config        platform_settings platform_config
 *       email         the server's SES settings (src/email/platformEmail.js: env), newest SES event (email_events),
 *                     inbound receiving (SES_INBOUND_DOMAIN + SES_INBOUND_TOPIC_ARN)
 *       sms           twilio_credentials agency_default + TWILIO_* env, sms_inbound_health
 *       webhooks      payment_webhook_events of platform billing, newest 50
 *       reconciliation  billing_config reconciliation_<IST date> (null: the VPS writes no daily report yet)
 *       apps          app_platform_secrets meta / whatsapp / social
 *       gst, trial    billing_config tax_profile / trial_policy / founding
 *       payments, ai  env (BILLING_PROVIDER + its key id, ANTHROPIC_API_KEY or the sealed PlatformSecret/ai key)
 *     Every part is read on its own: one that fails is { error } and the rest still answer.
 *
 *   POST /v1/callables/agencyAffiliate  { action: "get", agencyId? } agency owner (or platform admin):
 *     -> { code, link, signups, total, active } (functions/src/agency/affiliate.js): the agency's 8-character
 *     referral_code (made on first use) and the agencies that signed up with it (agencies.data.referred_by_agency_id).
 */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { activeCaller, isPlatformAdmin, requireAgencyOwner, CallableError } from "../admin/people.js";
import { hit } from "../lib/rateLimit.js";
import { platformEmailView } from "../email/platformEmail.js";
import { STATUS_OF as STATUS } from "../billing/core.js";
import { latestWatchdog } from "./watchdog.js";

const require = createRequire(import.meta.url);
const H = require("./vendor/health.cjs");

const str = (v) => (typeof v === "string" ? v.trim() : "");
const iso = (v) => (v instanceof Date ? v.toISOString() : v ? new Date(v).toISOString() : null);

/** The platform email facts (health.js emailFacts) from the server's SES settings. */
export function emailFactsFromEnv(env, transport, lastEventAt = null) {
  const v = platformEmailView(env, transport);
  return {
    provider: v.configured || v.auth_mode ? "ses" : null,
    auth_mode: v.auth_mode,
    configured: v.configured,
    from_domain: str(v.from_email).split("@")[1] || "",
    sandbox: null,
    sending_enabled: null,
    checked_at: null,
    events_on: Boolean(v.events.topic_arn),
    last_event_at: lastEventAt,
    inbound_on: Boolean(v.inbound.domain && v.inbound.topic_arn),
  };
}

export async function gatherHealth({ pool, env = process.env, transport = null, now = Date.now(), log = () => {} }) {
  const one = async (sql, args = []) => (await pool.query(sql, args)).rows[0] || null;
  const doc = async (table, id) => (await one(`SELECT data FROM ${table} WHERE id = $1`, [id]))?.data || null;
  const secret = async (id) => (await one("SELECT doc FROM app_platform_secrets WHERE parent_id = '' AND id = $1", [id]))?.doc || null;
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      log(`platformHealth part failed: ${err?.message || err}`);
      return { error: "Couldn't be checked just now." };
    }
  };
  const [config, email, sms, webhooks, reconciliation, apps, gst, trial, ai, watchdog] = await Promise.all([
    safe(async () => {
      const d = (await doc("platform_settings", "platform_config")) || {};
      return { maintenance: d.maintenanceMode === true, signups_open: d.allowSelfRegistration !== false };
    }),
    safe(async () => {
      const last = await one("SELECT received_at FROM email_events WHERE provider = 'ses' ORDER BY received_at DESC LIMIT 1");
      return emailFactsFromEnv(env, transport, iso(last?.received_at));
    }),
    safe(async () => {
      const cred = await one("SELECT account_sid, auth_token_enc, default_number, twiml_app_sid, data FROM twilio_credentials WHERE cred_key = 'agency_default' LIMIT 1");
      const { rows } = await pool.query("SELECT error, checked_at FROM sms_inbound_health ORDER BY checked_at DESC NULLS LAST LIMIT $1", [H.INBOUND_SCAN]);
      const c = cred ? { ...(cred.data || {}), account_sid: cred.account_sid, auth_token_enc: cred.auth_token_enc, default_number: cred.default_number, twiml_app_sid: cred.twiml_app_sid } : null;
      return H.smsFacts(c, env, rows.map((r) => ({ error: r.error, checked_at: iso(r.checked_at) })));
    }),
    safe(async () => {
      const { rows } = await pool.query("SELECT raw_type, status, last_error, received_at, processed_at FROM payment_webhook_events WHERE scope = 'platform' ORDER BY received_at DESC LIMIT $1", [H.WEBHOOK_SCAN]);
      return H.webhookFacts(rows.map((r) => ({ ...r, received_at: iso(r.received_at), last_attempt_at: iso(r.processed_at) })));
    }),
    safe(async () => {
      for (const date of H.recentIstDates(now)) {
        const r = await doc("billing_config", `reconciliation_${date}`);
        if (r) return H.reconciliationFacts({ date, ...r });
      }
      return null;
    }),
    safe(async () => H.appFacts(await secret("meta"), await secret("whatsapp"), await secret("social"))),
    safe(async () => {
      const p = await doc("billing_config", "tax_profile");
      return { enabled: Boolean(p?.enabled), registration: str(p?.registration) || null, gstin_set: Boolean(str(p?.gstin)) };
    }),
    safe(async () => {
      const t = await doc("billing_config", "trial_policy");
      const f = await doc("billing_config", "founding");
      return { trial_days: t?.trial_days ?? null, founding_enabled: f ? f.enabled !== false : null, founding_left: f ? Math.max(0, Number(f.seats ?? 0) - Number(f.claimed || 0)) : null };
    }),
    safe(async () => {
      const s = await secret("ai");
      return { anthropic: Boolean(str(env.ANTHROPIC_API_KEY) || s?.anthropic_api_key_sealed || s?.anthropic_api_key) };
    }),
    // the daily production watchdog (src/ops/watchdog.js): newest run, failing checks only (no contact data)
    safe(async () => {
      const w = await latestWatchdog(pool);
      if (!w) return null;
      return {
        checked_at: iso(w.finishedAt), ok: w.ok, failing: w.failing, emailed_at: iso(w.emailedAt),
        checks: (w.results || []).map((r) => ({ id: r.id, title: r.title, ok: r.ok, count: r.count, disabled: r.disabled || null, error: r.error || null, logOnly: r.logOnly === true, accounts: (r.accounts || []).map((a) => ({ name: a.name, count: a.count })) })),
      };
    }),
  ]);
  return {
    checked_at: new Date(now).toISOString(),
    config, email, sms, webhooks, reconciliation, apps, gst, trial,
    payments: H.paymentFacts(env),
    ai: ai?.error ? { anthropic: Boolean(str(env.ANTHROPIC_API_KEY)) } : ai,
    watchdog,
  };
}

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I (functions/src/agency/affiliate.js)
export function generateReferralCode(rand = randomBytes) {
  const bytes = rand(8);
  let out = "";
  for (let i = 0; i < 8; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export async function affiliateOf(pool, agencyId, { rand = randomBytes } = {}) {
  const { rows } = await pool.query("SELECT referral_code FROM agencies WHERE id = $1", [agencyId]);
  if (!rows[0]) throw new CallableError("failed-precondition", "Agency not found.");
  let code = rows[0].referral_code;
  for (let attempt = 0; !code && attempt < 5; attempt++) {
    const candidate = generateReferralCode(rand);
    const { rows: clash } = await pool.query("SELECT 1 FROM agencies WHERE referral_code = $1 LIMIT 1", [candidate]);
    if (clash[0]) continue;
    const { rows: set } = await pool.query(
      "UPDATE agencies SET referral_code = coalesce(referral_code, $2), updated_at = now() WHERE id = $1 RETURNING referral_code",
      [agencyId, candidate],
    );
    code = set[0]?.referral_code || null;
  }
  if (!code) throw new CallableError("failed-precondition", "Could not generate a unique referral code. Try again.");
  const { rows: refs } = await pool.query(
    "SELECT name, status, created_at FROM agencies WHERE data->>'referred_by_agency_id' = $1 ORDER BY created_at DESC NULLS LAST LIMIT 500",
    [agencyId],
  );
  const signups = refs.map((a) => ({ agency_name: a.name || "Agency", created_at: iso(a.created_at), status: a.status || "active" }));
  return { code, link: `/signup?ref=${code}`, signups, total: signups.length, active: signups.filter((s) => s.status === "active").length };
}

export function platformHealthRoutes(api, { pool, HttpError, env = process.env, transport = null }) {
  const run = (fn) => async (req) => {
    try {
      return await fn(req, req.body && typeof req.body === "object" ? req.body : {});
    } catch (err) {
      if (err instanceof CallableError) throw new HttpError(STATUS[err.code] || 400, err.code, err.message);
      throw err;
    }
  };
  api.post("/callables/platformHealth", run(async (req) => {
    const c = await activeCaller(pool, req);
    if (!isPlatformAdmin(c.profile)) throw new CallableError("permission-denied", "This action requires a platform admin.");
    if (!(await hit(pool, "platform_health", c.uid, 60)).ok) throw new CallableError("resource-exhausted", "Too many requests. Try again in a minute.");
    return gatherHealth({ pool, env, transport, log: (m) => req.log?.warn?.(m) });
  }));
  api.post("/callables/agencyAffiliate", run(async (req, d) => {
    const c = await activeCaller(pool, req);
    // functions/src/wave/agency.js agencyIdFor
    let agencyId;
    if (isPlatformAdmin(c.profile)) {
      agencyId = String(d.agencyId || c.profile?.agency_id || "").trim();
      if (!agencyId) throw new CallableError("invalid-argument", "agencyId is required.");
    } else {
      agencyId = c.profile?.agency_id;
      if (!agencyId) throw new CallableError("failed-precondition", "Your account is not linked to an agency.");
      if (d.agencyId && d.agencyId !== agencyId) throw new CallableError("permission-denied", "You do not have access to this agency.");
    }
    await requireAgencyOwner(pool, req, agencyId, c);
    if ((d.action || "get") !== "get") throw new CallableError("invalid-argument", `Unknown affiliate action "${d.action}".`);
    return affiliateOf(pool, String(agencyId));
  }));
}
