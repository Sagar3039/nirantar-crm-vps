/**
 * Record ownership (`assigned_to`) is stored as the team member's uid.
 *
 * Older records hold an email address or a display name instead. These helpers resolve any of
 * the three forms against the team list returned by `listAssignees` (crmListAssignees ->
 * [{ id, name, email }]) so legacy values still display, filter and sort correctly, and so a
 * legacy value can be upgraded to the uid the next time the record is saved.
 */

const norm = (v) => String(v ?? "").trim().toLowerCase();

const memberId = (m) => m?.id || m?.uid || null;
const memberNames = (m) => [m?.name, m?.full_name, m?.display_name].filter(Boolean);

/** A person's display name from a profile / auth user ({ full_name, display_name, name, first_name, last_name, email }). */
export function personName(u, fallback = "") {
  if (!u) return fallback;
  const parts = [u.first_name || u.firstName, u.last_name || u.lastName].filter(Boolean).join(" ").trim();
  return String(u.full_name || u.fullName || u.display_name || u.displayName || u.name || parts || u.email || fallback).trim();
}

/** The team member an `assigned_to` value (uid, email or name) refers to, or null. */
export function resolveAssignee(value, members) {
  const raw = String(value ?? "").trim();
  if (!raw || !Array.isArray(members) || members.length === 0) return null;
  const byId = members.find((m) => memberId(m) === raw);
  if (byId) return byId;
  const key = norm(raw);
  return (
    members.find((m) => m?.email && norm(m.email) === key) ||
    members.find((m) => memberNames(m).some((n) => norm(n) === key)) ||
    null
  );
}

/** The uid to store for an `assigned_to` value; unresolvable legacy values are returned unchanged. */
export function assigneeUid(value, members) {
  const m = resolveAssignee(value, members);
  if (m) return memberId(m);
  return value ? String(value).trim() : "";
}

/** A human label for an `assigned_to` value (falls back to the raw stored value). */
export function assigneeLabel(value, members, fallback = "") {
  if (!value) return fallback;
  const m = resolveAssignee(value, members);
  if (m) return m.name || m.full_name || m.display_name || m.email || String(value);
  return String(value);
}

/** True when an `assigned_to` value refers to the given user ({ uid, email, name }). */
export function isAssignedTo(value, user, members) {
  if (!value || !user) return false;
  const raw = String(value).trim();
  if (user.uid && raw === user.uid) return true;
  if (user.email && norm(raw) === norm(user.email)) return true;
  const m = resolveAssignee(raw, members);
  if (m && user.uid && memberId(m) === user.uid) return true;
  if (m && user.email && m.email && norm(m.email) === norm(user.email)) return true;
  return false;
}
