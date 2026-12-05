/**
 * Contact bulk jobs added for HighLevel parity (docs/vps/PARITY_CONTACTS.md), run by src/jobs/runner.js like the
 * others in handlers.js:
 *
 *   contacts_export                 CSV of the selection (standard columns + every contact custom field). Part 0 (the
 *                                   header) is written when the job is created; each chunk appends one part to
 *                                   job_export_parts; GET /accounts/:a/jobs/:id/export.csv streams them.
 *   contacts_add_to_workflow        "Trigger automation": enrolls each contact in a published workflow
 *                                   (workflows/enroll.js manualEnroll; contacts already in it are skipped).
 *   contacts_remove_from_workflow   takes each contact out of the workflow (its waiting runs are stopped).
 *   contacts_verify_email           "Verify email addresses": checks each address (syntax + the domain's mail servers)
 *                                   and keeps the result on the contact (extra.email_verification). Contacts marked
 *                                   "Exclude from email verification" are skipped.
 */
import { promises as dns } from "node:dns";
import { contactDoc } from "../lib/contactModel.js";
import { manualEnroll, stopRun, bumpStats } from "../workflows/enroll.js";
import { automationDoc } from "../workflows/model.js";

export const EXPORT_KEEP_DAYS = 7;
const MISSING = "Contact no longer exists (deleted, or not in this sub-account)";

/* ---- CSV ------------------------------------------------------------------------------------------------------- */

/** Standard columns, in the order the browser export (src/utils/csvHelper.js exportContactsToCsv) writes them. */
export const EXPORT_COLUMNS = [
  ["first_name", "First Name"], ["last_name", "Last Name"], ["email", "Email"], ["phone", "Phone"],
  ["additional_emails", "Additional Emails"], ["additional_phones", "Additional Phones"],
  ["company", "Business Name"], ["job_title", "Job Title"], ["status", "Status"], ["source", "Source"], ["tags", "Tags"],
  ["address1", "Street Address"], ["city", "City"], ["state", "State"], ["postal_code", "Postal Code"], ["country", "Country"],
  ["website", "Website"], ["date_of_birth", "Date Of Birth"], ["timezone", "Time Zone"], ["assigned_to", "Contact Owner"],
  ["dnd", "DND"], ["created_date", "Created Date"],
];

/** One CSV cell: quoted when needed; a value a spreadsheet would run as a formula is made plain text. */
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined && x !== "").join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=@\t\r]/.test(s) || /^[+-][^\d\s]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The contact custom fields of a sub-account (its own + shared ones), in a stable order. */
export async function contactCustomFields(db, accountId) {
  const { rows } = await db.query(
    `SELECT id, name, data FROM custom_field_defs
      WHERE (sub_account_id = $1 OR sub_account_id IS NULL OR sub_account_id = '') AND coalesce(object_type, 'contact') = 'contact'
      ORDER BY coalesce((data ->> 'position')::numeric, 0), lower(coalesce(name, '')), id LIMIT 500`,
    [accountId],
  );
  return rows
    .map((r) => {
      const f = { id: r.id, label: String(r.name || r.data?.name || r.data?.label || r.id).slice(0, 120), key: r.data?.field_key || r.data?.key || null };
      const kind = ADDITIONAL_FIELD_NAMES[f.label.trim().toLowerCase().replace(/[\s_-]+/g, " ")];
      return kind ? { ...f, additional: kind } : f;
    });
}

/**
 * "Additional Emails" / "Additional Phones" custom fields are the built-in lists' columns already (EXPORT_COLUMNS): they
 * get no column of their own (a second column of that name would not re-import); a value still in one (before
 * ops/contactDataFix.js "additional" moved it) is added to the list's column.
 */
const ADDITIONAL_FIELD_NAMES = {
  "additional emails": "additional_emails", "additional email": "additional_emails", "other emails": "additional_emails", "other email": "additional_emails",
  "additional phones": "additional_phones", "additional phone": "additional_phones", "other phones": "additional_phones", "other phone": "additional_phones",
};
const ownColumns = (fields) => fields.filter((f) => !f.additional);

export const exportHeader = (fields) => [...EXPORT_COLUMNS.map(([, label]) => label), ...ownColumns(fields).map((f) => f.label), "Contact ID"].map(csvCell).join(",");

const dndText = (c) => {
  const d = c.dnd_settings || {};
  if (c.dnd || d.all) return "All";
  const on = Object.entries(d).filter(([, v]) => v === true).map(([k]) => k);
  return on.join(", ");
};

/** One contact (document shape, src/lib/contactModel.js contactDoc) as a CSV line. */
export function exportLine(c, fields) {
  const cf = c.custom_fields || {};
  const valueOf = (f) => cf[f.id] ?? (f.key ? cf[f.key] : undefined) ?? cf[f.label];
  const std = EXPORT_COLUMNS.map(([key]) => {
    if (key === "dnd") return dndText(c);
    if (key === "address1") return c.address1 ?? c.address ?? "";
    if (key === "additional_emails" || key === "additional_phones") {
      const list = Array.isArray(c[key]) ? [...c[key]] : [];
      for (const f of fields) {
        if (f.additional !== key) continue;
        for (const v of String(valueOf(f) ?? "").split(/[,;|\n]+/).map((x) => x.trim()).filter(Boolean)) if (!list.includes(v)) list.push(v);
      }
      return list;
    }
    return c[key];
  });
  const custom = ownColumns(fields).map(valueOf);
  return [...std, ...custom, c.id].map(csvCell).join(",");
}

/* ---- email verification ----------------------------------------------------------------------------------------- */

const EMAIL_RE = /^[^\s@"(),:;<>[\\\]]{1,64}@(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const ROLE_LOCALS = new Set(["admin", "info", "support", "sales", "contact", "noreply", "no-reply", "postmaster", "webmaster", "abuse", "hello", "office", "billing"]);
const DISPOSABLE = new Set(["mailinator.com", "guerrillamail.com", "10minutemail.com", "tempmail.com", "temp-mail.org", "yopmail.com", "trashmail.com", "sharklasers.com", "getnada.com", "dispostable.com"]);

let resolver = { resolveMx: (d) => dns.resolveMx(d), resolve4: (d) => dns.resolve4(d) };
/** Tests (and the API's config.emailResolver) replace the DNS lookups. */
export function setEmailResolver(r) {
  const prev = resolver;
  resolver = r || { resolveMx: (d) => dns.resolveMx(d), resolve4: (d) => dns.resolve4(d) };
  return prev;
}

const NO_DOMAIN = new Set(["ENOTFOUND", "ENODATA", "ESERVFAIL_NX", "NXDOMAIN"]);

/**
 * -> { status: "valid" | "invalid" | "risky" | "unknown", reason }
 *   invalid  not an email address, or the domain does not exist / takes no email
 *   risky    a throw-away mailbox service, a shared role mailbox (info@, sales@ ...), or a domain without MX records
 *   unknown  the domain's mail servers could not be checked right now (try again later)
 */
export async function verifyEmailAddress(raw, r = resolver) {
  const email = String(raw || "").trim().toLowerCase();
  if (!email) return { status: "invalid", reason: "No email address." };
  if (!EMAIL_RE.test(email) || email.includes("..")) return { status: "invalid", reason: "This is not a valid email address." };
  const [local, domain] = email.split("@");
  let mx = [];
  try {
    mx = (await r.resolveMx(domain)) || [];
  } catch (err) {
    if (!NO_DOMAIN.has(err?.code)) return { status: "unknown", reason: "The email domain could not be checked right now." };
  }
  mx = mx.filter((m) => m && m.exchange && m.exchange !== ".");
  if (!mx.length) {
    let a = [];
    try { a = (await r.resolve4(domain)) || []; } catch { a = []; }
    if (!a.length) return { status: "invalid", reason: `${domain} does not accept email.` };
    return { status: "risky", reason: `${domain} has no mail servers listed (MX); delivery may fail.` };
  }
  if (DISPOSABLE.has(domain)) return { status: "risky", reason: "A throw-away mailbox service." };
  if (ROLE_LOCALS.has(local)) return { status: "risky", reason: "A shared mailbox (role address), not a person." };
  return { status: "valid", reason: "The domain accepts email." };
}

/** Saves one check on the contact (extra.email_verification) and returns it. */
export async function saveEmailVerification(db, accountId, row, result, actorUid) {
  const v = { email: row.email || null, status: result.status, reason: result.reason, checked_at: new Date().toISOString() };
  const { rows } = await db.query(
    `UPDATE contacts SET extra = extra || jsonb_build_object('email_verification', $3::jsonb), updated_at = now(), version = version + 1,
            updated_by = $4, updated_by_source = 'email_verification'
      WHERE sub_account_id = $1 AND id = $2 RETURNING *`,
    [accountId, row.id, JSON.stringify(v), actorUid || "system"],
  );
  return rows[0];
}

/* ---- handlers --------------------------------------------------------------------------------------------------- */

const actorUid = (job) => job.created_by_uid || "system";

async function liveRows(tx, job, ids) {
  const only = job.params?.only_assigned_uid || null;
  const { rows } = await tx.query(
    `SELECT * FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS NULL${only ? " AND assigned_to = $3" : ""} ORDER BY id`,
    only ? [job.sub_account_id, ids, only] : [job.sub_account_id, ids],
  );
  return rows;
}
const missingOf = (ids, rows) => {
  const have = new Set(rows.map((r) => r.id));
  return ids.filter((id) => !have.has(id)).map((id) => ({ contact_id: id, reason: MISSING, outcome: "skipped" }));
};

async function exportChunk(tx, job, ids, { seqs = [] } = {}) {
  const rows = await liveRows(tx, job, ids);
  const fields = Array.isArray(job.params?.fields) ? job.params.fields : [];
  if (rows.length) {
    const body = rows.map((r) => exportLine(contactDoc(r), fields)).join("\r\n");
    await tx.query("INSERT INTO job_export_parts (job_id, seq, body) VALUES ($1, $2, $3) ON CONFLICT (job_id, seq) DO UPDATE SET body = EXCLUDED.body", [job.id, (seqs[0] ?? 0) + 1, body]);
  }
  const problems = missingOf(ids, rows);
  return { counts: { processed: ids.length, succeeded: rows.length, exported: rows.length, skipped: problems.length }, problems };
}

async function loadWorkflow(tx, job) {
  const { rows } = await tx.query("SELECT * FROM automations WHERE sub_account_id = $1 AND id = $2", [job.sub_account_id, job.params?.automation_id]);
  return rows[0] ? automationDoc(rows[0]) : null;
}

async function addToWorkflow(tx, job, ids) {
  const automation = await loadWorkflow(tx, job);
  if (!automation || automation.deleted_at || automation.status !== "active") {
    return { counts: { processed: ids.length, failed: ids.length }, problems: ids.map((id) => ({ contact_id: id, reason: "The workflow was deleted or unpublished.", outcome: "failed" })) };
  }
  const rows = await liveRows(tx, job, ids);
  const problems = missingOf(ids, rows);
  let added = 0;
  let already = 0;
  let failed = 0;
  for (const r of rows) {
    await tx.query("SAVEPOINT enroll_one");
    try {
      const status = await manualEnroll(tx, automation, contactDoc(r), { batchId: job.id, by: actorUid(job), source: job.params?.source || "contacts", stats: false });
      await tx.query("RELEASE SAVEPOINT enroll_one");
      if (status) added++;
      else {
        already++;
        problems.push({ contact_id: r.id, reason: "Already in this workflow (or not allowed to enter it again).", outcome: "skipped" });
      }
    } catch (err) {
      await tx.query("ROLLBACK TO SAVEPOINT enroll_one");
      failed++;
      problems.push({ contact_id: r.id, reason: String(err?.message || err).slice(0, 200), outcome: "failed" });
    }
  }
  if (added) await bumpStats(tx, automation.id, { enrolled_total: added, enrolled_active: added });
  return { counts: { processed: ids.length, succeeded: added, added, skipped: already + (ids.length - rows.length), failed }, problems };
}

async function removeFromWorkflow(tx, job, ids) {
  const rows = await liveRows(tx, job, ids);
  const problems = missingOf(ids, rows);
  const wf = job.params?.automation_id;
  const { rows: runs } = await tx.query(
    `SELECT id, contact_id, status FROM automation_runs
      WHERE sub_account_id = $1 AND contact_id = ANY ($2::text[]) AND status IN ('running', 'waiting') AND NOT is_test${wf === "all" ? "" : " AND automation_id = $3"}`,
    wf === "all" ? [job.sub_account_id, rows.map((r) => r.id)] : [job.sub_account_id, rows.map((r) => r.id), wf],
  );
  const removed = new Set();
  for (const run of runs) {
    if (await stopRun(tx, run.id, `Removed from the workflow by a bulk action (${job.title}).`)) removed.add(run.contact_id);
    else problems.push({ contact_id: run.contact_id, reason: "Was running a step right then; try again in a minute.", outcome: "skipped" });
  }
  for (const r of rows) if (!removed.has(r.id) && !runs.some((x) => x.contact_id === r.id)) problems.push({ contact_id: r.id, reason: "Not in this workflow.", outcome: "skipped" });
  return { counts: { processed: ids.length, succeeded: removed.size, removed: removed.size, skipped: ids.length - removed.size }, problems };
}

async function verifyChunk(tx, job, ids) {
  const rows = await liveRows(tx, job, ids);
  const problems = missingOf(ids, rows);
  const counts = { processed: ids.length, succeeded: 0, skipped: problems.length, valid: 0, invalid: 0, risky: 0, unknown: 0 };
  for (const r of rows) {
    if (r.extra?.email_verification_excluded === true) {
      counts.skipped++;
      problems.push({ contact_id: r.id, reason: "Excluded from email verification.", outcome: "skipped" });
      continue;
    }
    if (!r.email) {
      counts.skipped++;
      problems.push({ contact_id: r.id, reason: "No email address.", outcome: "skipped" });
      continue;
    }
    const result = await verifyEmailAddress(r.email);
    await saveEmailVerification(tx, job.sub_account_id, r, result, actorUid(job));
    counts.succeeded++;
    counts[result.status]++;
    if (result.status === "invalid") problems.push({ contact_id: r.id, label: r.email, reason: result.reason, outcome: "warning" });
  }
  return { counts, problems };
}

export const CONTACT_PARITY_JOB_HANDLERS = {
  contacts_export: { run: exportChunk, chunk: 1000 },
  contacts_add_to_workflow: { run: addToWorkflow, chunk: 200 },
  contacts_remove_from_workflow: { run: removeFromWorkflow, chunk: 200 },
  contacts_verify_email: { run: verifyChunk, chunk: 50 },
};

/** Worker housekeeping: export files older than EXPORT_KEEP_DAYS are dropped. */
export async function pruneExports(db, { days = EXPORT_KEEP_DAYS } = {}) {
  const r = await db.query(
    `DELETE FROM job_export_parts p USING jobs j WHERE p.job_id = j.id AND j.type = 'contacts_export' AND j.created_at < now() - make_interval(days => $1)`,
    [days],
  );
  return r.rowCount;
}
