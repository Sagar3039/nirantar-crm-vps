/**
 * Team chat (Conversations > Team Chat): people of one sub-account message each other (migration 999zzz_team_chat.sql).
 *
 *   GET    /accounts/:a/team-chats                                   { chats, unread } the caller's chats, newest first
 *   GET    /accounts/:a/team-chats/unread                            { unread }
 *   POST   /accounts/:a/team-chats { kind: "dm", user_id } | { kind: "channel", name, member_ids }   -> { chat }
 *   PATCH  /accounts/:a/team-chats/:id { name }                      rename a channel (any member)
 *   POST   /accounts/:a/team-chats/:id/members { user_ids }          add people (any member)
 *   DELETE /accounts/:a/team-chats/:id/members/:uid                  leave (own uid), or remove someone (the channel's
 *                                                                    creator, or a member who is a sub-account admin)
 *   GET    /accounts/:a/team-chats/:id/messages?before=<seq>&limit   { messages (oldest first), hasMore }
 *   POST   /accounts/:a/team-chats/:id/messages { body, mentions, attachments }
 *   PATCH  /accounts/:a/team-chats/:id/messages/:mid { body, mentions }, DELETE ...       own messages only
 *   POST   /accounts/:a/team-chats/:id/read { seq }
 *
 * Who: every request passes the app's sub-account guard (removed / suspended people stop there; viewers read only), then
 * the caller must be a member of the chat; anybody else, agency owners included, gets the same 404 as for a chat that
 * does not exist. People who can be added: the sub-account's assignees (records/assignees.js).
 * Live: one outbox row (entity_type "team_chat", the chat id, no text) reaches every open browser of the sub-account
 * over the existing event stream; each reads again through these routes.
 * Files: POST /accounts/:a/uploads?area=teamchat/<chat id> (src/files/routes.js, members only, also when read).
 */
import { withTx } from "../db/tx.js";
import { isAdminOf } from "../auth/permissions.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import * as tenancy from "../repo/tenancy.js";
import { canUseSubAccount, writeNotification } from "../admin/extras.js";
import { assignableUsers, userName } from "../records/assignees.js";
import * as S from "../files/store.js";
import * as M from "./model.js";

const VIEW = { module: "conversations", action: "view" };
const WRITE = { module: "conversations", action: "edit" };
export const MAX_MEMBERS = 100;
export const MAX_BODY = 5000;
export const MAX_ATTACHMENTS = 10;
const PAGE = 50;
const FILE_LINK_TTL_S = 12 * 60 * 60;

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** Is this person in the chat of this sub-account? (also the file routes' check: src/files/routes.js) */
export async function isChatMember(db, accountId, chatId, uid) {
  if (!isId(chatId) || !uid) return false;
  const { rows } = await db.query("SELECT 1 FROM team_chat_members WHERE chat_id = $1 AND user_id = $2 AND sub_account_id = $3", [chatId, uid, accountId]);
  return rows.length > 0;
}

export function cleanChannelName(raw) {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > 80) throw new InputError("A channel needs a name of at most 80 characters.");
  return name;
}

/** One message's text; empty is allowed only next to files. */
function cleanBody(raw, hasFiles = false) {
  const body = typeof raw === "string" ? raw.trim() : "";
  if (!body && !hasFiles) throw new InputError("Write a message first.");
  if (body.length > MAX_BODY) throw new InputError("A message can have at most 5,000 characters.");
  return body;
}

/** Files sent with a message: only ones uploaded to this very chat. -> [{ path, name, content_type, size }] */
async function cleanFiles(db, accountId, chatId, raw) {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > MAX_ATTACHMENTS) throw new InputError("A message can have at most 10 files.");
  const prefix = `accounts/${accountId}/teamchat/${chatId}/`;
  const out = [];
  for (const a of list) {
    const path = S.cleanPath(a?.path);
    const { rows } = path?.startsWith(prefix)
      ? await db.query("SELECT content_type, size FROM stored_files WHERE path = $1 AND sub_account_id = $2", [path, accountId])
      : { rows: [] };
    if (!rows[0]) throw new InputError("A file was not uploaded to this chat.");
    out.push({ path, name: String(a.name || path.split("/").pop()).slice(0, 200), content_type: rows[0].content_type, size: Number(rows[0].size) || 0 });
  }
  return out;
}

/** Tells open browsers that a chat changed: ids only (hub.js), no text in the outbox. */
const announce = (db, accountId, chatId) => db.query(
  "INSERT INTO outbox (sub_account_id, topic, entity_type, entity_id, actor) VALUES ($1, 'team_chat.updated', 'team_chat', $2, crm_actor())",
  [accountId, chatId],
);

/** The caller's unread messages: other people's, not deleted, after the last one read. */
const UNREAD_SQL = `SELECT count(*)::int FROM team_chat_messages x
   WHERE x.chat_id = m.chat_id AND x.seq > m.last_read_seq AND x.sender_id <> m.user_id AND x.deleted_at IS NULL`;

export function teamChatRoutes(api, { pool, HttpError, guard, files = null }) {
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const base = "/accounts/:accountId/team-chats";
  const notFound = () => new HttpError(404, "not-found", "This chat does not exist or you are not in it.");

  /** The chat row when the caller is a member (locked with { lock: true }). */
  async function memberChat(db, ctx, id, { lock = false } = {}) {
    if (!isId(id)) throw notFound();
    const { rows } = await db.query(
      `SELECT c.* FROM team_chats c WHERE c.id = $1 AND c.sub_account_id = $2
          AND EXISTS (SELECT 1 FROM team_chat_members m WHERE m.chat_id = c.id AND m.user_id = $3)${lock ? " FOR UPDATE OF c" : ""}`,
      [id, ctx.accountId, ctx.uid],
    );
    if (!rows[0]) throw notFound();
    return rows[0];
  }
  async function channel(db, ctx, id) {
    const c = await memberChat(db, ctx, id, { lock: true });
    if (c.kind !== "channel") throw new HttpError(412, "failed-precondition", "A direct message always has the same two people.");
    return c;
  }

  const fileOut = (a) => ({ ...a, url: files?.secret ? S.signPath(files, a.path, { ttlS: FILE_LINK_TTL_S }).url : null });
  const messageDoc = (r) => ({
    id: r.id, seq: Number(r.seq), chat_id: r.chat_id, sender_id: r.sender_id, sender_name: r.sender_name, body: r.body, mentions: r.mentions || [],
    attachments: (r.attachments || []).map(fileOut), created_at: iso(r.created_at), edited_at: iso(r.edited_at), deleted: Boolean(r.deleted_at),
  });

  /** uids of the people who can open the sub-account. */
  const usableIn = async (db, ctx) => new Set((await assignableUsers(db, ctx.accountId, ctx.subAccount?.agency_id || null)).filter((u) => !u.suspended).map((u) => u.id));

  /** The caller's chats as documents (all, or one): people, last message, unread count. */
  async function chatDocs(db, ctx, id = null) {
    const { rows: chats } = await db.query(
      `SELECT c.*, m.last_read_seq, (${UNREAD_SQL}) AS unread,
              (SELECT to_jsonb(l) FROM (SELECT sender_id, sender_name, left(body, 200) AS body, jsonb_array_length(attachments) AS files, created_at, deleted_at
                 FROM team_chat_messages x WHERE x.chat_id = c.id ORDER BY seq DESC LIMIT 1) l) AS last
         FROM team_chat_members m JOIN team_chats c ON c.id = m.chat_id
        WHERE m.sub_account_id = $1 AND m.user_id = $2 AND ($3::text IS NULL OR c.id = $3)
        ORDER BY coalesce(c.last_message_at, c.created_at) DESC, c.id LIMIT 500`,
      [ctx.accountId, ctx.uid, id],
    );
    if (!chats.length) return [];
    const [{ rows: people }, usableIds] = await Promise.all([
      db.query(
        `SELECT m.chat_id, m.user_id, m.last_read_seq, u.email, u.display_name, u.full_name, u.first_name, u.last_name, u.role, u.status
           FROM team_chat_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.chat_id = ANY ($1::text[]) ORDER BY m.joined_at, m.user_id`,
        [chats.map((c) => c.id)],
      ),
      usableIn(db, ctx),
    ]);
    const byChat = new Map();
    for (const p of people) {
      if (!byChat.has(p.chat_id)) byChat.set(p.chat_id, []);
      byChat.get(p.chat_id).push({
        id: p.user_id, name: userName(p), last_read_seq: Number(p.last_read_seq),
        // false: the person can no longer open this sub-account
        active: usableIds.has(p.user_id) || p.user_id === ctx.uid || (p.status === "active" && p.role === "platform_admin"),
      });
    }
    const admin = isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount);
    return chats.map((c) => ({
      id: c.id, kind: c.kind, name: c.name, created_by: c.created_by, created_at: iso(c.created_at), last_message_at: iso(c.last_message_at), last_seq: Number(c.last_seq),
      last_read_seq: Number(c.last_read_seq), unread: c.unread, can_remove: c.kind === "channel" && (admin || c.created_by === ctx.uid),
      members: byChat.get(c.id) || [],
      last_message: c.last ? { sender_id: c.last.sender_id, sender_name: c.last.sender_name, body: c.last.body, files: c.last.files, deleted: Boolean(c.last.deleted_at), created_at: c.last.created_at } : null,
    }));
  }
  const chatDoc = async (db, ctx, id) => (await chatDocs(db, ctx, id))[0];

  /** The uids of `raw` that may be in a chat of this sub-account; anyone else is refused. */
  async function peopleIn(db, ctx, raw) {
    const ids = [...new Set((Array.isArray(raw) ? raw : []).map((x) => String(x ?? "")))].filter((x) => x && x !== ctx.uid);
    if (ids.length > MAX_MEMBERS) throw new InputError("A chat can have at most 100 people.");
    const usable = await usableIn(db, ctx);
    if (ids.some((id) => !usable.has(id))) throw new InputError("A person you picked does not have access to this sub-account.");
    return ids;
  }
  async function addMembers(db, ctx, chat, ids) {
    for (const uid of ids) {
      // a person added later starts with the history read: no badge for messages written before they joined
      await db.query(
        "INSERT INTO team_chat_members (chat_id, user_id, sub_account_id, last_read_seq, added_by) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [chat.id, uid, ctx.accountId, chat.last_seq || 0, ctx.uid],
      );
    }
  }

  /** Bell (and browser push) of the other members: one entry per chat, its own entry for an @mention. Never fails the send. */
  async function notify(ctx, chat, msg, req) {
    try {
      await withTx(pool, ctx.actor, async (db) => {
        const { rows } = await db.query("SELECT user_id FROM team_chat_members WHERE chat_id = $1 AND user_id <> $2", [chat.id, ctx.uid]);
        for (const { user_id: uid } of rows) {
          const u = await tenancy.getUserDoc(db, uid);
          if (!u || !canUseSubAccount(u, uid, ctx.subAccount, ctx.accountId)) continue;
          const mentioned = msg.mentions.includes(uid);
          const where = chat.kind === "channel" ? ` in ${chat.name}` : "";
          await writeNotification(db, { ...u, uid }, {
            type: mentioned ? "team_chat_mention" : "team_chat_message", sub_account_id: ctx.accountId, sub_account_name: ctx.subAccount?.name || "", agency_id: ctx.subAccount?.agency_id || null,
            title: mentioned ? `${msg.sender_name} mentioned you${where}` : `New message from ${msg.sender_name}${where}`,
            body: msg.body || msg.attachments.map((a) => a.name).join(", "),
            link: `/account/${ctx.accountId}/conversations?teamChat=${encodeURIComponent(chat.id)}`, record_id: chat.id,
          }, mentioned ? `teamchat_at_${msg.id}_${uid}` : `teamchat_${chat.id}_${uid}`);
        }
      });
    } catch (err) {
      req.log?.warn?.(`[team-chat] notifications of ${msg.id}: ${err.message}`);
    }
  }

  /* ---- chats ---- */

  api.get(base, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const chats = await chatDocs(pool, ctx);
    return { chats, unread: chats.reduce((n, c) => n + c.unread, 0) };
  });

  api.get(`${base}/unread`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query(`SELECT coalesce(sum((${UNREAD_SQL})), 0)::int AS n FROM team_chat_members m WHERE m.sub_account_id = $1 AND m.user_id = $2`, [ctx.accountId, ctx.uid]);
    return { unread: rows[0].n };
  });

  api.post(base, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const b = req.body || {};
    const id = await tx(ctx, async (db) => {
      if (b.kind === "dm") {
        const [other] = await peopleIn(db, ctx, [b.user_id]);
        if (!other) throw new InputError("Pick the person to message.");
        const key = JSON.stringify([ctx.uid, other].sort());
        await db.query(
          `INSERT INTO team_chats (id, sub_account_id, kind, dm_key, created_by) VALUES ($1, $2, 'dm', $3, $4)
           ON CONFLICT (sub_account_id, dm_key) WHERE dm_key IS NOT NULL DO NOTHING`,
          [newId(), ctx.accountId, key, ctx.uid],
        );
        const { rows: [chat] } = await db.query("SELECT * FROM team_chats WHERE sub_account_id = $1 AND dm_key = $2", [ctx.accountId, key]);
        await addMembers(db, ctx, chat, [ctx.uid, other]);
        await announce(db, ctx.accountId, chat.id);
        return chat.id;
      }
      if (b.kind !== "channel") throw new InputError("kind must be dm or channel.");
      const name = cleanChannelName(b.name);
      const ids = await peopleIn(db, ctx, b.member_ids);
      if (!ids.length) throw new InputError("Pick at least one person to add.");
      if (ids.length >= MAX_MEMBERS) throw new InputError("A chat can have at most 100 people.");
      const chat = { id: newId(), last_seq: 0 };
      await db.query("INSERT INTO team_chats (id, sub_account_id, kind, name, created_by) VALUES ($1, $2, 'channel', $3, $4)", [chat.id, ctx.accountId, name, ctx.uid]);
      await addMembers(db, ctx, chat, [ctx.uid, ...ids]);
      await announce(db, ctx.accountId, chat.id);
      return chat.id;
    });
    return reply.code(201).send({ chat: await chatDoc(pool, ctx, id) });
  });

  api.patch(`${base}/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    await tx(ctx, async (db) => {
      const c = await channel(db, ctx, req.params.id);
      await db.query("UPDATE team_chats SET name = $2, updated_at = now() WHERE id = $1", [c.id, cleanChannelName(req.body?.name)]);
      await announce(db, ctx.accountId, c.id);
    });
    return { chat: await chatDoc(pool, ctx, req.params.id) };
  });

  api.post(`${base}/:id/members`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    await tx(ctx, async (db) => {
      const c = await channel(db, ctx, req.params.id);
      const ids = await peopleIn(db, ctx, req.body?.user_ids);
      if (!ids.length) throw new InputError("Pick at least one person to add.");
      const { rows } = await db.query("SELECT user_id FROM team_chat_members WHERE chat_id = $1", [c.id]);
      if (new Set([...rows.map((r) => r.user_id), ...ids]).size > MAX_MEMBERS) throw new InputError("A chat can have at most 100 people.");
      await addMembers(db, ctx, c, ids);
      await announce(db, ctx.accountId, c.id);
    });
    return { chat: await chatDoc(pool, ctx, req.params.id) };
  });

  api.delete(`${base}/:id/members/:uid`, async (req) => {
    const self = req.params.uid === req.uid;
    // leaving needs only access (a viewer may leave); removing someone else is a change
    const ctx = await guard(req, req.params.accountId, self ? VIEW : WRITE);
    await tx(ctx, async (db) => {
      const c = await channel(db, ctx, req.params.id);
      if (!self && c.created_by !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) {
        throw new HttpError(403, "permission-denied", "Only the person who made this channel or an admin can remove people.");
      }
      await db.query("DELETE FROM team_chat_members WHERE chat_id = $1 AND user_id = $2", [c.id, req.params.uid]);
      await announce(db, ctx.accountId, c.id);
    });
    return { ok: true, chat: self ? null : await chatDoc(pool, ctx, req.params.id) };
  });

  /* ---- messages ---- */

  api.get(`${base}/:id/messages`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const c = await memberChat(pool, ctx, req.params.id);
    const before = Math.floor(Number(req.query?.before)) || null;
    const limit = Math.max(1, Math.min(100, Math.floor(Number(req.query?.limit)) || PAGE));
    const { rows } = await pool.query(
      "SELECT * FROM team_chat_messages WHERE chat_id = $1 AND ($3::bigint IS NULL OR seq < $3) ORDER BY seq DESC LIMIT $2",
      [c.id, limit + 1, before],
    );
    return { messages: rows.slice(0, limit).reverse().map(messageDoc), hasMore: rows.length > limit };
  });

  /** The members among the uids a message names (@mentions), without the sender. */
  async function mentionsIn(db, ctx, chatId, raw) {
    const ids = M.cleanMentions(raw).filter((x) => x !== ctx.uid);
    if (!ids.length) return [];
    return (await db.query("SELECT user_id FROM team_chat_members WHERE chat_id = $1 AND user_id = ANY ($2::text[])", [chatId, ids])).rows.map((r) => r.user_id);
  }

  api.post(`${base}/:id/messages`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const b = req.body || {};
    const { chat, row } = await tx(ctx, async (db) => {
      const c = await memberChat(db, ctx, req.params.id, { lock: true });
      const attachments = await cleanFiles(db, ctx.accountId, c.id, b.attachments);
      const body = cleanBody(b.body, attachments.length > 0);
      const mentions = await mentionsIn(db, ctx, c.id, b.mentions);
      const seq = Number(c.last_seq) + 1;
      const { rows } = await db.query(
        `INSERT INTO team_chat_messages (chat_id, seq, id, sub_account_id, sender_id, sender_name, body, mentions, attachments)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [c.id, seq, newId(), ctx.accountId, ctx.uid, String(ctx.actor.name || "Team member").slice(0, 120), body, mentions, JSON.stringify(attachments)],
      );
      await db.query("UPDATE team_chats SET last_seq = $2, last_message_at = now(), updated_at = now() WHERE id = $1", [c.id, seq]);
      await db.query("UPDATE team_chat_members SET last_read_seq = $3 WHERE chat_id = $1 AND user_id = $2", [c.id, ctx.uid, seq]);
      await announce(db, ctx.accountId, c.id);
      return { chat: c, row: rows[0] };
    });
    await notify(ctx, chat, row, req);
    return reply.code(201).send({ message: messageDoc(row) });
  });

  /** The caller's own, not deleted message. */
  async function ownMessage(db, ctx, chatId, mid) {
    const { rows } = await db.query("SELECT * FROM team_chat_messages WHERE chat_id = $1 AND id = $2 AND deleted_at IS NULL FOR UPDATE", [chatId, String(mid)]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Message not found.");
    if (rows[0].sender_id !== ctx.uid) throw new HttpError(403, "permission-denied", "You can only change your own messages.");
    return rows[0];
  }

  api.patch(`${base}/:id/messages/:mid`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const row = await tx(ctx, async (db) => {
      const c = await memberChat(db, ctx, req.params.id);
      const m = await ownMessage(db, ctx, c.id, req.params.mid);
      const body = cleanBody(req.body?.body, m.attachments.length > 0);
      const { rows } = await db.query(
        "UPDATE team_chat_messages SET body = $3, mentions = $4, edited_at = now() WHERE chat_id = $1 AND id = $2 RETURNING *",
        [c.id, m.id, body, await mentionsIn(db, ctx, c.id, req.body?.mentions)],
      );
      await announce(db, ctx.accountId, c.id);
      return rows[0];
    });
    return { message: messageDoc(row) };
  });

  api.delete(`${base}/:id/messages/:mid`, async (req) => {
    const ctx = await guard(req, req.params.accountId, WRITE);
    const row = await tx(ctx, async (db) => {
      const c = await memberChat(db, ctx, req.params.id);
      const m = await ownMessage(db, ctx, c.id, req.params.mid);
      const { rows } = await db.query(
        "UPDATE team_chat_messages SET body = '', mentions = '{}', attachments = '[]', deleted_at = now() WHERE chat_id = $1 AND id = $2 RETURNING *",
        [c.id, m.id],
      );
      await announce(db, ctx.accountId, c.id);
      return rows[0];
    });
    return { message: messageDoc(row) };
  });

  api.post(`${base}/:id/read`, async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    await tx(ctx, async (db) => {
      const c = await memberChat(db, ctx, req.params.id);
      const seq = Number(req.body?.seq);
      if (!Number.isInteger(seq) || seq < 0) throw new InputError("seq must be a message number.");
      const { rowCount } = await db.query(
        "UPDATE team_chat_members SET last_read_seq = $3 WHERE chat_id = $1 AND user_id = $2 AND last_read_seq < $3",
        [c.id, ctx.uid, Math.min(seq, Number(c.last_seq))],
      );
      if (!rowCount) return;
      await db.query(
        `UPDATE staff_notifications SET read = true, read_at = now(), updated_at = now()
          WHERE user_id = $1 AND record_id = $2 AND type IN ('team_chat_message', 'team_chat_mention') AND NOT read`,
        [ctx.uid, c.id],
      );
      await announce(db, ctx.accountId, c.id);
    });
    return { ok: true };
  });
}
