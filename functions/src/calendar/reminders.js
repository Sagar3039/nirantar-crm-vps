/**
 * Appointment reminders (scheduled every 5 minutes).
 *
 * For every upcoming booking-calendar appointment, sends the reminders configured on its calendar
 * (calendar.reminders.offsets_minutes, e.g. 24h + 1h before) by email and/or SMS, with the manage
 * (reschedule / cancel) link. Idempotent: an offset is claimed in a transaction (reminders_sent.<offset>)
 * before anything is sent, so overlapping runs never double-send. Text messages respect the contact's DND; the emails
 * belong to the booking (an unsubscribe does not stop them, see lib/transactionalEmail.js). Guests get their own email.
 */
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { db } = require("../lib/admin");
const core = require("./bookingCore");
const mailbox = require("../mailbox");
const { brandOf } = require("../lib/emailLayout");

const HORIZON_MS = 15 * 86400000; // longest reminder offset we allow is 14 days

async function claimOffset(apptId, offset, skipped = []) {
  const ref = db.collection("Appointment").doc(apptId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const a = snap.data();
    if (a.reminders_sent?.[String(offset)]) return null;
    if (!core.ACTIVE_STATUSES.has(a.status || "scheduled")) return null;
    const at = new Date().toISOString();
    // Older offsets that came due at the same time are marked skipped so they never fire late.
    const marks = Object.fromEntries(skipped.filter((o) => o !== offset).map((o) => [String(o), `skipped:${at}`]));
    tx.set(ref, { reminders_sent: { ...marks, [String(offset)]: at } }, { merge: true });
    return a;
  });
}

/** One sweep. Exported for tests / manual runs. */
async function runReminderSweep({ now = Date.now(), booking = require("../calendarBooking") } = {}) {
  const snap = await db
    .collection("Appointment")
    .where("start_time", ">=", new Date(now).toISOString())
    .where("start_time", "<=", new Date(now + HORIZON_MS).toISOString())
    .get();
  const calendars = new Map();
  const stats = { checked: 0, sent: 0, skipped: 0 };

  for (const doc of snap.docs) {
    const appt = doc.data();
    if (!appt.booking_calendar_id || !appt.sub_account_id) continue;
    stats.checked += 1;

    const calKey = `${appt.sub_account_id}/${appt.booking_calendar_id}`;
    if (!calendars.has(calKey)) {
      let loaded = null;
      try {
        loaded = await booking.loadBookingCalendar(appt.sub_account_id, appt.booking_calendar_id, { allowInactive: true });
      } catch {
        loaded = null;
      }
      calendars.set(calKey, loaded);
    }
    const loaded = calendars.get(calKey);
    if (!loaded) continue;
    const { cfg, members, subAccount } = loaded;
    if (!cfg.reminders.email_enabled && !cfg.reminders.sms_enabled) continue;

    for (const offset of core.dueReminderOffsets(appt, cfg.reminders.offsets_minutes, now)) {
      const fresh = await claimOffset(doc.id, offset, core.dueReminderOffsets(appt, cfg.reminders.offsets_minutes, now, { all: true }));
      if (!fresh) continue;
      const contact = fresh.contact_id ? (await db.collection("Contact").doc(fresh.contact_id).get()).data() : null;
      const token = await booking.manageTokenFor(doc.id, fresh.manage_nonce).catch(() => null);
      const manageUrl = booking.manageUrlFor(fresh.manage_base_url || booking.appBaseUrl(null), token);
      const owner = members.find((m) => m.uid === fresh.owner_uid) || members[0];
      const msg = core.renderAppointmentMessage("reminder", {
        calendarName: cfg.name || fresh.title,
        businessName: subAccount?.name || subAccount?.business_name || "",
        contactName: fresh.contact_name,
        hostName: owner?.name || "",
        when: core.formatWhen(fresh.start_time, fresh.timezone || cfg.timezone),
        location: fresh.meeting_url ? "" : fresh.location,
        meetingUrl: fresh.meeting_url || "",
        manageUrl,
        offsetMin: offset,
        brand: brandOf(subAccount),
      });
      const result = { email: false, sms: false, guests: 0 };
      if (cfg.reminders.email_enabled && fresh.contact_email && !booking.refusesEmail(contact, fresh)) {
        // Sent under the business's name, like the confirmation (it went out under the platform's default name).
        const senderName = subAccount?.name || subAccount?.business_name || undefined;
        result.email = await booking.sendEmailSafe({ to: fresh.contact_email, subject: msg.subject, text: msg.text, html: msg.html, subAccountId: cfg.sub_account_id, senderName }, "reminder");
      }
      if (cfg.reminders.email_enabled) result.guests = await booking.emailGuests("reminder", { appt: fresh, apptId: doc.id, cfg, owner, subAccount, offsetMin: offset });
      if (cfg.reminders.sms_enabled && fresh.contact_phone && !booking.isDnd(contact, "sms") && fresh.sms_consent !== false) {
        result.sms = await booking.sendSmsSafe(cfg.sub_account_id, fresh.contact_phone, msg.sms, "reminder");
      }
      await db.collection("Appointment").doc(doc.id).set({ reminder_log: { [String(offset)]: { ...result, at: new Date().toISOString() } } }, { merge: true });
      if (result.email || result.sms) {
        stats.sent += 1;
        const at = new Date().toISOString();
        await db.collection("Activity").add({
          sub_account_id: fresh.sub_account_id,
          contact_id: fresh.contact_id || null,
          contact_name: fresh.contact_name || "",
          type: "meeting",
          title: `Reminder sent: ${cfg.name || "Appointment"}`,
          description: `${core.offsetLabel(offset)} before, by ${[result.email && "email", result.sms && "SMS"].filter(Boolean).join(" and ")}.`,
          appointment_id: doc.id,
          created_at: at,
          created_date: at,
        }).catch(() => {});
      } else stats.skipped += 1;
    }
  }
  return stats;
}

const appointmentReminders = onSchedule(
  { schedule: "every 5 minutes", secrets: mailbox.MAILBOX_SECRETS, timeoutSeconds: 300, retryCount: 0 },
  async () => {
    const stats = await runReminderSweep();
    if (stats.sent || stats.skipped) console.log("[reminders]", JSON.stringify(stats));
  }
);

module.exports = { appointmentReminders, runReminderSweep, claimOffset };
