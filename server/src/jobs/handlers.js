/**
 * What each job type does with one chunk of its items (src/jobs/runner.js calls run(tx, job, items) inside the
 * chunk's transaction). -> { counts, problems }   counts are added to job.stats; problems go to the error sample.
 * The Firebase counterparts: functions/src/bulkJobs.js (contact ops), recycleBin/binJob.js, contacts/tagJob.js,
 * contacts/importJob.js, contacts/companyImport.js. Workflow enrolment, smart lists and the import's Activity entry
 * live in Firestore and are not done here (see docs/vps/DESIGN.md "Writes").
 */
import { getSubAccountDoc } from "../repo/tenancy.js";
import { InputError, parseContactInput, parseCompanyInput, contactDoc } from "../lib/contactModel.js";
import { cleanTags, tagKey, splitTagCell, canonicalTags } from "../lib/tags.js";
import { isId } from "../lib/ids.js";
import * as M from "../lib/importModel.js";
import { phoneChangePatch } from "../lib/contactMatch.js";
import { insertContact, updateContact, softDeleteContacts, restoreContacts, purgeContacts, rememberTags, loadSubAccountLocation } from "../repo/contacts.js";
import { locationFill } from "../lib/contactLocation.js";
import { cleanAdditional } from "../lib/contactAdditional.js";
import { createHash } from "node:crypto";
import { OPPORTUNITY_JOB_HANDLERS } from "./opportunityHandlers.js";
import { RESCORE_JOB_HANDLERS } from "../scoring/index.js";
import { CONTACT_PARITY_JOB_HANDLERS } from "./contactParityHandlers.js";
import { tagFromFieldChunk } from "./tagFieldHandlers.js";
import { recordRows } from "./importResults.js";
import { contactRoom, contactLimitMessage } from "../billing/contactLimit.js";

const MISSING = "Contact no longer exists (deleted, or not in this sub-account)";
const NOT_IN_BIN = "No longer in the Recycle Bin";

/** Ids of the chunk that are live contacts of the job's sub-account (and the caller's own, under "only assigned"). */
async function liveIds(tx, job, ids, { deleted = false } = {}) {
  const only = job.params?.only_assigned_uid || null;
  const { rows } = await tx.query(
    `SELECT id FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND deleted_at IS ${deleted ? "NOT " : ""}NULL${only ? " AND assigned_to = $3" : ""} FOR UPDATE`,
    only ? [job.sub_account_id, ids, only] : [job.sub_account_id, ids],
  );
  return rows.map((r) => r.id);
}

const skippedOf = (ids, found, reason) => {
  const have = new Set(found);
  return ids.filter((id) => !have.has(id)).map((id) => ({ contact_id: id, reason, outcome: "skipped" }));
};

/** A contact-op chunk: `apply(found)` -> number changed. Missing contacts are skipped with the reason. */
function contactOp(apply, { counter = "changed", deleted = false, reason = MISSING } = {}) {
  return async (tx, job, ids) => {
    const found = await liveIds(tx, job, ids, { deleted });
    const changed = found.length ? await apply(tx, job, found) : 0;
    const problems = skippedOf(ids, found, reason);
    return { counts: { processed: ids.length, succeeded: found.length, skipped: problems.length, [counter]: changed }, problems };
  };
}

const actorUid = (job) => job.created_by_uid || "system";

async function addTags(tx, job, ids) {
  const names = cleanTags(job.params.tags);
  const r = await tx.query(
    `UPDATE contacts c SET tags = c.tags || ARRAY(SELECT t FROM unnest($3::text[]) AS t WHERE NOT (crm_tag_key(t) = ANY (c.tag_keys))),
            updated_at = now(), version = version + 1, updated_by = $5, updated_by_source = 'bulk'
      WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND NOT (c.tag_keys @> $4::text[])`,
    [job.sub_account_id, ids, names, names.map(tagKey), actorUid(job)],
  );
  await rememberTags(tx, job.sub_account_id, names);
  return r.rowCount;
}

async function removeTags(tx, job, ids, keys = cleanTags(job.params.tags).map(tagKey)) {
  const r = await tx.query(
    `UPDATE contacts c SET tags = ARRAY(SELECT t FROM unnest(c.tags) WITH ORDINALITY AS u(t, n) WHERE NOT (crm_tag_key(t) = ANY ($3::text[])) ORDER BY n),
            updated_at = now(), version = version + 1, updated_by = $4, updated_by_source = 'bulk'
      WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND c.tag_keys && $3::text[]`,
    [job.sub_account_id, ids, keys, actorUid(job)],
  );
  return r.rowCount;
}

/** Bulk "set a field" (functions/src/bulkJobs.js FIELDS): company, contact owner, Do Not Disturb (all channels). */
const COMPANY_OF = "(SELECT co.id FROM companies co WHERE co.sub_account_id = contacts.sub_account_id AND co.deleted_at IS NULL AND co.name_key = lower(btrim($3)) ORDER BY co.created_at LIMIT 1)";
export const SET_FIELDS = {
  // Replace: the name, linked to the sub-account's company of that name (or to none, never left on the old one).
  company: { normalize: (v) => { const s = String(v ?? "").trim(); if (!s) throw new InputError("Enter a company name."); return s.slice(0, 200); }, sql: `company_name = $3, company_id = ${COMPANY_OF}`, title: (v) => `Set company to "${v}"` },
  // Remove: no company name and no company link.
  company_remove: { normalize: () => null, sql: "company_name = $3::text, company_id = $3::text", title: () => "Remove company" },
  assigned_to: { normalize: (v) => (v === null || v === undefined || v === "" ? null : String(v).trim().slice(0, 128)), sql: "assigned_to = $3", title: (v, p) => (v ? `Assign to ${p.value_label || "a team member"}` : "Remove contact owner") },
  dnd: { normalize: (v) => v === true || v === "true" || v === "on", sql: "dnd_settings = dnd_settings || jsonb_build_object('all', $3::boolean)", title: (v) => (v ? "Turn on Do Not Disturb (all channels)" : "Turn off Do Not Disturb (all channels)") },
};
const SAME = { company: `company_name IS NOT DISTINCT FROM $3 AND company_id IS NOT DISTINCT FROM ${COMPANY_OF}`, company_remove: "company_name IS NULL AND company_id IS NULL", assigned_to: "assigned_to IS NOT DISTINCT FROM $3", dnd: "coalesce((dnd_settings ->> 'all')::boolean, false) = $3::boolean" };

async function setField(tx, job, ids) {
  const { field, value } = job.params;
  const def = SET_FIELDS[field];
  if (!def) throw new InputError(`Unknown field ${field}.`);
  const r = await tx.query(
    `UPDATE contacts SET ${def.sql}, updated_at = now(), version = version + 1, updated_by = $4, updated_by_source = 'bulk'
      WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND NOT (${SAME[field]})`,
    [job.sub_account_id, ids, value, actorUid(job)],
  );
  return r.rowCount;
}

/** Settings > Tags "rename": the old tag becomes the new one on every contact (kept once when it already had it). */
async function renameTag(tx, job, ids) {
  const from = tagKey(job.params.tag);
  const to = M.uniqueTags([job.params.to])[0];
  const r = await tx.query(
    `UPDATE contacts c SET tags = ARRAY(SELECT t FROM unnest(c.tags) WITH ORDINALITY AS u(t, n) WHERE crm_tag_key(t) <> $3 ORDER BY n)
              || CASE WHEN crm_tag_key($4) = ANY (c.tag_keys) AND crm_tag_key($4) <> $3 THEN '{}'::text[] ELSE ARRAY[$4::text] END,
            updated_at = now(), version = version + 1, updated_by = $5, updated_by_source = 'bulk'
      WHERE c.sub_account_id = $1 AND c.id = ANY ($2::text[]) AND $3 = ANY (c.tag_keys)`,
    [job.sub_account_id, ids, from, to, actorUid(job)],
  );
  return r.rowCount;
}

/* ---- imports --------------------------------------------------------------------------------------------------- */

const EXTRA_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const isUpdateMode = (m) => m === "create_update" || m === "update";

/**
 * Import data (Firestore field names, any keys a file brought) -> a body parseContactInput accepts: dotted keys only
 * for custom_fields / dnd_settings, other odd keys made into plain names ("Lead Score" -> "Lead_Score").
 */
export function importBody(data) {
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (v === undefined || M.IMPORT_INTERNAL_KEYS.includes(k)) continue;
    if (k.startsWith("custom_fields.") || k.startsWith("dnd_settings.")) {
      if (k.length > 14) out[k] = v;
      continue;
    }
    const key = EXTRA_KEY.test(k) ? k : k.replace(/[^A-Za-z0-9_]/g, "_").replace(/^([0-9])/, "_$1").slice(0, 64);
    if (key && !(key in out)) out[key] = v;
  }
  return out;
}

const warnedProblems = (rows) => rows.filter((r) => Array.isArray(r._warnings) && r._warnings.length)
  .flatMap((r) => r._warnings.map((reason) => ({ row: r._row, label: M.rowLabel(r), reason, outcome: "warning" })));

async function savepoint(tx, fn) {
  await tx.query("SAVEPOINT row");
  try {
    const out = await fn();
    await tx.query("RELEASE SAVEPOINT row");
    return { ok: true, out };
  } catch (err) {
    await tx.query("ROLLBACK TO SAVEPOINT row");
    return { ok: false, err };
  }
}

/**
 * The phone part of an import update (lib/contactMatch.js): a row's different phone replaces the contact's phone and
 * the old number is kept in additional_phones; the same number written differently changes nothing.
 */
function withPhoneRule(patch, target, row) {
  if (!patch || !("phone" in patch)) return patch;
  const out = { ...patch };
  const change = phoneChangePatch(target, row?.phone);
  delete out.phone;
  if (change) {
    const incoming = Array.isArray(out.additional_phones) ? out.additional_phones : [];
    Object.assign(out, change);
    // The row's own "Additional Phones" stay too (after the old primary), once each, never the new primary.
    if (incoming.length) out.additional_phones = cleanAdditional({ primary: change.phone, kind: "phone", existing: [...change.additional_phones, ...incoming] }).list;
  }
  return Object.keys(out).length ? out : null;
}

/** An update's patch plus the contact's blank country / time zone filled (lib/contactLocation.js); never an explicit value. */
function withLocationFill(patch, target, location) {
  const merged = { ...target, ...(patch || {}) };
  const fill = locationFill(merged, location);
  const out = { ...(patch || {}) };
  if (fill.country) out.country = fill.country;
  if (fill.timezone) out.timezone = fill.timezone;
  return Object.keys(out).length ? out : null;
}

const rowError = (err) => (err?.code === "23505" ? "A contact with this row's id already exists (it may be in the Recycle Bin)" : M.importWriteError(err));

/** The sub-account's spelling of these tags: Map(tag key -> name) from its tag list (Settings > Tags). */
export async function accountTagNames(db, accountId, names) {
  const keys = [...new Set(cleanTags(names).map(tagKey))];
  const known = new Map();
  if (!keys.length) return known;
  const { rows } = await db.query("SELECT tag_key, name FROM account_tags WHERE sub_account_id = $1 AND tag_key = ANY ($2::text[])", [accountId, keys]);
  for (const r of rows) known.set(r.tag_key, r.name);
  return known;
}

/**
 * A chunk's rows with their tags (a "Tags" column, "Also add value as a tag", the tags chosen for every row) as clean
 * lists - split on , ; | and line breaks, quotes and blanks dropped, once each - spelled the way the sub-account
 * already spells them ("lead" in the file joins the existing "Lead"); a new tag keeps its first spelling in the chunk.
 */
async function withAccountTagSpelling(tx, accountId, rows) {
  const lists = rows.map((r) => (r && r.tags !== undefined && r.tags !== null ? splitTagCell(r.tags) : null));
  const known = await accountTagNames(tx, accountId, lists.flatMap((l) => l || []));
  return rows.map((r, i) => (lists[i] ? { ...r, tags: canonicalTags(lists[i], known) } : r));
}

/**
 * One chunk of a contact import (functions/src/contacts/importJob.js planChunk + runImportChunk).
 * onSaved(row, contactId, outcome): the contact each row ended up as ("created" | "updated" | "duplicate" |
 * "phone_match"), for an import that keeps its own ids (src/hubspot/job.js).
 */
export async function importContacts(tx, job, rows, { onSaved = null } = {}) {
  const p = job.params || {};
  const accountId = job.sub_account_id;
  const fileName = job.file_name || "";
  const everyRowNew = p.mode === "create_all" || (p.allow_duplicates && !isUpdateMode(p.mode));
  // Blank country / time zone cells get the contact's effective values (its state, else the sub-account's) and are saved.
  const location = await loadSubAccountLocation(tx, accountId);
  rows = rows.map((r) => M.prepareAdditional(r, location));
  rows = await withAccountTagSpelling(tx, accountId, rows);
  let existing = [];
  if (!everyRowNew) {
    const ids = [...new Set(rows.flatMap((r) => [String(r._contact_id || "").trim(), r._import_id]).filter(isId))];
    const emails = [...new Set(rows.map((r) => M.importEmailKey(r.email)).filter(Boolean))];
    const phones = [...new Set(rows.map((r) => M.importPhoneKey(r.phone)).filter(Boolean))];
    const { rows: found } = await tx.query(
      `SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL
          AND (id = ANY ($2::text[]) OR email_key = ANY ($3::text[]) OR phone_tail = ANY ($4::text[]))
        ORDER BY created_at, id FOR UPDATE`,
      [accountId, ids, emails, phones],
    );
    existing = found.map(contactDoc);
  }
  // The sub-account's "match by" choice (Settings > Contacts); the import's own "allow duplicates" decides that part.
  const dedupe = (await getSubAccountDoc(tx, accountId))?.deduplication_settings || {};
  const planner = M.importPlanner({ mode: p.mode, deduplicationSettings: { primary_preference: dedupe.primary_preference, secondary_preference: dedupe.secondary_preference, allow_duplicates: p.allow_duplicates === true } });
  existing.forEach(planner.addExisting);
  rows.forEach(planner.add);

  const creates = new Map(); // plan entry -> { data, folded: [rows] }
  const updates = [];
  const skips = [];
  for (const step of planner.plan) {
    if (step.action === "skip") skips.push(step);
    else if (step.action === "create") creates.set(step, { data: M.importRowFields(step.row), folded: [] });
    else if (step.target?.action === "create") {
      // A later row of the same file for a contact this chunk creates: folded into that new contact.
      const c = creates.get(step.target);
      const extra = withPhoneRule(M.buildImportUpdate(step.row, c.data), c.data, step.row) || {};
      const { tags, import_lists: lists, ...rest } = extra;
      for (const [k, v] of Object.entries(rest)) {
        if (k.startsWith("custom_fields.")) c.data.custom_fields = { ...(c.data.custom_fields || {}), [k.slice(14)]: v };
        else c.data[k] = v;
      }
      if (tags?.length) c.data.tags = M.uniqueTags([...(c.data.tags || []), ...tags]);
      if (lists?.length) c.data.import_lists = [...new Set([...(c.data.import_lists || []), ...lists])];
      c.folded.push(step.row);
    } else updates.push(step);
  }

  const problems = [];
  // updated_by_email / unchanged_by_phone: the import summary's "updated by email" and "left unchanged (phone match)".
  const counts = { succeeded: 0, failed: 0, skipped: skips.length, created: 0, updated: 0, updated_by_email: 0, unchanged_by_phone: 0, duplicates: 0, no_match: 0, warnings: 0 };
  const okRows = [];
  const saved = (row, id, outcome) => { if (onSaved && id) onSaved(row, id, outcome); };
  const createdIds = new Map(); // plan entry -> the new contact's id
  // The agency plan's contacts per sub-account: rows past the limit are not created (updates still go through).
  const room = creates.size ? await contactRoom(tx, accountId, job.agency_id) : { room: Infinity };
  let left = room.room;
  let i = 0;
  for (const [step, c] of creates) {
    const row = step.row;
    if (left < 1) {
      counts.failed++;
      problems.push({ row: row._row, label: M.rowLabel(row), reason: contactLimitMessage(room), outcome: "failed" });
      continue;
    }
    const data = { ...c.data, created_source: "import", source: c.data.source || "import", import_file: c.data.import_file || fileName, created_bulk_action_id: job.id };
    const createdAt = data.created_date || data.created_at || null;
    delete data.created_date;
    delete data.created_at;
    const r = await savepoint(tx, () => insertContact(tx, {
      accountId, agencyId: job.agency_id, actorUid: actorUid(job), source: "import", id: M.createIdFor(job.id, row, i++), createdAt,
      input: parseContactInput(importBody(data)), location,
    }));
    if (r.ok) {
      counts.created++;
      left--;
      okRows.push(row, ...c.folded);
      createdIds.set(step, r.out.id);
      for (const x of [row, ...c.folded]) saved(x, r.out.id, "created");
    } else {
      counts.failed++;
      problems.push({ row: row._row, label: M.rowLabel(row), reason: rowError(r.err), outcome: "failed" });
    }
  }
  for (const step of updates) {
    const row = step.row;
    const target = step.target;
    const patch = withLocationFill(withPhoneRule(M.buildImportUpdate(row, target), target, row), target, location);
    const byEmail = step.by === "email";
    if (!patch) {
      counts.updated++;
      if (byEmail) counts.updated_by_email++;
      okRows.push(row);
      saved(row, target.id, "updated");
      continue;
    }
    const { tags, import_lists: lists, ...fields } = patch;
    const body = importBody({ ...fields, last_import_file: fileName || row.import_file || "" });
    if (tags?.length) body.tags = M.uniqueTags([...(target.tags || []), ...tags]);
    // A contact belongs to ONE import smart list: the first import that created it. Updating it from a later file
    // keeps it in that list and never adds it to the new one (owner, 2026-12-09); a contact with no list yet joins it.
    if (lists?.length && !(target.import_lists || []).length) body.import_lists = [lists[0]];
    const r = await savepoint(tx, async () => {
      const out = await updateContact(tx, { accountId, id: target.id, actorUid: actorUid(job), source: "import", input: parseContactInput(body) });
      if (!out) throw new Error(MISSING);
      // The next row matching this contact sees what this one wrote.
      Object.assign(target, contactDoc(out));
      return out;
    });
    if (r.ok) {
      counts.updated++;
      if (byEmail) counts.updated_by_email++;
      okRows.push(row);
      saved(row, target.id, "updated");
    } else {
      counts.failed++;
      problems.push({ row: row._row, label: M.rowLabel(row), reason: rowError(r.err), outcome: "failed" });
    }
  }
  for (const s of skips) {
    if (s.reason === "duplicate") counts.duplicates++;
    else if (s.reason === "phone_match") counts.unchanged_by_phone++;
    else counts.no_match++;
    saved(s.row, s.target?.id || createdIds.get(s.target), s.reason);
    problems.push({ row: s.row._row, label: M.rowLabel(s.row), reason: M.SKIP_REASON[s.reason] || "Skipped", outcome: "skipped" });
  }
  const warned = warnedProblems(okRows);
  problems.push(...warned);
  counts.warnings = new Set(warned.map((w) => w.row)).size;
  counts.succeeded = counts.created + counts.updated;
  counts.processed = rows.length;
  return { counts, problems };
}

const companyKey = (c) => String(c?.name || "").trim().toLowerCase();
const companyIdFor = (jobId, row, i) => `cm${createHash("sha1").update(`${jobId}:${row._row || `i${i}`}`).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 22)}`;

/** The fields an "update" fills in (only where the company has none), as functions/src/contacts/companyImport.js. */
export function companyFillPatch(c, existing) {
  const u = {};
  for (const f of ["website", "phone", "email", "industry", "address", "city", "state", "postal_code", "country", "description"]) {
    if (c[f] && !existing[f]) u[f] = c[f];
  }
  return u;
}

/** The fields an update of the company a row was imported as before (its _company_id) changes: every non-blank value. */
export function companyOverwritePatch(c, existing) {
  const u = {};
  for (const f of ["name", "website", "phone", "email", "industry", "address", "city", "state", "postal_code", "country", "description"]) {
    if (c[f] && c[f] !== existing[f]) u[f] = c[f];
  }
  return u;
}

/**
 * One chunk of a company import. Strategy (params.duplicate_strategy): skip | update | create_all. A row's
 * `_company_id` (an import that keeps its own ids, src/hubspot/job.js) matches before the name; that row's values
 * overwrite. onSaved(row, companyId): the company each row ended up as.
 */
export async function importCompanies(tx, job, rows, { onSaved = null } = {}) {
  const strategy = job.params?.duplicate_strategy || "skip";
  const accountId = job.sub_account_id;
  const keys = [...new Set(rows.map(companyKey).filter(Boolean))];
  const byName = new Map();
  const companyOf = (co) => ({ id: co.id, name: co.name, website: co.website, phone: co.phone, email: co.email, industry: co.industry, ...(co.address || {}), ...(co.extra || {}), custom_fields: co.custom_fields || {} });
  const byId = new Map();
  const knownIds = [...new Set(rows.map((r) => r._company_id).filter(isId))];
  if (knownIds.length) {
    const { rows: found } = await tx.query("SELECT * FROM companies WHERE sub_account_id = $1 AND deleted_at IS NULL AND id = ANY ($2::text[]) ORDER BY id FOR UPDATE", [accountId, knownIds]);
    for (const co of found) byId.set(co.id, companyOf(co));
  }
  if (strategy !== "create_all" && keys.length) {
    const { rows: found } = await tx.query(
      "SELECT * FROM companies WHERE sub_account_id = $1 AND deleted_at IS NULL AND name_key = ANY ($2::text[]) ORDER BY created_at, id FOR UPDATE",
      [accountId, keys],
    );
    for (const co of found) if (!byName.has(co.name_key)) byName.set(co.name_key, companyOf(co));
  }
  const counts = { processed: rows.length, succeeded: 0, failed: 0, skipped: 0, created: 0, updated: 0, duplicates: 0 };
  const problems = [];
  let i = 0;
  for (const row of rows) {
    const { _row, _company_id: knownId, ...c } = row;
    const k = companyKey(c);
    const idx = i++;
    if (!k) {
      counts.failed++;
      problems.push({ row: _row, reason: "The company needs a name", outcome: "failed" });
      continue;
    }
    const known = byId.get(knownId);
    const existing = known || byName.get(k);
    if (existing && strategy === "skip") {
      counts.skipped++;
      counts.duplicates++;
      problems.push({ row: _row, label: c.name, reason: "A company with this name already exists", outcome: "skipped" });
      onSaved?.(row, existing.id, "duplicate");
      continue;
    }
    const r = await savepoint(tx, async () => {
      if (existing && strategy === "update") {
        const patch = known ? companyOverwritePatch(c, existing) : companyFillPatch(c, existing);
        // The company's own fields (an import that maps them): blanks filled, or overwritten on the company it made.
        const cf = c.custom_fields && typeof c.custom_fields === "object" ? Object.entries(c.custom_fields).filter(([id, v]) => (known ? JSON.stringify(existing.custom_fields[id]) !== JSON.stringify(v) : M.isBlank(existing.custom_fields[id]))) : [];
        if (cf.length) patch.custom_fields = { ...existing.custom_fields, ...Object.fromEntries(cf) };
        if (Object.keys(patch).length) {
          const input = parseCompanyInput(importBody(patch));
          const sets = [];
          const values = [accountId, existing.id];
          for (const [col, v] of Object.entries(input.columns)) sets.push(`${col} = $${values.push(v)}`);
          if (Object.keys(input.address).length) sets.push(`address = address || $${values.push(input.address)}::jsonb`);
          if (Object.keys(input.extra).length) sets.push(`extra = extra || $${values.push(input.extra)}::jsonb`);
          await tx.query(`UPDATE companies SET ${sets.join(", ")}, updated_at = now(), version = version + 1, updated_by = $${values.push(actorUid(job))} WHERE sub_account_id = $1 AND id = $2`, values);
          Object.assign(existing, patch);
        }
        return { how: "updated", id: existing.id };
      }
      const input = parseCompanyInput(importBody({ ...c, created_bulk_action_id: job.id }));
      const id = companyIdFor(job.id, row, idx);
      const names = ["id", "sub_account_id", "agency_id", "created_by", "updated_by", "address", "extra", ...Object.keys(input.columns)];
      const values = [id, accountId, job.agency_id, actorUid(job), actorUid(job), input.address, input.extra, ...Object.values(input.columns)];
      await tx.query(`INSERT INTO companies (${names.join(", ")}) VALUES (${values.map((_, n) => `$${n + 1}`).join(", ")})`, values);
      byName.set(k, { id, ...c, custom_fields: c.custom_fields || {} });
      return { how: "created", id };
    });
    if (r.ok) {
      counts[r.out.how]++;
      onSaved?.(row, r.out.id, r.out.how);
    } else {
      counts.failed++;
      problems.push({ row: _row, label: c.name, reason: rowError(r.err), outcome: "failed" });
    }
  }
  counts.succeeded = counts.created + counts.updated;
  return { counts, problems };
}

/* ---- registry -------------------------------------------------------------------------------------------------- */

export const JOB_HANDLERS = {
  contacts_delete: {
    run: contactOp((tx, job, ids) => softDeleteContacts(tx, job.sub_account_id, ids, { actorUid: actorUid(job), via: "bulk", actionId: job.id }).then((d) => d.length), { counter: "deleted" }),
  },
  contacts_add_tags: { run: contactOp(addTags) },
  contacts_remove_tags: { run: contactOp((tx, job, ids) => removeTags(tx, job, ids)) },
  contacts_update_field: { run: contactOp(setField) },
  contacts_tag_from_field: { run: contactOp(tagFromFieldChunk) }, // "Tag by field value" (./tagFieldHandlers.js)
  contacts_restore: { run: contactOp((tx, job, ids) => restoreContacts(tx, job.sub_account_id, ids).then((d) => d.length), { counter: "restored", deleted: true, reason: NOT_IN_BIN }) },
  contacts_purge: { run: contactOp((tx, job, ids) => purgeContacts(tx, job.sub_account_id, ids).then((d) => d.length), { counter: "deleted", deleted: true, reason: NOT_IN_BIN }) },
  contacts_bin_empty: { run: contactOp((tx, job, ids) => purgeContacts(tx, job.sub_account_id, ids).then((d) => d.length), { counter: "deleted", deleted: true, reason: NOT_IN_BIN }) },
  tags_rename: {
    run: contactOp(renameTag),
    async finish(tx, job) {
      const to = M.uniqueTags([job.params.to])[0];
      await tx.query("DELETE FROM account_tags WHERE sub_account_id = $1 AND tag_key = $2 AND tag_key <> crm_tag_key($3)", [job.sub_account_id, tagKey(job.params.tag), to]);
      await rememberTags(tx, job.sub_account_id, [to]);
    },
  },
  tags_delete: {
    run: contactOp((tx, job, ids) => removeTags(tx, job, ids)),
    async finish(tx, job) {
      await tx.query("DELETE FROM account_tags WHERE sub_account_id = $1 AND tag_key = ANY ($2::text[])", [job.sub_account_id, cleanTags(job.params.tags).map(tagKey)]);
    },
  },
  contacts_import: { run: recordRows("contact", importContacts), chunk: 250 },
  companies_import: { run: recordRows("company", importCompanies), chunk: 250 },
  ...OPPORTUNITY_JOB_HANDLERS,
  ...RESCORE_JOB_HANDLERS, // contacts_rescore: "Recompute scores" (src/scoring/index.js)
  ...CONTACT_PARITY_JOB_HANDLERS, // export, add to / remove from workflow, verify emails (./contactParityHandlers.js)
};
