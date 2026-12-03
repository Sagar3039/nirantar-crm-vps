/**
 * Media Storage outside sources on the VPS: the mediaLibrary callable of functions/src/media (api.js + service.js),
 * on PostgreSQL (media_files / media_folders) and the VPS file store (src/files/store.js).
 *
 *   POST /v1/callables/mediaLibrary { accountId, action, ... }   one action per call, same permissions as Firebase:
 *     status | usage | stock_search | download_link | used_in            anyone who can open the sub-account
 *     stock_import | import_url | ai_generate                             Media write ("general" create) + the Media Storage
 *     drive_start | drive_token | drive_import                            module in the plan + an account that is not locked
 *     canva_start | canva_designs | canva_import
 *     drive_disconnect | canva_disconnect                                 the caller's own connection
 *     platform_apps | platform_apps_save                                  platform admin (no accountId): the Canva app and
 *                                                                         the Google Picker key (app_platform_secrets 'media')
 *     (replace is POST /v1/accounts/:a/media/files/:id/replace, src/files/routes.js)
 *   GET /hooks/media/callback   (public) Google / Canva send the browser back here after consent; the page tells the
 *                               Media Storage tab (postMessage MEDIA_OAUTH_SUCCESS / _ERROR) and closes.
 *
 * Providers are the Firebase ones, vendored unchanged (src/files/vendor/mediaProviders.cjs, mediaRemote.cjs):
 *   Stock images  Pexels          PEXELS_API_KEY
 *   AI images     OpenAI Images   OPENAI_API_KEY (+ MEDIA_AI_IMAGE_MODEL, default gpt-image-1); metered as ai_image
 *   Google Drive  Google OAuth    GOOGLE_OAUTH_CLIENT_ID / _SECRET (the Gmail client), GOOGLE_PICKER_API_KEY (or saved in
 *                                 Platform Settings), CREDENTIALS_KEY (tokens sealed), redirect MEDIA_OAUTH_REDIRECT_URI
 *   Canva         Canva Connect   CANVA_CLIENT_ID / CANVA_CLIENT_SECRET (or saved in Platform Settings), CREDENTIALS_KEY
 * A missing key reports `configured: false` + the missing names in `status` (the page's "not set up" panel) and every
 * call of that source refuses with failed-precondition. Keys never reach the browser (only the OAuth client's project
 * number for the Picker and the Picker browser key, which Google requires in the page).
 *
 * Import by URL: only public http(s) addresses (every address the name resolves to is checked, the connection is
 * pinned to the checked address, every redirect is checked again, at most 3), 100 MB cap (Content-Length and counted),
 * the type must be one Media Storage keeps, HTML pages and contents that do not match their type are refused.
 */
import { createRequire } from "node:module";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { newId, isId } from "../lib/ids.js";
import { hit } from "../lib/rateLimit.js";
import { withTx } from "../db/tx.js";
import { createSecretBox } from "../lib/secretBox.js";
import { activeCaller, isPlatformAdmin } from "../admin/people.js";
import { writeAudit } from "../admin/audit.js";
import { getAccess, moduleGateMessage } from "../billing/service.js";
import { billingHooksFor } from "../billing/hooks.js";
import { cleanReturnUrl, mailboxConfig } from "../email/mailbox.js";
import { usageFor } from "./usage.js";
import { mediaDoc } from "./routes.js";
import * as S from "./store.js";

const require = createRequire(import.meta.url);
const M = require("./vendor/mediaModel.cjs");
const P = require("./vendor/mediaProviders.cjs");
const { MediaError, fetchPublicUrl, nameFromResponse } = require("./vendor/mediaRemote.cjs");

export { MediaError };

const VIEW = { module: "contacts", action: "view" };
const WRITE_ACTIONS = {
  stock_import: "create", import_url: "create", ai_generate: "create",
  drive_start: "create", drive_token: "create", drive_import: "create",
  canva_start: "create", canva_designs: "create", canva_import: "create",
};
const OWN_CONNECTION_ACTIONS = new Set(["drive_disconnect", "canva_disconnect"]);
const READ_ACTIONS = new Set(["status", "usage", "stock_search", "download_link", "used_in"]);
const PLATFORM_ACTIONS = new Set(["platform_apps", "platform_apps_save"]);
export const MEDIA_ACTIONS = [...Object.keys(WRITE_ACTIONS), ...OWN_CONNECTION_ACTIONS, ...READ_ACTIONS, ...PLATFORM_ACTIONS];
const RATE = {
  stock_search: ["media_stock", 60], stock_import: ["media_import", 30], import_url: ["media_import", 30], drive_import: ["media_import", 30],
  canva_import: ["media_import", 30], canva_designs: ["media_canva", 60], ai_generate: ["media_ai", 10], used_in: ["media_scan", 20],
};
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_BATCH = 20;
const GOOGLE = {
  authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
  tokenUrl: "https://oauth2.googleapis.com/token",
  userInfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
  revokeUrl: "https://oauth2.googleapis.com/revoke",
};
const PROVIDER_LABEL = { drive: "Google Drive", canva: "Canva" };
const PLATFORM_ID = "media";
const CANVA_ID_RE = /^OC-[A-Za-z0-9_-]{6,80}$/;
const PICKER_KEY_RE = /^AIza[\w-]{30,60}$/;

/**
 * "Used in": where this sub-account keeps content that can hold a file's link. Every column of a row is searched
 * (to_jsonb(row)::text), so links in HTML bodies, page sections, workflow steps and document blocks are all found.
 */
export const USAGE_SOURCES = [
  { table: "email_templates", collection: "EmailTemplate", label: "Email template", name: "t.name" },
  { table: "campaigns", collection: "Campaign", label: "Email campaign", name: "t.name" },
  { table: "sites", collection: "Site", label: "Site / funnel", name: "t.name" },
  { table: "site_pages", collection: "Site", label: "Site / funnel", name: "coalesce(nullif(t.site_name, '') || ' / ' || coalesce(t.name, ''), t.name)", id: "t.site_id" },
  { table: "forms", collection: "Form", label: "Form / survey", name: "t.name" },
  { table: "courses", collection: "Course", label: "Course", name: "t.title" },
  { table: "course_modules", collection: "CourseModule", label: "Course module", name: "t.title" },
  { table: "lessons", collection: "Lesson", label: "Lesson", name: "t.title" },
  { table: "offers", collection: "Offer", label: "Offer", name: "t.name" },
  { table: "automations", collection: "Automation", label: "Workflow", name: "t.name" },
  { table: "app_document_templates", collection: "DocumentTemplate", label: "Document template", name: "coalesce(t.doc->>'name', t.doc->>'title')" },
  { table: "app_documents", collection: "Document", label: "Document", name: "coalesce(t.doc->>'title', t.doc->>'name')" },
  { table: "app_whatsapp_templates", collection: "WhatsAppTemplate", label: "WhatsApp template", name: "t.doc->>'name'" },
  { table: "app_chat_widgets", collection: "ChatWidget", label: "Chat widget", name: "t.doc->>'name'" },
  { table: "app_social_posts", collection: "SocialPost", label: "Social post", name: "left(coalesce(t.doc->>'title', t.doc->>'content', t.doc->>'caption'), 80)" },
];
const USAGE_PER_SOURCE = 50;

const bad = (msg) => new MediaError("invalid-argument", msg);

function notConfigured(what, missing) {
  const names = missing && missing.length ? ` (${missing.join(", ")})` : "";
  const label = { stock: "Stock images", ai: "AI images", drive: "Google Drive", canva: "Canva" }[what] || what;
  return new MediaError("failed-precondition", `${label} is not set up on this server${names}. The platform admin adds it in Platform Settings > Media Storage apps (docs/vps/FIREBASE_ZERO.md, "Media Storage").`);
}

/* ---- configuration ------------------------------------------------------------------------------------------- */

const read = (env, name) => String(env?.[name] ?? "").trim();

/**
 * What is set up, from the environment and what the platform admin saved (`platform`: { canvaClientId,
 * canvaClientSecret, pickerKey }, already unsealed). An env value wins; the Canva id + secret are a pair.
 */
export function mediaLibraryConfig(env = process.env, platform = {}) {
  const stockKey = read(env, "PEXELS_API_KEY");
  const aiKey = read(env, "OPENAI_API_KEY");
  const encKey = read(env, "CREDENTIALS_KEY");
  const apiUrl = read(env, "PUBLIC_API_URL").replace(/\/+$/, "");
  const redirectUri = read(env, "MEDIA_OAUTH_REDIRECT_URI") || (apiUrl ? `${apiUrl}/hooks/media/callback` : "");
  const envCanva = Boolean(read(env, "CANVA_CLIENT_ID") || read(env, "CANVA_CLIENT_SECRET"));
  const canvaId = envCanva ? read(env, "CANVA_CLIENT_ID") : String(platform?.canvaClientId || "").trim();
  const canvaSecret = envCanva ? read(env, "CANVA_CLIENT_SECRET") : String(platform?.canvaClientSecret || "").trim();
  const pickerKey = read(env, "GOOGLE_PICKER_API_KEY") || String(platform?.pickerKey || "").trim();
  const googleId = read(env, "GOOGLE_OAUTH_CLIENT_ID");
  const googleSecret = read(env, "GOOGLE_OAUTH_CLIENT_SECRET");
  return {
    redirectUri,
    encKey: Boolean(encKey),
    stock: { provider: "pexels", key: stockKey, configured: Boolean(stockKey) },
    ai: { provider: "openai", key: aiKey, model: read(env, "MEDIA_AI_IMAGE_MODEL") || "gpt-image-1", configured: Boolean(aiKey) },
    canva: { clientId: canvaId, clientSecret: canvaSecret, configured: Boolean(canvaId && canvaSecret && encKey && redirectUri) },
    drive: {
      clientId: googleId,
      clientSecret: googleSecret,
      pickerKey,
      // Google OAuth client ids start with the Cloud project number, which the Picker needs as its app id.
      appId: (/^(\d+)-/.exec(googleId) || [])[1] || "",
      configured: Boolean(googleId && googleSecret && pickerKey && encKey && redirectUri),
    },
  };
}

/** The names of what is missing, for the "not set up" panels (names only, never values). */
export function missingSetup(cfg) {
  const redirect = cfg.redirectUri ? [] : ["MEDIA_OAUTH_REDIRECT_URI (or PUBLIC_API_URL)"];
  const key = cfg.encKey ? [] : ["CREDENTIALS_KEY"];
  return {
    stock: cfg.stock.configured ? [] : ["PEXELS_API_KEY"],
    ai: cfg.ai.configured ? [] : ["OPENAI_API_KEY"],
    canva: cfg.canva.configured ? [] : [!cfg.canva.clientId && "CANVA_CLIENT_ID", !cfg.canva.clientSecret && "CANVA_CLIENT_SECRET", ...key, ...redirect].filter(Boolean),
    drive: cfg.drive.configured ? [] : [
      !cfg.drive.clientId && "GOOGLE_OAUTH_CLIENT_ID", !cfg.drive.clientSecret && "GOOGLE_OAUTH_CLIENT_SECRET",
      !cfg.drive.pickerKey && "GOOGLE_PICKER_API_KEY", ...key, ...redirect,
    ].filter(Boolean),
  };
}

/* ---- Platform Settings > Media Storage apps ------------------------------------------------------------------- */

async function loadPlatformDoc(pool) {
  try {
    const { rows } = await pool.query("SELECT doc FROM app_platform_secrets WHERE parent_id = '' AND id = $1", [PLATFORM_ID]);
    return rows[0]?.doc || {};
  } catch {
    return {};
  }
}

function platformValues(doc, box) {
  const canva = doc?.canva || {};
  const drive = doc?.drive || {};
  let canvaClientSecret = "";
  if (canva.client_secret_enc) {
    try { canvaClientSecret = String(box.open(canva.client_secret_enc) || ""); } catch { canvaClientSecret = ""; } // wrong key: not set up
  }
  return { canvaClientId: String(canva.client_id || ""), canvaClientSecret, pickerKey: String(drive.picker_api_key || "") };
}

/** What Platform Settings shows (functions/src/media/platformApps.js adminView): never a secret. */
export function adminView(doc, { env = process.env, redirectUri = "", tokenKey = false } = {}) {
  const canva = doc?.canva || {};
  const drive = doc?.drive || {};
  const envCanva = Boolean(read(env, "CANVA_CLIENT_ID") || read(env, "CANVA_CLIENT_SECRET"));
  return {
    token_key: Boolean(tokenKey),
    redirect_uri: redirectUri,
    canva: {
      client_id: envCanva ? read(env, "CANVA_CLIENT_ID") : String(canva.client_id || ""),
      has_secret: envCanva ? Boolean(read(env, "CANVA_CLIENT_SECRET")) : Boolean(canva.client_secret_enc),
      source: envCanva ? "env" : canva.client_id ? "saved" : null,
    },
    drive: {
      has_picker_key: Boolean(read(env, "GOOGLE_PICKER_API_KEY") || drive.picker_api_key),
      source: read(env, "GOOGLE_PICKER_API_KEY") ? "env" : drive.picker_api_key ? "saved" : null,
    },
    updated_at: doc?.updated_at || null,
  };
}

/** The patch for one save (functions/src/media/platformApps.js buildPatch). Throws Error with a sentence. */
export function buildPlatformPatch(input, existing, { seal, hasTokenKey, uid, now = new Date().toISOString() }) {
  const app = String(input?.app || "");
  const stamp = { updated_at: now, updated_by: uid || null };
  if (app === "canva") {
    if (!hasTokenKey) throw new Error("Set CREDENTIALS_KEY on the server first (docs/vps/FIREBASE_ZERO.md): the Canva secret is stored encrypted with it.");
    const id = String(input?.client_id || "").trim();
    if (!CANVA_ID_RE.test(id)) throw new Error("The Canva Client ID starts with OC- (Canva developer portal > Your integrations > Configuration).");
    const secret = String(input?.client_secret || "").trim();
    const old = existing?.canva || {};
    if (!secret && !(old.client_secret_enc && old.client_id === id)) throw new Error("Enter the Canva Client secret (Generate secret in the Canva developer portal).");
    if (secret && (secret.length < 8 || secret.length > 300 || /\s/.test(secret))) throw new Error("That secret doesn't look right. Copy it again from the Canva developer portal.");
    return { canva: { client_id: id, client_secret_enc: secret ? seal(secret) : old.client_secret_enc, updated_at: now }, ...stamp };
  }
  if (app === "drive") {
    const key = String(input?.picker_api_key || "").trim();
    if (!PICKER_KEY_RE.test(key)) throw new Error("A Google API key starts with AIza (Google Cloud > APIs & Services > Credentials).");
    return { drive: { picker_api_key: key, updated_at: now }, ...stamp };
  }
  if (app === "remove" && ["canva", "drive"].includes(input?.target)) return { [input.target]: null, ...stamp };
  throw new Error("Unknown app.");
}

/* ---- the service ---------------------------------------------------------------------------------------------- */

/**
 * deps: pool, files (filesConfig), env, fetchImpl (providers), publicFetch (link import; fetchPublicUrl), billing
 * (src/billing/hooks.js or null), limitBytes(accountId), now, sleep (Canva export polling).
 */
export function createMediaLibrary({
  pool, files, env = process.env, fetchImpl = (...a) => fetch(...a), publicFetch = fetchPublicUrl, billing = null,
  limitBytes = async () => null, now = () => Date.now(), sleep, log = (m) => console.warn(m),
}) {
  const box = (() => {
    try { return createSecretBox(read(env, "CREDENTIALS_KEY"), { oldKeys: [read(env, "CREDENTIALS_KEY_OLD")].filter(Boolean) }); } catch { return createSecretBox(""); }
  })();
  const returnCfg = mailboxConfig(env);
  const iso = () => new Date(now()).toISOString();

  async function config() {
    return mediaLibraryConfig(env, platformValues(await loadPlatformDoc(pool), box));
  }

  async function limitFor(accountId) {
    try {
      const n = await limitBytes(accountId);
      return Number(n) > 0 ? Number(n) : null;
    } catch {
      return null; // billing unreachable: never block imports on it
    }
  }

  /** A batch of server-side saves into one folder of the sub-account: the storage limit is tracked across the batch. */
  async function openWriter(ctx, folderId) {
    const folder = String(folderId || M.ROOT_FOLDER);
    if (folder !== M.ROOT_FOLDER) {
      if (!isId(folder)) throw bad("Unknown folder.");
      const { rows } = await pool.query("SELECT id FROM media_folders WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, folder]);
      if (!rows[0]) throw new MediaError("not-found", "That folder no longer exists. Pick another folder.");
    }
    const { rows: [u] } = await pool.query("SELECT coalesce(sum(size), 0)::bigint AS used FROM media_files WHERE sub_account_id = $1", [ctx.accountId]);
    let used = Number(u?.used) || 0;
    const limit = await limitFor(ctx.accountId);
    return {
      folder,
      async save({ name, contentType, data, source, width, height, duration, attribution = null, extra = {}, tags = [] }) {
        const ct = M.normalizeContentType(contentType, name);
        if (!M.isAllowedContentType(ct) || !S.isMediaType(ct)) throw bad(`${M.cleanName(name)}: this kind of file (${ct}) can't be stored in Media Storage.`);
        if (!data || !data.length) throw bad(`${M.cleanName(name)} is empty.`);
        const max = Math.min(M.SERVER_IMPORT_MAX_BYTES, S.mediaLimit(ct));
        if (data.length > max) throw bad(`${M.cleanName(name)} is larger than ${Math.round(max / S.MB)} MB, the most Media Storage keeps for this kind of file.`);
        if (S.sniffMismatch(ct, data.subarray(0, 65536))) throw bad(`${M.cleanName(name)}: the file's contents do not match its type (${ct}).`);
        if (limit && used + data.length > limit) {
          throw new MediaError("resource-exhausted", `Media Storage is full (${(used / 1073741824).toFixed(2)} GB of ${(limit / 1073741824).toFixed(2)} GB used). Delete files you no longer need, or ask your agency for more space.`);
        }
        const wanted = M.withExtension(name, ct);
        const kind = M.fileType(ct);
        const dims = width && height ? { width: Math.round(width), height: Math.round(height) } : kind === "image" || kind === "gif" ? M.imageSize(data) || {} : {};
        const path = `accounts/${ctx.accountId}/media/${folder}/${S.uniqueObjectName(wanted, now())}`;
        const w = await S.writeBuffer(files, path, data, { maxBytes: max });
        try {
          const row = await withTx(pool, ctx.actor, async (db) => {
            await db.query(
              `INSERT INTO stored_files (path, sub_account_id, content_type, size, sha256, created_by) VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (path) DO UPDATE SET content_type = EXCLUDED.content_type, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, updated_at = now()`,
              [path, ctx.accountId, ct, w.size, w.sha256, ctx.uid || null],
            );
            const { rows: sib } = await db.query("SELECT name FROM media_files WHERE sub_account_id = $1 AND folder = $2", [ctx.accountId, folder]);
            const display = M.uniqueName(wanted, sib.map((s) => s.name));
            const more = { ...extra, ...(attribution ? { attribution } : {}) };
            const { rows } = await db.query(
              `INSERT INTO media_files (id, sub_account_id, agency_id, name, folder, storage_path, url, content_type, size, width, height, duration, tags, source, uploaded_by, uploaded_by_name, extra)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
              [newId(), ctx.accountId, ctx.agencyId || null, display, folder, path, S.stableUrl(files, path), ct, w.size, dims.width || null, dims.height || null,
                duration ? Math.round(duration) : null, tags, source, ctx.uid || null, ctx.userName || null, JSON.stringify(more)],
            );
            return rows[0];
          });
          used += w.size;
          return mediaDoc(files, row);
        } catch (err) {
          await S.removeObject(files, path).catch(() => {}); // never leave an object nobody can see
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

  /** Runs `one` for each id; a failure of one item is reported, the rest still import (service.js importEach). */
  async function importEach(ids, one) {
    const out = [];
    const failed = [];
    for (const id of ids) {
      try {
        out.push(await one(id));
      } catch (err) {
        if (ids.length === 1 || (err instanceof MediaError && err.code === "unauthenticated")) throw err;
        if (!(err instanceof MediaError)) log(`[media] import failed: ${err?.message || err}`);
        failed.push({ id, error: err instanceof MediaError ? err.message : "Could not import this one." });
        if (err instanceof MediaError && err.code === "resource-exhausted") break; // storage is full
      }
    }
    if (!out.length && failed.length) throw new MediaError("failed-precondition", failed[0].error);
    return { files: out, failed };
  }

  /* ---- status / usage ---- */

  const connectionId = (ctx, provider) => `${ctx.uid}_${ctx.accountId}_${provider}`;
  async function connectionOf(ctx, provider) {
    const { rows } = await pool.query("SELECT * FROM media_connections WHERE id = $1", [connectionId(ctx, provider)]);
    return rows[0] || null;
  }

  async function status(ctx) {
    const cfg = await config();
    const missing = missingSetup(cfg);
    const [drive, canva, limit] = await Promise.all([connectionOf(ctx, "drive"), connectionOf(ctx, "canva"), limitFor(ctx.accountId)]);
    const view = (c) => (c ? { connected: true, status: c.status || "connected", email: c.email || "", display_name: c.display_name || "", connected_at: c.connected_at ? new Date(c.connected_at).toISOString() : null } : { connected: false });
    return {
      limitBytes: limit,
      stock: { configured: cfg.stock.configured, provider: "Pexels", missing: missing.stock },
      ai: { configured: cfg.ai.configured, provider: "OpenAI", model: cfg.ai.model, missing: missing.ai },
      drive: { configured: cfg.drive.configured, missing: missing.drive, ...view(drive) },
      canva: { configured: cfg.canva.configured, missing: missing.canva, ...view(canva) },
      backend: "postgres",
    };
  }

  async function usage(ctx) {
    const u = (await usageFor(pool, [ctx.accountId])).get(ctx.accountId) || { totalBytes: 0, fileCount: 0, byType: {}, byArea: {} };
    return { ...u, limitBytes: await limitFor(ctx.accountId) };
  }

  async function loadFile(accountId, fileId) {
    if (!isId(String(fileId || ""))) throw bad("Unknown file.");
    const { rows } = await pool.query("SELECT * FROM media_files WHERE sub_account_id = $1 AND id = $2", [accountId, String(fileId)]);
    if (!rows[0]) throw new MediaError("not-found", "That file is no longer in Media Storage.");
    return rows[0];
  }

  async function downloadLink(ctx, input = {}) {
    const f = await loadFile(ctx.accountId, input.fileId);
    if (!f.storage_path || !f.storage_path.startsWith(`accounts/${ctx.accountId}/`)) return { url: f.url, file_name: f.name, signed: false };
    const { url } = S.signPath(files, f.storage_path, { ttlS: files.signTtlS || 900 });
    return { url: `${url}&download=${encodeURIComponent(f.name)}`, file_name: f.name, signed: true };
  }

  /* ---- stock (Pexels) ---- */

  async function stockSearch(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.stock.configured) throw notConfigured("stock", ["PEXELS_API_KEY"]);
    return P.pexelsSearch({ key: cfg.stock.key, query: input.query, page: input.page, perPage: input.perPage, orientation: input.orientation, fetchImpl });
  }

  async function stockImport(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.stock.configured) throw notConfigured("stock", ["PEXELS_API_KEY"]);
    const ids = cleanIds(input.ids, "photo");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const photo = await P.pexelsPhoto({ key: cfg.stock.key, id, fetchImpl });
      const dl = await P.downloadPexels(photo.download, { fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      return writer.save({
        name: M.cleanName(photo.alt || `Stock photo ${photo.id}`, 80),
        contentType: M.normalizeContentType(dl.contentType, photo.download.split("?")[0]),
        data: dl.body,
        width: photo.width,
        height: photo.height,
        source: "stock",
        attribution: { provider: "pexels", author: photo.author, author_url: photo.author_url, source_url: photo.source_url, photo_id: photo.id, license: "Pexels License" },
        tags: ["stock"],
      });
    });
  }

  /* ---- link import ---- */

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

  /* ---- used in ---- */

  async function usedIn(ctx, input = {}) {
    const f = await loadFile(ctx.accountId, input.fileId);
    // the object path (in every link form), the stored link, and the record id as a JSON string ({ media_id })
    const needles = [...new Set([f.storage_path, f.storage_path && encodeURIComponent(f.storage_path), f.url].filter((n) => n && String(n).length >= 8))];
    needles.push(JSON.stringify(String(f.id)));
    const places = [];
    const seen = new Set();
    let truncated = false;
    for (const src of USAGE_SOURCES) {
      let rows;
      try {
        ({ rows } = await pool.query(
          `SELECT ${src.id || "t.id"} AS id, ${src.name} AS name FROM ${src.table} t
            WHERE t.sub_account_id = $1 AND EXISTS (SELECT 1 FROM unnest($2::text[]) n WHERE strpos(to_jsonb(t)::text, n) > 0)
            LIMIT ${USAGE_PER_SOURCE + 1}`,
          [ctx.accountId, needles],
        ));
      } catch (err) {
        if (err?.code !== "42P01" && err?.code !== "42703") log(`[media] used_in ${src.table}: ${err?.message}`);
        continue; // a table this server does not have
      }
      if (rows.length > USAGE_PER_SOURCE) { truncated = true; rows = rows.slice(0, USAGE_PER_SOURCE); }
      for (const r of rows) {
        const key = `${src.collection}/${r.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        places.push({ collection: src.collection, label: src.label, id: String(r.id), name: String(r.name || r.id).slice(0, 120) });
      }
    }
    return { places, truncated };
  }

  /* ---- OAuth (Drive, Canva) ---- */

  async function postForm(url, params, headers = {}) {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", ...headers },
      body: new URLSearchParams(params).toString(),
    });
    const text = await res.text().catch(() => "");
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 200) }; }
    return { ok: res.ok, status: res.status, body };
  }

  const b64url = (buf) => Buffer.from(buf).toString("base64url");
  const challenge = (verifier) => b64url(createHash("sha256").update(verifier).digest());

  async function startOAuth(ctx, provider, returnUrl) {
    const cfg = await config();
    const missing = missingSetup(cfg);
    if (provider === "drive" && !cfg.drive.configured) throw notConfigured("drive", missing.drive);
    if (provider === "canva" && !cfg.canva.configured) throw notConfigured("canva", missing.canva);
    const back = returnUrl ? cleanReturnUrl(returnCfg, returnUrl) : null;
    if (returnUrl && !back) throw bad("That return address is not allowed.");
    const state = b64url(randomBytes(32));
    const verifier = b64url(randomBytes(48));
    await pool.query("DELETE FROM media_oauth_states WHERE expires_at < now()");
    await pool.query(
      `INSERT INTO media_oauth_states (state, provider, user_id, sub_account_id, agency_id, verifier, redirect_uri, return_url, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [state, provider, ctx.uid, ctx.accountId, ctx.agencyId || null, verifier, cfg.redirectUri, back, new Date(now() + STATE_TTL_MS).toISOString()],
    );
    if (provider === "drive") {
      const params = new URLSearchParams({
        response_type: "code", client_id: cfg.drive.clientId, redirect_uri: cfg.redirectUri, scope: P.DRIVE_SCOPES.join(" "), state,
        code_challenge: challenge(verifier), code_challenge_method: "S256",
        access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true",
      });
      return { url: `${GOOGLE.authUrl}?${params}` };
    }
    const params = new URLSearchParams({
      code_challenge: challenge(verifier), code_challenge_method: "s256", scope: P.CANVA_SCOPES.join(" "),
      response_type: "code", client_id: cfg.canva.clientId, state, redirect_uri: cfg.redirectUri,
    });
    return { url: `${P.CANVA_AUTHORIZE}?${params}` };
  }

  /** The provider sent the browser back. -> { returnUrl, provider, label, email }; errors carry returnUrl / provider. */
  async function oauthCallback({ state, code, error, errorDescription }) {
    let returnUrl = null;
    let provider = null;
    try {
      if (!state || typeof state !== "string" || state.length > 200) throw new Error("Missing connection state.");
      const { rows } = await pool.query("DELETE FROM media_oauth_states WHERE state = $1 RETURNING *", [state]); // single use
      const st = rows[0];
      if (!st) throw new Error("This connection link has expired or was already used. Please try again.");
      if (!PROVIDER_LABEL[st.provider]) throw new Error("Invalid connection request.");
      returnUrl = st.return_url;
      provider = st.provider;
      if (now() > new Date(st.expires_at).getTime()) throw new Error("The connection request expired. Please try again.");
      if (error) throw new Error(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error).slice(0, 200));
      if (!code || typeof code !== "string") throw new Error("Missing authorization code.");
      const cfg = await config();
      let tokensOut;
      let email = "";
      let displayName = "";
      if (provider === "drive") {
        const r = await postForm(GOOGLE.tokenUrl, {
          grant_type: "authorization_code", code, redirect_uri: st.redirect_uri, client_id: cfg.drive.clientId,
          client_secret: cfg.drive.clientSecret, code_verifier: st.verifier,
        });
        if (!r.ok || !r.body.access_token) throw new Error(`Google sign-in failed: ${r.body.error_description || r.body.error || `HTTP ${r.status}`}`);
        if (r.body.scope && !/auth\/drive(\.file)?(\s|$)/.test(r.body.scope)) {
          await postForm(GOOGLE.revokeUrl, { token: r.body.refresh_token || r.body.access_token }).catch(() => null);
          throw new Error('Google Drive permission was not granted. Tick "See, edit, create and delete only the specific Google Drive files you use with this app".');
        }
        tokensOut = r.body;
        const info = await fetchImpl(GOOGLE.userInfoUrl, { headers: { Authorization: `Bearer ${r.body.access_token}` } }).then((x) => x.json()).catch(() => ({}));
        email = String(info?.email || "").toLowerCase();
        displayName = String(info?.name || "");
      } else {
        const r = await P.canvaToken({
          clientId: cfg.canva.clientId, clientSecret: cfg.canva.clientSecret, fetchImpl,
          params: { grant_type: "authorization_code", code, code_verifier: st.verifier, redirect_uri: st.redirect_uri },
        });
        if (!r.ok) throw new Error(`Canva sign-in failed: ${r.body.error_description || r.body.message || r.body.error || `HTTP ${r.status}`}`);
        tokensOut = r.body;
        displayName = (await P.canvaProfile({ token: r.body.access_token, fetchImpl })).displayName;
      }
      const id = `${st.user_id}_${st.sub_account_id}_${provider}`;
      const { rows: [existing] } = await pool.query("SELECT * FROM media_connections WHERE id = $1", [id]);
      let refresh = tokensOut.refresh_token || null;
      if (!refresh && existing && existing.email === email) {
        try { refresh = box.open(existing.refresh_token_enc); } catch { refresh = null; }
      }
      if (!refresh) throw new Error(`${PROVIDER_LABEL[provider]} did not return a refresh token. Remove the app from your connected apps and try again.`);
      await pool.query(
        `INSERT INTO media_connections (id, user_id, sub_account_id, agency_id, provider, email, display_name, status, last_error, refresh_token_enc, access_token_enc, access_token_expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected', NULL, $8, $9, $10)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, status = 'connected', last_error = NULL,
           refresh_token_enc = EXCLUDED.refresh_token_enc, access_token_enc = EXCLUDED.access_token_enc, access_token_expires_at = EXCLUDED.access_token_expires_at, updated_at = now()`,
        [id, st.user_id, st.sub_account_id, st.agency_id || null, provider, email, displayName, box.seal(refresh), box.seal(tokensOut.access_token),
          new Date(now() + Math.max(60, Number(tokensOut.expires_in || 3600) - 60) * 1000).toISOString()],
      );
      return { returnUrl, provider, label: PROVIDER_LABEL[provider], email: email || displayName };
    } catch (err) {
      err.returnUrl = returnUrl;
      err.provider = provider;
      throw err;
    }
  }

  async function accessToken(ctx, provider) {
    const cfg = await config();
    const conn = await connectionOf(ctx, provider);
    if (!conn) throw new MediaError("failed-precondition", `Connect ${PROVIDER_LABEL[provider]} first.`);
    const open = (v) => { try { return box.open(v); } catch { return null; } };
    if (conn.access_token_enc && conn.access_token_expires_at && new Date(conn.access_token_expires_at).getTime() > now() + 60000) {
      const t = open(conn.access_token_enc);
      if (t) return { token: t, conn };
    }
    const refresh = open(conn.refresh_token_enc);
    const fail = async (msg) => {
      await pool.query("UPDATE media_connections SET status = 'needs_reauth', last_error = $2, updated_at = now() WHERE id = $1", [conn.id, msg]);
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
    await pool.query(
      `UPDATE media_connections SET access_token_enc = $2, access_token_expires_at = $3, status = 'connected', last_error = NULL,
              refresh_token_enc = coalesce($4, refresh_token_enc), updated_at = now() WHERE id = $1`,
      [conn.id, box.seal(r.body.access_token), new Date(now() + Math.max(60, Number(r.body.expires_in || 3600) - 60) * 1000).toISOString(),
        r.body.refresh_token ? box.seal(r.body.refresh_token) : null], // Canva rotates refresh tokens
    );
    return { token: r.body.access_token, conn };
  }

  async function disconnect(ctx, provider) {
    const cfg = await config();
    const conn = await connectionOf(ctx, provider);
    if (!conn) return { ok: true, alreadyDisconnected: true };
    let refresh = null;
    try { refresh = conn.refresh_token_enc ? box.open(conn.refresh_token_enc) : null; } catch { refresh = null; }
    if (refresh) {
      if (provider === "drive") await postForm(GOOGLE.revokeUrl, { token: refresh }).catch(() => null);
      else await P.canvaRevoke({ clientId: cfg.canva.clientId, clientSecret: cfg.canva.clientSecret, token: refresh, fetchImpl });
    }
    await pool.query("DELETE FROM media_connections WHERE id = $1", [conn.id]);
    return { ok: true };
  }

  /* ---- Google Drive ---- */

  async function driveToken(ctx) {
    const cfg = await config();
    if (!cfg.drive.configured) throw notConfigured("drive", missingSetup(cfg).drive);
    const { token, conn } = await accessToken(ctx, "drive");
    return { accessToken: token, apiKey: cfg.drive.pickerKey, appId: cfg.drive.appId, email: conn.email || "" };
  }

  async function driveImport(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.drive.configured) throw notConfigured("drive", missingSetup(cfg).drive);
    const ids = cleanIds(input.fileIds, "file");
    const { token } = await accessToken(ctx, "drive");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const f = await P.driveFile({ token, id, fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      return writer.save({ name: f.name, contentType: f.contentType, data: f.data, width: f.width, height: f.height, duration: f.duration, source: "drive", extra: { drive_file_id: f.driveId } });
    });
  }

  /* ---- Canva ---- */

  async function canvaDesigns(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.canva.configured) throw notConfigured("canva", missingSetup(cfg).canva);
    const { token } = await accessToken(ctx, "canva");
    return P.canvaDesigns({ token, query: input.query, continuation: input.continuation, fetchImpl });
  }

  async function canvaImport(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.canva.configured) throw notConfigured("canva", missingSetup(cfg).canva);
    const ids = cleanIds(input.designIds, "design");
    const format = P.CANVA_FORMATS[input.format] ? input.format : "png";
    const { token } = await accessToken(ctx, "canva");
    const writer = await openWriter(ctx, input.folder);
    return importEach(ids, async (id) => {
      const d = await P.canvaExport({ token, designId: id, format, fetchImpl, ...(sleep ? { sleep } : {}), maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      return writer.save({ name: d.name, contentType: d.contentType, data: d.data, source: "canva", extra: { canva_design_id: id } });
    });
  }

  /* ---- AI image (OpenAI), metered as ai_image ---- */

  async function aiGenerate(ctx, input = {}) {
    const cfg = await config();
    if (!cfg.ai.configured) throw notConfigured("ai", ["OPENAI_API_KEY"]);
    const prompt = String(input.prompt || "").replace(/\s+/g, " ").trim();
    if (prompt.length < 3) throw bad("Describe the image you want (a few words at least).");
    if (prompt.length > 1000) throw bad("Keep the description under 1,000 characters.");
    const shape = ["square", "landscape", "portrait"].includes(input.shape) ? input.shape : "square";
    const writer = await openWriter(ctx, input.folder);
    const ref = `aiimg:${randomUUID()}`;
    const ticket = billing?.authorizeAiImage ? await billing.authorizeAiImage(ctx.accountId, ref, { model: cfg.ai.model, shape }) : null;
    try {
      const img = await P.openaiImage({ key: cfg.ai.key, model: cfg.ai.model, prompt, shape, fetchImpl, maxBytes: M.SERVER_IMPORT_MAX_BYTES });
      const file = await writer.save({
        name: M.cleanName(prompt, 60, "AI image"),
        contentType: img.contentType,
        data: img.data,
        width: img.width,
        height: img.height,
        source: "ai",
        extra: { ai: { provider: "openai", model: cfg.ai.model, prompt: prompt.slice(0, 1000), revised_prompt: img.revisedPrompt.slice(0, 1000) } },
        tags: ["ai"],
      });
      if (billing?.recordAiImage) await billing.recordAiImage(ctx.accountId, ref);
      return { file, charged: Boolean(ticket) };
    } catch (err) {
      if (billing?.releaseAiImage) await billing.releaseAiImage(ctx.accountId, ref);
      throw err;
    }
  }

  /* ---- platform apps ---- */

  async function platformApps() {
    return adminView(await loadPlatformDoc(pool), { env, redirectUri: mediaLibraryConfig(env).redirectUri, tokenKey: box.configured });
  }

  async function savePlatformApps(input, uid) {
    const existing = await loadPlatformDoc(pool);
    const patch = buildPlatformPatch(input, existing, { seal: (v) => box.seal(v), hasTokenKey: box.configured, uid, now: iso() });
    await pool.query(
      `INSERT INTO app_platform_secrets (parent_id, id, sub_account_id, doc) VALUES ('', $1, NULL, $2::jsonb)
       ON CONFLICT (parent_id, id) DO UPDATE SET doc = app_platform_secrets.doc || EXCLUDED.doc, updated_at = now()`,
      [PLATFORM_ID, JSON.stringify(patch)],
    );
    return platformApps();
  }

  return {
    status, usage, stockSearch, stockImport, importUrl, downloadLink, usedIn, startOAuth, oauthCallback, disconnect,
    driveToken, driveImport, canvaDesigns, canvaImport, aiGenerate, platformApps, savePlatformApps, config,
    _openWriter: openWriter, _accessToken: accessToken,
  };
}

/* ---- routes --------------------------------------------------------------------------------------------------- */

const STATUS = { "invalid-argument": 400, "not-found": 404, "failed-precondition": 412, "permission-denied": 403, "resource-exhausted": 429, "deadline-exceeded": 504, unavailable: 503, unauthenticated: 409, "already-exists": 409 };

function toHttp(HttpError, err, log) {
  if (err instanceof MediaError || err?.name === "BillingError") return new HttpError(STATUS[err.code] || 409, err.code || "failed-precondition", err.message);
  if (err?.statusCode) return err;
  log(`[media] failed: ${err?.stack || err?.message || err}`);
  return new HttpError(500, "internal", "Something went wrong in Media Storage. Try again in a moment.");
}

/** The plan's storage limit for a sub-account (billing limits.media_storage_gb), kept a minute. */
export function planLimitBytes(pool) {
  const cache = new Map();
  return async (accountId) => {
    const hitC = cache.get(accountId);
    if (hitC && hitC.until > Date.now()) return hitC.value;
    let value = null;
    const { rows } = await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
    if (rows[0]?.agency_id) {
      const access = await getAccess(pool, { agencyId: rows[0].agency_id, accountId });
      const gb = Number(access?.limits?.media_storage_gb);
      value = gb > 0 ? Math.round(gb * 1024 * 1024 * 1024) : null;
    }
    cache.set(accountId, { value, until: Date.now() + 60000 });
    return value;
  };
}

/** Writes need the Media Storage module in the plan and an account that is not paused / restricted (hooks.checkModule). */
export function mediaModuleCheck(pool) {
  return async (accountId) => {
    const { rows } = await pool.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
    if (!rows[0]?.agency_id) return;
    let access;
    try {
      access = await getAccess(pool, { agencyId: rows[0].agency_id, accountId });
    } catch (err) {
      console.warn(`[media] plan check skipped: ${err?.message}`);
      return;
    }
    if (access.state === "setup_required" || access.state === "restricted" || access.account_paused) {
      throw new MediaError("failed-precondition", "This account's subscription is inactive. Reactivate it in Settings → Billing to continue.");
    }
    if (access.modules && access.modules.media_storage === false) throw new MediaError("permission-denied", moduleGateMessage(access, "media_storage", "Media Storage"));
  };
}

/**
 * The service as the API uses it. opts (config.mediaLibrary in tests): { env, fetchImpl, publicFetch, billing,
 * limitBytes, sleep, log }.
 */
export function mediaLibraryFor(pool, files, opts = {}) {
  const env = opts.env || process.env;
  return createMediaLibrary({
    pool, files, env, log: opts.log || ((m) => console.warn(m)), sleep: opts.sleep,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.publicFetch ? { publicFetch: opts.publicFetch } : {}),
    billing: opts.billing !== undefined ? opts.billing : billingHooksFor(pool, env),
    limitBytes: opts.limitBytes || planLimitBytes(pool),
  });
}

/**
 * POST /v1/callables/mediaLibrary and GET /v1/accounts/:a/media/status (inside the signed-in /v1 scope).
 * svc = mediaLibraryFor(...); checkModule(accountId) throws when the plan has no Media Storage (default: billing).
 */
export function mediaLibraryRoutes(api, { pool, guard, HttpError, svc, checkModule, log = (m) => console.warn(m) }) {
  const moduleCheck = checkModule || mediaModuleCheck(pool);
  const who = (ctx) => String(ctx.profile?.display_name || ctx.profile?.full_name || ctx.profile?.name || ctx.token?.email || "").slice(0, 120) || null;

  // what is set up (env + Platform Settings), the caller's Drive / Canva connections, the plan's storage limit
  api.get("/accounts/:accountId/media/status", async (req) => {
    const g = await guard(req, req.params.accountId, VIEW);
    try {
      return await svc.status({ accountId: g.accountId, uid: g.uid });
    } catch (err) {
      throw toHttp(HttpError, err, log);
    }
  });

  api.post("/callables/mediaLibrary", async (req) => {
    const data = req.body && typeof req.body === "object" ? req.body : {};
    const action = String(data.action || "");
    if (PLATFORM_ACTIONS.has(action)) {
      let caller;
      try { caller = await activeCaller(pool, req); } catch (err) {
        if (err?.code && !err.statusCode) throw new HttpError(err.code === "unauthenticated" ? 401 : 403, err.code, err.message);
        throw err;
      }
      if (!isPlatformAdmin(caller.profile)) throw new HttpError(403, "permission-denied", "This action requires a platform admin.");
      if (action === "platform_apps") return svc.platformApps();
      let view;
      try { view = await svc.savePlatformApps(data, caller.uid); } catch (err) { throw new HttpError(400, "invalid-argument", err.message); }
      const what = data.app === "remove" ? `Removed the Media Storage ${String(data.target || "")} app` : `Saved the Media Storage ${String(data.app || "")} app settings`;
      await writeAudit(pool, { agencyId: "platform", actor: caller, action: "platform.media_app_saved", summary: what });
      return view;
    }
    if (!WRITE_ACTIONS[action] && !READ_ACTIONS.has(action) && !OWN_CONNECTION_ACTIONS.has(action)) {
      throw new HttpError(400, "invalid-argument", action === "replace" ? "Replace a file through POST /v1/accounts/:accountId/media/files/:id/replace." : `Unknown Media Storage action "${action}".`);
    }
    const accountId = String(data.accountId || "");
    if (!isId(accountId) || accountId === "validate" || /^agency_default/.test(accountId)) throw new HttpError(400, "invalid-argument", "Open a sub-account's Media Storage first.");
    const g = await guard(req, accountId, WRITE_ACTIONS[action] ? { module: "general", action: WRITE_ACTIONS[action] } : VIEW);
    if (!g.subAccount) throw new HttpError(404, "not-found", "Sub-account not found.");
    const ctx = { accountId: g.accountId, agencyId: g.subAccount?.agency_id || null, uid: g.uid, userName: who(g), actor: g.actor };
    try {
      if (WRITE_ACTIONS[action]) await moduleCheck(ctx.accountId);
      if (RATE[action] && !(await hit(pool, RATE[action][0], ctx.accountId, RATE[action][1])).ok) {
        throw new MediaError("resource-exhausted", "Too many requests. Please wait a minute and try again.");
      }
      switch (action) {
        case "status": return await svc.status(ctx);
        case "usage": return await svc.usage(ctx);
        case "stock_search": return await svc.stockSearch(ctx, data);
        case "stock_import": return await svc.stockImport(ctx, data);
        case "import_url": return await svc.importUrl(ctx, data);
        case "download_link": return await svc.downloadLink(ctx, data);
        case "used_in": return await svc.usedIn(ctx, data);
        case "ai_generate": return await svc.aiGenerate(ctx, data);
        case "drive_start": return await svc.startOAuth(ctx, "drive", data.returnUrl);
        case "canva_start": return await svc.startOAuth(ctx, "canva", data.returnUrl);
        case "drive_token": return await svc.driveToken(ctx);
        case "drive_import": return await svc.driveImport(ctx, data);
        case "drive_disconnect": return await svc.disconnect(ctx, "drive");
        case "canva_designs": return await svc.canvaDesigns(ctx, data);
        case "canva_import": return await svc.canvaImport(ctx, data);
        case "canva_disconnect": return await svc.disconnect(ctx, "canva");
        default: throw new HttpError(400, "invalid-argument", "Unknown action.");
      }
    } catch (err) {
      throw toHttp(HttpError, err, log);
    }
  });
}

const escapeHtml = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const jsonForScript = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

/** The popup page after consent (api.js callbackPage): tells the Media Storage page (postMessage) and closes. */
export function callbackPage(reply, { returnUrl, ok, provider, label, email, error }) {
  const payload = { type: ok ? "MEDIA_OAUTH_SUCCESS" : "MEDIA_OAUTH_ERROR", provider: provider || "", email: email || "", error: error || null };
  let back = "";
  if (returnUrl) {
    try {
      const u = new URL(returnUrl);
      u.searchParams.set(ok ? "media_connected" : "media_error", ok ? provider || "" : String(error || "Connection failed").slice(0, 200));
      back = u.toString();
    } catch { /* no way back */ }
  }
  const nonce = randomBytes(16).toString("base64");
  const target = back ? new URL(back).origin : "*";
  return reply.code(ok || back ? 200 : 400)
    .header("content-type", "text/html; charset=utf-8").header("cache-control", "no-store")
    .header("content-security-policy", `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'none'`)
    .send(`<!doctype html>
<html><head><meta charset="utf-8"><title>${ok ? `${escapeHtml(label)} connected` : "Connection error"}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#f8fafc;color:#1e293b;text-align:center}.card{background:#fff;padding:32px;border-radius:16px;box-shadow:0 4px 6px -1px rgba(0,0,0,.1);max-width:420px}</style>
</head><body><div class="card"><h3>${ok ? `${escapeHtml(label)} connected` : "Connection error"}</h3>
<p>${ok ? "You can close this window." : escapeHtml(error || "Connection failed")}</p></div>
<script nonce="${nonce}">
try {
  if (window.opener && window.opener !== window) { window.opener.postMessage(${jsonForScript(payload)}, ${jsonForScript(target)}); setTimeout(function () { window.close(); }, 600); }
  else if (${jsonForScript(back)}) { window.location.replace(${jsonForScript(back)}); }
} catch (e) { if (${jsonForScript(back)}) window.location.replace(${jsonForScript(back)}); }
</script></body></html>`);
}

/** GET /hooks/media/callback (public, root app). svc = mediaLibraryFor(...). */
export function mediaLibraryCallbackRoutes(app, { svc, log = (m) => console.warn(m) }) {
  app.get("/hooks/media/callback", async (req, reply) => {
    const q = req.query || {};
    try {
      const out = await svc.oauthCallback({ state: q.state, code: q.code, error: q.error, errorDescription: q.error_description });
      return callbackPage(reply, { returnUrl: out.returnUrl, ok: true, provider: out.provider, label: out.label, email: out.email });
    } catch (err) {
      log(`[media] OAuth callback failed: ${err?.message}`);
      return callbackPage(reply, { returnUrl: err?.returnUrl || null, ok: false, provider: err?.provider, error: err?.message || "Connection failed" });
    }
  });
}
