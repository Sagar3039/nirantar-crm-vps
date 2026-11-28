/**
 * Memberships > Import Members (CSV) as a server job. The dialog used to send the rows to membershipsStaff
 * `importMembers` 200 at a time, one call after another (pausing a minute at the rate limit), so closing the window or
 * the tab stopped the import half way. Now the browser parses the file and sends its rows once, the way company and
 * opportunity imports do (lib/rowUpload.js), and bulkJobs.processJob grants them one chunk at a time:
 *   bulkJobs({ action: "members_import_start", accountId, offerId, sendWelcome, fileName, rows, decided })
 *   bulkJobs({ action: "members_import_rows", accountId, actionId, part, rows: [{ _row, email, name }] })
 *   bulkJobs({ action: "members_import_commit", accountId, actionId, parts })
 * Same checks as `importMembers`: My Staff > General "edit" (membershipsStaff's staffContext), the plan includes
 * Memberships, the offer is in this sub-account. Each row goes through memberships.grantAccess (source "import"),
 * exactly as before: new members get a contact, a login and the grant; the welcome email only when asked and only for a
 * new grant. Rows are paced to the old limit (LIMITS.importRowsPerMinute per job).
 *
 * Resumable: a chunk that stops half way (crash, time limit) is run again; rows its first run already granted are found
 * by the grant's bulk_action_id / bulk_action_chunk and counted once, without granting or emailing again. The chunk's "done" mark and its
 * counters are saved in ONE batch.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const guard = require("../lib/guard");
const rec = require("../lib/bulkActionRecord");
const upload = require("../lib/rowUpload");

const TYPE = "members_import";
const JOB_OP = "members_import";
const MAX_ROWS = 5000;
const WORKERS = 4;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
let PACE_PER_MINUTE = 400; // memberships LIMITS.importRowsPerMinute
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const str = (v, max = 300) => (v === null || v === undefined ? "" : String(v).trim().slice(0, max));
const normalizeEmail = (v) => String(v || "").trim().toLowerCase();
const nowIso = () => new Date().toISOString();
const memberships = () => require("./memberships");

function setPace(perMinute) {
  PACE_PER_MINUTE = perMinute;
}

/** Reason words for the import report (the dialog used to map importMembers' codes the same way). */
const REASONS = {
  invalid_email: "Not a valid email address",
  duplicate: "Duplicate row in the file",
  already_has_access: "Already has this offer",
  plan: "Memberships are not included in the plan",
};

async function loadOffer(offerId, accountId) {
  const id = str(offerId, 128);
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  const snap = await db.collection("Offer").doc(id).get();
  return snap.exists && snap.data().sub_account_id === accountId ? { id: snap.id, ...snap.data() } : null;
}

async function startImport(request, data = {}) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const caller = await guard.requirePermission(request, accountId, "general", "edit");
  const sub = await guard.loadSubAccount(accountId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  await memberships().deps.checkPlan(accountId);
  const offer = await loadOffer(data.offerId, accountId);
  if (!offer) throw new HttpsError("not-found", "Offer not found in this account.");
  await require("../lib/rateLimit").enforceRateLimit("bulk_jobs", caller.uid, 30);
  const fileName = str(data.fileName, 200) || "members.csv";
  const offerName = str(offer.name, 120) || "Offer";
  return upload.createUploadRecord({
    accountId, sub, actor: rec.actorOf(caller, request.auth?.token?.email || ""), type: TYPE,
    title: `Import members to "${offerName}" (${fileName})`.slice(0, 200), module: "contacts",
    params: { op: JOB_OP, offer_id: offer.id, offer_name: offerName, send_welcome: data.sendWelcome === true, file_name: fileName },
    extraStats: { granted: 0, already: 0 }, rows: data.rows, decided: data.decided || {}, fileName, maxRows: MAX_ROWS,
  });
}

/** One parsed row (membershipsModel.parseMemberCsv): { _row, email, name }. */
function cleanRow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const email = str(raw.email, 300);
  if (!email) return null;
  return { _row: Math.floor(Number(raw._row)) || 0, email, name: str(raw.name, 120) };
}

const addRows = (request, data) => upload.addRows(request, data, { type: TYPE, clean: cleanRow });
const commitImport = (request, data) => upload.commitRows(request, data, { type: TYPE });

/** Before each run: the plan still includes Memberships, the offer and the sub-account still exist. */
async function prepareRun(job) {
  try {
    await memberships().deps.checkPlan(job.sub_account_id);
  } catch (err) {
    return { blocked: `The import stopped: ${String(err?.message || "Memberships are not included in the plan").replace(/\.$/, "")}.` };
  }
  const offer = await loadOffer(job.params?.offer_id, job.sub_account_id);
  if (!offer) return { blocked: "The import stopped: the offer was deleted." };
  const snap = await db.collection("SubAccount").doc(job.sub_account_id).get();
  if (!snap.exists) return { blocked: "The import stopped: the sub-account no longer exists." };
  return { offer, subAccount: { id: snap.id, ...snap.data() } };
}

/**
 * What this job already did for `email`: "this_chunk" (granted by this very chunk, which is running again after it
 * stopped half way), "other_chunk" (an earlier row of the file had the same email) or null.
 */
async function grantedByJob(job, chunkId, email, offerId) {
  const m = await db.collection("Member").where("sub_account_id", "==", job.sub_account_id).where("email", "==", email).limit(1).get();
  if (m.empty) return null;
  const access = await db.collection("MemberAccess").doc(`${m.docs[0].id}_${offerId}`).get();
  const a = access.exists ? access.data() : null;
  if (!a || a.bulk_action_id !== job.id || a.status === "revoked" || a.revoked_at) return null;
  return a.bulk_action_chunk === chunkId ? "this_chunk" : "other_chunk";
}

async function runChunk(job, chunkSnap, ctx) {
  const started = Date.now();
  const chunk = chunkSnap.data();
  const rows = JSON.parse(chunk.rows_json || "[]");
  const { offer, subAccount } = ctx.run;
  const p = job.params || {};
  const counts = { processed: rows.length, succeeded: 0, failed: 0, skipped: 0, granted: 0, already: 0 };
  const problems = [];
  const seen = new Set();
  const todo = [];
  for (const row of rows) {
    const email = normalizeEmail(row.email);
    const label = str(row.email, 120);
    if (!(email.length <= 254 && EMAIL_REGEX.test(email))) { counts.skipped++; problems.push({ row: row._row || undefined, label, reason: REASONS.invalid_email, outcome: "skipped" }); continue; }
    if (seen.has(email)) { counts.skipped++; problems.push({ row: row._row || undefined, label, reason: REASONS.duplicate, outcome: "skipped" }); continue; }
    seen.add(email);
    todo.push({ row, email });
  }
  const { grantAccess } = memberships();
  const worker = async () => {
    while (todo.length) {
      const { row, email } = todo.shift();
      const label = email;
      try {
        const before = await grantedByJob(job, chunkSnap.id, email, offer.id);
        if (before === "this_chunk") { counts.succeeded++; counts.granted++; continue; }
        if (before === "other_chunk") { counts.skipped++; problems.push({ row: row._row || undefined, label, reason: REASONS.duplicate, outcome: "skipped" }); continue; }
        const res = await grantAccess({
          subAccount, offer, email, name: row.name || "", source: "import", grantedBy: job.created_by_uid || null,
          sendWelcome: p.send_welcome === true, planChecked: true, bulkAction: { id: job.id, chunk: chunkSnap.id },
        });
        if (res.skipped) { counts.skipped++; problems.push({ row: row._row || undefined, label, reason: REASONS[res.skipped] || String(res.reason || res.skipped).slice(0, 200), outcome: "skipped" }); }
        else if (!res.newGrant) { counts.skipped++; counts.already++; problems.push({ row: row._row || undefined, label, reason: REASONS.already_has_access, outcome: "skipped" }); }
        else { counts.succeeded++; counts.granted++; }
      } catch (err) {
        counts.failed++;
        problems.push({ row: row._row || undefined, label, reason: String(err?.message || "Could not be imported").slice(0, 200), outcome: "failed" });
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));

  const now = nowIso();
  if (problems.length) ctx.errors = rec.capErrors(ctx.errors, problems.map((e) => (e.row ? e : { label: e.label, reason: e.reason, outcome: e.outcome })));
  const inc = (n) => FieldValue.increment(n);
  const batch = db.batch();
  batch.update(chunkSnap.ref, { status: "done", done_at: now, rows_json: FieldValue.delete(), counts });
  batch.update(db.collection("BulkAction").doc(job.id), {
    ...Object.fromEntries(Object.entries(counts).filter(([, v]) => v).map(([k, v]) => [`stats.${k}`, inc(v)])),
    ...(problems.length ? { errors: ctx.errors, error_count: inc(problems.length) } : {}),
    updated_at: now,
  });
  await batch.commit();
  // The old callable allowed PACE_PER_MINUTE rows a minute per sub-account: the job keeps to it.
  if (PACE_PER_MINUTE > 0) {
    const wait = Math.ceil((rows.length * 60000) / PACE_PER_MINUTE) - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return { counts };
}

module.exports = { TYPE, JOB_OP, MAX_ROWS, REASONS, startImport, addRows, commitImport, prepareRun, runChunk, cleanRow, setPace };
