/**
 * Sending health of one sub-account over the last days (all its campaign and bulk email together), so that one
 * business with a bad list cannot push the platform's Amazon SES account over AWS's limits (AWS reviews an account
 * at a 0.1 % complaint rate / 5 % bounce rate and may pause it). The email dispatcher pauses a sub-account's bulk
 * email (campaigns and bulk jobs) while it is over a limit; one-to-one, workflow and notification email are not
 * affected.
 *
 *   accountSendingHealth(db, accountId, { env, now }) -> { ok, sent, hardBounced, complained, bounceRate, complaintRate, reason, message }
 *   createHealthCache(db, { env, ttlMs }) -> { check(accountId) } (same answer, re-read at most every ttlMs per sub-account)
 *
 * Settings (env), all optional:
 *   EMAIL_HEALTH_WINDOW_DAYS        7       the period looked at
 *   EMAIL_HEALTH_MIN_SENT           200     fewer emails than this in the period: never paused (too few to judge)
 *   EMAIL_HEALTH_MAX_BOUNCE_RATE    0.04    hard bounces / sent
 *   EMAIL_HEALTH_MAX_COMPLAINT_RATE 0.001   spam complaints / sent
 *   EMAIL_HEALTH_MIN_COMPLAINTS     2       at least this many complaints before the complaint limit applies
 *   EMAIL_HEALTH_EXEMPT_ACCOUNTS    ""      comma separated sub-account ids never paused (after a review)
 */

const num = (v, d) => {
  const n = Number(v);
  return v !== undefined && v !== null && v !== "" && Number.isFinite(n) && n >= 0 ? n : d;
};

export function healthLimits(env = process.env) {
  return {
    windowDays: Math.max(1, num(env.EMAIL_HEALTH_WINDOW_DAYS, 7)),
    minSent: num(env.EMAIL_HEALTH_MIN_SENT, 200),
    maxBounceRate: num(env.EMAIL_HEALTH_MAX_BOUNCE_RATE, 0.04),
    maxComplaintRate: num(env.EMAIL_HEALTH_MAX_COMPLAINT_RATE, 0.001),
    minComplaints: num(env.EMAIL_HEALTH_MIN_COMPLAINTS, 2),
    exempt: new Set(String(env.EMAIL_HEALTH_EXEMPT_ACCOUNTS || "").split(",").map((s) => s.trim()).filter(Boolean)),
  };
}

const pct = (r) => `${(r * 100).toFixed(r < 0.01 ? 2 : 1)}%`;

/** Pure verdict from the counts (tests, and the dispatcher through accountSendingHealth). */
export function judge({ sent, hardBounced, complained }, limits) {
  const bounceRate = sent ? hardBounced / sent : 0;
  const complaintRate = sent ? complained / sent : 0;
  const base = { sent, hardBounced, complained, bounceRate, complaintRate };
  if (sent < limits.minSent) return { ok: true, ...base, reason: null, message: null };
  if (complained >= limits.minComplaints && complaintRate > limits.maxComplaintRate) {
    return {
      ok: false, ...base, reason: "complaint_rate",
      message: `Bulk email for this sub-account is paused: ${complained} of the ${sent} emails sent in the last ${limits.windowDays} days were reported as spam (${pct(complaintRate)}, the limit is ${pct(limits.maxComplaintRate)}). Send only to people who asked for your email, then contact support to resume.`,
    };
  }
  if (bounceRate >= limits.maxBounceRate) {
    return {
      ok: false, ...base, reason: "bounce_rate",
      message: `Bulk email for this sub-account is paused: ${hardBounced} of the ${sent} emails sent in the last ${limits.windowDays} days bounced (${pct(bounceRate)}, the limit is ${pct(limits.maxBounceRate)}). Remove the bad addresses, then contact support to resume.`,
    };
  }
  return { ok: true, ...base, reason: null, message: null };
}

export async function accountSendingHealth(db, accountId, { env = process.env, limits = healthLimits(env) } = {}) {
  if (limits.exempt.has(String(accountId))) return { ok: true, sent: 0, hardBounced: 0, complained: 0, bounceRate: 0, complaintRate: 0, reason: null, message: null, exempt: true };
  const { rows } = await db.query(
    `SELECT count(*)::int AS sent,
            count(*) FILTER (WHERE hard_bounced)::int AS hard_bounced,
            count(*) FILTER (WHERE spam_reported)::int AS complained
       FROM campaign_recipients
      WHERE sub_account_id = $1 AND channel = 'email' AND status = 'sent'
        AND sent_at >= now() - make_interval(days => $2)`,
    [accountId, limits.windowDays],
  );
  const r = rows[0] || {};
  return judge({ sent: r.sent || 0, hardBounced: r.hard_bounced || 0, complained: r.complained || 0 }, limits);
}

export function createHealthCache(db, { env = process.env, ttlMs = 5 * 60 * 1000, clock = Date.now } = {}) {
  const limits = healthLimits(env);
  const seen = new Map(); // accountId -> { at, verdict }
  return {
    limits,
    async check(accountId) {
      const hit = seen.get(accountId);
      if (hit && clock() - hit.at < ttlMs) return hit.verdict;
      const verdict = await accountSendingHealth(db, accountId, { limits });
      if (seen.size > 5000) seen.clear();
      seen.set(accountId, { at: clock(), verdict });
      return verdict;
    },
    forget(accountId) { if (accountId === undefined) seen.clear(); else seen.delete(accountId); },
  };
}
