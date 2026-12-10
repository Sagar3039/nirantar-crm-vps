/**
 * Files and Media Storage on the VPS (DECISIONS.md #7, docs/vps/AUTH_STORAGE.md).
 *
 * Public (no sign-in; registered on the root app):
 *   GET  /v1/files/<object path>[?exp=&sig=][&download=<name>]
 *        public / "link" prefixes (store.classify) for anyone; private ones with a valid signature, a Bearer token or
 *        the file-session cookie of a member of the sub-account (platform admins for support/, suggestions/, ...).
 *        Range requests (video), nosniff + a sandbox CSP, and anything not safe to show inline is a download.
 * Signed in (inside the /v1 scope):
 *   POST /v1/files/session                       sets the HttpOnly file-session cookie (Path = <api>/v1/files, 1 h)
 *   POST /v1/files/sign      { paths[], ttl? }   -> { urls: { path: signed url } } (at most 15 min unless ttl is shorter)
 *   POST /v1/me/uploads?name=                    raw body: an image (<= 5 MB) of the caller's own profile, stored under
 *                                                users/<uid>/ (public link, like storage.rules users/{uid})  -> { path, name, content_type, size, url }
 *   POST /v1/accounts/:a/uploads?area=&name=     raw body: conversations[/<folder>] | contacts/<id> | teamchat/<chat> | documents | branding | staff
 *                                                | sites[/<folder>]  -> { path, name, content_type, size, url, signed_url? }
 *                                                (branding / staff / sites are public links; the others need sign-in or a signature)
 *   Media Storage (MediaFile / MediaFolder documents, same fields as Firestore):
 *   GET    /v1/accounts/:a/media                 -> { files, folders, usedBytes }
 *   GET    /v1/accounts/:a/media/status          -> what is set up (stock / AI / Drive / Canva): src/files/mediaLibrary.js
 *   POST   /v1/accounts/:a/media/folders         { name, parent }
 *   PATCH  /v1/accounts/:a/media/folders/:id     { name?, parent? }
 *   DELETE /v1/accounts/:a/media/folders/:id
 *   POST   /v1/accounts/:a/media/files?folder=&name=&width=&height=&duration=&source=   raw body (Content-Type = the file's)
 *   PATCH  /v1/accounts/:a/media/files/:id       { name?, folder?, tags? }
 *   DELETE /v1/accounts/:a/media/files/:id       (object, video still and row)
 *   POST   /v1/accounts/:a/media/files/:id/replace   raw body: new contents under the SAME link
 *   POST   /v1/accounts/:a/media/files/:id/poster    raw body: the video's still frame (image, <= 5 MB)
 *   GET    /v1/accounts/:a/media/files/:id/download  -> { url } signed, with the display name
 * Permissions: reads = access to the sub-account; writes = module "general" create / edit, delete needs an explicit
 * delete (firestore.rules MediaFile / MediaFolder, storage.rules canEditAccount).
 */
import { newId, isId } from "../lib/ids.js";
import { getUserDoc } from "../repo/tenancy.js";
import { isPlatformAdmin } from "../auth/permissions.js";
import { withTx } from "../db/tx.js";
import { activeCaller } from "../admin/people.js";
import { isChatMember } from "../conversations/teamChat.js";
import * as S from "./store.js";

const VIEW = { module: "contacts", action: "view" };
const ROOT = "root";
const POSTER_MAX = 5 * S.MB;

/** Upload areas outside Media Storage (storage.rules): path under accounts/<a>/, limit, allowed types. */
/** sub: "id" = a record id is required (contacts/<contact id>); "optional" = an optional folder name. */
const AREAS = {
  conversations: { max: 25 * S.MB, types: S.isMediaType, sub: "optional" },
  documents: { max: 25 * S.MB, types: S.isMediaType },
  branding: { max: 5 * S.MB, types: (t) => t.startsWith("image/") },
  staff: { max: 5 * S.MB, types: (t) => t.startsWith("image/") },
  sites: { max: 5 * S.MB, types: (t) => t.startsWith("image/"), sub: "optional" },
  contacts: { max: 25 * S.MB, types: () => true, sub: "id" },
  teamchat: { max: 25 * S.MB, types: S.isMediaType, sub: "id" }, // teamchat/<chat id>: the chat's members only
};
const SUB_FOLDER = /^[A-Za-z0-9_-]{1,64}$/;
const badSub = (area, sub) => (area.sub === "id" ? !isId(sub) : area.sub === "optional" ? sub !== undefined && !SUB_FOLDER.test(sub) : sub !== undefined);

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

function cleanName(name, max = 200, fallback = "file") {
  const s = String(name ?? "").replace(/[\t\n\r]/g, " ").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]+/g, "-").replace(/\s+/g, " ").trim();
  if (!s) return fallback;
  return s.length <= max ? s : s.slice(0, max);
}
const sameName = (a, b) => String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();

function uniqueName(name, taken) {
  const set = new Set(taken.map((n) => String(n || "").toLowerCase()));
  if (!set.has(name.toLowerCase())) return name;
  const i = name.lastIndexOf(".");
  const [base, ext] = i > 0 && name.length - i <= 9 ? [name.slice(0, i), name.slice(i)] : [name, ""];
  for (let n = 1; n < 10000; n += 1) if (!set.has(`${base} (${n})${ext}`.toLowerCase())) return `${base} (${n})${ext}`;
  return `${base} (${Date.now()})${ext}`;
}

/** Relative "/api/v1/files/..." -> absolute on PUBLIC_API_URL's origin (the browser may run on another origin in dev). */
export function absUrl(cfg, u) {
  if (!u || typeof u !== "string" || !u.startsWith("/") || !cfg.publicApiUrl) return u || null;
  try { return new URL(u, cfg.publicApiUrl).href; } catch { return u; }
}

export function mediaDoc(cfg, r) {
  if (!r) return null;
  const doc = {
    ...(r.extra || {}),
    id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, folder: r.folder || ROOT,
    storage_path: r.storage_path, url: absUrl(cfg, r.url || (r.storage_path ? S.stableUrl(cfg, r.storage_path) : null)),
    content_type: r.content_type, size: Number(r.size) || 0, tags: r.tags || [], source: r.source || null,
    uploaded_by: r.uploaded_by || null, uploaded_by_name: r.uploaded_by_name || null, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
    backend: "postgres",
  };
  for (const k of ["width", "height", "duration"]) if (r[k] !== null && r[k] !== undefined) doc[k] = r[k];
  if (r.poster_path) Object.assign(doc, { poster_path: r.poster_path, poster_url: absUrl(cfg, r.poster_url || S.stableUrl(cfg, r.poster_path)) });
  return doc;
}

export const folderDoc = (r) => (r ? { ...(r.extra || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, name: r.name, parent: r.parent || ROOT, created_by: r.created_by, created_at: iso(r.created_at), updated_at: iso(r.updated_at), backend: "postgres" } : null);

/** A stored object's row (content type for serving). */
async function rememberFile(db, { path, accountId, contentType, size, sha256, uid }) {
  await db.query(
    `INSERT INTO stored_files (path, sub_account_id, content_type, size, sha256, created_by) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (path) DO UPDATE SET content_type = EXCLUDED.content_type, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, updated_at = now()`,
    [path, accountId || null, contentType, size, sha256 || null, uid || null],
  );
}

/** May `uid` read this (non-public) object? Throws the guard's HttpError when not. */
async function checkRead({ pool, guard, HttpError }, req, c, uid, token) {
  if (c.accountId) {
    await guard(req, c.accountId, c.path.startsWith("exports/") ? { ...VIEW, admin: true } : VIEW, uid, token || { uid });
    // Team chat files: being in the sub-account is not enough, only the chat's members (src/conversations/teamChat.js).
    const [, , area, chatId] = c.path.split("/");
    if (area === "teamchat" && !(await isChatMember(pool, c.accountId, chatId, uid))) throw new HttpError(403, "permission-denied", "You do not have access to this file.");
    return;
  }
  const p = await getUserDoc(pool, uid);
  if (!p || p.status !== "active" || !isPlatformAdmin(p)) throw new HttpError(403, "permission-denied", "You do not have access to this file.");
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || "").trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start;
  let end;
  if (!m[1]) { start = Math.max(0, size - Number(m[2])); end = size - 1; } else { start = Number(m[1]); end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  if (start > end || start >= size) return "bad";
  return { start, end };
}

const asciiName = (n) => String(n || "file").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");

/** GET /v1/files/* (root app, no sign-in hook). */
export function fileRoutes(app, { pool, identity, guard, HttpError, cfg }) {
  app.get("/v1/files/*", async (req, reply) => {
    let raw = req.params["*"] || "";
    const c = S.classify(raw);
    if (!c) throw new HttpError(404, "not-found", "File not found.");
    const q = req.query || {};
    const signed = q.sig ? S.verifySig(cfg, c.path, q.exp, q.sig) : false;
    if (q.sig && !signed) throw new HttpError(403, "permission-denied", "This link has expired. Open the file again from the app.");
    let cache = c.kind === "public" ? "public, max-age=31536000" : c.kind === "link" ? "public, max-age=604800" : "private, max-age=300";
    if (!signed && c.kind !== "public" && c.kind !== "link") {
      let uid = null;
      let token = null;
      const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
      if (m) {
        try { token = await identity.verifyToken(m[1]); uid = token.uid; } catch { throw new HttpError(401, "unauthenticated", "Your sign-in has expired. Sign in again."); }
      } else uid = S.readSession(cfg, req.headers.cookie)?.uid || null;
      if (!uid) throw new HttpError(401, "unauthenticated", "Sign in to open this file.");
      await checkRead({ pool, guard, HttpError }, req, c, uid, token);
    }
    if (signed) cache = `private, max-age=${Math.max(0, Math.min(3600, Number(q.exp) - Math.floor(Date.now() / 1000)))}`;
    const st = await S.statObject(cfg, c.path);
    if (!st) throw new HttpError(404, "not-found", "File not found.");
    const { rows } = await pool.query("SELECT content_type FROM stored_files WHERE path = $1", [c.path]);
    const type = rows[0]?.content_type || S.normalizeContentType("", c.path);
    const name = q.download ? cleanName(q.download) : c.path.split("/").pop();
    const disposition = q.download || !S.isInline(type) ? "attachment" : "inline";
    reply.header("content-type", type);
    reply.header("x-content-type-options", "nosniff");
    reply.header("content-security-policy", "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    reply.header("cross-origin-resource-policy", "cross-origin");
    reply.header("content-disposition", `${disposition}; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header("cache-control", cache);
    reply.header("accept-ranges", "bytes");
    reply.header("last-modified", st.mtime.toUTCString());
    const range = req.headers.range ? parseRange(req.headers.range, st.size) : null;
    if (range === "bad") {
      reply.header("content-range", `bytes */${st.size}`);
      return reply.code(416).send();
    }
    if (range) {
      reply.code(206);
      reply.header("content-range", `bytes ${range.start}-${range.end}/${st.size}`);
      reply.header("content-length", range.end - range.start + 1);
      return reply.send(S.readStream(cfg, c.path, range));
    }
    reply.header("content-length", st.size);
    return reply.send(S.readStream(cfg, c.path));
  });
}

/** Signed-in routes (inside the /v1 scope). */
export function fileApiRoutes(api, { pool, guard, HttpError, cfg }) {
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const WRITE = (action) => ({ module: "general", action });
  const who = (ctx) => String(ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || ctx.token?.email || "").slice(0, 120) || null;

  api.post("/files/session", async (req, reply) => {
    if (!cfg.secret) throw new HttpError(503, "unavailable", "File links are not set up on this server.");
    const s = S.sessionCookie(cfg, req.uid);
    reply.header("set-cookie", s.header);
    return { ok: true, expiresIn: cfg.sessionTtlS, path: cfg.cookiePath };
  });

  api.post("/files/sign", async (req) => {
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.slice(0, 100) : [];
    if (!paths.length) throw new HttpError(400, "invalid-argument", "paths must be a non-empty list.");
    const ttl = Math.min(Number(req.body?.ttl) || cfg.signTtlS, cfg.signTtlS);
    const urls = {};
    for (const raw of paths) {
      const c = S.classify(String(raw || "").replace(/^\/?(api\/)?v1\/files\//, ""));
      if (!c) throw new HttpError(400, "invalid-argument", "A path is not a file path.");
      if (c.kind === "private" || c.kind === "platform") await checkRead({ pool, guard, HttpError }, req, c, req.uid, req.token);
      urls[raw] = S.signPath(cfg, c.path, { ttlS: ttl }).url;
    }
    return { urls, expiresIn: ttl };
  });

  /* ---- Media Storage ---- */

  const loadFile = async (db, accountId, id) => {
    if (!isId(id)) return null;
    const { rows } = await db.query("SELECT * FROM media_files WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
    return rows[0] || null;
  };
  const folders = async (db, accountId) => (await db.query("SELECT * FROM media_folders WHERE sub_account_id = $1 ORDER BY name, id", [accountId])).rows;
  const checkFolder = async (db, accountId, folder) => {
    const f = String(folder || ROOT);
    if (f === ROOT) return ROOT;
    if (!isId(f)) throw new HttpError(400, "invalid-argument", "That folder does not exist.");
    const { rows } = await db.query("SELECT id FROM media_folders WHERE sub_account_id = $1 AND id = $2", [accountId, f]);
    if (!rows[0]) throw new HttpError(400, "invalid-argument", "That folder does not exist.");
    return f;
  };

  api.get("/accounts/:accountId/media", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const [{ rows: files }, fl] = await Promise.all([
      pool.query("SELECT * FROM media_files WHERE sub_account_id = $1 ORDER BY created_at DESC, id LIMIT 20000", [ctx.accountId]),
      folders(pool, ctx.accountId),
    ]);
    return { files: files.map((r) => mediaDoc(cfg, r)), folders: fl.map(folderDoc), usedBytes: files.reduce((n, f) => n + (Number(f.size) || 0), 0) };
  });

  // GET /accounts/:a/media/status: src/files/mediaLibrary.js (what is set up, the caller's connections, the plan limit)

  api.post("/accounts/:accountId/media/folders", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, WRITE("create"));
    const name = cleanName(req.body?.name, 80, "");
    if (!name) throw new HttpError(400, "invalid-argument", "Enter a folder name.");
    const row = await tx(ctx, async (db) => {
      const parent = await checkFolder(db, ctx.accountId, req.body?.parent);
      const { rows: sib } = await db.query("SELECT name FROM media_folders WHERE sub_account_id = $1 AND parent = $2", [ctx.accountId, parent]);
      if (sib.some((s) => sameName(s.name, name))) throw new HttpError(409, "already-exists", `There is already a folder called "${name}" here.`);
      const { rows } = await db.query(
        "INSERT INTO media_folders (id, sub_account_id, agency_id, name, parent, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
        [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, name, parent, ctx.uid],
      );
      return rows[0];
    });
    return reply.code(201).send({ folder: folderDoc(row) });
  });

  api.patch("/accounts/:accountId/media/folders/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE("edit"));
    const b = req.body || {};
    const row = await tx(ctx, async (db) => {
      const all = await folders(db, ctx.accountId);
      const self = all.find((f) => f.id === req.params.id);
      if (!self) throw new HttpError(404, "not-found", "Folder not found.");
      const name = b.name !== undefined ? cleanName(b.name, 80, "") : self.name;
      if (!name) throw new HttpError(400, "invalid-argument", "Enter a folder name.");
      const parent = b.parent !== undefined ? await checkFolder(db, ctx.accountId, b.parent) : self.parent;
      // never into itself or one of its own subfolders
      for (let p = parent, n = 0; p && p !== ROOT && n < 100; n += 1) {
        if (p === self.id) throw new HttpError(400, "invalid-argument", "A folder cannot go inside itself.");
        p = all.find((f) => f.id === p)?.parent;
      }
      if (all.some((f) => f.id !== self.id && f.parent === parent && sameName(f.name, name))) throw new HttpError(409, "already-exists", `There is already a folder called "${name}" here.`);
      const { rows } = await db.query("UPDATE media_folders SET name = $3, parent = $4, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *", [ctx.accountId, self.id, name, parent]);
      return rows[0];
    });
    return { folder: folderDoc(row) };
  });

  api.delete("/accounts/:accountId/media/folders/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE("delete"));
    const { rowCount } = await tx(ctx, (db) => db.query("DELETE FROM media_folders WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, req.params.id]));
    if (!rowCount) throw new HttpError(404, "not-found", "Folder not found.");
    return { ok: true };
  });

  api.patch("/accounts/:accountId/media/files/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE("edit"));
    const b = req.body || {};
    const row = await tx(ctx, async (db) => {
      const cur = await loadFile(db, ctx.accountId, req.params.id);
      if (!cur) throw new HttpError(404, "not-found", "File not found.");
      const folder = b.folder !== undefined ? await checkFolder(db, ctx.accountId, b.folder) : cur.folder;
      const name = b.name !== undefined ? cleanName(b.name, 200, "") : cur.name;
      if (!name) throw new HttpError(400, "invalid-argument", "Enter a file name.");
      if (b.name !== undefined || b.folder !== undefined) {
        const { rows: sib } = await db.query("SELECT name FROM media_files WHERE sub_account_id = $1 AND folder = $2 AND id <> $3", [ctx.accountId, folder, cur.id]);
        if (sib.some((s) => sameName(s.name, name))) throw new HttpError(409, "already-exists", `There is already a file called "${name}" in this folder.`);
      }
      const tags = Array.isArray(b.tags) ? [...new Set(b.tags.map((t) => cleanName(t, 40, "").toLowerCase()).filter(Boolean))].slice(0, 20) : cur.tags;
      const { rows } = await db.query("UPDATE media_files SET name = $3, folder = $4, tags = $5, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *", [ctx.accountId, cur.id, name, folder, tags]);
      return rows[0];
    });
    return { file: mediaDoc(cfg, row) };
  });

  api.delete("/accounts/:accountId/media/files/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE("delete"));
    const row = await tx(ctx, async (db) => {
      const cur = await loadFile(db, ctx.accountId, req.params.id);
      if (!cur) throw new HttpError(404, "not-found", "File not found.");
      await db.query("DELETE FROM media_files WHERE id = $1", [cur.id]);
      const own = (p) => p && p.startsWith(`accounts/${ctx.accountId}/media/`);
      const gone = [cur.storage_path, cur.poster_path].filter(own);
      // an object another row still points to (a copy made by an import) stays
      const { rows: still } = gone.length ? await db.query("SELECT storage_path FROM media_files WHERE storage_path = ANY ($1::text[])", [gone]) : { rows: [] };
      const drop = gone.filter((p) => !still.some((s) => s.storage_path === p));
      if (drop.length) await db.query("DELETE FROM stored_files WHERE path = ANY ($1::text[])", [drop]);
      return { ...cur, drop };
    });
    for (const p of row.drop) await S.removeObject(cfg, p).catch((err) => req.log.warn(`media object ${p} not removed: ${err.message}`));
    return { ok: true };
  });

  api.get("/accounts/:accountId/media/files/:id/download", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const cur = await loadFile(pool, ctx.accountId, req.params.id);
    if (!cur?.storage_path) throw new HttpError(404, "not-found", "File not found.");
    const { url, exp } = S.signPath(cfg, cur.storage_path, { ttlS: cfg.signTtlS });
    return { url: `${url}&download=${encodeURIComponent(cur.name)}`, name: cur.name, expiresAt: new Date(exp * 1000).toISOString() };
  });

  /* raw-body uploads: their own scope, so the body is the file stream whatever its Content-Type */
  api.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser("*", (_req, payload, done) => done(null, payload));

    const typeOf = (req, name) => S.normalizeContentType(req.headers["content-type"] || req.query?.type || "", name);
    const intOrNull = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 && Number(v) < 1e6 ? Math.round(Number(v)) : null);
    const store = async (req, path, type, max) => {
      if (!req.body || typeof req.body.pipe !== "function") throw new HttpError(400, "invalid-argument", "Send the file as the request body.");
      const len = Number(req.headers["content-length"]);
      if (Number.isFinite(len) && len > max) throw new S.TooLarge(max);
      const w = await S.writeStream(cfg, path, req.body, { maxBytes: max });
      if (S.sniffMismatch(type, w.head)) {
        await S.removeObject(cfg, path);
        throw new HttpError(400, "invalid-argument", "The file's contents do not match its type.");
      }
      return w;
    };

    raw.post("/accounts/:accountId/media/files", async (req, reply) => {
      const ctx = await guard(req, req.params.accountId, WRITE("create"));
      const q = req.query || {};
      const display = cleanName(q.name || "file");
      const type = typeOf(req, display);
      if (!S.isMediaType(type)) throw new HttpError(400, "invalid-argument", "This type of file can't be stored in Media Storage.");
      const folder = await checkFolder(pool, ctx.accountId, q.folder);
      const path = `accounts/${ctx.accountId}/media/${folder}/${S.uniqueObjectName(display)}`;
      const w = await store(req, path, type, S.mediaLimit(type));
      const dims = type.startsWith("image/") ? S.imageSize(w.head) || {} : {};
      try {
        const row = await tx(ctx, async (db) => {
          await rememberFile(db, { path, accountId: ctx.accountId, contentType: type, size: w.size, sha256: w.sha256, uid: ctx.uid });
          const { rows: sib } = await db.query("SELECT name FROM media_files WHERE sub_account_id = $1 AND folder = $2", [ctx.accountId, folder]);
          const { rows } = await db.query(
            `INSERT INTO media_files (id, sub_account_id, agency_id, name, folder, storage_path, url, content_type, size, width, height, duration, source, uploaded_by, uploaded_by_name)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`,
            [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, uniqueName(display, sib.map((s) => s.name)), folder, path, S.stableUrl(cfg, path), type, w.size,
              dims.width || intOrNull(q.width), dims.height || intOrNull(q.height), intOrNull(q.duration), ["upload", "url", "stock", "drive", "canva", "ai"].includes(q.source) ? q.source : "upload", ctx.uid, who(ctx)],
          );
          return rows[0];
        });
        return reply.code(201).send({ file: mediaDoc(cfg, row) });
      } catch (err) {
        await S.removeObject(cfg, path).catch(() => {});
        throw err;
      }
    });

    raw.post("/accounts/:accountId/media/files/:id/replace", async (req) => {
      const ctx = await guard(req, req.params.accountId, WRITE("edit"));
      const cur = await loadFile(pool, ctx.accountId, req.params.id);
      if (!cur?.storage_path || !cur.storage_path.startsWith(`accounts/${ctx.accountId}/media/`)) throw new HttpError(404, "not-found", "File not found.");
      const type = typeOf(req, req.query?.name || cur.name);
      if (!S.isMediaType(type)) throw new HttpError(400, "invalid-argument", "This type of file can't be stored in Media Storage.");
      if (type.split("/")[0] !== String(cur.content_type).split("/")[0]) throw new HttpError(400, "invalid-argument", "Replace a file with one of the same kind (a picture with a picture, a video with a video).");
      const tmp = `${cur.storage_path}.replace-${newId(8)}`;
      const w = await store(req, tmp, type, S.mediaLimit(type));
      const { rename } = await import("node:fs/promises");
      await rename(S.diskPath(cfg, tmp), S.diskPath(cfg, cur.storage_path));
      const dims = type.startsWith("image/") ? S.imageSize(w.head) || {} : {};
      const row = await tx(ctx, async (db) => {
        await rememberFile(db, { path: cur.storage_path, accountId: ctx.accountId, contentType: type, size: w.size, sha256: w.sha256, uid: ctx.uid });
        const { rows } = await db.query(
          `UPDATE media_files SET content_type = $3, size = $4, width = coalesce($5, width), height = coalesce($6, height), duration = coalesce($7, duration),
                  extra = extra || jsonb_build_object('replaced_at', now(), 'replaced_by', $8::text), updated_at = now()
            WHERE sub_account_id = $1 AND id = $2 RETURNING *`,
          [ctx.accountId, cur.id, type, w.size, dims.width || intOrNull(req.query?.width), dims.height || intOrNull(req.query?.height), intOrNull(req.query?.duration), ctx.uid],
        );
        return rows[0];
      });
      return { file: mediaDoc(cfg, row) };
    });

    raw.post("/accounts/:accountId/media/files/:id/poster", async (req) => {
      const ctx = await guard(req, req.params.accountId, WRITE("edit"));
      const cur = await loadFile(pool, ctx.accountId, req.params.id);
      if (!cur) throw new HttpError(404, "not-found", "File not found.");
      const type = typeOf(req, "poster.jpg");
      if (!type.startsWith("image/")) throw new HttpError(400, "invalid-argument", "A video still must be a picture.");
      const path = `accounts/${ctx.accountId}/media/_posters/${S.uniqueObjectName(`${cur.name}.jpg`)}`;
      const w = await store(req, path, type, POSTER_MAX);
      const row = await tx(ctx, async (db) => {
        await rememberFile(db, { path, accountId: ctx.accountId, contentType: type, size: w.size, sha256: w.sha256, uid: ctx.uid });
        const { rows } = await db.query("UPDATE media_files SET poster_path = $3, poster_url = $4, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *", [ctx.accountId, cur.id, path, S.stableUrl(cfg, path)]);
        return rows[0];
      });
      if (cur.poster_path && cur.poster_path !== path) await S.removeObject(cfg, cur.poster_path).catch(() => {});
      return { file: mediaDoc(cfg, row) };
    });

    /** Files outside Media Storage (attachments, contact documents, logos, staff photos). */
    // The caller's own profile photo (Settings > My Profile): Firebase Storage users/<uid>/ before.
    raw.post("/me/uploads", async (req, reply) => {
      let c;
      try { c = await activeCaller(pool, req); } catch (err) {
        if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
        throw err;
      }
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(c.uid))) throw new HttpError(400, "invalid-argument", "This sign-in has no usable user id.");
      const name = cleanName(req.query?.name || "avatar.jpg");
      const type = typeOf(req, name);
      if (!type.startsWith("image/") || type === "image/svg+xml") throw new HttpError(400, "invalid-argument", "Upload a PNG, JPEG, WebP or GIF image.");
      const path = `users/${c.uid}/${S.uniqueObjectName(name)}`;
      const w = await store(req, path, type, 5 * S.MB);
      await rememberFile(pool, { path, accountId: null, contentType: type, size: w.size, sha256: w.sha256, uid: c.uid });
      return reply.code(201).send({ path, name, content_type: type, size: w.size, url: absUrl(cfg, S.stableUrl(cfg, path)) });
    });

    raw.post("/accounts/:accountId/uploads", async (req, reply) => {
      const q = req.query || {};
      const parts = String(q.area || "").split("/");
      const [areaName, sub] = parts;
      const area = Object.hasOwn(AREAS, areaName) ? AREAS[areaName] : null;
      if (!area || parts.length > 2 || badSub(area, sub)) throw new HttpError(400, "invalid-argument", "area must be conversations[/<folder>], documents, branding, staff, sites[/<folder>], contacts/<contact id> or teamchat/<chat id>.");
      const ctx = await guard(req, req.params.accountId, areaName === "branding" ? { ...VIEW, admin: true, action: "edit", module: "general" } : areaName === "teamchat" ? { module: "conversations", action: "edit" } : WRITE("create"));
      if (areaName === "teamchat" && !(await isChatMember(pool, ctx.accountId, sub, ctx.uid))) throw new HttpError(404, "not-found", "This chat does not exist or you are not in it.");
      const name = cleanName(q.name || "file");
      const type = typeOf(req, name);
      if (!area.types(type)) throw new HttpError(400, "invalid-argument", "This type of file can't be uploaded here.");
      const path = `accounts/${ctx.accountId}/${areaName}${sub ? `/${sub}` : ""}/${S.uniqueObjectName(name)}`;
      const w = await store(req, path, type, area.max);
      await rememberFile(pool, { path, accountId: ctx.accountId, contentType: type, size: w.size, sha256: w.sha256, uid: ctx.uid });
      const kind = S.classify(path).kind;
      return reply.code(201).send({
        path, name, content_type: type, size: w.size, url: absUrl(cfg, S.stableUrl(cfg, path)),
        ...(kind === "private" ? { signed_url: S.signPath(cfg, path).url } : {}),
      });
    });
  });
}
