/**
 * Contacts (and task activities) across every sub-account a person can reach (agency pages: Contacts, the top-bar search,
 * Tasks), however many there are. The single sub-account versions are contactsData.js / accountStats.js; same rule, nothing
 * here reads a whole collection.
 *
 * Sub-accounts on the VPS: the Firestore queries (tenantScope) leave them out and their half comes from the VPS API, one
 * sub-account at a time through the same single sub-account helpers (contactsData.js / accountStats.js, which are
 * paged and bounded: FranNest's 79k contacts are never loaded), merged newest first (src/lib/agencyScopeModel.js).
 */
import { collection, query, where, limit, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { SMALL_ACCOUNT_MAX, LARGE_PREVIEW, contactsPage, dialCodes, latestActivities, loadAccountContacts, searchContacts } from "@/lib/contactsData";
import { accountOnVps } from "@/lib/vpsRecords";
import { TASKS_MAX, loadTasks } from "@/lib/accountStats";
import { countScoped, listScopedUpTo, newestScoped, scopeAccounts, scopeConditions } from "@/lib/tenantScope";
import { combineLoads, mergeNewest } from "@/lib/agencyScopeModel";
import { searchSpecs } from "@/lib/contactListQuery";
import { contactMatches, phoneLookupVariants, rankContacts } from "@/components/pipeline/modal/opportunityForm";

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/** fn(id) for every VPS sub-account in scope; a failed one is left out (warned), never hides the others. */
async function eachVps(ids, what, fn) {
  return Promise.all((ids || []).map((id) => Promise.resolve().then(() => fn(id)).catch((err) => {
    console.warn(`${what} of ${id} could not be read:`, err?.code || err?.message);
    return null;
  })));
}

/** The Firestore half of loadScopedContacts (sub-accounts on the VPS left out by tenantScope). */
async function firestoreContacts({ max, preview, accountId }) {
  const total = await countScoped("Contact", [], { accountId }).catch((err) => {
    console.warn("Contacts could not be counted:", err?.code || err?.message);
    return null;
  });
  if (total !== null && total <= max) {
    const contacts = await listScopedUpTo("Contact", max + 1, [], { accountId });
    if (contacts.length <= max) return { contacts, total: contacts.length, complete: true };
  }
  const contacts = await newestScoped("Contact", preview, [], { accountId });
  return { contacts, total, complete: false };
}

/**
 * Every contact in reach while there are at most `max`, else the newest `preview`. -> { contacts, total, complete };
 * total is null when the contacts could not be counted.
 */
export async function loadScopedContacts({ max = SMALL_ACCOUNT_MAX, preview = LARGE_PREVIEW, accountId = null } = {}) {
  // one sub-account on the VPS: its contacts API (contactsData.js), never Firestore
  if (accountId && accountOnVps(accountId)) return loadAccountContacts(accountId, { max, preview });
  const { firestore, vps } = await scopeAccounts(accountId);
  const [fs, onVps] = await Promise.all([
    firestore === null || firestore.length ? firestoreContacts({ max, preview, accountId }) : { contacts: [], total: 0, complete: true },
    eachVps(vps, "Contacts", (id) => loadAccountContacts(id, { max, preview })),
  ]);
  if (!onVps.length) return fs;
  return combineLoads([fs, ...onVps.map((r) => r || { contacts: [], total: null, complete: false })], { key: "contacts", max, preview });
}

/** Task activities in reach: all of them while there are at most `max`, else the newest. -> { tasks, total, complete } */
export async function loadScopedTasks({ max = TASKS_MAX } = {}) {
  const { firestore, vps } = await scopeAccounts();
  const firestoreTasks = async () => {
    if (firestore !== null && !firestore.length) return { tasks: [], total: 0, complete: true };
    const isTask = [where("type", "==", "task")];
    const total = await countScoped("Activity", isTask).catch(() => null);
    if (total === null || total <= max) {
      const tasks = await listScopedUpTo("Activity", max + 1, isTask);
      if (tasks.length <= max) return { tasks, total: tasks.length, complete: true };
    }
    return { tasks: await newestScoped("Activity", max, isTask), total, complete: false };
  };
  const [fs, onVps] = await Promise.all([firestoreTasks(), eachVps(vps, "Tasks", (id) => loadTasks(id, { max }))]);
  if (!onVps.length) return fs;
  return combineLoads([fs, ...onVps.map((r) => r || { tasks: [], total: null, complete: false })], { key: "tasks", max, preview: max });
}

/** At most `max` contacts of a VPS sub-account, newest first, optionally of one status / tag (cursor pages of 200). */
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

/**
 * The newest `max` contacts in reach (or of `accountId`), optionally of one status or carrying one tag: Firestore and
 * every VPS sub-account, merged newest first.
 */
export async function newestScopedContacts(max, { status = null, tag = null, accountId = null } = {}) {
  const { firestore, vps } = await scopeAccounts(accountId);
  const conds = tag ? [where("tags", "array-contains", tag)] : status ? [where("status", "==", status)] : [];
  const [fs, onVps] = await Promise.all([
    firestore === null || firestore.length ? newestScoped("Contact", max, conds, { accountId }) : [],
    eachVps(vps, "Contacts", (id) => vpsNewestContacts(id, max, { status, tag })),
  ]);
  return mergeNewest([fs, ...onVps], max);
}

/** The newest `max` activities in reach (every type): Firestore and every VPS sub-account, merged newest first. */
export async function newestScopedActivities(max) {
  const { firestore, vps } = await scopeAccounts();
  const [fs, onVps] = await Promise.all([
    firestore === null || firestore.length ? newestScoped("Activity", max).catch(() => []) : [],
    eachVps(vps, "Activities", (id) => latestActivities(id, { max })),
  ]);
  return mergeNewest([fs, ...onVps], max);
}

/** Contacts in reach whose name, email, phone or company starts with `term`, best matches first. */
export async function searchScopedContacts(term, { max = 20, accountId = null } = {}) {
  const t = String(term || "").trim();
  if (!t) return [];
  if (accountId && accountOnVps(accountId)) return searchContacts(accountId, t, { max });
  const { vps } = await scopeAccounts(accountId);
  const vpsFound = eachVps(vps, "Contact search", (id) => searchContacts(id, t, { max }));
  const scopes = await scopeConditions(accountId);
  const specs = searchSpecs(t, (phone) => phoneLookupVariants(phone, dialCodes()));
  const found = new Map();
  await Promise.all(scopes.flatMap((scope) => specs.map(async ([field, v]) => {
    try {
      const q = query(collection(db, "Contact"), ...scope, where(field, ">=", v), where(field, "<=", `${v}`), limit(Math.max(max, 10)));
      docsOf(await getDocs(q)).forEach((c) => found.set(c.id, c));
    } catch (err) {
      console.warn("Contact search:", field, err?.code || err?.message);
    }
  })));
  const low = t.toLowerCase();
  const matches = [...found.values()].filter((c) => contactMatches(c, t) || String(c.company || "").toLowerCase().startsWith(low));
  const onVps = (await vpsFound).flat().filter(Boolean);
  return rankContacts([...matches, ...onVps], t).slice(0, max);
}
