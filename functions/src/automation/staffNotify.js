/**
 * Staff notifications from My Staff > Notification Settings (GHL "assigned user" notifications).
 *
 *   new contact assigned to them / an existing one handed to them      new_lead
 *   new opportunity assigned to them / re-assigned to them             new_deal
 *   appointment booked for them, or theirs cancelled                   appointment_booked
 *                                  (booking-calendar appointments booked, moved or cancelled on the booking page are
 *                                   emailed by the calendar itself, with the same switches: calendarBooking.notifyAppointment)
 *   task assigned to them                                              email_tasks
 *   their contact replied (SMS / WhatsApp / email / website chat / Facebook / Instagram), or their contact's inbound
 *   call was missed                                                    email_messages (off by default)
 *   their contact replied -> also an SMS to their phone                sms (off by default)
 *
 * Every one of these is written to the top-bar bell and, by the same call, queued for email when the person's switch
 * (the name on the right) and the master switch `email` are on: lib/notify.js, lib/notifyEmail.js.
 *
 * The contact's followers (Contact.followers, people with access to the sub-account only) get the same for their
 * contact's replies, missed calls, appointments and opportunities.
 *
 * Nobody assigned (or the assignee lost access): a new contact (not imported, not made by a workflow, not from a
 * form - the form_submitted entry covers those), a new opportunity, a booked appointment, a client reply or a missed
 * inbound call goes to the sub-account's admins instead (the agency owners when it has none) - in-app only, never
 * to whoever did it, and not for people who switched notifications.unassigned off.
 *
 * Fed by the automation watchers (automation/triggers.js), so no extra Firestore triggers run. Never throws.
 */
const { db } = require("../lib/admin");
const notify = require("../lib/notify");
const { wantsEmail } = require("../lib/notifyEmail");

const DEFAULTS = { email: true, sms: false, in_app: true, new_lead: true, new_deal: true, appointment_booked: true, unassigned: true };
const prefsOf = (user) => ({ ...DEFAULTS, ...(user?.notifications || {}) });

/** Who owns a deal: owner_id (current), then the fields older deals used. */
const dealAssignee = (record) => record.owner_id || record.assigned_to || record.owner_uid || record.assigned_user_id;

const KIND = {
  contact_created: "new_lead",
  contact_assigned: "contact_assigned", // the contact's assigned user changed (by a person or a workflow)
  opportunity_created: "new_deal",
  opportunity_assigned: "deal_assigned", // owner changed on an existing opportunity (engine.detectDealEvents)
  appointment_created: "appointment_booked",
  inbound_message_received: "client_reply",
  task_added: "task_assigned",
  appointment_status_changed: "appointment_cancelled", // only when the new status is "cancelled" (see notifyOne)
  call_missed: "missed_call", // inbound calls only (an unanswered outbound call is not news)
};

/** Kinds that go to the sub-account's admins when nobody is assigned (or the assignee is gone). */
const UNASSIGNED_FANOUT = new Set(["new_lead", "new_deal", "appointment_booked", "client_reply", "missed_call"]);

const appUrl = () => require("../lib/appUrls").appOrigin();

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

/** The text to the assignee's phone when their contact replied. */
function replyText(record, contact, link) {
  return `${contactName(contact)} replied ${REPLIED_ON[record.type] || "by SMS"}: "${String(record.description || "").slice(0, 120)}" ${link}`.slice(0, 320);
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
/**
 * "Dec 1, 2026, 3:30 PM GMT+5:30" in the sub-account's time zone (else the product's, IST); a date-only value
 * ("2026-12-01", task due dates) as just that date. These used to be UTC ("Tue, 01 Dec 2026 10:00 UTC"), and a
 * date-only due date showed as midnight UTC.
 */
function whenText(value, timeZone = null) {
  if (!value) return "";
  // An older settings form saved "America/New_York_EDT" (not an IANA name).
  const zone = timeZone === "America/New_York_EDT" ? "America/New_York" : timeZone;
  const tz = validZone(zone) ? zone : "Asia/Kolkata";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    const [y, m, d] = value.trim().split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}

function validZone(tz) {
  if (!tz || typeof tz !== "string") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Title / body / in-app path of the bell entry for one notification. `unassigned`: the entry goes to the sub-account's
 * admins because nobody is assigned, so it never says "assigned to you".
 */
function inAppEntry(kind, record, contact, subAccountId, contactId, { unassigned = false, following = false, timeZone = null } = {}) {
  const base = `/account/${subAccountId}`;
  const who = contact ? contactName(contact) : record.contact_name || "";
  if (kind === "contact_assigned") {
    return {
      title: `Contact assigned to you: ${contactName(record)}`,
      body: "This contact is now yours.",
      link: `${base}/contacts/${contactId || record.id}`,
    };
  }
  if (kind === "new_lead") {
    return {
      title: `New contact: ${contactName(record)}`,
      body: unassigned ? `Not assigned to anyone yet${record.source ? ` · ${String(record.source).slice(0, 80)}` : ""}` : "A new contact was assigned to you.",
      link: `${base}/contacts/${contactId || record.id}`,
    };
  }
  if (kind === "new_deal" || kind === "deal_assigned") {
    const label = kind === "new_deal" ? "New opportunity" : "Opportunity assigned to you";
    const to = following ? "For a contact you follow" : unassigned ? "Not assigned to anyone yet" : "Assigned to you";
    return { title: `${label}: ${record.title || record.name || "Untitled"}`, body: `${to}${who ? ` · ${who}` : ""}`, link: `${base}/opportunities` };
  }
  if (kind === "appointment_booked" || kind === "appointment_cancelled") {
    const verb = kind === "appointment_booked" ? "booked" : "cancelled";
    const when = whenText(record.start_time, timeZone);
    return {
      title: `Appointment ${verb}: ${record.title || "Appointment"}`,
      body: [who, when, unassigned && "no host assigned"].filter(Boolean).join(" · ") || `An appointment with you was ${verb}.`,
      link: `${base}/calendars`,
    };
  }
  if (kind === "missed_call") {
    const from = contact ? contactName(contact) : record.contact_name || record.from_number || "an unknown caller";
    return {
      title: `Missed call from ${from}`,
      body: [record.from_number && record.from_number !== from ? record.from_number : "", whenText(record.created_date || record.created_at, timeZone)].filter(Boolean).join(" · ") || "Nobody answered this call.",
      link: contactId ? `${base}/contacts/${contactId}` : `${base}/conversations`,
    };
  }
  if (kind === "task_assigned") {
    const due = whenText(record.due_date || record.due_at, timeZone);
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

/** The bell entry's shared fields for one event (lib/notify.js writes it). */
function bellEntry(kind, event, record, contact, subAccount, opts) {
  const entry = inAppEntry(kind, record, contact, event.subAccountId, event.contactId || null, { timeZone: subAccount?.timezone || null, ...(opts || {}) });
  return {
    ...entry,
    type: kind,
    sub_account_id: event.subAccountId,
    sub_account_name: subAccount?.name || "",
    agency_id: subAccount?.agency_id || null,
    record_id: record.id || null,
    contact_id: event.contactId || null,
  };
}

const HOUR_MS = 3600000;

/**
 * One doc per (kind, record, user), so a retried trigger never doubles it. Replies are one doc per (contact, hour,
 * user) instead: website chat writes an Activity per message, so a conversation updates one entry (latest message,
 * unread again) rather than filling the bell.
 */
function dedupePrefix(kind, event, record) {
  if (kind === "client_reply" && event.contactId) {
    const t = Date.parse(record.created_date || record.created_at || record.timestamp || "");
    return `client_reply_${event.contactId}_${Math.floor((Number.isFinite(t) ? t : Date.now()) / HOUR_MS)}`;
  }
  return `${kind}_${record.id || event.recordId || Date.now()}`;
}

/**
 * The email part of an entry (lib/notify.js opts.email). false: the booking calendar emails its own appointments.
 * A contact or an opportunity can be handed to the same person again later: that is another email, not the same one.
 */
function mailOf(kind, record) {
  if (record.booking_calendar_id && (kind === "appointment_booked" || (kind === "appointment_cancelled" && record.cancelled_by === "contact"))) return false;
  if (kind === "new_lead" || kind === "contact_assigned") {
    const rows = [["Phone", record.phone], ["Email", record.email], ["Company", record.company], ["Source", record.source]].filter(([, v]) => v);
    return kind === "new_lead" ? { rows } : { rows, id: `contact_assigned_${record.id}_${record.updated_by_at || record.updated_date || record.updated_at || ""}` };
  }
  if (kind === "deal_assigned") return { id: `deal_assigned_${record.id}_${record.updated_by_at || record.updated_date || record.updated_at || ""}` };
  return {};
}

/** Imports and workflow-made records: never announced to the admins (an import would flood them). */
const isBulkOrAutomated = (record) => Boolean(
  record.import_batch_id || ["import", "workflow_copy"].includes(record.created_source) || record.skip_automation === true
  || record.automation_meta || record.automation_run_id || record.automation_id || record.automated === true,
);

/** Writes the bell entry for the assignee and queues its email. Never throws. */
async function writeInApp(user, kind, event, record, contact, subAccount) {
  return notify.writeNotification(user.uid, bellEntry(kind, event, record, contact, subAccount), `${dedupePrefix(kind, event, record)}_${user.uid}`, { user, email: mailOf(kind, record) });
}

/**
 * Nobody (left) to tell: the sub-account's admins get the bell entry instead (agency owners when it has no admin),
 * minus whoever did it. In-app only. Returns "admins" when someone got it.
 */
async function notifyUnassigned(kind, event, record, contact, subAccount, actor) {
  if (!UNASSIGNED_FANOUT.has(kind)) return "no_assignee";
  if (isBulkOrAutomated(record)) return "no_assignee";
  // A form's new contact is announced by the form_submitted entry (growthTriggers.js), not twice.
  if (kind === "new_lead" && record.created_source === "form") return "no_assignee";
  const people = await notify.subAccountManagers(event.subAccountId, subAccount);
  if (!people.length) return "no_assignee";
  const written = await notify.notifyMany(
    people, bellEntry(kind, event, record, contact, subAccount, { unassigned: true }), dedupePrefix(kind, event, record),
    { exclude: [actor], pref: "unassigned", email: false },
  );
  return written.length ? "admins" : "no_assignee";
}

const FOLLOWED = new Set(["client_reply", "missed_call", "appointment_booked", "appointment_cancelled", "new_deal"]);
const MAX_FOLLOWERS = 10;

/** The contact's followers, minus the assignee and whoever did it. Never throws. */
async function notifyFollowers(kind, event, record, contact, subAccount, skip) {
  if (!FOLLOWED.has(kind) || !Array.isArray(contact?.followers) || !contact.followers.length || isBulkOrAutomated(record)) return;
  const people = [];
  for (const f of contact.followers.slice(0, MAX_FOLLOWERS)) {
    const person = await assignee(f, event.subAccountId, subAccount).catch(() => null);
    if (person) people.push(person);
  }
  if (!people.length) return;
  // `follower` in the id: someone who follows a contact and is an admin told about unassigned items keeps one entry each.
  await notify.notifyMany(people, bellEntry(kind, event, record, contact, subAccount, { following: true }), `${dedupePrefix(kind, event, record)}_follower`, { exclude: skip });
}

async function notifyOne(event) {
  const kind = KIND[event.type];
  const record = event.record;
  if (!kind || !record || !event.subAccountId) return "ignored";
  if (kind === "new_lead" && (record.created_source === "import" || record.automation_run_id)) return "skipped";
  // Handed out by a bulk action or an import: the person doing it decides who gets hundreds of contacts, not news.
  if (kind === "contact_assigned" && ["bulk_action", "import"].includes(record.updated_by_source)) return "skipped";
  // CSV import with "Don't trigger workflows for imported opportunities" (the engine does not emit this event either).
  if (kind === "new_deal" && record.skip_automation === true) return "skipped";
  if (kind === "appointment_cancelled" && String(record.status || "").toLowerCase() !== "cancelled") return "ignored";
  if (kind === "task_assigned" && !event.contactId) return "ignored";
  if (kind === "missed_call" && record.direction !== "inbound") return "ignored";

  const subSnap = await db.collection("SubAccount").doc(event.subAccountId).get();
  const subAccount = subSnap.exists ? subSnap.data() : null;
  let contact = null;
  if (event.contactId && kind !== "new_lead" && kind !== "contact_assigned") {
    const c = await db.collection("Contact").doc(event.contactId).get();
    if (c.exists && c.data().sub_account_id === event.subAccountId) contact = { id: c.id, ...c.data() };
  }
  // Who: the record's assignee; for a reply or a missed call, the contact's assignee.
  const who = kind === "client_reply" || kind === "missed_call" ? contact?.assigned_to
    : kind === "task_assigned" ? record.assignee_id || record.assigned_to || record.owner_email
      : kind === "new_deal" || kind === "deal_assigned" ? dealAssignee(record)
        : record.assigned_to || record.owner_uid || record.assigned_user_id;
  // Nobody is told about their own action (for a cancellation that is whoever cancelled, not who booked it; for a
  // re-assignment whoever changed the owner). Records made in the app stamp created_by_id.
  const actor = kind === "appointment_cancelled" ? record.cancelled_by || record.updated_by
    : kind === "deal_assigned" || kind === "contact_assigned" ? record.assigned_by || record.updated_by
      : record.created_by || record.created_by_id;
  const user = await assignee(who, event.subAccountId, subAccount);
  await notifyFollowers(kind, event, record, contact, subAccount, [actor, user?.uid, user?.email]);
  if (!user) return notifyUnassigned(kind, event, record, contact, subAccount, actor);
  if (actor && (actor === user.uid || actor === user.email)) return "self";
  const prefs = prefsOf(user);

  // The bell (My Staff > Notifications "in_app") and the email, each with its own switch.
  const inApp = await writeInApp(user, kind, event, record, contact, subAccount);
  if (kind === "appointment_booked" && record.booking_calendar_id) return "calendar_notifies"; // the calendar emails the host
  if (kind === "client_reply" && prefs.sms === true) {
    const phone = String(user.phone_number || user.phone || "").trim();
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) return "no_phone";
    const link = `${appUrl()}/account/${event.subAccountId}/contacts/${event.contactId || record.id}`;
    await require("../twilioMessaging").deliverSms(event.subAccountId, { to: phone, message: replyText(record, contact, link) });
    return "sms";
  }
  const emailed = mailOf(kind, record) !== false && wantsEmail(user, kind);
  return emailed ? "email" : inApp ? "in_app" : "off";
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

module.exports = { notifyStaff, prefsOf, DEFAULTS, inAppEntry, assignee, whenText };
