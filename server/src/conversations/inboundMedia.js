/**
 * Media received from senders (MMS / Twilio WhatsApp pictures, videos, voice notes, files) kept on the VPS file store.
 *
 * Twilio hands an inbound message's media over as api.twilio.com/.../Messages/<MM>/Media/<ME> links. They need the
 * account's Basic auth (a browser <img> cannot load them) and Twilio may delete them later. So each item is copied
 * once, with the sub-account's Twilio credentials, to
 *   accounts/<sub-account>/conversations/inbound/mms/<message sid>/<n>_<random>_<name>
 * (a "private" object: served only to members of that sub-account, src/files/store.js classify), a stored_files row
 * keeps its content type, and the message's attachment gets the stable /api/v1/files/... url. The Twilio link stays
 * on the attachment as provider_url; a copy that fails keeps the Twilio url and notes the error, so the backfill (or
 * the lazy fetch when someone opens the conversation) can try again while Twilio still has the file.
 *
 *   storeTwilioMedia(cx, cred, { accountId, messageSid, attachments })  -> attachments (stored where possible)
 *   storeActivityMedia(cx, accountId, activityId, { whatsapp })          copies the pending items of one message
 *   backfillInboundMedia(cx, { accountId?, since?, limit?, dryRun? })    every inbound message still on provider urls
 *   inboundMediaRoutes(api, ...)   POST /v1/accounts/:a/messages/:id/media/fetch -> { attachments } (lazy, on view)
 *
 * Safety: only api.twilio.com media paths of the cred's own Twilio account are fetched (auth is sent only there);
 * redirects are followed by hand, only to Twilio's media hosts, without credentials; each item is size-limited.
 *
 * CLI (inside the api container):  node src/conversations/inboundMedia.js [--account <id>] [--since 2026-11-01] [--limit 500] [--dry-run]
 */
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { withTx } from "../db/tx.js";
import { writeStream, stableUrl, safeObjectName, normalizeContentType, sniffMismatch, removeObject, MB } from "../files/store.js";
import * as repo from "./repo.js";

/** Per item. Twilio MMS is at most 5 MB, Twilio WhatsApp media 16 MB. */
export const MAX_INBOUND_MEDIA_BYTES = 20 * MB;
export const MEDIA_TIMEOUT_MS = 20000;
const MAX_REDIRECTS = 3;
const SYSTEM = { type: "system", id: "inbound-media", name: "Inbound media", source: "system" };

const TWILIO_MEDIA_PATH = /^\/2010-04-01\/Accounts\/(AC[0-9a-fA-F]{32})\/Messages\/((?:MM|SM)[0-9a-fA-F]{32})\/Media\/(ME[0-9a-fA-F]{32})(?:\.json)?$/;

/** { accountSid, messageSid, mediaSid } of an api.twilio.com media link, or null for anything else. */
export function twilioMediaRef(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:" || u.hostname !== "api.twilio.com" || u.port || u.username || u.password) return null;
  const m = TWILIO_MEDIA_PATH.exec(u.pathname);
  return m ? { accountSid: m[1], messageSid: m[2], mediaSid: m[3] } : null;
}

/** Where Twilio redirects a media download (its CDN / S3 bucket). Never sent credentials. */
export function isTwilioRedirectHost(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  return h === "api.twilio.com" || h.endsWith(".twilio.com") || h.endsWith(".twiliocdn.com") || /^s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/.test(h);
}

/** An attachment that still points at the provider (nothing stored on the VPS yet). */
export const isPending = (a) => Boolean(a && typeof a === "object" && !a.path && ((a.url && twilioMediaRef(a.url)) || (!a.url && a.wa_media_id)));

class MediaError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

/** Downloads one Twilio media item. -> { stream (web ReadableStream), contentType, length } */
export async function fetchTwilioMedia(fetchImpl, cred, url, { timeoutMs = MEDIA_TIMEOUT_MS, maxBytes = MAX_INBOUND_MEDIA_BYTES } = {}) {
  const ref = twilioMediaRef(url);
  if (!ref) throw new MediaError("Not a Twilio media link.");
  if (!cred?.account_sid || ref.accountSid !== cred.account_sid) throw new MediaError("The media belongs to another Twilio account.");
  // The account's auth token first (API keys can be restricted), else its API key.
  const useKey = !cred.auth_token && cred.api_key_sid && cred.api_secret;
  const user = useKey ? cred.api_key_sid : cred.account_sid;
  const pass = useKey ? cred.api_secret : cred.auth_token;
  if (!pass) throw new MediaError("No Twilio credentials for this sub-account.");
  const signal = AbortSignal.timeout(timeoutMs);
  let next = String(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const first = hop === 0;
    if (!first && !isTwilioRedirectHost(next)) throw new MediaError("Twilio redirected the media to an unexpected host.");
    // Credentials only to api.twilio.com itself (the first request), never to the CDN it redirects to.
    const headers = first ? { authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}` } : {};
    let res;
    try {
      res = await fetchImpl(next, { method: "GET", headers, redirect: "manual", signal });
    } catch (err) {
      throw new MediaError(`Twilio could not be reached: ${String(err?.message || err).slice(0, 120)}`);
    }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers?.get?.("location");
      if (!loc) throw new MediaError("Twilio redirected without a location.");
      next = new URL(loc, next).href;
      try { await res.body?.cancel?.(); } catch { /* nothing to drain */ }
      continue;
    }
    if (!res.ok) throw new MediaError(res.status === 404 ? "Twilio no longer has this file." : `Twilio answered ${res.status}.`, res.status);
    const length = Number(res.headers?.get?.("content-length")) || 0;
    if (length > maxBytes) throw new MediaError(`The file is larger than ${Math.round(maxBytes / MB)} MB.`, 413);
    return { body: res.body, arrayBuffer: () => res.arrayBuffer(), contentType: res.headers?.get?.("content-type") || "", length };
  }
  throw new MediaError("Too many redirects.");
}

const extOf = (ct) => ((String(ct).split("/")[1] || "bin").split(";")[0].replace(/[^a-z0-9]/gi, "") || "bin").slice(0, 8);

/** Writes a fetched body to `objectPath` and records it in stored_files. -> { path, url, content_type, size } */
export async function persistMedia(cx, accountId, objectPath, fetched, typeHint, name, createdBy) {
  const input = fetched.body && typeof fetched.body.getReader === "function" ? Readable.fromWeb(fetched.body)
    : fetched.body && typeof fetched.body.pipe === "function" ? fetched.body
      : Readable.from([Buffer.from(await fetched.arrayBuffer())]);
  const w = await writeStream(cx.files, objectPath, input, { maxBytes: MAX_INBOUND_MEDIA_BYTES });
  let type = normalizeContentType(typeHint && typeHint !== "application/octet-stream" ? typeHint : fetched.contentType, name);
  // A "picture" that is really HTML (or anything else that does not match) is kept as a plain download.
  if (sniffMismatch(type, w.head)) type = "application/octet-stream";
  try {
    await cx.pool.query(
      `INSERT INTO stored_files (path, sub_account_id, content_type, size, sha256, created_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (path) DO UPDATE SET content_type = EXCLUDED.content_type, size = EXCLUDED.size, sha256 = EXCLUDED.sha256, updated_at = now()`,
      [objectPath, accountId, type, w.size, w.sha256, createdBy],
    );
  } catch (err) {
    await removeObject(cx.files, objectPath).catch(() => {});
    throw err;
  }
  return { path: objectPath, url: stableUrl(cx.files, objectPath), content_type: type, size: w.size };
}

/**
 * Copies the Twilio items of `attachments` to the file store. Items that are not Twilio links (or are already
 * stored) are returned unchanged; a failed copy keeps its Twilio url with fetch_error / fetch_failed_at.
 */
export async function storeTwilioMedia(cx, cred, { accountId, messageSid, attachments = [], only = null, log = () => {} }) {
  const out = [];
  const folder = safeObjectName(messageSid || twilioMediaRef(attachments.find((a) => a?.url)?.url)?.messageSid || `msg_${Date.now()}`);
  for (let i = 0; i < attachments.length; i += 1) {
    const a = attachments[i];
    if (!a || a.path || !twilioMediaRef(a.url) || (only && !only(a))) { out.push(a); continue; }
    const name = String(a.name || `attachment-${i + 1}.${extOf(a.content_type)}`).slice(0, 200);
    const objectPath = `accounts/${accountId}/conversations/inbound/mms/${folder}/${i + 1}_${randomBytes(6).toString("hex")}_${safeObjectName(name)}`;
    try {
      const fetched = await fetchTwilioMedia(cx.fetchImpl, cred, a.url);
      const saved = await persistMedia(cx, accountId, objectPath, fetched, a.content_type, name, "system:twilio");
      const { fetch_error: _e, fetch_failed_at: _f, fetch_attempts: _n, provider_gone: _g, ...rest } = a;
      out.push({ ...rest, ...saved, name, provider_url: a.url, source: a.source || "twilio", stored_at: new Date().toISOString() });
    } catch (err) {
      log(`[inbound-media] ${accountId} ${messageSid || ""} item ${i + 1}: ${err.message}`);
      out.push({ ...a, fetch_error: String(err.message || "download failed").slice(0, 200), fetch_failed_at: new Date().toISOString(), fetch_attempts: (Number(a.fetch_attempts) || 0) + 1, ...(err.status === 404 ? { provider_gone: true } : {}) });
    }
  }
  return out;
}

/** Twilio credentials of the sub-account that received the message (the stored cred of its Twilio account). */
async function credFor(cx, accountId, accountSid) {
  const own = await repo.getCredFor(cx.pool, cx.box, accountId).catch(() => null);
  if (own?.account_sid === accountSid && (own.auth_token || own.api_secret)) return own;
  // The cred was replaced (another Twilio account now): a stored cred of the media's account of THIS sub-account only.
  const all = await repo.credsByAccountSid(cx.pool, cx.box, accountSid).catch(() => []);
  return all.find((c) => c.sub_account_id === accountId && (c.auth_token || c.api_secret)) || null;
}

/**
 * Copies the pending media of one inbound message and saves the result on the row. `whatsapp(accountId, contactId,
 * attachment)` re-downloads Meta WhatsApp items that failed at webhook time (src/meta/index.js refetchWhatsAppMedia).
 * -> { attachments, stored, failed } | null (no such message)
 */
const inflight = new Map(); // `${accountId}/${activityId}` -> promise: one copy at a time per message in this process

export function storeActivityMedia(cx, accountId, activityId, opts = {}) {
  const key = `${accountId}/${activityId}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = storeOne(cx, accountId, activityId, opts).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function storeOne(cx, accountId, activityId, { whatsapp = null, retryGone = false, maxAttempts = 0, log = () => {} } = {}) {
  const row = await repo.getActivity(cx.pool, accountId, activityId);
  if (!row) return null;
  const list = Array.isArray(row.data?.attachments) ? row.data.attachments : [];
  // provider_gone: Twilio answered 404 (deleted there); maxAttempts: the automatic sweep gives up after a few tries.
  const wanted = (a) => isPending(a) && (retryGone || !a.provider_gone) && (!maxAttempts || (Number(a.fetch_attempts) || 0) < maxAttempts)
    && (a.url || whatsapp);
  const pending = list.filter(wanted);
  if (!pending.length) return { attachments: list, stored: 0, failed: list.filter((a) => isPending(a)).length };
  let next = list;
  const twilioItems = pending.filter((a) => a.url);
  if (twilioItems.length) {
    const ref = twilioMediaRef(twilioItems[0].url);
    const cred = await credFor(cx, accountId, ref.accountSid);
    const now = new Date().toISOString();
    next = cred
      ? await storeTwilioMedia(cx, cred, { accountId, messageSid: ref.messageSid, attachments: next, only: wanted, log })
      : next.map((a) => (wanted(a) && a.url ? { ...a, fetch_error: "No Twilio credentials for this sub-account.", fetch_failed_at: now, fetch_attempts: (Number(a.fetch_attempts) || 0) + 1 } : a));
  }
  if (whatsapp && pending.some((a) => !a.url && a.wa_media_id)) {
    const out = [];
    for (const a of next) {
      if (!(wanted(a) && !a.url && a.wa_media_id)) { out.push(a); continue; }
      try {
        const saved = await whatsapp(accountId, row.contact_id, a);
        if (!saved?.url) throw new Error("Meta did not return the file.");
        const { fetch_error: _e, fetch_failed_at: _f, fetch_attempts: _n, provider_gone: _g, ...rest } = a;
        out.push({ ...rest, ...saved, stored_at: new Date().toISOString() });
      } catch (err) {
        log(`[inbound-media] ${accountId} ${activityId} WhatsApp ${a.wa_media_id}: ${err.message}`);
        out.push({ ...a, fetch_error: String(err.message || "download failed").slice(0, 200), fetch_failed_at: new Date().toISOString(), fetch_attempts: (Number(a.fetch_attempts) || 0) + 1 });
      }
    }
    next = out;
  }
  const stored = next.filter((a, i) => a?.path && !list[i]?.path).length;
  const failed = next.filter((a) => isPending(a)).length;
  if (JSON.stringify(next) !== JSON.stringify(list)) {
    await withTx(cx.pool, SYSTEM, (db) => repo.patchActivity(db, accountId, activityId, { data: { attachments: next } }));
  }
  return { attachments: next, stored, failed };
}

/**
 * Every inbound message whose attachments still point at Twilio / Meta (oldest first), copied now.
 * -> { scanned, messages, stored, failed, accounts: { id: { messages, stored, failed } } }
 */
export async function backfillInboundMedia(cx, { accountId = null, since = null, limit = 500, dryRun = false, whatsapp = null, retryGone = false, maxAttempts = 0, log = () => {} } = {}) {
  const p = [];
  const where = ["direction = 'inbound'", "data ? 'attachments'", "jsonb_typeof(data->'attachments') = 'array'",
    "EXISTS (SELECT 1 FROM jsonb_array_elements(data->'attachments') x WHERE NOT (x ? 'path') AND (x->>'url' LIKE 'https://api.twilio.com/%' OR (x ? 'wa_media_id' AND coalesce(x->>'url', '') = '')))"];
  if (accountId) { p.push(String(accountId)); where.push(`sub_account_id = $${p.length}`); }
  if (since) { p.push(new Date(since).toISOString()); where.push(`created_at >= $${p.length}`); }
  p.push(Math.max(1, Math.min(Number(limit) || 500, 10000)));
  const { rows } = await cx.pool.query(`SELECT id, sub_account_id FROM activities WHERE ${where.join(" AND ")} ORDER BY created_at ASC LIMIT $${p.length}`, p);
  const out = { scanned: rows.length, messages: 0, stored: 0, failed: 0, accounts: {} };
  for (const r of rows) {
    const acc = (out.accounts[r.sub_account_id] ||= { messages: 0, stored: 0, failed: 0 });
    acc.messages += 1;
    out.messages += 1;
    if (dryRun) continue;
    try {
      const res = await storeActivityMedia(cx, r.sub_account_id, r.id, { whatsapp, retryGone, maxAttempts, log });
      acc.stored += res?.stored || 0;
      acc.failed += res?.failed || 0;
      out.stored += res?.stored || 0;
      out.failed += res?.failed || 0;
    } catch (err) {
      log(`[inbound-media] ${r.sub_account_id} ${r.id}: ${err.message}`);
      acc.failed += 1;
      out.failed += 1;
    }
  }
  return out;
}

/** Worker: every hour, media of the last 3 days that could not be copied at webhook time (3 tries per file). */
export function startInboundMediaSweep(cx, { log = () => {}, everyMs = 60 * 60 * 1000, whatsapp = null } = {}) {
  let running = false;
  const tick = async () => {
    if (running) return null;
    running = true;
    try {
      const r = await backfillInboundMedia(cx, { since: Date.now() - 3 * 86400000, limit: 200, maxAttempts: 3, whatsapp, log });
      if (r.stored || r.failed) log(`[inbound-media] sweep: ${r.messages} messages, ${r.stored} files stored, ${r.failed} not available`);
      return r;
    } catch (err) {
      log(`[inbound-media] sweep failed: ${err.message}`);
      return null;
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), tick };
}

/** Lazy copy when someone opens a conversation with media that is still on Twilio / Meta. */
export function inboundMediaRoutes(api, { guard, HttpError, cx, whatsapp = null, log = () => {} }) {
  api.post("/accounts/:accountId/messages/:id/media/fetch", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "view" });
    const id = String(req.params.id || "");
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) throw new HttpError(404, "not-found", "Message not found.");
    if (!cx.rateLimit.take(`inbound_media:${ctx.uid}`, 120)) throw new HttpError(429, "resource-exhausted", "Too many files opened. Try again in a minute.");
    const r = await storeActivityMedia(cx, ctx.accountId, id, { whatsapp, log });
    if (!r) throw new HttpError(404, "not-found", "Message not found.");
    return r;
  });
}

/* ---- CLI ------------------------------------------------------------------------------------------------------- */

export function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--account") o.accountId = argv[++i];
    else if (a === "--since") o.since = argv[++i];
    else if (a === "--limit") o.limit = Number(argv[++i]);
    else if (a === "--dry-run") o.dryRun = true;
    else if (a === "--retry-gone") o.retryGone = true;
  }
  return o;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const pg = (await import("pg")).default;
  const { loadConfig } = await import("../config.js");
  const { createConversationsContext } = await import("./context.js");
  const { configureMeta, refetchWhatsAppMedia } = await import("../meta/index.js");
  const config = loadConfig();
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  const cx = createConversationsContext({ pool, config });
  configureMeta(pool, config);
  const args = parseArgs(process.argv.slice(2));
  try {
    const r = await backfillInboundMedia(cx, { ...args, whatsapp: refetchWhatsAppMedia, log: console.log });
    for (const [id, a] of Object.entries(r.accounts)) console.log(`${id}: ${a.messages} messages, ${a.stored} files stored, ${a.failed} still on the provider`);
    console.log(`${args.dryRun ? "[dry run] " : ""}${r.messages} messages with provider media; ${r.stored} files stored, ${r.failed} not available.`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
