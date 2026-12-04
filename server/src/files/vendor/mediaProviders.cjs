/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/media/providers.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * The outside services Media Storage talks to. Each takes `fetchImpl` (global fetch in production, a fake in
 * functions/test/media-library.test.js) and returns plain data; errors are MediaError with a message for people.
 *
 *   pexels   stock photo search + one photo's details (the browser never sees the API key: mediaLibrary proxies it)
 *   openai   one image from a prompt (Images API)
 *   drive    Google Drive file metadata + download / export (OAuth token of the person who connected Drive)
 *   canva    Canva Connect: list designs, export one, OAuth token exchange / refresh / revoke
 */
const { MediaError, fetchTrusted, readCapped } = require("./mediaRemote.cjs") /* VPS: was ./remote */;

const PEXELS_API = "https://api.pexels.com/v1";
const PEXELS_HOSTS = ["images.pexels.com"];
const OPENAI_IMAGES = "https://api.openai.com/v1/images/generations";
const OPENAI_FILE_HOSTS = ["blob.core.windows.net", "openai.com"];
const DRIVE_API = "https://www.googleapis.com/drive/v3/files";
const CANVA_API = "https://api.canva.com/rest/v1";
const CANVA_AUTHORIZE = "https://www.canva.com/api/oauth/authorize";
const CANVA_FILE_HOSTS = ["canva.com"];
const CANVA_SCOPES = ["design:meta:read", "design:content:read", "profile:read"];
const DRIVE_SCOPES = ["openid", "email", "profile", "https://www.googleapis.com/auth/drive.file"];

async function jsonOf(res) {
  const text = await res.text().catch(() => "");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { raw: text.slice(0, 300) };
  }
}

const apiMessage = (body, fallback) => {
  const e = body?.error;
  if (typeof e === "string") return body.error_description || body.message || e;
  return e?.message || body?.message || body?.error_description || fallback;
};

// ------------------------------------------------------------------------------------------------ pexels --

function normalizePexelsPhoto(p) {
  if (!p || p.id === undefined || p.id === null) return null;
  const src = p.src || {};
  return {
    id: String(p.id),
    width: Number(p.width) || 0,
    height: Number(p.height) || 0,
    alt: String(p.alt || "").slice(0, 300),
    author: String(p.photographer || "").slice(0, 120),
    author_url: String(p.photographer_url || ""),
    source_url: String(p.url || ""),
    color: String(p.avg_color || ""),
    thumb: String(src.medium || src.small || src.tiny || ""),
    preview: String(src.large || src.large2x || src.medium || ""),
    download: String(src.original || src.large2x || src.large || ""),
  };
}

async function pexelsSearch({ key, query, page = 1, perPage = 30, orientation = "", fetchImpl = fetch }) {
  const q = String(query || "").trim().slice(0, 100);
  const params = new URLSearchParams({ per_page: String(Math.min(Math.max(Number(perPage) || 30, 1), 80)), page: String(Math.min(Math.max(Number(page) || 1, 1), 200)) });
  if (q) params.set("query", q);
  if (["landscape", "portrait", "square"].includes(orientation)) params.set("orientation", orientation);
  const url = `${PEXELS_API}/${q ? "search" : "curated"}?${params}`;
  const res = await fetchImpl(url, { headers: { Authorization: key, Accept: "application/json" } });
  const body = await jsonOf(res);
  if (res.status === 401 || res.status === 403) throw new MediaError("failed-precondition", "The Pexels API key was refused. Check PEXELS_API_KEY.");
  if (res.status === 429) throw new MediaError("resource-exhausted", "The stock photo service is busy (Pexels rate limit). Try again in a minute.");
  if (!res.ok) throw new MediaError("unavailable", `Stock search failed: ${apiMessage(body, `HTTP ${res.status}`)}`);
  const items = (Array.isArray(body.photos) ? body.photos : []).map(normalizePexelsPhoto).filter(Boolean);
  return { items, page: Number(body.page) || 1, total: Number(body.total_results) || items.length, hasMore: Boolean(body.next_page) };
}

async function pexelsPhoto({ key, id, fetchImpl = fetch }) {
  if (!/^\d{1,15}$/.test(String(id || ""))) throw new MediaError("invalid-argument", "Unknown stock photo.");
  const res = await fetchImpl(`${PEXELS_API}/photos/${id}`, { headers: { Authorization: key, Accept: "application/json" } });
  const body = await jsonOf(res);
  if (res.status === 404) throw new MediaError("not-found", "That stock photo is no longer available.");
  if (!res.ok) throw new MediaError("unavailable", `Stock photo lookup failed: ${apiMessage(body, `HTTP ${res.status}`)}`);
  const photo = normalizePexelsPhoto(body);
  if (!photo?.download) throw new MediaError("unavailable", "The stock photo has no downloadable file.");
  return photo;
}

const downloadPexels = (url, { fetchImpl, maxBytes }) => fetchTrusted(url, { fetchImpl, allowHosts: PEXELS_HOSTS, maxBytes });

// ------------------------------------------------------------------------------------------------ openai --

const AI_SIZES = {
  square: { gpt: "1024x1024", dalle: "1024x1024" },
  landscape: { gpt: "1536x1024", dalle: "1792x1024" },
  portrait: { gpt: "1024x1536", dalle: "1024x1792" },
};

function aiSize(model, shape) {
  const s = AI_SIZES[shape] || AI_SIZES.square;
  return String(model).startsWith("dall-e") ? s.dalle : s.gpt;
}

/** -> { data: Buffer, contentType, width, height, revisedPrompt } */
async function openaiImage({ key, model, prompt, shape = "square", fetchImpl = fetch, maxBytes }) {
  const size = aiSize(model, shape);
  const payload = { model, prompt, n: 1, size };
  if (String(model).startsWith("dall-e")) payload.response_format = "b64_json";
  const res = await fetchImpl(OPENAI_IMAGES, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await jsonOf(res);
  if (res.status === 401) throw new MediaError("failed-precondition", "The OpenAI API key was refused. Check OPENAI_API_KEY.");
  if (res.status === 429) throw new MediaError("resource-exhausted", "The image service is busy right now. Try again in a minute.");
  if (res.status === 400) throw new MediaError("invalid-argument", `The image could not be made: ${apiMessage(body, "the prompt was refused")}`);
  if (!res.ok) throw new MediaError("unavailable", `Image generation failed: ${apiMessage(body, `HTTP ${res.status}`)}`);
  const item = Array.isArray(body.data) ? body.data[0] : null;
  let data = null;
  if (item?.b64_json) data = Buffer.from(String(item.b64_json), "base64");
  else if (item?.url) data = (await fetchTrusted(item.url, { fetchImpl, allowHosts: OPENAI_FILE_HOSTS, maxBytes })).body;
  if (!data || !data.length) throw new MediaError("unavailable", "The image service returned no image.");
  if (data.length > maxBytes) throw new MediaError("unavailable", "The generated image is too large to store.");
  const [w, h] = size.split("x").map(Number);
  const isPng = data.length > 4 && data.readUInt32BE(0) === 0x89504e47;
  return { data, contentType: isPng ? "image/png" : "image/jpeg", width: w, height: h, revisedPrompt: String(item.revised_prompt || "") };
}

// ------------------------------------------------------------------------------------------------- drive --

/** Google-native files have no bytes of their own: they are exported. */
const DRIVE_EXPORTS = {
  "application/vnd.google-apps.document": { mime: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.presentation": { mime: "application/pdf", ext: "pdf" },
  "application/vnd.google-apps.spreadsheet": { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" },
  "application/vnd.google-apps.drawing": { mime: "image/png", ext: "png" },
};

async function driveFile({ token, id, fetchImpl = fetch, maxBytes }) {
  if (!/^[\w-]{10,200}$/.test(String(id || ""))) throw new MediaError("invalid-argument", "Unknown Google Drive file.");
  const fields = "id,name,mimeType,size,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)";
  const auth = { Authorization: `Bearer ${token}` };
  const metaRes = await fetchImpl(`${DRIVE_API}/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`, { headers: { ...auth, Accept: "application/json" } });
  const meta = await jsonOf(metaRes);
  if (metaRes.status === 401) throw new MediaError("unauthenticated", "Google Drive needs to be connected again.");
  if (metaRes.status === 404 || metaRes.status === 403) throw new MediaError("not-found", "Inasuitcase can only open the files you choose in the Google Drive picker.");
  if (!metaRes.ok) throw new MediaError("unavailable", `Google Drive: ${apiMessage(meta, `HTTP ${metaRes.status}`)}`);
  if (String(meta.mimeType || "") === "application/vnd.google-apps.folder") throw new MediaError("invalid-argument", `"${meta.name}" is a folder. Open it in the picker and choose the files inside.`);
  const exp = DRIVE_EXPORTS[meta.mimeType];
  if (!exp && String(meta.mimeType || "").startsWith("application/vnd.google-apps.")) {
    throw new MediaError("invalid-argument", `"${meta.name}" is a Google ${String(meta.mimeType).split(".").pop()} and can't be imported as a file.`);
  }
  if (!exp && Number(meta.size) > maxBytes) throw new MediaError("invalid-argument", `"${meta.name}" is larger than ${Math.round(maxBytes / (1024 * 1024))} MB. Download it from Drive and upload it instead.`);
  const url = exp
    ? `${DRIVE_API}/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(exp.mime)}`
    : `${DRIVE_API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const dl = await fetchImpl(url, { headers: auth });
  if (!dl.ok) {
    const b = await jsonOf(dl);
    throw new MediaError("unavailable", `Google Drive could not send "${meta.name}": ${apiMessage(b, `HTTP ${dl.status}`)}`);
  }
  const data = await readCapped(dl, maxBytes);
  const name = exp && !String(meta.name || "").toLowerCase().endsWith(`.${exp.ext}`) ? `${meta.name}.${exp.ext}` : meta.name;
  const img = meta.imageMediaMetadata || {};
  const vid = meta.videoMediaMetadata || {};
  return {
    name: String(name || "Drive file"),
    contentType: exp ? exp.mime : String(meta.mimeType || dl.headers?.get?.("content-type") || ""),
    data,
    width: Number(img.width || vid.width) || undefined,
    height: Number(img.height || vid.height) || undefined,
    duration: vid.durationMillis ? Math.round(Number(vid.durationMillis) / 1000) : undefined,
    driveId: String(meta.id || id),
  };
}

// ------------------------------------------------------------------------------------------------- canva --

const basicAuth = (id, secret) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;

async function canvaToken({ clientId, clientSecret, params, fetchImpl = fetch }) {
  const res = await fetchImpl(`${CANVA_API}/oauth/token`, {
    method: "POST",
    headers: { Authorization: basicAuth(clientId, clientSecret), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const body = await jsonOf(res);
  return { ok: res.ok && Boolean(body.access_token), status: res.status, body };
}

async function canvaRevoke({ clientId, clientSecret, token, fetchImpl = fetch }) {
  if (!token) return;
  try {
    await fetchImpl(`${CANVA_API}/oauth/revoke`, {
      method: "POST",
      headers: { Authorization: basicAuth(clientId, clientSecret), "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
    });
  } catch (err) {
    console.warn("[media] Canva token revoke failed (continuing):", err?.message);
  }
}

async function canvaGet(token, path, fetchImpl) {
  const res = await fetchImpl(`${CANVA_API}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const body = await jsonOf(res);
  if (res.status === 401) throw new MediaError("unauthenticated", "Canva needs to be connected again.");
  if (res.status === 429) throw new MediaError("resource-exhausted", "Canva is busy right now. Try again in a minute.");
  if (!res.ok) throw new MediaError("unavailable", `Canva: ${apiMessage(body, `HTTP ${res.status}`)}`);
  return body;
}

async function canvaProfile({ token, fetchImpl = fetch }) {
  try {
    const body = await canvaGet(token, "/users/me/profile", fetchImpl);
    return { displayName: String(body?.profile?.display_name || "") };
  } catch {
    return { displayName: "" };
  }
}

async function canvaDesigns({ token, query = "", continuation = "", fetchImpl = fetch }) {
  const params = new URLSearchParams({ ownership: "any", sort_by: "modified_descending" });
  if (String(query || "").trim()) params.set("query", String(query).trim().slice(0, 255));
  if (continuation) params.set("continuation", String(continuation).slice(0, 2000));
  const body = await canvaGet(token, `/designs?${params}`, fetchImpl);
  const items = (Array.isArray(body.items) ? body.items : []).map((d) => ({
    id: String(d.id || ""),
    title: String(d.title || "Untitled design"),
    thumb: String(d.thumbnail?.url || ""),
    width: Number(d.thumbnail?.width) || 0,
    height: Number(d.thumbnail?.height) || 0,
    pages: Number(d.page_count) || 1,
    updated_at: d.updated_at ? new Date(Number(d.updated_at) * 1000).toISOString() : null,
  })).filter((d) => d.id);
  return { items, continuation: body.continuation || null };
}

const CANVA_FORMATS = { png: "image/png", jpg: "image/jpeg", pdf: "application/pdf" };

/** Exports one design and downloads the first page / the PDF. -> { name, contentType, data, width?, height? } */
async function canvaExport({ token, designId, format = "png", fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), maxBytes, maxWaitMs = 60000 }) {
  if (!/^[\w-]{4,100}$/.test(String(designId || ""))) throw new MediaError("invalid-argument", "Unknown Canva design.");
  const type = CANVA_FORMATS[format] ? format : "png";
  const meta = await canvaGet(token, `/designs/${encodeURIComponent(designId)}`, fetchImpl).catch(() => ({}));
  const title = String(meta?.design?.title || "Canva design");
  const start = await fetchImpl(`${CANVA_API}/exports`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ design_id: designId, format: { type } }),
  });
  const startBody = await jsonOf(start);
  if (start.status === 401) throw new MediaError("unauthenticated", "Canva needs to be connected again.");
  if (!start.ok || !startBody?.job?.id) throw new MediaError("unavailable", `Canva could not export "${title}": ${apiMessage(startBody, `HTTP ${start.status}`)}`);
  let job = startBody.job;
  const deadline = Date.now() + maxWaitMs;
  while (job.status === "in_progress" && Date.now() < deadline) {
    await sleep(1500);
    job = (await canvaGet(token, `/exports/${encodeURIComponent(job.id)}`, fetchImpl)).job || {};
  }
  if (job.status !== "success") {
    throw new MediaError("unavailable", job.status === "failed" ? `Canva could not export "${title}": ${job.error?.message || "export failed"}` : `Canva is still exporting "${title}". Try again in a minute.`);
  }
  const url = Array.isArray(job.urls) ? job.urls[0] : null;
  if (!url) throw new MediaError("unavailable", `Canva returned no file for "${title}".`);
  const dl = await fetchTrusted(url, { fetchImpl, allowHosts: CANVA_FILE_HOSTS, maxBytes });
  return { name: `${title}.${type}`, contentType: CANVA_FORMATS[type], data: dl.body, pages: Array.isArray(job.urls) ? job.urls.length : 1 };
}

module.exports = {
  PEXELS_HOSTS, CANVA_AUTHORIZE, CANVA_SCOPES, DRIVE_SCOPES, CANVA_FORMATS, DRIVE_EXPORTS,
  normalizePexelsPhoto, pexelsSearch, pexelsPhoto, downloadPexels, aiSize, openaiImage, driveFile,
  canvaToken, canvaRevoke, canvaProfile, canvaDesigns, canvaExport,
};
