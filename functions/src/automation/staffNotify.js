/**
 * Staff notifications from My Staff > Notification Settings (GHL "assigned user" notifications).
 *
 *   new contact assigned to them     -> email      (notifications.email + new_lead)
 *   new opportunity assigned to them -> email      (notifications.email + new_deal)
 *   opportunity re-assigned to them  -> email      (notifications.email + new_deal; owner changed on an existing deal)
 *   appointment booked for them      -> email      (notifications.email + appointment_booked)
 *                                       (booking-calendar appointments are announced by the calendar itself,
 *                                        which applies the same switches - see calendarBooking.notifyAppointment)
 *   their contact replied (SMS / WhatsApp / email / website chat / Facebook / Instagram)
 *                                    -> SMS to their phone (notifications.sms, off by default)
 *   task assigned to them            -> in-app only
 *   their appointment was cancelled  -> in-app only
 *
 * Every one of these (booking-calendar appointments too) also lands in the top-bar bell as a `Notification`
 * doc { user_id, sub_account_id, type, title, body, link, read:false, created_at } unless notifications.in_app
 * is false. Only this server code creates them; the browser may flip `read` (firestore.rules).
 *
 * Fed by the automation watchers (automation/triggers.js), so no extra Firestore triggers run. Never throws.
 */
const { db } = require("../lib/admin");

const DEFAULTS = { email: true, sms: false, in_app: true, new_lead: true, new_deal: true, appointment_booked: true };
const prefsOf = (user) => ({ ...DEFAULTS, ...(user?.notifications || {}) });
/** The My Staff switch that covers a kind (a re-assigned opportunity uses the "new opportunity" switch). */
const PREF_KEY = { deal_assigned: "new_deal" };

/** Who owns a deal: owner_id (current), then the fields older deals used. */
const dealAssignee = (record) => record.owner_id || record.assigned_to || record.owner_uid || record.assigned_user_id;

const KIND = {
  contact_created: "new_lead",
  opportunity_created: "new_deal",
  opportunity_assigned: "deal_assigned", // owner changed on an existing opportunity (engine.detectDealEvents)
  appointment_created: "appointment_booked",
  inbound_message_received: "client_reply",
  task_added: "task_assigned",
  appointment_status_changed: "appointment_cancelled", // only when the new status is "cancelled" (see notifyOne)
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
  if (kind === "deal_assigned") return { subject: `Opportunity assigned to you: ${record.title || record.name || "Untitled"}`, text: `${record.title || record.name || "An opportunity"} is now yours${contact ? ` (${name(contact)})` : ""}.\n\n${link}` };
  if (kind === "appointment_booked") {
    const when = record.start_time ? new Date(record.start_time).toUTCString() : "";
    return { subject: `Appointment booked: ${record.title || "Appointment"}`, text: `${record.title || "An appointment"}${when ? ` on ${when}` : ""} was booked for you.\n\n${link}` };
  }
  return { sms: `${name(contact)} replied ${REPLIED_ON[record.type] || "by SMS"}: "${String(record.description || "").slice(0, 120)}" ${link}` };
}

/** How the reply arrived, for the staff SMS ("Jane replied on Facebook: ..."). */
const REPLIED_ON = {
  email: "by email",
  whatsapp: "by WhatsApp",
  sms: "by SMS",
  live_chat: "in website chat",
  facebook: "on Facebook",
  instagram: "on Instagram",
};
const CHANNEL_NAME = {
  email: "email",
  whatsapp: "WhatsApp",
  live_chat: "chat message",
  facebook: "Facebook message",
  instagram: "Instagram message",
};

const contactName = (r) => `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || r?.name || r?.email || r?.phone || "a contact";
const channelName = (type) => CHANNEL_NAME[type] || "SMS";
const whenText = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toUTCString().replace(/:\d\d GMT$/, " UTC") : "";
};

/** Title / body / in-app path of the bell entry for one notification. */
function inAppEntry(kind, record, contact, subAccountId, contactId) {
  const base = `/account/${subAccountId}`;
  const who = contact ? contactName(contact) : record.contact_name || "";
  if (kind === "new_lead") {
    return { title: `New contact: ${contactName(record)}`, body: "A new contact was assigned to you.", link: `${base}/contacts/${contactId || record.id}` };
  }
  if (kind === "new_deal" || kind === "deal_assigned") {
    const label = kind === "new_deal" ? "New opportunity" : "Opportunity assigned to you";
    return { title: `${label}: ${record.title || record.name || "Untitled"}`, body: `Assigned to you${who ? ` · ${who}` : ""}`, link: `${base}/opportunities` };
  }
  if (kind === "appointment_booked" || kind === "appointment_cancelled") {
    const verb = kind === "appointment_booked" ? "booked" : "cancelled";
    const when = whenText(record.start_time);
    return {
      title: `Appointment ${verb}: ${record.title || "Appointment"}`,
      body: [who, when].filter(Boolean).join(" · ") || `An appointment with you was ${verb}.`,
      link: `${base}/calendars`,
    };
  }
  if (kind === "task_assigned") {
    const due = whenText(record.due_date || record.due_at);
    return {
      title: `Task assigned: ${record.title || "Untitled task"}`,
      body: [who, due && `Due ${due}`].filter(Boolean).join(" · ") || "A task was assigned to you.",
      link: `${base}/contacts/${contactId}`,
    };
  }
  // client_reply
  return {
    title: `New ${channelName(record.type)} from ${contactName(contact)}`,
    body: String(record.description || record.body || record.subject || "").slice(0, 200),
    link: `${base}/conversations?contactId=${encodeURIComponent(contactId || "")}`,
  };
}

/** Writes the bell entry. One doc per (kind, record, user), so a retried trigger never doubles it. Never throws. */
async function writeInApp(user, kind, event, record, contact, subAccount) {
  try {
    const entry = inAppEntry(kind, record, contact, event.subAccountId, event.contactId || null);
    const id = `${kind}_${record.id || event.recordId || Date.now()}_${user.uid}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
    await db.collection("Notification").doc(id).set({
      user_id: user.uid,
      sub_account_id: event.subAccountId,
      sub_account_name: subAccount?.name || "",
      agency_id: subAccount?.agency_id || null,
      type: kind,
      title: entry.title.slice(0, 200),
      body: entry.body.slice(0, 300),
      link: entry.link,
      record_id: record.id || null,
      contact_id: event.contactId || null,
      read: false,
      created_at: new Date().toISOString(),
    });
    return true;
  } catch (err) {
    console.warn(`[staffNotify] in-app ${kind} not written:`, err.message);
    return false;
  }
}

async function notifyOne(event) {
  const kind = KIND[event.type];
  const record = event.record;
  if (!kind || !record || !event.subAccountId) return "ignored";
  if (kind === "new_lead" && (record.created_source === "import" || record.automation_run_id)) return "skipped";
  // CSV import with "Don't trigger workflows for imported opportunities" (the engine does not emit this event either).
  if (kind === "new_deal" && record.skip_automation === true) return "skipped";
  if (kind === "appointment_cancelled" && String(record.status || "").toLowerCase() !== "cancelled") return "ignored";
  if (kind === "task_assigned" && !event.contactId) return "ignored";

  const subSnap = await db.collection("SubAccount").doc(event.subAccountId).get();
  const subAccount = subSnap.exists ? subSnap.data() : null;
  let contact = null;
  if (event.contactId && kind !== "new_lead") {
    const c = await db.collection("Contact").doc(event.contactId).get();
    if (c.exists && c.data().sub_account_id === event.subAccountId) contact = { id: c.id, ...c.data() };
  }
  // Who: the record's assignee; for a reply, the contact's assignee.
  const who = kind === "client_reply" ? contact?.assigned_to
    : kind === "task_assigned" ? record.assignee_id || record.assigned_to || record.owner_email
      : kind === "new_deal" || kind === "deal_assigned" ? dealAssignee(record)
        : record.assigned_to || record.owner_uid || record.assigned_user_id;
  const user = await assignee(who, event.subAccountId, subAccount);
  if (!user) return "no_assignee";
  // Nobody is told about their own action (for a cancellation that is whoever cancelled, not who booked it; for a
  // re-assignment whoever changed the owner).
  const actor = kind === "appointment_cancelled" ? record.cancelled_by || record.updated_by
    : kind === "deal_assigned" ? record.assigned_by || record.updated_by
      : record.created_by;
  if (actor && (actor === user.uid || actor === user.email)) return "self";
  const prefs = prefsOf(user);

  // The top-bar bell (My Staff > Notifications "in_app", on unless switched off). Independent of email / SMS.
  const inApp = prefs.in_app !== false && await writeInApp(user, kind, event, record, contact, subAccount);
  if (kind === "task_assigned" || kind === "appointment_cancelled") return inApp ? "in_app" : "off";
  if (kind === "appointment_booked" && record.booking_calendar_id) return "calendar_notifies"; // the calendar emails the host

  const path = kind === "new_deal" || kind === "deal_assigned" ? "opportunities" : kind === "appointment_booked" ? "calendars" : `contacts/${event.contactId || record.id}`;
  const link = `${appUrl()}/account/${event.subAccountId}/${path}`;
  const msg = message(kind, record, contact, link);

  if (kind === "client_reply") {
    if (prefs.sms !== true) return "off";
    const phone = String(user.phone_number || user.phone || "").trim();
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) return "no_phone";
    await require("../twilioMessaging").deliverSms(event.subAccountId, { to: phone, message: msg.sms.slice(0, 320) });
    return "sms";
  }
  if (prefs.email === false || prefs[PREF_KEY[kind] || kind] === false || !user.email) return "off";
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

module.exports = { notifyStaff, prefsOf, DEFAULTS, inAppEntry };
