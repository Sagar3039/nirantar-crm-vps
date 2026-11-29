/**
 * Audit log exports: "Export" on the Audit Logs screen makes a CSV of the entries the current filters show.
 *
 *   AuditExport/{id}   (server only: firestore.rules deny browsers; the auditLogs callable lists them)
 *     scope_key "<sub_account_id|agency_id>:<id>", scope_field, scope_value, agency_id, sub_account_id
 *     filters            the normalized filters (query.normalizeFilters), time_zone for the date column
 *     status             queued | running | ready | failed
 *     row_count, truncated (more than MAX_ROWS matched), error
 *     file { path, name, size }       Cloud Storage object (audit-exports/<scope_value>/<id>.csv)
 *     created_by { uid, name, email }, created_at, started_at, completed_at
 *     expires_at         Date: the file is deleted after FILE_DAYS (opportunistically, see cleanupScope) and the record
 *                        by the Firestore TTL policy on AuditExport.expires_at
 *
 * The CSV is built by the auditExportWorker trigger (functions/src/wave/audit.js) as soon as the record exists, so a
 * large range never runs inside the browser's request. Downloads are short-lived signed URLs (LINK_MINUTES).
 */
const crypto = require("node:crypto");
const { normalizeEntry } = require("./auditQuery.cjs");

const MAX_ROWS = 100000;
const FILE_DAYS = 7;
const LINK_MINUTES = 15;
const DAY_MS = 24 * 60 * 60 * 1000;
const BOM = String.fromCharCode(0xfeff);

const CSV_HEADER = ["Date & Time", "Time (UTC)", "Name", "Document ID", "Module", "Action", "Done By", "Done By Type", "Done By Email", "Summary", "Changes", "Sub-Account ID", "IP Address", "Entry ID"];

/** One CSV cell: quoted when needed, and never read as a formula by a spreadsheet (=, +, -, @ get a leading '). */
function csvCell(v) {
  let s = v === undefined || v === null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const show = (v) => (v === null || v === undefined || v === "" ? "(empty)" : Array.isArray(v) ? v.join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v));

/** "Nov 21, 2026 at 8:48 PM IST" in the given zone (the same words the screen shows). */
function formatWhen(iso, timeZone = "Asia/Kolkata") {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); } catch { zone = "UTC"; }
  const date = d.toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", year: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" });
  const abbr = zone === "Asia/Kolkata" ? "IST" : (new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value || zone);
  return `${date} at ${time} ${abbr}`;
}

function csvRow(e, timeZone, moduleLabel) {
  const changes = (e.changes || []).map((c) => `${c.label || c.field}: ${show(c.before)} -> ${show(c.after)}`).join("; ");
  return [
    formatWhen(e.created_at, timeZone), e.created_at, e.document_name || "", e.document_id || "", moduleLabel(e.module), e.action_label,
    e.actor?.name || "", e.actor?.label || "", e.actor?.email || "", e.summary || "", changes, e.sub_account_id || "", e.request?.ip || "", e.id,
  ].map(csvCell).join(",");
}

function createAuditExports({ db, bucket, query, clock = () => Date.now(), moduleLabel = (m) => m }) {
  const col = () => db.collection("AuditExport");
  const iso = (ms) => new Date(ms).toISOString();

  /**
   * scope: the log the CSV is built from; listScope: the page it is listed on (the agency page's Exports tab lists an
   * export made with one sub-account picked, too). Defaults to scope.
   */
  async function create({ scope, listScope = scope, filters, timeZone, createdBy, agencyId = null, subAccountId = null }) {
    const now = clock();
    const doc = {
      scope_key: `${listScope.field}:${listScope.value}`,
      scope_field: scope.field,
      scope_value: scope.value,
      agency_id: agencyId,
      sub_account_id: subAccountId,
      filters,
      time_zone: typeof timeZone === "string" ? timeZone.slice(0, 64) : "Asia/Kolkata",
      status: "queued",
      row_count: 0,
      truncated: false,
      error: null,
      file: null,
      created_by: createdBy,
      created_at: iso(now),
      started_at: null,
      completed_at: null,
      expires_at: new Date(now + FILE_DAYS * DAY_MS),
    };
    const ref = col().doc();
    await ref.set(doc);
    return view(ref.id, doc);
  }

  function view(id, d) {
    const exp = d.expires_at instanceof Date ? d.expires_at.toISOString() : typeof d.expires_at?.toDate === "function" ? d.expires_at.toDate().toISOString() : d.expires_at || null;
    const expired = exp ? Date.parse(exp) <= clock() : false;
    return {
      id,
      status: expired && d.status === "ready" ? "expired" : d.status,
      row_count: d.row_count || 0,
      truncated: Boolean(d.truncated),
      error: d.error || null,
      file_name: d.file?.name || null,
      size_bytes: d.file?.size || null,
      filters: d.filters || {},
      created_by: d.created_by || null,
      created_at: d.created_at || null,
      completed_at: d.completed_at || null,
      expires_at: exp,
    };
  }

  async function list(scope, { limit = 25 } = {}) {
    const snap = await col().where("scope_key", "==", `${scope.field}:${scope.value}`).orderBy("created_at", "desc").limit(limit).get();
    return snap.docs.map((d) => view(d.id, d.data()));
  }

  async function load(scope, id) {
    const snap = await col().doc(String(id || "")).get();
    if (!snap.exists || snap.data().scope_key !== `${scope.field}:${scope.value}`) {
      const err = new Error("Export not found.");
      err.code = "not-found";
      throw err;
    }
    return snap;
  }

  /** Builds the CSV for one queued export. Safe to call twice: only a queued (or stale running) export is taken. */
  async function process(id) {
    const ref = col().doc(String(id));
    const claimed = await db.runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (!s.exists) return null;
      const d = s.data();
      const stale = d.status === "running" && Date.parse(d.started_at || 0) < clock() - 15 * 60 * 1000;
      if (d.status !== "queued" && !stale) return null;
      tx.update(ref, { status: "running", started_at: iso(clock()) });
      return d;
    });
    if (!claimed) return { skipped: true };
    try {
      const scope = { field: claimed.scope_field, value: claimed.scope_value };
      const lines = [CSV_HEADER.map(csvCell).join(",")];
      const out = await query.each({
        scope, filters: claimed.filters || {}, maxRows: MAX_ROWS,
        onPage: async (items) => { for (const e of items) lines.push(csvRow(e, claimed.time_zone, moduleLabel)); },
      });
      const body = `${BOM}${lines.join("\r\n")}\r\n`; // BOM: Excel opens UTF-8 names correctly
      const stamp = new Date(clock()).toISOString().slice(0, 10);
      const name = `audit-log-${stamp}-${id.slice(0, 6)}.csv`;
      const path = `audit-exports/${String(claimed.scope_value).replace(/[^A-Za-z0-9_-]/g, "_")}/${id}.csv`;
      await bucket.file(path).save(Buffer.from(body, "utf8"), { contentType: "text/csv; charset=utf-8", resumable: false, metadata: { cacheControl: "private, no-store" } });
      const size = Buffer.byteLength(body, "utf8");
      await ref.update({ status: "ready", row_count: out.rows, truncated: out.truncated, file: { path, name, size }, completed_at: iso(clock()), error: null });
      await cleanupScope(claimed.scope_key).catch((err) => console.warn("[audit export] cleanup failed:", err?.message));
      return { rows: out.rows, truncated: out.truncated, path };
    } catch (err) {
      console.error("[audit export] failed", id, err);
      await ref.update({ status: "failed", error: "The export could not be built. Try a shorter date range or try again.", completed_at: iso(clock()) }).catch(() => null);
      return { failed: true };
    }
  }

  /** Deletes the files of this scope's exports that are past their time (the TTL policy removes the records). */
  async function cleanupScope(scopeKey, { limit = 20 } = {}) {
    const snap = await col().where("scope_key", "==", scopeKey).orderBy("created_at", "desc").limit(100).get();
    let removed = 0;
    for (const d of snap.docs) {
      const x = d.data();
      const exp = x.expires_at instanceof Date ? x.expires_at.getTime() : typeof x.expires_at?.toDate === "function" ? x.expires_at.toDate().getTime() : Date.parse(x.expires_at || "");
      if (!x.file?.path || !(exp <= clock())) continue;
      await bucket.file(x.file.path).delete({ ignoreNotFound: true }).catch(() => null);
      await d.ref.update({ file: null, status: "expired" });
      if (++removed >= limit) break;
    }
    return removed;
  }

  /** A link to the file that works for LINK_MINUTES. */
  async function download(scope, id) {
    const snap = await load(scope, id);
    const d = snap.data();
    const v = view(snap.id, d);
    if (v.status === "expired") throw Object.assign(new Error("This export has expired. Export again."), { code: "failed-precondition" });
    if (d.status !== "ready" || !d.file?.path) throw Object.assign(new Error("This export is not ready yet."), { code: "failed-precondition" });
    const file = bucket.file(d.file.path);
    const expires = Math.min(clock() + LINK_MINUTES * 60000, Date.parse(v.expires_at) || clock() + LINK_MINUTES * 60000);
    try {
      const [url] = await file.getSignedUrl({ version: "v4", action: "read", expires, responseDisposition: `attachment; filename="${d.file.name}"` });
      return { url, expires_at: iso(expires), file_name: d.file.name, size_bytes: d.file.size, row_count: d.row_count };
    } catch (err) {
      // The functions' service account may not be allowed to sign URLs (iam.serviceAccounts.signBlob): fall back to a
      // fresh download token (the previous link stops working) - the same fallback as the workspace export.
      console.warn("[audit export] signed URL unavailable, using a download token:", err?.message);
      const token = crypto.randomUUID();
      await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
      const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(d.file.path)}?alt=media&token=${token}`;
      return { url, expires_at: v.expires_at, file_name: d.file.name, size_bytes: d.file.size, row_count: d.row_count };
    }
  }

  return { create, list, process, download, cleanupScope, view };
}

module.exports = { createAuditExports, csvCell, csvRow, formatWhen, CSV_HEADER, MAX_ROWS, FILE_DAYS, LINK_MINUTES, normalizeEntry };
