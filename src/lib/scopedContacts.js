/**
 * Contacts (and task activities) across every sub-account a person can reach (agency pages: Contacts, the top-bar search,
 * Tasks), however many there are. The single sub-account versions are contactsData.js / accountStats.js; same rule, nothing
 * here reads a whole collection.
 *
 * Firebase-zero: every sub-account is on the VPS. Each sub-account in reach (tenantScope.scopeAccounts) is read through
 * the same single sub-account helpers (contactsData.js / accountStats.js, which are paged and bounded: FranNest's 79k
 * contacts are never loaded), merged newest first (src/lib/agencyScopeModel.js).
 */
import { SMALL_ACCOUNT_MAX, LARGE_PREVIEW, contactsPage, latestActivities, loadAccountContacts, searchContacts } from "@/lib/contactsData";
import { TASKS_MAX, loadTasks } from "@/lib/accountStats";
import { scopeAccounts } from "@/lib/tenantScope";
import { combineLoads, mergeNewest } from "@/lib/agencyScopeModel";
import { rankContacts } from "@/components/pipeline/modal/opportunityForm";

/** fn(id) for every sub-account in scope; a failed one is left out (warned), never hides the others. */
async function eachVps(ids, what, fn) {
  return Promise.all((ids || []).map((id) => Promise.resolve().then(() => fn(id)).catch((err) => {
    console.warn(`${what} of ${id} could not be read:`, err?.code || err?.message);
    return null;
  })));
}

/**
 * Every contact in reach while there are at most `max`, else the newest `preview`. -> { contacts, total, complete };
 * total is null when the contacts could not be counted.
 */
export async function loadScopedContacts({ max = SMALL_ACCOUNT_MAX, preview = LARGE_PREVIEW, accountId = null } = {}) {
  if (accountId) return loadAccountContacts(accountId, { max, preview });
  const { vps } = await scopeAccounts(accountId);
  const parts = await eachVps(vps, "Contacts", (id) => loadAccountContacts(id, { max, preview }));
  if (!parts.length) return { contacts: [], total: 0, complete: true };
  return combineLoads(parts.map((r) => r || { contacts: [], total: null, complete: false }), { key: "contacts", max, preview });
}

/** Task activities in reach: all of them while there are at most `max`, else the newest. -> { tasks, total, complete } */
export async function loadScopedTasks({ max = TASKS_MAX } = {}) {
  const { vps } = await scopeAccounts();
  const parts = await eachVps(vps, "Tasks", (id) => loadTasks(id, { max }));
  if (!parts.length) return { tasks: [], total: 0, complete: true };
  return combineLoads(parts.map((r) => r || { tasks: [], total: null, complete: false }), { key: "tasks", max, preview: max });
}

/** At most `max` contacts of a sub-account, newest first, optionally of one status / tag (cursor pages of 200). */
async function vpsNewestContacts(accountId, max, { status = null, tag = null } = {}) {
  const out = [];
  let after = null;
  while (out.length < max) {
    const page = await contactsPage(accountId, { status: status || undefined, tags: tag ? [tag] : undefined, pageSize: Math.min(200, max - out.length), after });
    out.push(...page.contacts);
    if (!page.hasMore || !page.cursor) break;
    after = page.cursor;
  }
  return out;
}

/** The newest `max` contacts in reach (or of `accountId`), optionally of one status or carrying one tag, newest first. */
export async function newestScopedContacts(max, { status = null, tag = null, accountId = null } = {}) {
  const { vps } = await scopeAccounts(accountId);
  const parts = await eachVps(vps, "Contacts", (id) => vpsNewestContacts(id, max, { status, tag }));
  return mergeNewest(parts, max);
}

/** The newest `max` activities in reach (every type), newest first. */
export async function newestScopedActivities(max) {
  const { vps } = await scopeAccounts();
  const parts = await eachVps(vps, "Activities", (id) => latestActivities(id, { max }));
  return mergeNewest(parts, max);
}

/** Contacts in reach whose name, email, phone or company starts with `term`, best matches first. */
export async function searchScopedContacts(term, { max = 20, accountId = null } = {}) {
  const t = String(term || "").trim();
  if (!t) return [];
  if (accountId) return searchContacts(accountId, t, { max });
  const { vps } = await scopeAccounts(accountId);
  const found = (await eachVps(vps, "Contact search", (id) => searchContacts(id, t, { max }))).flat().filter(Boolean);
  return rankContacts(found, t).slice(0, max);
}
