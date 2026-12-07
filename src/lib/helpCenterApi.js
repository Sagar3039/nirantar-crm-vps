/**
 * The public help center's calls (no sign-in, server/src/support/kbApi.js kbPublicRoutes): home, categories, search,
 * articles, "Was this helpful?" and the assistant. Dependency-free: /help-desk boots without the app.
 */
import { serverErrorText, withServerKey } from "./serverErrorText.js";
const base = () => `${String(import.meta.env?.VITE_CRM_API_URL || "/api").replace(/\/+$/, "")}/v1/public/help`;
async function call(path, init) {
  const res = await fetch(`${base()}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(withServerKey(new Error(serverErrorText(body?.error, "Something went wrong. Try again.")), body?.error), { code: body?.error?.code, status: res.status });
  return body;
}
const get = (path) => call(path, { method: "GET", headers: {} });
const post = (path, data) => call(path, { method: "POST", body: JSON.stringify(data) });

export const helpHome = () => get("/home");
export const helpCategory = (slug) => get(`/categories/${encodeURIComponent(slug)}`);
export const helpSearch = (q) => get(`/search?q=${encodeURIComponent(q)}`);
export const helpArticle = (slug) => get(`/articles/${encodeURIComponent(slug)}`);
export const helpVote = (slug, helpful, comment = "") => post(`/articles/${encodeURIComponent(slug)}/vote`, { helpful, ...(comment ? { comment } : {}) });
/** -> { session_id, reply: { text, articles, ai, confident, handoff_suggested, account_specific }, can_handoff: false } */
export const helpAsk = (sessionId, question) => post("/assistant", { ...(sessionId ? { sessionId } : {}), question });
export const helpAssistantFeedback = (sessionId, helpful) => post("/assistant/feedback", { sessionId, helpful });
