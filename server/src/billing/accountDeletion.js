/**
 * Customer-requested and scheduled account deletion on the VPS (ports of functions/src/dataRights/deletion.js, agency
 * part, and functions/src/billing/lifecycle.js tick(), purge part). Nothing is deleted when it is asked for: a
 * request only schedules it, and the deletion sweep (the daily billing sweep, src/billing/lifecycle.js, in the worker)
 * purges once the undo window has passed.
 *
 *   sub-account   sub_accounts.lifecycle_status = "pending_deletion" + purge_at (admin/accounts.js scheduleDeletion:
 *                 the agency's 24 h undo, core.SUB_ACCOUNT_UNDO_HOURS; a workspace admin asking for their own workspace,
 *                 deletion_scope "workspace": core.SELF_DELETION_GRACE_DAYS). A sub-account scheduled on Firebase
 *                 arrives the same way with the tenancy reload. Purged by purgeDueSubAccounts.
 *   agency        account_deletion_requests "agency_<id>" (requestAgencyDeletion / undoAgencyDeletion / agencyStatus,
 *                 the accountDeletion callable agency_* actions, admin/extras.js): core.AGENCY_DELETION_GRACE_DAYS.
 *                 Purged by purgeDueAgencies.
 *   one login     eraseLoginFromSupport (src/support): the person leaves support and the suggestions board (also done
 *                 for every login an agency purge removes). Deleting the sign-in itself stays with Firebase Auth.
 *
 * deletionSweep(pool, { now, apply, files, log }):
 *   - never purges before purge_at, and never when the recorded window is shorter than the rule allows (24 h for a
 *     sub-account the agency deleted, 7 days for one that deleted itself, 14 days for an agency) or when the request
 *     time is missing: such rows are reported as `refused` and left alone;
 *   - apply false (BILLING_PURGE is not "on"): a dry run, the due rows are only listed (`due`);
 *   - apply true: purge_started_at is stamped first (no undo from then on; a run that dies half-way is carried on by
 *     the next one), every table row of the workspace goes (src/billing/purge.js, accounting records kept), then its
 *     file folders, and an audit entry is written (subaccount.purge_started / subaccount.purged / agency.purged,
 *     system actor). Repeating it finds nothing more to do.
 */
import { core } from "./core.js";
import { purgeAgency, purgeSubAccount } from "./purge.js";
import * as tenancy from "../repo/tenancy.js";
import { writeAudit } from "../admin/audit.js";
import { eraseLoginFromSupport } from "../support/index.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { renderEmail, platformBrand, subjectLine } = require("../calendars/vendor/emailLayout.cjs");

const HOUR = 3600000;
const DAY = 24 * HOUR;
const SLACK_MS = 60000; // clock differences between the request and the check
const SYSTEM = { type: "system", id: "account_deletion", name: "Account deletion", source: "system" };
const AGENCY_OWNER_ROLES = ["agency_owner", "agency_admin", "admin", "owner"];
const iso = (ms) => new Date(ms).toISOString();
const ms = (v) => (v instanceof Date ? v.getTime() : Date.parse(v || ""));
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sameName = (typed, real) => String(typed ?? "").trim() === String(real ?? "").trim() && String(real ?? "").trim() !== "";

class DeletionError extends Error {
  constructor(code, message) { super(message); this.name = "DeletionError"; this.code = code; }
}

/** The shortest undo window a scheduled sub-account deletion may have. */
export function minimumGraceMs(sub) {
  return sub?.deletion_scope === "workspace" ? core.SELF_DELETION_GRACE_DAYS * DAY : core.SUB_ACCOUNT_UNDO_HOURS * HOUR;
}

/**
 * Why this pending sub-account may not be purged now (null = it may). "waiting" = its undo window is still open; any
 * other answer is a refusal (the recorded window is not one the rules allow).
 */
export function subAccountPurgeBlock(sub, now = Date.now()) {
  if (!sub || sub.lifecycle_status !== "pending_deletion") return "not_pending";
  const purgeAt = ms(sub.purge_at);
  if (!Number.isFinite(purgeAt)) return "no_purge_at";
  if (purgeAt > now) return "waiting";
  const askedAt = ms(sub.deletion_requested_at);
  if (!Number.isFinite(askedAt)) return "no_request_time";
  if (purgeAt - askedAt < minimumGraceMs(sub) - SLACK_MS || now - askedAt < minimumGraceMs(sub) - SLACK_MS) return "grace_too_short";
  return null;
}

/** Same for an agency deletion request (account_deletion_requests row). */
export function agencyPurgeBlock(req, now = Date.now()) {
  if (!req || req.status !== "pending" || req.scope !== "agency") return "not_pending";
  const purgeAt = ms(req.purge_at);
  const askedAt = ms(req.requested_at);
  if (!Number.isFinite(purgeAt)) return "no_purge_at";
  if (purgeAt > now) return "waiting";
  if (!Number.isFinite(askedAt)) return "no_request_time";
  const min = core.AGENCY_DELETION_GRACE_DAYS * DAY - SLACK_MS;
  if (purgeAt - askedAt < min || now - askedAt < min) return "grace_too_short";
  return null;
}

const audit = (pool, entry) => writeAudit(pool, { actor: SYSTEM, ...entry });

/* ---- the sweep -------------------------------------------------------------------------------------------------- */

/** Pending sub-accounts whose undo window has passed. -> { due: [], refused: [], purged: [], partial: [], waiting } */
export async function purgeDueSubAccounts(pool, { now = Date.now(), apply = false, files = null, log = () => {} } = {}) {
  const out = { due: [], refused: [], purged: [], partial: [], waiting: 0, results: [] };
  const { rows } = await pool.query("SELECT id FROM sub_accounts WHERE lifecycle_status = 'pending_deletion' ORDER BY id LIMIT 500");
  for (const { id } of rows) {
    const sub = await tenancy.getSubAccountDoc(pool, id);
    const block = subAccountPurgeBlock(sub, now);
    if (block === "waiting" || block === "not_pending") { if (block === "waiting") out.waiting++; continue; }
    const agencyId = sub.agency_id || null;
    if (block) {
      out.refused.push({ id, reason: block, purge_at: sub.purge_at || null });
      log(`[deletion] sub-account ${id} not purged: ${block}`);
      continue;
    }
    out.due.push({ id, agency_id: agencyId, purge_at: sub.purge_at, scope: sub.deletion_scope || "agency" });
    if (!apply) continue;
    try {
      if (!sub.purge_started_at) {
        // Stamped first: no undo from here on (accounts.undoDeletion refuses), and a run that dies half-way is resumed.
        await tenancy.upsertSubAccountDoc(pool, id, { ...withoutId(sub), purge_started_at: iso(now) });
        await audit(pool, { agencyId, subAccountId: id, action: "subaccount.purge_started", targetType: "sub_account", targetId: id, documentName: sub.name || null,
          summary: `Permanent deletion of sub-account "${sub.name || id}" started (undo window ended ${sub.purge_at})`, metadata: { purge_at: sub.purge_at, scope: sub.deletion_scope || "agency" } });
      }
      const r = await purgeSubAccount(pool, id, { log, files });
      out.results.push({ id, agency_id: agencyId, ...r });
      if (r.complete) {
        out.purged.push(id);
        const rowsDeleted = Object.values(r.deleted).reduce((a, b) => a + b, 0);
        await audit(pool, { agencyId, subAccountId: id, action: "subaccount.purged", targetType: "sub_account", targetId: id, documentName: sub.name || null,
          summary: `Sub-account "${sub.name || id}" was permanently deleted (${plural(rowsDeleted, "record")})`, metadata: { rows: rowsDeleted, tables: Object.keys(r.deleted).length, ...(r.files ? { files: r.files } : {}) } });
      } else {
        out.partial.push(id);
      }
    } catch (err) {
      out.refused.push({ id, reason: "failed", error: String(err.message).slice(0, 300) });
      log(`[deletion] purge of ${id} failed: ${err.message}`);
    }
  }
  return out;
}

const withoutId = (d) => { const { id: _id, ...rest } = d || {}; return rest; }; // eslint-disable-line no-unused-vars

/** Agencies whose owner asked for deletion and whose 14 days have passed. -> { due, refused, purged, partial, waiting } */
export async function purgeDueAgencies(pool, { now = Date.now(), apply = false, files = null, log = () => {} } = {}) {
  const out = { due: [], refused: [], purged: [], partial: [], waiting: 0, results: [] };
  const { rows } = await pool.query("SELECT * FROM account_deletion_requests WHERE status = 'pending' ORDER BY purge_at LIMIT 200");
  for (const req of rows) {
    const block = agencyPurgeBlock(req, now);
    if (block === "waiting") { out.waiting++; continue; }
    if (block || req.id !== `agency_${req.agency_id}`) {
      out.refused.push({ id: req.id, agency_id: req.agency_id, reason: block || "bad_id" });
      log(`[deletion] agency ${req.agency_id} not purged: ${block || "bad_id"}`);
      continue;
    }
    out.due.push({ agency_id: req.agency_id, purge_at: iso(ms(req.purge_at)) });
    if (!apply) continue;
    try {
      // Re-read and stamp in one statement: an undo that came in meanwhile wins.
      const started = await pool.query(
        "UPDATE account_deletion_requests SET purge_started_at = coalesce(purge_started_at, $2), updated_at = now() WHERE id = $1 AND status = 'pending' AND purge_at = $3 RETURNING purge_started_at",
        [req.id, iso(now), req.purge_at],
      );
      if (!started.rowCount) continue;
      if (!req.purge_started_at) {
        await audit(pool, { agencyId: req.agency_id, action: "agency.purge_started", targetType: "agency", targetId: req.agency_id, documentName: req.data?.agency_name || null,
          summary: `Permanent deletion of the agency "${req.data?.agency_name || req.agency_id}" started`, metadata: { purge_at: iso(ms(req.purge_at)) } });
      }
      const r = await purgeAgency(pool, req.agency_id, { log, files, eraseLogin: (uid) => eraseLoginFromSupport(pool, uid, { files }) });
      out.results.push({ agency_id: req.agency_id, ...r });
      if (!r.complete) { out.partial.push(req.agency_id); continue; }
      await pool.query("UPDATE account_deletion_requests SET status = 'purged', purged_at = $2, updated_at = now() WHERE id = $1", [req.id, iso(now)]);
      out.purged.push(req.agency_id);
      await audit(pool, { agencyId: req.agency_id, action: "agency.purged", targetType: "agency", targetId: req.agency_id, documentName: req.data?.agency_name || null,
        summary: `The agency "${req.data?.agency_name || req.agency_id}" was permanently deleted (${plural(r.sub_accounts, "sub-account")}, ${plural(r.users, "login")})`,
        metadata: { sub_accounts: r.sub_accounts, users: r.users, users_kept_elsewhere: r.users_kept_elsewhere, auth_logins_left: (r.auth_logins_left || []).slice(0, 50) } });
    } catch (err) {
      out.refused.push({ id: req.id, agency_id: req.agency_id, reason: "failed", error: String(err.message).slice(0, 300) });
      log(`[deletion] agency purge ${req.agency_id} failed: ${err.message}`);
    }
  }
  return out;
}

/** Both of the above. Agency purges run last (as in lifecycle.tick). */
export async function deletionSweep(pool, opts = {}) {
  const subAccounts = await purgeDueSubAccounts(pool, opts);
  const agencies = await purgeDueAgencies(pool, opts);
  return { apply: Boolean(opts.apply), sub_accounts: subAccounts, agencies };
}

/* ---- deletions done on Firebase (tenancy still served by Firebase) ---------------------------------------------- */

/**
 * While tenancy is on Firebase, a sub-account / agency / login can be deleted there for good (lifecycle.tick,
 * deleteStaffLogin) before the next tenancy reload brings "pending_deletion" over: the Firebase documents are simply
 * gone, and the VPS rows stay. Given the ids that DO exist in a complete, fresh Firebase export
 * (migration/importer/firebase-deletions.mjs), this schedules the rest on the VPS, never purging anything at once:
 *   - a sub-account missing from the export: pending_deletion, deletion_scope "firebase", 24 h undo window (a tenancy
 *     reload that still has it puts it back), then the sweep purges it;
 *   - an agency missing from the export: an account_deletion_requests row with the full 14 days;
 *   - a login missing from the export (never a platform admin): leaves support and the suggestions board at once
 *     (eraseLoginFromSupport) and its VPS profile is removed; Firebase already deleted the login itself.
 * Refused (nothing done) when an id list is empty or has less than `minRatio` of the VPS rows: a partial export.
 * apply false: only lists. -> { sub_accounts: [], agencies: [], users: [], refused? }
 */
export async function reconcileFirebaseDeletions(pool, { subAccountIds, agencyIds, userIds, apply = false, now = Date.now(), minRatio = 0.5, files = null, log = () => {} } = {}) {
  const out = { apply: Boolean(apply), sub_accounts: [], agencies: [], users: [] };
  const sets = { sub_accounts: subAccountIds, agencies: agencyIds, users: userIds };
  const tables = { sub_accounts: "sub_accounts", agencies: "agencies", users: "users" };
  for (const [k, set] of Object.entries(sets)) {
    if (!(set instanceof Set)) continue;
    const have = (await pool.query(`SELECT count(*)::int AS n FROM ${tables[k]}`)).rows[0].n;
    if (!set.size || set.size < have * minRatio) {
      out.refused = `${k}: the export lists ${set.size} but the VPS has ${have}; this looks like a partial export, nothing was changed.`;
      return out;
    }
  }
  if (subAccountIds instanceof Set) {
    const { rows } = await pool.query("SELECT id, agency_id, name, lifecycle_status FROM sub_accounts WHERE NOT (id = ANY($1::text[])) ORDER BY id", [[...subAccountIds]]);
    for (const r of rows) {
      out.sub_accounts.push({ id: r.id, agency_id: r.agency_id, already_pending: r.lifecycle_status === "pending_deletion" });
      if (!apply || r.lifecycle_status === "pending_deletion") continue;
      const sub = await tenancy.getSubAccountDoc(pool, r.id);
      const purgeAt = iso(now + core.SUB_ACCOUNT_UNDO_HOURS * HOUR);
      await tenancy.upsertSubAccountDoc(pool, r.id, { ...withoutId(sub), lifecycle_status: "pending_deletion", previous_lifecycle_status: sub.lifecycle_status || "active",
        deletion_requested_at: iso(now), deletion_requested_by: null, deletion_scope: "firebase", purge_at: purgeAt, updated_at: iso(now) });
      await audit(pool, { agencyId: r.agency_id, subAccountId: r.id, action: "subaccount.deletion_scheduled", targetType: "sub_account", targetId: r.id, documentName: r.name || null,
        summary: `Sub-account "${r.name || r.id}" was deleted on Firebase; its VPS data is deleted after ${purgeAt}`, metadata: { purge_at: purgeAt, source: "firebase_export" } });
    }
  }
  if (agencyIds instanceof Set) {
    const { rows } = await pool.query(
      `SELECT a.id, a.name FROM agencies a WHERE NOT (a.id = ANY($1::text[]))
          AND NOT EXISTS (SELECT 1 FROM account_deletion_requests d WHERE d.id = 'agency_' || a.id AND d.status = 'pending') ORDER BY a.id`,
      [[...agencyIds]],
    );
    for (const r of rows) {
      out.agencies.push({ id: r.id });
      if (!apply) continue;
      const purgeAt = iso(now + core.AGENCY_DELETION_GRACE_DAYS * DAY);
      await pool.query(
        `INSERT INTO account_deletion_requests (id, scope, agency_id, status, requested_at, requested_by, purge_at, data) VALUES ($1, 'agency', $2, 'pending', $3, NULL, $4, $5)
         ON CONFLICT (id) DO UPDATE SET status = 'pending', requested_at = EXCLUDED.requested_at, purge_at = EXCLUDED.purge_at, purge_started_at = NULL, purged_at = NULL,
           cancelled_at = NULL, cancelled_by = NULL, data = EXCLUDED.data, updated_at = now()`,
        [`agency_${r.id}`, r.id, iso(now), purgeAt, { agency_name: String(r.name || "").slice(0, 200), source: "firebase_export" }],
      );
      await audit(pool, { agencyId: r.id, action: "agency.deletion_requested", targetType: "agency", targetId: r.id, documentName: r.name || null,
        summary: `The agency "${r.name || r.id}" was deleted on Firebase; its VPS data is deleted after ${purgeAt}`, metadata: { purge_at: purgeAt, source: "firebase_export" } });
    }
  }
  if (userIds instanceof Set) {
    const { rows } = await pool.query("SELECT id, agency_id, role FROM users WHERE NOT (id = ANY($1::text[])) AND coalesce(role, '') NOT IN ('platform_admin', 'platformAdmin') ORDER BY id", [[...userIds]]);
    for (const r of rows) {
      out.users.push({ id: r.id });
      if (!apply) continue;
      try {
        const erased = await eraseLoginFromSupport(pool, r.id, { files });
        await pool.query("DELETE FROM users WHERE id = $1", [r.id]);
        await audit(pool, { agencyId: r.agency_id, action: "user.deleted", targetType: "user", targetId: r.id,
          summary: "A login deleted on Firebase was removed from the VPS (support requests deleted, suggestions made anonymous)", metadata: { support: erased.support, ideas: erased.ideas, source: "firebase_export" } });
      } catch (err) {
        log(`[deletion] login ${r.id}: ${err.message}`);
      }
    }
  }
  return out;
}

/* ---- agency deletion requests (dataRights/deletion.js agencyStatus / requestAgencyDeletion / undoAgencyDeletion) -- */

/**
 * createAgencyDeletion({ pool, mail, appUrl, now }) -> { status(agencyId), request({ agencyId, caller, confirmName }),
 * undo({ agencyId, caller }), pending(agencyId) }. `caller` = { uid, profile, token } of an agency owner (checked by
 * the caller, admin/extras.js). `mail({ to, subject, html, text, category })` sends from the platform.
 */
export function createAgencyDeletion({ pool, mail = null, appUrl = "", now = () => Date.now() }) {
  const fail = (code, message) => new DeletionError(code, message);
  const callerEmail = (c) => c?.token?.email || c?.profile?.email || null;
  const whenText = (t) => new Date(t).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" });

  async function load(agencyId) {
    const { rows } = await pool.query("SELECT * FROM account_deletion_requests WHERE id = $1", [`agency_${agencyId}`]);
    return rows[0] || null;
  }
  const isoOf = (v) => (v ? iso(ms(v)) : null);

  async function legalHolds(db, agencyId) {
    const { rows } = await db.query(
      `SELECT s.id, s.name, count(r.*)::int AS n FROM sub_accounts s JOIN call_recordings r ON r.sub_account_id = s.id AND r.legal_hold
        WHERE s.agency_id = $1 GROUP BY s.id, s.name ORDER BY s.name`, [agencyId],
    ).catch(() => ({ rows: [] }));
    return rows;
  }

  async function owners(agencyId) {
    const { rows } = await pool.query("SELECT id, email::text AS email FROM users WHERE agency_id = $1 AND role = ANY($2::text[]) AND coalesce(status, 'active') = 'active'", [agencyId, AGENCY_OWNER_ROLES]);
    return rows;
  }

  /** Bell entry + e-mail to the agency's active owners (and `alsoTo`). Never throws. */
  async function tellOwners(agencyId, { title, body, link, dedupe, subject = null, text = "", button = null, except = [], alsoTo = null }) {
    let list = [];
    try {
      list = await owners(agencyId);
      for (const o of list) {
        if (except.includes(o.id)) continue;
        await pool.query(
          `INSERT INTO staff_notifications (id, user_id, agency_id, type, title, body, link) VALUES ($1, $2, $3, 'account_deletion', $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
          [`${dedupe}_${o.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300), o.id, agencyId, title.slice(0, 300), body.slice(0, 2000), link],
        );
      }
    } catch (err) {
      console.warn("[deletion] owners not notified:", err?.message);
    }
    if (subject && mail) {
      const to = new Set([...list.map((o) => o.email), alsoTo].filter(Boolean).map((e) => String(e).toLowerCase()));
      for (const address of to) {
        try {
          const m = renderEmail({ title: subject, intro: text.split(/\n{2,}/), brand: platformBrand(), button: button ? { label: button.label, url: `${appUrl}${button.path}` } : null });
          await mail({ accountId: null, to: address, subject: subjectLine(subject), html: m.html, text: m.text, category: "security_notice" });
        } catch (err) {
          console.warn("[deletion] e-mail not sent:", err?.message);
        }
      }
    }
  }

  async function status(agencyId) {
    const agency = await tenancy.getAgencyDoc(pool, agencyId);
    if (!agency) throw fail("not-found", "Agency not found.");
    const r = await load(agencyId);
    const req = r && r.status === "pending" ? r : null;
    const { rows: subs } = await pool.query("SELECT id, name FROM sub_accounts WHERE agency_id = $1 ORDER BY name LIMIT 5000", [agencyId]);
    const held = await legalHolds(pool, agencyId);
    return {
      agency_id: agencyId, name: agency.name || "", pending: Boolean(req), purge_at: isoOf(req?.purge_at), requested_at: isoOf(req?.requested_at),
      requested_by: req?.data?.requested_by_email || null, can_undo: Boolean(req) && ms(req.purge_at) > now() && !req.purge_started_at,
      sub_accounts: subs.map((s) => ({ id: s.id, name: s.name || s.id })), legal_holds: held.reduce((a, h) => a + h.n, 0),
      legal_hold_sub_accounts: held.map((h) => h.name || h.id), grace_days: core.AGENCY_DELETION_GRACE_DAYS,
    };
  }

  async function request({ agencyId, caller, confirmName = "" }) {
    const agency = await tenancy.getAgencyDoc(pool, agencyId);
    if (!agency) throw fail("not-found", "Agency not found.");
    if (!sameName(confirmName, agency.name || agencyId)) throw fail("invalid-argument", "Type the name of the agency exactly as it is shown to confirm.");
    const t = now();
    const purgeAt = iso(t + core.AGENCY_DELETION_GRACE_DAYS * DAY);
    const client = await pool.connect();
    let res;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`agency_deletion:${agencyId}`]);
      const cur = (await client.query("SELECT * FROM account_deletion_requests WHERE id = $1 FOR UPDATE", [`agency_${agencyId}`])).rows[0];
      if (cur?.status === "pending") {
        res = { already: true, purge_at: isoOf(cur.purge_at) };
      } else {
        const held = await legalHolds(client, agencyId);
        if (held.length) {
          const h = held[0];
          throw fail("failed-precondition", `${plural(h.n, "call recording")} in "${h.name || h.id}" ${h.n === 1 ? "is" : "are"} on legal hold, so the agency cannot be deleted. Release the hold on each one first.`);
        }
        const subs = (await client.query("SELECT count(*)::int AS n FROM sub_accounts WHERE agency_id = $1", [agencyId])).rows[0].n;
        await client.query(
          `INSERT INTO account_deletion_requests (id, scope, agency_id, status, requested_at, requested_by, purge_at, purge_started_at, purged_at, cancelled_at, cancelled_by, data, updated_at)
           VALUES ($1, 'agency', $2, 'pending', $3, $4, $5, NULL, NULL, NULL, NULL, $6, now())
           ON CONFLICT (id) DO UPDATE SET status = 'pending', requested_at = EXCLUDED.requested_at, requested_by = EXCLUDED.requested_by, purge_at = EXCLUDED.purge_at,
             purge_started_at = NULL, purged_at = NULL, cancelled_at = NULL, cancelled_by = NULL, data = EXCLUDED.data, updated_at = now()`,
          [`agency_${agencyId}`, agencyId, iso(t), caller.uid, purgeAt, { agency_name: String(agency.name || "").slice(0, 200), requested_by_email: callerEmail(caller) }],
        );
        res = { already: false, subs };
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (res.already) return { ok: true, already: true, purge_at: res.purge_at };
    const who = callerEmail(caller) || "An owner";
    await writeAudit(pool, {
      agencyId, actor: caller, action: "agency.deletion_requested", targetType: "agency", targetId: agencyId,
      summary: `Asked to permanently delete the agency "${agency.name || agencyId}" and its ${plural(res.subs, "sub-account")}`,
      metadata: { purge_at: purgeAt, grace_days: core.AGENCY_DELETION_GRACE_DAYS, sub_accounts: res.subs },
    });
    await tellOwners(agencyId, {
      title: "This agency is scheduled for deletion",
      body: `${who} asked to delete the agency. Everything is permanently deleted on ${purgeAt.slice(0, 10)} unless an owner undoes it.`,
      link: "/settings?tab=data-deletion",
      dedupe: `agency_deletion_${agencyId}_${purgeAt}`,
      subject: `"${agency.name || "Your agency"}" is scheduled for permanent deletion`,
      text: [
        `${who} asked to permanently delete the agency "${agency.name || agencyId}".`,
        "",
        `Nothing changes until ${whenText(purgeAt)}. On that date the agency, its ${plural(res.subs, "sub-account")}, everything in them, uploaded files and every team login are deleted for good. Invoices and payment records of the subscription are kept as accounting records.`,
        "",
        `To keep the agency, an owner can open Settings > Data & Deletion in the app and choose Undo before then (${core.AGENCY_DELETION_GRACE_DAYS} days from the request).`,
      ].join("\n"),
      button: { label: "Open Data & Deletion", path: "/settings?tab=data-deletion" },
    });
    return { ok: true, purge_at: purgeAt, grace_days: core.AGENCY_DELETION_GRACE_DAYS };
  }

  async function undo({ agencyId, caller }) {
    const t = now();
    const r = await pool.query(
      `UPDATE account_deletion_requests SET status = 'cancelled', cancelled_at = $2, cancelled_by = $3, updated_at = now()
        WHERE id = $1 AND status = 'pending' AND purge_started_at IS NULL AND purge_at > $2 RETURNING data`,
      [`agency_${agencyId}`, iso(t), caller.uid],
    );
    if (!r.rowCount) {
      const cur = await load(agencyId);
      if (!cur || cur.status !== "pending") throw fail("failed-precondition", "This agency is not scheduled for deletion.");
      throw fail("failed-precondition", "The undo window has passed.");
    }
    const name = r.rows[0].data?.agency_name || agencyId;
    await writeAudit(pool, { agencyId, actor: caller, action: "agency.deletion_undone", targetType: "agency", targetId: agencyId, summary: `Undid the deletion of the agency "${name}"` });
    await tellOwners(agencyId, {
      title: "This agency will not be deleted", body: `${callerEmail(caller) || "An owner"} undid the deletion. Nothing was removed.`,
      link: "/settings?tab=data-deletion", dedupe: `agency_deletion_undone_${agencyId}_${t}`, except: [caller.uid],
    });
    return { ok: true };
  }

  async function pending(agencyId) {
    const r = agencyId ? await load(agencyId) : null;
    return r && r.status === "pending" ? r : null;
  }

  return { status, request, undo, pending };
}

export { DeletionError };
