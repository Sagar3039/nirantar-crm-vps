/**
 * SMS opt-out (STOP) state of a phone number in a sub-account, and the one way it is recorded.
 *
 *   smsOptOutOf(db, accountId, phone)            -> the latest SMS opt event row when it is a "stop", else null
 *   assertSmsNotOptedOut(db, accountId, phone)   throws SendError 412 SMS_OPTED_OUT_MESSAGE (details.opted_out)
 *   whatsappOptOutOf / assertWhatsappNotOptedOut  the same for WhatsApp (channel 'whatsapp' rows, WHATSAPP_OPTED_OUT_MESSAGE)
 *   recordSmsOptEvent(db, { accountId, agencyId, contact, phone, keyword, source, sender, body, messageSid, note })
 *       contacts.dnd_settings.sms on / off + sms_opted_out_at / sms_opted_in_at / sms_opt_source, a
 *       messaging_opt_events row, and an internal conversation note (never an outbound message).
 *   recordSmsUnsubscribed(db, { accountId, phone, sender, messageSid })
 *       Twilio error 21610 seen on a send: the same opt-out, once (nothing new when already opted out).
 *
 * Source of truth: messaging_opt_events (channel 'sms'), the latest row per phone number. It is separate from the
 * contact's DND toggle on purpose: Twilio keeps the number blocked until the person texts START, so turning DND off by
 * hand must not let a send through to fail with 21610. A START / UNSTOP / YES row (or Twilio's OptOutType START)
 * clears it.
 *
 * WhatsApp works the same way on channel 'whatsapp' rows (written by the Twilio WhatsApp webhook and the Meta Cloud API
 * webhook, src/meta): whatsappOptOutOf / assertWhatsappNotOptedOut (412, details { opted_out, channel: 'whatsapp' }).
 * The channels are independent: an SMS STOP never blocks WhatsApp and a WhatsApp STOP never blocks SMS. START /
 * UNSTOP on WhatsApp clears it; turning WhatsApp DND off by hand does not.
 *
 * Scope: the whole sub-account (every number it sends from), matched on the phone number's last 10 digits. Twilio
 * blocks per sender (the number, or the Messaging Service when the number is in one) - our sub-accounts send from one
 * Messaging Service / their assigned numbers, and a STOP withdraws consent from the business, so blocking every sender
 * of the sub-account is the safe superset. Other sub-accounts (other businesses) are not affected.
 */
import { newId } from "../lib/ids.js";
import * as repo from "./repo.js";
import * as M from "./model.js";
import { SendError } from "./send.js";

const tail10 = (phone) => M.tailOf(phone);

/** The latest opt event row of `channel` ('sms' | 'whatsapp') for this number in the sub-account when it is a "stop", else null. */
export async function optOutOf(db, accountId, phone, channel = "sms") {
  const t = tail10(String(phone || "").replace(/^whatsapp:/i, ""));
  if (!accountId || t.length < 7) return null;
  const { rows } = await db.query(
    `SELECT keyword, source, sender, created_at FROM messaging_opt_events
      WHERE sub_account_id = $1 AND channel = $3 AND right(phone_digits, 10) = $2
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [accountId, t, channel],
  );
  return rows[0]?.keyword === "stop" ? rows[0] : null;
}

export const smsOptOutOf = (db, accountId, phone) => optOutOf(db, accountId, phone, "sms");
export const whatsappOptOutOf = (db, accountId, phone) => optOutOf(db, accountId, phone, "whatsapp");

export async function assertSmsNotOptedOut(db, accountId, phone) {
  const row = await smsOptOutOf(db, accountId, phone);
  if (row) throw new SendError(412, "failed-precondition", M.SMS_OPTED_OUT_MESSAGE, { code: 21610, opted_out: true, opted_out_at: row.created_at });
}

export async function assertWhatsappNotOptedOut(db, accountId, phone) {
  const row = await whatsappOptOutOf(db, accountId, phone);
  if (row) throw new SendError(412, "failed-precondition", M.WHATSAPP_OPTED_OUT_MESSAGE, { opted_out: true, channel: "whatsapp", opted_out_at: row.created_at });
}

const contactName = (c, fallback) => (c ? `${c.first_name || ""} ${c.last_name || ""}`.trim() || c.name || fallback : fallback);

export async function recordSmsOptEvent(db, { accountId, agencyId = null, contact = null, phone, keyword, source, sender = null, body = null, messageSid = null, note, nowIso = new Date().toISOString() }) {
  if (contact?.id) {
    const { rows } = await db.query("SELECT dnd_settings FROM contacts WHERE sub_account_id = $1 AND id = $2 FOR UPDATE", [accountId, contact.id]);
    if (rows[0]) {
      const next = M.applyOptKeyword(rows[0].dnd_settings, "sms", keyword);
      const stamp = keyword === "stop" ? "sms_opted_out_at" : "sms_opted_in_at";
      await db.query(
        `UPDATE contacts SET dnd_settings = $3::jsonb, extra = extra || jsonb_build_object($4::text, $5::text, 'sms_opt_source', $6::text), updated_at = now(),
                version = version + 1, updated_by = 'system', updated_by_source = 'webhook' WHERE sub_account_id = $1 AND id = $2`,
        [accountId, contact.id, JSON.stringify(next), stamp, nowIso, source],
      );
    }
  }
  await db.query(
    "INSERT INTO messaging_opt_events (sub_account_id, contact_id, phone_digits, channel, keyword, body, message_sid, source, sender) VALUES ($1, $2, $3, 'sms', $4, $5, $6, $7, $8)",
    [accountId, contact?.id || null, M.digitsOf(phone), keyword, body == null ? null : String(body).slice(0, 200), messageSid, source, sender ? String(sender).slice(0, 64) : null],
  );
  if (contact?.id && note) {
    await repo.insertActivity(db, {
      id: newId(), sub_account_id: accountId, agency_id: agencyId, contact_id: contact.id, type: "note", direction: "internal", status: "completed",
      title: keyword === "stop" ? "SMS opt-out" : "SMS opt-in", body: note,
      data: { contact_name: contactName(contact, ""), owner_email: "", sender_name: "System", visibility: "internal", automated: true, dnd_event: keyword, opt_source: source },
      created_at: nowIso,
    });
  }
}

export async function recordSmsUnsubscribed(db, { accountId, phone, sender = null, messageSid = null }) {
  if (!accountId || tail10(phone).length < 7 || String(phone).startsWith("whatsapp:")) return false;
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`contact:${accountId}:${tail10(phone)}`]);
  if (await smsOptOutOf(db, accountId, phone)) return false;
  const contact = await repo.findContactByPhone(db, accountId, phone);
  const { rows: [sub] } = await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId]);
  const name = contactName(contact, "The contact");
  await recordSmsOptEvent(db, {
    accountId, agencyId: sub?.agency_id || null, contact, phone, keyword: "stop", source: "twilio_21610", sender, messageSid,
    note: `Twilio refused an SMS to ${name} (error 21610: the recipient replied STOP) — opted out of SMS. SMS to this contact are blocked until they reply START.`,
  });
  return true;
}
