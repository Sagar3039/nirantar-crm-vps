/**
 * Media Storage "Download as zip" on the VPS (the mediaZip callable of functions/src/media: service.zip).
 *
 *   POST /v1/callables/mediaZip { accountId, fileIds, folderIds }   anyone who can open the sub-account's Media
 *     Storage; 6 a minute per sub-account. Same choice rules as Firebase (files, folders with their sub-folders,
 *     "root" = everything, names made unique per folder, at most 2,000 files / 2 GB) ->
 *     { url, file_name, size_bytes, files, missing }
 *     Nothing is copied: the list is remembered (media_zips, 1 hour) and the link streams the zip.
 *   GET /v1/media-zips/:id?exp=&sig=   (public, signed link, 1 hour) the zip, STORED entries read one after the other
 *     from the file store (src/files/vendor/zipStream.cjs), with an exact Content-Length.
 */
import { createRequire } from "node:module";
import { PassThrough } from "node:stream";
import { newId, isId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import * as S from "./store.js";

const require = createRequire(import.meta.url);
const M = require("./vendor/mediaModel.cjs");
const { createZipWriter } = require("./vendor/zipStream.cjs");

const VIEW = { module: "contacts", action: "view" };
const LINK_S = 60 * 60;
const iso = (v) => (v instanceof Date ? v.toISOString() : v || null);

/** Bytes of a STORED zip with data descriptors (zipStream.cjs) for these entries. */
export const zipSize = (entries) => entries.reduce((n, e) => n + 30 + Buffer.byteLength(e.name) + e.size + 16 + 46 + Buffer.byteLength(e.name), 22);

/** service.zip's choice of entries: [{ name, file }]. */
export function chooseEntries(files, folders, { fileIds = [], folderIds = [] }) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const parentOf = (f) => (f.parent && f.parent !== f.id && byId.has(f.parent) ? f.parent : M.ROOT_FOLDER);
  const entries = [];
  const names = new Map();
  const seen = new Set();
  const push = (dir, f) => {
    if (seen.has(f.id)) return;
    seen.add(f.id);
    const taken = names.get(dir) || [];
    const name = M.uniqueName(f.name || "file", taken);
    taken.push(name);
    names.set(dir, taken);
    entries.push({ name: dir ? `${dir}/${name}` : name, file: f });
  };
  for (const id of fileIds) {
    const f = files.find((x) => x.id === id);
    if (f) push("", f);
  }
  const walk = (folderId, dir, guard) => {
    if (guard.has(folderId)) return;
    guard.add(folderId);
    for (const f of files.filter((x) => x.folder === folderId)) push(dir, f);
    for (const child of folders.filter((x) => parentOf(x) === folderId)) walk(child.id, `${dir}/${M.cleanName(child.name, 80, "Folder")}`, guard);
  };
  if (folderIds.includes(M.ROOT_FOLDER)) {
    for (const f of files.filter((x) => !x.folder || x.folder === M.ROOT_FOLDER || !byId.has(x.folder))) push("", f);
    for (const child of folders.filter((x) => parentOf(x) === M.ROOT_FOLDER)) walk(child.id, M.cleanName(child.name, 80, "Folder"), new Set());
  }
  for (const id of folderIds) {
    const folder = byId.get(id);
    if (folder) walk(folder.id, M.cleanName(folder.name, 80, "Folder"), new Set());
  }
  return entries;
}

export function mediaZipRoutes(api, { pool, guard, HttpError, cfg }) {
  api.post("/callables/mediaZip", async (req) => {
    const d = req.body && typeof req.body === "object" ? req.body : {};
    if (!isId(String(d.accountId || ""))) throw new HttpError(400, "invalid-argument", "accountId is required.");
    const ctx = await guard(req, String(d.accountId), VIEW);
    if (!(await hit(pool, "media_zip", ctx.accountId, 6)).ok) throw new HttpError(429, "resource-exhausted", "Too many downloads at once. Try again in a minute.");
    const fileIds = Array.isArray(d.fileIds) ? d.fileIds.map(String).slice(0, 5000) : [];
    const folderIds = Array.isArray(d.folderIds) ? d.folderIds.map(String).slice(0, 500) : [];
    if (!fileIds.length && !folderIds.length) throw new HttpError(400, "invalid-argument", "Choose the files or folders to download.");
    const [{ rows: files }, { rows: folders }] = await Promise.all([
      pool.query("SELECT id, name, folder, storage_path, size, created_at, updated_at FROM media_files WHERE sub_account_id = $1 LIMIT 20000", [ctx.accountId]),
      pool.query("SELECT id, name, parent FROM media_folders WHERE sub_account_id = $1", [ctx.accountId]),
    ]);
    const own = (p) => typeof p === "string" && p.startsWith(`accounts/${ctx.accountId}/`) && S.cleanPath(p) === p;
    const chosen = chooseEntries(files, folders, { fileIds, folderIds }).filter((e) => own(e.file.storage_path));
    if (!chosen.length) throw new HttpError(400, "invalid-argument", "There are no files to download there.");
    if (chosen.length > M.ZIP_MAX_FILES) throw new HttpError(400, "invalid-argument", `That is ${chosen.length} files. Download at most ${M.ZIP_MAX_FILES} at a time.`);
    const entries = [];
    const missing = [];
    for (const e of chosen) {
      const st = await S.statObject(cfg, e.file.storage_path);
      if (!st) { missing.push(e.name); continue; }
      entries.push({ name: e.name, path: e.file.storage_path, size: st.size, mtime: Date.parse(iso(e.file.updated_at) || iso(e.file.created_at) || "") || Date.now() });
    }
    if (!entries.length) throw new HttpError(400, "invalid-argument", "There are no files to download there.");
    const total = entries.reduce((n, e) => n + e.size, 0);
    if (total > M.ZIP_MAX_BYTES) throw new HttpError(400, "invalid-argument", `That is ${(total / 1073741824).toFixed(1)} GB. Download at most 2 GB at a time: choose fewer files or folders.`);
    const day = new Date().toISOString().slice(0, 10);
    const one = folderIds.length === 1 && !fileIds.length ? folders.find((f) => f.id === folderIds[0]) : null;
    const fileName = one ? `${M.cleanName(one.name, 60, "Media")}.zip` : `Media-${day}.zip`;
    const id = `mz_${newId()}`;
    const size = zipSize(entries);
    await pool.query("DELETE FROM media_zips WHERE expires_at < now()");
    await pool.query(
      "INSERT INTO media_zips (id, sub_account_id, user_id, file_name, entries, size_bytes, expires_at) VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))",
      [id, ctx.accountId, ctx.uid, fileName, JSON.stringify(entries), size, LINK_S],
    );
    const { url } = S.signPath(cfg, `media-zips/${id}`, { ttlS: LINK_S });
    const base = cfg.publicApiUrl ? `${cfg.publicApiUrl}/v1/media-zips/${id}` : `/api/v1/media-zips/${id}`;
    return { url: `${base}${new URL(url, "https://x.invalid").search}`, file_name: fileName, size_bytes: size, files: entries.length, missing };
  });
}

/** The public, signed download (registered on the root app). */
export function mediaZipPublicRoutes(app, { pool, cfg, log = () => {} }) {
  app.get("/v1/media-zips/:id", async (req, reply) => {
    const id = String(req.params.id || "");
    const q = req.query || {};
    if (!/^mz_[A-Za-z0-9_-]{6,64}$/.test(id) || !S.verifySig(cfg, `media-zips/${id}`, q.exp, q.sig)) return reply.code(403).send({ error: { message: "This download link has expired. Start the download again." } });
    const { rows } = await pool.query("SELECT * FROM media_zips WHERE id = $1 AND expires_at > now()", [id]);
    const z = rows[0];
    if (!z) return reply.code(404).send({ error: { message: "This download link has expired. Start the download again." } });
    const out = new PassThrough();
    const writer = createZipWriter(out);
    (async () => {
      for (const e of z.entries) await writer.add(e.name, S.readStream(cfg, e.path), e.mtime);
      await writer.finish();
    })().catch((err) => {
      log(`media zip ${id}: ${err.message}`);
      out.destroy(err);
    });
    const ascii = z.file_name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
    return reply
      .header("content-type", "application/zip")
      .header("content-length", String(z.size_bytes))
      .header("content-disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(z.file_name)}`)
      .header("cache-control", "private, no-store")
      .header("x-content-type-options", "nosniff")
      .send(out);
  });
}
