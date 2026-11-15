/**
 * Staff notifications from My Staff > Notification Settings (GHL "assigned user" notifications).
 *
 *   new contact assigned to them     -> email      (notifications.email + new_lead)
 *   new opportunity assigned to them -> email      (notifications.email + new_deal)
 *   appointment booked for them      -> email      (notifications.email + appointment_booked)
 *                                       (booking-calendar appointments are announced by the calendar itself,
 *                                        which applies the same switches - see calendarBooking.notifyAppointment)
 *   their contact replied (SMS/WhatsApp/email) -> SMS to their phone (notifications.sms, off by default)
 *
 * Fed by the automation watchers (automation/triggers.js), so no extra Firestore triggers run. Never throws.
 */
const { db } = require("../lib/admin");

const DEFAULTS = { email: true, sms: false, new_lead: true, new_deal: true, appointment_booked: true };
const prefsOf = (user) => ({ ...DEFAULTS, ...(user?.notifications || {}) });

const KIND = {
  contact_created: "new_lead",
  opportunity_created: "new_deal",
  appointment_created: "appointment_booked",
  inbound_message_received: "client_reply",
};

const appUrl = () => process.env.APP_BASE_URL || `https://${process.env.GCLOUD_PROJECT || "nirantarcrm"}.web.app`;

/** The assigned team member (stored as a uid or an email), if they still have access to the sub-account. */
async function assignee(value, subAccountId, subAccount) {
  const v = String(value || "").trim();
  if (!v) return null;
  let doc = null;
  if (v.includes("@")) {
    const snap = await db.collection("Users").where("email", "==", v.toLowerCase()).limit(1).get();
    if (!snap.empty) doc = { uid: snap.docs[0].id, ...snap.docs[0].data() };
  } else {
    const snap = await db.collection("Users").doc(v).get();
    if (snap.exists) doc = { uid: snap.id, ...snap.data() };
  }
  if (!doc || (doc.status || "active") !== "active") return null;
  const member = (Array.isArray(doc.assigned_subaccounts) && doc.assigned_subaccounts.includes(subAccountId))
    || (doc.role === "agency_owner" && subAccount?.agency_id && doc.agency_id === subAccount.agency_id);
  return member ? doc : null;
}

function message(kind, record, contact, link) {
  const name = (r) => `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || r?.name || r?.email || r?.phone || "a contact";
  if (kind === "new_lead") return { subject: `New contact: ${name(record)}`, text: `${name(record)} was added and assigned to you.\n\n${link}` };
  if (kind === "new_deal") return { subject: `New opportunity: ${record.title || record.name || "Untitled"}`, text: `${record.title || record.name || "A new opportunity"} was assigned to you${contact ? ` (${name(contact)})` : ""}.\n\n${link}` };
  if (kind === "appointment_booked") {
    const when = record.start_time ? new Date(record.start_time).toUTCString() : "";
    return { subject: `Appointment booked: ${record.title || "Appointment"}`, text: `${record.title || "An appointment"}${when ? ` on ${when}` : ""} was booked for you.\n\n${link}` };
  }
  return { sms: `${name(contact)} replied by ${record.type === "email" ? "email" : record.type === "whatsapp" ? "WhatsApp" : "SMS"}: "${String(record.description || "").slice(0, 120)}" ${link}` };
}

async function notifyOne(event) {
  const kind = KIND[event.type];
  const record = event.record;
  if (!kind || !record || !event.subAccountId) return "ignored";
  if (kind === "new_lead" && (record.created_source === "import" || record.automation_run_id)) return "skipped";
  if (kind === "appointment_booked" && record.booking_calendar_id) return "calendar_notifies"; // the calendar emails the host

  const subSnap = await db.collection("SubAccount").doc(event.subAccountId).get();
  const subAccount = subSnap.exists ? subSnap.data() : null;
  let contact = null;
  if (event.contactId && kind !== "new_lead") {
    const c = await db.collection("Contact").doc(event.contactId).get();
    if (c.exists && c.data().sub_account_id === event.subAccountId) contact = { id: c.id, ...c.data() };
  }
  // Who: the record's assignee; for a reply, the contact's assignee.
  const who = kind === "client_reply" ? contact?.assigned_to : record.assigned_to || record.owner_uid || record.assigned_user_id;
  const user = await assignee(who, event.subAccountId, subAccount);
  if (!user) return "no_assignee";
  if (record.created_by && (record.created_by === user.uid || record.created_by === user.email)) return "self";
  const prefs = prefsOf(user);

  const path = kind === "new_deal" ? "opportunities" : kind === "appointment_booked" ? "calendars" : `contacts/${event.contactId || record.id}`;
  const link = `${appUrl()}/account/${event.subAccountId}/${path}`;
  const msg = message(kind, record, contact, link);

  if (kind === "client_reply") {
    if (prefs.sms !== true) return "off";
    const phone = String(user.phone_number || user.phone || "").trim();
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) return "no_phone";
    await require("../twilioMessaging").deliverSms(event.subAccountId, { to: phone, message: msg.sms.slice(0, 320) });
    return "sms";
  }
  if (prefs.email === false || prefs[kind] === false || !user.email) return "off";
  await require("../email").sendEmailInternal({
    to: user.email, subject: msg.subject, text: msg.text, subAccountId: event.subAccountId,
    senderName: subAccount?.name || undefined,
  });
  return "email";
}

async function notifyStaff(events) {
  const out = [];
  for (const e of events || []) {
    try {
      out.push(await notifyOne(e));
    } catch (err) {
      console.warn(`[staffNotify] ${e?.type} not sent:`, err.message);
      out.push("error");
    }
  }
  return out;
}

module.exports = { notifyStaff, prefsOf, DEFAULTS };
