/**
 * Conversations data access (migrations/101_conversations.sql). `db` is a pg Pool or a client inside withTx.
 * Everything is scoped by sub_account_id first; lists are keyset pages (created_at DESC, id DESC), never OFFSET.
 *
 * Importer entry points (Firestore document -> rows, ids kept): upsertTwilioCredDoc, upsertActivityDoc,
 * upsertConversationStateDoc, upsertScheduledMessageDoc, upsertCallRecordingDoc, markInboundSeen.
 */
import { decodeCursor, encodeCursor } from "../lib/cursor.js";
import { InputError } from "../lib/contactModel.js";
import { tagKey } from "../lib/tags.js";
import { slaSqlCondition } from "./sla.js";
import { newId } from "../lib/ids.js";
import { subAccountDialCode } from "../lib/phoneDefault.js";
import { activityDoc, activityRowFromDoc, digitsOf, INBOX_MESSAGE_TYPES, nextRecordingStatus, tailOf } from "./model.js";
import { findMatchingContact } from "../repo/contactMatch.js";

export const MAX_MESSAGES_PAGE = 1500;
export const MAX_CONVERSATIONS_PAGE = 200;
const SECRET_FIELD = /token|secret|password|private|credential/i;

/* ---- Twilio credentials and the Phone System ------------------------------------------------------------------- */

const CRED_COLS = ["account_sid", "api_key_sid", "twiml_app_sid", "default_number", "whatsapp_number", "default_country_code"];
const isDefaultKey = (k) => k === "agency_default" || String(k || "").startsWith("agency_default:");

/**
 * Stores a TwilioCredentials document (the importer passes the Firestore doc; secrets are sealed with `box`).
 * A field left out keeps its stored value, like upsertTwilioCredDoc in the Firebase version ("never overwrite a secret
 * with an empty value"). Keeps phone_number_assignments in step. -> the stored credentials (secrets opened).
 */
export async function upsertTwilioCredDoc(db, box, docId, doc) {
  const key = String(doc?.sub_account_id || "").trim();
  if (!key) throw new InputError("A credentials document needs sub_account_id.");
  const data = {};
  for (const [k, v] of Object.entries(doc || {})) {
    if (["sub_account_id", "agency_id", "auth_token", "api_secret", "assigned_numbers", "phone_numbers", "created_at", "updated_at", ...CRED_COLS].includes(k)) continue;
    if (SECRET_FIELD.test(k)) continue; // an unknown secret is never stored in clear
    data[k] = v;
  }
  const str = (v) => (v === undefined || v === null || String(v).trim() === "" ? null : String(v).trim());
  const vals = {
    agency_id: str(doc.agency_id),
    ...Object.fromEntries(CRED_COLS.map((c) => [c, str(doc[c])])),
    auth_token_enc: str(doc.auth_token) ? box.seal(str(doc.auth_token)) : null,
    api_secret_enc: str(doc.api_secret) ? box.seal(str(doc.api_secret)) : null,
    assigned_numbers: Array.isArray(doc.assigned_numbers) ? doc.assigned_numbers.map(String).filter(Boolean) : null,
    phone_numbers: Array.isArray(doc.phone_numbers) ? JSON.stringify(doc.phone_numbers) : null,
  };
  const cols = Object.keys(vals);
  const p = [docId || newId(), key, ...cols.map((c) => vals[c]), JSON.stringify(data), doc.updated_at ? new Date(doc.updated_at).toISOString() : new Date().toISOString()];
  const { rows } = await db.query(
    `INSERT INTO twilio_credentials AS t (id, cred_key, ${cols.join(", ")}, data, updated_at)
     VALUES ($1, $2, ${cols.map((c, i) => (c === "phone_numbers" ? `coalesce($${i + 3}::jsonb, '[]')` : c === "assigned_numbers" ? `coalesce($${i + 3}::text[], '{}')` : `$${i + 3}`)).join(", ")}, $${cols.length + 3}, $${cols.length + 4})
     ON CONFLICT (cred_key) DO UPDATE SET ${cols.filter((c) => c !== "assigned_numbers" && c !== "phone_numbers").map((c) => `${c} = coalesce(EXCLUDED.${c}, t.${c})`).join(", ")},
       assigned_numbers = CASE WHEN $${cols.indexOf("assigned_numbers") + 3}::text[] IS NULL THEN t.assigned_numbers ELSE EXCLUDED.assigned_numbers END,
       phone_numbers = CASE WHEN $${cols.indexOf("phone_numbers") + 3}::jsonb IS NULL THEN t.phone_numbers ELSE EXCLUDED.phone_numbers END,
       data = t.data || EXCLUDED.data, updated_at = EXCLUDED.updated_at
     RETURNING *`,
    p,
  );
  await syncAssignments(db, rows[0]);
  return credFromRow(rows[0], box);
}

/** phone_number_assignments for one credentials row (a sub-account's own numbers; agency defaults own none). */
export async function syncAssignments(db, row) {
  const accountId = row.sub_account_id;
  if (!accountId) return;
  const want = new Map();
  const add = (n, flags) => {
    const d = digitsOf(n);
    if (d.length < 7) return;
    const cur = want.get(d) || { phone: String(n).replace(/^whatsapp:/i, ""), is_default: false, is_whatsapp: false, assigned: false };
    want.set(d, { ...cur, ...Object.fromEntries(Object.entries(flags).map(([k, v]) => [k, cur[k] || v])) });
  };
  for (const n of row.assigned_numbers || []) add(n, { assigned: true });
  if (row.default_number) add(row.default_number, { is_default: true });
  if (row.whatsapp_number) add(row.whatsapp_number, { is_whatsapp: true });
  await db.query("DELETE FROM phone_number_assignments WHERE sub_account_id = $1 AND NOT (digits = ANY ($2::text[]))", [accountId, [...want.keys()]]);
  for (const [d, n] of want) {
    await db.query(
      `INSERT INTO phone_number_assignments (sub_account_id, digits, phone_number, account_sid, is_default, is_whatsapp, assigned, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now())
       ON CONFLICT (sub_account_id, digits) DO UPDATE SET phone_number = EXCLUDED.phone_number, account_sid = EXCLUDED.account_sid,
         is_default = EXCLUDED.is_default, is_whatsapp = EXCLUDED.is_whatsapp, assigned = EXCLUDED.assigned, updated_at = now()`,
      [accountId, d, n.phone, row.account_sid, n.is_default, n.is_whatsapp, n.assigned],
    );
  }
}

/** A row -> the credentials document the send / webhook code uses (secrets opened; NEVER sent to a browser). */
export function credFromRow(r, box) {
  if (!r) return null;
  return {
    ...(r.data || {}),
    id: r.id,
    sub_account_id: r.cred_key,
    agency_id: r.agency_id,
    account_sid: r.account_sid,
    auth_token: r.auth_token_enc ? box.open(r.auth_token_enc) : null,
    api_key_sid: r.api_key_sid,
    api_secret: r.api_secret_enc ? box.open(r.api_secret_enc) : null,
    twiml_app_sid: r.twiml_app_sid,
    default_number: r.default_number,
    whatsapp_number: r.whatsapp_number,
    default_country_code: r.default_country_code,
    assigned_numbers: r.assigned_numbers || [],
    phone_numbers: r.phone_numbers || [],
    updated_at: r.updated_at instanceof Date ? r.updated_at.toISOString() : r.updated_at,
  };
}

export async function getCredExact(db, box, key) {
  const { rows } = await db.query("SELECT * FROM twilio_credentials WHERE cred_key = $1", [key]);
  return credFromRow(rows[0], box);
}

/**
 * The calling code a number without one belongs to, for this sub-account (lib/phoneDefault.js subAccountDialCode): its
 * own phone country setting, else the country of its country / time zone (America/New_York -> "1", Asia/Kolkata ->
 * "91"), else "1". Never a blanket "91": US sub-accounts with 10-digit contact numbers were sent to +91... and Twilio
 * refused them as landlines.
 */
export function countryCodeForAccount(sub = {}) {
  return subAccountDialCode(sub, "1");
}

/** The sub-account's calling code ("" when it has no location at all). */
export async function subAccountDialCodeOf(db, accountId) {
  const { rows } = await db.query("SELECT id, timezone, country, data, settings FROM sub_accounts WHERE id = $1", [accountId]);
  return rows[0] ? subAccountDialCode(rows[0], "") : "";
}

/**
 * The credentials with `default_country_code` = the SUB-ACCOUNT's calling code (owner, 2026-12: a number without "+"
 * uses the sub-account location), so SMS / MMS, calls and WhatsApp never read it with a shared or agency default; the
 * stored setting counts only when the sub-account has no location at all.
 */
export async function getCredFor(db, box, accountId, agencyId = undefined) {
  const cred = await getCredForRaw(db, box, accountId, agencyId);
  if (!cred || isDefaultKey(accountId)) return cred;
  const dial = await subAccountDialCodeOf(db, accountId);
  return { ...cred, default_country_code: dial || cred.default_country_code || "1", stored_default_country_code: cred.default_country_code || null };
}

/**
 * credentialsStore.getTwilioCredDoc: the sub-account's own credentials, else its agency's default, else the legacy
 * platform default when no other agency owns it. -> credentials with `sub_account_id` = the key it was found under.
 */
async function getCredForRaw(db, box, accountId, agencyId = undefined) {
  if (isDefaultKey(accountId)) return getCredExact(db, box, accountId);
  const own = await getCredExact(db, box, accountId);
  if (own) return own;
  let agency = agencyId;
  if (agency === undefined) agency = (await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId])).rows[0]?.agency_id || null;
  if (agency) {
    const scoped = await getCredExact(db, box, `agency_default:${agency}`);
    if (scoped) return scoped;
  }
  const legacy = await getCredExact(db, box, "agency_default");
  return legacy && (!legacy.agency_id || legacy.agency_id === agency) ? legacy : null;
}

export async function credsByAccountSid(db, box, accountSid) {
  if (!accountSid) return [];
  const { rows } = await db.query("SELECT * FROM twilio_credentials WHERE account_sid = $1 ORDER BY updated_at DESC, cred_key", [accountSid]);
  return rows.map((r) => credFromRow(r, box));
}

/**
 * Which sub-account an incoming text / call to `to` belongs to (credentialsStore.getTwilioCredDocForInbound):
 * 1. the number is assigned to exactly one sub-account of that Twilio account; several -> the one that has the
 *    sender as a contact, else the one that texted the sender, else the most recently updated;
 * 2. it is a sub-account's default / WhatsApp number; 3. it is in a sub-account's cached number list;
 * 4. any sub-account on that Twilio account; 5. the first credentials (an agency default). -> credentials or null.
 */
export async function routeInbound(db, box, accountSid, to, from = null) {
  const creds = await credsByAccountSid(db, box, accountSid);
  if (!creds.length) return null;
  const subs = creds.filter((c) => !isDefaultKey(c.sub_account_id));
  const toD = digitsOf(to);
  if (toD) {
    const { rows } = await db.query(
      `SELECT sub_account_id, assigned, is_default, is_whatsapp FROM phone_number_assignments WHERE account_sid = $1 AND digits = $2`,
      [accountSid, toD],
    );
    const byId = new Map(subs.map((c) => [c.sub_account_id, c]));
    const assigned = rows.filter((r) => r.assigned && byId.has(r.sub_account_id)).map((r) => byId.get(r.sub_account_id));
    if (assigned.length === 1) return assigned[0];
    if (assigned.length > 1) {
      const tail = tailOf(from);
      if (tail.length >= 7) {
        for (const c of assigned) {
          const hit = await db.query("SELECT 1 FROM contacts WHERE sub_account_id = $1 AND phone_tail = $2 AND deleted_at IS NULL LIMIT 1", [c.sub_account_id, tail]);
          if (hit.rowCount) return c;
        }
        for (const c of assigned) {
          const hit = await db.query("SELECT 1 FROM activities WHERE sub_account_id = $1 AND party_digits = $2 AND direction = 'outbound' LIMIT 1", [c.sub_account_id, tail]);
          if (hit.rowCount) return c;
        }
      }
      return assigned[0]; // newest updated first (credsByAccountSid order)
    }
    const defaults = subs.filter((c) => digitsOf(c.default_number) === toD || digitsOf(c.whatsapp_number) === toD);
    if (defaults.length) return defaults[0];
    const cached = subs.filter((c) => (c.phone_numbers || []).some((n) => digitsOf(n?.phone_number || n?.phoneNumber) === toD));
    if (cached.length) return cached[0];
  }
  return subs[0] || creds[0];
}

/** The sub-account's numbers for the composer / dialer "From" pickers (no secrets). */
export async function phoneSystem(db, box, accountId) {
  const cred = await getCredFor(db, box, accountId);
  const { rows } = await db.query("SELECT * FROM phone_number_assignments WHERE sub_account_id = $1 ORDER BY is_default DESC, phone_number", [accountId]);
  return {
    configured: Boolean(cred?.account_sid && (cred.auth_token || (cred.api_key_sid && cred.api_secret))),
    browser_calling: Boolean(cred?.api_key_sid && cred?.api_secret && cred?.twiml_app_sid),
    shared_from: cred && cred.sub_account_id !== accountId ? "agency_default" : null,
    default_number: cred?.default_number || null,
    whatsapp_number: cred?.whatsapp_number || null,
    assigned_numbers: cred?.sub_account_id === accountId ? cred.assigned_numbers : [],
    numbers: rows.map((r) => ({ phone_number: r.phone_number, is_default: r.is_default, is_whatsapp: r.is_whatsapp, assigned: r.assigned, webhook_target: r.webhook_target })),
  };
}

/* ---- contacts the conversations module reads / creates --------------------------------------------------------- */

/**
 * The contact with this phone (last 10 digits), oldest first: the duplicate rule (repo/contactMatch.js, email first
 * then phone) with only a phone to go on. Inbound SMS / WhatsApp / calls use it; a match is never changed by it.
 */
export async function findContactByPhone(db, accountId, phone) {
  if (tailOf(phone).length < 7) return null;
  return (await findMatchingContact(db, accountId, { phone })).contact;
}

/** smsInbound's fallback: a contact this sub-account texted at this number. */
export async function contactTextedAt(db, accountId, phone) {
  const tail = tailOf(phone);
  if (tail.length < 7) return null;
  const { rows } = await db.query(
    `SELECT c.* FROM activities a JOIN contacts c ON c.sub_account_id = a.sub_account_id AND c.id = a.contact_id AND c.deleted_at IS NULL
      WHERE a.sub_account_id = $1 AND a.party_digits = $2 AND a.direction = 'outbound' AND a.contact_id IS NOT NULL
      ORDER BY a.created_at DESC LIMIT 1`,
    [accountId, tail],
  );
  return rows[0] || null;
}

/** Sets contact.conversation_number (server-kept, in `extra` like every other Firestore-only field). */
export async function setConversationNumber(db, accountId, contactId, value, actor = "system") {
  await db.query(
    `UPDATE contacts SET extra = extra || jsonb_build_object('conversation_number', $3::jsonb), updated_at = now(), version = version + 1,
            updated_by = $4, updated_by_source = 'conversations'
      WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL`,
    [accountId, contactId, JSON.stringify(value), actor],
  );
}

/* ---- activities ------------------------------------------------------------------------------------------------ */

const ROW_COLS = ["id", "sub_account_id", "agency_id", "contact_id", "type", "direction", "status", "title", "body", "from_number", "to_number", "provider_sid", "sender_id", "data", "created_at"];

/** Inserts a message / call / note. `onConflict: "nothing"` -> null when that id exists (webhook retries). */
export async function insertActivity(db, row, { onConflict = "error" } = {}) {
  const vals = ROW_COLS.map((c) => (c === "data" ? JSON.stringify(row.data || {}) : row[c] ?? null));
  if (!vals[0]) vals[0] = newId();
  if (!vals[ROW_COLS.indexOf("created_at")]) vals[ROW_COLS.indexOf("created_at")] = new Date().toISOString();
  const { rows } = await db.query(
    `INSERT INTO activities (${ROW_COLS.join(", ")}, updated_at) VALUES (${ROW_COLS.map((_, i) => `$${i + 1}`).join(", ")}, now())
     ${onConflict === "nothing" ? "ON CONFLICT (id) DO NOTHING" : ""} RETURNING *`,
    vals,
  );
  return rows[0] || null;
}

/** Importer: the Firestore Activity document as a row (replaces an existing one with the same id). */
export async function upsertActivityDoc(db, id, doc) {
  const r = activityRowFromDoc(id, doc);
  const vals = ROW_COLS.map((c) => (c === "data" ? JSON.stringify(r.data || {}) : r[c] ?? null));
  await db.query(
    `INSERT INTO activities (${ROW_COLS.join(", ")}, updated_at) VALUES (${ROW_COLS.map((_, i) => `$${i + 1}`).join(", ")}, coalesce($${ROW_COLS.length + 1}::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE SET ${ROW_COLS.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ")}, updated_at = EXCLUDED.updated_at`,
    [...vals, r.updated_at],
  );
}

/** Patches one activity: columns and/or a jsonb merge into data (null values remove keys). */
export async function patchActivity(db, accountId, id, { columns = {}, data = null } = {}) {
  const sets = [];
  const p = [accountId, id];
  for (const [k, v] of Object.entries(columns)) {
    if (!["status", "title", "body", "from_number", "to_number", "contact_id", "direction", "type"].includes(k)) throw new Error(`activities.${k} is not patchable`);
    p.push(v);
    sets.push(`${k} = $${p.length}`);
  }
  if (data && Object.keys(data).length) {
    const remove = Object.keys(data).filter((k) => data[k] === null);
    const keep = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== null));
    p.push(JSON.stringify(keep));
    let expr = `(data || $${p.length}::jsonb)`;
    if (remove.length) {
      p.push(remove);
      expr = `(${expr} - $${p.length}::text[])`;
    }
    sets.push(`data = ${expr}`);
  }
  if (!sets.length) return getActivity(db, accountId, id);
  const { rows } = await db.query(`UPDATE activities SET ${sets.join(", ")}, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *`, p);
  return rows[0] || null;
}

export async function getActivity(db, accountId, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM activities WHERE sub_account_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`, [accountId, id]);
  return rows[0] || null;
}

/** The activity a Twilio status callback names (MessageSid / CallSid), any sub-account. */
export async function activityByProviderSid(db, sid, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM activities WHERE provider_sid = $1 ORDER BY created_at LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`, [sid]);
  return rows[0] || null;
}

/**
 * A page of messages, newest first. What the inbox reads (src/components/conversations/useInboxMessages.js):
 *   {}                                  the sub-account's newest messages (inbox window)
 *   { direction: "inbound" }            the newest customer messages
 *   { contactId }                       one contact's thread
 *   { numbers, unassigned }             messages with / to these numbers (unassigned: only those without a contact)
 *   types (default: inbox types), since (only newer than, for live refresh), cursor, limit
 */
export async function listMessages(db, accountId, { contactId = null, direction = null, numbers = null, unassigned = false, types = null, since = null, cursor = null, limit = 200 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 200, 1), MAX_MESSAGES_PAGE);
  const p = [accountId];
  const add = (v) => { p.push(v); return `$${p.length}`; };
  const where = ["a.sub_account_id = $1"];
  const typeList = types && types.length ? types : INBOX_MESSAGE_TYPES;
  // The inbox types list is the partial index predicate: use the function so the planner matches it.
  where.push(types && types.length ? `a.type = ANY (${add(typeList)}::text[])` : "a.type = ANY (crm_inbox_types())");
  if (contactId) where.push(`a.contact_id = ${add(contactId)}`);
  if (direction) where.push(`a.direction = ${add(direction)}`);
  if (numbers) {
    const tails = [...new Set(numbers.map(tailOf).filter((t) => t.length >= 5))];
    if (!tails.length) return { rows: [], nextCursor: null };
    where.push(`a.party_digits = ANY (${add(tails)}::text[])`);
  }
  if (unassigned) where.push("a.contact_id IS NULL");
  if (since) where.push(`a.created_at > ${add(new Date(since).toISOString())}::timestamptz`);
  const cur = decodeCursor(cursor, "messages", "desc");
  if (cur?.error) throw new InputError(cur.error);
  if (cur) where.push(`(a.created_at, a.id) < (${add(cur.value)}::timestamptz, ${add(cur.id)})`);
  const { rows } = await db.query(`SELECT a.* FROM activities a WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC, a.id DESC LIMIT ${n + 1}`, p);
  const more = rows.length > n;
  const page = more ? rows.slice(0, n) : rows;
  const last = page[page.length - 1];
  return { rows: page, nextCursor: more ? encodeCursor("messages", "desc", last.created_at.toISOString(), last.id) : null };
}

/**
 * One conversation's thread, newest first. Notes written on the contact page are Activity rows of type note in the
 * same table (migration 102), so they show in the conversation as in Firebase.
 */
export async function listThread(db, accountId, { contactId = null, digits = null, cursor = null, limit = 200 } = {}) {
  const n = Math.min(Math.max(Number(limit) || 200, 1), 500);
  const cur = decodeCursor(cursor, "thread", "desc");
  if (cur?.error) throw new InputError(cur.error);
  const key = contactId || `n:${digits}`;
  const p = [accountId, key];
  const after = cur ? (p.push(cur.value, cur.id), `AND (created_at, id) < ($${p.length - 1}::timestamptz, $${p.length})`) : "";
  const { rows } = await db.query(
    `SELECT * FROM activities WHERE sub_account_id = $1 AND conv_key = $2 AND type = ANY (crm_inbox_types()) ${after}
      ORDER BY created_at DESC, id DESC LIMIT ${n + 1}`,
    p,
  );
  const more = rows.length > n;
  const page = more ? rows.slice(0, n) : rows;
  const last = page[page.length - 1];
  return { rows: page, nextCursor: more ? encodeCursor("thread", "desc", last.created_at.toISOString(), last.id) : null };
}

/* ---- conversation list, unread counts, states ------------------------------------------------------------------ */

const ms = (col) => `coalesce(floor(extract(epoch FROM ${col}) * 1000)::bigint, 0)`;
/**
 * Unread for person $uid (conversationReadModel, server approximation for lists and badges): the customer wrote after
 * the team's last personal reply and after the newest read receipt (the team's or this person's), or someone marked
 * it unread and nobody read it since. The browser still decides from the loaded messages with conversationReadModel.
 */
const UNREAD = (uidParam) => `(
  (c.last_inbound_at IS NOT NULL AND (c.last_reply_at IS NULL OR c.last_reply_at < c.last_inbound_at)
    AND ${ms("c.last_inbound_at")} > greatest(coalesce(s.last_read_at, 0), coalesce((s.read_by ->> ${uidParam})::bigint, 0)))
  OR (coalesce(s.manual_unread_at, 0) > greatest(coalesce(s.last_read_at, 0), coalesce((s.read_by ->> ${uidParam})::bigint, 0)))
)`;

/**
 * The inbox filters (model.js parseConversationFilters) as one SQL condition. A conversation without a contact row has
 * empty contact fields, exactly like the browser's matchesContactFilters (src/lib/conversationContactFilters.js).
 * `add(value)` -> "$n".
 */
/**
 * The inbox list's orders (keyset, each with an index): latest / oldest = all messages, manual_latest / manual_oldest =
 * "Latest / Oldest - Manual Messages" (the newest message a person wrote; conversations with only automated messages
 * sort as 1970, conversations_manual index).
 */
export const LIST_SORTS = {
  latest: { col: "c.last_message_at", key: "last_message_at", dir: "desc", cursor: "conversations" },
  oldest: { col: "c.last_message_at", key: "last_message_at", dir: "asc", cursor: "conversations" },
  manual_latest: { col: "c.last_manual_at", key: "last_manual_at", dir: "desc", cursor: "conversations_manual" },
  manual_oldest: { col: "c.last_manual_at", key: "last_manual_at", dir: "asc", cursor: "conversations_manual" },
};

export function filterConditionSql(filters, add, { sla = null } = {}) {
  if (!filters?.conditions?.length) return null;
  const DND_ON = "(coalesce(ct.dnd, false) OR EXISTS (SELECT 1 FROM jsonb_each(coalesce(ct.dnd_settings, '{}'::jsonb)) e WHERE e.value = 'true'::jsonb))";
  const parts = filters.conditions.map((c) => {
    let expr;
    switch (c.type) {
      case "tag": expr = `ct.tag_keys @> ARRAY[${add(tagKey(c.value))}]::text[]`; break;
      case "assigned": expr = c.value === "none" ? "nullif(ct.assigned_to, '') IS NULL" : `ct.assigned_to = ${add(c.value)}`; break;
      case "status": expr = `coalesce(ct.status, '') = ${add(c.value)}`; break;
      case "source": expr = `coalesce(ct.source, '') = ${add(c.value)}`; break;
      case "dnd": return c.value === "on" ? DND_ON : `NOT ${DND_ON}`;
      // An internal comment of this conversation @mentions the person (activities_thread index).
      case "mention": return `EXISTS (SELECT 1 FROM activities a WHERE a.sub_account_id = c.sub_account_id AND a.conv_key = c.conv_key AND a.type = 'note' AND coalesce(a.data -> 'mentions', '[]'::jsonb) ? ${add(c.value)})`;
      case "channel": expr = `coalesce(c.last_type, 'sms') = ${add(c.value)}`; break;
      case "direction": expr = `c.last_direction = ${add(c.value)}`; break;
      case "last_message": return `coalesce(c.last_message_at ${c.op === "after" ? ">=" : "<"} ${add(c.value)}::timestamptz, false)`;
      case "created": return `coalesce(ct.created_at ${c.op === "after" ? ">=" : "<"} ${add(c.value)}::timestamptz, false)`;
      // A teammate follows the contact (contacts.extra.followers, GIN index contacts_followers).
      case "follower": expr = `(ct.extra -> 'followers') ? ${add(c.value)}`; break;
      case "outbound_type": expr = `c.last_outbound_kind = ${add(c.value)}`; break;
      // SLA status: the sub-account's settings decide which clock and which targets (server/src/conversations/sla.js).
      case "sla": expr = slaSqlCondition(c.value, sla, add, "now()"); break;
      default: throw new InputError("Unknown filter type.");
    }
    return c.op === "is_not" ? `NOT coalesce(${expr}, false)` : `coalesce(${expr}, false)`;
  });
  return `(${parts.join(filters.match === "any" ? " OR " : " AND ")})`;
}

/**
 * filter: all | unread | starred | inbound ("customer wrote last") | unassigned (no contact).
 * filters: the inbox's Filters drawer (contact fields, last message), see filterConditionSql.
 */
export async function listConversations(db, accountId, { uid, filter = "all", cursor = null, limit = 50, contactIds = null, filters = null, sla = null, sort = "latest" } = {}) {
  const n = Math.min(Math.max(Number(limit) || 50, 1), MAX_CONVERSATIONS_PAGE);
  const p = [accountId, uid || ""];
  const where = ["c.sub_account_id = $1"];
  if (filter === "unread") where.push(UNREAD("$2"));
  else if (filter === "starred") where.push("$2 = ANY (s.starred_by)");
  else if (filter === "inbound") where.push("c.last_direction = 'inbound'");
  else if (filter === "unassigned") where.push("c.contact_id IS NULL");
  else if (filter !== "all") throw new InputError("filter must be all, unread, starred, inbound or unassigned.");
  if (contactIds) {
    p.push(contactIds);
    where.push(`c.conv_key = ANY ($${p.length}::text[])`);
  }
  const fsql = filterConditionSql(filters, (v) => { p.push(v); return `$${p.length}`; }, { sla });
  if (fsql) where.push(fsql);
  const order = LIST_SORTS[sort];
  if (!order) throw new InputError(`sort must be ${Object.keys(LIST_SORTS).join(", ")}.`);
  const cur = decodeCursor(cursor, order.cursor, order.dir);
  if (cur?.error) throw new InputError(cur.error);
  if (cur) {
    p.push(cur.value, cur.id);
    where.push(`(${order.col}, c.conv_key) ${order.dir === "desc" ? "<" : ">"} ($${p.length - 1}::timestamptz, $${p.length})`);
  }
  const { rows } = await db.query(
    `SELECT c.*, s.read_by, s.last_read_at, s.last_read_by, s.manual_unread_at, s.starred_by, ${UNREAD("$2")} AS unread,
            ct.first_name, ct.last_name, ct.phone, ct.email, ct.company_name, ct.job_title, ct.assigned_to, ct.tags, ct.dnd, ct.dnd_settings,
            ct.status, ct.source, ct.created_at AS contact_created_at
       FROM conversations c
       LEFT JOIN conversation_states s ON s.sub_account_id = c.sub_account_id AND s.contact_id = c.conv_key
       LEFT JOIN contacts ct ON ct.sub_account_id = c.sub_account_id AND ct.id = c.contact_id
      WHERE ${where.join(" AND ")}
      ORDER BY ${order.col} ${order.dir.toUpperCase()}, c.conv_key ${order.dir.toUpperCase()} LIMIT ${n + 1}`,
    p,
  );
  const more = rows.length > n;
  const page = more ? rows.slice(0, n) : rows;
  const last = page[page.length - 1];
  return { rows: page, nextCursor: more ? encodeCursor(order.cursor, order.dir, last[order.key].toISOString(), last.conv_key) : null };
}

export async function unreadCount(db, accountId, uid) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS unread FROM conversations c
       LEFT JOIN conversation_states s ON s.sub_account_id = c.sub_account_id AND s.contact_id = c.conv_key
      WHERE c.sub_account_id = $1 AND (c.last_inbound_at IS NOT NULL OR s.manual_unread_at IS NOT NULL) AND ${UNREAD("$2")}`,
    [accountId, uid || ""],
  );
  return rows[0].unread;
}

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

export function conversationDoc(r) {
  const name = [r.first_name, r.last_name].filter(Boolean).join(" ").trim();
  return {
    id: r.conv_key,
    contact_id: r.contact_id,
    party_digits: r.party_digits || null,
    contact: r.contact_id ? { id: r.contact_id, name: name || r.phone || r.email || "", first_name: r.first_name, last_name: r.last_name, phone: r.phone, email: r.email, company: r.company_name, job_title: r.job_title || null, assigned_to: r.assigned_to, tags: r.tags || [], dnd: Boolean(r.dnd), dnd_settings: r.dnd_settings || {}, status: r.status || null, source: r.source || null, created_date: iso(r.contact_created_at) } : null,
    last_message: { id: r.last_message_id, type: r.last_type, direction: r.last_direction, status: r.last_status, preview: r.last_preview, created_date: iso(r.last_message_at) },
    last_message_at: iso(r.last_message_at),
    last_inbound_at: iso(r.last_inbound_at),
    last_reply_at: iso(r.last_reply_at),
    last_manual_at: r.last_manual_at && r.last_manual_at.getTime?.() > 0 ? iso(r.last_manual_at) : null,
    last_outbound_kind: r.last_outbound_kind || null,
    sla_since: { h: iso(r.sla_since_h), hw: iso(r.sla_since_hw), ha: iso(r.sla_since_ha), hwa: iso(r.sla_since_hwa) },
    sla_dismissed_at: iso(r.sla_dismissed_at),
    unread: Boolean(r.unread),
    starred_by: r.starred_by || [],
    state: { read_by: r.read_by || {}, last_read_at: Number(r.last_read_at) || 0, last_read_by: r.last_read_by || null, manual_unread_at: r.manual_unread_at ? Number(r.manual_unread_at) : null },
  };
}

export function stateDoc(r) {
  if (!r) return null;
  return {
    ...(r.data || {}),
    id: r.id,
    sub_account_id: r.sub_account_id,
    contact_id: r.contact_id,
    read_by: Object.fromEntries(Object.entries(r.read_by || {}).map(([k, v]) => [k, Number(v) || 0])),
    last_read_at: Number(r.last_read_at) || 0,
    last_read_by: r.last_read_by || null,
    ...(r.manual_unread_at ? { manual_unread_at: Number(r.manual_unread_at) } : {}),
    starred_by: r.starred_by || [],
    updated_at: iso(r.updated_at),
  };
}

const stateId = (accountId, key) => `${accountId}_${key}`;

/** useConversationStates: the newest `limit` states, those this person starred, and the ones asked for by key. */
export async function listStates(db, accountId, { uid = null, keys = null, limit = 1000 } = {}) {
  if (keys) {
    const { rows } = await db.query("SELECT * FROM conversation_states WHERE sub_account_id = $1 AND contact_id = ANY ($2::text[])", [accountId, keys]);
    return rows;
  }
  const { rows } = await db.query(
    `(SELECT * FROM conversation_states WHERE sub_account_id = $1 ORDER BY updated_at DESC LIMIT $2)
     UNION SELECT * FROM conversation_states WHERE sub_account_id = $1 AND $3 = ANY (starred_by)`,
    [accountId, Math.min(Number(limit) || 1000, 5000), uid || ""],
  );
  return rows;
}

/** "Mark as read" (conversationStateModel.readPatch): receipts only move forward; clears a manual unread. */
export async function markRead(db, accountId, key, uid, seenUpTo) {
  const upTo = Math.max(Math.floor(Number(seenUpTo) || 0), 0);
  const { rows } = await db.query(
    `INSERT INTO conversation_states AS s (id, sub_account_id, contact_id, read_by, last_read_at, last_read_by, manual_unread_at, updated_at)
     VALUES ($1, $2, $3, jsonb_build_object($4::text, $5::bigint), $5, $4, NULL, now())
     ON CONFLICT (id) DO UPDATE SET
       last_read_at = greatest(s.last_read_at, $5), last_read_by = CASE WHEN $5 > s.last_read_at THEN $4 ELSE s.last_read_by END,
       read_by = s.read_by || jsonb_build_object($4::text, greatest(coalesce((s.read_by ->> $4)::bigint, 0), $5)),
       manual_unread_at = NULL,
       updated_at = CASE WHEN $5 > s.last_read_at OR $5 > coalesce((s.read_by ->> $4)::bigint, 0) OR s.manual_unread_at IS NOT NULL THEN now() ELSE s.updated_at END
     RETURNING *`,
    [stateId(accountId, key), accountId, key, uid, upTo],
  );
  return rows[0];
}

/** "Mark as unread" (unreadPatch + the manual flag): receipts cleared for everyone, manual_unread_at = now (ms). */
export async function markUnread(db, accountId, key, nowMs = Date.now()) {
  const { rows } = await db.query(
    `INSERT INTO conversation_states AS s (id, sub_account_id, contact_id, last_read_at, manual_unread_at, updated_at)
     VALUES ($1, $2, $3, 0, $4, now())
     ON CONFLICT (id) DO UPDATE SET last_read_at = 0, manual_unread_at = $4, updated_at = now(),
       read_by = coalesce((SELECT jsonb_object_agg(k, 0) FROM jsonb_object_keys(s.read_by) AS k), '{}')
     RETURNING *`,
    [stateId(accountId, key), accountId, key, nowMs],
  );
  // The flag the browser's read model reads lives on the conversation's last message (Firestore manual_unread_at).
  await db.query(
    `UPDATE activities SET data = data || jsonb_build_object('manual_unread_at', $3::bigint), updated_at = now()
      WHERE id = (SELECT id FROM activities WHERE sub_account_id = $1 AND conv_key = $2 AND type = ANY (crm_inbox_types()) AND type <> 'note'
                  ORDER BY created_at DESC, id DESC LIMIT 1)`,
    [accountId, key, nowMs],
  );
  return rows[0];
}

export async function setStar(db, accountId, key, uid, starred) {
  const { rows } = await db.query(
    `INSERT INTO conversation_states AS s (id, sub_account_id, contact_id, starred_by, updated_at)
     VALUES ($1, $2, $3, CASE WHEN $5 THEN ARRAY[$4::text] ELSE '{}'::text[] END, now())
     ON CONFLICT (id) DO UPDATE SET
       starred_by = CASE WHEN $5 THEN (CASE WHEN $4 = ANY (s.starred_by) THEN s.starred_by ELSE s.starred_by || $4::text END)
                         ELSE array_remove(s.starred_by, $4::text) END,
       updated_at = CASE WHEN ($4 = ANY (s.starred_by)) = $5 THEN s.updated_at ELSE now() END
     RETURNING *`,
    [stateId(accountId, key), accountId, key, uid, Boolean(starred)],
  );
  return rows[0];
}

/** Importer: ConversationState/{accountId}_{contactId}. */
export async function upsertConversationStateDoc(db, id, doc) {
  const { sub_account_id: acc, contact_id: key, read_by: readBy, last_read_at: lastReadAt, last_read_by: lastReadBy, manual_unread_at: manual, starred_by: starred, updated_at: updatedAt, ...rest } = doc || {};
  await db.query(
    `INSERT INTO conversation_states (id, sub_account_id, contact_id, read_by, last_read_at, last_read_by, manual_unread_at, starred_by, data, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()))
     ON CONFLICT (id) DO UPDATE SET read_by = EXCLUDED.read_by, last_read_at = EXCLUDED.last_read_at, last_read_by = EXCLUDED.last_read_by,
       manual_unread_at = EXCLUDED.manual_unread_at, starred_by = EXCLUDED.starred_by, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id || stateId(acc, key), acc, key, JSON.stringify(readBy || {}), Number(lastReadAt) || 0, lastReadBy || null, Number(manual) || null,
      Array.isArray(starred) ? starred : [], JSON.stringify(rest), updatedAt || null],
  );
}

/* ---- inbound dedupe and webhook receipts ----------------------------------------------------------------------- */

/** True when this MessageSid was saved before (marker or its msg_ activity), even if the message was deleted since. */
export async function inboundSeen(db, messageSid) {
  if (!messageSid) return false;
  const { rows } = await db.query(
    "SELECT EXISTS (SELECT 1 FROM sms_inbound_seen WHERE message_sid = $1) OR EXISTS (SELECT 1 FROM activities WHERE id = $2) AS seen",
    [messageSid, `msg_${messageSid}`],
  );
  return rows[0].seen;
}

/** -> true when this call wrote the marker (first delivery), false when it was there already. */
export async function markInboundSeen(db, messageSid, accountId) {
  const r = await db.query("INSERT INTO sms_inbound_seen (message_sid, sub_account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [messageSid, accountId]);
  return r.rowCount === 1;
}

/** -> true the first time (endpoint, token) is seen. */
export async function rememberWebhook(db, endpoint, token, meta = {}) {
  if (!token) return true;
  const r = await db.query("INSERT INTO webhook_receipts (endpoint, token, meta) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [endpoint, token, JSON.stringify(meta)]);
  return r.rowCount === 1;
}

/* ---- scheduled messages ---------------------------------------------------------------------------------------- */

export function scheduledDoc(r) {
  if (!r) return null;
  const { email_options: email, ...data } = r.data || {}; // the rich text and choices of a scheduled email (model.scheduledEmailOptions)
  return {
    ...data,
    ...(email?.cc ? { cc: email.cc } : {}), ...(email?.bcc ? { bcc: email.bcc } : {}),
    id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, contact_id: r.contact_id, contact_name: r.contact_name,
    channel: r.channel, to: r.to_address, from: r.from_number, subject: r.subject || "", body: r.body, attachments: r.attachments || [],
    send_at: iso(r.send_at), status: r.status, error: r.error, activity_id: r.activity_id, created_by: r.created_by,
    created_by_name: r.created_by_name, created_by_email: r.created_by_email, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
    sent_at: iso(r.sent_at), failed_at: iso(r.failed_at), canceled_by: r.canceled_by,
  };
}

export async function upsertScheduledMessageDoc(db, id, d) {
  await db.query(
    `INSERT INTO scheduled_messages (id, sub_account_id, agency_id, contact_id, contact_name, channel, to_address, from_number, subject, body, attachments,
                                     send_at, status, error, activity_id, rate_limited, created_by, created_by_name, created_by_email, created_at, updated_at, sent_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, coalesce($20::timestamptz, now()), coalesce($21::timestamptz, now()), $22)
     ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, body = EXCLUDED.body, send_at = EXCLUDED.send_at, error = EXCLUDED.error,
       activity_id = EXCLUDED.activity_id, updated_at = EXCLUDED.updated_at, sent_at = EXCLUDED.sent_at`,
    [id, d.sub_account_id, d.agency_id || null, d.contact_id, d.contact_name || null, d.channel, d.to, d.from || null, d.subject || null, d.body || "",
      JSON.stringify(d.attachments || []), d.send_at, d.status || "scheduled", d.error || null, d.activity_id || null, Number(d.rate_limited) || 0,
      d.created_by, d.created_by_name || null, d.created_by_email || null, d.created_at || null, d.updated_at || null, d.sent_at || null],
  );
}

/** Claims due messages (scheduled -> sending) so two workers never send one twice. */
export async function claimDueScheduled(db, { limit = 40, now = new Date() } = {}) {
  const { rows } = await db.query(
    `UPDATE scheduled_messages m SET status = 'sending', claimed_at = now(), updated_at = now()
      WHERE m.id IN (SELECT id FROM scheduled_messages WHERE status = 'scheduled' AND send_at <= $1 ORDER BY send_at LIMIT $2 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [now.toISOString(), limit],
  );
  return rows;
}

/* ---- call recordings ------------------------------------------------------------------------------------------- */

/**
 * callRecording.upsertRecordingDoc: creates or merges call_recordings/{sid}. Never moves a recording to another
 * sub-account (throws), copies contact / numbers / agent from the call's activity only when it is the same
 * sub-account's, and flags that activity (has_recording, last_recording_sid). -> the row
 */
export async function upsertRecording(db, recordingSid, f) {
  const { rows: prevRows } = await db.query("SELECT * FROM call_recordings WHERE recording_sid = $1 FOR UPDATE", [recordingSid]);
  const prev = prevRows[0] || null;
  if (prev && f.accountId && prev.sub_account_id !== f.accountId) {
    const e = new Error("That recording belongs to another account.");
    e.code = "permission-denied";
    throw e;
  }
  const accountId = prev?.sub_account_id || f.accountId;
  const act = f.callSid ? await getActivity(db, accountId, `call_${f.callSid}`) : null;
  const kind = prev?.kind || f.kind || "call";
  const status = nextRecordingStatus(prev?.status, f.status);
  const row = {
    sub_account_id: accountId,
    call_sid: prev?.call_sid || f.callSid || null,
    kind,
    trigger: prev?.trigger || f.trigger || (kind === "voicemail" ? "voicemail" : "auto"),
    status,
    source: prev?.source || f.source || null,
    direction: kind === "voicemail" ? "inbound" : prev?.direction || act?.direction || f.direction || null,
    from_number: prev?.from_number || act?.from_number || f.fromNumber || null,
    to_number: prev?.to_number || act?.to_number || f.toNumber || null,
    contact_id: prev?.contact_id || act?.contact_id || null,
    contact_name: prev?.contact_name || act?.data?.contact_name || f.fromNumber || f.toNumber || null,
    agent_uid: prev?.agent_uid || act?.data?.agent_uid || f.agentUid || null,
    agent_email: prev?.agent_email || act?.data?.agent_email || f.agentEmail || null,
    recording_notice: [prev?.recording_notice, act?.data?.recording_notice, f.recordingNotice].find((v) => typeof v === "boolean") ?? null,
    channels: f.channels || prev?.channels || null,
    duration_seconds: f.durationSeconds !== undefined && f.durationSeconds !== null ? Math.max(0, Number(f.durationSeconds) || 0) : prev?.duration_seconds ?? null,
    twilio_account_sid: prev?.twilio_account_sid || f.twilioAccountSid || null,
  };
  const cols = Object.keys(row);
  const { rows } = await db.query(
    `INSERT INTO call_recordings (recording_sid, ${cols.join(", ")}, created_at, updated_at)
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}, coalesce($${cols.length + 2}::timestamptz, now()), now())
     ON CONFLICT (recording_sid) DO UPDATE SET ${cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ")}, updated_at = now()
     RETURNING *`,
    [recordingSid, ...cols.map((c) => row[c]), prev ? null : f.startedAt && !Number.isNaN(Date.parse(f.startedAt)) ? new Date(f.startedAt).toISOString() : null],
  );
  if (act && row.call_sid && status !== "absent") {
    await patchActivity(db, accountId, act.id, { data: { has_recording: true, last_recording_sid: recordingSid } });
  }
  return rows[0];
}

export async function upsertCallRecordingDoc(db, sid, d) {
  await upsertRecording(db, sid, {
    accountId: d.sub_account_id, callSid: d.call_sid, kind: d.kind, trigger: d.trigger, status: d.status, source: d.source, direction: d.direction,
    fromNumber: d.from_number, toNumber: d.to_number, agentUid: d.agent_uid, agentEmail: d.agent_email, recordingNotice: d.recording_notice,
    channels: d.channels, durationSeconds: d.duration_seconds, twilioAccountSid: d.twilio_account_sid, startedAt: d.created_date,
  });
  // the legal hold and who started / paused / stopped it: a held recording must stay held (the retention sweep skips it)
  const keep = {};
  for (const k of ["legal_hold_reason", "legal_hold_set_at", "legal_hold_set_by", "legal_hold_set_by_email", "legal_hold_released_at", "legal_hold_released_by",
    "legal_hold_released_by_email", "started_by_uid", "started_by_email", "paused_by_uid", "paused_at", "resumed_by_uid", "resumed_at", "stopped_by_uid", "stopped_at", "stuck_resolved_at"]) {
    if (d[k] !== undefined && d[k] !== null) keep[k] = d[k];
  }
  await db.query("UPDATE call_recordings SET legal_hold = $2, data = data || $3::jsonb WHERE recording_sid = $1", [sid, d.legal_hold === true, JSON.stringify(keep)]);
}

export function recordingDoc(r) {
  if (!r) return null;
  const { data, created_at: c, updated_at: u, ...rest } = r;
  return { ...(data || {}), ...rest, created_date: iso(c), updated_date: iso(u) };
}

export { activityDoc };
