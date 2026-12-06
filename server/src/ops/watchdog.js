/**
 * Production watchdog: cheap daily invariant checks on what was written in the last WINDOW_HOURS (48), per sub-account,
 * for bugs that tests cannot catch (bad data from a new import path, a send path that skips the rule). Each check uses
 * an index and a time window (or a small partial index); none scans a sub-account's contacts (FranNest: 166k rows).
 *
 *   blank_location          contacts created in the window with a blank address country or time zone   (contacts_list)
 *   timezone_not_sub_account  LOG ONLY: contacts created in the window, not by a file import, whose time zone is not
 *                           the sub-account's (rule of 2026-12-05; a zone picked by hand is allowed, so it never fails
 *                           the run or sends mail - it shows in the results for a look)                (contacts_list)
 *   country_state_conflict  contacts changed in the window whose country contradicts their state
 *                           ("India" with "Florida", "United States" with a Canadian province)          (contacts_updated)
 *   sms_plus91_non_india    texts sent in the window to +91 numbers from a sub-account outside India     (activities_type)
 *   sms_failure_spike       failed / undelivered share of the last 24 h vs the 7 days before            (activities_type)
 *   media_without_attachments  MMS (sent "mms" rows, received "MMS Received ..." rows) with no attachments (activities_type)
 *   additional_custom_fields  values written in the window into custom fields named Additional Emails / Phones
 *                           (they are built-in lists since 2026-12-05)                                  (contacts_updated)
 *   jobs_stuck              jobs in_progress with no progress for 1 h, or started over 6 h ago          (jobs_runnable)
 *   outbox_backlog          due outbox events older than 15 minutes, or more than 10,000 due            (outbox_pending)
 *   phones_without_plus     contacts created in the window with a phone not starting with "+"
 *                           OFF until phone-default ships (WATCHDOG_PHONE_PLUS=on)                       (contacts_list)
 *   disk_forecast           the server disk (statfs of the files mount, /srv/files = the host's /srv) and the database
 *                           size, sampled once a run and kept in watchdog_runs; a straight-line fit over the last
 *                           30 days says when the disk reaches 85 %. Fails at 80 % used or under 30 days left.
 *                           Production only (NODE_ENV=production or WATCHDOG_DISK_PATH).      (watchdog_runs, 90 rows)
 *   error_rate              API server errors (5xx) in the last 7 days from ops_http_daily (src/ops/httpStats.js):
 *                           fails at 1 % or more of at least 500 requests. Its line ("API, last 7 days: ...") is in
 *                           every summary e-mail, and on Mondays (production) the e-mail goes out even when all checks
 *                           pass: the weekly summary.                                            (ops_http_daily PK)
 *
 *   runWatchdog(pool, { now, windowHours, env, transport, log }) -> { id, ok, failing, results, emailed }
 *   startWatchdog(pool, { transport, log, everyMs, firstAfterMs })  -> { stop }   (worker.js: daily)
 *   latestWatchdog(pool)  -> the newest run (GET /v1/admin/watchdog, platformHealth "watchdog")
 *
 * When any check fails, ONE summary e-mail per UTC day goes to ALERT_EMAIL (the address deploy/vps/health.sh alerts
 * use, src/ops/alertRecipient.js) through the SES transport. Results are kept in watchdog_runs (newest 90 days).
 */
import { BRAND } from "../lib/brand.js";
import { countryCode, normalizeTimeZone, stateLocation, subAccountLocation } from "../lib/contactLocation.js";
import { additionalFieldDefs } from "./contactDataFix.js";
import { alertRecipient } from "./alertRecipient.js";
import { promises as fsp, existsSync } from "node:fs";
import { trafficSummary, pruneHttpDaily } from "./httpStats.js";

export const WINDOW_HOURS = 48;
const SAMPLE = 5;
const ROW_CAP = 5000; // per sub-account and check: the window is small; this only bounds a pathological day
const SMS_TYPES = ["sms", "mms"];
const FAILED = ["failed", "undelivered"];

const on = (v) => /^(1|on|true|yes)$/i.test(String(v || "").trim());
const hoursAgo = (now, h) => new Date(now - h * 3600_000);

/** One per-account finding: { id, name, count, samples }. */
const finding = (sub, ids, extra = {}) => ({ id: sub.id, name: sub.name || sub.id, count: ids.length, samples: ids.slice(0, SAMPLE), ...extra });

export const CHECKS = [
  {
    id: "blank_location",
    title: "New contacts without a country or time zone",
    async perAccount(pool, sub, { since }) {
      const { rows } = await pool.query(
        `SELECT id FROM (SELECT id, address FROM contacts
                          WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at > $2
                          ORDER BY created_at DESC LIMIT ${ROW_CAP}) c
          WHERE btrim(coalesce(address->>'country', '')) = '' OR btrim(coalesce(address->>'timezone', '')) = ''`,
        [sub.id, since]);
      return rows.map((r) => r.id);
    },
  },
  {
    id: "timezone_not_sub_account",
    title: "New contacts (not imported) whose time zone is not the sub-account's",
    logOnly: true,
    async perAccount(pool, sub, { since }) {
      const zone = subAccountLocation(sub).timezone;
      if (!zone) return [];
      const { rows } = await pool.query(
        `SELECT id, address->>'timezone' AS tz FROM contacts
          WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at > $2
            AND created_source IS DISTINCT FROM 'import' AND btrim(coalesce(address->>'timezone', '')) <> ''
          ORDER BY created_at DESC LIMIT ${ROW_CAP}`,
        [sub.id, since]);
      return rows.filter((r) => (normalizeTimeZone(r.tz) || r.tz) !== zone).map((r) => r.id);
    },
  },
  {
    id: "country_state_conflict",
    title: "Contacts whose country contradicts their state",
    async perAccount(pool, sub, { since }) {
      const { rows } = await pool.query(
        `SELECT id, address->>'state' AS state, address->>'country' AS country FROM contacts
          WHERE sub_account_id = $1 AND deleted_at IS NULL AND updated_at > $2
            AND btrim(coalesce(address->>'state', '')) <> '' AND btrim(coalesce(address->>'country', '')) <> ''
          ORDER BY updated_at DESC LIMIT ${ROW_CAP}`,
        [sub.id, since]);
      return rows.filter((r) => stateCountryConflict(r.state, r.country)).map((r) => r.id);
    },
  },
  {
    id: "sms_plus91_non_india",
    title: "Texts sent to +91 numbers from a sub-account outside India",
    async perAccount(pool, sub, { since }) {
      const cc = subAccountLocation(sub).countryCode;
      if (!cc || cc === "IN") return [];
      const { rows } = await pool.query(
        `SELECT id FROM activities
          WHERE sub_account_id = $1 AND type = ANY($2) AND created_at > $3 AND direction = 'outbound'
            AND regexp_replace(coalesce(to_number, ''), '^whatsapp:', '') LIKE '+91%'
          ORDER BY created_at DESC LIMIT ${ROW_CAP}`,
        [sub.id, SMS_TYPES, since]);
      return rows.map((r) => r.id);
    },
  },
  {
    id: "sms_failure_spike",
    title: "SMS failure rate spiked (last 24 h vs the 7 days before)",
    async perAccount(pool, sub, { now }) {
      const day = hoursAgo(now, 24);
      const { rows: [r] } = await pool.query(
        `SELECT count(*) FILTER (WHERE created_at > $3)::int AS n_now,
                count(*) FILTER (WHERE created_at > $3 AND status = ANY($5))::int AS f_now,
                count(*) FILTER (WHERE created_at <= $3)::int AS n_base,
                count(*) FILTER (WHERE created_at <= $3 AND status = ANY($5))::int AS f_base
           FROM activities
          WHERE sub_account_id = $1 AND type = ANY($2) AND created_at > $4 AND direction = 'outbound'`,
        [sub.id, SMS_TYPES, day, hoursAgo(now, 24 * 8), FAILED]);
      return failureSpike(r) ? [r] : [];
    },
    summarize: (sub, [r]) => ({ id: sub.id, name: sub.name || sub.id, count: r.f_now, samples: [], rate24h: rate(r.f_now, r.n_now), sent24h: r.n_now, rate7d: rate(r.f_base, r.n_base) }),
  },
  {
    id: "media_without_attachments",
    title: "Picture / video messages saved without their attachments",
    async perAccount(pool, sub, { since }) {
      const { rows } = await pool.query(
        `SELECT id FROM activities
          WHERE sub_account_id = $1 AND type = ANY($2) AND created_at > $3
            AND (type = 'mms' OR title LIKE 'MMS %')
            AND (jsonb_typeof(data->'attachments') IS DISTINCT FROM 'array' OR jsonb_array_length(data->'attachments') = 0)
          ORDER BY created_at DESC LIMIT ${ROW_CAP}`,
        [sub.id, SMS_TYPES, since]);
      return rows.map((r) => r.id);
    },
  },
  {
    id: "additional_custom_fields",
    title: "Values still written into custom fields named Additional Emails / Additional Phones",
    async perAccount(pool, sub, { since }) {
      const defs = await additionalFieldDefs(pool, sub.id);
      if (!defs.length) return [];
      const keys = defs.map((d) => d.id);
      const { rows } = await pool.query(
        `SELECT id FROM (SELECT id, custom_fields FROM contacts
                          WHERE sub_account_id = $1 AND deleted_at IS NULL AND updated_at > $2
                          ORDER BY updated_at DESC LIMIT ${ROW_CAP}) c
          WHERE EXISTS (SELECT 1 FROM unnest($3::text[]) k
                         WHERE btrim(coalesce(c.custom_fields->>k, '')) NOT IN ('', '[]', 'null'))`,
        [sub.id, since, keys]);
      return rows.map((r) => r.id);
    },
  },
  {
    id: "jobs_stuck",
    title: "Background jobs stuck running",
    async global(pool, { now }) {
      const { rows } = await pool.query(
        `SELECT id, sub_account_id, type FROM jobs
          WHERE status = 'in_progress' AND run_after <= now()
            AND (updated_at < $1 OR coalesce(started_at, created_at) < $2)
          ORDER BY created_at LIMIT 200`,
        [hoursAgo(now, 1), hoursAgo(now, 6)]);
      return rows.map((r) => ({ sub_account_id: r.sub_account_id, id: `${r.type}:${r.id}` }));
    },
  },
  {
    id: "outbox_backlog",
    title: "Event outbox backlog (workflows, audit, live updates waiting)",
    async global(pool) {
      const { rows: [r] } = await pool.query(
        `SELECT count(*)::int AS due, coalesce(extract(epoch FROM now() - min(created_at)), 0)::float AS oldest_s
           FROM outbox WHERE processed_at IS NULL AND available_at <= now()`);
      return r.due > 10_000 || r.oldest_s > 900 ? [{ sub_account_id: null, id: `${r.due} due, oldest ${Math.round(r.oldest_s / 60)} min` }] : [];
    },
  },
  {
    id: "phones_without_plus",
    title: "New contacts with a phone stored without a country code (+)",
    flag: "WATCHDOG_PHONE_PLUS",
    disabledReason: "enabled once phone-default ships (WATCHDOG_PHONE_PLUS=on)",
    async perAccount(pool, sub, { since }) {
      const { rows } = await pool.query(
        `SELECT id FROM (SELECT id, phone FROM contacts
                          WHERE sub_account_id = $1 AND deleted_at IS NULL AND created_at > $2
                          ORDER BY created_at DESC LIMIT ${ROW_CAP}) c
          WHERE btrim(coalesce(phone, '')) <> '' AND btrim(phone) NOT LIKE '+%'`,
        [sub.id, since]);
      return rows.map((r) => r.id);
    },
  },
];

/** A check that makes the run fail (and the day's e-mail go out): not ok, not disabled, not log-only. */
export const failingCheck = (r) => !r.ok && !r.disabled && !r.logOnly;

const rate = (f, n) => (n ? Math.round((f / n) * 1000) / 1000 : 0);

/** At least 20 texts in 24 h, at least 20% failed, at least double the 7-day rate and 10 points above it. */
export function failureSpike({ n_now: nNow, f_now: fNow, n_base: nBase, f_base: fBase }) {
  if (nNow < 20) return false;
  const now = fNow / nNow;
  const base = nBase ? fBase / nBase : 0;
  return now >= 0.2 && now >= base * 2 && now - base >= 0.1;
}

const US_NAMES = new Set(["us", "usa", "united states", "united states of america"]);

/**
 * True when the state is a state of another country than the one written: "Florida" with "India", "Ontario" with
 * "United States". Unknown countries / states are never a conflict (only what the location rule itself knows).
 */
export function stateCountryConflict(state, country) {
  const cc = countryCode(country) || (US_NAMES.has(String(country || "").trim().toLowerCase()) ? "US" : null);
  if (!cc || !String(state || "").trim()) return false;
  if (stateLocation(state, { country: cc })) return false; // a state of that country
  return Boolean(stateLocation(state, { country: "US" }) || stateLocation(state, { country: "CA" }) || stateLocation(state, { country: "AU" }));
}

async function subAccounts(pool) {
  const { rows } = await pool.query("SELECT id, name, timezone, country, data FROM sub_accounts ORDER BY id");
  return rows;
}

/** Runs every check -> [{ id, title, ok, count, accounts: [{ id, name, count, samples }], disabled?, error? }]. */
export async function runChecks(pool, { now = Date.now(), windowHours = WINDOW_HOURS, env = process.env, log = () => {}, disk = null } = {}) {
  const since = hoursAgo(now, windowHours);
  const subs = await subAccounts(pool);
  const byId = new Map(subs.map((s) => [s.id, s]));
  const out = [];
  for (const c of CHECKS) {
    const r = { id: c.id, title: c.title, ok: true, count: 0, accounts: [] };
    if (c.flag && !on(env[c.flag])) {
      out.push({ ...r, disabled: c.disabledReason || `off (${c.flag}=on enables it)` });
      continue;
    }
    try {
      if (c.global) {
        const items = await c.global(pool, { now, since });
        const groups = new Map();
        for (const it of items) {
          const key = it.sub_account_id || "";
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(it.id);
        }
        for (const [key, ids] of groups) r.accounts.push(finding(byId.get(key) || { id: key || "platform", name: key ? key : "Platform" }, ids));
      } else {
        for (const sub of subs) {
          const items = await c.perAccount(pool, sub, { now, since });
          if (items.length) r.accounts.push(c.summarize ? c.summarize(sub, items) : finding(sub, items));
        }
      }
    } catch (err) {
      log(`[watchdog] ${c.id} failed: ${err.message}`);
      r.error = String(err.message || err).slice(0, 300);
    }
    r.count = r.accounts.reduce((n, a) => n + a.count, 0);
    r.ok = !r.error && r.accounts.length === 0;
    if (c.logOnly) r.logOnly = true;
    out.push(r);
  }
  out.push(await diskForecastCheck(pool, { now, env, ...(disk || {}) }));
  out.push(await errorRateCheck(pool, { now }));
  return out;
}

/* ---- disk growth forecast ------------------------------------------------------------------------------------- */

export const DISK = Object.freeze({ warnUsedPct: 80, fullPct: 85, horizonDays: 30, historyDays: 30, minSpanDays: 2, minSamples: 3 });
const GB = 1024 ** 3;
const gb = (b) => `${(b / GB).toFixed(1)} GB`;

/** Least-squares slope (units per day) of [{ at: ms, v }]; null when too few points or too short a span. */
export function slopePerDay(points) {
  if (points.length < DISK.minSamples) return null;
  const xs = points.map((p) => p.at / 86_400_000);
  if (Math.max(...xs) - Math.min(...xs) < DISK.minSpanDays) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = points.reduce((a, p) => a + p.v, 0) / points.length;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => { num += (xs[i] - mx) * (p.v - my); den += (xs[i] - mx) ** 2; });
  return den ? num / den : null;
}

/**
 * samples: [{ at, used, total, db }] oldest first, the newest is now. -> { usedPct, perDay, dbPerDay, daysLeft, ok, detail }
 * daysLeft = days until FULL_PCT at the fitted rate (null = not enough history, Infinity = not growing).
 */
export function forecastDisk(samples) {
  const cur = samples[samples.length - 1];
  const usedPct = (cur.used / cur.total) * 100;
  const perDay = slopePerDay(samples.map((s) => ({ at: s.at, v: s.used })));
  const dbPerDay = slopePerDay(samples.filter((s) => s.db != null).map((s) => ({ at: s.at, v: s.db })));
  const room = (DISK.fullPct / 100) * cur.total - cur.used;
  const daysLeft = perDay == null ? null : perDay <= 0 ? Infinity : Math.max(0, room / perDay);
  const ok = usedPct < DISK.warnUsedPct && !(daysLeft != null && daysLeft < DISK.horizonDays);
  const growth = perDay == null ? `not enough history yet (${samples.length} sample(s))` : `${perDay >= 0 ? "+" : ""}${gb(perDay)}/day`;
  const left = daysLeft == null ? "" : daysLeft === Infinity ? ", not growing" : `, ${DISK.fullPct}% in ~${Math.round(daysLeft)} days`;
  const db = cur.db != null ? `; database ${gb(cur.db)}${dbPerDay != null ? ` (${dbPerDay >= 0 ? "+" : ""}${(dbPerDay / 1024 ** 2).toFixed(0)} MB/day)` : ""}` : "";
  return { usedPct, perDay, dbPerDay, daysLeft, ok, detail: `disk ${usedPct.toFixed(1)}% used (${gb(cur.used)} of ${gb(cur.total)}), ${growth}${left}${db}` };
}

/** The disk_forecast result (same shape as the other checks, plus metrics / detail). */
export async function diskForecastCheck(pool, { now = Date.now(), env = process.env, statfs = (p) => fsp.statfs(p), exists = existsSync } = {}) {
  const r = { id: "disk_forecast", title: "Server disk filling up (forecast)", ok: true, count: 0, accounts: [] };
  // production containers (NODE_ENV=production, docker-compose.yml) have the files mount at /srv/files
  const dir = env.WATCHDOG_DISK_PATH || (env.NODE_ENV === "production" ? "/srv/files" : "");
  if (!dir || !exists(dir)) return { ...r, disabled: `off (${dir || "no files directory"} is not mounted here)` };
  try {
    const st = await statfs(dir);
    const total = Number(st.blocks) * Number(st.bsize);
    const used = total - Number(st.bavail) * Number(st.bsize); // what is left for us, as df shows it
    const { rows: [d] } = await pool.query("SELECT pg_database_size(current_database())::bigint AS b");
    const metrics = { at: now, used, total, db: Number(d.b) };
    const { rows } = await pool.query(
      `SELECT e->'metrics' AS m FROM watchdog_runs w, jsonb_array_elements(w.results) e
        WHERE w.finished_at IS NOT NULL AND w.started_at > $1 AND jsonb_typeof(w.results) = 'array' AND e->>'id' = 'disk_forecast'
        ORDER BY w.started_at`, [hoursAgo(now, 24 * DISK.historyDays)]);
    const history = rows.map((x) => x.m).filter((m) => m && Number(m.total) > 0 && Number(m.at) < now)
      .map((m) => ({ at: Number(m.at), used: Number(m.used), total: Number(m.total), db: m.db == null ? null : Number(m.db) }));
    const f = forecastDisk([...history, metrics]);
    const out = { ...r, ok: f.ok, metrics, detail: f.detail, forecast: { usedPct: f.usedPct, perDay: f.perDay, dbPerDay: f.dbPerDay, daysLeft: f.daysLeft === Infinity ? null : f.daysLeft } };
    if (!f.ok) {
      out.count = 1;
      out.accounts = [{ id: "vps", name: "VPS disk", count: Math.round(f.usedPct), samples: [] }];
    }
    return out;
  } catch (err) {
    return { ...r, ok: false, error: String(err.message || err).slice(0, 300) };
  }
}

/* ---- API error rate ----------------------------------------------------------------------------------------- */

export const ERROR_RATE = Object.freeze({ maxRate: 0.01, minRequests: 500, days: 7 });
const pct = (x) => `${(x * 100).toFixed(x && x < 0.001 ? 3 : 2)}%`;

/** The error_rate result: 7-day 5xx share of API responses (ops_http_daily). */
export async function errorRateCheck(pool, { now = Date.now() } = {}) {
  const r = { id: "error_rate", title: `API server errors (last ${ERROR_RATE.days} days)`, ok: true, count: 0, accounts: [] };
  try {
    const t = await trafficSummary(pool, { now, days: ERROR_RATE.days });
    const detail = `API, last ${t.days} days: ${t.requests.toLocaleString("en-US")} requests, ${t.serverErrors.toLocaleString("en-US")} server errors (${pct(t.errorRate)}), `
      + `${t.clientErrors.toLocaleString("en-US")} 4xx, ${t.slow.toLocaleString("en-US")} slower than 1 s, average ${Math.round(t.avgMs)} ms`;
    const ok = !(t.requests >= ERROR_RATE.minRequests && t.errorRate >= ERROR_RATE.maxRate);
    return { ...r, ok, count: ok ? 0 : t.serverErrors, detail, metrics: t };
  } catch (err) {
    return { ...r, ok: false, error: String(err.message || err).slice(0, 300) };
  }
}

/** The summary e-mail (plain text). */
export function summaryText(results, { windowHours = WINDOW_HOURS, at = new Date() } = {}) {
  const bad = results.filter(failingCheck);
  const lines = [`${BRAND.name} production watchdog, ${at.toISOString()} (rows of the last ${windowHours} h)`, ""];
  lines.push(bad.length ? `${bad.length} check(s) found something:` : "All checks passed.", "");
  for (const r of bad) {
    lines.push(`* ${r.title} [${r.id}]${r.error ? ` - the check itself failed: ${r.error}` : r.detail ? `: ${r.detail}` : `: ${r.count}`}`);
    if (r.detail) continue;
    for (const a of r.accounts) {
      const extra = a.rate24h !== undefined ? ` (24 h: ${Math.round(a.rate24h * 100)}% of ${a.sent24h}; 7 days: ${Math.round(a.rate7d * 100)}%)` : "";
      lines.push(`    ${a.name} (${a.id}): ${a.count}${extra}${a.samples.length ? `  e.g. ${a.samples.join(", ")}` : ""}`);
    }
  }
  const look = results.filter((r) => r.logOnly && !r.ok && r.count);
  if (look.length) {
    lines.push("", "For a look (log only, never fails the run):");
    for (const r of look) lines.push(`* ${r.title} [${r.id}]: ${r.accounts.map((a) => `${a.name} ${a.count}`).join(", ")}`);
  }
  const traffic = results.find((r) => r.id === "error_rate" && r.detail);
  if (traffic) lines.push("", traffic.detail);
  const disk = results.find((r) => r.id === "disk_forecast" && r.detail && r.ok);
  if (disk) lines.push(`Server ${disk.detail}`);
  lines.push("", "Details: Platform Settings > Overview, or GET /api/v1/admin/watchdog. Checks: server/src/ops/watchdog.js.");
  return lines.join("\n");
}

/** Runs the checks, stores the run, sends the day's one summary e-mail when something failed (and the weekly one). */
export async function runWatchdog(pool, { now = Date.now(), windowHours = WINDOW_HOURS, env = process.env, transport = null, log = () => {}, disk = null } = {}) {
  const { rows: [run] } = await pool.query("INSERT INTO watchdog_runs (started_at, window_hours) VALUES ($1, $2) RETURNING id", [new Date(now), windowHours]);
  const results = await runChecks(pool, { now, windowHours, env, log, disk });
  const failing = results.filter(failingCheck).length;
  await pool.query("UPDATE watchdog_runs SET finished_at = now(), ok = $2, failing = $3, results = $4 WHERE id = $1",
    [run.id, failing === 0, failing, JSON.stringify(results)]);
  let emailed = false;
  for (const r of results) if (r.logOnly && !r.ok) log(`[watchdog] (log only) ${r.id}: ${r.count} ${JSON.stringify(r.accounts.map((a) => [a.id, a.count]))}`);
  // The weekly summary: production, on WATCHDOG_WEEKLY_DAY (UTC weekday, default 1 = Monday), even when all checks pass.
  const weeklyDay = Number(env.WATCHDOG_WEEKLY_DAY ?? 1);
  const weekly = env.NODE_ENV === "production" && !/^(off|-1)$/i.test(String(env.WATCHDOG_WEEKLY_DAY ?? "")) && new Date(now).getUTCDay() === weeklyDay;
  if (failing || weekly) {
    if (failing) log(`[watchdog] ${failing} check(s) failing: ${results.filter(failingCheck).map((r) => `${r.id}=${r.count}`).join(", ")}`);
    const day = new Date(now).toISOString().slice(0, 10);
    const { rows: [sent] } = await pool.query(
      "SELECT 1 FROM watchdog_runs WHERE emailed_at IS NOT NULL AND (emailed_at AT TIME ZONE 'UTC')::date = $1::date LIMIT 1", [day]);
    const to = alertRecipient(env);
    if (!sent && transport && to) {
      try {
        await transport.send({
          to, subject: (failing ? `${BRAND.name} watchdog: ${failing} check(s) need a look` : `${BRAND.name} weekly summary: all checks passed`).slice(0, 200),
          text: summaryText(results, { windowHours, at: new Date(now) }), fromName: `${BRAND.name} VPS monitor`, tags: { category: "ops_alert" },
        });
        emailed = true;
        await pool.query("UPDATE watchdog_runs SET emailed_at = $2 WHERE id = $1", [run.id, new Date(now)]);
      } catch (err) {
        log(`[watchdog] summary e-mail not sent: ${err.message}`);
        await pool.query("UPDATE watchdog_runs SET email_error = $2 WHERE id = $1", [run.id, String(err.message || err).slice(0, 300)]);
      }
    } else if (!transport) {
      await pool.query("UPDATE watchdog_runs SET email_error = 'SES is not configured' WHERE id = $1", [run.id]);
    }
  }
  await pool.query("DELETE FROM watchdog_runs WHERE started_at < $1", [hoursAgo(now, 24 * 90)]);
  await pruneHttpDaily(pool).catch((err) => log(`[watchdog] ops_http_daily prune: ${err.message}`));
  return { id: Number(run.id), ok: failing === 0, failing, results, emailed };
}

/** The newest finished run (null before the first). */
export async function latestWatchdog(pool) {
  const { rows: [r] } = await pool.query(
    "SELECT id, started_at, finished_at, window_hours, ok, failing, results, emailed_at, email_error FROM watchdog_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1");
  if (!r) return null;
  return { id: Number(r.id), startedAt: r.started_at, finishedAt: r.finished_at, windowHours: r.window_hours, ok: r.ok, failing: r.failing, results: r.results, emailedAt: r.emailed_at, emailError: r.email_error };
}

/** Daily in the worker (first run 15 minutes after start); WATCHDOG=off disables it. */
export function startWatchdog(pool, { transport = null, env = process.env, log = (m) => console.warn(m), everyMs = 24 * 3600_000, firstAfterMs = 15 * 60_000 } = {}) {
  if (/^(0|off|false|no)$/i.test(String(env.WATCHDOG || "").trim())) return { stop: () => {} };
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runWatchdog(pool, { transport, env, log }); } catch (err) { log(`[watchdog] run failed: ${err.message}`); } finally { running = false; }
  };
  const first = setTimeout(tick, firstAfterMs);
  const timer = setInterval(tick, everyMs);
  first.unref?.();
  timer.unref?.();
  return { stop: () => { clearTimeout(first); clearInterval(timer); } };
}
