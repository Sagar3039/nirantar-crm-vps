/**
 * Where the sub-account switcher goes: the same section in the other sub-account.
 *   /account/A/contacts                    -> /account/B/contacts
 *   /account/A/settings-account?tab=phone  -> /account/B/settings-account?tab=phone
 *   /account/A/contacts/<contactId>        -> /account/B/contacts          (a record of A does not exist in B)
 *   /account/A/automation/<workflowId>     -> /account/B/automation
 *   /account/A/documents/templates/<id>    -> /account/B/documents/templates
 * Falls back to B's dashboard when the section is unknown, belongs to A only (a custom menu link), or B cannot open
 * it (`canOpen(section)` false: module off, or no permission there). From outside a sub-account (agency views,
 * /dashboard, /contacts, ...) it is B's dashboard, as before. Only view-state query keys travel (tab, view, ...);
 * record ids in the query (?contact=..., ?conversation=...) are dropped.
 *
 * Pure (no React / router): importable from Node tests.
 */

/**
 * Section -> the sub-paths that are pages of the section itself (kept as they are). Any other deeper path is a record
 * (a contact, a workflow, a document...) and is cut back to the section's list. `null`: nothing below the section is
 * kept.
 */
const SECTIONS = {
  launchpad: null,
  dashboard: null,
  conversations: null,
  calendars: null,
  contacts: ["import"],
  opportunities: null,
  payments: null,
  documents: ["templates"],
  "ai-agents": null,
  marketing: null,
  automation: null,
  sites: null,
  reputation: null,
  reporting: null,
  "settings-account": null,
  "phone-system": null,
  "power-dialer": null,
  recordings: null,
  memberships: null,
  "media-storage": null,
  "app-marketplace": null,
  "mobile-app": null,
  notifications: null,
  suggestions: null,
  support: null,
};

/** Query keys that describe the view (which tab, which mode), not a record of the account being left. */
const VIEW_QUERY_KEYS = ["tab", "view", "v", "range", "section", "mode", "sub"];

export const FALLBACK_SECTION = "dashboard";

/** "/account/A/contacts/c1" -> { accountId: "A", section: "contacts", rest: ["c1"] }, or null outside a sub-account. */
export function parseAccountPath(pathname) {
  const parts = String(pathname || "").split("?")[0].split("/").filter(Boolean).map((p) => {
    try { return decodeURIComponent(p); } catch { return p; }
  });
  if (parts[0] !== "account" || !parts[1]) return null;
  return { accountId: parts[1], section: parts[2] || "", rest: parts.slice(3) };
}

/** The section path to open in another sub-account ("contacts", "documents/templates"), or null when there is none. */
export function sectionPathFor(section, rest = []) {
  if (!Object.prototype.hasOwnProperty.call(SECTIONS, section)) return null;
  const keep = SECTIONS[section];
  // documents/templates/<templateId> -> documents/templates; contacts/<contactId> -> contacts
  if (keep && rest.length && keep.includes(rest[0])) return `${section}/${rest[0]}`;
  return section;
}

/** Only the view-state keys of a query string ("?tab=phone&contact=c1" -> "?tab=phone"); "" when none are left. */
export function viewQuery(search) {
  const params = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const out = new URLSearchParams();
  for (const k of VIEW_QUERY_KEYS) {
    const v = params.get(k);
    if (v !== null && v !== "") out.set(k, v);
  }
  const s = out.toString();
  return s ? `?${s}` : "";
}

/**
 * The href for switching to sub-account `toId` from `location` ({ pathname, search } or a path string).
 * opts.canOpen(section, { tab }) -> boolean: false sends the person to the target's dashboard;
 * opts.canOpenTab(tab) -> boolean: false drops ?tab= (the section opens on its first tab).
 */
export function switchSubAccountPath(location, toId, { canOpen = () => true, canOpenTab = () => true } = {}) {
  const target = encodeURIComponent(String(toId || ""));
  const home = `/account/${target}/${FALLBACK_SECTION}`;
  const pathname = typeof location === "string" ? location.split("?")[0] : location?.pathname;
  const search = typeof location === "string" ? (location.includes("?") ? location.slice(location.indexOf("?")) : "") : location?.search;
  const cur = parseAccountPath(pathname);
  if (!cur || !toId) return home; // agency / platform views: today's behaviour
  const path = sectionPathFor(cur.section, cur.rest);
  if (!path) return home;
  let query = viewQuery(search);
  const tab = new URLSearchParams(query.slice(1)).get("tab");
  if (!canOpen(cur.section, { tab })) return home;
  if (tab && !canOpenTab(tab)) {
    const q = new URLSearchParams(query.slice(1));
    q.delete("tab");
    query = q.toString() ? `?${q}` : "";
  }
  return `/account/${target}/${path}${query}`;
}
