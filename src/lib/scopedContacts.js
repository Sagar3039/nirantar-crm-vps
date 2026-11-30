/**
 * Contacts (and task activities) across every sub-account a person can reach (agency pages: Contacts, the top-bar search,
 * Tasks), however many there are. The single sub-account versions are contactsData.js / accountStats.js; same rule, nothing
 * here reads a whole collection.
 */
import { collection, query, where, limit, getDocs } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { SMALL_ACCOUNT_MAX, LARGE_PREVIEW, dialCodes, loadAccountContacts, searchContacts } from "@/lib/contactsData";
import { accountOnVps } from "@/lib/vpsRecords";
import { TASKS_MAX } from "@/lib/accountStats";
import { countScoped, listScopedUpTo, newestScoped, scopeConditions } from "@/lib/tenantScope";
import { searchSpecs } from "@/lib/contactListQuery";
import { contactMatches, phoneLookupVariants, rankContacts } from "@/components/pipeline/modal/opportunityForm";

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/**
 * Every contact in reach while there are at most `max`, else the newest `preview`. -> { contacts, total, complete };
 * total is null when the contacts could not be counted.
 */
export async function loadScopedContacts({ max = SMALL_ACCOUNT_MAX, preview = LARGE_PREVIEW, accountId = null } = {}) {
  // one sub-account on the VPS: its contacts API (contactsData.js), never Firestore
  if (accountId && accountOnVps(accountId)) return loadAccountContacts(accountId, { max, preview });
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

/** Task activities in reach: all of them while there are at most `max`, else the newest. -> { tasks, total, complete } */
export async function loadScopedTasks({ max = TASKS_MAX } = {}) {
  const isTask = [where("type", "==", "task")];
  const total = await countScoped("Activity", isTask).catch(() => null);
  if (total === null || total <= max) {
    const tasks = await listScopedUpTo("Activity", max + 1, isTask);
    if (tasks.length <= max) return { tasks, total: tasks.length, complete: true };
  }
  return { tasks: await newestScoped("Activity", max, isTask), total, complete: false };
}

/** Contacts in reach whose name, email, phone or company starts with `term`, best matches first. */
export async function searchScopedContacts(term, { max = 20, accountId = null } = {}) {
  const t = String(term || "").trim();
  if (!t) return [];
  if (accountId && accountOnVps(accountId)) return searchContacts(accountId, t, { max });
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
  return rankContacts(matches, t).slice(0, max);
}
