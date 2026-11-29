/**
 * Appointment reminders (port of functions/src/calendar/reminders.js, every 5 minutes in the worker).
 *
 * For every upcoming booking-calendar appointment of a sub-account the VPS sends reminders for
 * (CALENDAR_REMINDERS_ACCOUNTS), the reminders configured on its calendar (reminders.offsets_minutes, e.g. 24 h + 1 h
 * before) go out by email and / or SMS with the manage link. An offset is claimed with one conditional UPDATE
 * (reminders_sent ? offset) before anything is sent, so overlapping sweeps never double-send; older offsets that came
 * due at the same time are marked "skipped:<time>" (no burst after downtime). SMS respects DND and the booking consent.
 */
import { withTx } from "../db/tx.js";
import { contactDoc } from "../lib/contactModel.js";
import { core, appointmentDoc, emailLayout, DAY } from "./model.js";
import * as repo from "./repo.js";
import { loadBookingCalendar, manageTokenFor, manageUrlFor } from "./booking.js";
import { apptKey, emailGuests, isDnd, refusesEmail, sendEmail, sendSms } from "./notify.js";
import { remindersOn } from "./config.js";

const HORIZON_MS = 15 * DAY;

/** Claims `offset` (and marks `skipped`) atomically. -> the appointment document, or null when already taken / inactive. */
export async function claimOffset(db, apptId, offset, skipped = [], now = Date.now()) {
  const at = new Date(now).toISOString();
  const marks = Object.fromEntries(skipped.filter((o) => o !== offset).map((o) => [String(o), `skipped:${at}`]));
  const { rows } = await db.query(
    `UPDATE appointments SET reminders_sent = reminders_sent || $3::jsonb || jsonb_build_object($2::text, $4::text)
      WHERE id = $1 AND NOT (reminders_sent ? $2::text) AND status IN ('scheduled', 'confirmed', 'rescheduled')
      RETURNING *`,
    [apptId, String(offset), JSON.stringify(marks), at],
  );
  return rows[0] ? appointmentDoc(rows[0]) : null;
}

/** One sweep. -> { checked, sent, skipped } */
export async function runReminderSweep(cc, { now = Date.now() } = {}) {
  const only = cc.config.remindersAccounts === "*" ? null : [...cc.config.remindersAccounts];
  if (only && !only.length) return { checked: 0, sent: 0, skipped: 0 };
  const { rows } = await cc.pool.query(
    `SELECT * FROM appointments
      WHERE booking_calendar_id IS NOT NULL AND status IN ('scheduled', 'confirmed', 'rescheduled')
        AND start_time >= $1 AND start_time <= $2 AND ($3::text[] IS NULL OR sub_account_id = ANY($3::text[]))
      ORDER BY start_time LIMIT 5000`,
    [new Date(now).toISOString(), new Date(now + HORIZON_MS).toISOString(), only],
  );
  const calendars = new Map();
  const stats = { checked: 0, sent: 0, skipped: 0 };
  for (const row of rows) {
    const appt = appointmentDoc(row);
    if (!remindersOn(cc.config, appt.sub_account_id)) continue;
    stats.checked += 1;
    const calKey = `${appt.sub_account_id}/${appt.booking_calendar_id}`;
    if (!calendars.has(calKey)) {
      calendars.set(calKey, await loadBookingCalendar(cc, cc.pool, appt.sub_account_id, appt.booking_calendar_id, { allowInactive: true }).catch(() => null));
    }
    const loaded = calendars.get(calKey);
    if (!loaded) continue;
    const { cfg, members, subAccount } = loaded;
    if (!cfg.reminders.email_enabled && !cfg.reminders.sms_enabled) continue;

    for (const offset of core.dueReminderOffsets(appt, cfg.reminders.offsets_minutes, now)) {
      const fresh = await claimOffset(cc.pool, appt.id, offset, core.dueReminderOffsets(appt, cfg.reminders.offsets_minutes, now, { all: true }), now);
      if (!fresh) continue;
      const contactRow = fresh.contact_id ? (await cc.pool.query("SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2", [fresh.sub_account_id, fresh.contact_id])).rows[0] : null;
      const contact = contactRow ? contactDoc(contactRow) : null;
      const token = await manageTokenFor(cc, fresh.id, fresh.manage_nonce).catch(() => null);
      const manageUrl = manageUrlFor(fresh.manage_base_url || cc.config.appOrigin, token);
      const owner = members.find((m) => m.uid === fresh.owner_uid) || members[0];
      const businessName = subAccount?.name || subAccount?.business_name || "";
      const msg = core.renderAppointmentMessage("reminder", {
        calendarName: cfg.name || fresh.title, businessName, contactName: fresh.contact_name, hostName: owner?.name || "",
        when: core.formatWhen(fresh.start_time, fresh.timezone || cfg.timezone), location: fresh.meeting_url ? "" : fresh.location,
        meetingUrl: fresh.meeting_url || "", manageUrl, offsetMin: offset, brand: emailLayout.brandOf(subAccount),
      });
      const result = { email: false, sms: false, guests: 0 };
      if (cfg.reminders.email_enabled && fresh.contact_email && !refusesEmail(contact, fresh)) {
        result.email = await sendEmail(cc, { accountId: cfg.sub_account_id, to: fresh.contact_email, subject: msg.subject, text: msg.text, html: msg.html, fromName: businessName || undefined, idempotencyKey: `${apptKey(fresh, "reminder", offset)}:${fresh.contact_email}` }, "reminder");
      }
      if (cfg.reminders.email_enabled) result.guests = await emailGuests(cc, "reminder", { appt: fresh, cfg, owner, subAccount, offsetMin: offset });
      if (cfg.reminders.sms_enabled && fresh.contact_phone && !isDnd(contact, "sms") && fresh.sms_consent !== false) {
        result.sms = await sendSms(cc, { accountId: cfg.sub_account_id, contactId: fresh.contact_id, to: fresh.contact_phone, message: msg.sms, key: `appt:${fresh.id}:reminder:${offset}:${fresh.reschedule_count || 0}` }, "reminder");
      }
      const at = new Date().toISOString();
      await withTx(cc.pool, { type: "system", source: "appointment_reminders" }, async (tx) => {
        await tx.query(
          "UPDATE appointments SET extra = jsonb_set(extra, '{reminder_log}', coalesce(extra->'reminder_log', '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)) WHERE id = $1",
          [fresh.id, String(offset), JSON.stringify({ ...result, at })],
        );
        if (result.email || result.sms) {
          await repo.addActivity(tx, fresh.sub_account_id, fresh.contact_id, {
            type: "meeting", title: `Reminder sent: ${cfg.name || "Appointment"}`,
            description: `${core.offsetLabel(offset)} before, by ${[result.email && "email", result.sms && "SMS"].filter(Boolean).join(" and ")}.`,
            appointment_id: fresh.id, contact_name: fresh.contact_name || "",
          });
        }
      });
      if (result.email || result.sms) stats.sent += 1;
      else stats.skipped += 1;
    }
  }
  return stats;
}
