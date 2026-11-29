/**
 * Calendars in PostgreSQL (migrations/401_calendars_core.sql). Every function takes `db` (a pool or the caller's
 * transaction client) and filters by the sub-account first. Writes go through the outbox triggers like every table.
 */
import { newId } from "../lib/ids.js";
import { appointmentDoc, calendarDoc, groupDoc, scheduleDoc, preferencesDoc, scheduleId, iso, DAY } from "./model.js";

const json = (v) => JSON.stringify(v ?? {});

/* ---- booking calendars ------------------------------------------------------------------------------------------ */

export async function listCalendars(db, accountId, { slug = null, groupId = null } = {}) {
  const values = [accountId];
  let where = "sub_account_id = $1";
  if (slug) where += ` AND lower(slug) = lower($${values.push(slug)})`;
  if (groupId) where += ` AND group_id = $${values.push(groupId)}`;
  const { rows } = await db.query(`SELECT * FROM booking_calendars WHERE ${where} ORDER BY name, id LIMIT 500`, values);
  return rows;
}

export async function getCalendar(db, accountId, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM booking_calendars WHERE sub_account_id = $1 AND id = $2${forUpdate ? " FOR UPDATE" : ""}`, [accountId, id]);
  return rows[0] || null;
}

/** BookingCalendar by id (any sub-account) or by slug: what the public pages resolve. */
export async function findCalendar(db, accountId, idOrSlug) {
  const { rows } = await db.query(
    `SELECT * FROM booking_calendars
      WHERE (id = $1 AND ($2::text IS NULL OR sub_account_id = $2))
         OR ($2::text IS NOT NULL AND sub_account_id = $2 AND lower(slug) = lower($1))
      ORDER BY (id = $1) DESC, created_at, id LIMIT 1`,
    [idOrSlug, accountId || null],
  );
  if (rows.length) return rows[0];
  if (accountId) return null;
  // No account in the link: a slug used by exactly one calendar (ambiguous global slugs are not resolved).
  const g = await db.query("SELECT * FROM booking_calendars WHERE lower(slug) = lower($1) LIMIT 2", [idOrSlug]);
  return g.rows.length === 1 ? g.rows[0] : null;
}

export async function insertCalendar(db, { accountId, agencyId, uid, columns, doc, id = null }) {
  const { rows } = await db.query(
    `INSERT INTO booking_calendars (id, sub_account_id, agency_id, name, slug, active, calendar_type, group_id, owner_uid, doc, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING *`,
    [id || newId(), accountId, agencyId || null, columns.name ?? "", columns.slug ?? null, columns.active ?? true, columns.calendar_type ?? null,
      columns.group_id ?? null, columns.owner_uid ?? uid ?? null, json(doc), uid || null],
  );
  return rows[0];
}

/** Top-level merge (Firestore updateDoc): columns replace, doc keys merge. */
async function patchDocRow(db, table, accountId, id, { columns = {}, doc = {}, uid = null, expectedVersion = null, hasUpdatedBy = false }) {
  const values = [accountId, id];
  const sets = Object.entries(columns).map(([c, v]) => `${c} = $${values.push(v)}`);
  if (Object.keys(doc).length) sets.push(`doc = doc || $${values.push(json(doc))}::jsonb`);
  sets.push("updated_at = now()", "version = version + 1");
  if (hasUpdatedBy) sets.push(`updated_by = $${values.push(uid)}`);
  let where = "sub_account_id = $1 AND id = $2";
  if (expectedVersion !== null) where += ` AND version = $${values.push(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE ${table} SET ${sets.join(", ")} WHERE ${where} RETURNING *`, values);
  return rows[0] || null;
}

export const updateCalendar = (db, accountId, id, patch) => patchDocRow(db, "booking_calendars", accountId, id, { ...patch, hasUpdatedBy: true });

export async function deleteCalendar(db, accountId, id) {
  const { rowCount } = await db.query("DELETE FROM booking_calendars WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  return rowCount > 0;
}

/* ---- groups ----------------------------------------------------------------------------------------------------- */

export async function listGroups(db, accountId) {
  return (await db.query("SELECT * FROM calendar_groups WHERE sub_account_id = $1 ORDER BY name, id LIMIT 500", [accountId])).rows;
}

export async function findGroup(db, accountId, idOrSlug) {
  const { rows } = await db.query(
    "SELECT * FROM calendar_groups WHERE sub_account_id = $1 AND (id = $2 OR lower(slug) = lower($2)) ORDER BY (id = $2) DESC, created_at LIMIT 1",
    [accountId, idOrSlug],
  );
  return rows[0] || null;
}

export async function insertGroup(db, { accountId, agencyId, columns, doc }) {
  const { rows } = await db.query(
    "INSERT INTO calendar_groups (id, sub_account_id, agency_id, name, slug, active, doc) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
    [newId(), accountId, agencyId || null, columns.name ?? "", columns.slug ?? null, columns.active ?? true, json(doc)],
  );
  return rows[0];
}

export const updateGroup = (db, accountId, id, patch) => patchDocRow(db, "calendar_groups", accountId, id, patch);

/** Deletes a group and takes its calendars out of it (CalendarSettingsTab did both in the browser). */
export async function deleteGroup(db, accountId, id) {
  await db.query("UPDATE booking_calendars SET group_id = NULL, updated_at = now(), version = version + 1 WHERE sub_account_id = $1 AND group_id = $2", [accountId, id]);
  const { rowCount } = await db.query("DELETE FROM calendar_groups WHERE sub_account_id = $1 AND id = $2", [accountId, id]);
  return rowCount > 0;
}

/* ---- schedules and preferences ---------------------------------------------------------------------------------- */

export async function getSchedules(db, accountId, userIds) {
  const ids = userIds.map((u) => scheduleId(accountId, u));
  const { rows } = await db.query("SELECT * FROM calendar_schedules WHERE id = ANY($1::text[])", [ids]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  return userIds.map((u) => byId.get(scheduleId(accountId, u)) || null);
}

export async function listSchedules(db, accountId) {
  return (await db.query("SELECT * FROM calendar_schedules WHERE sub_account_id = $1 ORDER BY user_id", [accountId])).rows;
}

/** setDoc(..., { merge: true }) of CalendarSchedule/{account}_{user}. */
export async function upsertSchedule(db, accountId, userId, doc) {
  const { rows } = await db.query(
    `INSERT INTO calendar_schedules (id, sub_account_id, user_id, doc) VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET doc = calendar_schedules.doc || EXCLUDED.doc, updated_at = now(), version = calendar_schedules.version + 1
     RETURNING *`,
    [scheduleId(accountId, userId), accountId, userId, json(doc)],
  );
  return rows[0];
}

export async function getPreferences(db, accountId) {
  return (await db.query("SELECT * FROM calendar_preferences WHERE id = $1", [accountId])).rows[0] || null;
}

export async function upsertPreferences(db, accountId, doc) {
  const { rows } = await db.query(
    `INSERT INTO calendar_preferences (id, sub_account_id, doc) VALUES ($1, $1, $2)
     ON CONFLICT (id) DO UPDATE SET doc = calendar_preferences.doc || EXCLUDED.doc, updated_at = now(), version = calendar_preferences.version + 1
     RETURNING *`,
    [accountId, json(doc)],
  );
  return rows[0];
}

/* ---- appointments ----------------------------------------------------------------------------------------------- */

export async function getAppointment(db, accountId, id, { forUpdate = false } = {}) {
  const values = [id];
  const where = accountId ? `id = $1 AND sub_account_id = $${values.push(accountId)}` : "id = $1";
  const { rows } = await db.query(`SELECT * FROM appointments WHERE ${where}${forUpdate ? " FOR UPDATE" : ""}`, values);
  return rows[0] || null;
}

/**
 * Appointments list: by time range (overlapping [from, to]), contact, calendar, type, status. Keyset cursor on
 * (start_time, id). `blocked`: true = blocked time only, false = without blocked time.
 */
export async function listAppointments(db, accountId, { from = null, to = null, contactId = null, calendarId = null, ownerUid = null, status = null, blocked = null, limit = 500, cursor = null } = {}) {
  const values = [accountId];
  const w = ["sub_account_id = $1"];
  if (from) w.push(`coalesce(end_time, start_time) >= $${values.push(from)}`);
  if (to) w.push(`start_time <= $${values.push(to)}`);
  if (contactId) w.push(`contact_id = $${values.push(contactId)}`);
  if (calendarId) w.push(`booking_calendar_id = $${values.push(calendarId)}`);
  if (ownerUid) w.push(`(owner_uid = $${values.push(ownerUid)} OR $${values.length} = ANY(member_uids))`);
  if (status) w.push(`status = ANY($${values.push(String(status).split(","))}::text[])`);
  if (blocked === true) w.push("(type = 'blocked' OR status = 'blocked')");
  if (blocked === false) w.push("coalesce(type, '') <> 'blocked' AND status <> 'blocked'");
  if (cursor) {
    const [t, id] = String(Buffer.from(cursor, "base64url").toString()).split("|");
    w.push(`(coalesce(start_time, 'epoch'::timestamptz), id) > ($${values.push(t || "1970-01-01T00:00:00Z")}::timestamptz, $${values.push(id || "")})`);
  }
  const size = Math.min(Math.max(Number(limit) || 500, 1), 2000);
  const { rows } = await db.query(
    `SELECT * FROM appointments WHERE ${w.join(" AND ")} ORDER BY coalesce(start_time, 'epoch'::timestamptz), id LIMIT ${size + 1}`,
    values,
  );
  const page = rows.slice(0, size);
  const last = page[page.length - 1];
  const nextCursor = rows.length > size && last ? Buffer.from(`${iso(last.start_time) || ""}|${last.id}`).toString("base64url") : null;
  return { rows: page, nextCursor };
}

/** Appointments overlapping [fromMs, toMs] (calendarBooking.accountAppointments), as documents. */
export async function accountAppointments(db, accountId, fromMs, toMs) {
  const { rows } = await db.query(
    `SELECT * FROM appointments WHERE sub_account_id = $1 AND start_time IS NOT NULL
        AND start_time <= $3 AND coalesce(end_time, start_time) >= $2`,
    [accountId, new Date(fromMs).toISOString(), new Date(toMs).toISOString()],
  );
  return rows.map(appointmentDoc);
}

/** Bookings per owner on a calendar in the last 30 days (round robin "equal distribution"). */
export async function recentCounts(db, accountId, calendarId, now = Date.now()) {
  const { rows } = await db.query(
    `SELECT owner_uid, count(*)::int AS n FROM appointments
      WHERE sub_account_id = $1 AND booking_calendar_id = $2 AND status <> 'cancelled' AND owner_uid IS NOT NULL AND created_at >= $3
      GROUP BY owner_uid`,
    [accountId, calendarId, new Date(now - 30 * DAY).toISOString()],
  );
  return Object.fromEntries(rows.map((r) => [r.owner_uid, r.n]));
}

/** Open future bookings of one email on one calendar (createPublicBooking caps them at 3). */
export async function openBookingsOf(db, accountId, calendarId, email) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM appointments
      WHERE sub_account_id = $1 AND lower(contact_email) = lower($3) AND booking_calendar_id = $2
        AND status IN ('scheduled', 'confirmed', 'rescheduled') AND start_time > now()`,
    [accountId, calendarId, email],
  );
  return rows[0].n;
}

const COLS_JSON = new Set(["reminders_sent", "extra"]);
const colValue = (c, v) => (COLS_JSON.has(c) ? json(v) : v);

/** Inserts an appointment from columns + extra. -> row */
export async function insertAppointment(db, { accountId, agencyId, uid = null, columns, extra = {}, id = null }) {
  const names = ["id", "sub_account_id", "agency_id", "created_by", "updated_by", "extra"];
  const values = [id || newId(), accountId, agencyId || null, uid, uid, json(extra)];
  for (const [k, v] of Object.entries(columns)) {
    names.push(k);
    values.push(colValue(k, v));
  }
  const { rows } = await db.query(`INSERT INTO appointments (${names.join(", ")}) VALUES (${values.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`, values);
  return rows[0];
}

/**
 * Patch: columns replace, extra keys merge (null stays null, like updateDoc). `mergeJson` merges into a jsonb column
 * (reminders_sent / extra sub-maps). -> row | null (missing or version mismatch)
 */
export async function updateAppointment(db, accountId, id, { columns = {}, extra = {}, uid = undefined, expectedVersion = null, resetReminders = false } = {}) {
  const values = [accountId, id];
  const sets = Object.entries(columns).map(([c, v]) => `${c} = $${values.push(colValue(c, v))}`);
  if (Object.keys(extra).length) sets.push(`extra = extra || $${values.push(json(extra))}::jsonb`);
  if (resetReminders) sets.push("reminders_sent = '{}'::jsonb");
  if (uid !== undefined) sets.push(`updated_by = $${values.push(uid)}`);
  sets.push("updated_at = now()", "version = version + 1");
  let where = "sub_account_id = $1 AND id = $2";
  if (expectedVersion !== null) where += ` AND version = $${values.push(Number(expectedVersion))}`;
  const { rows } = await db.query(`UPDATE appointments SET ${sets.join(", ")} WHERE ${where} RETURNING *`, values);
  return rows[0] || null;
}

export async function deleteAppointment(db, accountId, id) {
  const { rows } = await db.query("DELETE FROM appointments WHERE sub_account_id = $1 AND id = $2 RETURNING *", [accountId, id]);
  return rows[0] || null;
}

/** The contact's next active appointment (else its latest), for workflow conditions / waits relative to an appointment. */
export async function nextAppointmentOf(db, accountId, contactId, now = Date.now()) {
  const { rows } = await db.query(
    `(SELECT * FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 AND status <> 'cancelled' AND start_time >= $3 ORDER BY start_time LIMIT 1)
     UNION ALL
     (SELECT * FROM appointments WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY start_time DESC NULLS LAST LIMIT 1)`,
    [accountId, contactId, new Date(now).toISOString()],
  );
  return rows[0] ? appointmentDoc(rows[0]) : null;
}

/* ---- people, contacts, activity --------------------------------------------------------------------------------- */

/** Users rows -> { uid: { email, name, avatar_url, doc } } (hydrateMembers / host emails). */
export async function usersByIds(db, uids) {
  if (!uids.length) return {};
  const { rows } = await db.query("SELECT * FROM users WHERE id = ANY($1::text[])", [uids]);
  const out = {};
  for (const r of rows) {
    const d = { ...(r.data || {}), ...r };
    out[r.id] = d;
  }
  return out;
}

export async function findContactByEmail(db, accountId, email) {
  if (!email) return null;
  const { rows } = await db.query(
    "SELECT * FROM contacts WHERE sub_account_id = $1 AND email_key = lower($2) AND deleted_at IS NULL ORDER BY created_at LIMIT 1",
    [accountId, String(email).trim()],
  );
  return rows[0] || null;
}

/** A timeline entry on the contact (Activity "meeting" with appointment_id), only when the contact is on PostgreSQL. */
export async function addActivity(db, accountId, contactId, data, { uid = null } = {}) {
  if (!contactId) return null;
  const { rows } = await db.query(
    `INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, data, created_by)
     SELECT $1, $2, c.id, $4, $5, $6, $7 FROM contacts c WHERE c.sub_account_id = $2 AND c.id = $3
     RETURNING id`,
    [newId(), accountId, contactId, data.type || "meeting", data.description || data.title || "", json(data), uid],
  );
  return rows[0]?.id || null;
}

/* ---- secrets and rate limits ------------------------------------------------------------------------------------ */

/** The manage-link key: CalendarSecrets/manage_links (loaded from the export), else a new random one, kept once. */
export async function signingKeyFromDb(db, fresh) {
  await db.query("INSERT INTO calendar_secrets (id, value) VALUES ('manage_links', $1) ON CONFLICT (id) DO NOTHING", [fresh]);
  return (await db.query("SELECT value FROM calendar_secrets WHERE id = 'manage_links'")).rows[0].value;
}

/** Fixed window of `windowMs`: -> { ok, count }. Fails open, like the Firebase hitLimit's callers expect of a limiter. */
export async function hitWindow(db, bucket, key, limit, windowMs, now = Date.now()) {
  const start = new Date(Math.floor(now / windowMs) * windowMs);
  try {
    const { rows } = await db.query(
      `INSERT INTO calendar_rate_limits (bucket, key, window_start, count, expires_at) VALUES ($1, $2, $3, 1, $4)
       ON CONFLICT (bucket, key, window_start) DO UPDATE SET count = calendar_rate_limits.count + 1 RETURNING count`,
      [bucket, String(key).slice(0, 200), start, new Date(start.getTime() + windowMs + DAY)],
    );
    if (Math.random() < 0.01) db.query("DELETE FROM calendar_rate_limits WHERE expires_at < now()").catch(() => {});
    return { ok: rows[0].count <= limit, count: rows[0].count };
  } catch {
    return { ok: true, count: 0 };
  }
}

export { appointmentDoc, calendarDoc, groupDoc, scheduleDoc, preferencesDoc };
