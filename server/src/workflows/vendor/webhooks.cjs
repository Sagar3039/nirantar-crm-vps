/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/webhooks.js (buildRequest / pinnedRequest / valueAtPath are used; run* call Firebase billing and are not called) on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Outbound HTTP actions: Webhook (custom request + response mapping), Slack message (incoming webhook), Google Sheets
 * row (a Google Apps Script web app the user deploys). Every request goes through netGuard: public http(s) only, the
 * checked IP is pinned, no redirects are followed, 10 s timeout, 256 kB response cap. HTTP 429 / 5xx and network
 * errors are retried by the runner; other non-2xx answers fail the step.
 *
 * Webhook config (older steps only have method / url / headers - they send the default JSON payload as before):
 *   { method: GET | POST | PUT | PATCH | DELETE, url, query: [{ key, value }], headers: [{ key, value }],
 *     auth: { type: "none" | "bearer" | "basic", token, username, password },
 *     body_type: "default" | "json" | "form" | "none", body (JSON text with merge tags), form: [{ key, value }],
 *     response_map: [{ path: "data.id", target: "custom_fields.<id>" | <standard field> | "custom_values.<id>" }] }
 */
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const { renderTemplate } = require("./templateRender.cjs") /* VPS: was ../../lib/templateRender */;
const contactActions = require("./contact.cjs") /* VPS: was ./contact */;

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 10000;

function stepError(message, retryable = false) {
  const err = new Error(message);
  err.isStepFailure = true;
  err.retryable = retryable;
  return err;
}

/**
 * Like netGuard.safeRequest (pinned address, no redirects, timeout, size cap) but also returns the response text and
 * headers, for response mapping. Resolves { status, headers, text, truncated }.
 */
function pinnedRequest({ url, address, family, method, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const payload = body === undefined || body === null ? null : Buffer.from(String(body));
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = (isHttps ? https : http).request({
      protocol: url.protocol, hostname: host, port: url.port || (isHttps ? 443 : 80), path: `${url.pathname || "/"}${url.search || ""}`, method,
      headers: { ...headers, Host: url.host, ...(payload ? { "Content-Length": payload.length } : {}) },
      agent: false,
      lookup: (_h, opts, cb) => (opts && opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)),
      ...(isHttps && !net.isIP(host) ? { servername: host } : {}),
    }, (res) => {
      const chunks = [];
      let bytes = 0;
      const finish = (truncated) => done(resolve, { status: res.statusCode, headers: res.headers || {}, text: Buffer.concat(chunks).toString("utf8"), truncated });
      res.on("data", (chunk) => {
        bytes += chunk.length;
        if (bytes > MAX_BODY_BYTES) { res.destroy(); finish(true); return; }
        chunks.push(chunk);
      });
      res.on("end", () => finish(false));
      res.on("error", () => finish(true));
    });
    const timer = setTimeout(() => { req.destroy(); done(reject, stepError(`Request timed out after ${TIMEOUT_MS / 1000} seconds.`, true)); }, TIMEOUT_MS);
    req.on("error", (err) => {
      const code = String(err?.code || "");
      const transient = /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|ECONNABORTED)$/.test(code) || /socket hang up/i.test(err?.message || "");
      done(reject, stepError(`Request failed: ${code || err?.message || "network error"}.`, transient));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/** Render merge tags with an escape for the place the value goes (URL, JSON string). */
async function renderWith(run, H, text, escape) {
  const s = String(text ?? "");
  if (!s.includes("{{")) return s;
  return renderTemplate(s, await H.mergeContextFor(run, [s]), { escape });
}

const jsonEscape = (v) => JSON.stringify(String(v)).slice(1, -1);

/** The default payload (what webhooks always sent): workflow, contact basics, trigger. */
function defaultPayload(run, H) {
  const { automation, contact, runId } = run;
  return {
    workflow: { id: automation.id, name: automation.name || "", run_id: runId },
    contact: {
      id: contact.id, first_name: contact.first_name || "", last_name: contact.last_name || "", email: contact.email || "",
      phone: contact.phone || "", company: contact.company || "", status: contact.status || "", tags: H.engine.normalizeTags(contact.tags),
    },
    trigger: { type: run.triggerType || "", ...(run.triggerPayload || {}) },
  };
}

/** Build the request (no network): { method, rawUrl, headers, body } or throws a step error. */
async function buildRequest(cfg, run, H) {
  const method = String(cfg.method || "POST").toUpperCase();
  if (!METHODS.includes(method)) throw stepError(`Unsupported HTTP method "${method}".`);
  let url;
  const rawUrl = (await renderWith(run, H, String(cfg.url || "").trim(), encodeURIComponent)).trim();
  try { url = new URL(rawUrl); } catch { throw stepError("Webhook URL is not a valid URL."); }
  for (const q of Array.isArray(cfg.query) ? cfg.query.slice(0, 50) : []) {
    const key = String(q?.key || "").trim();
    if (key) url.searchParams.append(key, await H.renderFor(run, q.value ?? ""));
  }
  const headers = { "User-Agent": "Nirantar-Workflow/1.0", ...(await H.netGuard.cleanHeaders(cfg.headers, (v) => H.renderFor(run, v))) };
  const auth = cfg.auth || {};
  if (auth.type === "bearer") {
    const token = (await H.renderFor(run, auth.token || "")).replace(/[\r\n]+/g, "").trim();
    if (!token) throw stepError("Webhook: enter the bearer token (or turn authentication off).");
    headers.Authorization = `Bearer ${token}`;
  } else if (auth.type === "basic") {
    const user = (await H.renderFor(run, auth.username || "")).replace(/[\r\n]+/g, "");
    const pass = (await H.renderFor(run, auth.password || "")).replace(/[\r\n]+/g, "");
    if (!user) throw stepError("Webhook: enter the user name for basic authentication.");
    headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
  }
  const bodyType = ["json", "form", "none"].includes(cfg.body_type) ? cfg.body_type : "default";
  let body;
  if (method !== "GET" && bodyType !== "none") {
    if (bodyType === "json") {
      const text = await renderWith(run, H, cfg.body || "", jsonEscape);
      try { body = JSON.stringify(JSON.parse(text || "{}")); } catch (err) { throw stepError(`The custom JSON body is not valid JSON after filling in merge tags (${err.message}).`); }
      headers["Content-Type"] = "application/json";
    } else if (bodyType === "form") {
      const form = new URLSearchParams();
      for (const f of Array.isArray(cfg.form) ? cfg.form.slice(0, 100) : []) {
        const key = String(f?.key || "").trim();
        if (key) form.append(key, await H.renderFor(run, f.value ?? ""));
      }
      body = form.toString();
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else {
      body = JSON.stringify(defaultPayload(run, H));
      headers["Content-Type"] = "application/json";
    }
  }
  return { method, url, headers, body };
}

/** Value at a JSON path ("data.items[0].id", "data.items.0.id", "$.id"). undefined when missing. */
function valueAtPath(obj, path) {
  const parts = String(path || "").replace(/^\$\.?/, "").replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = Array.isArray(cur) ? cur[Number(p)] : cur[p];
  }
  return cur;
}

const asText = (v) => (v === undefined || v === null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Save mapped response values to contact fields / custom values. Returns a short summary. */
async function applyResponseMap(cfg, run, H, data) {
  const map = (Array.isArray(cfg.response_map) ? cfg.response_map : []).filter((m) => m && m.path && m.target).slice(0, 20);
  if (!map.length) return "";
  if (data === undefined) return " The response was not JSON, so nothing was saved.";
  const saved = [];
  const missing = [];
  for (const m of map) {
    const value = valueAtPath(data, m.path);
    if (value === undefined) { missing.push(m.path); continue; }
    const text = asText(value).slice(0, 5000);
    const target = String(m.target);
    if (target.startsWith("custom_values.")) {
      const cv = await H.loadDoc("CustomValue", target.slice(14));
      if (!cv || cv.sub_account_id !== run.automation.sub_account_id) { missing.push(`${m.path} (custom value not found)`); continue; }
      await H.db.collection("CustomValue").doc(cv.id).update({ value: text, updated_at: new Date().toISOString(), updated_by_automation_id: run.automation.id });
      if (run.mergeAccount) run.mergeAccount.customValues = undefined;
      saved.push(`${m.path} → custom value "${cv.name || cv.key || cv.id}"`);
      continue;
    }
    if (!contactActions.writableField(target)) { missing.push(`${m.path} (field ${target} can't be written)`); continue; }
    const checked = contactActions.checkFieldValue(target, text);
    if (checked.error) { missing.push(`${m.path} (${checked.error})`); continue; }
    await contactActions.writeContactField(run, H, target, checked.value);
    saved.push(`${m.path} → ${contactActions.fieldLabel(target)}`);
  }
  return `${saved.length ? ` Saved ${saved.join(", ")}.` : ""}${missing.length ? ` Not found in the response: ${missing.join(", ")}.` : ""}`;
}

function parseJson(res) {
  const type = String(res.headers?.["content-type"] || "");
  const text = String(res.text || "").trim();
  if (!text || res.truncated) return undefined;
  if (!/json/i.test(type) && !/^[[{]/.test(text)) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

function checkStatus(res, what, { okRedirect = false } = {}) {
  if (res.status >= 300 && res.status < 400 && !okRedirect) throw stepError(`${what} answered with a redirect (HTTP ${res.status}); redirects are not followed.`);
  if (res.status === 429 || res.status >= 500) throw stepError(`${what} responded with HTTP ${res.status}.`, true);
  if (!(res.status >= 200 && res.status < 400)) throw stepError(`${what} responded with HTTP ${res.status}.`);
}

async function runWebhook(cfg, run, H, ctx, action) {
  const { automation, runId } = run;
  const reqSpec = await buildRequest(cfg, run, H);
  const { url, address, family } = await H.netGuard.assertPublicUrl(reqSpec.url.toString());
  // Premium action: needs the Workflow Premium add-on and is metered at $0.01 per execution of each webhook step
  // (a retry of the same step is the same execution and is not charged again).
  const meterKey = `wf:${runId}:${action?.id || automation.id}:${Number(run.jumps) || 0}`;
  await require("../../billing/hooks").chargePremiumAction(automation.sub_account_id, meterKey).catch((e) => H.failStep(e.message));
  const res = await pinnedRequest({ url, address, family, method: reqSpec.method, headers: reqSpec.headers, body: reqSpec.body });
  checkStatus(res, "Webhook");
  const mapped = await applyResponseMap(cfg, run, H, parseJson(res));
  return `Webhook ${reqSpec.method} ${url.host} returned HTTP ${res.status}.${mapped}`;
}

async function previewWebhook(cfg, run, H) {
  let spec;
  try { spec = await buildRequest(cfg, run, H); } catch (err) { return { outcome: "would_fail", detail: err.message }; }
  if (spec.url.protocol !== "https:" && spec.url.protocol !== "http:") return { outcome: "would_fail", detail: "Webhook URL must start with http:// or https://." };
  if (H.netGuard.isPrivateAddress(spec.url.hostname) && net.isIP(spec.url.hostname.replace(/^\[|\]$/g, ""))) return { outcome: "would_fail", detail: "Webhook URL points to a private or internal address, which is not allowed." };
  const maps = (cfg.response_map || []).filter((m) => m && m.path && m.target).length;
  return { outcome: "would_run", detail: `Would call ${spec.method} ${spec.url.host} (not called in a dry run)${maps ? `; ${maps} response value${maps > 1 ? "s" : ""} would be saved` : ""}.`, preview: { method: spec.method, url: spec.url.toString(), body: spec.body ? String(spec.body).slice(0, 5000) : "" } };
}

// ---- Slack ------------------------------------------------------------------------------

const SLACK_HOSTS = new Set(["hooks.slack.com", "hooks.slack-gov.com"]);

function slackUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").trim()); } catch { return { error: "Slack: paste the incoming webhook URL from Slack (it starts with https://hooks.slack.com/)." }; }
  if (url.protocol !== "https:" || !SLACK_HOSTS.has(url.hostname.toLowerCase())) return { error: "Slack: the URL must be a Slack incoming webhook (https://hooks.slack.com/...)." };
  return { url };
}

async function runSlack(cfg, run, H) {
  const u = slackUrl(cfg.webhook_url);
  if (u.error) H.failStep(u.error);
  const text = (await H.renderFor(run, cfg.text || "")).trim().slice(0, 3500);
  if (!text) H.failStep("Slack: write the message.");
  const { url, address, family } = await H.netGuard.assertPublicUrl(u.url.toString());
  const res = await pinnedRequest({ url, address, family, method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Nirantar-Workflow/1.0" }, body: JSON.stringify({ text }) });
  checkStatus(res, "Slack");
  return "Slack message posted.";
}

async function previewSlack(cfg, run, H) {
  const u = slackUrl(cfg.webhook_url);
  if (u.error) return { outcome: "would_fail", detail: u.error };
  const text = (await H.renderFor(run, cfg.text || "")).trim();
  if (!text) return { outcome: "would_fail", detail: "Slack: write the message." };
  return { outcome: "would_run", detail: `Would post to Slack: "${text.length > 160 ? `${text.slice(0, 157)}...` : text}"`, preview: { message: text } };
}

// ---- Google Sheets (Apps Script web app) ---------------------------------------------------

function sheetsUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").trim()); } catch { return { error: "Google Sheets: paste the web app URL of your Apps Script (it starts with https://script.google.com/macros/s/)." }; }
  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "script.google.com" || !/^\/macros\/s\/[^/]+\/exec$/.test(url.pathname)) {
    return { error: "Google Sheets: the URL must be an Apps Script web app URL (https://script.google.com/macros/s/.../exec)." };
  }
  return { url };
}

async function sheetRow(cfg, run, H) {
  const row = {};
  for (const col of (Array.isArray(cfg.columns) ? cfg.columns : []).slice(0, 50)) {
    const key = String(col?.key || "").trim().slice(0, 100);
    if (key) row[key] = (await H.renderFor(run, col.value ?? "")).slice(0, 5000);
  }
  return row;
}

async function runSheets(cfg, run, H) {
  const u = sheetsUrl(cfg.script_url);
  if (u.error) H.failStep(u.error);
  const row = await sheetRow(cfg, run, H);
  if (!Object.keys(row).length) H.failStep("Google Sheets: add at least one column.");
  const { url, address, family } = await H.netGuard.assertPublicUrl(u.url.toString());
  const res = await pinnedRequest({
    url, address, family, method: "POST", headers: { "Content-Type": "application/json", "User-Agent": "Nirantar-Workflow/1.0" },
    body: JSON.stringify({ row, contact_id: run.contact?.id || null, workflow: run.automation.name || "", sent_at: new Date().toISOString() }),
  });
  // Apps Script runs doPost, then answers with a redirect to its output page: that redirect means "done".
  checkStatus(res, "Google Sheets", { okRedirect: true });
  return `Row added to Google Sheets (${Object.keys(row).length} column${Object.keys(row).length === 1 ? "" : "s"}).`;
}

async function previewSheets(cfg, run, H) {
  const u = sheetsUrl(cfg.script_url);
  if (u.error) return { outcome: "would_fail", detail: u.error };
  const row = await sheetRow(cfg, run, H);
  if (!Object.keys(row).length) return { outcome: "would_fail", detail: "Google Sheets: add at least one column." };
  return { outcome: "would_run", detail: `Would add a row: ${Object.entries(row).map(([k, v]) => `${k} = "${v.slice(0, 40)}"`).join(", ")}.`, preview: { row } };
}

module.exports = {
  pinnedRequest, buildRequest, valueAtPath, applyResponseMap, runWebhook, previewWebhook,
  slackUrl, runSlack, previewSlack, sheetsUrl, runSheets, previewSheets,
};
