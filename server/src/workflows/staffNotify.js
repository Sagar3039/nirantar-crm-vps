/**
 * Staff notifications (My Staff > Notification Settings), the port of functions/src/automation/staffNotify.js: the
 * same engine events that start workflows put an entry in the assigned team member's bell (staff_notifications):
 *   new contact assigned to them / handed to them, new or re-assigned opportunity, appointment booked / cancelled,
 *   task assigned, their contact replied, their contact's inbound call was missed.
 * Followers of the contact get replies, missed calls, appointments and new opportunities too; nobody assigned -> the
 * sub-account's admins (agency owners when it has none), never whoever did it. They get it in the bell, and by email
 * for a NEW website chat, form lead or booking (ownerEmail below: never for imports, bulk actions or API writes).
 * One entry per (kind, record, person): a redelivered event never doubles it. Email copies are marked
 * email_status = 'pending' for the email module (it sends them; until it does, the bell has them).
 * Runs in the outbox worker's transaction (database writes only). Never throws for one bad event.
 */
import { subAccountLocation } from "../lib/contactLocation.js";
import { mainZoneForCountry } from "../lib/timezoneRegion.js";
import { loadContact, loadSubAccount, loadUser } from "./context.js";

const DEFAULTS = { email: true, sms: false, in_app: true, new_lead: true, new_deal: true, appointment_booked: true, unassigned: true };
export const prefsOf = (user) => ({ ...DEFAULTS, ...(user?.notifications || {}) });

const KIND = {
  contact_created: "new_lead",
  contact_assigned: "contact_assigned",
  opportunity_created: "new_deal",
  opportunity_assigned: "deal_assigned",
  appointment_created: "appointment_booked",
  inbound_message_received: "client_reply",
  task_added: "task_assigned",
  appointment_status_changed: "appointment_cancelled",
  call_missed: "missed_call",
};
const UNASSIGNED_FANOUT = new Set(["new_lead", "new_deal", "appointment_booked", "client_reply", "missed_call"]);
const FOLLOWED = new Set(["client_reply", "missed_call", "appointment_booked", "appointment_cancelled", "new_deal"]);
const MAX_FOLLOWERS = 10;
const HOUR_MS = 3600000;
/** Kinds whose email copy follows the person's switch of the same name (lib/notifyEmail wantsEmail). */
const EMAIL_SWITCH = { new_lead: "new_lead", contact_assigned: "new_lead", new_deal: "new_deal", deal_assigned: "new_deal", appointment_booked: "appointment_booked", appointment_cancelled: "appointment_booked", task_assigned: "email_tasks", task_due: "email_tasks", client_reply: "email_messages", missed_call: "email_messages" };

const contactName = (r) => `${r?.first_name || ""} ${r?.last_name || ""}`.trim() || r?.name || r?.email || r?.phone || "a contact";
const dealAssignee = (r) => r.owner_id || r.assigned_to || r.owner_uid || r.assigned_user_id;
const CHANNEL_NAME = { email: "email", whatsapp: "WhatsApp", live_chat: "chat message", facebook: "Facebook message", instagram: "Instagram message" };

/** The assigned member (uid or email), if they still have access to the sub-account. staffNotify.assignee */
async function assignee(db, value, accountId, subAccount) {
  const v = String(value || "").trim();
  if (!v) return null;
  let user = null;
  if (v.includes("@")) {
    const { rows } = await db.query("SELECT id FROM users WHERE email = $1 ORDER BY id LIMIT 1", [v.toLowerCase()]);
    user = rows[0] ? await loadUser(db, rows[0].id) : null;
  } else user = await loadUser(db, v);
  if (!user || (user.status || "active") !== "active") return null;
  const member = (Array.isArray(user.assigned_subaccounts) && user.assigned_subaccounts.includes(accountId))
    || (user.role === "agency_owner" && subAccount?.agency_id && user.agency_id === subAccount.agency_id);
  return member ? user : null;
}

/** "Dec 11, 2026, 3:00 PM" in the sub-account's time zone (a bare date stays that date); "... UTC" when it has none. */
export function whenText(value, subAccount) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  const day = { month: "short", day: "numeric", year: "numeric" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return d.toLocaleDateString("en-US", { ...day, timeZone: "UTC" });
  const home = subAccountLocation(subAccount);
  const zone = home.timezone || mainZoneForCountry(home.countryCode) || "UTC";
  const text = d.toLocaleString("en-US", { ...day, hour: "numeric", minute: "2-digit", timeZone: zone }).replace(/[\u00a0\u202f]/g, " ");
  return zone === "UTC" ? `${text} UTC` : text;
}

/** staffNotify.inAppEntry */
function inAppEntry(kind, record, contact, accountId, contactId, { unassigned = false, following = false, subAccount = null } = {}) {
  const base = `/account/${accountId}`;
  const who = contact ? contactName(contact) : record.contact_name || "";
  if (kind === "contact_assigned") return { title: `Contact assigned to you: ${contactName(record)}`, body: "This contact is now yours.", link: `${base}/contacts/${contactId || record.id}` };
  if (kind === "new_lead") {
    return {
      title: `New contact: ${contactName(record)}`,
      body: unassigned ? `Not assigned to anyone yet${record.source ? ` · ${String(record.source).slice(0, 80)}` : ""}` : "A new contact was assigned to you.",
      link: `${base}/contacts/${contactId || record.id}`,
    };
  }
  if (kind === "new_deal" || kind === "deal_assigned") {
    const lbl = kind === "new_deal" ? "New opportunity" : "Opportunity assigned to you";
    const to = following ? "For a contact you follow" : unassigned ? "Not assigned to anyone yet" : "Assigned to you";
    return { title: `${lbl}: ${record.title || record.name || "Untitled"}`, body: `${to}${who ? ` · ${who}` : ""}`, link: `${base}/opportunities` };
  }
  if (kind === "appointment_booked" || kind === "appointment_cancelled") {
    const verb = kind === "appointment_booked" ? "booked" : "cancelled";
    return { title: `Appointment ${verb}: ${record.title || "Appointment"}`, body: [who, whenText(record.start_time, subAccount), unassigned && "no host assigned"].filter(Boolean).join(" · ") || `An appointment with you was ${verb}.`, link: `${base}/calendars` };
  }
  if (kind === "missed_call") {
    const from = contact ? contactName(contact) : record.contact_name || record.from_number || "an unknown caller";
    return { title: `Missed call from ${from}`, body: [record.from_number && record.from_number !== from ? record.from_number : "", whenText(record.created_date || record.created_at, subAccount)].filter(Boolean).join(" · ") || "Nobody answered this call.", link: contactId ? `${base}/contacts/${contactId}` : `${base}/conversations` };
  }
  if (kind === "task_assigned" || kind === "task_due") {
    const due = whenText(record.due_at || record.due_date, subAccount);
    const link = contactId ? `${base}/contacts/${contactId}` : `${base}/contacts?tab=Tasks`;
    if (kind === "task_due") return { title: `Task due: ${record.title || "Untitled task"}`, body: [who, due && `Due ${due}`].filter(Boolean).join(" · ") || "A task assigned to you is due.", link };
    return { title: `Task assigned: ${record.title || "Untitled task"}`, body: [who, due && `Due ${due}`].filter(Boolean).join(" · ") || "A task was assigned to you.", link };
  }
  return { title: `New ${CHANNEL_NAME[record.type] || "SMS"} from ${contactName(contact)}`, body: String(record.description || record.body || record.subject || "").slice(0, 200), link: `${base}/conversations?contactId=${encodeURIComponent(contactId || "")}` };
}

function dedupePrefix(kind, event, record) {
  if (kind === "client_reply" && event.contactId) {
    const t = Date.parse(record.created_date || record.created_at || "");
    return `client_reply_${event.contactId}_${Math.floor((Number.isFinite(t) ? t : Date.now()) / HOUR_MS)}`;
  }
  return `${kind}_${record.id || event.recordId || "x"}`;
}

const isBulkOrAutomated = (record) => Boolean(
  record.import_batch_id || ["import", "workflow_copy"].includes(record.created_source) || record.skip_automation === true
  || record.automation_meta || record.automation_run_id || record.automation_id || record.automated === true,
);

const safeId = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);

async function write(db, user, kind, event, record, contact, subAccount, idBase, opts = {}, { email = true } = {}) {
  const prefs = prefsOf(user);
  if (prefs.in_app === false && !email) return false;
  const e = inAppEntry(kind, record, contact, event.subAccountId, event.contactId || null, { ...opts, subAccount });
  // emails about messages are off until switched on, except a new website chat nobody is assigned to (ownerEmail)
  const messagesOff = EMAIL_SWITCH[kind] === "email_messages" && prefs.email_messages !== true && !opts.unassigned;
  const wantsEmail = email && prefs.email !== false && prefs[EMAIL_SWITCH[kind]] !== false && !messagesOff;
  const { rowCount } = await db.query(
    `INSERT INTO staff_notifications (id, user_id, sub_account_id, sub_account_name, agency_id, type, title, body, link, record_id, contact_id, email_status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT (id) DO NOTHING`,
    [safeId(`${idBase}_${user.id}`), user.id, event.subAccountId, subAccount?.name || "", subAccount?.agency_id || null, kind, e.title, e.body, e.link, record.id || null, event.contactId || null, wantsEmail ? "pending" : null],
  );
  return rowCount > 0;
}

/** The sub-account's admins (agency owners when it has none). notify.subAccountManagers */
async function managers(db, accountId, subAccount) {
  const { rows } = await db.query(
    `SELECT u.id FROM users u JOIN user_subaccount_access a ON a.user_id = u.id
      WHERE a.sub_account_id = $1 AND a.role IN ('sub_account_admin', 'sub_account_owner', 'subaccount_admin') AND coalesce(a.status, '') <> 'suspended'
        AND coalesce(u.status, 'active') = 'active' ORDER BY u.id`,
    [accountId],
  );
  let ids = rows.map((r) => r.id);
  if (!ids.length && subAccount?.agency_id) {
    const r2 = await db.query("SELECT id FROM users WHERE agency_id = $1 AND role = 'agency_owner' AND coalesce(status, 'active') = 'active' ORDER BY id", [subAccount.agency_id]);
    ids = r2.rows.map((r) => r.id);
  }
  const out = [];
  for (const id of ids) out.push(await loadUser(db, id));
  return out.filter(Boolean);
}

const OWNER_EMAILS_PER_HOUR = 20;

/**
 * Is this something the admins are emailed about when nobody is assigned? Only what a visitor just did themselves:
 *   a new website chat   the visitor's first message in 24 hours (not every message)
 *   a new form lead      the contact a public form made, when that form emails nobody itself
 *   a new booking        made on a booking page
 * Imports, bulk actions, API writes, syncs and workflows never match, nor anything that happened over an hour ago (a
 * backfill, or a worker catching up). Not when a live workflow hands contacts to the team: the assignee hears of it.
 */
async function ownerEmail(db, kind, event, record) {
  const at = Date.parse(record.created_date || record.created_at || "");
  if (!Number.isFinite(at) || Math.abs(Date.now() - at) > HOUR_MS) return false;
  const account = event.subAccountId;
  if (kind === "client_reply") {
    if (record.type !== "live_chat" || !String(record.id || "").startsWith("lc_")) return false;
    const { rows } = await db.query(
      `SELECT NOT EXISTS (SELECT 1 FROM activities p WHERE p.sub_account_id = a.sub_account_id AND p.contact_id = a.contact_id AND p.type = 'live_chat'
                             AND p.direction = 'inbound' AND p.created_at > a.created_at - interval '24 hours' AND (p.created_at, p.id) < (a.created_at, a.id)) AS first
         FROM activities a WHERE a.sub_account_id = $1 AND a.id = $2`,
      [account, record.id],
    );
    if (rows[0]?.first !== true) return false;
  } else if (kind === "new_lead") {
    if (record.created_source !== "form") return false;
    const { rows } = await db.query(
      `SELECT notification FROM form_submissions WHERE sub_account_id = $1 AND contact_id = $2 AND contact_created AND created_at > now() - interval '1 hour'
        ORDER BY created_at DESC LIMIT 1`,
      [account, event.contactId || record.id],
    );
    if (!rows.length || rows[0].notification) return false;
  } else if (kind !== "appointment_booked" || record.source !== "public_booking") return false;
  const { rows: assigning } = await db.query(
    `SELECT 1 FROM automations WHERE sub_account_id = $1 AND status = 'active' AND deleted_at IS NULL AND doc::text LIKE '%"assign_user"%' LIMIT 1`,
    [account],
  );
  return !assigning.length;
}

/** At most one email an hour about a contact, and OWNER_EMAILS_PER_HOUR in all (a flood of spam leads stays in the bell). */
async function underOwnerLimit(db, uid, event, record) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n, (count(*) FILTER (WHERE contact_id = $3))::int AS same FROM staff_notifications
      WHERE user_id = $1 AND sub_account_id = $2 AND email_status IS NOT NULL AND created_at > now() - interval '1 hour'`,
    [uid, event.subAccountId, event.contactId || record.contact_id || ""],
  );
  return rows[0].n < OWNER_EMAILS_PER_HOUR && rows[0].same === 0;
}

async function notifyOne(db, event) {
  const kind = KIND[event.type];
  const record = event.record;
  if (!kind || !record || !event.subAccountId) return "ignored";
  if (kind === "new_lead" && (record.created_source === "import" || record.automation_run_id)) return "skipped";
  if (kind === "contact_assigned" && ["bulk_action", "import", "bulk"].includes(record.updated_by_source)) return "skipped";
  if (kind === "new_deal" && record.skip_automation === true) return "skipped";
  if (kind === "appointment_cancelled" && String(record.status || "").toLowerCase() !== "cancelled") return "ignored";
  if (kind === "missed_call" && record.direction !== "inbound") return "ignored";

  const subAccount = await loadSubAccount(db, event.subAccountId);
  let contact = null;
  if (event.contactId && kind !== "new_lead" && kind !== "contact_assigned") contact = await loadContact(db, event.subAccountId, event.contactId);
  const who = kind === "client_reply" || kind === "missed_call" ? contact?.assigned_to
    : kind === "task_assigned" ? record.assignee_id || record.assigned_to || record.owner_email
      : kind === "new_deal" || kind === "deal_assigned" ? dealAssignee(record)
        : record.assigned_to || record.owner_uid || record.assigned_user_id;
  const actor = kind === "appointment_cancelled" ? record.cancelled_by || record.updated_by
    : kind === "deal_assigned" || kind === "contact_assigned" ? record.assigned_by || record.updated_by
      : record.created_by || record.created_by_id;
  const user = await assignee(db, who, event.subAccountId, subAccount);
  const idBase = dedupePrefix(kind, event, record);

  if (FOLLOWED.has(kind) && Array.isArray(contact?.followers) && contact.followers.length && !isBulkOrAutomated(record)) {
    for (const f of contact.followers.slice(0, MAX_FOLLOWERS)) {
      const person = await assignee(db, f, event.subAccountId, subAccount);
      if (person && ![actor, user?.id, user?.email].includes(person.id)) await write(db, person, kind, event, record, contact, subAccount, `${idBase}_follower`, { following: true });
    }
  }
  if (!user) {
    if (!UNASSIGNED_FANOUT.has(kind) || isBulkOrAutomated(record)) return "no_assignee";
    const mail = await ownerEmail(db, kind, event, record);
    let n = 0;
    for (const m of await managers(db, event.subAccountId, subAccount)) {
      const prefs = prefsOf(m);
      if (m.id === actor || prefs.unassigned === false) continue;
      const email = mail && !(kind === "new_lead" && prefs.email_forms === false) && (await underOwnerLimit(db, m.id, event, record));
      if (await write(db, m, kind, event, record, contact, subAccount, idBase, { unassigned: true }, { email })) n++;
    }
    return n ? "admins" : "no_assignee";
  }
  if (actor && (actor === user.id || actor === user.email)) return "self";
  const wrote = await write(db, user, kind, event, record, contact, subAccount, idBase);
  return wrote ? "in_app" : "duplicate";
}

const taskAssigneeOf = (d) => String(d?.assignee_id || d?.assigned_to || d?.owner_email || "").trim();

/**
 * A task edit handed the task to someone else (the engine only raises task_added on create): the new assignee's bell
 * and e-mail, once per (task, assignee). Not for whoever made the change.
 */
export async function notifyTaskReassigned(db, accountId, before, after, { actor = null } = {}) {
  if (!before || !after || after.type !== "task") return "ignored";
  const to = taskAssigneeOf(after);
  if (!to || to.toLowerCase() === taskAssigneeOf(before).toLowerCase()) return "ignored";
  const subAccount = await loadSubAccount(db, accountId);
  const user = await assignee(db, to, accountId, subAccount);
  if (!user) return "no_assignee";
  if (actor && (actor === user.id || actor === user.email)) return "self";
  const contact = after.contact_id ? await loadContact(db, accountId, after.contact_id) : null;
  const event = { subAccountId: accountId, contactId: after.contact_id || null };
  return (await write(db, user, "task_assigned", event, after, contact, subAccount, `task_assigned_${after.id}_${safeId(to)}`)) ? "in_app" : "duplicate";
}

/** The reminder sweep: a task fell due -> its assignee (bell + e-mail), once per (task, due time). */
export async function notifyTaskDue(db, accountId, task) {
  if (!task || task.type !== "task") return "ignored";
  const subAccount = await loadSubAccount(db, accountId);
  const user = await assignee(db, taskAssigneeOf(task), accountId, subAccount);
  if (!user) return "no_assignee";
  const contact = task.contact_id ? await loadContact(db, accountId, task.contact_id) : null;
  const event = { subAccountId: accountId, contactId: task.contact_id || null };
  return (await write(db, user, "task_due", event, task, contact, subAccount, `task_due_${task.id}_${safeId(task.due_at || "")}`)) ? "in_app" : "duplicate";
}

/** For the outbox handler: the engine events of one record write. */
export async function notifyStaff(db, events, log = () => {}) {
  const out = [];
  for (const e of events || []) {
    await db.query("SAVEPOINT staff_notify");
    try {
      out.push(await notifyOne(db, e));
      await db.query("RELEASE SAVEPOINT staff_notify");
    } catch (err) {
      await db.query("ROLLBACK TO SAVEPOINT staff_notify");
      log(`staff notification ${e?.type} not written: ${err.message}`);
      out.push("error");
    }
  }
  return out;
}
