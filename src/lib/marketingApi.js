/**
 * The VPS API for Media Storage, bulk email and email campaigns (server/src/files, server/src/email), used only for
 * sub-accounts the flag moves (marketingApiModel.marketingBackendFor). Same Firebase sign-in as the other modules;
 * uploads send the file itself as the request body (XMLHttpRequest, for the progress bar).
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { pgRequest as request, subscribeAccount } from "@/lib/contactsApi";
import { MEDIA_ENTITY_TYPES, bulkEmailBody, campaignWriteBody, dispatchResult, marketingBackendFor, uploadQuery } from "@/lib/marketingApiModel";
import { backendEnv } from "./backendEnv.js";

// One backend switch for every module (src/lib/backendEnv.js): the runtime list served by the API.
const env = backendEnv;
const BASE = env.VITE_CRM_API_URL || "";
export const usesPgMarketing = (accountId) => marketingBackendFor(accountId, env) === "postgres";

const enc = encodeURIComponent;
const acc = (accountId) => `/v1/accounts/${enc(accountId)}`;

/** Media rows read from the VPS: id -> sub-account (the screens rename / move by id alone). */
const pgOwners = new Map();
const remember = (docs = []) => { for (const d of docs) if (d?.id) pgOwners.set(d.id, d.sub_account_id); return docs; };
export const pgOwnerOf = (id) => pgOwners.get(id) || null;

/* ---- file session: private files in <img> / <video> tags (they cannot send a Bearer token) ---- */

let sessionUntil = 0;
export async function ensureFilesSession() {
  if (!BASE || Date.now() < sessionUntil) return;
  const user = auth.currentUser;
  if (!user) return;
  const res = await fetch(apiUrl(BASE, "/v1/files/session"), { method: "POST", credentials: "include", headers: { authorization: `Bearer ${await user.getIdToken()}`, "content-type": "application/json" }, body: "{}" });
  if (res.ok) sessionUntil = Date.now() + 50 * 60 * 1000;
}

/* ---- Media Storage ---- */

export async function pgMediaLibrary(accountId) {
  const r = await request("GET", `${acc(accountId)}/media`);
  return { files: remember(r.files || []), folders: remember(r.folders || []), usedBytes: r.usedBytes || 0 };
}
export const pgMediaStatus = (accountId) => request("GET", `${acc(accountId)}/media/status`);
export const pgCreateFolder = async (accountId, name, parent) => remember([(await request("POST", `${acc(accountId)}/media/folders`, { body: { name, parent } })).folder])[0];
export const pgUpdateFolder = async (id, body) => (await request("PATCH", `${acc(pgOwnerOf(id))}/media/folders/${enc(id)}`, { body })).folder;
export const pgDeleteFolder = (id) => request("DELETE", `${acc(pgOwnerOf(id))}/media/folders/${enc(id)}`);
export const pgUpdateFile = async (id, body) => (await request("PATCH", `${acc(pgOwnerOf(id))}/media/files/${enc(id)}`, { body })).file;
export const pgDeleteFile = (file) => request("DELETE", `${acc(file.sub_account_id || pgOwnerOf(file.id))}/media/files/${enc(file.id)}`);
export const pgDownloadLink = (accountId, fileId) => request("GET", `${acc(accountId)}/media/files/${enc(fileId)}/download`);

/** POSTs a Blob as the body. -> the JSON answer. onProgress(0..100). */
async function sendBlob(path, query, blob, contentType, onProgress) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  const token = await user.getIdToken();
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", apiUrl(BASE, path, query));
    xhr.setRequestHeader("authorization", `Bearer ${token}`);
    xhr.setRequestHeader("content-type", contentType || "application/octet-stream");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100)); };
    xhr.onerror = () => reject(new Error("Upload failed (network)."));
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch { data = {}; }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(apiError(xhr.status, data));
    };
    xhr.send(blob);
  });
}

export async function pgUploadMediaFile({ accountId, file, folder, name, contentType, dims = {}, posterBlob = null, onProgress, source }) {
  const r = await sendBlob(`${acc(accountId)}/media/files`, uploadQuery({ folder, name, ...dims, source }), file, contentType, onProgress);
  let doc = r.file;
  if (posterBlob) doc = (await sendBlob(`${acc(accountId)}/media/files/${enc(doc.id)}/poster`, {}, posterBlob, "image/jpeg").catch(() => ({ file: doc }))).file;
  return remember([doc])[0];
}

export async function pgReplaceMediaFile({ accountId, target, file, contentType, dims = {}, onProgress }) {
  const r = await sendBlob(`${acc(accountId)}/media/files/${enc(target.id)}/replace`, uploadQuery({ name: file.name, ...dims }), file, contentType, onProgress);
  return r.file;
}

/**
 * A file outside Media Storage (conversation attachment, contact document, logo, staff photo, site image): area as the
 * API names it (server/src/files/routes.js AREAS). A Blob without a name / type takes them from `opts`.
 * -> { path, name, content_type, size, url, signed_url? }
 */
export const pgUploadFile = (accountId, area, file, onProgress, { name, contentType } = {}) =>
  sendBlob(`${acc(accountId)}/uploads`, { area, name: name || file.name || "file" }, file, contentType || file.type, onProgress);

/** The caller's own profile photo: POST /v1/me/uploads (users/<uid>/..., a public link; server/src/files/routes.js). */
export const pgUploadOwnFile = (file, { name, contentType } = {}) => sendBlob("/v1/me/uploads", { name: name || file.name || "avatar.jpg" }, file, contentType || file.type);

/** Storage usage of a sub-account / an agency from the VPS file store (server/src/files/usage.js). */
export const pgStorageUsage = (accountId) => request("GET", `${acc(accountId)}/storage-usage`);
export const pgAgencyStorageUsage = (agencyId) => request("GET", `/v1/agencies/${enc(agencyId)}/storage-usage`);

/** The library, live: read now and again on every media change of the sub-account. -> unsubscribe */
export function pgWatchMedia(accountId, onData, onError) {
  let alive = true;
  let timer = null;
  const run = () => pgMediaLibrary(accountId).then((v) => alive && onData(v)).catch((err) => alive && onError?.(err));
  ensureFilesSession().catch(() => {});
  run();
  const off = subscribeAccount(accountId, (ev) => {
    if (ev.type !== "resync" && !MEDIA_ENTITY_TYPES.includes(ev.entity_type)) return;
    clearTimeout(timer);
    timer = setTimeout(run, 250);
  });
  return () => { alive = false; clearTimeout(timer); off(); };
}

/* ---- campaigns and email templates ---- */

export const pgListCampaigns = async (accountId) => (await request("GET", `${acc(accountId)}/campaigns`)).campaigns || [];
export const pgCreateCampaign = async (accountId, fields) => (await request("POST", `${acc(accountId)}/campaigns`, { body: campaignWriteBody(fields) })).campaign;
export const pgUpdateCampaign = async (accountId, id, fields) => (await request("PATCH", `${acc(accountId)}/campaigns/${enc(id)}`, { body: campaignWriteBody(fields) })).campaign;
export const pgDeleteCampaign = (accountId, id) => request("DELETE", `${acc(accountId)}/campaigns/${enc(id)}`);
export const pgDispatchCampaign = async (accountId, id) => dispatchResult(await request("POST", `${acc(accountId)}/campaigns/${enc(id)}/send`, { body: {} }));
export const pgPauseCampaign = (accountId, id) => request("POST", `${acc(accountId)}/campaigns/${enc(id)}/pause`, { body: {} });
export const pgSendCampaignTest = (accountId, id) => request("POST", `${acc(accountId)}/campaigns/${enc(id)}/test`, { body: {} });
export const pgCampaignAudience = (accountId, id) => request("GET", `${acc(accountId)}/campaigns/${enc(id)}/audience`);
export const pgCampaignStats = (accountId, id) => request("GET", `${acc(accountId)}/campaigns/${enc(id)}/stats`);

export const pgListEmailTemplates = async (accountId) => (await request("GET", `${acc(accountId)}/email-templates`)).templates || [];
export const pgCreateEmailTemplate = async (accountId, body) => (await request("POST", `${acc(accountId)}/email-templates`, { body })).template;
export const pgUpdateEmailTemplate = async (accountId, id, body) => (await request("PATCH", `${acc(accountId)}/email-templates/${enc(id)}`, { body })).template;
export const pgDeleteEmailTemplate = (accountId, id) => request("DELETE", `${acc(accountId)}/email-templates/${enc(id)}`);
export const pgSendTemplateTest = (accountId, id) => request("POST", `${acc(accountId)}/email-templates/${enc(id)}/test`, { body: {} });

/* ---- bulk email ---- */

export const pgStartBulkEmail = (payload) => request("POST", `${acc(payload.accountId)}/email/bulk`, { body: bulkEmailBody(payload) });
export const pgSendBulkTestEmail = (payload) => request("POST", `${acc(payload.accountId)}/email/bulk/test`, { body: bulkEmailBody(payload) });
export const pgControlBulkEmail = (accountId, id, op, extra = {}) => request("POST", `${acc(accountId)}/email/bulk/${enc(id)}/control`, { body: { op, ...extra } });
export const pgEmailStatus = (accountId) => request("GET", `${acc(accountId)}/email/status`);
