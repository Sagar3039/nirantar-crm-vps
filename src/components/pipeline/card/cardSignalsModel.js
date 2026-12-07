/**
 * Pure helpers behind the opportunity card's live "signals" (no Firebase, no React, so Node tests can load them):
 * open tasks and the next due date, notes, the next appointment and unread messages for each contact, built from the
 * same documents and rules the rest of the app uses:
 *   tasks         Activity docs with type "task" + the older Task collection, done = status "completed" or completed
 *                 (TasksTab / ContactDetail / the Tasks page)
 *   notes         Activity docs with type "note" (NotesTab)
 *   appointments  Appointment docs; upcoming = starts now or later and not cancelled (AppointmentsTab)
 *   unread        Activity messages (sms / whatsapp / email / call / note) through conversationReadState, with the team's
 *                 ConversationState receipt and this browser's receipts (the Conversations page)
 */
import { appointmentStart, taskIsDone, toDateInput } from "../modal/opportunityForm.js";
import { conversationReadState } from "../../../lib/conversationReadModel.js";

export const SIGNAL_CHUNK = 30; // Firestore `in` queries take at most 30 values
export const PG_SIGNAL_CHUNK = 300; // POST /v1/accounts/:a/deals/card-signals takes at most 300 contact ids

const MESSAGE_TYPES = new Set(["sms", "whatsapp", "email", "call", "note"]);
const DAY = 24 * 60 * 60 * 1000;

/** [a, b, c, d, e] -> [[a, b], [c, d], [e]] */
export function chunk(list, size = SIGNAL_CHUNK) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Sorted unique contact ids of the deals (deals without a contact are skipped). */
export function contactIdsOf(deals = []) {
  const ids = new Set();
  for (const d of deals) if (d?.contact_id) ids.add(String(d.contact_id));
  return [...ids].sort();
}

/** An Activity doc as the read model expects a message (same mapping as the Conversations page). */
export function activityAsMessage(a) {
  const isIncoming = a.direction === "inbound" || Boolean(a.title?.includes?.("Received")) || Boolean(a.title?.includes?.("Inbound"));
  const ts = new Date(a.created_date || a.timestamp || 0).getTime();
  return {
    id: a.id,
    type: a.type,
    direction: a.direction || (isIncoming ? "inbound" : "outbound"),
    isIncoming,
    from: a.type === "note" ? "team" : isIncoming ? "contact" : "me",
    read: Boolean(a.read === true || a.status === "read"),
    manual_unread_at: Number(a.manual_unread_at) || 0,
    automated: a.automated === true,
    status: a.status || "delivered",
    timestamp: Number.isFinite(ts) ? ts : 0,
  };
}

/** The team / personal read receipt stored on a ConversationState doc (same as conversationStateModel.stateReceipt). */
function stateReceipt(state, uid) {
  if (!state) return 0;
  const team = Number(state.last_read_at) || 0;
  const mine = uid ? Number(state.read_by?.[uid]) || 0 : 0;
  return Math.max(team, mine);
}

const emptySignals = () => ({
  openTasks: 0,
  overdueTasks: 0,
  nextTaskDue: null, // "YYYY-MM-DD" of the earliest open task with a due date (overdue ones included)
  notes: 0,
  upcomingAppointments: 0,
  nextAppointment: null, // ISO start of the soonest upcoming appointment
  unread: false,
  unreadMessages: 0,
});

/**
 * Signals per contact id. Pass `null` for a source that could not be read: the fields it feeds become null
 * ("unknown") instead of a misleading 0.
 *
 * @param ids           contact ids to fill (every id gets an entry)
 * @param activities    Activity docs of those contacts (all types) or null
 * @param tasks         Task docs of those contacts or null
 * @param appointments  Appointment docs of those contacts or null
 * @param states        ConversationState docs of those contacts (may be empty)
 * @param local         { receipts, manualUnread, manualSeen } maps from this browser (contact id -> ms)
 */
export function buildContactSignals(ids, { activities = [], tasks = [], appointments = [], states = [], uid = null, local = {}, now = Date.now() } = {}) {
  const today = toDateInput(new Date(now));
  const byId = new Map(ids.map((id) => [id, { ...emptySignals(), _thread: [] }]));
  const at = (cid) => byId.get(String(cid || ""));

  const addTask = (t) => {
    const s = at(t.contact_id);
    if (!s || taskIsDone(t)) return;
    s.openTasks += 1;
    const due = toDateInput(t.due_date);
    if (!due) return;
    if (due < today) s.overdueTasks += 1;
    if (!s.nextTaskDue || due < s.nextTaskDue) s.nextTaskDue = due;
  };

  if (activities) {
    const seen = new Set();
    for (const a of activities) {
      if (!a || seen.has(a.id)) continue;
      seen.add(a.id);
      const s = at(a.contact_id);
      if (!s) continue;
      if (a.type === "task") addTask(a);
      if (a.type === "note") s.notes += 1;
      if (MESSAGE_TYPES.has(a.type)) s._thread.push(activityAsMessage(a));
    }
  }
  if (tasks) for (const t of tasks) if (t) addTask(t);

  if (appointments) {
    for (const a of appointments) {
      const s = at(a?.contact_id);
      if (!s) continue;
      const start = appointmentStart(a);
      const cancelled = String(a.status || "").toLowerCase().startsWith("cancel");
      if (!start || cancelled || start.getTime() < now) continue;
      s.upcomingAppointments += 1;
      if (!s.nextAppointment || start.getTime() < Date.parse(s.nextAppointment)) s.nextAppointment = start.toISOString();
    }
  }

  const stateOf = new Map((states || []).filter(Boolean).map((st) => [String(st.contact_id || ""), st]));
  const out = new Map();
  for (const [id, s] of byId) {
    const { _thread, ...signals } = s;
    if (activities) {
      _thread.sort((x, y) => x.timestamp - y.timestamp);
      const read = conversationReadState(_thread, {
        receipt: Math.max(Number(local.receipts?.[id]) || 0, stateReceipt(stateOf.get(id), uid)),
        localManualAt: Number(local.manualUnread?.[id]) || 0,
        dismissedManualAt: Number(local.manualSeen?.[id]) || 0,
      });
      signals.unread = read.unread;
      signals.unreadMessages = read.unreadMessages;
    } else {
      // Without the Activity docs the task list is incomplete: show nothing rather than a wrong count.
      Object.assign(signals, { openTasks: null, overdueTasks: null, nextTaskDue: null, notes: null, unread: null, unreadMessages: null });
    }
    if (!appointments) {
      signals.upcomingAppointments = null;
      signals.nextAppointment = null;
    }
    out.set(id, signals);
  }
  return out;
}

/** Whole calendar days from today to `value` (a "YYYY-MM-DD" or anything Date can read): 0 today, -2 two days ago. */
export function calendarDaysUntil(value, now = Date.now()) {
  const day = toDateInput(value instanceof Date ? value : typeof value === "string" && value.length > 10 ? new Date(value) : value);
  if (!day) return null;
  const [y, m, d] = day.split("-").map(Number);
  const [ty, tm, td] = toDateInput(new Date(now)).split("-").map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / DAY);
}

/** "Today", "Tomorrow", "In 4 days", "Yesterday", "3 days overdue" (overdueWord false: "3 days ago"). */
export function relativeDays(n, { overdueWord = true, t = null } = {}) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  // `t` ("pipeline" namespace) gives the words in the person's language; English without it.
  if (t) {
    if (n === 0) return t("card.rel.today");
    if (n === 1) return t("card.rel.tomorrow");
    if (n > 1) return t("card.rel.in_days", { n });
    if (!overdueWord) return n === -1 ? t("card.rel.yesterday") : t("card.rel.days_ago", { n: -n });
    return t("card.rel.overdue", { count: -n });
  }
  if (n === 0) return "Today"; // i18n-ignore: English without t
  if (n === 1) return "Tomorrow"; // i18n-ignore
  if (n > 1) return `In ${n} days`; // i18n-ignore
  if (!overdueWord) return n === -1 ? "Yesterday" : `${-n} days ago`; // i18n-ignore
  return `${-n} ${n === -1 ? "day" : "days"} overdue`; // i18n-ignore
}
