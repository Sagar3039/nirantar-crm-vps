/**
 * Messages about one booking (port of calendarBooking.js notifyAppointment / emailGuests / hostAddresses and the
 * reminder sends of calendar/reminders.js). Texts come from the vendored bookingCore.renderAppointmentMessage, so they
 * read exactly like the Firebase ones.
 *
 * Services (the same interfaces the workflow steps use, src/workflows/services.js):
 *   email  Amazon SES (WORKFLOW_EMAIL_FROM + AWS credentials), send({ accountId, to, subject, text, html, fromName, tags })
 *   sms    registered by the conversations module, send({ accountId, contactId, to, message, channel, idempotencyKey })
 * A failed or unconfigured send never fails the booking; the result says what went out.
 * Not ported: the .ics attachment (the SES service sends Simple content only), the owner-mailbox sender.
 */
import { contactDoc } from "../lib/contactModel.js";
import { core, emailLayout } from "./model.js";
import * as repo from "./repo.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isDnd = (contact, channel) => Boolean(contact?.dnd_settings?.all || contact?.dnd_settings?.[channel] || contact?.dnd === true);
/** lib/transactionalEmail.contactRefuses: a booking's emails go out after an unsubscribe; DND on all channels holds unless they booked it themselves. */
export const refusesEmail = (contact, appt) => {
  if (appt?.source === "public_booking" || !contact) return false;
  return Boolean({ ...(contact.dnd_settings || {}) }.all || contact.dnd === true);
};

/** lib/notifyEmail.wantsEmail(user, "appointment_booked") + canSeeWorkspace. */
export function hostWantsEmail(user, accountId, sub) {
  if (!user || (user.status || "active") !== "active") return false;
  const email = String(user.email || "").trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return false;
  const prefs = user.notifications && typeof user.notifications === "object" ? user.notifications : {};
  if (prefs.email === false || prefs.appointment_booked === false) return false;
  if (["platform_admin", "platformAdmin"].includes(user.role)) return true;
  const scoped = user.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  if (sub?.owner_uid && sub.owner_uid === user.id) return true;
  if (Array.isArray(user.assigned_subaccounts) && user.assigned_subaccounts.includes(accountId)) return true;
  if (scoped?.role) return true;
  return ["agency_owner", "agency_admin", "admin", "owner"].includes(user.role) && Boolean(sub?.agency_id) && user.agency_id === sub.agency_id;
}

async function userDocs(db, uids) {
  const out = await repo.usersByIds(db, uids);
  // user_subaccount_access rows -> subaccount_access (what the checks read)
  if (uids.length) {
    const { rows } = await db.query("SELECT user_id, sub_account_id, role, status FROM user_subaccount_access WHERE user_id = ANY($1::text[])", [uids]);
    for (const r of rows) if (out[r.user_id]) (out[r.user_id].subaccount_access ||= {})[r.sub_account_id] = { role: r.role, status: r.status };
  }
  return out;
}

/**
 * Idempotency key of one appointment message (the email service never sends the same key twice): appointment, kind,
 * reschedule count (a new time is a new message), reminder offset. Same shape as the SMS keys.
 */
export const apptKey = (appt, kind, offsetMin = null) => `appt:${appt.id}:${kind}:${offsetMin != null ? `${offsetMin}:` : ""}${appt.reschedule_count || 0}`;

async function sendEmail(cc, payload, tag) {
  try {
    await cc.services.email.send({ ...payload, tags: { category: "booking", kind: tag } });
    return true;
  } catch (err) {
    cc.log?.(`[calendars] ${tag} email not sent: ${String(err?.message || err).replace(/[^\s@]+@[^\s@]+/g, "<address>")}`);
    return false;
  }
}

async function sendSms(cc, { accountId, contactId, to, message, key }, tag) {
  try {
    await cc.services.sms.send({ accountId, contactId: contactId || null, to, from: null, message, mediaUrls: [], channel: "sms", idempotencyKey: key });
    return true;
  } catch (err) {
    cc.log?.(`[calendars] ${tag} SMS not sent: ${err?.message || err}`);
    return false;
  }
}

const businessOf = (sub) => sub?.name || sub?.business_name || "";

export function answersForMessage(cfg, answers) {
  return cfg.form_fields
    .filter((f) => answers?.[f.id] !== undefined && answers[f.id] !== "")
    .map((f) => ({ label: f.label, value: f.type === "checkbox" ? (answers[f.id] ? "Yes" : "No") : String(answers[f.id]) }));
}

/** The people the booker added: one email each, without the booker's answers, contact details or manage link. */
export async function emailGuests(cc, kind, { appt, cfg, owner, subAccount, offsetMin }) {
  const guests = core.guestAddresses(appt);
  if (!guests.length) return 0;
  const businessName = businessOf(subAccount);
  const msg = core.renderAppointmentMessage(`guest_${kind}`, {
    calendarName: cfg.name || appt.calendar_title || "Appointment", businessName, contactName: appt.contact_name, hostName: owner?.name || "",
    when: core.formatWhen(appt.start_time, appt.timezone || cfg.timezone), location: appt.meeting_url ? "" : appt.location, meetingUrl: appt.meeting_url || "",
    offsetMin, brand: emailLayout.brandOf(subAccount),
  });
  const sent = await Promise.all(guests.map((to) => sendEmail(cc, { accountId: cfg.sub_account_id, to, subject: msg.subject, text: msg.text, html: msg.html, fromName: businessName || undefined, idempotencyKey: `${apptKey(appt, `guest_${kind}`, offsetMin)}:${to}` }, `guest_${kind}`)));
  return sent.filter(Boolean).length;
}

/**
 * kind: "confirmation" | "rescheduled" | "cancelled". The person who booked (email, text), their guests, the hosts.
 * Records { email, sms, host, guests, at } in the appointment's notifications.<kind>.
 */
export async function notifyAppointment(cc, kind, { appt, cfg, owner, members, subAccount, contact, manageUrl, reason, guests = true }) {
  const businessName = businessOf(subAccount);
  const base = {
    calendarName: cfg.name || appt.title, businessName, contactName: appt.contact_name, hostName: owner?.name || "",
    when: core.formatWhen(appt.start_time, appt.timezone || cfg.timezone), location: appt.meeting_url ? "" : appt.location,
    meetingUrl: appt.meeting_url || "", manageUrl, reason, answers: answersForMessage(cfg, appt.answers), brand: emailLayout.brandOf(subAccount),
  };
  const msg = core.renderAppointmentMessage(kind, base);
  const sent = { email: false, sms: false, host: false, guests: 0 };
  const c = contact ? contactDoc(contact) : null;
  const jobs = [];
  if (appt.contact_email && !refusesEmail(c, appt)) {
    jobs.push(sendEmail(cc, { accountId: cfg.sub_account_id, to: appt.contact_email, subject: msg.subject, text: msg.text, html: msg.html, fromName: businessName || undefined, idempotencyKey: `${apptKey(appt, kind)}:${appt.contact_email}` }, kind).then((ok) => { sent.email = ok; }));
  }
  if (guests) jobs.push(emailGuests(cc, kind, { appt, cfg, owner, subAccount }).then((n) => { sent.guests = n; }));
  if (cfg.reminders.sms_enabled && appt.contact_phone && !isDnd(c, "sms") && appt.sms_consent !== false) {
    jobs.push(sendSms(cc, { accountId: cfg.sub_account_id, contactId: appt.contact_id, to: appt.contact_phone, message: msg.sms, key: `appt:${appt.id}:${kind}:${appt.reschedule_count || 0}` }, kind).then((ok) => { sent.sms = ok; }));
  }
  if (cfg.notify_assigned_user) {
    const hostKind = kind === "confirmation" ? "host_new" : `host_${kind}`;
    const hostMsg = core.renderAppointmentMessage(hostKind, {
      ...base, when: core.formatWhen(appt.start_time, cfg.timezone), contactEmail: appt.contact_email, contactPhone: appt.contact_phone,
      calendarUrl: cc.config.appOrigin ? `${cc.config.appOrigin}/account/${cfg.sub_account_id}/calendars` : "",
    });
    const hosts = (cfg.mode === "collective" ? members : [owner]).filter((m) => m?.uid);
    jobs.push(userDocs(cc.pool, hosts.map((m) => m.uid)).then(async (docs) => {
      const to = [...new Set(Object.values(docs).filter((u) => hostWantsEmail(u, cfg.sub_account_id, subAccount)).map((u) => String(u.email).trim().toLowerCase()))];
      const all = await Promise.all(to.map((addr) => sendEmail(cc, { accountId: cfg.sub_account_id, to: addr, subject: hostMsg.subject, text: hostMsg.text, html: hostMsg.html, fromName: businessName || undefined, idempotencyKey: `${apptKey(appt, `host_${kind}`)}:${addr}` }, `host_${kind}`)));
      sent.host = all.some(Boolean);
    }).catch(() => {}));
  }
  await Promise.all(jobs);
  if (appt.id) {
    await cc.pool.query(
      "UPDATE appointments SET extra = jsonb_set(extra, '{notifications}', coalesce(extra->'notifications', '{}'::jsonb) || jsonb_build_object($2::text, $3::jsonb)) WHERE id = $1",
      [appt.id, kind, JSON.stringify({ ...sent, at: new Date().toISOString() })],
    ).catch(() => {});
  }
  return sent;
}

export { sendEmail, sendSms };
