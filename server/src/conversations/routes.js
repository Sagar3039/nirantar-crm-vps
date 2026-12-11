/**
 * Conversations API (signed-in, under /v1 of src/app.js; `guard` is the app's sub-account check). The browser uses it
 * for sub-accounts whose conversations the feature flag moved to PostgreSQL (src/lib/conversationsApiModel.js).
 *
 *   GET    /accounts/:a/conversations?filter=all|unread|starred|inbound|unassigned&filters=<json>&cursor&limit   inbox list (keyset)
 *   GET    /accounts/:a/conversations/unread-count                                               { unread }
 *   GET    /accounts/:a/conversations/:key/messages?cursor&limit        thread (key = contact id or n:<digits>)
 *   POST   /accounts/:a/conversations/:key/read { seenUpTo } | /unread | /star { starred } | /notes { body }
 *   GET    /accounts/:a/conversation-states?keys=a,b                    ConversationState docs (newest + starred + asked)
 *   GET    /accounts/:a/messages?contact_id&direction&numbers&unassigned&types&since&cursor&limit   message feed
 *   GET    /accounts/:a/messages/:id                                    one message + Message Info times
 *   POST   /accounts/:a/messages/patch { writes: [{ id, patch }] }      read flags the inbox keeps on messages
 *   POST   /accounts/:a/messages/sms                                    send SMS / MMS / WhatsApp (sendSms callable)
 *   PATCH  /accounts/:a/notes/:id { body }, DELETE /accounts/:a/notes/:id
 *   GET    /accounts/:a/scheduled-messages?contact_id, POST (create), PATCH /:id (update), POST /:id/cancel
 *   POST   /accounts/:a/jobs/conversations-delete { conversations: [{ contactIds, numbers }] }   server job
 *   GET    /accounts/:a/phone-system, PATCH /accounts/:a/phone-system (admins: assigned / default / WhatsApp number)
 *   POST   /accounts/:a/voice/token, POST /accounts/:a/voice/invoke { action, callSid, ... }
 *   POST   /accounts/:a/calls/log { callSid, patch | activity }        the dialer's after-call notes
 *   GET    /accounts/:a/recordings/:sid/audio[?dl=1]                    recording / voicemail audio (proxied)
 */
import { withTx } from "../db/tx.js";
import { authorize, checkLocks, isAdminOf } from "../auth/permissions.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { getContact } from "../repo/contacts.js";
import * as jobs from "../repo/jobs.js";
import { canAccessRecordings, canDeleteMessages, sendRefusal } from "./access.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { loadSlaConfig, withSla } from "./inbox.js";
import { performSmsSend, SendError } from "./send.js";
import { copyRecipients } from "../email/service.js";
import { callControl, voiceToken } from "./voice.js";
import { auditPlayback } from "../recordings/index.js";
import { canUseSubAccount, writeNotification } from "../admin/extras.js";
import * as tenancy from "../repo/tenancy.js";

const VIEW = { module: "conversations", action: "view" };
const WRITE = { module: "conversations", action: "edit" };
const MAX_CONVERSATIONS_DELETE = 500;
const arr = (v) => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);
const flag = (v) => v === "1" || v === "true" || v === true;

export function conversationsRoutes(api, { pool, HttpError, guard, cx }) {
  const actorOf = (ctx, source = "web") => ({ ...ctx.actor, source });
  const tx = (ctx, fn, source) => withTx(pool, actorOf(ctx, source), fn);
  const locked = (ctx) => {
    const r = checkLocks(ctx, { write: true });
    if (!r.ok) throw new HttpError(r.status, r.code, r.message);
  };
  const keyOf = (req) => M.parseConversationKey(req.params.key);
  const docs = (rows) => rows.map(repo.activityDoc);

  /* ---- inbox --------------------------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/conversations", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const q = req.query || {};
    const filters = M.parseConversationFilters(q.filters);
    const sla = await loadSlaConfig(pool, ctx.accountId);
    const r = await repo.listConversations(pool, ctx.accountId, { uid: ctx.uid, filter: q.filter || "all", cursor: q.cursor || null, limit: q.limit, contactIds: q.keys ? arr(q.keys).slice(0, 500) : null, filters, sla, sort: q.sort || "latest" });
    return { conversations: r.rows.map((row) => withSla(repo.conversationDoc(row), sla)), nextCursor: r.nextCursor };
  });

  api.get("/accounts/:accountId/conversations/unread-count", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return { unread: await repo.unreadCount(pool, ctx.accountId, ctx.uid) };
  });

  api.get("/accounts/:accountId/conversations/:key/messages", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const k = keyOf(req);
    const r = await repo.listThread(pool, ctx.accountId, { contactId: k.contactId, digits: k.digits, cursor: req.query?.cursor || null, limit: req.query?.limit });
    return { messages: docs(r.rows), nextCursor: r.nextCursor };
  });

  api.post("/accounts/:accountId/conversations/:key/read", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const k = keyOf(req);
    const seenUpTo = Number(req.body?.seenUpTo ?? Date.now());
    if (!Number.isFinite(seenUpTo) || seenUpTo < 0) throw new InputError("seenUpTo must be a message time in milliseconds.");
    return { state: repo.stateDoc(await tx(ctx, (db) => repo.markRead(db, ctx.accountId, k.key, ctx.uid, seenUpTo))) };
  });

  api.post("/accounts/:accountId/conversations/:key/unread", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const k = keyOf(req);
    return { state: repo.stateDoc(await tx(ctx, (db) => repo.markUnread(db, ctx.accountId, k.key))) };
  });

  api.post("/accounts/:accountId/conversations/:key/star", async (req) => {
    // Stars are personal: anyone who can open the inbox (viewers too, as in the Firebase rules) may star.
    const ctx = await guard(req, req.params.accountId, VIEW);
    const k = keyOf(req);
    return { state: repo.stateDoc(await tx(ctx, (db) => repo.setStar(db, ctx.accountId, k.key, ctx.uid, req.body?.starred !== false))) };
  });

  api.get("/accounts/:accountId/conversation-states", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const keys = req.query?.keys ? arr(req.query.keys).slice(0, 500) : null;
    const rows = await repo.listStates(pool, ctx.accountId, { uid: ctx.uid, keys, limit: req.query?.limit });
    return { states: rows.map(repo.stateDoc) };
  });

  /* ---- messages ------------------------------------------------------------------------------------------------ */

  api.get("/accounts/:accountId/messages", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const q = req.query || {};
    if (q.contact_id && !isId(q.contact_id)) throw new InputError("contact_id is invalid.");
    if (q.direction && !["inbound", "outbound", "internal"].includes(q.direction)) throw new InputError("direction must be inbound, outbound or internal.");
    const numbers = q.numbers ? arr(q.numbers).slice(0, 30) : null;
    const r = await repo.listMessages(pool, ctx.accountId, {
      contactId: q.contact_id || null, direction: q.direction || null, numbers, unassigned: flag(q.unassigned),
      types: q.types ? arr(q.types).slice(0, 20) : null, since: q.since || null, cursor: q.cursor || null, limit: q.limit,
    });
    return { messages: docs(r.rows), nextCursor: r.nextCursor };
  });

  api.get("/accounts/:accountId/messages/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!isId(req.params.id)) throw new HttpError(404, "not-found", "Message not found.");
    const row = await repo.getActivity(pool, ctx.accountId, req.params.id);
    if (!row) throw new HttpError(404, "not-found", "Message not found.");
    const m = repo.activityDoc(row);
    // Conversations > Message info (src/lib/messageInfoModel.js reads these fields).
    const info = {
      channel: m.type, direction: m.direction || null, status: m.status || null, provider: m.provider || (m.provider_sid ? "twilio" : null), provider_sid: m.provider_sid || null,
      from: m.from_number || null, to: m.to_number || null, created_at: m.created_date, sent_at: m.sent_at || null, delivered_at: m.delivered_at || null,
      read_at: m.read_at || null, failed_at: m.failed_at || null, error_code: m.error_code || null, sender: m.sender_id ? { uid: m.sender_id, name: m.sender_name || null, email: m.sender_email || null } : null,
      scheduled_message_id: m.scheduled_message_id || null, automated: m.automated === true, attachments: m.attachments || [],
    };
    return { message: m, info };
  });

  api.post("/accounts/:accountId/messages/patch", async (req) => {
    const writes = Array.isArray(req.body?.writes) ? req.body.writes : null;
    if (!writes || !writes.length || writes.length > 500) throw new InputError("writes must be a list of 1 to 500 { id, patch }.");
    for (const w of writes) {
      if (!isId(w?.id) || !w.patch || typeof w.patch !== "object" || Array.isArray(w.patch)) throw new InputError("Every write needs an id and a patch object.");
      for (const k of Object.keys(w.patch)) if (!M.BROWSER_ACTIVITY_FIELDS.has(k)) throw new InputError(`${k} cannot be changed here.`);
    }
    const ctx = await guard(req, req.params.accountId, WRITE);
    const done = await tx(ctx, async (db) => {
      const out = [];
      for (const w of writes) {
        const row = await repo.patchActivity(db, ctx.accountId, w.id, { data: w.patch });
        if (row) out.push(row.id);
      }
      return out;
    });
    return { updated: done, failed: writes.map((w) => w.id).filter((id) => !done.includes(id)) };
  });

  api.post("/accounts/:accountId/messages/sms", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    locked(ctx);
    const channel = String(req.body?.to || "").startsWith("whatsapp:") ? "whatsapp" : "sms";
    const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, channel, ctx.subAccount);
    if (why) throw new HttpError(403, "permission-denied", why);
    const { scheduledMessageId: _ignored, ...data } = req.body || {}; // only the scheduler stamps a schedule id
    return performSmsSend(cx, ctx.accountId, { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, data, { subAccount: ctx.subAccount });
  });

  /* ---- notes in a conversation (Activity type note) ------------------------------------------------------------ */

  api.post("/accounts/:accountId/conversations/:key/notes", async (req, reply) => {
    const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
    if (!body || body.length > 20000) throw new InputError("A note needs text (at most 20,000 characters).");
    const ctx = await guard(req, req.params.accountId, WRITE);
    const k = keyOf(req);
    if (!k.contactId) throw new InputError("Notes need a contact: save this number as a contact first.");
    // @mentions (GHL "Mention"): uids picked in the composer; only people who can use this sub-account are kept.
    const asked = M.cleanMentions(req.body?.mentions).filter((uid) => uid !== ctx.uid);
    const row = await tx(ctx, async (db) => {
      const c = await getContact(db, ctx.accountId, k.contactId);
      if (!c) throw new HttpError(404, "not-found", "Contact not found.");
      const name = ctx.actor.name || ctx.token?.email || "Team member";
      const people = [];
      for (const uid of asked) {
        const u = await tenancy.getUserDoc(db, uid);
        if (u && canUseSubAccount(u, uid, ctx.subAccount, ctx.accountId)) people.push({ ...u, uid });
      }
      const contactName = `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || "";
      const note = await repo.insertActivity(db, {
        id: newId(), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: c.id, type: "note", direction: "internal",
        status: "completed", title: "Internal Note", body, sender_id: ctx.uid,
        data: { contact_name: contactName, owner_email: ctx.token?.email || "", owner_name: name, sender_name: name,
          sender_email: ctx.token?.email || "", sender_photo: String(req.body?.senderPhoto || "").slice(0, 500), visibility: "internal",
          ...(people.length ? { mentions: people.map((u) => u.uid) } : {}) },
      });
      // The bell of each person mentioned, linking to the conversation (one entry per note and person).
      for (const u of people) {
        await writeNotification(db, u, {
          type: "conversation_mention", sub_account_id: ctx.accountId, sub_account_name: ctx.subAccount?.name || "", agency_id: ctx.subAccount?.agency_id || null,
          title: `${name} mentioned you in a conversation${contactName ? ` with ${contactName}` : ""}`, body,
          link: `/account/${ctx.accountId}/conversations?contactId=${encodeURIComponent(c.id)}`, record_id: note.id, contact_id: c.id,
        }, `mention_${note.id}_${u.uid}`);
      }
      return note;
    });
    return reply.code(201).send({ message: repo.activityDoc(row) });
  });

  const noteRow = async (db, ctx, id) => {
    if (!isId(id)) throw new HttpError(404, "not-found", "Note not found.");
    const row = await repo.getActivity(db, ctx.accountId, id, { forUpdate: true });
    if (!row || row.type !== "note") throw new HttpError(404, "not-found", "Note not found.");
    return row;
  };

  api.patch("/accounts/:accountId/notes/:id", async (req) => {
    const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
    if (!body || body.length > 20000) throw new InputError("A note needs text (at most 20,000 characters).");
    const ctx = await guard(req, req.params.accountId, WRITE);
    const row = await tx(ctx, async (db) => {
      const n = await noteRow(db, ctx, req.params.id);
      if (n.sender_id !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "Only the person who wrote this note or an admin can edit it.");
      return repo.patchActivity(db, ctx.accountId, n.id, { columns: { body }, data: { edited_at: new Date().toISOString(), edited_by: ctx.uid } });
    });
    return { message: repo.activityDoc(row) };
  });

  api.delete("/accounts/:accountId/notes/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    await tx(ctx, async (db) => {
      const n = await noteRow(db, ctx, req.params.id);
      if (n.sender_id !== ctx.uid && !canDeleteMessages(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) {
        throw new HttpError(403, "permission-denied", "Only the person who wrote this note, or someone allowed to delete messages, can delete it.");
      }
      await db.query("DELETE FROM activities WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, n.id]);
    });
    return { deleted: true };
  });

  /* ---- scheduled messages (conversations/scheduled.js scheduleMessage) ----------------------------------------- */

  api.get("/accounts/:accountId/scheduled-messages", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const contactId = req.query?.contact_id;
    if (contactId && !isId(contactId)) throw new InputError("contact_id is invalid.");
    const { rows } = await pool.query(
      `SELECT * FROM scheduled_messages WHERE sub_account_id = $1${contactId ? " AND contact_id = $2" : ""} ORDER BY send_at DESC LIMIT 200`,
      contactId ? [ctx.accountId, contactId] : [ctx.accountId],
    );
    return { scheduled: rows.map(repo.scheduledDoc) };
  });

  api.post("/accounts/:accountId/scheduled-messages", async (req, reply) => {
    const b = req.body || {};
    const v = M.validateSchedule(b);
    const attachments = M.cleanAttachments(b.attachments, req.params.accountId, { fileOrigins: cx.fileOrigins });
    const ctx = await guard(req, req.params.accountId, VIEW);
    locked(ctx);
    const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, v.channel, ctx.subAccount);
    if (why) throw new HttpError(403, "permission-denied", why);
    if (!isId(b.contactId)) throw new HttpError(404, "not-found", "Contact not found in this sub-account.");
    const row = await tx(ctx, async (db) => {
      const c = await getContact(db, ctx.accountId, b.contactId);
      if (!c) throw new HttpError(404, "not-found", "Contact not found in this sub-account.");
      if (M.isChannelDnd(c, v.channel)) throw new SendError(412, "failed-precondition", M.dndRefusalMessage(c, v.channel));
      const isEmail = v.channel === "email";
      const address = String((isEmail ? c.email : c.phone) || "").trim();
      if (!address) throw isEmail ? new SendError(412, "failed-precondition", "This contact has no email address.") : new SendError(412, "failed-precondition", "This contact has no phone number.");
      const emailOptions = isEmail ? M.scheduledEmailOptions(b) : null;
      if (isEmail) {
        try { copyRecipients({ to: address, cc: emailOptions.cc, bcc: emailOptions.bcc }); } catch (err) { throw new SendError(400, "invalid-argument", err.message); }
      }
      const pending = await db.query("SELECT count(*)::int AS n FROM scheduled_messages WHERE sub_account_id = $1 AND contact_id = $2 AND status = 'scheduled'", [ctx.accountId, c.id]);
      if (pending.rows[0].n >= 50) throw new SendError(429, "resource-exhausted", "This contact already has 50 scheduled messages.");
      const email = ctx.profile?.email || ctx.token?.email || "";
      const { rows } = await db.query(
        `INSERT INTO scheduled_messages (id, sub_account_id, agency_id, contact_id, contact_name, channel, to_address, from_number, body, attachments, send_at,
                                         created_by, created_by_name, created_by_email, subject, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16) RETURNING *`,
        [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, c.id, `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || "", v.channel, address,
          v.channel === "sms" && typeof b.from === "string" ? b.from.slice(0, 40) : null, v.body, JSON.stringify(attachments), v.sendAtIso, ctx.uid,
          ctx.profile?.display_name || ctx.profile?.name || ctx.profile?.full_name || (email ? email.split("@")[0] : "Agent"), email,
          v.subject || null, JSON.stringify(emailOptions ? { email_options: emailOptions } : {})],
      );
      return rows[0];
    });
    return reply.code(201).send({ id: row.id, status: row.status, send_at: row.send_at.toISOString(), scheduled: repo.scheduledDoc(row) });
  });

  const scheduledFor = async (db, ctx, id) => {
    if (!isId(id)) throw new HttpError(404, "not-found", "Scheduled message not found.");
    const { rows } = await db.query("SELECT * FROM scheduled_messages WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [ctx.accountId, id]);
    const cur = rows[0];
    if (!cur) throw new HttpError(404, "not-found", "Scheduled message not found.");
    if (cur.created_by !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) {
      throw new HttpError(403, "permission-denied", "Only the person who scheduled this message or an admin of this sub-account can change or cancel it.");
    }
    return cur;
  };

  api.patch("/accounts/:accountId/scheduled-messages/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    locked(ctx);
    const row = await tx(ctx, async (db) => {
      const cur = await scheduledFor(db, ctx, req.params.id);
      const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, cur.channel, ctx.subAccount);
      if (why) throw new HttpError(403, "permission-denied", why);
      if (cur.status !== "scheduled") throw new SendError(412, "failed-precondition", `This message is already ${cur.status}.`);
      const b = req.body || {};
      const v = M.validateSchedule({ channel: cur.channel, body: b.body ?? cur.body, subject: b.subject ?? cur.subject, send_at: b.send_at ?? cur.send_at, attachments: b.attachments ?? cur.attachments });
      const attachments = b.attachments !== undefined ? M.cleanAttachments(b.attachments, ctx.accountId, { fileOrigins: cx.fileOrigins }) : cur.attachments;
      // the edit box is plain text: an email whose words changed is sent as they read now, without the old rich text
      const newWords = cur.channel === "email" && v.body !== cur.body;
      const { rows } = await db.query(
        `UPDATE scheduled_messages SET body = $3, send_at = $4, attachments = $5, updated_at = now(), updated_by = $6, subject = $7,
                data = CASE WHEN $8 THEN coalesce(data, '{}'::jsonb) #- '{email_options,html}' ELSE data END
          WHERE sub_account_id = $1 AND id = $2 RETURNING *`,
        [ctx.accountId, cur.id, v.body, v.sendAtIso, JSON.stringify(attachments), ctx.uid, v.subject ?? cur.subject, newWords],
      );
      return rows[0];
    });
    return { id: row.id, status: row.status, send_at: row.send_at.toISOString() };
  });

  api.post("/accounts/:accountId/scheduled-messages/:id/cancel", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const row = await tx(ctx, async (db) => {
      const cur = await scheduledFor(db, ctx, req.params.id);
      if (cur.status !== "scheduled" && cur.status !== "failed") throw new SendError(412, "failed-precondition", `This message is already ${cur.status}.`);
      const { rows } = await db.query("UPDATE scheduled_messages SET status = 'canceled', canceled_by = $3, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *", [ctx.accountId, cur.id, ctx.uid]);
      return rows[0];
    });
    return { id: row.id, status: row.status };
  });

  /* ---- delete conversations (conversations/deleteJob.js) -------------------------------------------------------- */

  api.post("/accounts/:accountId/jobs/conversations-delete", async (req, reply) => {
    const raw = Array.isArray(req.body?.conversations) ? req.body.conversations : [];
    if (raw.length > MAX_CONVERSATIONS_DELETE) throw new InputError(`Delete at most ${MAX_CONVERSATIONS_DELETE} conversations at a time.`);
    // My Staff > General "delete" (an explicit grant), as the Firebase job and firestore.rules Activity delete.
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "delete" });
    const seen = new Set();
    const targets = [];
    for (const r of raw) {
      const t = cleanDeleteTarget(r);
      if (!t) continue;
      const key = JSON.stringify(t);
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push(t);
    }
    if (!targets.length) throw new InputError("Select at least one conversation.");
    const n = targets.length;
    const job = await tx(ctx, async (db) => {
      const j = await jobs.createJob(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "conversations_delete", title: `Delete ${n} ${n === 1 ? "conversation" : "conversations"}`,
        params: { op: "conversations_delete", conversations: n }, createdBy: { uid: ctx.uid, name: String(ctx.actor.name || "Team member").slice(0, 120), email: String(ctx.token?.email || "").slice(0, 200) },
        items: null, stats: { deleted: 0 },
      });
      await db.query("INSERT INTO job_items (job_id, seq, data) SELECT $1, (o - 1)::int, t FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS u(t, o)", [j.id, JSON.stringify(targets)]);
      const { rows } = await db.query("UPDATE jobs SET status = 'queued', total = $2 WHERE id = $1 RETURNING *", [j.id, n]);
      return rows[0];
    }, "bulk");
    return reply.code(201).send({ actionId: job.id, total: job.total, title: job.title, status: job.status, job: jobs.jobDoc(job) });
  });

  /* ---- Phone System ----------------------------------------------------------------------------------------------- */

  api.get("/accounts/:accountId/phone-system", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return repo.phoneSystem(pool, cx.box, ctx.accountId);
  });

  /**
   * Admins: which of the Twilio account's numbers this sub-account owns, and its default / WhatsApp number. Writes
   * the database only - it NEVER changes a number's webhooks at Twilio (the cutover does that, per sub-account).
   */
  api.patch("/accounts/:accountId/phone-system", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...WRITE, admin: true });
    const b = req.body || {};
    const own = await repo.getCredExact(pool, cx.box, ctx.accountId);
    if (!own) throw new SendError(412, "failed-precondition", "This sub-account has no Twilio credentials of its own yet.");
    const known = new Set((own.phone_numbers || []).map((n) => M.digitsOf(n?.phone_number || n?.phoneNumber)).filter(Boolean));
    for (const x of own.assigned_numbers || []) known.add(M.digitsOf(x));
    const check = (n) => {
      if (known.size && !known.has(M.digitsOf(n))) throw new InputError(`${n} is not a number of this Twilio account.`);
      return String(n).trim();
    };
    const patch = {};
    if (b.assigned_numbers !== undefined) {
      if (!Array.isArray(b.assigned_numbers) || b.assigned_numbers.length > 200) throw new InputError("assigned_numbers must be a list (at most 200).");
      patch.assigned_numbers = [...new Set(b.assigned_numbers.map(check))];
    }
    for (const f of ["default_number", "whatsapp_number"]) if (b[f] !== undefined) patch[f] = b[f] ? check(b[f]) : null;
    await tx(ctx, async (db) => {
      const sets = [];
      const p = [ctx.accountId];
      for (const [k, v] of Object.entries(patch)) { p.push(v); sets.push(`${k} = $${p.length}`); }
      if (!sets.length) return;
      const { rows } = await db.query(`UPDATE twilio_credentials SET ${sets.join(", ")}, updated_at = now() WHERE cred_key = $1 RETURNING *`, p);
      await repo.syncAssignments(db, rows[0]);
    });
    return repo.phoneSystem(pool, cx.box, ctx.accountId);
  });

  /* ---- voice --------------------------------------------------------------------------------------------------- */

  api.post("/accounts/:accountId/voice/token", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    locked(ctx);
    return voiceToken(cx, ctx);
  });

  api.post("/accounts/:accountId/voice/invoke", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    return callControl(cx, ctx, req.body || {});
  });

  api.post("/accounts/:accountId/calls/log", async (req, reply) => {
    const b = req.body || {};
    const ctx = await guard(req, req.params.accountId, WRITE);
    const callSid = typeof b.callSid === "string" && /^CA[0-9a-fA-F]{32}$/.test(b.callSid) ? b.callSid : null;
    const p = b.patch || {};
    const after = { disposition: String(p.disposition || b.activity?.disposition || "Completed").slice(0, 80), notes: String(p.notes ?? b.activity?.notes ?? "").slice(0, 20000), updated_date: new Date().toISOString(), ...(p.has_recording || b.activity?.has_recording ? { has_recording: true } : {}) };
    const out = await tx(ctx, async (db) => {
      if (callSid) {
        const cur = await repo.getActivity(db, ctx.accountId, `call_${callSid}`);
        if (cur) return { row: await repo.patchActivity(db, ctx.accountId, cur.id, { data: after }), created: false };
      }
      const a = b.activity || {};
      if (!a.to_number) throw new HttpError(404, "not-found", "That call is not logged; send the whole call record to create it.");
      const contact = a.contact_id && isId(a.contact_id) ? await getContact(db, ctx.accountId, a.contact_id) : await repo.findContactByPhone(db, ctx.accountId, a.to_number);
      const row = await repo.insertActivity(db, {
        id: callSid ? `call_${callSid}` : newId(), sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, contact_id: contact?.id || null, type: "call",
        direction: "outbound", status: "completed", title: String(a.title || `Outbound Call to ${a.to_number}`).slice(0, 300), body: String(a.description || "").slice(0, 20000),
        from_number: String(a.from_number || "").slice(0, 40) || null, to_number: String(a.to_number).slice(0, 40), provider_sid: callSid, sender_id: ctx.uid,
        data: { ...after, contact_name: String(a.contact_name || "").slice(0, 200), owner_email: ctx.token?.email || "", duration_seconds: Math.max(0, Number(a.duration_seconds) || 0), call_sid: callSid || "" },
      }, { onConflict: "nothing" });
      return { row: row || (await repo.getActivity(db, ctx.accountId, `call_${callSid}`)), created: Boolean(row) };
    });
    return reply.code(out.created ? 201 : 200).send({ message: repo.activityDoc(out.row) });
  });

  api.get("/accounts/:accountId/recordings/:sid/audio", async (req, reply) => {
    const sid = String(req.params.sid || "");
    if (!M.RECORDING_SID_RE.test(sid)) throw new InputError("Invalid recording id.");
    const ctx = await guard(req, req.params.accountId, VIEW);
    if (!canAccessRecordings(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "You do not have permission to access call recordings.");
    const { rows } = await pool.query("SELECT * FROM call_recordings WHERE recording_sid = $1 AND sub_account_id = $2", [sid, ctx.accountId]);
    const rec = rows[0];
    if (!rec) throw new HttpError(404, "not-found", "Recording not found.");
    if (!cx.rateLimit.take(`recording_audio:${ctx.uid}`, 60)) throw new SendError(429, "resource-exhausted", "Too many recordings opened. Try again in a minute.");
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId, ctx.subAccount?.agency_id ?? undefined);
    if (!cred?.account_sid) throw new SendError(412, "failed-precondition", "Twilio is not configured for this account.");
    const upstream = await cx.twilioFor(cred).fetchRecordingMedia(sid);
    if (upstream.status === 404) throw new HttpError(404, "not-found", "This recording is no longer available from Twilio.");
    if (!upstream.ok) throw new HttpError(502, "unavailable", "Could not fetch the recording from Twilio.");
    const buf = Buffer.from(await upstream.arrayBuffer());
    // recordingAudio's audit: one entry per person, recording, UTC day and play / download
    await auditPlayback(pool, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, uid: ctx.uid, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, rec, dl: flag(req.query?.dl) });
    reply.header("content-type", upstream.headers.get("content-type") || "audio/mpeg").header("cache-control", "private, no-store").header("x-content-type-options", "nosniff");
    if (flag(req.query?.dl)) reply.header("content-disposition", `attachment; filename="${rec.kind === "voicemail" ? "voicemail" : "call"}-${sid}.mp3"`);
    return reply.send(buf);
  });

  return { authorize };
}

/** One selected conversation: { contactIds (<= 10), numbers (<= 30) } or null (deleteJob.cleanTarget). */
export function cleanDeleteTarget(raw) {
  if (!raw || typeof raw !== "object") return null;
  const contactIds = [...new Set((Array.isArray(raw.contactIds) ? raw.contactIds : []).filter((id) => isId(id)))].slice(0, 10).sort();
  const numbers = [...new Set((Array.isArray(raw.numbers) ? raw.numbers : []).map((n) => String(n ?? "").trim().slice(0, 40)).filter((n) => n.replace(/\D/g, "").length >= 5))].slice(0, 30).sort();
  return contactIds.length || numbers.length ? { contactIds, numbers } : null;
}

/** Job handler (src/jobs/runner.js): deletes the inbox messages of each conversation (contacts' and contact-less ones). */
export const CONVERSATION_JOB_HANDLERS = {
  conversations_delete: {
    chunk: 5,
    async run(tx, job, targets) {
      let deleted = 0;
      for (const t of targets) {
        const tails = (t.numbers || []).map(M.tailOf).filter((x) => x.length >= 5);
        const r = await tx.query(
          `DELETE FROM activities WHERE sub_account_id = $1 AND type = ANY (crm_inbox_types())
              AND (contact_id = ANY ($2::text[]) OR (contact_id IS NULL AND party_digits = ANY ($3::text[])))`,
          [job.sub_account_id, t.contactIds || [], tails],
        );
        deleted += r.rowCount;
      }
      return { counts: { processed: targets.length, succeeded: targets.length, deleted } };
    },
  },
};
