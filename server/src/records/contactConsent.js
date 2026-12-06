/**
 * SMS / WhatsApp consent history of a contact (plan task 1.9, SMS compliance): the opt-out (STOP) and opt-in (START)
 * events kept in messaging_opt_events, shown on the contact page ("Consent history" in the details panel).
 *
 *   GET /accounts/:a/contacts/:id/consent-history     contacts view
 *       { items: [{ id, channel, keyword, source, sender, body, message_sid, created_at }],   newest first, max 100
 *         current: { sms: Status, whatsapp: Status }, auto_dnd: { at, code, count, phone } | null }
 *       Status = { opted_out, since, source, numbers: [{ phone, opted_out, since, source }] }
 *
 * A row belongs to the contact when it names the contact, or its phone number's last 10 digits are one of the
 * contact's numbers (phone + additional_phones) - always inside the guard-checked sub-account, never another one.
 *
 * `current` is read the way smsOptOutOf (src/conversations/optOut.js) decides: per phone number, the latest row of the
 * channel; a "stop" there means opted out. `opted_out` is true when any of the contact's numbers is opted out (`since`
 * / `source` from the primary phone's stop first). A contact with no phone number falls back to the latest row that
 * names the contact. Read only: this never writes an opt event (a manual DND toggle must not unblock a number Twilio
 * still blocks).
 */
import { isId } from "../lib/ids.js";
import { tailOf } from "../conversations/model.js";

export const CONSENT_HISTORY_LIMIT = 100;
export const CONSENT_CHANNELS = ["sms", "whatsapp"];

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

/** The contact's phone numbers as last-10-digit tails (primary first, unique, at least 7 digits as smsOptOutOf). */
export function contactPhoneTails(contact) {
  const all = [contact?.phone, ...(Array.isArray(contact?.additional_phones) ? contact.additional_phones : [])];
  const out = [];
  for (const p of all) {
    const t = tailOf(p);
    if (t.length >= 7 && !out.includes(t)) out.push(t);
  }
  return out;
}

/**
 * Current state per channel from the latest row of each (channel, phone tail) - `latest` rows carry `tail` - or, for a
 * contact without numbers, from the latest row per channel naming the contact (`byContact`).
 */
export function currentConsent(tails, latest = [], byContact = []) {
  const out = {};
  for (const channel of CONSENT_CHANNELS) {
    const numbers = tails.map((phone) => {
      const r = latest.find((x) => x.channel === channel && x.tail === phone);
      const stop = r?.keyword === "stop";
      return { phone, opted_out: stop, since: stop ? iso(r.created_at) : null, source: r ? r.source || null : null };
    });
    let head = numbers.find((n) => n.opted_out) || null;
    if (!tails.length) {
      const r = byContact.find((x) => x.channel === channel);
      head = r?.keyword === "stop" ? { opted_out: true, since: iso(r.created_at), source: r.source || null } : null;
    }
    out[channel] = { opted_out: Boolean(head), since: head?.since || null, source: head?.source || null, numbers };
  }
  return out;
}

export async function readConsentHistory(db, accountId, contact, { limit = CONSENT_HISTORY_LIMIT } = {}) {
  const tails = contactPhoneTails(contact);
  const { rows } = await db.query(
    `SELECT id, channel, keyword, source, sender, left(body, 160) AS body, message_sid, created_at FROM messaging_opt_events
      WHERE sub_account_id = $1 AND (contact_id = $2 OR (phone_digits IS NOT NULL AND right(phone_digits, 10) = ANY($3::text[])))
      ORDER BY created_at DESC, id DESC LIMIT $4`,
    [accountId, contact.id, tails, Math.max(1, Math.min(Number(limit) || CONSENT_HISTORY_LIMIT, CONSENT_HISTORY_LIMIT))],
  );
  const latest = tails.length
    ? (await db.query(
      `SELECT DISTINCT ON (channel, right(phone_digits, 10)) channel, right(phone_digits, 10) AS tail, keyword, source, created_at
         FROM messaging_opt_events
        WHERE sub_account_id = $1 AND channel = ANY($2::text[]) AND right(phone_digits, 10) = ANY($3::text[])
        ORDER BY channel, right(phone_digits, 10), created_at DESC, id DESC`,
      [accountId, CONSENT_CHANNELS, tails],
    )).rows
    : [];
  const byContact = tails.length
    ? []
    : (await db.query(
      `SELECT DISTINCT ON (channel) channel, keyword, source, created_at FROM messaging_opt_events
        WHERE sub_account_id = $1 AND contact_id = $2 AND channel = ANY($3::text[]) ORDER BY channel, created_at DESC, id DESC`,
      [accountId, contact.id, CONSENT_CHANNELS],
    )).rows;
  return {
    items: rows.map((r) => ({
      id: String(r.id), channel: r.channel, keyword: r.keyword, source: r.source || null, sender: r.sender || null,
      body: r.body ?? null, message_sid: r.message_sid || null, created_at: iso(r.created_at),
    })),
    current: currentConsent(tails, latest, byContact),
    // SMS turned off by auto-DND (src/conversations/smsHygiene.js noteDelivery): { at, code, count, phone } or null;
    // POST .../sms-auto-dnd/undo turns it back on
    auto_dnd: contact.sms_auto_dnd && typeof contact.sms_auto_dnd === "object" ? contact.sms_auto_dnd : null,
  };
}

export function contactConsentRoutes(api, { pool, guard, HttpError }) {
  api.get("/accounts/:accountId/contacts/:id/consent-history", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const id = String(req.params.id || "");
    if (!isId(id)) throw new HttpError(404, "not-found", "Contact not found.");
    const only = ctx.onlyAssignedUid;
    const contact = (await pool.query(
      `SELECT id, phone, additional_phones, extra->'sms_auto_dnd' AS sms_auto_dnd FROM contacts WHERE sub_account_id = $1 AND id = $2${only ? " AND assigned_to = $3" : ""}`,
      only ? [ctx.accountId, id, only] : [ctx.accountId, id],
    )).rows[0];
    if (!contact) throw new HttpError(404, "not-found", "Contact not found.");
    return readConsentHistory(pool, ctx.accountId, contact);
  });
}
