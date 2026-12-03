/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/agency/health.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Platform Settings > Overview: the state of every platform-wide service in one answer, for platform admins only
 * (platformHealth callable, functions/src/wave/agency.js). Facts only, never a secret: whether something is set up,
 * public ids and modes, counts and times of recent failures. The browser turns them into words
 * (src/lib/platformSettingsModel.js overviewCards); tests: functions/test/platform-settings.test.js.
 *
 * Every read is small and bounded (single documents, at most WEBHOOK_SCAN webhook events and INBOUND_SCAN Twilio
 * accounts), and every part is read on its own: one that fails comes back as { error } and the rest still answer.
 */
const WEBHOOK_SCAN = 50;
const INBOUND_SCAN = 20;
const ERROR_MAX = 200;
const RECONCILE_DAYS = 4;
const IST_MS = 330 * 60 * 1000;

/** "YYYY-MM-DD" in India time for today and the days before, newest first (BillingReconciliation ids). */
function recentIstDates(now = Date.now(), days = RECONCILE_DAYS) {
  return Array.from({ length: days }, (_, i) => new Date(now + IST_MS - i * 86400000).toISOString().slice(0, 10));
}

const str = (v) => (typeof v === "string" ? v.trim() : "");
const plainError = (v) => str(String(v ?? "")).replace(/\s+/g, " ").slice(0, ERROR_MAX);
const iso = (v) => {
  if (!v) return null;
  if (typeof v === "string") return Number.isNaN(Date.parse(v)) ? null : new Date(v).toISOString();
  if (typeof v.toDate === "function") return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number") return new Date(v).toISOString();
  return null;
};

/** "live" | "test" | null from a public key id (rzp_live_..., rzp_test_...; Stripe pk_/sk_ live/test). */
function keyMode(keyId) {
  const k = str(keyId);
  if (/^(rzp|pk|sk|rk)_live_/.test(k)) return "live";
  if (/^(rzp|pk|sk|rk)_test_/.test(k)) return "test";
  return null;
}

/** The platform's email record (EmailSettings, agency_default, no agency) as facts. */
function emailFacts(record) {
  const { platformProvider, hasSesRole } = require("../../apps/fb/unavailable.cjs") /* VPS: was ../lib/emailProvider */;
  const provider = platformProvider(record);
  if (!record) return { provider, configured: false, sandbox: null };
  const ses = record.ses || {};
  const account = record.account || {};
  return {
    provider,
    auth_mode: provider === "ses" ? (hasSesRole(record) ? "role" : "keys") : null,
    configured: Boolean(provider && /@/.test(str(record.from_email))),
    from_domain: str(record.from_email).split("@")[1] || "",
    sandbox: provider === "ses" && typeof account.production_access === "boolean" ? !account.production_access : null,
    sending_enabled: typeof account.sending_enabled === "boolean" ? account.sending_enabled : null,
    checked_at: iso(account.checked_at),
    events_on: Boolean(ses.events_topic_arn),
    last_event_at: iso(record.last_event_at || ses.last_event_at),
    inbound_on: Boolean(ses.inbound_domain && ses.inbound_topic_arn),
  };
}

/** The platform's Twilio account (TwilioCredentials agency_default) and its inbound-text checks. */
function smsFacts(cred, env = {}, inboundDocs = []) {
  const envCreds = Boolean(str(env.TWILIO_ACCOUNT_SID) && str(env.TWILIO_AUTH_TOKEN));
  const stored = Boolean(cred && str(cred.account_sid) && (cred.auth_token || cred.auth_token_enc));
  const inbound = inboundDocs
    .map((d) => ({ error: ["keys_refused", "unreachable"].includes(d.error) ? d.error : null, checked_at: iso(d.checked_at) }))
    .filter((d) => d.error);
  return {
    platform_default: stored || envCreds,
    from_env: envCreds,
    verify: Boolean(str(env.TWILIO_VERIFY_SERVICE_SID) || (cred && str(cred.verify_service_sid))),
    default_number: Boolean(cred && str(cred.default_number)),
    voice: Boolean(cred && str(cred.twiml_app_sid)),
    inbound_problems: inbound.length,
    inbound_error: inbound[0]?.error || null,
    inbound_checked_at: inbound[0]?.checked_at || null,
  };
}

/** Razorpay / Stripe webhook events, newest first: how many of the last ones failed, and the newest failure. */
function webhookFacts(events = []) {
  const failed = events.filter((e) => e.status === "failed" || e.status === "poison");
  const last = failed[0] || null;
  return {
    scanned: events.length,
    failed: failed.length,
    last_received_at: iso(events[0]?.received_at),
    last_failure: last ? { type: str(last.raw_type).slice(0, 80) || "event", error: plainError(last.last_error), at: iso(last.last_attempt_at || last.received_at), status: last.status } : null,
  };
}

function reconciliationFacts(report) {
  if (!report) return null;
  const findings = Array.isArray(report.findings) ? report.findings.length : Number(report.counts?.findings || 0) || 0;
  const sev = report.by_severity && typeof report.by_severity === "object" ? report.by_severity : {};
  return {
    date: str(report.date) || null,
    findings,
    high: Number(sev.high || sev.critical || 0) || 0,
    complete: report.complete !== false,
  };
}

function appFacts(meta, whatsapp, social) {
  const m = meta || {};
  const s = social || {};
  const has = (o, id, secret) => Boolean(o && str(o[id]) && o[secret]);
  return {
    meta: { configured: Boolean(str(m.app_id) && m.app_secret && str(m.verify_token)), lead_ads: m.lead_ads_enabled === true, graph_version: str(m.graph_version) || null },
    whatsapp: { embedded_signup: Boolean(whatsapp && str(whatsapp.embedded_signup_config_id)) },
    social: {
      meta_publishing: s.meta?.enabled === true,
      linkedin: has(s.linkedin, "client_id", "client_secret_enc"),
      google: has(s.google, "client_id", "client_secret_enc") && (s.google?.youtube === true || s.google?.gbp === true),
      threads: has(s.threads, "app_id", "app_secret_enc"),
      pinterest: has(s.pinterest, "client_id", "client_secret_enc"),
      tiktok: has(s.tiktok, "client_key", "client_secret_enc"),
    },
  };
}

function paymentFacts(env = {}) {
  const provider = str(env.BILLING_PROVIDER).toLowerCase() || "mock";
  const keyId = provider === "razorpay" ? str(env.RAZORPAY_KEY_ID) : provider === "stripe" ? str(env.STRIPE_PUBLISHABLE_KEY) : "";
  return { provider: ["razorpay", "stripe", "mock"].includes(provider) ? provider : "unknown", key_mode: keyMode(keyId), key_set: Boolean(keyId) };
}

/**
 * Reads everything. `deps`: { db, env, credentials: { getPlatformEmailRecord, getTwilioCredDocExact }, now }.
 * Never throws: a part that fails is { error: "..." }.
 */
async function gatherHealth({ db, env = process.env, credentials, now = Date.now() }) {
  const doc = async (coll, id) => {
    const snap = await db.collection(coll).doc(id).get();
    return snap.exists ? snap.data() : null;
  };
  const safe = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      console.warn("platformHealth part failed:", err?.message || err);
      return { error: "Couldn't be checked just now." };
    }
  };
  const [config, email, sms, webhooks, reconciliation, apps, gst, trial] = await Promise.all([
    safe(async () => {
      const d = (await doc("SystemSettings", "platform_config")) || {};
      return { maintenance: d.maintenanceMode === true, signups_open: d.allowSelfRegistration !== false };
    }),
    safe(async () => emailFacts(await credentials.getPlatformEmailRecord())),
    safe(async () => {
      const [cred, inbound] = await Promise.all([
        credentials.getTwilioCredDocExact("agency_default"),
        db.collection("SmsInboundHealth").limit(INBOUND_SCAN).get(),
      ]);
      return smsFacts(cred, env, inbound.docs.map((d) => d.data()));
    }),
    safe(async () => {
      const snap = await db.collection("BillingWebhookEvent").orderBy("received_at", "desc").limit(WEBHOOK_SCAN).get();
      return webhookFacts(snap.docs.map((d) => d.data()));
    }),
    safe(async () => {
      // One report a day, named by its IST date: read the last few by id (a descending scan of ids needs an index).
      const ids = recentIstDates(now, RECONCILE_DAYS);
      const snaps = await Promise.all(ids.map((id) => db.collection("BillingReconciliation").doc(id).get()));
      const found = snaps.find((s) => s.exists);
      return reconciliationFacts(found ? { date: found.id, ...found.data() } : null);
    }),
    safe(async () => {
      const [meta, whatsapp, social] = await Promise.all([doc("PlatformSecret", "meta"), doc("PlatformSecret", "whatsapp"), doc("PlatformSecret", "social")]);
      return appFacts(meta, whatsapp, social);
    }),
    safe(async () => {
      const p = await doc("BillingConfig", "tax_profile");
      return { enabled: Boolean(p?.enabled), registration: str(p?.registration) || null, gstin_set: Boolean(str(p?.gstin)) };
    }),
    safe(async () => {
      const t = await doc("BillingConfig", "trial_policy");
      const f = await doc("BillingConfig", "founding");
      return { trial_days: t?.trial_days ?? null, founding_enabled: f ? f.enabled !== false : null, founding_left: f ? Math.max(0, Number(f.seats ?? 0) - Number(f.claimed || 0)) : null };
    }),
  ]);
  return {
    checked_at: new Date(now).toISOString(),
    config, email, sms, webhooks, reconciliation, apps, gst, trial,
    payments: paymentFacts(env),
    ai: { anthropic: Boolean(str(env.ANTHROPIC_API_KEY)) },
  };
}

module.exports = { gatherHealth, emailFacts, smsFacts, webhookFacts, reconciliationFacts, appFacts, paymentFacts, keyMode, recentIstDates, WEBHOOK_SCAN, INBOUND_SCAN };
