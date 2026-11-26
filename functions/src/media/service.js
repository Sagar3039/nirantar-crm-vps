/**
 * Media Storage, server side (everything the browser cannot or must not do itself). Built from injected parts so
 * functions/test/media-library.test.js runs it against fakes; media/api.js wires the real ones.
 *
 *   status / usage           what is set up, who is connected, bytes used vs the plan's limit
 *   stockSearch / stockImport  Pexels search through the server (the key never reaches the browser); import =
 *                             download server-side, store, keep the photographer's attribution
 *   importUrl                "Import from URL": SSRF-checked fetch with size / type checks
 *   replace                  new contents under the SAME link (the object is overwritten, its download token kept)
 *   downloadLink / zip       one file with its display name; many files / folders as one zip (24 hours)
 *   usedIn                   where this sub-account's emails, sites, courses, workflows and templates use a file
 *   Google Drive             OAuth (per person, the existing Google OAuth client), Picker token, import picked files
 *   Canva                    Canva Connect OAuth, list designs, export + import
 *   aiGenerate               one image from a prompt (OpenAI), prepaid from the wallet, refunded when nothing is made
 *
 * Every file the server stores is a normal MediaFile (same fields as a browser upload) under
 * accounts/{accountId}/media/{folder}/..., with a download-token URL like getDownloadURL() makes.
 */
const crypto = require("node:crypto");
const M = require("./model");
const P = require("./providers");
const { MediaError, fetchPublicUrl, nameFromResponse } = require("./remote");
const { createZipWriter } = require("./zipStream");
const { summarizeMediaFiles } = require("../agency/storage");

const FILES = "MediaFile";
const FOLDERS = "MediaFolder";
const CONNECTIONS = "MediaConnection";
const STATES = "OAuthStates";
const STATE_TTL_MS = 10 * 60 * 1000;
const ZIP_KEEP_MS = 24 * 60 * 60 * 1000;
const MAX_BATCH = 20;
const GOOGLE = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
};
const PROVIDER_LABEL = { drive: "Google Drive", canva: "Canva" };

/** Where a file can be used, for "Used in": collection -> what people call it. */
const USAGE_SOURCES = [
  ["EmailTemplate", "Email template"], ["Campaign", "Email campaign"], ["Site", "Site / funnel"], ["Form", "Form / survey"],
  ["Course", "Course"], ["CourseModule", "Course module"], ["Lesson", "Lesson"], ["Offer", "Offer"],
  ["Automation", "Workflow"], ["DocumentTemplate", "Document template"], ["Snippet", "Snippet"],
  ["SmsTemplate", "SMS template"], ["WhatsAppTemplate", "WhatsApp template"], ["ChatWidget", "Chat widget"],
];
const USAGE_SCAN_LIMIT = 500;

const bad = (msg) => new MediaError("invalid-argument", msg);

function notConfigured(what, missing) {
  const names = missing && missing.length ? ` (${missing.join(", ")})` : "";
  const label = { stock: "Stock images", ai: "AI images", drive: "Google Drive", canva: "Canva" }[what] || what;
  return new MediaError("failed-precondition", `${label} is not set up on this server${names}. The platform admin adds it in Platform Settings > Media Storage apps (DEPLOY.md, "Media Storage").`);
}

function createMediaService({
  db, bucket, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), uuid = () => crypto.randomUUID(),
  config, missingSetup = () => ({}), billing = {}, tokens, publicFetch = fetchPublicUrl, sleep, redirectUri = () => "",
  storageEmulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST || "",
}) {
  const col = (n) => db.collection(n);
  const iso = () => new Date(now()).toISOString();

  function downloadUrl(path, token) {
    const base = storageEmulatorHost ? `http://${storageEmulatorHost}` : "https://firebasestorage.googleapis.com";
    return `${base}/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
  }

  /** Only ever touch objects of this sub-account's library, whatever a MediaFile document claims. */
  const ownPath = (accountId, path) => typeof path === "string" && path.startsWith(`accounts/${accountId}/media/`) && !path.includes("..");

  async function loadFiles(accountId) {
    const snap = await col(FILES).where("sub_account_id", "==", accountId).limit(20000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async function loadFolders(accountId) {
    const snap = await col(FOLDERS).where("sub_account_id", "==", accountId).limit(5000).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }

  async function loadFile(accountId, fileId) {
    if (!/^[\w-]{1,128}$/.test(String(fileId || ""))) throw bad("Unknown file.");
    const snap = await col(FILES).doc(String(fileId)).get();
    const f = snap.exists ? { id: snap.id, ...snap.data() } : null;
    if (!f || f.sub_account_id !== accountId) throw new MediaError("not-found", "That file is no longer in Media Storage.");
    return f;
  }

  async function resolveFolder(accountId, folderId) {
    const id = String(folderId || M.ROOT_FOLDER);
    if (id === M.ROOT_FOLDER) return id;
    if (!/^[\w-]{1,128}$/.test(id)) throw bad("Unknown folder.");
    const snap = await col(FOLDERS).doc(id).get();
    if (!snap.exists || snap.data().sub_account_id !== accountId) throw new MediaError("not-found", "That folder no longer exists. Pick another folder.");
    return id;
  }

  async function limitFor(accountId) {
    try {
      const n = billing.limitBytes ? await billing.limitBytes(accountId) : null;
      return Number(n) > 0 ? Number(n) : null;
    } catch {
      return null; // billing unreachable: never block uploads on it
    }
  }

  /** A batch of server-side saves into one folder: unique names and the storage limit are tracked across the batch. */
  async function openWriter(ctx, folderId) {
    const folder = await resolveFolder(ctx.accountId, folderId);
    const files = await loadFiles(ctx.accountId);
    const taken = files.filter((f) => (f.folder || M.ROOT_FOLDER) === folder).map((f) => f.name);
    let used = files.reduce((s, f) => s + M.sizeOf(f), 0);
    const limit = await limitFor(ctx.accountId);
    return {
      folder,
      async save({ name, contentType, data, source, width, height, duration, attribution = null, extra = {} }) {
        const ct = M.normalizeContentType(contentType, name);
        if (!M.isAllowedContentType(ct)) throw bad(`${M.cleanName(name)}: this kind of file (${ct}) can't be stored in Media Storage.`);
        if (!data || !data.length) throw bad(`${M.cleanName(name)} is empty.`);
        if (limit && used + data.length > limit) {
          throw new MediaError("resource-exhausted", `Media Storage is full (${(used / 1073741824).toFixed(2)} GB of ${(limit / 1073741824).toFixed(2)} GB used). Delete files you no longer need, or ask your agency for more space.`);
        }
        const display = M.uniqueName(M.withExtension(name, ct), taken);
        taken.push(display);
        const kind = M.fileType(ct);
        const dims = width && height ? { width: Math.round(width), height: Math.round(height) } : kind === "image" || kind === "gif" ? M.imageSize(data) || {} : {};
        const path = `accounts/${ctx.accountId}/media/${folder}/${now()}_${uuid().slice(0, 8)}_${M.safeObjectName(display)}`;
        const token = uuid();
        const file = bucket.file(path);
        await file.save(data, { resumable: false, contentType: ct, metadata: { contentType: ct, metadata: { firebaseStorageDownloadTokens: token } } });
        const stamp = iso();
        const doc = {
          sub_account_id: ctx.accountId,
          agency_id: ctx.agencyId || null,
          name: display,
          folder,
          storage_path: path,
          url: downloadUrl(path, token),
          content_type: ct,
          size: data.length,
          ...dims,
          ...(duration ? { duration: Math.round(duration) } : {}),
          tags: [],
          source,
          ...(attribution ? { attribution } : {}),
          ...extra,
          uploaded_by: ctx.uid || null,
          uploaded_by_name: ctx.userName || null,
          created_at: stamp,
          updated_at: stamp,
        };
        try {
          const ref = await col(FILES).add(doc);
          used += data.length;
          return { id: ref.id, ...doc };
        } catch (err) {
          await file.delete().catch(() => null); // never leave an object nobody can see
          throw err;
        }
      },
    };
  }

  const cleanIds = (ids, label) => {
    const list = Array.isArray(ids) ? ids.map((x) => String(x || "").trim()).filter(Boolean) : [];
    if (!list.length) throw bad(`Choose at least one ${label}.`);
    if (list.length > MAX_BATCH) throw bad(`Import at most ${MAX_BATCH} ${label}s at a time.`);
    return [...new Set(list)];
  };

  /** Runs `one` for each id; a failure of one item is reported, the rest still import. */
  async function importEach(ids, one) {
    const files = [];
    const failed = [];
    for (const id of ids) {
      try {
        files.push(await one(id));
      } catch (err) {
        // One item, or a broken connection (every other item would fail the same way): the error itself.
        if (ids.length === 1 || (err instanceof MediaError && err.code === "unauthenticated")) throw err;
        if (!(err instanceof MediaError)) console.error("[media] import failed:", err);
        failed.push({ id, error: err instanceof MediaError ? err.message : "Could not import this one." });
        if (err instanceof MediaError && err.code === "resource-exhausted") break; // storage is full
      }
    }
    if (!files.length && failed.length) throw new MediaError("failed-precondition", failed[0].error);
    return { files, failed };
  }

  // ------------------------------------------------------------------------------------- status / usage --

  async function usage(ctx) {
    const files = await loadFiles(ctx.accountId);
    return { ...summarizeMediaFiles(files), limitBytes: await limitFor(ctx.accountId) };
  }

  async function connectionOf(ctx, provider) {
    const snap = await col(CONNECTIONS).doc(connectionId(ctx, provider)).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async function status(ctx) {
    const cfg = config();
    const missing = missingSetup(cfg) || {};
    const [drive, canva, limitBytes] = await Promise.all([connectionOf(ctx, "drive"), connectionOf(ctx, "canva"), limitFor(ctx.accountId)]);
    const view = (conn) => (conn ? { connected: true, status: conn.status || "connected", email: conn.email || "", display_name: conn.display_name || "", connected_at: conn.connected_at || null } : { connected: false });
    return {
      limitBytes,
      stock: { configured: cfg.stock.configured, provider: "Pexels", missing: missing.stock || [] },
      ai: { configured: cfg.ai.configured, provider: "OpenAI", model: cfg.ai.model, missing: missing.ai || [] },
      drive: { configured: cfg.drive.configured, missing: missing.drive || [], ...view(drive) },
      canva: { configured: cfg.canva.configured, missing: missing.canva || [], ...view(canva) },
    };
  }

  // ---------------------------------------------------------------------------------------------- stock --

  async function stockSearch(ctx, input = {}) {
    const cfg = config();
    if (!cfg.stock.configured) throw notConfigured("stock", ["PEXELS_API_KEY"]);
    return P.pexelsSearch({ key: cfg.stock.key, query: input.query, page: input.page, perPage: input.perPage, orientation: input.orientation, fetchImpl });
  }

  async function stockImport(ctx, input = {}) {
    const cfg = config();
    if (!cfg.stock.configured) throw notConfigured("stock", ["PEXELS_API_KEY"]);
    const ids = cleanIds(input.ids, "photo");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const photo = await P.pexelsPhoto({ key: cfg.stock.key, id, fetchImpl });
      const dl = await P.downloadPexels(photo.download, { fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      const ct = M.normalizeContentType(dl.contentType, photo.download.split("?")[0]);
      const base = M.cleanName(photo.alt || `Stock photo ${photo.id}`, 80);
      return writer.save({
        name: base,
        contentType: ct,
        data: dl.body,
        width: photo.width,
        height: photo.height,
        source: "stock",
        attribution: { provider: "pexels", author: photo.author, author_url: photo.author_url, source_url: photo.source_url, photo_id: photo.id, license: "Pexels License" },
        extra: { tags: ["stock"] },
      });
    });
  }

  // ------------------------------------------------------------------------------------------ link import --

  async function importUrl(ctx, input = {}) {
    const url = String(input.url || "").trim();
    if (!url) throw bad("Paste the address of the file to import.");
    if (url.length > 2000) throw bad("That address is too long.");
    const writer = await openWriter(ctx, input.folder);
    const res = await publicFetch(url, { maxBytes: M.SERVER_IMPORT_MAX_BYTES });
    const guessName = M.cleanName(input.name || nameFromResponse(res) || "Imported file", 200);
    const ct = M.normalizeContentType(res.contentType, guessName);
    if (ct === "text/html" || ct === "application/xhtml+xml") throw bad("That link opens a web page, not a file. Open the picture or file itself and copy its address.");
    if (!M.isAllowedContentType(ct)) throw bad(`That link is a ${ct || "file of an unknown type"}, which can't be stored in Media Storage.`);
    let from = "";
    try {
      const u = new URL(res.finalUrl || url);
      from = `${u.origin}${u.pathname}`.slice(0, 500); // no query string: it may hold someone's token
    } catch { /* keep empty */ }
    const file = await writer.save({ name: guessName, contentType: ct, data: res.body, source: "url", extra: { imported_from: from } });
    return { file };
  }

  // -------------------------------------------------------------------------------------------- replace --

  async function replace(ctx, input = {}) {
    const f = await loadFile(ctx.accountId, input.fileId);
    const tempPath = String(input.tempPath || "");
    const prefix = `accounts/${ctx.accountId}/media/_replace/`;
    if (!tempPath.startsWith(prefix) || tempPath.includes("..") || tempPath.length > 400) throw bad("Upload the new file first.");
    const temp = bucket.file(tempPath);
    const [exists] = await temp.exists();
    if (!exists) throw bad("The new file did not finish uploading. Try again.");
    const [meta] = await temp.getMetadata();
    const size = Number(meta.size) || 0;
    const ct = M.normalizeContentType(meta.contentType, input.name || f.name);
    if (!M.isAllowedContentType(ct)) {
      await temp.delete().catch(() => null);
      throw bad(`This kind of file (${ct}) can't be stored in Media Storage.`);
    }
    const limit = await limitFor(ctx.accountId);
    if (limit) {
      const used = (await loadFiles(ctx.accountId)).reduce((s, x) => s + M.sizeOf(x), 0);
      if (used - M.sizeOf(f) + size > limit) {
        await temp.delete().catch(() => null);
        throw new MediaError("resource-exhausted", "Media Storage is full. Delete files you no longer need first.");
      }
    }
    let url = f.url;
    let storagePath = f.storage_path;
    if (f.storage_path && !ownPath(ctx.accountId, f.storage_path)) {
      await temp.delete().catch(() => null);
      throw bad("This file can't be replaced. Upload the new file instead.");
    }
    if (f.storage_path) {
      const target = bucket.file(f.storage_path);
      const [old] = await target.getMetadata().catch(() => [null]);
      const fromMeta = String(old?.metadata?.firebaseStorageDownloadTokens || "").split(",")[0];
      const fromUrl = (/[?&]token=([^&]+)/.exec(String(f.url || "")) || [])[1] || "";
      const token = fromMeta || fromUrl || uuid();
      await temp.copy(target);
      await target.setMetadata({ contentType: ct, metadata: { firebaseStorageDownloadTokens: token } });
      await temp.delete().catch(() => null);
      url = String(f.url || "").includes(`token=${token}`) ? f.url : downloadUrl(f.storage_path, token);
    } else {
      // A record from before files had a storage path: it simply takes the new object.
      const token = String(meta?.metadata?.firebaseStorageDownloadTokens || "").split(",")[0] || uuid();
      if (!meta?.metadata?.firebaseStorageDownloadTokens) await temp.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
      storagePath = tempPath;
      url = downloadUrl(tempPath, token);
    }
    const dim = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 && Number(v) <= 100000 ? Number(v) : null);
    const kind = M.fileType(ct);
    const patch = {
      content_type: ct,
      size,
      storage_path: storagePath,
      url,
      width: dim(input.width),
      height: dim(input.height),
      duration: kind === "video" || kind === "audio" ? dim(input.duration) : null,
      updated_at: iso(),
      replaced_at: iso(),
      replaced_by: ctx.uid || null,
    };
    const posterPath = String(input.posterPath || "");
    if (kind === "video" && posterPath.startsWith(`accounts/${ctx.accountId}/media/_posters/`) && !posterPath.includes("..")) {
      patch.poster_path = posterPath;
      patch.poster_url = String(input.posterUrl || "").slice(0, 2000) || null;
    } else if (kind !== "video") {
      patch.poster_path = null;
      patch.poster_url = null;
    }
    if (f.poster_path && f.poster_path !== patch.poster_path && ownPath(ctx.accountId, f.poster_path)) await bucket.file(f.poster_path).delete().catch(() => null);
    await col(FILES).doc(f.id).update(patch);
    return { file: { ...f, ...patch } };
  }

  // ------------------------------------------------------------------------------------ download / zip --

  const asciiName = (name) => String(name || "file").normalize("NFKD").replace(/[^\x20-\x7e]+/g, "").replace(/["\\]/g, "").trim() || "file";
  const disposition = (name) => `attachment; filename="${asciiName(name)}"; filename*=UTF-8''${encodeURIComponent(String(name || "file"))}`;

  async function linkFor(file, name, minutes = 15) {
    try {
      const [url] = await file.getSignedUrl({ version: "v4", action: "read", expires: now() + minutes * 60000, responseDisposition: disposition(name) });
      return { url, signed: true };
    } catch (err) {
      // The functions' service account may not be allowed to sign (iam.serviceAccounts.signBlob): a token link instead.
      console.warn("[media] signed URL unavailable, using a download token:", err?.message);
      const token = uuid();
      await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
      return { url: downloadUrl(file.name, token), signed: false };
    }
  }

  async function downloadLink(ctx, input = {}) {
    const f = await loadFile(ctx.accountId, input.fileId);
    if (!ownPath(ctx.accountId, f.storage_path)) return { url: f.url, file_name: f.name, signed: false };
    try {
      const [url] = await bucket.file(f.storage_path).getSignedUrl({ version: "v4", action: "read", expires: now() + 15 * 60000, responseDisposition: disposition(f.name) });
      return { url, file_name: f.name, signed: true };
    } catch {
      return { url: f.url, file_name: f.name, signed: false }; // the file's own link (opens in the browser)
    }
  }

  async function cleanupZips(accountId) {
    if (typeof bucket.getFiles !== "function") return;
    try {
      const [list] = await bucket.getFiles({ prefix: `exports/${accountId}/media-zips/` });
      for (const file of list || []) {
        const m = /\/(\d{13})_[^/]+\.zip$/.exec(file.name || "");
        if (m && now() - Number(m[1]) > ZIP_KEEP_MS) await file.delete().catch(() => null);
      }
    } catch (err) {
      console.warn("[media] old zips not cleaned up:", err?.message);
    }
  }

  async function zip(ctx, input = {}) {
    const fileIds = Array.isArray(input.fileIds) ? input.fileIds.map(String) : [];
    const folderIds = Array.isArray(input.folderIds) ? input.folderIds.map(String) : [];
    if (!fileIds.length && !folderIds.length) throw bad("Choose the files or folders to download.");
    const [files, folders] = await Promise.all([loadFiles(ctx.accountId), loadFolders(ctx.accountId)]);
    const byId = new Map(folders.map((f) => [f.id, f]));
    const parentOf = (f) => (f.parent && f.parent !== f.id && byId.has(f.parent) ? f.parent : M.ROOT_FOLDER);
    const entries = [];
    const names = new Map(); // directory -> taken names
    const push = (dir, f) => {
      const taken = names.get(dir) || [];
      const name = M.uniqueName(f.name || "file", taken);
      taken.push(name);
      names.set(dir, taken);
      entries.push({ name: dir ? `${dir}/${name}` : name, file: f });
    };
    const seen = new Set();
    for (const id of fileIds) {
      const f = files.find((x) => x.id === id);
      if (f && !seen.has(f.id)) {
        seen.add(f.id);
        push("", f);
      }
    }
    const walk = (folderId, dir, guard) => {
      if (guard.has(folderId)) return;
      guard.add(folderId);
      for (const f of files.filter((x) => x.folder === folderId)) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          push(dir, f);
        }
      }
      for (const child of folders.filter((x) => parentOf(x) === folderId)) walk(child.id, `${dir}/${M.cleanName(child.name, 80, "Folder")}`, guard);
    };
    if (folderIds.includes(M.ROOT_FOLDER)) {
      for (const f of files.filter((x) => !x.folder || x.folder === M.ROOT_FOLDER || !byId.has(x.folder))) if (!seen.has(f.id)) { seen.add(f.id); push("", f); }
      for (const child of folders.filter((x) => parentOf(x) === M.ROOT_FOLDER)) walk(child.id, M.cleanName(child.name, 80, "Folder"), new Set());
    }
    for (const id of folderIds) {
      const folder = byId.get(id);
      if (folder) walk(folder.id, M.cleanName(folder.name, 80, "Folder"), new Set());
    }
    const real = entries.filter((e) => ownPath(ctx.accountId, e.file.storage_path));
    if (!real.length) throw bad("There are no files to download there.");
    if (real.length > M.ZIP_MAX_FILES) throw bad(`That is ${real.length} files. Download at most ${M.ZIP_MAX_FILES} at a time.`);
    const total = real.reduce((s, e) => s + M.sizeOf(e.file), 0);
    if (total > M.ZIP_MAX_BYTES) throw bad(`That is ${(total / 1073741824).toFixed(1)} GB. Download at most 2 GB at a time: choose fewer files or folders.`);

    await cleanupZips(ctx.accountId);
    const day = new Date(now()).toISOString().slice(0, 10);
    const zipName = folderIds.length === 1 && byId.get(folderIds[0]) && !fileIds.length ? `${M.cleanName(byId.get(folderIds[0]).name, 60, "Media")}.zip` : `Media-${day}.zip`;
    const path = `exports/${ctx.accountId}/media-zips/${now()}_${uuid().slice(0, 8)}.zip`;
    const target = bucket.file(path);
    const out = target.createWriteStream({ resumable: false, contentType: "application/zip", metadata: { contentType: "application/zip" } });
    const writer = createZipWriter(out);
    const missing = [];
    for (const e of real) {
      const src = bucket.file(e.file.storage_path);
      const [ok] = await src.exists();
      if (!ok) {
        missing.push(e.name);
        continue;
      }
      await writer.add(e.name, src.createReadStream(), Date.parse(e.file.updated_at || e.file.created_at || "") || now());
    }
    const { bytes, files: count } = await writer.finish();
    const link = await linkFor(target, zipName, 60);
    return { url: link.url, file_name: zipName, size_bytes: bytes, files: count, missing };
  }

  // ------------------------------------------------------------------------------------------- used in --

  async function usedIn(ctx, input = {}) {
    const f = await loadFile(ctx.accountId, input.fileId);
    // The link, the object path, or the record id as a whole JSON string (workflow attachments: { media_id }).
    const needles = [...[f.url, f.storage_path].filter((n) => n && String(n).length >= 8), JSON.stringify(String(f.id))];
    const places = [];
    let truncated = false;
    for (const [collection, label] of USAGE_SOURCES) {
      let snap;
      try {
        snap = await col(collection).where("sub_account_id", "==", ctx.accountId).limit(USAGE_SCAN_LIMIT).get();
      } catch {
        continue;
      }
      if (snap.docs.length >= USAGE_SCAN_LIMIT) truncated = true;
      for (const d of snap.docs) {
        const data = d.data();
        const text = JSON.stringify(data);
        if (needles.some((n) => text.includes(n))) {
          places.push({ collection, label, id: d.id, name: String(data.name || data.title || data.subject || d.id).slice(0, 120) });
        }
      }
    }
    return { places, truncated };
  }

  // ------------------------------------------------------------------------------------- OAuth (both) --

  function connectionId(ctx, provider) {
    return `${ctx.uid}_${ctx.accountId}_${provider}`;
  }

  async function postForm(url, params, headers = {}) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers },
      body: new URLSearchParams(params).toString(),
    });
    const text = await res.text().catch(() => "");
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { raw: text.slice(0, 200) };
    }
    return { ok: res.ok, status: res.status, body };
  }

  async function startOAuth(ctx, provider, returnUrl) {
    const cfg = config();
    const missing = missingSetup(cfg) || {};
    if (provider === "drive" && !cfg.drive.configured) throw notConfigured("drive", missing.drive);
    if (provider === "canva" && !cfg.canva.configured) throw notConfigured("canva", missing.canva);
    const state = tokens.random(32);
    const verifier = tokens.random(48);
    const redirect = redirectUri();
    await col(STATES).doc(state).set({
      kind: "media", provider, uid: ctx.uid, sub_account_id: ctx.accountId, agency_id: ctx.agencyId || null,
      code_verifier: verifier, redirect_uri: redirect, return_url: returnUrl, expires_at: now() + STATE_TTL_MS, created_at: iso(),
    });
    if (provider === "drive") {
      const params = new URLSearchParams({
        response_type: "code", client_id: cfg.drive.clientId, redirect_uri: redirect, scope: P.DRIVE_SCOPES.join(" "), state,
        code_challenge: tokens.challenge(verifier), code_challenge_method: "S256",
        access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true",
      });
      return { url: `${GOOGLE.authUrl}?${params}` };
    }
    const params = new URLSearchParams({
      code_challenge: tokens.challenge(verifier), code_challenge_method: "s256", scope: P.CANVA_SCOPES.join(" "),
      response_type: "code", client_id: cfg.canva.clientId, state, redirect_uri: redirect,
    });
    return { url: `${P.CANVA_AUTHORIZE}?${params}` };
  }

  /**
   * The provider redirected back. -> { returnUrl, provider, label, email }. Errors carry `returnUrl` (when the state
   * was valid) so the page can still be told.
   */
  async function oauthCallback({ state, code, error, errorDescription }) {
    let returnUrl = null;
    let provider = null;
    try {
      if (!state || typeof state !== "string" || state.length > 200) throw new Error("Missing connection state.");
      const ref = col(STATES).doc(state);
      const snap = await ref.get();
      if (!snap.exists) throw new Error("This connection link has expired or was already used. Please try again.");
      const st = snap.data();
      await ref.delete(); // single use
      if (st.kind !== "media" || !PROVIDER_LABEL[st.provider]) throw new Error("Invalid connection request.");
      returnUrl = st.return_url;
      provider = st.provider;
      if (now() > Number(st.expires_at || 0)) throw new Error("The connection request expired. Please try again.");
      if (error) throw new Error(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error).slice(0, 200));
      if (!code || typeof code !== "string") throw new Error("Missing authorization code.");
      const cfg = config();
      let tokensOut;
      let email = "";
      let displayName = "";
      if (provider === "drive") {
        const r = await postForm(GOOGLE.tokenUrl, {
          grant_type: "authorization_code", code, redirect_uri: st.redirect_uri, client_id: cfg.drive.clientId,
          client_secret: cfg.drive.clientSecret, code_verifier: st.code_verifier,
        });
        if (!r.ok || !r.body.access_token) throw new Error(`Google sign-in failed: ${r.body.error_description || r.body.error || `HTTP ${r.status}`}`);
        if (r.body.scope && !/auth\/drive(\.file)?(\s|$)/.test(r.body.scope)) {
          await postForm(GOOGLE.revokeUrl, { token: r.body.refresh_token || r.body.access_token }).catch(() => null);
          throw new Error('Google Drive permission was not granted. Tick "See, edit, create and delete only the specific Google Drive files you use with this app".');
        }
        tokensOut = r.body;
        const info = await fetchImpl(GOOGLE.userInfoUrl, { headers: { Authorization: `Bearer ${r.body.access_token}` } }).then((x) => x.json()).catch(() => ({}));
        email = String(info.email || "").toLowerCase();
        displayName = String(info.name || "");
      } else {
        const r = await P.canvaToken({
          clientId: cfg.canva.clientId, clientSecret: cfg.canva.clientSecret, fetchImpl,
          params: { grant_type: "authorization_code", code, code_verifier: st.code_verifier, redirect_uri: st.redirect_uri },
        });
        if (!r.ok) throw new Error(`Canva sign-in failed: ${r.body.error_description || r.body.message || r.body.error || `HTTP ${r.status}`}`);
        tokensOut = r.body;
        displayName = (await P.canvaProfile({ token: r.body.access_token, fetchImpl })).displayName;
      }
      const key = provider === "drive" ? cfg.drive.encKey : cfg.canva.encKey;
      const id = `${st.uid}_${st.sub_account_id}_${provider}`;
      const existing = (await col(CONNECTIONS).doc(id).get()).data() || null;
      const refresh = tokensOut.refresh_token || (existing && existing.email === email ? tokens.decrypt(existing.refresh_token_enc, key) : null);
      if (!refresh) throw new Error(`${PROVIDER_LABEL[provider]} did not return a refresh token. Remove Nirantar from your connected apps and try again.`);
      const stamp = iso();
      await col(CONNECTIONS).doc(id).set({
        uid: st.uid, sub_account_id: st.sub_account_id, agency_id: st.agency_id || null, provider, email, display_name: displayName,
        status: "connected", last_error: null,
        refresh_token_enc: tokens.encrypt(refresh, key),
        access_token_enc: tokens.encrypt(tokensOut.access_token, key),
        access_token_expires_at: now() + Math.max(60, Number(tokensOut.expires_in || 3600) - 60) * 1000,
        connected_at: existing?.connected_at || stamp, updated_at: stamp,
      });
      return { returnUrl, provider, label: PROVIDER_LABEL[provider], email: email || displayName };
    } catch (err) {
      err.returnUrl = returnUrl;
      err.provider = provider;
      throw err;
    }
  }

  async function accessToken(ctx, provider) {
    const cfg = config();
    const conn = await connectionOf(ctx, provider);
    if (!conn) throw new MediaError("failed-precondition", `Connect ${PROVIDER_LABEL[provider]} first.`);
    const key = provider === "drive" ? cfg.drive.encKey : cfg.canva.encKey;
    if (conn.access_token_enc && Number(conn.access_token_expires_at || 0) > now() + 60000) {
      const t = tokens.decrypt(conn.access_token_enc, key);
      if (t) return { token: t, conn };
    }
    const refresh = tokens.decrypt(conn.refresh_token_enc, key);
    const fail = async (msg) => {
      await col(CONNECTIONS).doc(conn.id).set({ status: "needs_reauth", last_error: msg, updated_at: iso() }, { merge: true });
      return new MediaError("unauthenticated", `${PROVIDER_LABEL[provider]} needs to be connected again (${msg}).`);
    };
    if (!refresh) throw await fail("no refresh token stored");
    const r = provider === "drive"
      ? await postForm(GOOGLE.tokenUrl, { grant_type: "refresh_token", refresh_token: refresh, client_id: cfg.drive.clientId, client_secret: cfg.drive.clientSecret })
      : await P.canvaToken({ clientId: cfg.canva.clientId, clientSecret: cfg.canva.clientSecret, fetchImpl, params: { grant_type: "refresh_token", refresh_token: refresh } });
    if (!r.ok || !r.body.access_token) {
      if (r.status === 400 || r.status === 401 || r.body?.error === "invalid_grant") throw await fail("access was revoked or expired");
      throw new MediaError("unavailable", `${PROVIDER_LABEL[provider]} did not answer. Try again in a moment.`);
    }
    const patch = {
      access_token_enc: tokens.encrypt(r.body.access_token, key),
      access_token_expires_at: now() + Math.max(60, Number(r.body.expires_in || 3600) - 60) * 1000,
      status: "connected", last_error: null, updated_at: iso(),
    };
    if (r.body.refresh_token) patch.refresh_token_enc = tokens.encrypt(r.body.refresh_token, key); // Canva rotates them
    await col(CONNECTIONS).doc(conn.id).set(patch, { merge: true });
    return { token: r.body.access_token, conn };
  }

  async function disconnect(ctx, provider) {
    const cfg = config();
    const conn = await connectionOf(ctx, provider);
    if (!conn) return { ok: true, alreadyDisconnected: true };
    const key = provider === "drive" ? cfg.drive.encKey : cfg.canva.encKey;
    const refresh = conn.refresh_token_enc ? tokens.decrypt(conn.refresh_token_enc, key) : null;
    if (refresh) {
      if (provider === "drive") await postForm(GOOGLE.revokeUrl, { token: refresh }).catch(() => null);
      else await P.canvaRevoke({ clientId: cfg.canva.clientId, clientSecret: cfg.canva.clientSecret, token: refresh, fetchImpl });
    }
    await col(CONNECTIONS).doc(conn.id).delete();
    return { ok: true };
  }

  // ---------------------------------------------------------------------------------------------- drive --

  async function driveToken(ctx) {
    const cfg = config();
    if (!cfg.drive.configured) throw notConfigured("drive", (missingSetup(cfg) || {}).drive);
    const { token, conn } = await accessToken(ctx, "drive");
    return { accessToken: token, apiKey: cfg.drive.pickerKey, appId: cfg.drive.appId, email: conn.email || "" };
  }

  async function driveImport(ctx, input = {}) {
    const cfg = config();
    if (!cfg.drive.configured) throw notConfigured("drive", (missingSetup(cfg) || {}).drive);
    const ids = cleanIds(input.fileIds, "file");
    const { token } = await accessToken(ctx, "drive");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const f = await P.driveFile({ token, id, fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      return writer.save({ name: f.name, contentType: f.contentType, data: f.data, width: f.width, height: f.height, duration: f.duration, source: "drive", extra: { drive_file_id: f.driveId } });
    });
  }

  // ---------------------------------------------------------------------------------------------- canva --

  async function canvaDesigns(ctx, input = {}) {
    const cfg = config();
    if (!cfg.canva.configured) throw notConfigured("canva", (missingSetup(cfg) || {}).canva);
    const { token } = await accessToken(ctx, "canva");
    return P.canvaDesigns({ token, query: input.query, continuation: input.continuation, fetchImpl });
  }

  async function canvaImport(ctx, input = {}) {
    const cfg = config();
    if (!cfg.canva.configured) throw notConfigured("canva", (missingSetup(cfg) || {}).canva);
    const ids = cleanIds(input.designIds, "design");
    const format = P.CANVA_FORMATS[input.format] ? input.format : "png";
    const { token } = await accessToken(ctx, "canva");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const d = await P.canvaExport({ token, designId: id, format, fetchImpl, sleep, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      return writer.save({ name: d.name, contentType: d.contentType, data: d.data, source: "canva", extra: { canva_design_id: id } });
    });
  }

  // ------------------------------------------------------------------------------------------------- AI --

  async function aiGenerate(ctx, input = {}) {
    const cfg = config();
    if (!cfg.ai.configured) throw notConfigured("ai", ["OPENAI_API_KEY"]);
    const prompt = String(input.prompt || "").replace(/\s+/g, " ").trim();
    if (prompt.length < 3) throw bad("Describe the image you want (a few words at least).");
    if (prompt.length > 1000) throw bad("Keep the description under 1,000 characters.");
    const shape = ["square", "landscape", "portrait"].includes(input.shape) ? input.shape : "square";
    const writer = await openWriter(ctx, input.folder);
    const ref = `aiimg:${uuid()}`;
    const ticket = billing.authorizeAiImage ? await billing.authorizeAiImage(ctx.accountId, ref, { model: cfg.ai.model, shape }) : null;
    try {
      const img = await P.openaiImage({ key: cfg.ai.key, model: cfg.ai.model, prompt, shape, fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      const file = await writer.save({
        name: M.cleanName(prompt, 60, "AI image"),
        contentType: img.contentType,
        data: img.data,
        width: img.width,
        height: img.height,
        source: "ai",
        extra: { ai: { provider: "openai", model: cfg.ai.model, prompt: prompt.slice(0, 1000), revised_prompt: img.revisedPrompt.slice(0, 1000) }, tags: ["ai"] },
      });
      if (billing.captureAiImage) await billing.captureAiImage(ctx.accountId, ref);
      return { file, charged: Boolean(ticket) };
    } catch (err) {
      if (billing.releaseAiImage) await billing.releaseAiImage(ctx.accountId, ref);
      throw err;
    }
  }

  return {
    status, usage, stockSearch, stockImport, importUrl, replace, downloadLink, zip, usedIn,
    startOAuth, oauthCallback, disconnect, driveToken, driveImport, canvaDesigns, canvaImport, aiGenerate,
    // for tests
    _openWriter: openWriter, _accessToken: accessToken, downloadUrl,
  };
}

module.exports = { createMediaService, USAGE_SOURCES, FILES, FOLDERS, CONNECTIONS };
