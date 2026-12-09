/**
 * The Activity tab's filters (GHL: Duration / Activity type / Users, newest or oldest first) and its footer
 * "First attribution source". Pure, so the page and the tests share them.
 */

export const ACTIVITY_TYPES = ["all", "sms", "whatsapp", "email", "live_chat", "facebook", "instagram", "calls", "notes", "tasks", "appointments"];
export const ACTIVITY_DURATIONS = ["all", "1d", "7d", "30d", "90d"];
const DAY = 24 * 60 * 60 * 1000;
const DURATION_MS = { "1d": DAY, "7d": 7 * DAY, "30d": 30 * DAY, "90d": 90 * DAY };

export function matchesType(act, type) {
  if (!type || type === "all") return true;
  if (type === "email") return act.type === "email" || act.type === "email_event";
  if (type === "calls") return act.type === "call";
  if (type === "notes") return act.type === "note";
  if (type === "tasks") return act.type === "task";
  if (type === "appointments") return act.type === "appointment" || act.type === "meeting";
  return act.type === type;
}

/** Who did it: the team member's uid an entry carries, if any. */
export const activityUserId = (act) => act?.user_id || act?.created_by || act?.owner_id || act?.assigned_to || "";

/** The users the timeline names (for the Users filter), in first-seen order. */
export function activityUsers(list) {
  const seen = new Set();
  for (const a of list || []) { const u = activityUserId(a); if (u) seen.add(u); }
  return [...seen];
}

export function filterActivities(list, { type = "all", duration = "all", user = "all", order = "desc", now = Date.now() } = {}) {
  const span = DURATION_MS[duration];
  const out = (list || []).filter((a) => {
    if (!matchesType(a, type)) return false;
    if (span) {
      const at = new Date(a.created_date).getTime();
      if (!Number.isFinite(at) || now - at > span) return false;
    }
    if (user !== "all" && activityUserId(a) !== user) return false;
    return true;
  });
  const time = (a) => new Date(a.created_date).getTime() || 0;
  return out.sort((a, b) => (order === "asc" ? time(a) - time(b) : time(b) - time(a)));
}

/**
 * First attribution source (first touch): what intake stored on the contact (form UTM / lead ads), else its source.
 * Returns { source, medium, campaign, at } or null.
 */
export function firstAttribution(contact) {
  if (!contact) return null;
  const a = contact.attribution || contact.extra?.attribution || null;
  const source = a?.utm_source || a?.source || a?.platform || contact.contact_source || contact.source || "";
  if (!source) return null;
  return {
    source: String(source),
    medium: a?.utm_medium || "",
    campaign: a?.utm_campaign || a?.form_name || "",
    at: a?.captured_at || contact.created_date || contact.created_at || null,
  };
}
