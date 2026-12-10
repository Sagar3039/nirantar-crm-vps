/**
 * Group text messages with customers (Conversations > Group Messages; migration 999zzz_group_sms.sql): 2 to 9 contacts
 * and one of the sub-account's numbers in one thread, over the Twilio Conversations API (group MMS: United States and
 * Canada only). Off until a sub-account admin turns it on.
 *
 *   GET    /accounts/:a/group-sms/settings                  { enabled, can_edit, numbers }   numbers: ours that can be used
 *   PUT    /accounts/:a/group-sms/settings { enabled }      sub-account admins
 *   GET    /accounts/:a/group-sms                           { threads, unread }
 *   POST   /accounts/:a/group-sms { contact_ids, from, name }                     -> { thread }
 *   GET    /accounts/:a/group-sms/:id                       { thread }  (participants carry `blocked`)
 *   PATCH  /accounts/:a/group-sms/:id { name }
 *   POST   /accounts/:a/group-sms/:id/close
 *   DELETE /accounts/:a/group-sms/:id/participants/:pid
 *   GET    /accounts/:a/group-sms/:id/messages?before=<seq>&limit                 { messages (oldest first), hasMore }
 *   POST   /accounts/:a/group-sms/:id/messages { body }
 *   POST   /accounts/:a/group-sms/:id/read { seq }
 *
 * Sending passes the 1:1 gates (send.js, optOut.js): STOP and Do Not Disturb of every person (one blocked person stops
 * the message, nobody is skipped silently), the send permission, the per-minute limit, paused / restricted accounts and
 * the wallet - counted, charged, refunded and audited once per recipient.
 * Receiving: each group's own Twilio webhook, POST /webhooks/group-sms (webhooks.js checks the signature).
 * Only-assigned people see a group when every contact in it is assigned to them.
 */
import { randomUUID, randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { checkLocks, isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { isId, newId } from "../lib/ids.js";
import { InputError } from "../lib/contactModel.js";
import { getContact } from "../repo/contacts.js";
import * as tenancy from "../repo/tenancy.js";
import { writeAudit } from "../admin/audit.js";
import { canUseSubAccount, writeNotification } from "../admin/extras.js";
import { twilioAccountOf } from "../billing/hooks.js";
import * as S from "../files/store.js";
import { sendRefusal } from "./access.js";
import { isTwilioRedirectHost, persistMedia, storeTwilioMedia } from "./inboundMedia.js";
import { recordSmsOptEvent, recordSmsUnsubscribed, smsOptOutOf } from "./optOut.js";
import { reserveSms, SendError, smsCredentials, takeSmsSlot } from "./send.js";
import { TwilioError, twilioErrorMessage } from "./twilio.js";
import * as repo from "./repo.js";
import * as M from "./model.js";

const VIEW = { module: "conversations", action: "view" };
const WRITE = { module: "conversations", action: "edit" };
const SYSTEM = { type: "system", id: "twilio", name: "Twilio", source: "webhook" };
/** Twilio: 10 people in a group text, our number included. */
export const MAX_CONTACTS = 9;
const MAX_BODY = 1600;
const PAGE = 50;
const FILE_LINK_TTL_S = 12 * 60 * 60;
/** Our own side of every group at Twilio (its messages carry this Author). */
export const OWN_IDENTITY = "crm";
/** The same inbound text reported by both webhooks (group and number) within this time is one message. */
const TWIN_WINDOW = "5 minutes";

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const fullName = (c) => `${c?.first_name || ""} ${c?.last_name || ""}`.trim();
const refuse = (message, details = null) => new SendError(412, "failed-precondition", message, details);

/** +1 area codes of countries other than the United States and Canada, and toll-free ones: no group MMS. */
const NOT_US_CA = new Set("242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876 800 822 833 844 855 866 877 888".split(" "));
/** A United States / Canada number in E.164 that can take part in a group text. */
export const isGroupNumber = (e164) => /^\+1[2-9]\d{9}$/.test(String(e164 || "")) && !NOT_US_CA.has(String(e164).slice(2, 5));
export const memberKey = (from, phones) => [from, ...[...phones].sort()].join(",");

const announce = (db, accountId, threadId) => db.query(
  "INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, actor) VALUES ($1, 'group_sms.updated', 'group_sms', $2, crm_actor())",
  [accountId, threadId],
);

/** The contact's current card (DND etc.), with the fields M.isChannelDnd reads. */
async function contactOf(db, accountId, p) {
  const row = (p.contact_id && await getContact(db, accountId, p.contact_id)) || await repo.findContactByPhone(db, accountId, p.phone);
  return row ? { ...(row.extra || {}), ...row } : null;
}

/** "opted_out" | "dnd" | null: may this person be texted? The same two checks as a 1:1 text (send.js performSmsSend). */
async function blockedWhy(db, accountId, p) {
  if (await smsOptOutOf(db, accountId, p.phone)) return "opted_out";
  const c = await contactOf(db, accountId, p);
  return c && M.isChannelDnd(c, "sms") ? "dnd" : null;
}

async function assertReachable(db, accountId, people) {
  const blocked = [];
  for (const p of people) {
    const why = await blockedWhy(db, accountId, p);
    if (why) blocked.push({ id: p.id || null, contact_id: p.contact_id || null, name: p.name, reason: why });
  }
  if (blocked.length) throw refuse(`Not sent: ${blocked.map((b) => b.name).join(", ")} opted out or has Do Not Disturb on. Take them out of the group first.`, { blocked });
}

const isEnabled = async (db, accountId) => Boolean((await db.query("SELECT 1 FROM group_sms_settings WHERE sub_account_id = $1 AND enabled", [accountId])).rowCount);

export function groupSmsRoutes(api, { pool, HttpError, guard, cx }) {
  const base = "/accounts/:accountId/group-sms";
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const admin = (ctx) => isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
  const audit = (db, ctx, entry) => writeAudit(db, {
    agencyId: ctx.subAccount?.agency_id || null, subAccountId: ctx.accountId, actor: { uid: ctx.uid, profile: ctx.profile, token: ctx.token }, module: "conversations", ...entry,
  });

  /** A person allowed to text here: the module's edit right, the send permission, no lock. */
  async function sender(req) {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const r = checkLocks(ctx, { write: true });
    if (!r.ok) throw new HttpError(r.status, r.code, r.message);
    const why = sendRefusal(ctx.profile, ctx.uid, ctx.accountId, "sms", ctx.subAccount);
    if (why) throw new HttpError(403, "permission-denied", why);
    return ctx;
  }
  /** Texting in groups is on, through Twilio. -> the sub-account's credentials */
  async function ready(ctx) {
    if (!(await isEnabled(pool, ctx.accountId))) throw refuse("Group messages are turned off for this sub-account. An admin can turn them on in Conversations → Settings.");
    if ((await cx.smsProvider?.getConfig(ctx.accountId))?.provider === "msg91") throw refuse("Group messages need Twilio; this sub-account sends SMS through MSG91.");
    return smsCredentials(cx, ctx.accountId);
  }
  const groupNumbers = (cred) => M.ownNumbers(cred).map((n) => M.formatE164(n, cred?.default_country_code || "1")).filter(isGroupNumber);

  /** Threads the caller may see: only-assigned people need every contact of the group to be theirs. $1 account, $2 uid or null. */
  const VISIBLE = `t.sub_account_id = $1 AND ($2::text IS NULL OR NOT EXISTS (
      SELECT 1 FROM group_sms_participants p LEFT JOIN contacts c ON c.sub_account_id = p.sub_account_id AND c.id = p.contact_id AND c.deleted_at IS NULL
       WHERE p.thread_id = t.id AND c.assigned_to IS DISTINCT FROM $2))`;
  async function threadOf(db, ctx, id, { lock = false } = {}) {
    const { rows } = isId(id) ? await db.query(`SELECT t.* FROM group_sms_threads t WHERE ${VISIBLE} AND t.id = $3${lock ? " FOR UPDATE OF t" : ""}`, [ctx.accountId, ctx.onlyAssignedUid || null, id]) : { rows: [] };
    if (!rows[0]) throw new HttpError(404, "not-found", "Group not found.");
    return rows[0];
  }
  async function peopleOf(db, threadIds) {
    return (await db.query(
      `SELECT p.*, c.first_name, c.last_name FROM group_sms_participants p
         LEFT JOIN contacts c ON c.sub_account_id = p.sub_account_id AND c.id = p.contact_id AND c.deleted_at IS NULL
        WHERE p.thread_id = ANY ($1::text[]) ORDER BY p.name, p.id`,
      [threadIds],
    )).rows.map((p) => ({ ...p, name: fullName(p) || p.name || p.phone }));
  }

  async function threadDocs(db, ctx, id = null) {
    const { rows } = await db.query(
      `SELECT t.*, (SELECT count(*)::int FROM group_sms_messages m WHERE m.thread_id = t.id AND m.direction = 'inbound' AND m.seq > coalesce(r.last_read_seq, 0)) AS unread,
              coalesce(r.last_read_seq, 0) AS last_read_seq,
              (SELECT to_jsonb(l) FROM (SELECT direction, sender_name, left(body, 200) AS body, jsonb_array_length(attachments) AS files, created_at
                 FROM group_sms_messages x WHERE x.thread_id = t.id ORDER BY seq DESC LIMIT 1) l) AS last
         FROM group_sms_threads t LEFT JOIN group_sms_reads r ON r.thread_id = t.id AND r.user_id = $3
        WHERE ${VISIBLE} AND ($4::text IS NULL OR t.id = $4)
        ORDER BY coalesce(t.last_message_at, t.created_at) DESC, t.id LIMIT 200`,
      [ctx.accountId, ctx.onlyAssignedUid || null, ctx.uid, id],
    );
    const people = rows.length ? await peopleOf(db, rows.map((t) => t.id)) : [];
    return rows.map((t) => ({
      id: t.id, name: t.name, from_number: t.from_number, status: t.status, created_at: iso(t.created_at), last_message_at: iso(t.last_message_at),
      last_seq: Number(t.last_seq), last_read_seq: Number(t.last_read_seq), unread: t.unread, last_message: t.last || null,
      participants: people.filter((p) => p.thread_id === t.id).map((p) => ({ id: p.id, contact_id: p.contact_id, name: p.name, phone: p.phone, removed: Boolean(p.removed_at), blocked: null })),
    }));
  }
  async function threadDoc(ctx, id) {
    const [doc] = await threadDocs(pool, ctx, id);
    for (const p of doc.participants) if (!p.removed) p.blocked = await blockedWhy(pool, ctx.accountId, p);
    return doc;
  }

  const fileOut = ({ path, name, content_type, size }) => ({ path: path || null, name: name || "file", content_type: content_type || "", size: size || 0, url: path && cx.files?.secret ? S.signPath(cx.files, path, { ttlS: FILE_LINK_TTL_S }).url : null });
  const messageDoc = (r, deliveries = []) => ({
    id: r.id, seq: Number(r.seq), direction: r.direction, sender_id: r.sender_id, participant_id: r.participant_id, sender_name: r.sender_name, body: r.body,
    attachments: (r.attachments || []).map(fileOut), created_at: iso(r.created_at),
    deliveries: deliveries.filter((d) => d.message_id === r.id).map((d) => ({ participant_id: d.participant_id, status: d.status, error_code: d.error_code })),
  });

  /* ---- setting ---- */

  api.get(`${base}/settings`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId);
    return { enabled: await isEnabled(pool, ctx.accountId), can_edit: admin(ctx), numbers: cred ? groupNumbers(cred) : [] };
  });
  api.put(`${base}/settings`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    if (!admin(ctx)) throw new HttpError(403, "permission-denied", "Only a sub-account admin can change this setting.");
    const enabled = req.body?.enabled === true;
    await tx(ctx, async (db) => {
      await db.query(
        `INSERT INTO group_sms_settings (sub_account_id, enabled, updated_by) VALUES ($1, $2, $3)
         ON CONFLICT (sub_account_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [ctx.accountId, enabled, ctx.uid],
      );
      await audit(db, ctx, { action: "settings.group_sms_updated", targetType: "sub_account", targetId: ctx.accountId, summary: enabled ? "Turned group messages on" : "Turned group messages off" });
      await announce(db, ctx.accountId, "settings");
    });
    const cred = await repo.getCredFor(pool, cx.box, ctx.accountId);
    return { enabled, can_edit: true, numbers: cred ? groupNumbers(cred) : [] };
  });

  /* ---- groups ---- */

  api.get(base, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const threads = await threadDocs(pool, ctx);
    return { threads, unread: threads.reduce((n, t) => n + t.unread, 0) };
  });

  api.get(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    await threadOf(pool, ctx, req.params.id);
    return { thread: await threadDoc(ctx, req.params.id) };
  });

  api.post(base, async (req, reply) => {
    const ctx = await sender(req);
    const cred = await ready(ctx);
    const b = req.body || {};
    const name = String(b.name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
    const cc = cred.default_country_code || "1";
    const from = M.formatE164(String(b.from || ""), cc);
    if (!groupNumbers(cred).includes(from)) throw new InputError("Pick one of this sub-account's United States or Canada numbers to send from.");
    const ids = [...new Set((Array.isArray(b.contact_ids) ? b.contact_ids : []).map(String))];
    if (ids.length < 2 || ids.length > MAX_CONTACTS) throw new InputError("A group needs between 2 and 9 contacts.");
    const people = [];
    for (const id of ids) {
      const c = isId(id) ? await getContact(pool, ctx.accountId, id) : null;
      if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "A contact you picked was not found.");
      const phone = M.formatE164(c.phone || "", cc) || "";
      const label = fullName(c) || phone || "A contact";
      if (!isGroupNumber(phone)) throw new InputError(`${label} has no United States or Canada mobile number.`);
      if (phone === from || people.some((p) => p.phone === phone)) throw new InputError(`${label} has the same phone number as someone else in the group.`);
      people.push({ id: newId(), contact_id: c.id, name: label, phone });
    }
    await assertReachable(pool, ctx.accountId, people);
    const key = memberKey(from, people.map((p) => p.phone));
    const { rows: [same] } = await pool.query("SELECT id FROM group_sms_threads WHERE sub_account_id = $1 AND member_key = $2 AND status = 'active'", [ctx.accountId, key]);
    if (same) throw new HttpError(409, "already-exists", "There is already a group with these people.");
    const webhook = cx.webhookUrl("/webhooks/group-sms");
    if (!webhook) throw refuse("Group messages cannot be set up: the server has no public address for Twilio.");

    const client = cx.twilioFor(cred);
    const id = newId();
    let sid = null;
    try {
      sid = (await client.createConversation({ friendlyName: name || "CRM group" })).sid;
      await client.addConversationWebhook(sid, { url: webhook, events: ["onMessageAdded", "onDeliveryUpdated"] });
      await client.addConversationParticipant(sid, { identity: OWN_IDENTITY, projectedAddress: from });
      for (const p of people) p.sid = (await client.addConversationParticipant(sid, { address: p.phone })).sid;
      await tx(ctx, async (db) => {
        await db.query(
          "INSERT INTO group_sms_threads (id, sub_account_id, account_sid, conversation_sid, name, from_number, member_key, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
          [id, ctx.accountId, cred.account_sid, sid, name, from, key, ctx.uid],
        );
        for (const p of people) {
          await db.query("INSERT INTO group_sms_participants (id, thread_id, sub_account_id, contact_id, name, phone, participant_sid) VALUES ($1, $2, $3, $4, $5, $6, $7)", [p.id, id, ctx.accountId, p.contact_id, p.name, p.phone, p.sid]);
        }
        await audit(db, ctx, { action: "group_message.created", targetType: "group_sms", targetId: id, documentId: id, documentName: name || people.map((p) => p.name).join(", "), summary: `Group message started with ${people.map((p) => p.name).join(", ")}` });
        await announce(db, ctx.accountId, id);
      });
    } catch (err) {
      // nothing half made is left at Twilio
      if (sid) await client.deleteConversation(sid).catch((e) => req.log?.warn?.(`[group-sms] conversation ${sid} not removed: ${e.message}`));
      if (err?.code === "23505") throw new HttpError(409, "already-exists", "There is already a group with these people.");
      if (err instanceof TwilioError) throw new SendError(400, "invalid-argument", twilioErrorMessage(err, from), { status: err.status ?? null, code: err.code ?? null });
      throw err;
    }
    return reply.code(201).send({ thread: await threadDoc(ctx, id) });
  });

  api.patch(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const name = String(req.body?.name ?? "").replace(/\s+/g, " ").trim();
    if (name.length > 80) throw new InputError("A group name can have at most 80 characters.");
    await tx(ctx, async (db) => {
      const t = await threadOf(db, ctx, req.params.id, { lock: true });
      await db.query("UPDATE group_sms_threads SET name = $2, updated_at = now() WHERE id = $1", [t.id, name]);
      await announce(db, ctx.accountId, t.id);
    });
    return { thread: await threadDoc(ctx, req.params.id) };
  });

  /** The Twilio client of the account the group lives on. */
  async function clientFor(ctx, t) {
    const cred = await smsCredentials(cx, ctx.accountId);
    if (cred.account_sid !== t.account_sid) throw refuse("This group was made with another Twilio account. Start a new group.");
    return { cred, client: cx.twilioFor(cred) };
  }
  const gone = (err) => err?.status === 404; // already removed at Twilio
  const viaTwilio = (err, to) => new SendError(400, "invalid-argument", twilioErrorMessage(err, to), { status: err?.status ?? null, code: err?.code ?? null });

  api.delete(`${base}/:id/participants/:pid`, async (req) => {
    const ctx = await sender(req);
    const t = await threadOf(pool, ctx, req.params.id);
    const people = (await peopleOf(pool, [t.id])).filter((p) => !p.removed_at);
    const p = people.find((x) => x.id === req.params.pid);
    if (!p) throw new HttpError(404, "not-found", "This person is not in the group.");
    const left = people.filter((x) => x !== p);
    if (left.length < 2) throw refuse("A group needs at least two contacts. Close the group instead.");
    const key = memberKey(t.from_number, left.map((x) => x.phone));
    const { rowCount: taken } = await pool.query("SELECT 1 FROM group_sms_threads WHERE sub_account_id = $1 AND member_key = $2 AND status = 'active' AND id <> $3", [ctx.accountId, key, t.id]);
    if (taken) throw new HttpError(409, "already-exists", "There is already a group with these people.");
    const { client } = await clientFor(ctx, t);
    try { await client.removeConversationParticipant(t.conversation_sid, p.participant_sid); } catch (err) { if (!gone(err)) throw viaTwilio(err, p.phone); }
    await tx(ctx, async (db) => {
      await db.query("UPDATE group_sms_participants SET removed_at = now() WHERE id = $1", [p.id]);
      await db.query("UPDATE group_sms_threads SET member_key = $2, updated_at = now() WHERE id = $1", [t.id, key]);
      await audit(db, ctx, { action: "group_message.person_removed", targetType: "group_sms", targetId: t.id, documentId: t.id, documentName: t.name, summary: `${p.name} taken out of a group message`, links: { contact_id: p.contact_id } });
      await announce(db, ctx.accountId, t.id);
    });
    return { thread: await threadDoc(ctx, t.id) };
  });

  api.post(`${base}/:id/close`, async (req) => {
    const ctx = await sender(req);
    const t = await threadOf(pool, ctx, req.params.id);
    if (t.status === "active") {
      const { client } = await clientFor(ctx, t);
      try { await client.closeConversation(t.conversation_sid); } catch (err) { if (!gone(err)) throw viaTwilio(err, t.from_number); }
      await tx(ctx, async (db) => {
        await db.query("UPDATE group_sms_threads SET status = 'closed', updated_at = now() WHERE id = $1", [t.id]);
        await audit(db, ctx, { action: "group_message.closed", targetType: "group_sms", targetId: t.id, documentId: t.id, documentName: t.name, summary: "Group message closed" });
        await announce(db, ctx.accountId, t.id);
      });
    }
    return { thread: await threadDoc(ctx, t.id) };
  });

  /* ---- messages ---- */

  api.get(`${base}/:id/messages`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const t = await threadOf(pool, ctx, req.params.id);
    const before = Math.floor(Number(req.query?.before)) || null;
    const limit = Math.max(1, Math.min(100, Math.floor(Number(req.query?.limit)) || PAGE));
    const { rows } = await pool.query("SELECT * FROM group_sms_messages WHERE thread_id = $1 AND ($3::bigint IS NULL OR seq < $3) ORDER BY seq DESC LIMIT $2", [t.id, limit + 1, before]);
    const page = rows.slice(0, limit).reverse();
    const { rows: deliveries } = await pool.query("SELECT * FROM group_sms_deliveries WHERE message_id = ANY ($1::text[])", [page.map((m) => m.id)]);
    return { messages: page.map((m) => messageDoc(m, deliveries)), hasMore: rows.length > limit };
  });

  api.post(`${base}/:id/messages`, async (req, reply) => {
    const ctx = await sender(req);
    const t = await threadOf(pool, ctx, req.params.id);
    const cred = await ready(ctx);
    const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
    if (!body) throw new InputError("Write a message first.");
    if (body.length > MAX_BODY) throw new InputError("Message is too long (max 1600 characters).");
    if (body.includes("{{")) throw new InputError("Merge fields cannot be used in a group message: everyone gets the same text.");
    if (t.status !== "active") throw refuse("This group is closed.");
    const { client } = await clientFor(ctx, t);
    if (!groupNumbers(cred).includes(t.from_number)) throw refuse("The number this group uses is no longer assigned to this sub-account.");
    const people = (await peopleOf(pool, [t.id])).filter((p) => !p.removed_at);
    await assertReachable(pool, ctx.accountId, people);
    for (let i = 0; i < people.length; i += 1) takeSmsSlot(cx, ctx.accountId); // one text per recipient
    // a group text is an MMS to each recipient, whatever it holds
    const usage = { isWhatsApp: false, mediaCount: 1, body };
    const tickets = [];
    const release = async () => { for (const k of tickets) if (k) await cx.billing.releaseUsage(k, "provider_rejected"); };
    let sent;
    try {
      for (const p of people) tickets.push(await reserveSms(cx, ctx.accountId, cred, usage, `group:${t.id}:${p.id}:${randomUUID()}`));
      sent = await client.sendConversationMessage(t.conversation_sid, { author: OWN_IDENTITY, body }).catch((err) => { throw viaTwilio(err, t.from_number); });
    } catch (err) {
      await release();
      throw err;
    }
    if (cx.billing) {
      const account = twilioAccountOf(cred);
      for (const [i, p] of people.entries()) await cx.billing.recordSms(ctx.accountId, { sid: `${sent.sid}:${p.id}`, ...usage, account, ticket: tickets[i] });
    }
    const senderName = String(ctx.actor.name || ctx.profile?.full_name || "Agent").slice(0, 120);
    const { row, deliveries } = await tx(ctx, async (db) => {
      const r = await addMessage(db, t.id, { accountId: ctx.accountId, direction: "outbound", sid: sent.sid, senderId: ctx.uid, senderName, body });
      for (const p of people) {
        await db.query("INSERT INTO group_sms_deliveries (message_id, participant_id, sub_account_id) VALUES ($1, $2, $3)", [r.id, p.id, ctx.accountId]);
        await audit(db, ctx, {
          action: "message.sent", targetType: p.contact_id ? "Contact" : "group_sms", documentId: p.contact_id || t.id, documentName: p.name,
          summary: `Group MMS sent to ${p.phone}`, links: { contact_id: p.contact_id || null }, metadata: { channel: "mms", group_id: t.id },
        });
      }
      await db.query(
        `INSERT INTO group_sms_reads (thread_id, user_id, sub_account_id, last_read_seq) VALUES ($1, $2, $3, $4)
         ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_seq = greatest(group_sms_reads.last_read_seq, EXCLUDED.last_read_seq)`,
        [t.id, ctx.uid, ctx.accountId, r.seq],
      );
      return { row: r, deliveries: people.map((p) => ({ message_id: r.id, participant_id: p.id, status: "sent", error_code: null })) };
    });
    return reply.code(201).send({ message: messageDoc(row, deliveries) });
  });

  api.post(`${base}/:id/read`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const seq = Number(req.body?.seq);
    if (!Number.isInteger(seq) || seq < 0) throw new InputError("seq must be a message number.");
    await tx(ctx, async (db) => {
      const t = await threadOf(db, ctx, req.params.id);
      await db.query(
        `INSERT INTO group_sms_reads (thread_id, user_id, sub_account_id, last_read_seq) VALUES ($1, $2, $3, $4)
         ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_seq = greatest(group_sms_reads.last_read_seq, EXCLUDED.last_read_seq)`,
        [t.id, ctx.uid, ctx.accountId, Math.min(seq, Number(t.last_seq))],
      );
      await db.query("UPDATE staff_notifications SET read = true, read_at = now(), updated_at = now() WHERE user_id = $1 AND record_id = $2 AND type = 'group_sms_message' AND NOT read", [ctx.uid, t.id]);
    });
    return { ok: true };
  });
}

/** Writes a message as the thread's next one (row lock: no gaps, no doubles) and tells the open browsers. */
async function addMessage(db, threadId, { accountId, direction, sid, senderId = null, participantId = null, senderName, body, attachments = [] }) {
  const { rows: [t] } = await db.query("UPDATE group_sms_threads SET last_seq = last_seq + 1, last_message_at = now(), updated_at = now() WHERE id = $1 AND sub_account_id = $2 RETURNING last_seq", [threadId, accountId]);
  const { rows: [row] } = await db.query(
    `INSERT INTO group_sms_messages (thread_id, seq, id, sub_account_id, direction, provider_sid, sender_id, participant_id, sender_name, body, attachments)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
    [threadId, t.last_seq, newId(), accountId, direction, sid, senderId, participantId, senderName, body, JSON.stringify(attachments)],
  );
  await announce(db, accountId, threadId);
  return row;
}

/* ---- from Twilio (webhooks.js has checked the signature) ---------------------------------------------------------- */

/** One event of a group: POST /webhooks/group-sms. `v`: { body, accountSid }. */
export async function handleGroupEvent(cx, v, log = () => {}) {
  const b = v.body;
  const { rows: [t] } = await cx.pool.query("SELECT * FROM group_sms_threads WHERE conversation_sid = $1 AND account_sid = $2", [String(b.ConversationSid || ""), v.accountSid]);
  if (!t) return;
  // the sub-account still uses the Twilio account that reports
  const cred = await repo.getCredFor(cx.pool, cx.box, t.sub_account_id);
  if (cred?.account_sid !== v.accountSid) return;
  if (b.EventType === "onDeliveryUpdated") return updateDelivery(cx, t, b);
  if (b.EventType !== "onMessageAdded" || !b.MessageSid) return;
  // what we sent ourselves
  if (b.Author === OWN_IDENTITY || M.tailOf(b.Author) === M.tailOf(t.from_number)) return;
  let media = [];
  try { media = b.Media ? JSON.parse(b.Media) : []; } catch { media = []; }
  await saveInbound(cx, cred, t, {
    author: String(b.Author || ""), body: typeof b.Body === "string" ? b.Body : "", sid: String(b.MessageSid), mediaCount: Array.isArray(media) ? media.length : 0,
    files: () => groupMedia(cx, cred, t, b.ChatServiceSid, b.MessageSid, media, log),
  }, log);
}

/**
 * A group text that arrived on the number's own webhook (/webhooks/sms-inbound with OtherRecipients0...) instead of the
 * group's: kept in the group, never in a 1:1 thread. -> true when it belongs to one of the sub-account's groups.
 */
export async function saveGroupTextFromNumber(cx, cred, b, log = () => {}) {
  const others = Object.keys(b).filter((k) => /^OtherRecipients\d+$/.test(k)).map((k) => String(b[k]));
  if (!others.length || !b.MessageSid) return false;
  const cc = cred.default_country_code || "1";
  const to = M.formatE164(b.To, cc);
  const people = [...new Set([b.From, ...others].map((n) => M.formatE164(n, cc)))].filter((n) => n && n !== to);
  const { rows: [t] } = await cx.pool.query("SELECT * FROM group_sms_threads WHERE sub_account_id = $1 AND member_key = $2 AND status = 'active'", [cred.sub_account_id, memberKey(to, people)]);
  if (!t) return false;
  const attachments = M.twilioMediaAttachments(b);
  await saveInbound(cx, cred, t, {
    author: String(b.From), body: typeof b.Body === "string" ? b.Body : "", sid: String(b.MessageSid), mediaCount: attachments.length, optOutType: b.OptOutType || null,
    files: () => storeTwilioMedia(cx, cred, { accountId: t.sub_account_id, messageSid: b.MessageSid, attachments, log }),
  }, log);
  return true;
}

async function saveInbound(cx, cred, t, { author, body, sid, mediaCount, files, optOutType = null }, log) {
  const accountId = t.sub_account_id;
  const saved = await withTx(cx.pool, SYSTEM, async (db) => {
    await db.query("SELECT 1 FROM group_sms_threads WHERE id = $1 FOR UPDATE", [t.id]);
    const { rows: people } = await db.query("SELECT * FROM group_sms_participants WHERE thread_id = $1", [t.id]);
    const p = people.find((x) => M.tailOf(x.phone) === M.tailOf(author)) || null;
    // Twilio's retry of the same message, or its twin from the other webhook (another sid prefix)
    const { rowCount: seen } = await db.query(
      `SELECT 1 FROM group_sms_messages WHERE thread_id = $1 AND (provider_sid = $2 OR (direction = 'inbound' AND participant_id = $3 AND body = $4
          AND left(provider_sid, 2) <> left($2, 2) AND created_at > now() - interval '${TWIN_WINDOW}')) LIMIT 1`,
      [t.id, sid, p?.id || null, body],
    );
    if (seen) return null;
    const contact = p ? await contactOf(db, accountId, p) : null;
    const name = fullName(contact) || p?.name || author;
    const sub = await tenancy.getSubAccountDoc(db, accountId);
    // STOP / START count for every text to this person, as in a 1:1 thread
    const k = M.classifyOptKeyword(body, { stopWords: M.customOptOutWords(sub?.compliance?.a2p?.opt_out_keywords), optOutType, optedOut: Boolean(await smsOptOutOf(db, accountId, author)) });
    if (k.keyword === "stop" || k.keyword === "start") {
      await recordSmsOptEvent(db, {
        accountId, agencyId: sub?.agency_id || null, contact, phone: author, keyword: k.keyword, body, messageSid: sid, sender: t.from_number, source: k.carrier ? "carrier_keyword" : "custom_keyword",
        note: k.keyword === "stop"
          ? `${name} replied "${body.trim()}" in a group message — opted out of SMS. All SMS to this contact, group messages included, are blocked until they reply START.`
          : `${name} replied "${body.trim()}" in a group message — opted back in to SMS.`,
      });
    }
    return { row: await addMessage(db, t.id, { accountId, direction: "inbound", sid, participantId: p?.id || null, senderName: name, body }), name, sub };
  });
  if (!saved) return;
  if (cx.billing) await cx.billing.recordInboundSms(accountId, { sid, body, isWhatsApp: false, mediaCount: 1, account: twilioAccountOf(cred) });
  if (mediaCount > 0) {
    try {
      const list = await files();
      await withTx(cx.pool, SYSTEM, async (db) => {
        await db.query("UPDATE group_sms_messages SET attachments = $2 WHERE id = $1", [saved.row.id, JSON.stringify(list.map(({ path, name, content_type, size }) => ({ path, name, content_type, size })))]);
        await announce(db, accountId, t.id);
      });
    } catch (err) {
      log(`[group-sms] files of ${sid}: ${err.message}`);
    }
  }
  await notify(cx, t, saved, log);
}

/** Pictures of a group message: Twilio's media service -> the file store. One that fails keeps its name. */
async function groupMedia(cx, cred, t, serviceSid, messageSid, media, log) {
  const out = [];
  for (const [i, m] of media.slice(0, 10).entries()) {
    const name = S.safeObjectName(m.Filename || `attachment-${i + 1}`);
    const item = { name, content_type: m.ContentType || "", size: Number(m.Size) || 0 };
    try {
      const url = await cx.twilioFor(cred).conversationMediaUrl(serviceSid, m.Sid);
      if (!isTwilioRedirectHost(url)) throw new Error("unexpected media host");
      const res = await cx.fetchImpl(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`Twilio answered ${res.status}`);
      const path = `accounts/${t.sub_account_id}/conversations/inbound/mms/${S.safeObjectName(messageSid)}/${i + 1}_${randomBytes(6).toString("hex")}_${name}`;
      out.push({ ...item, ...(await persistMedia(cx, t.sub_account_id, path, { body: res.body, arrayBuffer: () => res.arrayBuffer(), contentType: res.headers.get("content-type") || "" }, m.ContentType, name, "system:twilio")) });
    } catch (err) {
      log(`[group-sms] ${messageSid} file ${i + 1}: ${err.message}`);
      out.push(item);
    }
  }
  return out;
}

/** One person's delivery state of an outbound message; only forward, a failure gives their charge back. */
async function updateDelivery(cx, t, b) {
  const status = String(b.Status || "");
  if (!["sent", "delivered", "read", "failed", "undelivered"].includes(status)) return;
  const row = await withTx(cx.pool, SYSTEM, async (db) => {
    const { rows } = await db.query(
      `UPDATE group_sms_deliveries d SET status = $4, error_code = $5, updated_at = now()
         FROM group_sms_messages m, group_sms_participants p
        WHERE m.id = d.message_id AND p.id = d.participant_id AND m.thread_id = $1 AND m.provider_sid = $2 AND p.participant_sid = $3
          AND (d.status = 'sent' OR (d.status = 'delivered' AND $4 = 'read'))
        RETURNING p.id, p.phone`,
      [t.id, String(b.MessageSid || ""), String(b.ParticipantSid || ""), status, b.ErrorCode ? String(b.ErrorCode) : null],
    );
    if (!rows[0]) return null;
    if (M.isUnsubscribedError(b.ErrorCode)) await recordSmsUnsubscribed(db, { accountId: t.sub_account_id, phone: rows[0].phone, sender: t.from_number, messageSid: String(b.MessageSid) });
    await announce(db, t.sub_account_id, t.id);
    return rows[0];
  });
  if (row && cx.billing && ["failed", "undelivered"].includes(status)) await cx.billing.refundFailedMessage(t.sub_account_id, `${b.MessageSid}:${row.id}`, status);
}

/** Bell / push of a new group message: who made the group, who wrote in it, and the owners of its contacts. Never fails the webhook. */
async function notify(cx, t, { row, name, sub }, log) {
  try {
    await withTx(cx.pool, SYSTEM, async (db) => {
      const { rows } = await db.query(
        `SELECT DISTINCT uid FROM (SELECT $2::text AS uid UNION ALL SELECT sender_id FROM group_sms_messages WHERE thread_id = $1 AND sender_id IS NOT NULL
           UNION ALL SELECT c.assigned_to FROM group_sms_participants p JOIN contacts c ON c.sub_account_id = p.sub_account_id AND c.id = p.contact_id AND c.deleted_at IS NULL WHERE p.thread_id = $1) x
          WHERE uid IS NOT NULL LIMIT 50`,
        [t.id, t.created_by],
      );
      const { rows: owners } = await db.query(
        "SELECT c.assigned_to FROM group_sms_participants p LEFT JOIN contacts c ON c.sub_account_id = p.sub_account_id AND c.id = p.contact_id AND c.deleted_at IS NULL WHERE p.thread_id = $1", [t.id],
      );
      for (const { uid } of rows) {
        const u = await tenancy.getUserDoc(db, uid);
        if (!u || !canUseSubAccount(u, uid, sub, t.sub_account_id)) continue;
        if (seesOnlyAssigned({ uid, profile: u, accountId: t.sub_account_id, subAccount: sub }) && owners.some((o) => o.assigned_to !== uid)) continue;
        await writeNotification(db, { ...u, uid }, {
          type: "group_sms_message", sub_account_id: t.sub_account_id, sub_account_name: sub?.name || "", agency_id: sub?.agency_id || null,
          title: `New group message from ${name}`, body: row.body, link: `/account/${t.sub_account_id}/conversations?group=${encodeURIComponent(t.id)}`, record_id: t.id,
        }, `groupsms_${t.id}_${uid}`);
      }
    });
  } catch (err) {
    log(`[group-sms] notifications of ${row.id}: ${err.message}`);
  }
}
