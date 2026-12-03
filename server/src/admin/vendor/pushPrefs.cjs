// VPS: vendored unchanged from functions/src/push/prefs.js (firebase-zero-tenancy).
/**
 * Who gets a push for a bell entry. Pushes mirror the bell: every `Notification` doc (lib/notify.js and the few
 * direct writers) is also pushed to the person's devices, unless their switches say no.
 *
 * Users/{uid}.notifications (missing = on, like the email switches):
 *   in_app        the bell itself. Off = no bell entry is written, so there is nothing to push either.
 *   push          master switch for push on every device of this person
 *   push_<group>  one switch per kind of event (PUSH_GROUPS below; anything else is push_other)
 * Whether a device receives anything at all is chosen on that device (Notifications > Push on this device).
 *
 * src/lib/push/pushModel.js holds the same PUSH_GROUPS for the settings screen (tests/pwa.test.js compares them).
 */

const PUSH_GROUPS = Object.freeze({
  push_leads: ["new_lead", "contact_assigned", "form_submitted"],
  push_messages: ["client_reply", "missed_call"],
  push_appointments: ["appointment_booked", "appointment_cancelled"],
  push_tasks: ["task_assigned"],
  push_payments: ["payment_received", "payment_failed", "estimate_answered"],
  push_deals: ["new_deal", "deal_assigned"],
});
const PUSH_OTHER = "push_other";

const GROUP_OF_TYPE = new Map(Object.entries(PUSH_GROUPS).flatMap(([group, types]) => types.map((t) => [t, group])));
// Types other modules add later land in the closest group (same idea as the bell's filter chips).
const GROUP_PREFIXES = [
  [/^appointment/, "push_appointments"],
  [/^task/, "push_tasks"],
  [/^(payment|invoice)/, "push_payments"],
  [/^(deal|opportunity)/, "push_deals"],
  [/^(lead|form|contact)/, "push_leads"],
  [/(reply|message|call|sms|chat|whatsapp)/, "push_messages"],
];

function pushGroupOf(type) {
  const t = String(type || "").toLowerCase();
  if (GROUP_OF_TYPE.has(t)) return GROUP_OF_TYPE.get(t);
  for (const [re, group] of GROUP_PREFIXES) if (re.test(t)) return group;
  return PUSH_OTHER;
}

const isActive = (u) => Boolean(u) && (u.status || "active") === "active";

/** Returns null when the person should get the push, else the reason they don't. */
function pushBlockedReason(user, type) {
  if (!isActive(user)) return "inactive";
  const prefs = user.notifications && typeof user.notifications === "object" ? user.notifications : {};
  if (prefs.in_app === false) return "bell_off";
  if (prefs.push === false) return "push_off";
  if (prefs[pushGroupOf(type)] === false) return "type_off";
  return null;
}

module.exports = { PUSH_GROUPS, PUSH_OTHER, pushGroupOf, pushBlockedReason };
