/**
 * Power dialer: a person's calling session, contact after contact, one call at a time, placed by THEIR browser phone
 * (src/components/Dialer.jsx). This file keeps the queue; it never places a call itself. Migration 999zzzzb.
 *
 *   GET   /accounts/:a/dialer-sessions[?all=1]         { sessions } the caller's own (admins: everybody's with all=1)
 *   POST  /accounts/:a/dialer-sessions { contact_ids | spec, name, script, settings }  -> { session, excluded, more }
 *   GET   /accounts/:a/dialer-sessions/:id             { session, current, items }   (owner; admins may look)
 *   PATCH /accounts/:a/dialer-sessions/:id { status: active | paused | finished, name, script, settings }
 *   POST  /accounts/:a/dialer-sessions/:id/next { tab, take_over }    takes the next contact (or the one in hand)
 *   POST  /accounts/:a/dialer-sessions/:id/items/:item/dial { tab, attempt, confirm: ["hours", "recent"] }
 *         -> { ok: true, number } the browser may call now, or { ok: false, reason } (see checkCall)
 *   POST  /accounts/:a/dialer-sessions/:id/items/:item/outcome { tab, disposition, note, callback_at, call_sid } | { tab, skip: true }
 * All but the list answer with { session, current, items } too.
 *
 * Never twice: `next` gives one contact to one tab under a lock on the session; `dial` counts the call up and refuses
 * a second tab (or a doubled click) that names an old count. The voice-outbound webhook checks Do Not Disturb, caller
 * ID, recording and billing again when Twilio asks.
 */
import { withTx } from "../db/tx.js";
import { isAdminOf } from "../auth/permissions.js";
import { InputError, contactDoc } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { getContact, whereFor } from "../repo/contacts.js";
import { readSelection, SelectionError } from "./bulkAudience.js";
import { callRefusal } from "./access.js";
import * as repo from "./repo.js";
import * as M from "./model.js";

const VIEW = { module: "conversations", action: "view" };
const WRITE = { module: "conversations", action: "edit" };
export const MAX_SESSION_CONTACTS = 500;
/** Contacts looked at to fill a session (a filter on a large sub-account is never read to the end). */
const MAX_CANDIDATES = 2000;
export const DEFAULT_SETTINGS = { auto_next: true, countdown: 5, hours_from: "08:00", hours_to: "21:00", recent_hours: 24 };

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const nameOf = (c) => `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.company_name || c?.phone || "";
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The settings of a request over `base`; numbers are kept inside their limits. */
export function cleanSettings(raw, base = DEFAULT_SETTINGS) {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const num = (v, min, max, old) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? old : Math.max(min, Math.min(max, Math.round(Number(v)))));
  const out = {
    auto_next: typeof s.auto_next === "boolean" ? s.auto_next : base.auto_next,
    countdown: num(s.countdown, 3, 60, base.countdown),
    hours_from: s.hours_from === undefined ? base.hours_from : String(s.hours_from),
    hours_to: s.hours_to === undefined ? base.hours_to : String(s.hours_to),
    recent_hours: num(s.recent_hours, 0, 720, base.recent_hours),
  };
  if (!HHMM.test(out.hours_from) || !HHMM.test(out.hours_to) || out.hours_from >= out.hours_to) throw new InputError("The calling hours are not valid.");
  return out;
}

const validZone = (tz) => {
  if (typeof tz !== "string" || !tz.trim()) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() }); return tz.trim(); } catch { return null; }
};
/** The contact's time zone when known, else the sub-account's, else UTC. */
export const zoneFor = (contact, accountZone) => validZone(contact?.address?.timezone) || validZone(contact?.extra?.timezone) || validZone(accountZone) || "UTC";

/** "HH:MM" (24 h) of `at` in a time zone. */
export const localTime = (at, tz) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
export const insideHours = (at, tz, { hours_from: from, hours_to: to }) => { const t = localTime(at, tz); return t >= from && t < to; };

/** Why this contact can't be called at all, or null. `onlyUid`: the person sees only contacts assigned to them. */
export function callBlock(contact, onlyUid = null) {
  if (!contact || contact.deleted_at) return "deleted";
  if (onlyUid && contact.assigned_to !== onlyUid) return "not_visible";
  const digits = M.tailOf(contact.phone || "");
  if (digits.length < 7) return "no_phone";
  if (contact.dnd === true || M.isChannelDnd(contact, "calls")) return "dnd";
  return null;
}

export function powerDialerRoutes(api, { pool, HttpError, guard, now = () => new Date() }) {
  const base = "/accounts/:accountId/dialer-sessions";
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const notFound = () => { throw new HttpError(404, "not-found", "This calling session does not exist."); };

  /** The sub-account guard plus "Make calls" (Settings > My Staff). */
  async function enter(req, need) {
    const ctx = await guard(req, req.params.accountId, need);
    const why = callRefusal(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    if (why) throw new HttpError(403, "permission-denied", why);
    ctx.admin = isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    return ctx;
  }

  /** The session when the caller owns it (reads: or is an admin). Writes lock the row: one change at a time. */
  async function sessionFor(db, ctx, id, { write = false } = {}) {
    const { rows } = isId(id)
      ? await db.query(`SELECT * FROM power_dialer_sessions WHERE id = $1 AND sub_account_id = $2${write ? " FOR UPDATE" : ""}`, [id, ctx.accountId])
      : { rows: [] };
    const s = rows[0];
    if (!s || (s.owner_id !== ctx.uid && !ctx.admin)) notFound();
    if (write && s.owner_id !== ctx.uid) throw new HttpError(403, "permission-denied", "Only the person who made this calling session can use it.");
    return s;
  }

  const COUNTS = `count(*)::int AS total, count(*) FILTER (WHERE status = 'done')::int AS done, count(*) FILTER (WHERE status = 'skipped')::int AS skipped,
    count(*) FILTER (WHERE status IN ('pending', 'calling'))::int AS waiting`;
  const sessionDoc = (s, c = {}) => ({
    id: s.id, name: s.name, status: s.status, owner_id: s.owner_id, owner_name: s.owner_name, script: s.script, settings: { ...DEFAULT_SETTINGS, ...s.settings },
    excluded: s.excluded || {}, created_at: iso(s.created_at), updated_at: iso(s.updated_at), finished_at: iso(s.finished_at),
    total: c.total || 0, done: c.done || 0, skipped: c.skipped || 0, waiting: c.waiting || 0,
  });

  /** What the page shows: the session, the contact in hand (with details and last notes), and the whole list. */
  async function state(db, ctx, id) {
    const s = await sessionFor(db, ctx, id);
    const { rows } = await db.query(
      `SELECT i.*, c.first_name, c.last_name, c.company_name, c.phone, c.deleted_at, c.assigned_to
         FROM power_dialer_items i LEFT JOIN contacts c ON c.id = i.contact_id AND c.sub_account_id = i.sub_account_id
        WHERE i.session_id = $1 ORDER BY i.seq`,
      [s.id],
    );
    const items = rows.map((r) => {
      const hidden = Boolean(ctx.onlyAssignedUid && r.assigned_to !== ctx.onlyAssignedUid);
      return {
        id: r.id, seq: r.seq, status: r.status, contact_id: hidden ? null : r.contact_id, name: hidden ? "" : nameOf(r), phone: hidden ? "" : r.phone || "",
        disposition: r.disposition, note: hidden ? "" : r.note, skip_reason: r.skip_reason, callback_at: iso(r.callback_at), done_at: iso(r.done_at),
      };
    });
    const n = (st) => items.filter((i) => i.status === st).length;
    const held = rows.find((r) => r.status === "calling");
    let current = null;
    if (held) {
      const contact = await getContact(db, ctx.accountId, held.contact_id, { includeDeleted: true });
      const seen = contact && !(ctx.onlyAssignedUid && contact.assigned_to !== ctx.onlyAssignedUid);
      const notes = seen
        ? (await db.query("SELECT id, body, created_at FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND type = 'note' ORDER BY created_at DESC LIMIT 3", [ctx.accountId, held.contact_id])).rows
        : [];
      current = {
        id: held.id, tab: held.tab, attempts: held.attempts, dialed_at: iso(held.dialed_at), contact: seen ? contactDoc(contact) : null,
        notes: notes.map((x) => ({ id: x.id, body: String(x.body || "").slice(0, 1000), created_at: iso(x.created_at) })),
      };
    }
    return { session: sessionDoc(s, { total: items.length, done: n("done"), skipped: n("skipped"), waiting: n("pending") + n("calling") }), current, items };
  }

  const touch = (db, id) => db.query("UPDATE power_dialer_sessions SET updated_at = now() WHERE id = $1", [id]);
  const skipItem = (db, id, reason) => db.query("UPDATE power_dialer_items SET status = 'skipped', skip_reason = $2, done_at = now(), tab = NULL WHERE id = $1", [id, reason]);
  const accountZone = async (db, accountId) => (await db.query("SELECT timezone FROM sub_accounts WHERE id = $1", [accountId])).rows[0]?.timezone;

  /* ---- sessions ---- */

  api.get(base, async (req) => {
    const ctx = await enter(req, VIEW);
    const all = ctx.admin && req.query?.all === "1";
    return tx(ctx, async (db) => {
      const { rows } = await db.query(
        `SELECT s.*, c.* FROM power_dialer_sessions s
           CROSS JOIN LATERAL (SELECT ${COUNTS} FROM power_dialer_items i WHERE i.session_id = s.id) c
          WHERE s.sub_account_id = $1 AND ($2::text IS NULL OR s.owner_id = $2) ORDER BY s.created_at DESC LIMIT 50`,
        [ctx.accountId, all ? null : ctx.uid],
      );
      return { sessions: rows.map((r) => sessionDoc(r, r)) };
    });
  });

  /** The contacts a request names, best first, at most MAX_CANDIDATES. -> { rows, missing, more } */
  async function candidates(db, ctx, body) {
    const picked = [body.contact_ids, body.spec].filter((x) => x !== undefined && x !== null);
    if (picked.length !== 1) throw new InputError("Pick the contacts to call first.");
    let sel;
    try {
      sel = await readSelection({ contactIds: body.contact_ids, spec: body.spec }, { db, accountId: ctx.accountId });
    } catch (err) {
      if (err instanceof SelectionError) throw new InputError("Pick the contacts to call first.");
      throw err;
    }
    if (sel.kind === "ids") {
      const ids = sel.ids.slice(0, MAX_CANDIDATES);
      const { rows } = await db.query(
        `SELECT c.id, c.phone, c.dnd, c.dnd_settings, c.assigned_to, c.deleted_at FROM unnest($2::text[]) WITH ORDINALITY u(id, ord)
           JOIN contacts c ON c.id = u.id AND c.sub_account_id = $1 ORDER BY u.ord`,
        [ctx.accountId, ids],
      );
      return { rows, missing: ids.length - rows.length, more: sel.ids.length > ids.length };
    }
    const { sql, p } = whereFor(ctx.accountId, sel.filters, undefined, { onlyAssignedUid: ctx.onlyAssignedUid });
    const { rows } = await db.query(
      `SELECT c.id, c.phone, c.dnd, c.dnd_settings, c.assigned_to, c.deleted_at FROM contacts c WHERE ${sql} ORDER BY c.created_at DESC, c.id DESC LIMIT ${MAX_CANDIDATES + 1}`,
      p.values,
    );
    return { rows: rows.slice(0, MAX_CANDIDATES), missing: 0, more: rows.length > MAX_CANDIDATES };
  }

  api.post(base, async (req, reply) => {
    const ctx = await enter(req, WRITE);
    const b = req.body || {};
    const out = await tx(ctx, async (db) => {
      const settings = cleanSettings(b.settings);
      const found = await candidates(db, ctx, b);
      const excluded = found.missing ? { deleted: found.missing } : {};
      const numbers = new Set();
      const ids = [];
      let more = found.more;
      for (const c of found.rows) {
        if (ids.length >= MAX_SESSION_CONTACTS) { more = true; break; }
        const tail = M.tailOf(c.phone || "");
        const why = callBlock(c, ctx.onlyAssignedUid) || (numbers.has(tail) ? "duplicate" : null);
        if (why) { excluded[why] = (excluded[why] || 0) + 1; continue; }
        numbers.add(tail);
        ids.push(c.id);
      }
      if (!ids.length) {
        throw Object.assign(new HttpError(412, "failed-precondition", "None of these contacts can be called."), { details: { excluded } });
      }
      const id = newId();
      const { rows } = await db.query(
        `INSERT INTO power_dialer_sessions (id, sub_account_id, owner_id, owner_name, name, script, settings, excluded) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
        [id, ctx.accountId, ctx.uid, String(ctx.actor.name || "").slice(0, 120), String(b.name || "").trim().slice(0, 120), String(b.script || "").slice(0, 10000), JSON.stringify(settings), JSON.stringify(excluded)],
      );
      await db.query(
        `INSERT INTO power_dialer_items (id, session_id, sub_account_id, owner_id, contact_id, seq)
         SELECT u.item, $1, $2, $3, u.contact, u.seq FROM unnest($4::text[], $5::text[]) WITH ORDINALITY u(item, contact, seq)`,
        [id, ctx.accountId, ctx.uid, ids.map(() => newId()), ids],
      );
      return { session: sessionDoc(rows[0], { total: ids.length, waiting: ids.length }), excluded, more };
    });
    return reply.code(201).send(out);
  });

  api.get(`${base}/:id`, async (req) => {
    const ctx = await enter(req, VIEW);
    return tx(ctx, (db) => state(db, ctx, req.params.id));
  });

  api.patch(`${base}/:id`, async (req) => {
    const ctx = await enter(req, WRITE);
    const b = req.body || {};
    return tx(ctx, async (db) => {
      const s = await sessionFor(db, ctx, req.params.id, { write: true });
      const status = ["active", "paused", "finished"].includes(b.status) ? b.status : s.status;
      await db.query(
        `UPDATE power_dialer_sessions SET status = $2, name = $3, script = $4, settings = $5, updated_at = now(),
                finished_at = CASE WHEN $2 = 'finished' THEN coalesce(finished_at, now()) END WHERE id = $1`,
        [s.id, status, b.name === undefined ? s.name : String(b.name).trim().slice(0, 120), b.script === undefined ? s.script : String(b.script).slice(0, 10000),
          JSON.stringify(b.settings === undefined ? s.settings : cleanSettings(b.settings, { ...DEFAULT_SETTINGS, ...s.settings }))],
      );
      // Ended, or paused before the contact in hand was called: it goes back in line (after a call it waits for its outcome).
      if (status === "finished") await db.query("UPDATE power_dialer_items SET status = CASE WHEN attempts > 0 THEN 'done' ELSE 'pending' END, done_at = CASE WHEN attempts > 0 THEN now() END, tab = NULL WHERE session_id = $1 AND status = 'calling'", [s.id]);
      else if (status === "paused") await db.query("UPDATE power_dialer_items SET status = 'pending', tab = NULL WHERE session_id = $1 AND status = 'calling' AND attempts = 0", [s.id]);
      return state(db, ctx, s.id);
    });
  });

  /* ---- calling ---- */

  const tabOf = (b) => { const t = String(b?.tab || "").slice(0, 64); if (!t) throw new InputError("tab is required."); return t; };
  const otherTab = () => { throw new HttpError(409, "aborted", "This calling session is open in another tab."); };
  const mustBeActive = (s) => { if (s.status !== "active") throw new HttpError(412, "failed-precondition", "Start the calling session first."); };

  api.post(`${base}/:id/next`, async (req) => {
    const ctx = await enter(req, WRITE);
    const tab = tabOf(req.body);
    return tx(ctx, async (db) => {
      const s = await sessionFor(db, ctx, req.params.id, { write: true });
      mustBeActive(s);
      // two sessions of one person must not both take a contact: the same lock for all of them
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`power_dialer:${ctx.accountId}:${ctx.uid}`]);
      const { rows: held } = await db.query("SELECT * FROM power_dialer_items WHERE sub_account_id = $1 AND owner_id = $2 AND status = 'calling'", [ctx.accountId, ctx.uid]);
      if (held[0] && held[0].session_id !== s.id) throw new HttpError(409, "failed-precondition", "You are in the middle of a call in another calling session. Finish that one first.");
      if (held[0]) {
        if (held[0].tab !== tab) {
          if (req.body?.take_over !== true) otherTab();
          await db.query("UPDATE power_dialer_items SET tab = $2 WHERE id = $1", [held[0].id, tab]);
        }
        return state(db, ctx, s.id);
      }
      for (;;) {
        const { rows } = await db.query("SELECT * FROM power_dialer_items WHERE session_id = $1 AND status = 'pending' ORDER BY seq LIMIT 1", [s.id]);
        if (!rows[0]) {
          await db.query("UPDATE power_dialer_sessions SET status = 'finished', finished_at = now(), updated_at = now() WHERE id = $1", [s.id]);
          break;
        }
        // changed since the session was made (Do Not Disturb, deleted, no phone, given to someone else): leave out
        const why = callBlock(await getContact(db, ctx.accountId, rows[0].contact_id, { includeDeleted: true }), ctx.onlyAssignedUid);
        if (why) { await skipItem(db, rows[0].id, why); continue; }
        await db.query("UPDATE power_dialer_items SET status = 'calling', tab = $2, attempts = 0 WHERE id = $1", [rows[0].id, tab]);
        await touch(db, s.id);
        break;
      }
      return state(db, ctx, s.id);
    });
  });

  /** The contact in this tab's hands. */
  async function heldItem(db, ctx, s, req) {
    const tab = tabOf(req.body);
    const { rows } = await db.query("SELECT * FROM power_dialer_items WHERE id = $1 AND session_id = $2 FOR UPDATE", [String(req.params.item), s.id]);
    if (!rows[0] || rows[0].status !== "calling") throw new HttpError(409, "aborted", "This contact is already done in this calling session.");
    if (rows[0].tab !== tab) otherTab();
    return rows[0];
  }

  api.post(`${base}/:id/items/:item/dial`, async (req) => {
    const ctx = await enter(req, WRITE);
    const b = req.body || {};
    const confirmed = Array.isArray(b.confirm) ? b.confirm : [];
    return tx(ctx, async (db) => {
      const s = await sessionFor(db, ctx, req.params.id, { write: true });
      mustBeActive(s);
      const item = await heldItem(db, ctx, s, req);
      if (Number(b.attempt) !== item.attempts) otherTab();
      const contact = await getContact(db, ctx.accountId, item.contact_id, { includeDeleted: true });
      const why = callBlock(contact, ctx.onlyAssignedUid);
      if (why) {
        await skipItem(db, item.id, why);
        return { ok: false, reason: why, skipped: true, ...(await state(db, ctx, s.id)) };
      }
      const set = { ...DEFAULT_SETTINGS, ...s.settings };
      const at = now();
      const tz = zoneFor(contact, await accountZone(db, ctx.accountId));
      if (!insideHours(at, tz, set) && !confirmed.includes("hours")) {
        return { ok: false, reason: "hours", local_time: localTime(at, tz), timezone: tz, ...(await state(db, ctx, s.id)) };
      }
      if (set.recent_hours > 0 && item.attempts === 0 && !confirmed.includes("recent")) {
        const { rows } = await db.query(
          `SELECT max(created_at) AS at FROM activities WHERE sub_account_id = $1 AND party_digits = crm_party_digits('outbound', NULL, $2) AND type = 'call'
              AND direction = 'outbound' AND created_at > $3::timestamptz - make_interval(hours => $4)`,
          [ctx.accountId, contact.phone, at.toISOString(), set.recent_hours],
        );
        if (rows[0]?.at) return { ok: false, reason: "recent", called_at: iso(rows[0].at), ...(await state(db, ctx, s.id)) };
      }
      await db.query("UPDATE power_dialer_items SET attempts = attempts + 1, dialed_at = now() WHERE id = $1", [item.id]);
      await touch(db, s.id);
      return { ok: true, number: contact.phone, ...(await state(db, ctx, s.id)) };
    });
  });

  /** The call record the voice webhook wrote for this item: the CallSid the browser saw, else the last one to that number. */
  async function callOf(db, ctx, item, contact, callSid) {
    if (/^CA[0-9a-fA-F]{32}$/.test(String(callSid || ""))) {
      const a = await repo.getActivity(db, ctx.accountId, `call_${callSid}`);
      if (a && a.sender_id === ctx.uid) return a;
    }
    if (!item.dialed_at) return null;
    const { rows } = await db.query(
      `SELECT * FROM activities WHERE sub_account_id = $1 AND party_digits = crm_party_digits('outbound', NULL, $2) AND type = 'call' AND direction = 'outbound'
          AND sender_id = $3 AND created_at >= $4 ORDER BY created_at DESC LIMIT 1`,
      [ctx.accountId, contact?.phone || "", ctx.uid, item.dialed_at],
    );
    return rows[0] || null;
  }

  /** "Call back at ...": a call task for the agent (shown in Tasks and Conversations > Manual Actions). */
  async function callbackTask(db, ctx, contact, at, note) {
    const tz = validZone(await accountZone(db, ctx.accountId)) || "UTC";
    const part = (o) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(at);
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
    const name = nameOf(contact);
    await repo.insertActivity(db, {
      id: newId(), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contact.id, type: "task", direction: "internal",
      status: "pending", title: `Call back ${name}`, body: note, sender_id: ctx.uid,
      data: {
        task_type: "call", contact_name: name, due_date: day, due_time: part({ hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s/g, " "),
        assignee_id: ctx.uid, assigned_to: ctx.uid, assignee_name: ctx.actor.name || "", owner_email: ctx.profile?.email || ctx.token?.email || "", created_by: ctx.uid,
      },
    });
  }

  api.post(`${base}/:id/items/:item/outcome`, async (req) => {
    const ctx = await enter(req, WRITE);
    const b = req.body || {};
    return tx(ctx, async (db) => {
      const s = await sessionFor(db, ctx, req.params.id, { write: true });
      const item = await heldItem(db, ctx, s, req);
      const skip = b.skip === true;
      const disposition = String(b.disposition || "").trim().slice(0, 80);
      if (!skip && !disposition) throw new InputError("Pick how the call went.");
      const note = String(b.note || "").trim().slice(0, 20000);
      const callback = b.callback_at ? new Date(b.callback_at) : null;
      if (callback && Number.isNaN(callback.getTime())) throw new InputError("The call back time is not valid.");
      const contact = await getContact(db, ctx.accountId, item.contact_id);
      const call = item.attempts > 0 ? await callOf(db, ctx, item, contact, b.call_sid) : null;
      const said = disposition || (skip ? "" : null);
      if (call && (said || note)) {
        // the fields the dialer's own after-call form writes (POST /calls/log)
        await repo.patchActivity(db, ctx.accountId, call.id, { data: { ...(said ? { disposition: said } : {}), notes: note, updated_date: now().toISOString() } });
      } else if (!call && note && contact) {
        // no call reached the phone company: the note is kept on the contact
        await repo.insertActivity(db, {
          id: newId(), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contact.id, type: "note", direction: "internal",
          status: "completed", title: null, body: note, sender_id: ctx.uid, data: { created_by: ctx.uid },
        });
      }
      if (callback && !skip && contact) await callbackTask(db, ctx, contact, callback, note);
      await db.query(
        `UPDATE power_dialer_items SET status = $2, skip_reason = $3, disposition = $4, note = $5, call_sid = $6, callback_at = $7, done_at = now(), tab = NULL WHERE id = $1`,
        [item.id, skip ? "skipped" : "done", skip ? "agent" : null, disposition || null, note, call?.provider_sid || null, callback && !skip ? callback.toISOString() : null],
      );
      await db.query(
        `UPDATE power_dialer_sessions SET updated_at = now(),
                status = CASE WHEN EXISTS (SELECT 1 FROM power_dialer_items WHERE session_id = $1 AND status IN ('pending', 'calling')) THEN status ELSE 'finished' END,
                finished_at = CASE WHEN EXISTS (SELECT 1 FROM power_dialer_items WHERE session_id = $1 AND status IN ('pending', 'calling')) THEN NULL ELSE now() END WHERE id = $1`,
        [s.id],
      );
      return { logged: Boolean(call), ...(await state(db, ctx, s.id)) };
    });
  });
}
