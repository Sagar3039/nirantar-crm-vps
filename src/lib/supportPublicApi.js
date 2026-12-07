/**
 * The support desk's public calls (no sign-in): the web form (/help-desk/contact) and the satisfaction survey link of
 * the "We resolved your case" e-mail (/help-desk/feedback/:token). Dependency-free: these pages boot without the app.
 */
import { serverErrorText, withServerKey } from "./serverErrorText.js";
const publicBase = () => `${String(import.meta.env?.VITE_CRM_API_URL || "/api").replace(/\/+$/, "")}/v1/public/support`;
async function publicCall(path, init) {
  const res = await fetch(`${publicBase()}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(withServerKey(new Error(serverErrorText(body?.error, "Something went wrong. Try again.")), body?.error), { code: body?.error?.code, status: res.status });
  return body;
}
export const sendWebForm = (data) => publicCall("/web-form", { method: "POST", body: JSON.stringify(data) });
export const readSurvey = (token) => publicCall(`/feedback?t=${encodeURIComponent(token)}`, { method: "GET", headers: {} });
export const sendSurvey = (token, score, comment = "") => publicCall("/feedback", { method: "POST", body: JSON.stringify({ t: token, score, comment }) });
