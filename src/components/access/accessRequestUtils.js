/**
 * Pure helpers for the "Access requests" inbox (AccessRequestsPanel). No React / Firebase, so tests can import them.
 * A request is an AccessRequest doc - see src/lib/accessRequests.js:
 *   kind "role" - key is a staff permission ("payments", "contacts:export_contacts") or something only a person can
 *                 change by hand ("settings:<tab>", "recordings", "agency:<path>")
 *   kind "plan" - key is "module:<m>", "feature:<f>" or "billing:*"; unlocked by upgrading the plan
 */

/** Firestore Timestamp, ISO string or millis -> millis (0 when unknown). */
export function toMillis(value) {
  if (!value) return 0;
  if (typeof value === "number") return value;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

/** "just now", "5 min ago", "3 h ago", "yesterday", "4 days ago", then a short date. */
export function whenLabel(value, now = Date.now()) {
  const ms = toMillis(value);
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Newest first (the query can't order by created_at without another index). */
export function sortRequests(list) {
  return [...(list || [])].sort((a, b) => toMillis(b?.created_at) - toMillis(a?.created_at));
}

/**
 * The staff permission a role request's key names in MODULE_PERMISSIONS_CONFIG (`modules`):
 * { moduleId, subPermissionId } ("payments" -> sub null, "contacts:export_contacts" -> both), or null when it isn't a
 * permission the server can switch on ("settings:<tab>", "recordings", "agency:<path>", plan keys, unknown ids).
 */
export function grantTarget(key, modules = []) {
  const k = String(key || "").trim();
  if (!k) return null;
  if (k === "recordings") return { moduleId: "calling", subPermissionId: "recordings" }; // "Access Call Recordings"
  const parts = k.split(":");
  if (parts.length > 2) return null;
  const [moduleId, subPermissionId] = parts;
  const mod = (modules || []).find((m) => m?.id === moduleId);
  if (!mod) return null;
  if (subPermissionId === undefined) return { moduleId, subPermissionId: null };
  if (!(mod.subPermissions || []).some((sp) => sp?.id === subPermissionId)) return null;
  return { moduleId, subPermissionId };
}

/** True when "Grant access" can switch it on in one click. */
export const isGrantableKey = (key, modules) => grantTarget(key, modules) !== null;

/**
 * Which action a request gets:
 *   "grant"   - role request for a staff permission: one click, the server switches it on
 *   "staff"   - role request someone has to change by hand (admin-only settings, call recordings, agency pages)
 *   "billing" - plan request: unlocked by upgrading
 */
export function requestAction(req, modules) {
  if (req?.kind === "plan") return "billing";
  return isGrantableKey(req?.key, modules) ? "grant" : "staff";
}

/** Badge, tone and verb for a row: "Pat asked for access to Payments" / "Pat asked to upgrade for Snapshots". */
export function requestWording(req) {
  return req?.kind === "plan"
    ? { badge: "Upgrade", tone: "amber", verb: "asked to upgrade for" }
    : { badge: "Access", tone: "blue", verb: "asked for access to" };
}

const humanize = (s) => {
  const t = String(s || "").replace(/[-_/]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : "";
};

/**
 * What to call the locked thing. For one-click grantable keys the name comes from the KEY (what "Grant access" really
 * switches on), never from the requester's own label; otherwise the label sent with the request, else the key.
 */
export function requestLabel(req, modules = []) {
  const key = String(req?.key || "").trim();
  if (key === "recordings") return "Call recordings";
  const target = grantTarget(key, modules);
  const mod = target && modules.find((m) => m.id === target.moduleId);
  if (mod) {
    if (!target.subPermissionId) return mod.name || humanize(mod.id);
    return (mod.subPermissions || []).find((sp) => sp.id === target.subPermissionId)?.label || humanize(target.subPermissionId);
  }
  if (req?.label && String(req.label).trim()) return String(req.label).trim();
  const i = key.indexOf(":");
  return humanize(i >= 0 ? key.slice(i + 1) : key) || "a locked feature";
}

/**
 * Where "Open staff settings" lands in the My Staff editor (Roles & Permissions): the permission card to scroll to -
 * a module id, "calling" for call recordings - or null for the role picker (admin-only things: make them an admin).
 */
export function staffFocusTarget(key, modules = []) {
  const target = grantTarget(key, modules);
  if (target) return target.moduleId;
  if (String(key || "").trim() === "recordings") return "calling";
  return null;
}

/** Two-letter avatar initials from a name or email. */
export function initialsOf(nameOrEmail = "") {
  const base = String(nameOrEmail || "").split("@")[0].trim();
  if (!base) return "?";
  const parts = base.split(/[\s._-]+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p[0]).join("").toUpperCase() || "?";
}
