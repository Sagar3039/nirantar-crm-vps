/**
 * HTTP client of AI assist on the VPS (docs/vps/AI_ASSIST.md; pure helpers in src/lib/aiAssistModel.js). Signed in with
 * the Firebase ID token like every VPS call. Text actions stream (server-sent events over a POST, read from the
 * fetch body) so the text appears as it is written.
 */
import { auth } from "@/lib/firebase";
import { apiError, apiUrl } from "@/lib/contactsApiModel";
import { parseSse } from "@/lib/aiAssistModel";

const env = import.meta.env || {};
const base = () => env.VITE_CRM_API_URL || "";

async function headers(json = true) {
  const user = auth.currentUser;
  if (!user) throw apiError(401, { error: { message: "You must be signed in." } });
  return { authorization: `Bearer ${await user.getIdToken()}`, ...(json ? { "content-type": "application/json" } : {}) };
}

async function request(method, path, body) {
  const res = await fetch(apiUrl(base(), path), { method, headers: await headers(body !== undefined), ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

/* ---- status (cached per sub-account for a minute; one request at a time) ------------------------------------- */

const statusCache = new Map();
const listeners = new Set();

export function getAiStatus(accountId, { force = false } = {}) {
  const hit = statusCache.get(accountId);
  if (!force && hit && (hit.promise || Date.now() - hit.at < 60000)) return hit.promise || Promise.resolve(hit.value);
  const promise = request("GET", `/v1/accounts/${encodeURIComponent(accountId)}/ai-assist`)
    .then((value) => { statusCache.set(accountId, { value, at: Date.now() }); listeners.forEach((fn) => fn(accountId, value)); return value; })
    .catch((err) => { statusCache.delete(accountId); throw err; });
  statusCache.set(accountId, { ...(hit || {}), promise });
  return promise;
}
export const cachedAiStatus = (accountId) => statusCache.get(accountId)?.value || null;
export function onAiStatus(fn) { listeners.add(fn); return () => listeners.delete(fn); }

export async function saveAiSettings(accountId, patch) {
  const out = await request("PATCH", `/v1/accounts/${encodeURIComponent(accountId)}/ai-assist/settings`, patch);
  await getAiStatus(accountId, { force: true }).catch(() => null);
  return out;
}

/* ---- running an action -------------------------------------------------------------------------------------- */

/** A JSON action (suggestions, analysis, insights) or a text action without streaming. -> { status, text | result } */
export function runAiAction(accountId, body, { signal } = {}) {
  return fetchRun(accountId, { ...body, stream: false }, signal).then(async (res) => {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw apiError(res.status, data);
    return data;
  });
}

function fetchRun(accountId, body, signal) {
  return headers().then((h) => fetch(apiUrl(base(), `/v1/accounts/${encodeURIComponent(accountId)}/ai-assist/run`), { method: "POST", headers: { ...h, accept: "text/event-stream" }, body: JSON.stringify(body), signal }));
}

/**
 * A text action streamed: onText(full text so far) on each piece; a fallback model taking over restarts the text.
 * -> { status: "ok", text } | { status: "refused", message }. Throws on HTTP / stream errors.
 */
export async function streamAiText(accountId, body, { onText = () => {}, signal } = {}) {
  const res = await fetchRun(accountId, { ...body, stream: true }, signal);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw apiError(res.status, data);
  }
  if (!String(res.headers.get("content-type") || "").includes("text/event-stream") || !res.body?.getReader) {
    const data = await res.json().catch(() => ({}));
    if (data.status === "ok") onText(data.text || "");
    return data;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let final = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const { events, rest } = parseSse(buffer);
    buffer = rest;
    for (const { event, data } of events) {
      if (event === "delta") { text += data?.text || ""; onText(text); }
      else if (event === "reset") { text = ""; onText(text); }
      else if (event === "done") { final = { status: "ok", text: data?.text ?? text, truncated: Boolean(data?.truncated) }; onText(final.text); }
      else if (event === "refusal") final = { status: "refused", message: data?.message || "The AI declined to help with this text." };
      else if (event === "error") { const e = new Error(data?.message || "The AI request failed."); e.code = data?.code; throw e; }
    }
  }
  return final || { status: "ok", text };
}

/* ---- Workflows: Build with AI / Change with AI (server/src/workflows/aiDraft.js) ------------------------------- */

/** -> { workflow: { name, triggers, trigger_types, steps }, issues } (a draft for review: nothing is saved). */
export function draftWorkflowWithAi(accountId, { prompt, current = null }) {
  return request("POST", `/v1/accounts/${encodeURIComponent(accountId)}/workflows/ai-draft`, { prompt, ...(current ? { current } : {}) });
}

/* ---- spell check (server/src/aiAssist/spellcheck.js) ---------------------------------------------------------- */

/** The paragraphs to check -> { results: [{ issues }] } (offsets in each paragraph). */
export async function checkSpelling(accountId, chunks, { signal } = {}) {
  const res = await fetch(apiUrl(base(), `/v1/accounts/${encodeURIComponent(accountId)}/ai/spellcheck`), {
    method: "POST", headers: await headers(true), body: JSON.stringify({ chunks }), ...(signal ? { signal } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

/** Add a word to the sub-account's dictionary ("Add to dictionary"). -> { words } */
export const addSpellWord = (accountId, word) => request("POST", `/v1/accounts/${encodeURIComponent(accountId)}/ai/spellcheck/dictionary`, { word });
