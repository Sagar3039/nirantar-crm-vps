/**
 * Which page a path of the CRM opens, and what its loading placeholder looks like (components/skeleton/PageSkeleton.jsx).
 *
 * pageKey: the same for two paths that the same page shows (a tab, a chosen record inside a page): the page stays as it
 * is. Different keys mean a different page: its placeholder shows at once while the page loads.
 */

const SHAPES = {
  // agency and sub-account pages, by the word in their address
  launchpad: "list", dashboard: "dashboard", reports: "dashboard", reporting: "dashboard", reputation: "dashboard",
  conversations: "inbox", calendars: "calendar",
  contacts: "table", recordings: "table", automation: "table", automations: "table", documents: "table", payments: "table",
  marketing: "table", campaigns: "table", "power-dialer": "table", "sub-accounts": "table", affiliate: "table",
  opportunities: "board", pipelines: "board",
  sites: "cards", memberships: "cards", "media-storage": "cards", "app-marketplace": "cards", "ai-agents": "cards",
  templates: "cards", snapshots: "cards", "add-ons": "cards", reselling: "cards",
  notifications: "list", support: "list", suggestions: "list", ideas: "list", "mobile-app": "list",
  settings: "form", "settings-account": "form",
};
const PLATFORM_SHAPES = { dashboard: "dashboard", agencies: "table", "sub-accounts": "table", users: "table", "support-desk": "inbox", suggestions: "list", support: "list", settings: "form" };
/** A record opened on a page of its own: /account/x/contacts/123. */
const DETAIL = { contacts: "detail", automation: "editor", documents: "editor", payments: "editor", "sub-accounts": "form" };

function read(pathname) {
  const parts = String(pathname || "").split("/").filter(Boolean);
  if (parts[0] === "platform") return { tier: "platform", page: parts[1] || "dashboard", rest: parts.slice(2) };
  if (parts[0] === "account") return { tier: "account", page: parts[2] || "", rest: parts.slice(3) };
  return { tier: "agency", page: parts[0] || "", rest: parts.slice(1) };
}

/** Is this path a record (or an editor) on a page of its own, rather than another view of the same page? */
function isDetail({ tier, page, rest }) {
  if (tier === "platform" || !rest.length || !DETAIL[page]) return false;
  if (page === "contacts" && rest[0] === "import") return false;
  if (page === "documents" && rest[0] === "templates") return rest.length > 1;
  if (page === "sub-accounts") return rest[1] === "config";
  return true;
}

export function pageKey(pathname) {
  const p = read(pathname);
  if (p.page === "contacts" && p.rest[0] === "import") return `${p.tier}/contacts/import`;
  return `${p.tier}/${p.page}${isDetail(p) ? "/:id" : ""}`;
}

export function pageShape(pathname) {
  const p = read(pathname);
  if (p.tier === "platform") return PLATFORM_SHAPES[p.page] || "table";
  if (p.page === "contacts" && p.rest[0] === "import") return "form";
  if (isDetail(p)) return DETAIL[p.page];
  return SHAPES[p.page] || "cards";
}

/** "account", "agency" or "platform": the CRM with its sidebar. Anything else (sign-in, public pages) is null. */
export function shellFor(pathname) {
  const first = String(pathname || "").split("/").filter(Boolean)[0] || "";
  if (first === "platform" || first === "account") return first;
  return SHAPES[first] || first === "custom" ? "agency" : null;
}
