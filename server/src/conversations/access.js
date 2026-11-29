/**
 * Conversations permissions, ported from functions/src/lib/guard.js (staffCan, staffSubValue, canSendMessages) and
 * lib/callRecording.js (canAccessRecordings, canControlRecording). Pure; profiles are the Firestore-shaped documents
 * src/auth/firebase.js loads from PostgreSQL. Sub-account access, locks and maintenance are checked first by the
 * route's guard() (src/auth/permissions.js authorize).
 */
import { isAdminOf } from "../auth/permissions.js";

const SUB_ALIASES = { conversations: { view_conversations: ["view"], send_sms: ["send"], send_email: ["send"], delete_messages: ["delete"] } };
const EXPLICIT_GRANT_SUBS = new Set(["delete_contacts", "delete_deals", "delete_workflows", "delete_messages", "cancel_appointments"]);
const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function moduleMapFor(profile, accountId, moduleId) {
  const scoped = profile?.subaccount_access?.[accountId]?.permissions;
  if (isPlainObject(scoped) && Object.prototype.hasOwnProperty.call(scoped, moduleId)) return scoped[moduleId];
  return profile?.permissions?.[moduleId];
}
const isModuleOff = (mod) => mod === false || (isPlainObject(mod) && mod.enabled === false);
function firstSet(mod, keys) {
  if (!isPlainObject(mod)) return undefined;
  for (const k of keys) if (typeof mod[k] === "boolean") return mod[k];
  return undefined;
}

/** guard.staffSubValue: one checkbox after the module switch and the legacy aliases (make_calls also reads calling.make_calls). */
export function staffSubValue(profile, accountId, moduleId, sub) {
  const mod = moduleMapFor(profile, accountId, moduleId);
  if (isModuleOff(mod)) return false;
  if (!sub) return true;
  let v = firstSet(mod, [sub, ...(SUB_ALIASES[moduleId]?.[sub] || [])]);
  if (v === undefined && moduleId === "conversations" && sub === "make_calls") v = firstSet(moduleMapFor(profile, accountId, "calling"), ["make_calls"]);
  if (v === undefined) return !EXPLICIT_GRANT_SUBS.has(sub);
  return v;
}

/** guard.staffCan: admins of the sub-account; never viewers or people disabled here; else the checkbox. */
export function staffCan(profile, uid, accountId, moduleId, sub, subAccount) {
  if (!profile) return false;
  if (isAdminOf(profile, uid, accountId, subAccount)) return true;
  const scoped = profile.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  if ((scoped?.role || profile.role) === "viewer") return false;
  return staffSubValue(profile, accountId, moduleId, sub);
}

const SEND_PERMISSION = { sms: "send_sms", whatsapp: "send_sms", email: "send_email" };
export const MESSAGING_DISABLED = "Outbound messaging is disabled for your user account. Contact your administrator.";

/** guard.canSendMessages -> null (allowed) or the refusal text. */
export function sendRefusal(profile, uid, accountId, channel, subAccount) {
  if (!profile) return "You must be signed in.";
  if (isAdminOf(profile, uid, accountId, subAccount)) return null;
  if (profile.permissions?.conversations?.send === false) return MESSAGING_DISABLED;
  if (!staffCan(profile, uid, accountId, "conversations", SEND_PERMISSION[channel] || "send_sms", subAccount)) {
    return `You don't have permission to ${channel === "email" ? "send emails" : "send messages"} in this sub-account. Ask an admin to change your role.`;
  }
  return null;
}

/** getTwilioVoiceToken's checks -> null or the refusal text. */
export function callRefusal(profile, uid, accountId, subAccount) {
  if (!isAdminOf(profile, uid, accountId, subAccount) && profile?.permissions?.calling?.make_calls === false) {
    return "Calling is disabled for your user account. Contact your administrator.";
  }
  if (!staffCan(profile, uid, accountId, "conversations", "make_calls", subAccount)) {
    return "You don't have permission to make or take calls in this sub-account. Ask an admin to change your role.";
  }
  return null;
}

/** callRecording.canAccessRecordings: admins; staff only with calling.recordings === true (scoped first). */
export function canAccessRecordings(profile, uid, accountId, subAccount) {
  if (!profile) return false;
  if (isAdminOf(profile, uid, accountId, subAccount)) return true;
  const scoped = profile.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  if ((scoped?.role || profile.role) !== "staff") return false;
  const sv = scoped?.permissions?.calling?.recordings;
  return (typeof sv === "boolean" ? sv : profile.permissions?.calling?.recordings) === true;
}

/** callRecording.canControlRecording. */
export function canControlRecording(profile, uid, accountId, subAccount) {
  if (!profile) return false;
  if (isAdminOf(profile, uid, accountId, subAccount)) return true;
  const scoped = profile.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  if ((scoped?.role || profile.role) === "viewer") return false;
  const sv = scoped?.permissions?.calling?.make_calls;
  return (typeof sv === "boolean" ? sv : profile.permissions?.calling?.make_calls) !== false;
}

/** Deleting one message / note: admins, or the explicit "Delete messages" grant. */
export const canDeleteMessages = (profile, uid, accountId, subAccount) => staffCan(profile, uid, accountId, "conversations", "delete_messages", subAccount);
