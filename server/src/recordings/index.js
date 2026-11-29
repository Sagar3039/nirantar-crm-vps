/**
 * Call recordings page on the VPS: port of functions/src/recordings.js (callables, audio proxy audit, the daily
 * retention sweep + stuck-recording reconcile) and lib/callRecording.js (removeRecordings, legal hold), on the
 * call_recordings table of the conversations module (101 + 981 migrations). docs/vps/MESSAGING_GAPS.md.
 *
 * Signed in (/v1, the app's guard):
 *   GET  /accounts/:a/recordings?kind&direction&contact_id&agent_uid&phone&since&until&cursor&limit   newest first
 *   GET  /accounts/:a/recordings/stats?(same filters)            { total, seconds, average, voicemails }
 *   GET  /accounts/:a/recordings/:sid                            { recording, call: { disposition, notes } }
 *   GET  /accounts/:a/recordings/:sid/link[?dl=1]                { url, expires_at }: a signed audio URL (5 minutes)
 *   POST /callables/saveRecordingSettings  { accountId, settings: { mode, notice, noticeText, retentionDays } }
 *   POST /callables/deleteCallRecording    { accountId, recordingSids[] | recordingSid }
 *   POST /callables/setRecordingLegalHold  { accountId, recordingSid, hold, reason }
 * Public:
 *   GET  /v1/public/recordings/:sid/audio?a&u&dl&e&s              the audio of a signed link (Twilio proxied)
 * Worker: startRecordingsWorker -> runRetentionSweep daily after 03:30 UTC (Firebase "30 3 * * *" Etc/UTC).
 *
 * Who: listen / download = canAccessRecordings (admins; staff with calling.recordings === true); delete, settings and
 * legal hold = sub-account admins (guard.requireSubAccountAdmin). Every Twilio call goes through cx.twilioFor (tests
 * pass a fake fetch).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { writeAudit } from "../admin/audit.js";
import { canAccessRecordings } from "../conversations/access.js";
import * as repo from "../conversations/repo.js";
import * as M from "../conversations/model.js";

export const RECORDING_MODES = ["off", "inbound", "outbound", "all"];
export const RETENTION_OPTIONS = [0, 30, 60, 90, 180, 365];
export const MAX_NOTICE_LENGTH = 300;
export const MAX_RETENTION_DAYS = 3650;
export const MAX_BULK_DELETE = 100;
export const LEGAL_HOLD_REASON_MAX = 500;
export const PENDING_STATUSES = ["in-progress", "paused", "processing"];
export const LEGAL_HOLD_MESSAGE = "This recording is on legal hold, so it can't be deleted until the hold is removed.";
const LEGAL_HOLD_MANY = "These recordings are on legal hold, so they can't be deleted until the hold is removed.";
const DAY_MS = 86400000;
const SWEEP_PAGE = 100;
const LINK_TTL_MS = 5 * 60 * 1000;
const SYSTEM = { type: "system", id: "recordings", name: "Call recordings", source: "system" };

/* ---- pure ------------------------------------------------------------------------------------------------------ */

export const sanitizeRetentionDays = (v) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(n, MAX_RETENTION_DAYS);
};

/** callRecording.validateRecordingSettingsInput -> { mode, notice, noticeText, retentionDays } or throws InputError. */
export function validateRecordingSettingsInput(s) {
  if (!s || typeof s !== "object") throw new InputError("settings is required.");
  if (!RECORDING_MODES.includes(s.mode)) throw new InputError(`mode must be one of ${RECORDING_MODES.join(", ")}.`);
  if (typeof s.notice !== "boolean") throw new InputError("notice must be true or false.");
  let noticeText = "";
  if (s.noticeText !== undefined && s.noticeText !== null) {
    if (typeof s.noticeText !== "string") throw new InputError("noticeText must be text.");
    noticeText = s.noticeText.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (noticeText.length > MAX_NOTICE_LENGTH) throw new InputError(`The notice can be at most ${MAX_NOTICE_LENGTH} characters.`);
  }
  const retentionDays = s.retentionDays === undefined || s.retentionDays === null ? 0 : Number(s.retentionDays);
  if (!RETENTION_OPTIONS.includes(retentionDays)) throw new InputError(`retentionDays must be one of ${RETENTION_OPTIONS.join(", ")}.`);
  return { mode: s.mode, notice: s.notice, noticeText, retentionDays };
}

/** The settings as the page shows them (normalizeRecordingSettings + retention). */
export function settingsView(settings) {
  const r = M.recordingSettings(settings);
  return { mode: r.mode, notice: r.notice, noticeText: typeof settings?.call_recording_notice_text === "string" ? settings.call_recording_notice_text : "", retentionDays: sanitizeRetentionDays(settings?.call_recording_retention_days) };
}

const last10 = (v) => String(v || "").replace(/\D/g, "").slice(-10);

/** Signed audio link (HMAC-SHA256 over sid, account, uid, dl flag and expiry). */
export function signAudio(secret, { sid, accountId, uid, dl = false, exp }) {
  return createHmac("sha256", secret).update(`rec|${sid}|${accountId}|${uid}|${dl ? 1 : 0}|${exp}`).digest("base64url");
}
function validAudioSignature(secret, q, now = Date.now()) {
  const exp = Number(q.e);
  if (!secret || !Number.isFinite(exp) || exp < now || exp > now + LINK_TTL_MS + 60000) return false;
  const want = Buffer.from(signAudio(secret, { sid: q.sid, accountId: q.a, uid: q.u, dl: q.dl === "1", exp }));
  const got = Buffer.from(String(q.s || ""));
  return want.length === got.length && timingSafeEqual(want, got);
}

/* ---- queries --------------------------------------------------------------------------------------------------- */

function whereFor(accountId, f = {}) {
  const where = ["sub_account_id = $1"];
  const args = [accountId];
  const add = (sql, v) => { args.push(v); where.push(sql.replace("?", `$${args.length}`)); };
  if (f.kind === "call" || f.kind === "voicemail") add("kind = ?", f.kind);
  if (f.direction === "inbound" || f.direction === "outbound") add("direction = ?", f.direction);
  if (f.contactId) add("contact_id = ?", String(f.contactId));
  if (f.agentUid) add("agent_uid = ?", String(f.agentUid));
  if (f.phone) { const p = last10(f.phone); if (p.length >= 7) add("phone_keys @> ARRAY[?]::text[]", p); }
  if (f.since && !Number.isNaN(Date.parse(f.since))) add("created_at >= ?", new Date(f.since).toISOString());
  if (f.until && !Number.isNaN(Date.parse(f.until))) add("created_at < ?", new Date(f.until).toISOString());
  return { where, args };
}

const filtersOf = (q = {}) => ({ kind: q.kind, direction: q.direction, contactId: q.contact_id || q.contactId, agentUid: q.agent_uid || q.agentUid, phone: q.phone, since: q.since, until: q.until });

export async function listRecordings(db, accountId, filters = {}, { cursor = null, limit = 25 } = {}) {
  const take = Math.min(Math.max(Number(limit) || 25, 1), 500);
  const { where, args } = whereFor(accountId, filters);
  if (cursor) {
    const [t, sid] = String(Buffer.from(String(cursor), "base64url").toString()).split("|");
    if (t && sid && !Number.isNaN(Date.parse(t))) {
      args.push(new Date(t).toISOString(), sid);
      where.push(`(created_at, recording_sid) < ($${args.length - 1}::timestamptz, $${args.length})`);
    }
  }
  args.push(take + 1);
  const { rows } = await db.query(`SELECT * FROM call_recordings WHERE ${where.join(" AND ")} ORDER BY created_at DESC, recording_sid DESC LIMIT $${args.length}`, args);
  const page = rows.slice(0, take);
  const lastRow = page[page.length - 1];
  return {
    items: page.map(repo.recordingDoc),
    nextCursor: rows.length > take && lastRow ? Buffer.from(`${lastRow.created_at.toISOString()}|${lastRow.recording_sid}`).toString("base64url") : null,
  };
}

export async function recordingStats(db, accountId, filters = {}) {
  const { where, args } = whereFor(accountId, filters);
  const { rows } = await db.query(
    `SELECT count(*)::int AS total, coalesce(sum(duration_seconds), 0)::bigint AS seconds, coalesce(avg(duration_seconds), 0)::float AS average,
            count(*) FILTER (WHERE kind = 'voicemail')::int AS voicemails
       FROM call_recordings WHERE ${where.join(" AND ")}`,
    args,
  );
  const r = rows[0];
  return { total: r.total, seconds: Number(r.seconds) || 0, average: Number(r.average) || 0, voicemails: r.voicemails };
}

/* ---- delete at Twilio, then here (callRecording.removeRecordings) ------------------------------------------------ */

/** Credentials per recording: the Twilio account the recording lives on; legacy rows: the sub-account's current ones. */
function credResolver(cx, accountId) {
  const cache = new Map();
  return async (row) => {
    if (row.twilio_account_sid) {
      const key = `ac:${row.twilio_account_sid}`;
      if (!cache.has(key)) {
        const creds = await repo.credsByAccountSid(cx.pool, cx.box, row.twilio_account_sid);
        cache.set(key, creds.find((c) => c.sub_account_id === accountId && (c.auth_token || (c.api_key_sid && c.api_secret)))
          || creds.find((c) => c.auth_token || (c.api_key_sid && c.api_secret)) || null);
      }
      const cred = cache.get(key);
      if (!cred) return { error: "The Twilio account this recording is on is no longer connected.", code: "failed-precondition" };
      return { cred, verified: true };
    }
    if (!cache.has("sub")) cache.set("sub", await repo.getCredFor(cx.pool, cx.box, accountId));
    const cred = cache.get("sub");
    if (!cred?.account_sid) return { error: "Twilio is not configured for this account.", code: "failed-precondition" };
    return { cred, verified: false };
  };
}

const twilioGone = (err) => err?.status === 404 || Number(err?.code) === 20404;

/** After a delete: the call's activity points at a recording that still exists, or has none. */
async function relinkActivity(db, accountId, callSid) {
  if (!callSid) return;
  const act = await repo.getActivity(db, accountId, `call_${callSid}`, { forUpdate: true });
  if (!act) return;
  const { rows } = await db.query("SELECT recording_sid FROM call_recordings WHERE sub_account_id = $1 AND call_sid = $2 AND status <> 'absent' ORDER BY created_at DESC LIMIT 1", [accountId, callSid]);
  const data = { ...(act.data || {}) };
  if (rows[0]) data.last_recording_sid = rows[0].recording_sid;
  else { data.has_recording = false; delete data.last_recording_sid; delete data.recording_kind; }
  await db.query("UPDATE activities SET data = $3, updated_at = now() WHERE sub_account_id = $1 AND id = $2", [accountId, act.id, JSON.stringify(data)]);
}

/** -> { deleted: [sid], failed: [{ recordingSid, error, code? }], held: [sid], unverified: [sid] } */
export async function removeRecordings(cx, accountId, rows, actor = SYSTEM) {
  const out = { deleted: [], failed: [], held: [], unverified: [] };
  const resolve = credResolver(cx, accountId);
  for (const row of rows) {
    if (row.legal_hold) {
      out.held.push(row.recording_sid);
      out.failed.push({ recordingSid: row.recording_sid, error: LEGAL_HOLD_MESSAGE, code: "legal-hold" });
      continue;
    }
    const r = await resolve(row);
    if (r.error) { out.failed.push({ recordingSid: row.recording_sid, error: r.error, code: r.code }); continue; }
    try {
      await cx.twilioFor(r.cred).deleteRecording(row.recording_sid);
    } catch (err) {
      if (!twilioGone(err)) { out.failed.push({ recordingSid: row.recording_sid, error: String(err?.message || "Twilio refused the delete.").slice(0, 300) }); continue; }
    }
    await withTx(cx.pool, actor, async (db) => {
      // a hold placed meanwhile wins: the audio is gone at Twilio, the record stays (it shows "No audio")
      const { rowCount } = await db.query("DELETE FROM call_recordings WHERE recording_sid = $1 AND sub_account_id = $2 AND NOT legal_hold", [row.recording_sid, accountId]);
      if (rowCount) await relinkActivity(db, accountId, row.call_sid);
    });
    out.deleted.push(row.recording_sid);
    if (!r.verified) out.unverified.push(row.recording_sid);
  }
  return out;
}

/* ---- the sweep (purgeExpiredRecordings) -------------------------------------------------------------------------- */

/** reconcileStuckRecordings: pending > 24 h -> Twilio's answer (completed / absent / failed), or later. */
export async function reconcileStuckRecordings(cx, { now = Date.now(), limit = 200 } = {}) {
  const { rows } = await cx.pool.query(
    "SELECT * FROM call_recordings WHERE status = ANY ($1::text[]) AND updated_at < $2 ORDER BY updated_at LIMIT $3",
    [PENDING_STATUSES, new Date(now - DAY_MS).toISOString(), limit],
  );
  const out = { checked: rows.length, completed: 0, absent: 0, failed: 0, retry_later: 0 };
  for (const row of rows) {
    const resolve = credResolver(cx, row.sub_account_id);
    let status = null;
    let duration = null;
    const r = await resolve(row);
    if (r.error) status = "failed";
    else {
      try {
        const rec = await cx.twilioFor(r.cred).fetchRecording(row.recording_sid);
        if (rec?.status === "completed") { status = "completed"; duration = Number(rec.duration) || 0; }
        else if (rec?.status === "absent") status = "absent";
        else status = "failed";
      } catch (err) {
        if (twilioGone(err)) status = "absent";
        else if (row.updated_at.getTime() < now - 3 * DAY_MS) status = "failed";
      }
    }
    if (!status) { out.retry_later += 1; continue; }
    out[status] += 1;
    await withTx(cx.pool, SYSTEM, async (db) => {
      await db.query(
        `UPDATE call_recordings SET status = $2, duration_seconds = coalesce($3, duration_seconds), data = data || jsonb_build_object('stuck_resolved_at', $4::text), updated_at = now()
          WHERE recording_sid = $1 AND status = ANY ($5::text[])`,
        [row.recording_sid, status, duration, new Date(now).toISOString(), PENDING_STATUSES],
      );
      if (status === "completed" && row.call_sid) {
        const act = await repo.getActivity(db, row.sub_account_id, `call_${row.call_sid}`);
        if (act) await repo.patchActivity(db, row.sub_account_id, act.id, { data: { has_recording: true, last_recording_sid: row.recording_sid } });
      }
    });
  }
  return out;
}

async function loadState(db, id) {
  const { rows } = await db.query("SELECT data FROM messaging_state WHERE id = $1", [id]);
  return rows[0]?.data || {};
}
async function saveState(db, id, data) {
  await db.query("INSERT INTO messaging_state (id, data, updated_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()", [id, JSON.stringify(data)]);
}

/**
 * runRetentionSweep: the stuck reconcile, then per sub-account with call_recording_retention_days > 0 the recordings
 * older than that (not pending, not on hold) deleted at Twilio and here; round-robin with a cursor so a big backlog
 * is worked off over several days.
 */
export async function runRetentionSweep(cx, { now = Date.now(), budgetMs = 480000, perAccountScan = 1000 } = {}) {
  const started = Date.now();
  const stuck = await reconcileStuckRecordings(cx, { now });
  const { rows: subs } = await cx.pool.query(
    "SELECT id, agency_id, settings->>'call_recording_retention_days' AS days FROM sub_accounts WHERE (settings->>'call_recording_retention_days') ~ '^[0-9]+$' AND (settings->>'call_recording_retention_days')::int > 0 ORDER BY id",
  );
  const state = await loadState(cx.pool, "sweep_retention");
  const positions = {};
  const ids = subs.map((s) => s.id);
  for (const id of ids) if (state.positions?.[id]) positions[id] = state.positions[id];
  let startAt = Math.max(ids.indexOf(state.next_account_id), 0);
  const summary = { stuck, accounts: 0, deleted: 0, failed: 0, held: 0, in_progress: 0 };
  let nextAccount = null;
  for (let i = 0; i < subs.length; i += 1) {
    const sub = subs[(startAt + i) % subs.length];
    if (Date.now() - started > budgetMs) { nextAccount = sub.id; break; }
    const days = sanitizeRetentionDays(sub.days);
    const cutoff = new Date(now - days * DAY_MS).toISOString();
    const acc = { deleted: [], failed: 0, held: 0, in_progress: 0 };
    let pos = positions[sub.id] || null;
    let scanned = 0;
    let done = false;
    while (scanned < perAccountScan && !done) {
      const args = [sub.id, cutoff, SWEEP_PAGE];
      let extra = "";
      if (pos) { args.push(pos.created_at, pos.id); extra = " AND (created_at, recording_sid) > ($4::timestamptz, $5)"; }
      const { rows } = await cx.pool.query(`SELECT * FROM call_recordings WHERE sub_account_id = $1 AND created_at < $2${extra} ORDER BY created_at, recording_sid LIMIT $3`, args);
      if (!rows.length) { done = true; break; }
      scanned += rows.length;
      const due = [];
      for (const r of rows) {
        if (PENDING_STATUSES.includes(r.status)) acc.in_progress += 1;
        else if (r.legal_hold) acc.held += 1;
        else due.push(r);
      }
      const res = await removeRecordings(cx, sub.id, due);
      acc.deleted.push(...res.deleted);
      acc.failed += res.failed.length;
      const lastRow = rows[rows.length - 1];
      pos = { created_at: lastRow.created_at.toISOString(), id: lastRow.recording_sid };
      if (rows.length < SWEEP_PAGE) done = true;
    }
    if (done) delete positions[sub.id];
    else positions[sub.id] = pos;
    summary.accounts += 1;
    summary.deleted += acc.deleted.length;
    summary.failed += acc.failed;
    summary.held += acc.held;
    summary.in_progress += acc.in_progress;
    if (acc.deleted.length || acc.failed) {
      await writeAudit(cx.pool, {
        agencyId: sub.agency_id, subAccountId: sub.id, actor: { type: "system", id: "recordings", name: "Recording retention" }, action: "subaccount.recordings_retention_purged",
        targetType: "sub_account", targetId: sub.id, summary: `Retention (${days} days): ${acc.deleted.length} recording${acc.deleted.length === 1 ? "" : "s"} deleted`,
        metadata: { retention_days: days, deleted: acc.deleted.length, failed: acc.failed, held: acc.held, in_progress: acc.in_progress, deleted_sids: acc.deleted.slice(0, 20) },
      });
    }
  }
  await saveState(cx.pool, "sweep_retention", { next_account_id: nextAccount, positions, updated_at: new Date(now).toISOString() });
  return summary;
}

/** Daily after 03:30 UTC, once per UTC day, one worker at a time (advisory lock). */
export function startRecordingsWorker(cx, { log = () => {}, everyMs = 10 * 60 * 1000, now = () => Date.now() } = {}) {
  let timer = null;
  let stopped = false;
  const tick = async () => {
    try {
      const t = new Date(now());
      const day = t.toISOString().slice(0, 10);
      if (t.getUTCHours() * 60 + t.getUTCMinutes() >= 210) {
        const c = await cx.pool.connect();
        try {
          const { rows } = await c.query("SELECT pg_try_advisory_lock(hashtext('recordings_sweep')) AS ok");
          if (rows[0].ok) {
            try {
              const st = await loadState(c, "sweep_daily");
              if (st.day !== day) {
                const r = await runRetentionSweep(cx, { now: now() });
                await saveState(c, "sweep_daily", { day, result: r });
                log(`[recordings] sweep ${day}: ${JSON.stringify(r)}`);
              }
            } finally {
              await c.query("SELECT pg_advisory_unlock(hashtext('recordings_sweep'))");
            }
          }
        } finally {
          c.release();
        }
      }
    } catch (err) {
      log(`[recordings] sweep failed: ${err.message}`);
    }
    if (!stopped) timer = setTimeout(tick, everyMs);
  };
  timer = setTimeout(tick, 5000);
  return { stop() { stopped = true; clearTimeout(timer); }, tick };
}

/* ---- routes ---------------------------------------------------------------------------------------------------- */

const VIEW = { module: "conversations", action: "view" };
const audioName = (rec) => {
  const who = String(rec.contact_name || rec.from_number || "recording").replace(/[^A-Za-z0-9+_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "recording";
  const d = (rec.created_at instanceof Date ? rec.created_at : new Date(rec.created_at || Date.now())).toISOString().slice(0, 16).replace(/[T:]/g, "-");
  return `${rec.kind === "voicemail" ? "voicemail" : "call"}-${who}-${d}.mp3`;
};

/** Plays / downloads are audited once per person, recording, UTC day and kind (the fixed id dedupes). */
export async function auditPlayback(pool, { accountId, agencyId, uid, actor, rec, dl }) {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  await writeAudit(pool, {
    agencyId, subAccountId: accountId, actor, action: dl ? "subaccount.recording_downloaded" : "subaccount.recording_played",
    targetType: "call_recording", targetId: rec.recording_sid, documentName: rec.contact_name || rec.from_number || null,
    summary: `${dl ? "Downloaded" : "Played"} a call recording`, metadata: { call_sid: rec.call_sid || null, kind: rec.kind },
  }, { id: `${dl ? "dl" : "play"}_${uid}_${rec.recording_sid}_${day}`, replace: false });
}

async function streamAudio(cx, reply, rec, { dl }) {
  const resolve = credResolver(cx, rec.sub_account_id);
  const r = await resolve(rec);
  if (r.error) return reply.code(412).send({ error: { code: "failed-precondition", message: r.error } });
  const upstream = await cx.twilioFor(r.cred).fetchRecordingMedia(rec.recording_sid);
  if (upstream.status === 404) return reply.code(404).send({ error: { code: "not-found", message: "This recording is no longer available from Twilio." } });
  if (!upstream.ok) return reply.code(502).send({ error: { code: "unavailable", message: "Could not fetch the recording from Twilio." } });
  const buf = Buffer.from(await upstream.arrayBuffer());
  reply.header("content-type", upstream.headers.get("content-type") || "audio/mpeg").header("cache-control", "private, no-store").header("x-content-type-options", "nosniff");
  if (dl) reply.header("content-disposition", `attachment; filename="${audioName(rec)}"`);
  return reply.send(buf);
}

export function recordingRoutes(api, { pool, HttpError, guard, cx, secret }) {
  const getRow = async (accountId, sid) => (await pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1 AND sub_account_id = $2", [sid, accountId])).rows[0] || null;
  const listenGuard = async (req, accountId) => {
    const ctx = await guard(req, accountId, VIEW);
    if (!canAccessRecordings(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "You do not have permission to access call recordings.");
    return ctx;
  };
  const adminGuard = async (req, accountId, write = true) => {
    if (typeof accountId === "string" && accountId.startsWith("agency_default")) throw new HttpError(400, "invalid-argument", "Recording settings belong to a sub-account.");
    return guard(req, accountId, { module: "conversations", action: write ? "edit" : "view", admin: true });
  };
  const sidOk = (sid) => {
    if (!M.RECORDING_SID_RE.test(String(sid || ""))) throw new InputError("Invalid recording id.");
    return String(sid);
  };

  api.get("/accounts/:accountId/recordings", async (req) => {
    const ctx = await listenGuard(req, req.params.accountId);
    const r = await listRecordings(pool, ctx.accountId, filtersOf(req.query), { cursor: req.query?.cursor || null, limit: req.query?.limit });
    return { recordings: r.items, nextCursor: r.nextCursor };
  });

  api.get("/accounts/:accountId/recordings/stats", async (req) => {
    const ctx = await listenGuard(req, req.params.accountId);
    return recordingStats(pool, ctx.accountId, filtersOf(req.query));
  });

  api.get("/accounts/:accountId/recordings/:sid", async (req) => {
    const sid = sidOk(req.params.sid);
    const ctx = await listenGuard(req, req.params.accountId);
    const row = await getRow(ctx.accountId, sid);
    if (!row) throw new HttpError(404, "not-found", "Recording not found.");
    const act = row.call_sid ? await repo.getActivity(pool, ctx.accountId, `call_${row.call_sid}`) : null;
    return {
      recording: repo.recordingDoc(row),
      call: act ? { disposition: typeof act.data?.disposition === "string" ? act.data.disposition : "", notes: typeof act.data?.notes === "string" ? act.data.notes : "" } : null,
    };
  });

  api.get("/accounts/:accountId/recordings/:sid/link", async (req) => {
    const sid = sidOk(req.params.sid);
    const ctx = await listenGuard(req, req.params.accountId);
    if (!secret) throw new HttpError(412, "failed-precondition", "Recording links need CREDENTIALS_KEY on this server.");
    const row = await getRow(ctx.accountId, sid);
    if (!row) throw new HttpError(404, "not-found", "Recording not found.");
    if (!cx.rateLimit.take(`recording_audio:${ctx.uid}`, 60)) throw new HttpError(429, "resource-exhausted", "Too many recordings opened. Try again in a minute.");
    const dl = req.query?.dl === "1" || req.query?.dl === "true";
    const exp = Date.now() + LINK_TTL_MS;
    const q = new URLSearchParams({ a: ctx.accountId, u: ctx.uid, ...(dl ? { dl: "1" } : {}), e: String(exp), s: signAudio(secret, { sid, accountId: ctx.accountId, uid: ctx.uid, dl, exp }) });
    await auditPlayback(pool, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, uid: ctx.uid, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, rec: row, dl });
    return { url: `/v1/public/recordings/${sid}/audio?${q}`, expires_at: new Date(exp).toISOString() };
  });

  /* callables (Firebase payloads) */

  api.post("/callables/saveRecordingSettings", async (req) => {
    const d = req.body || {};
    const ctx = await adminGuard(req, d.accountId);
    const next = validateRecordingSettingsInput(d.settings);
    if (!cx.rateLimit.take(`recording_settings:${ctx.accountId}`, 20)) throw new HttpError(429, "resource-exhausted", "Too many changes. Try again in a minute.");
    const patch = { call_recording_mode: next.mode, call_recording_notice: next.notice, call_recording_notice_text: next.noticeText, call_recording_retention_days: next.retentionDays };
    const changed = await withTx(pool, ctx.actor, async (db) => {
      const { rows } = await db.query("SELECT settings FROM sub_accounts WHERE id = $1 FOR UPDATE", [ctx.accountId]);
      const before = rows[0]?.settings || {};
      const keys = Object.keys(patch).filter((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(patch[k]));
      if (keys.length) {
        await db.query("UPDATE sub_accounts SET settings = coalesce(settings, '{}'::jsonb) || $2::jsonb, updated_at = now() WHERE id = $1", [ctx.accountId, JSON.stringify(patch)]);
        await writeAudit(db, {
          agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "subaccount.recording_settings_changed",
          targetType: "sub_account", targetId: ctx.accountId, summary: "Changed call recording settings",
          metadata: { before: Object.fromEntries(Object.keys(patch).map((k) => [k, before[k] ?? null])), after: patch, changed: keys },
        });
      }
      return keys;
    });
    return { success: true, changed, settings: next };
  });

  api.post("/callables/deleteCallRecording", async (req) => {
    const d = req.body || {};
    const ctx = await adminGuard(req, d.accountId);
    const sids = [...new Set((Array.isArray(d.recordingSids) ? d.recordingSids : d.recordingSid ? [d.recordingSid] : []).map(String))];
    if (!sids.length || sids.length > MAX_BULK_DELETE) throw new InputError(`Pick 1 to ${MAX_BULK_DELETE} recordings.`);
    for (const s of sids) sidOk(s);
    if (!cx.rateLimit.take(`recording_delete:${ctx.accountId}`, 30)) throw new HttpError(429, "resource-exhausted", "Too many deletes. Try again in a minute.");
    const { rows } = await pool.query("SELECT * FROM call_recordings WHERE recording_sid = ANY ($1::text[])", [sids]);
    if (rows.some((r) => r.sub_account_id !== ctx.accountId)) throw new HttpError(403, "permission-denied", "That recording belongs to another account.");
    if (!rows.length) return { success: true, deleted: 0, deletedSids: [], failed: [], held: [], unverified: [] };
    if (rows.every((r) => r.legal_hold)) throw new HttpError(412, "failed-precondition", rows.length > 1 ? LEGAL_HOLD_MANY : LEGAL_HOLD_MESSAGE);
    const res = await removeRecordings(cx, ctx.accountId, rows, ctx.actor);
    await writeAudit(pool, {
      agencyId: ctx.subAccount?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, action: "subaccount.recording_deleted",
      targetType: "call_recording", targetId: res.deleted.length === 1 ? res.deleted[0] : null, summary: `Deleted ${res.deleted.length} call recording${res.deleted.length === 1 ? "" : "s"}`,
      metadata: { deleted_sids: res.deleted, failed_sids: res.failed.map((f) => f.recordingSid), held_sids: res.held, unverified_sids: res.unverified },
    });
    return { success: res.failed.length === 0, deleted: res.deleted.length, deletedSids: res.deleted, failed: res.failed, held: res.held, unverified: res.unverified };
  });

  api.post("/callables/setRecordingLegalHold", async (req) => {
    const d = req.body || {};
    const ctx = await adminGuard(req, d.accountId);
    const sid = sidOk(d.recordingSid);
    if (typeof d.hold !== "boolean") throw new InputError("hold must be true or false.");
    const reason = typeof d.reason === "string" ? d.reason.trim().slice(0, LEGAL_HOLD_REASON_MAX) : "";
    if (!cx.rateLimit.take(`recording_legal_hold:${ctx.accountId}`, 30)) throw new HttpError(429, "resource-exhausted", "Too many changes. Try again in a minute.");
    const nowIso = new Date().toISOString();
    const out = await withTx(pool, ctx.actor, async (db) => {
      const row = (await db.query("SELECT * FROM call_recordings WHERE recording_sid = $1 FOR UPDATE", [sid])).rows[0];
      if (!row || row.sub_account_id !== ctx.accountId) throw new HttpError(404, "not-found", "Recording not found.");
      const sub = (await db.query("SELECT id, agency_id, lifecycle_status FROM sub_accounts WHERE id = $1 FOR UPDATE", [ctx.accountId])).rows[0];
      if (d.hold && (!sub || sub.lifecycle_status === "pending_deletion")) {
        throw new HttpError(412, "failed-precondition", "This account is scheduled for deletion. Undo the deletion first, then place the hold: a recording on legal hold has to stay reachable.");
      }
      const prevReason = row.data?.legal_hold_reason || null;
      if (row.legal_hold === d.hold && (!d.hold || (prevReason || "") === reason)) {
        return { changed: false, legal_hold: row.legal_hold, legal_hold_reason: prevReason };
      }
      const email = ctx.token?.email || ctx.profile?.email || null;
      const patch = d.hold
        ? { legal_hold_reason: reason || null, legal_hold_set_at: nowIso, legal_hold_set_by: ctx.uid, legal_hold_set_by_email: email }
        : { legal_hold_reason: null, legal_hold_released_at: nowIso, legal_hold_released_by: ctx.uid, legal_hold_released_by_email: email };
      await db.query("UPDATE call_recordings SET legal_hold = $2, data = data || $3::jsonb, updated_at = now() WHERE recording_sid = $1", [sid, d.hold, JSON.stringify(patch)]);
      // the fence against a deletion being scheduled at the same moment (lifecycle checks legal holds in its transaction)
      if (d.hold) await db.query("UPDATE sub_accounts SET data = data || jsonb_build_object('legal_hold_changed_at', $2::text), updated_at = now() WHERE id = $1", [ctx.accountId, nowIso]);
      await writeAudit(db, {
        agencyId: sub?.agency_id, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token },
        action: d.hold ? "subaccount.recording_legal_hold_set" : "subaccount.recording_legal_hold_released", targetType: "call_recording", targetId: sid,
        summary: d.hold ? "Placed a call recording on legal hold" : "Released the legal hold on a call recording",
        metadata: { reason: reason || null, previous_reason: prevReason, call_sid: row.call_sid || null },
      });
      return { changed: true, legal_hold: d.hold, ...patch };
    });
    return { success: true, ...out };
  });
}

/** The signed link's audio (no sign-in: the signature names the person it was made for). */
export function recordingPublicRoutes(app, { pool, cx, secret }) {
  app.get("/v1/public/recordings/:sid/audio", async (req, reply) => {
    const sid = String(req.params.sid || "");
    const q = { ...(req.query || {}), sid };
    if (!M.RECORDING_SID_RE.test(sid) || !validAudioSignature(secret, q)) return reply.code(403).send({ error: { code: "permission-denied", message: "This recording link has expired. Open the recording again." } });
    const row = (await pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1 AND sub_account_id = $2", [sid, String(q.a)])).rows[0];
    if (!row) return reply.code(404).send({ error: { code: "not-found", message: "Recording not found." } });
    return streamAudio(cx, reply, row, { dl: q.dl === "1" });
  });
}

/** The signing secret of audio links, derived from CREDENTIALS_KEY (never the key itself). */
export const audioSecretFrom = (credentialsKey) => (credentialsKey ? createHmac("sha256", String(credentialsKey)).update("nirantar-recording-audio-v1").digest() : null);
