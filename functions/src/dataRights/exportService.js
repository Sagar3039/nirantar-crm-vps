/**
 * Workspace export job: every exported collection (see collections.js) as NDJSON files inside ONE zip in Cloud Storage.
 *
 * Why a job and not "return the documents": a callable answer is limited to 10 MB and the browser had to hold the whole
 * workspace in memory, so a large workspace could not be exported at all. Here the browser only asks "carry on" until
 * the zip is ready, then gets a short-lived download link.
 *
 *   start(accountId, who, sub) -> { job, created } (a job that is still running or ready is returned again instead of
 *                                 a second one)
 *   run(accountId, exportId)   -> { job, busy }; works for runBudgetMs, saving its place, so it can be called until the
 *                                 status is "ready". Only one call works on a job at a time (lease).
 *   status(accountId)          -> the latest job of the workspace, or null
 *   download(accountId, id)    -> { url, expires_at } for a ready job
 *   cleanup()                  -> deletes the files of jobs past their 24 hours, later the job records themselves
 *
 * Storage layout (server-only, see storage.rules): exports/{accountId}/{exportId}/parts/000001 ... are zip entries
 * (zip.js); when everything is written they are composed into exports/{accountId}/{exportId}/<name>.zip and removed.
 * Composing is deterministic and skips what already exists, so an interrupted finish simply runs again; once the zip
 * exists (a compose is all or nothing) it is never composed again, so a finish that died after removing the pieces
 * just completes. A job whose run() calls keep failing with unexpected errors (maxFailures in a row) is marked failed
 * instead of being retried forever.
 *
 * createExportService({ db, bucket, clock, timer, docIdField, newId, limits }) - everything injected for tests.
 */
const crypto = require("node:crypto");
const { EXPORT_COLLECTIONS, EXCLUDED_COLLECTIONS, KEPT_AFTER_PURGE } = require("./collections");
const { scrub } = require("./scrub");
const { zipEntry, zipDirectory } = require("./zip");

const COLLECTION = "AccountExport";
const HOUR = 3600000;
const DEFAULT_LIMITS = Object.freeze({
  keepHours: 24, // the zip and its link stop working after this
  perDay: 4, // exports one workspace may start per 24 hours
  runBudgetMs: 30000, // work done by one run() call
  leaseMs: 130000, // longer than the function's 120 s timeout, so a call that died can never overlap the next one
  pageSize: 200,
  partBytes: 8 * 1024 * 1024, // uncompressed size at which a file is closed and the next one started
  maxParts: 5000,
  linkMinutes: 15,
  recordDays: 30, // how long the job record (who exported, when) is kept after its files are gone
  composeFanIn: 32, // Cloud Storage composes at most 32 objects at a time
  maxFailures: 5, // run() calls in a row that end in an unexpected error before the job is marked failed
});

const ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

class ExportError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ExportError";
    this.code = code;
  }
}

const pad = (n, w = 6) => String(n).padStart(w, "0");
const slug = (s) => String(s || "").normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).toLowerCase();

/** The steps of a job, in order. "_x" steps are not Firestore collections. */
function planSteps() {
  const steps = ["_workspace", "_team"];
  for (const c of EXPORT_COLLECTIONS) {
    steps.push(c.name);
    for (const sub of c.sub || []) steps.push(`${c.name}.${sub}`);
  }
  steps.push("_files");
  return steps;
}

const specOf = (name) => EXPORT_COLLECTIONS.find((c) => c.name === name) || null;

function createExportService({
  db, bucket, clock = () => Date.now(), timer = () => Date.now(), docIdField = null, newId = () => crypto.randomUUID(), limits = {},
}) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const iso = (ms) => new Date(ms).toISOString();
  const jobs = () => db.collection(COLLECTION);
  const idField = () => docIdField || require("firebase-admin/firestore").FieldPath.documentId();
  const prefixOf = (job, id) => `exports/${job.sub_account_id}/${id}/`;
  const partPath = (job, id, seq) => `${prefixOf(job, id)}parts/${pad(seq)}`;

  /** What the browser is told about a job. Never the entry list or storage paths. */
  function view(id, job) {
    if (!job) return null;
    const expired = Date.parse(job.expires_at) <= clock();
    const total = job.steps.length + 1; // + the finishing step
    const done = job.status === "ready" ? total : Math.min(job.step, job.steps.length);
    return {
      id,
      status: expired && job.status !== "expired" ? "expired" : job.status,
      created_at: job.created_at,
      expires_at: job.expires_at,
      requested_by_email: job.requested_by_email || null,
      records: job.docs || 0,
      steps_done: done,
      steps_total: total,
      current: job.status === "running" ? job.steps[job.step] || null : null,
      size_bytes: job.file?.size || null,
      file_name: job.file?.name || null,
      error: job.error || null,
    };
  }

  async function loadJob(accountId, exportId) {
    if (typeof exportId !== "string" || !ACCOUNT_ID_RE.test(exportId)) throw new ExportError("invalid-argument", "That export was not found.");
    const snap = await jobs().doc(exportId).get();
    // The same answer for "no such export" and "an export of another workspace".
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new ExportError("not-found", "That export was not found.");
    return snap.data();
  }

  async function jobsOf(accountId) {
    const snap = await jobs().where("sub_account_id", "==", accountId).limit(100).get();
    return snap.docs.map((d) => ({ id: d.id, job: d.data() })).sort((a, b) => String(b.job.created_at).localeCompare(String(a.job.created_at)));
  }

  const isLive = (job) => ["running", "finalizing", "ready"].includes(job.status) && Date.parse(job.expires_at) > clock();

  async function status(accountId) {
    const [latest] = await jobsOf(accountId);
    return latest ? view(latest.id, latest.job) : null;
  }

  /**
   * who: { uid, email }. sub: the loaded SubAccount ({ name, agency_id }). `fresh` asks for a new export even though a
   * finished one is still downloadable. Returns { job, created }.
   */
  async function start(accountId, who, sub, { fresh = false } = {}) {
    if (!ACCOUNT_ID_RE.test(String(accountId || ""))) throw new ExportError("invalid-argument", "Choose a workspace to export.");
    const all = await jobsOf(accountId);
    const live = all.find((x) => isLive(x.job));
    if (live && (live.job.status !== "ready" || !fresh)) return { job: view(live.id, live.job), created: false };
    const dayAgo = clock() - 24 * HOUR;
    if (all.filter((x) => Date.parse(x.job.created_at) > dayAgo).length >= L.perDay) {
      throw new ExportError("resource-exhausted", `This workspace has already been exported ${L.perDay} times in the last 24 hours. Try again tomorrow.`);
    }
    const now = clock();
    const id = newId().replace(/[^A-Za-z0-9_-]/g, "");
    const job = {
      sub_account_id: accountId,
      agency_id: sub?.agency_id || null,
      account_name: String(sub?.name || "").slice(0, 200),
      requested_by: who?.uid || null,
      requested_by_email: who?.email || null,
      status: "running",
      created_at: iso(now),
      updated_at: iso(now),
      expires_at: iso(now + L.keepHours * HOUR),
      cleanup_at: iso(now + L.keepHours * HOUR),
      steps: planSteps(),
      step: 0,
      cursor: null,
      seq: 0,
      step_parts: 0,
      entries: [],
      counts: {},
      docs: 0,
      removed: 0,
      lease_until: null,
    };
    await jobs().doc(id).set(job);
    return { job: view(id, job), created: true };
  }

  // ------------------------------------------------------------------ reading ----
  /** One page of a step: { lines, cursor } - cursor null means the step is finished. */
  async function readPage(job, pageSize) {
    const accountId = job.sub_account_id;
    const step = job.steps[job.step];
    if (step === "_workspace") {
      const snap = await db.collection("SubAccount").doc(accountId).get();
      return { lines: snap.exists ? [{ id: accountId, data: snap.data() }] : [], cursor: null };
    }
    if (step === "_team") {
      const snap = await db.collection("Users").where("assigned_subaccounts", "array-contains", accountId).limit(2000).get();
      const lines = snap.docs.map((d) => {
        const u = d.data() || {};
        return {
          id: d.id,
          plain: {
            uid: d.id,
            name: u.display_name || u.full_name || u.name || null,
            email: u.email || null,
            role: u.subaccount_access?.[accountId]?.role || u.role || null,
            status: u.subaccount_access?.[accountId]?.status || u.status || null,
          },
        };
      });
      return { lines, cursor: null };
    }
    if (step === "_files") return readFilesPage(job, pageSize);
    if (step.includes(".")) return readSubPage(job, step, pageSize);

    const spec = specOf(step);
    const key = spec?.key || "sub_account_id";
    const cur = job.cursor || {};
    if (cur.byId) {
      // The one-per-workspace document named after the workspace, when the query above could not have returned it.
      const snap = await db.collection(step).doc(accountId).get();
      const data = snap.exists ? snap.data() : null;
      const owner = data ? data[key] || data.sub_account_id || data.account_id || null : null;
      const foreign = Boolean(owner) && owner !== accountId;
      const already = data && data[key] === accountId;
      return { lines: data && !foreign && !already ? [{ id: accountId, data }] : [], cursor: null };
    }
    let q = db.collection(step).where(key, "==", accountId).orderBy(idField()).limit(pageSize);
    if (cur.after) q = q.startAfter(cur.after);
    const snap = await q.get();
    const lines = [];
    for (const d of snap.docs) {
      const data = d.data();
      if (data[key] !== accountId) continue; // belt and braces: never a document of another workspace
      if (spec?.only && !spec.only(data)) continue;
      lines.push({ id: d.id, data });
    }
    const more = snap.docs.length === pageSize;
    const cursor = more ? { after: snap.docs[snap.docs.length - 1].id } : spec?.byId ? { byId: true } : null;
    return { lines, cursor };
  }

  /** "ChatSession.messages": walks the parent documents and, inside each, its subcollection. */
  async function readSubPage(job, step, pageSize) {
    const accountId = job.sub_account_id;
    const [parent, sub] = step.split(".");
    const cur = job.cursor || {};
    let parentId = cur.parent || null;
    if (!parentId) {
      let q = db.collection(parent).where("sub_account_id", "==", accountId).orderBy(idField()).limit(1);
      if (cur.afterParent) q = q.startAfter(cur.afterParent);
      const snap = await q.get();
      if (snap.empty) return { lines: [], cursor: null };
      parentId = snap.docs[0].id;
    }
    let q = db.collection(parent).doc(parentId).collection(sub).orderBy(idField()).limit(pageSize);
    if (cur.after) q = q.startAfter(cur.after);
    const snap = await q.get();
    const lines = snap.docs.map((d) => ({ id: d.id, data: d.data(), extra: { [`${parent}_id`]: parentId } }));
    const cursor = snap.docs.length === pageSize
      ? { parent: parentId, after: snap.docs[snap.docs.length - 1].id }
      : { afterParent: parentId };
    return { lines, cursor };
  }

  /** "_files": the list of uploaded files (not the files themselves), with a download address when the file has one. */
  async function readFilesPage(job, pageSize) {
    const accountId = job.sub_account_id;
    if (!ACCOUNT_ID_RE.test(accountId) || typeof bucket.getFiles !== "function") return { lines: [], cursor: null };
    const query = { prefix: `accounts/${accountId}/`, autoPaginate: false, maxResults: Math.max(pageSize, 500) };
    if (job.cursor?.pageToken) query.pageToken = job.cursor.pageToken;
    const [files, next] = await bucket.getFiles(query);
    const lines = (files || []).map((f) => {
      const m = f.metadata || {};
      const token = String(m.metadata?.firebaseStorageDownloadTokens || "").split(",")[0];
      return {
        id: f.name,
        plain: {
          path: f.name,
          size_bytes: Number(m.size) || 0,
          content_type: m.contentType || null,
          updated: m.updated || null,
          download_url: token ? `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(f.name)}?alt=media&token=${token}` : null,
        },
      };
    });
    return { lines, cursor: next?.pageToken ? { pageToken: next.pageToken } : null };
  }

  // ------------------------------------------------------------------ writing ----
  const fileNameFor = (step, part, single) => (single ? `${step}.ndjson` : `${step}-${pad(part, 4)}.ndjson`);

  async function writePart(job, id, name, buffer) {
    if (job.seq >= L.maxParts) throw new ExportError("failed-precondition", "This workspace is too large to export in one file. Contact support and we will prepare it for you.");
    const { bytes, meta } = zipEntry(name, buffer, clock());
    await bucket.file(partPath(job, id, job.seq)).save(bytes, { resumable: false, contentType: "application/octet-stream" });
    job.entries.push({ n: meta.name, c: meta.crc, cs: meta.csize, us: meta.usize, s: meta.size, t: meta.time, d: meta.date });
    job.seq += 1;
  }

  /** Works on the current step until it ends, a file fills up, or time runs out. Saves the job after each file. */
  async function exportSome(job, id, ref, deadline) {
    let pageSize = L.pageSize;
    while (job.step < job.steps.length && timer() < deadline) {
      const step = job.steps[job.step];
      const chunks = [];
      let size = 0;
      let count = 0;
      let cursor = job.cursor;
      let finished = false;
      const stats = { removed: 0 };
      // Read pages into one file. The place we are at (cursor) is only saved together with the file it produced.
      for (;;) {
        const page = await readPage({ ...job, cursor }, pageSize);
        let pageBytes = 0;
        for (const line of page.lines) {
          const body = line.plain || Object.assign({ id: line.id }, scrub(line.data, stats), line.extra || {}, { id: line.id });
          const buf = Buffer.from(`${JSON.stringify(body)}\n`, "utf8");
          chunks.push(buf);
          pageBytes += buf.length;
          count += 1;
        }
        size += pageBytes;
        cursor = page.cursor;
        if (pageBytes > 2 * L.partBytes && pageSize > 20) pageSize = Math.max(20, Math.floor(pageSize / 2)); // very large documents
        if (!cursor) { finished = true; break; }
        if (size >= L.partBytes || timer() >= deadline) break;
      }
      if (count > 0) {
        const single = finished && job.step_parts === 0;
        await writePart(job, id, fileNameFor(step, job.step_parts + 1, single), Buffer.concat(chunks));
        job.step_parts += 1;
        job.counts[step] = (job.counts[step] || 0) + count;
        job.docs += count;
        job.removed += stats.removed;
      }
      job.cursor = cursor;
      if (finished) {
        if (!job.counts[step]) job.counts[step] = 0;
        job.step += 1;
        job.cursor = null;
        job.step_parts = 0;
      }
      job.updated_at = iso(clock());
      // Empty steps wrote nothing, so there is nothing to keep in step with: run() saves the job when it stops.
      if (count > 0) await ref.set(job);
    }
    if (job.step >= job.steps.length && job.status === "running") {
      job.status = "finalizing";
      job.updated_at = iso(clock());
      await ref.set(job);
    }
  }

  function manifestOf(job) {
    return {
      format: "workspace-export",
      version: 1,
      exported_at: job.created_at,
      workspace: { id: job.sub_account_id, name: job.account_name || null },
      requested_by: job.requested_by_email || job.requested_by || null,
      total_records: job.docs,
      records: job.counts,
      files: job.entries.map((e) => e.n),
      secrets_removed: job.removed,
      not_included: [
        { what: "Call recording and voicemail audio", why: "The audio is stored with your phone provider (Twilio). CallRecording.ndjson lists every recording; download the audio from the Call Recordings page or from Twilio." },
        { what: "The uploaded files themselves (media library, contact documents, attachments, site images)", why: "_files.ndjson lists every file with its size and a download address." },
        { what: "Passwords, API keys, tokens and connected-account credentials", why: "Secrets never leave the server. Where a record had one, the value reads \"[removed: secret]\"." },
        ...Object.entries(EXCLUDED_COLLECTIONS).map(([name, why]) => ({ what: name, why })),
      ],
      kept_after_deletion: KEPT_AFTER_PURGE,
    };
  }

  const README = [
    "Workspace export",
    "================",
    "",
    "Each .ndjson file holds one kind of record, one JSON object per line. The \"id\" of each line is the id of the",
    "record; other records refer to it by that id (for example the contact_id of a Deal is the id of a line in",
    "Contact.ndjson). A large collection is split into numbered files (Contact-0001.ndjson, Contact-0002.ndjson, ...).",
    "",
    "_workspace.ndjson  the profile and settings of the workspace",
    "_team.ndjson       the people with access (name, email, role)",
    "_files.ndjson      every uploaded file, with its size and a download address",
    "manifest.json      what is in this export, how many records of each kind, and what is not included and why",
    "",
    "Not included: call recording audio (it is stored with your phone provider), the uploaded files themselves,",
    "and any password, API key or token. See manifest.json for the full list.",
    "",
  ].join("\r\n");

  async function exists(path) {
    const [ok] = await bucket.file(path).exists();
    return Boolean(ok);
  }

  /** Writes the manifest and the zip directory, composes everything into the zip, removes the pieces. */
  async function finalizeSome(job, id, ref, deadline) {
    if (!job.directory_written) {
      await writePart(job, id, "manifest.json", Buffer.from(JSON.stringify(manifestOf(job), null, 2), "utf8"));
      await writePart(job, id, "README.txt", Buffer.from(README, "utf8"));
      const dir = zipDirectory(job.entries.map((e) => ({ name: e.n, crc: e.c, csize: e.cs, usize: e.us, size: e.s, time: e.t, date: e.d })));
      await bucket.file(partPath(job, id, job.seq)).save(dir, { resumable: false, contentType: "application/octet-stream" });
      job.directory_written = true;
      job.updated_at = iso(clock());
      await ref.set(job);
    }
    const day = String(job.created_at).slice(0, 10);
    const name = `workspace-export-${slug(job.account_name) || job.sub_account_id}-${day}.zip`;
    const finalPath = `${prefixOf(job, id)}${name}`;
    // The zip is there already (a compose is all or nothing): an earlier call composed it and may have removed the
    // pieces before it died. Composing again would need those pieces, so it is never done twice.
    if (!job.composed && !(await exists(finalPath))) {
      // Compose 32 at a time, level by level. Every target is a pure function of its sources, so a target that
      // already exists is skipped and an interrupted finish can simply start over.
      let level = [];
      for (let i = 0; i <= job.entries.length; i++) level.push(partPath(job, id, i)); // the entries, then the directory
      for (let depth = 0; ; depth++) {
        const last = level.length <= L.composeFanIn;
        const next = [];
        for (let i = 0; i < level.length; i += L.composeFanIn) {
          const target = last ? finalPath : `${prefixOf(job, id)}tmp/${depth}-${pad(i / L.composeFanIn)}`;
          if (!(await exists(target))) {
            if (timer() >= deadline) return; // carry on in the next call
            await bucket.combine(level.slice(i, i + L.composeFanIn).map((p) => bucket.file(p)), bucket.file(target));
          }
          next.push(target);
        }
        level = next;
        if (last) break;
      }
    }
    if (!job.composed) {
      // Saved before any piece is removed.
      job.composed = true;
      job.updated_at = iso(clock());
      await ref.set(job);
    }
    const file = bucket.file(finalPath);
    await file.setMetadata({
      contentType: "application/zip",
      contentDisposition: `attachment; filename="${name}"`,
      cacheControl: "private, no-store",
    });
    const [meta] = await file.getMetadata();
    // Leftover pieces never stop the export: cleanup() removes everything under the export's folder after keepHours.
    for (const sub of ["parts/", "tmp/"]) {
      try {
        await bucket.deleteFiles({ prefix: `${prefixOf(job, id)}${sub}`, force: true });
      } catch (err) {
        console.warn(`[accountExport] ${id}: could not remove ${sub} (cleanup removes it later):`, err?.message);
      }
    }
    job.status = "ready";
    job.file = { path: finalPath, name, size: Number(meta?.size) || 0 };
    job.completed_at = iso(clock());
    job.updated_at = job.completed_at;
    job.entries = []; // no longer needed; keeps the record small
    await ref.set(job);
  }

  async function run(accountId, exportId) {
    const first = await loadJob(accountId, exportId);
    if (Date.parse(first.expires_at) <= clock()) throw new ExportError("failed-precondition", "This export has expired. Start a new one.");
    if (!["running", "finalizing"].includes(first.status)) return { job: view(exportId, first), busy: false };
    const ref = jobs().doc(exportId);
    const job = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const cur = snap.data();
      if (cur.lease_until && Date.parse(cur.lease_until) > clock()) return null;
      const next = { ...cur, lease_until: iso(clock() + L.leaseMs) };
      tx.set(ref, next);
      return next;
    });
    if (!job) return { job: view(exportId, first), busy: true }; // another tab is already working on it
    const deadline = timer() + L.runBudgetMs;
    let failure = null;
    try {
      if (job.status === "running") await exportSome(job, exportId, ref, deadline);
      if (job.status === "finalizing" && timer() < deadline) await finalizeSome(job, exportId, ref, deadline);
    } catch (err) {
      failure = err;
    }
    if (failure instanceof ExportError && failure.code === "failed-precondition") {
      job.status = "failed";
      job.error = failure.message;
    } else if (failure) {
      // Unexpected (storage or database trouble). The next call tries again from the last saved point, but not
      // forever: after maxFailures in a row the job is marked failed and the person is told to start again.
      job.failures = (Number(job.failures) || 0) + 1;
      console.warn(`[accountExport] ${exportId}: ${job.status} failed (${job.failures} of ${L.maxFailures}):`, failure?.message);
      if (job.failures < L.maxFailures) {
        job.lease_until = null;
        await ref.set(job).catch(() => {});
        throw failure;
      }
      job.status = "failed";
      job.error = "The export could not be finished. Start it again; if this keeps happening, contact support.";
    } else {
      job.failures = 0;
    }
    job.lease_until = null;
    job.updated_at = iso(clock());
    await ref.set(job);
    return { job: view(exportId, job), busy: false };
  }

  /** A link to the zip that works for linkMinutes. */
  async function download(accountId, exportId) {
    const job = await loadJob(accountId, exportId);
    if (Date.parse(job.expires_at) <= clock()) throw new ExportError("failed-precondition", "This export has expired. Start a new one.");
    if (job.status !== "ready" || !job.file?.path) throw new ExportError("failed-precondition", "This export is not ready yet.");
    const file = bucket.file(job.file.path);
    const linkExpires = Math.min(clock() + L.linkMinutes * 60000, Date.parse(job.expires_at));
    try {
      const [url] = await file.getSignedUrl({
        version: "v4", action: "read", expires: linkExpires,
        responseDisposition: `attachment; filename="${job.file.name}"`,
      });
      return { url, expires_at: iso(linkExpires), file_name: job.file.name, size_bytes: job.file.size, link: "signed" };
    } catch (err) {
      // The service account the functions run as may not be allowed to sign URLs (iam.serviceAccounts.signBlob). Fall
      // back to a download-token link: a fresh random token each time (the previous link stops working), and the
      // link dies with the file.
      console.warn("[accountExport] signed URL unavailable, using a download token:", err?.message);
      const token = crypto.randomUUID();
      await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
      const url = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(job.file.path)}?alt=media&token=${token}`;
      return { url, expires_at: job.expires_at, file_name: job.file.name, size_bytes: job.file.size, link: "token" };
    }
  }

  /** Deletes the files of every job past its time (and, recordDays later, the job record). */
  async function cleanup({ limit = 200 } = {}) {
    const out = { files_deleted: 0, records_deleted: 0, failed: 0 };
    const snap = await jobs().where("cleanup_at", "<=", iso(clock())).limit(limit).get();
    for (const d of snap.docs) {
      const job = d.data();
      try {
        if (job.status === "expired") {
          await jobs().doc(d.id).delete();
          out.records_deleted += 1;
          continue;
        }
        if (ACCOUNT_ID_RE.test(String(job.sub_account_id || "")) && ACCOUNT_ID_RE.test(d.id)) {
          await bucket.deleteFiles({ prefix: prefixOf(job, d.id), force: true });
        }
        await jobs().doc(d.id).set({
          ...job, status: "expired", file: null, entries: [], lease_until: null,
          cleanup_at: iso(clock() + L.recordDays * 24 * HOUR), updated_at: iso(clock()),
        });
        out.files_deleted += 1;
      } catch (err) {
        out.failed += 1;
        console.warn(`[accountExport] cleanup of ${d.id} failed:`, err?.message);
      }
    }
    return out;
  }

  return { start, run, status, download, cleanup, view, limits: L };
}

module.exports = { createExportService, ExportError, planSteps, COLLECTION, DEFAULT_LIMITS, ACCOUNT_ID_RE };
