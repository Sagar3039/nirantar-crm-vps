/**
 * File imports other than contacts (opportunities/importJob.js, contacts/companyImport.js) upload their rows the way
 * contact imports do (contacts/importJob.js): the BulkAction record is written first (runner "server", status
 * "preparing"), the browser sends the rows in parts (BulkActionChunk documents with rows_json: a string, never
 * indexed; sending a part again replaces it), and the commit checks every part arrived and makes the job live
 * (preparing -> queued). From then on bulkJobs.processJob runs it: closing the tab no longer matters.
 * An upload a closed tab never finished is failed by the minute scheduler (closeStaleUploads): nothing of it was saved.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("./admin");
const guard = require("./guard");
const rec = require("./bulkActionRecord");
const { splitRows, dropChunkRows, STALE_UPLOAD_MS, PART_MAX_ROWS } = require("../contacts/importJob");

const MAX_PARTS = 999;
const nowIso = () => new Date().toISOString();

const cleanProblem = (e) => ({
  ...(Number.isFinite(Number(e?.row)) && e.row !== null && e.row !== undefined ? { row: Number(e.row) } : {}),
  ...(e?.label ? { label: String(e.label).slice(0, 120) } : {}),
  reason: String(e?.reason || "Unknown error").slice(0, 300),
  outcome: e?.outcome === "skipped" ? "skipped" : "failed",
});

/**
 * Writes the record of a new upload. `decided`: rows the browser already settled ({ skipped, failed, sample }) - they
 * count from the start. `rows`: the rows that will be sent. Returns { actionId, partMaxRows, total }.
 */
async function createUploadRecord({ accountId, sub, actor, type, title, module, params, extraStats, rows, decided = {}, fileName, maxRows }) {
  const n = Math.max(0, Math.floor(Number(rows) || 0));
  const skipped = Math.max(0, Math.floor(Number(decided.skipped) || 0));
  const failed = Math.max(0, Math.floor(Number(decided.failed) || 0));
  if (n + skipped + failed <= 0) throw new HttpsError("invalid-argument", "No valid records found to import.");
  if (n > maxRows) throw new HttpsError("invalid-argument", `A file can hold at most ${maxRows.toLocaleString("en-US")} rows. Split it.`);
  const now = nowIso();
  const ref = db.collection("BulkAction").doc();
  const record = rec.newRecord({ accountId, agencyId: sub?.agency_id || null, type, title, runner: "server", total: n + skipped + failed, actor, status: "preparing", module, now, params, extraStats });
  const sample = (Array.isArray(decided.sample) ? decided.sample : []).slice(0, rec.ERROR_SAMPLE_MAX).map(cleanProblem);
  await ref.set({
    ...record, file_name: fileName, chunk_count: 0, next_run_at: null, lease_until: null, heartbeat_at: now,
    stats: { ...record.stats, processed: skipped + failed, failed, skipped },
    errors: rec.capErrors([], sample), error_count: skipped + failed,
    import: { rows_expected: n, parts: [], part_rows: {}, uploaded_rows: 0, decided: skipped + failed },
  });
  return { success: true, actionId: ref.id, partMaxRows: PART_MAX_ROWS, total: n + skipped + failed };
}

/** The record of an upload of this type still being sent by this caller. */
async function uploadingRecord(request, data, type) {
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  const actionId = guard.requireString(data.actionId, "actionId");
  const ref = db.collection("BulkAction").doc(actionId);
  const snap = await ref.get();
  const a = snap.exists ? snap.data() : null;
  if (!a || a.sub_account_id !== accountId || a.type !== type || a.runner !== "server") throw new HttpsError("not-found", "Import not found.");
  if (a.created_by_uid !== request.auth?.uid) throw new HttpsError("permission-denied", "Only the person who started this import can send its rows.");
  if (a.status === "cancelled") throw new HttpsError("cancelled", "The import was cancelled.");
  if (a.status !== "preparing") throw new HttpsError("failed-precondition", "This import is no longer waiting for its rows.");
  return { ref, a, accountId, actionId };
}

/**
 * One part of the rows: cleaned with `clean(row, accountId)` (null drops it), stored in chunks. `weight(row)` is how
 * many lines of the file a row stands for (rows folded into it count too).
 */
async function addRows(request, data, { type, clean, weight = () => 1 }) {
  const { ref, accountId, actionId } = await uploadingRecord(request, data, type);
  const part = Math.floor(Number(data.part));
  if (!Number.isFinite(part) || part < 0 || part > MAX_PARTS) throw new HttpsError("invalid-argument", "part must be a number from 0.");
  const raw = Array.isArray(data.rows) ? data.rows : [];
  if (!raw.length || raw.length > PART_MAX_ROWS) throw new HttpsError("invalid-argument", `Send 1 to ${PART_MAX_ROWS} rows at a time.`);
  const rows = raw.map((r) => clean(r, accountId)).filter(Boolean);
  if (JSON.stringify(rows).length > 8 * 1000 * 1000) throw new HttpsError("invalid-argument", "Send fewer rows at a time (at most 8 MB).");
  const groups = splitRows(rows);
  if (groups.length > 99) throw new HttpsError("invalid-argument", "Send fewer rows at a time.");
  const now = nowIso();
  const lines = (g) => g.reduce((n, r) => n + weight(r), 0);
  const batch = db.batch();
  groups.forEach((g, k) => {
    batch.set(db.collection("BulkActionChunk").doc(`${actionId}_${String(part).padStart(3, "0")}_${String(k).padStart(2, "0")}`), {
      bulk_action_id: actionId, sub_account_id: accountId, seq: part * 100 + k, part, rows_json: JSON.stringify(g), rows_count: lines(g),
      status: "uploading", attempts: 0, created_at: now,
    });
  });
  const total = groups.reduce((n, g) => n + lines(g), 0);
  batch.update(ref, { "import.parts": FieldValue.arrayUnion(part), [`import.part_rows.p${part}`]: total, [`import.part_chunks.p${part}`]: groups.length, updated_at: now, heartbeat_at: now });
  await batch.commit();
  return { success: true, part, rows: total };
}

/** Every part arrived: the chunks go live (uploading -> pending) and the job is queued. `extra`: more fields to set. */
async function commitRows(request, data, { type, extra = async () => ({}) }) {
  const { ref, a, accountId, actionId } = await uploadingRecord(request, data, type);
  const parts = Math.floor(Number(data.parts));
  const have = new Set(Array.isArray(a.import?.parts) ? a.import.parts : []);
  const missing = [];
  for (let p = 0; p < parts; p++) if (!have.has(p)) missing.push(p);
  const nothingToSend = parts === 0 && !(Number(a.import?.rows_expected) > 0);
  if (!Number.isFinite(parts) || (parts <= 0 && !nothingToSend) || missing.length) {
    throw new HttpsError("failed-precondition", `Not every part of the file arrived (missing ${missing.slice(0, 5).join(", ") || "all"}). Send them again.`);
  }
  const partRows = a.import?.part_rows || {};
  const uploaded = Array.from({ length: parts }, (_, p) => Number(partRows[`p${p}`]) || 0).reduce((x, y) => x + y, 0);
  const chunkSnaps = await db.collection("BulkActionChunk").where("bulk_action_id", "==", actionId).where("status", "==", "uploading").get();
  const want = a.import?.part_chunks || {};
  const live = chunkSnaps.docs.filter((d) => {
    const c = d.data();
    return c.part < parts && c.seq % 100 < (Number(want[`p${c.part}`]) || 0);
  });
  const liveIds = new Set(live.map((d) => d.id));
  const changes = [...live.map((d) => [d, "pending"]), ...chunkSnaps.docs.filter((d) => !liveIds.has(d.id)).map((d) => [d, null])];
  for (let i = 0; i < changes.length; i += 400) {
    const batch = db.batch();
    changes.slice(i, i + 400).forEach(([d, st]) => (st ? batch.update(d.ref, { status: st }) : batch.delete(d.ref)));
    await batch.commit();
  }
  const decided = Number(a.import?.decided) || 0;
  const now = nowIso();
  await ref.update({
    status: "queued", next_run_at: now, chunk_count: live.length, total: uploaded + decided, "import.uploaded_rows": uploaded,
    ...(await extra(a, accountId)), updated_at: now, heartbeat_at: now,
  });
  await rec.recordAudit(actionId, { actor: { uid: request.auth.uid, email: request.auth?.token?.email || null } });
  return { success: true, actionId, total: uploaded + decided, chunks: live.length };
}

/** Uploads of these types a closed tab never finished: failed, with what to do; nothing of them was saved. */
async function closeStaleUploads({ types, now = Date.now(), staleMs = STALE_UPLOAD_MS } = {}) {
  const snap = await db.collection("BulkAction").where("status", "==", "preparing").limit(100).get();
  let closed = 0;
  for (const d of snap.docs) {
    const a = d.data();
    if (!types.includes(a.type) || a.runner !== "server") continue;
    const beat = Date.parse(a.heartbeat_at || a.updated_at || a.created_at);
    if (Number.isFinite(beat) && now - beat < staleMs) continue;
    const sent = Object.values(a.import?.part_rows || {}).reduce((x, y) => x + (Number(y) || 0), 0);
    const reason = `Stopped before it started: the browser tab sending the file's rows was closed or went offline (${sent.toLocaleString("en-US")} of ${(Number(a.import?.rows_expected) || 0).toLocaleString("en-US")} rows sent). Nothing was imported. Import the file again.`;
    const at = new Date(now).toISOString();
    await d.ref.update({
      status: "failed", interrupted: true, last_error: reason, errors: rec.capErrors(a.errors, [{ reason, outcome: "failed" }]),
      error_count: FieldValue.increment(1), completed_at: at, duration_ms: rec.durationMs(a.created_at, at), cancellable: false, updated_at: at,
    });
    await dropChunkRows(d.id, ["uploading", "pending"]);
    await rec.recordAudit(d.id);
    closed++;
  }
  return closed;
}

module.exports = { createUploadRecord, uploadingRecord, addRows, commitRows, closeStaleUploads, cleanProblem };
