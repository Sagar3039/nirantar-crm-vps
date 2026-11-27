/**
 * Company CSV imports (Contacts > Companies) run on the server: csvHelper.batchImportCompanies used to write every
 * company from the browser, so closing the tab stopped it and nothing recorded it. The browser still parses the file
 * (csvHelper.parseCompaniesCsv) and shows the preview; then
 *   bulkJobs({ action: "company_import_start", accountId, fileName, rows, decided, params: { duplicate_strategy } })
 *       Contacts "create" ("edit" too for "update"), not locked (firestore.rules Company create / update).
 *   bulkJobs({ action: "company_import_rows", accountId, actionId, part, rows })
 *   bulkJobs({ action: "company_import_commit", accountId, actionId, parts })
 * and bulkJobs.processJob does the rest, one chunk at a time, exactly as batchImportCompanies decided: a company whose
 * name (any case) already exists is skipped ("skip"), has its empty fields filled ("update"), or is added anyway
 * ("create_all"); rows of the same file with the same name count as duplicates of the first one. New companies get
 * ids made from the job and the row, and carry created_bulk_action_id (the page's Undo finds them by it).
 * The chunk's companies, its "done" mark and the counters are saved in ONE write batch.
 */
const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const guard = require("../lib/guard");
const rec = require("../lib/bulkActionRecord");
const upload = require("../lib/rowUpload");
const { stampFields } = require("../audit/model");

const TYPE = "companies_import";
const MAX_ROWS = 50000;
const STRATEGIES = ["skip", "update", "create_all"];
const READ_ALL_MAX = 20000; // the page reads every company too; above this the names of each chunk are looked up
const IN_LIMIT = 30;
let PACE_PER_SECOND = 40;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowIso = () => new Date().toISOString();
const str = (v, max = 500) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const keyOf = (c) => str(c?.name || c?.company || c?.business_name).toLowerCase();

function setPace(perSecond) {
  PACE_PER_SECOND = perSecond;
}

const FIELDS = [
  "name", "company", "business_name", "website", "phone", "business_phone", "email", "business_email", "industry",
  "address", "street_address", "city", "state", "postal_code", "country", "description", "employees", "annual_revenue",
];

/** One parsed company (csvHelper.parseCompaniesCsv). */
function cleanRow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const out = { _row: Math.floor(Number(raw._row)) || 0 };
  for (const f of FIELDS) if (raw[f] !== undefined && raw[f] !== null) out[f] = str(raw[f]);
  if (raw.custom_fields && typeof raw.custom_fields === "object" && !Array.isArray(raw.custom_fields)) {
    out.custom_fields = {};
    for (const [k, v] of Object.entries(raw.custom_fields).slice(0, 100)) {
      if (k && !k.includes("/") && !k.startsWith("__") && (typeof v === "string" || typeof v === "number" || typeof v === "boolean")) out.custom_fields[str(k, 128)] = typeof v === "string" ? str(v, 2000) : v;
    }
  }
  if (!out.name && !out.phone && !out.email && !out.website) return null;
  return out;
}

async function startImport(request, data) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const strategy = STRATEGIES.includes(data.params?.duplicate_strategy) ? data.params.duplicate_strategy : "skip";
  const caller = await guard.requirePermission(request, accountId, "contacts", "create");
  if (strategy === "update") await guard.requirePermission(request, accountId, "contacts", "edit");
  const sub = await guard.loadSubAccount(accountId);
  await require("../billing/hooks").checkNotLocked(accountId);
  await require("../lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
  const fileName = str(data.fileName, 200) || "companies.csv";
  return upload.createUploadRecord({
    accountId, sub, actor: rec.actorOf(caller, request.auth?.token?.email || ""), type: TYPE, title: `Import ${fileName}`,
    module: "contacts", params: { op: "company_import", duplicate_strategy: strategy, file_name: fileName },
    extraStats: { created: 0, updated: 0, duplicates: 0 }, rows: data.rows, decided: data.decided || {}, fileName, maxRows: MAX_ROWS,
  });
}

const addRows = (request, data) => upload.addRows(request, data, { type: TYPE, clean: cleanRow });
const commitImport = (request, data) => upload.commitRows(request, data, { type: TYPE });

/** Before each run: the sub-account is open, and its companies by name (all of them while there are not too many). */
async function prepareRun(job) {
  try {
    await require("../billing/hooks").checkNotLocked(job.sub_account_id);
  } catch (err) {
    return { blocked: `The sub-account is locked or paused (${String(err?.message || "billing").replace(/\.$/, "")}), so the import stopped.` };
  }
  let count = null;
  try {
    count = (await db.collection("Company").where("sub_account_id", "==", job.sub_account_id).count().get()).data().count;
  } catch {
    count = null;
  }
  const byName = new Map();
  if (count !== null && count <= READ_ALL_MAX) {
    const snap = await db.collection("Company").where("sub_account_id", "==", job.sub_account_id).get();
    snap.docs.forEach((d) => {
      const k = keyOf(d.data());
      if (k && !byName.has(k)) byName.set(k, { id: d.id, ...d.data() });
    });
    return { byName, complete: true };
  }
  return { byName, complete: false };
}

/** Large sub-accounts: the companies named in these rows (as spelled, and lower case). */
async function lookUpNames(rows, job, run) {
  const names = [...new Set(rows.flatMap((r) => [str(r.name), str(r.name).toLowerCase()]).filter(Boolean))].filter((n) => !run.byName.has(n.toLowerCase()));
  for (let i = 0; i < names.length; i += IN_LIMIT) {
    const snap = await db.collection("Company").where("sub_account_id", "==", job.sub_account_id).where("name", "in", names.slice(i, i + IN_LIMIT)).get();
    snap.docs.forEach((d) => {
      const k = keyOf(d.data());
      if (k && !run.byName.has(k)) run.byName.set(k, { id: d.id, ...d.data() });
    });
  }
}

/** The fields an "update" fills in (only where the company has none), as batchImportCompanies did. */
function fillPatch(c, existing, now) {
  const u = { updated_at: now };
  if (c.website && !existing.website) u.website = c.website;
  if (c.phone && !existing.phone && !existing.business_phone) { u.phone = c.phone; u.business_phone = c.phone; }
  if (c.email && !existing.email && !existing.business_email) { u.email = c.email; u.business_email = c.email; }
  if (c.industry && !existing.industry) u.industry = c.industry;
  if (c.address && !existing.address && !existing.street_address) { u.address = c.address; u.street_address = c.address; }
  for (const f of ["city", "state", "postal_code", "country", "description"]) if (c[f] && !existing[f]) u[f] = c[f];
  return u;
}

const idFor = (jobId, row, i) => `cm${crypto.createHash("sha1").update(`${jobId}:${row._row || `i${i}`}`).digest("base64url").replace(/[^A-Za-z0-9]/g, "x").slice(0, 22)}`;

async function runChunk(job, chunkSnap, ctx) {
  const started = Date.now();
  const chunk = chunkSnap.data();
  const rows = JSON.parse(chunk.rows_json || "[]");
  const run = ctx.companies;
  const strategy = job.params?.duplicate_strategy || "skip";
  if (!run.complete) await lookUpNames(rows, job, run);
  const now = nowIso();
  const stamp = stampFields(job.created_by_uid
    ? { type: "user", id: job.created_by_uid, name: job.created_by?.name || "Team member", email: job.created_by?.email || null, source: "bulk_action", ref: job.id }
    : { type: "system", id: "system", name: "Bulk action", source: "bulk_action", ref: job.id });
  const batch = db.batch();
  const counts = { processed: rows.length, succeeded: 0, failed: 0, skipped: 0, created: 0, updated: 0, duplicates: 0 };
  const problems = [];
  const writes = new Map(); // id -> { kind: "set" | "update", data }: one write per company, even when rows repeat it
  const madeHere = [];
  rows.forEach((row, i) => {
    const { _row, ...c } = row;
    const k = keyOf(c);
    const existing = k ? run.byName.get(k) : null;
    if (existing && strategy === "skip") {
      counts.skipped++; counts.duplicates++;
      problems.push({ row: _row || undefined, label: c.name, reason: "A company with this name already exists", outcome: "skipped" });
      return;
    }
    if (existing && strategy === "update" && existing.id) {
      const patch = fillPatch(c, existing, now);
      Object.assign(existing, patch);
      const w = writes.get(existing.id);
      if (w) Object.assign(w.data, patch);
      else writes.set(existing.id, { kind: "update", data: { ...patch, ...stamp } });
      counts.updated++;
      return;
    }
    const id = idFor(job.id, row, i);
    const data = { ...c, sub_account_id: job.sub_account_id, created_at: now, updated_at: now, created_bulk_action_id: job.id, ...stamp };
    writes.set(id, { kind: "set", data });
    counts.created++;
    madeHere.push([k, id]);
    if (k) run.byName.set(k, { id, ...data });
  });
  for (const [id, w] of writes) {
    const ref = db.collection("Company").doc(id);
    if (w.kind === "set") batch.set(ref, w.data);
    else batch.update(ref, w.data);
  }
  counts.succeeded = counts.created + counts.updated;
  if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems);
  const inc = (n) => FieldValue.increment(n);
  batch.update(chunkSnap.ref, { status: "done", done_at: now, rows_json: FieldValue.delete(), counts });
  batch.update(db.collection("BulkAction").doc(job.id), {
    ...Object.fromEntries(Object.entries(counts).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
    ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
    updated_at: now,
  });
  try {
    await batch.commit();
  } catch (err) {
    for (const [k, id] of madeHere) if (k && run.byName.get(k)?.id === id) run.byName.delete(k); // not saved: not known
    throw err;
  }
  if (PACE_PER_SECOND > 0) {
    const wait = Math.ceil(((counts.created + counts.updated) * 1000) / PACE_PER_SECOND) - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return { counts };
}

module.exports = { TYPE, startImport, addRows, commitImport, prepareRun, runChunk, cleanRow, fillPatch, setPace, MAX_ROWS };
