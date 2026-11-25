/** Pure helpers of accountStats.js / scopedContacts.js (no React, no Firebase, unit-tested). */

export const STATUS_KEYS = ["lead", "prospect", "customer", "churned", "unqualified"];

const DAY = 86400000;
const capitalise = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** The spellings a status is stored in (statuses are compared whatever their case). */
export const statusForms = (status) => [...new Set([status, capitalise(status), String(status).toUpperCase()])];

/** The status chart: whatever is not one of the other statuses counts as a lead (as when the list is in the browser). */
export function statusCountsFrom(total, others = {}) {
  const out = Object.fromEntries(STATUS_KEYS.map((k) => [k, Number(others[k]) || 0]));
  const rest = STATUS_KEYS.filter((k) => k !== "lead").reduce((n, k) => n + out[k], 0);
  out.lead = Math.max(0, (Number(total) || 0) - rest);
  return out;
}

/** The status chart from a list of contacts. */
export function statusCountsOf(contacts = []) {
  const out = Object.fromEntries(STATUS_KEYS.map((k) => [k, 0]));
  for (const c of contacts) {
    const st = String(c?.status || "lead").toLowerCase();
    out[st === "lead" || out[st] === undefined ? "lead" : st] += 1;
  }
  return out;
}

export const createdWindow = (from, to) => ({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });

/** The two back-to-back windows of reportData.periodTotals: (now - days, now] and the `days` before it. */
export function periodWindows(days = 30, now = new Date()) {
  const end = now.getTime();
  const mid = end - days * DAY;
  return { current: { from: mid, to: end }, previous: { from: mid - days * DAY, to: mid } };
}

/** The forms of a phone a duplicate may be stored in: as typed, and its last 10 digits (a country code may be missing). */
export function duplicatePhoneForms(phone) {
  const typed = String(phone || "").trim();
  if (!typed) return [];
  const digits = typed.replace(/\D/g, "");
  return [...new Set([typed, ...(digits.length > 10 ? [digits.slice(-10)] : [])])];
}

/**
 * The contact before / after `id`: from the list order the person came from (`ids`), or null when the contact is not in
 * that list (then the caller looks its neighbours up by date).
 */
export function neighboursInList(ids, id) {
  const at = Array.isArray(ids) ? ids.indexOf(id) : -1;
  if (at < 0) return null;
  return { prevId: at > 0 ? ids[at - 1] : null, nextId: at < ids.length - 1 ? ids[at + 1] : null };
}

/**
 * The size of a contact list for people: "78,883", or "2,000+" when the list is cut off and could not be counted
 * (contactsData.loadAccountContacts then reports the part it has as the total).
 */
export function totalLabel({ total, complete, contacts } = {}) {
  const have = contacts?.length || 0;
  if (complete) return (Number(total) || have).toLocaleString();
  if (total === null || total === undefined) return `${have.toLocaleString()}+`;
  return Number(total) > have ? Number(total).toLocaleString() : `${Math.max(have, 2000).toLocaleString()}+`;
}

/** Tags of a list of contacts, whatever their case: Map(lower-case tag -> { name, count, earliestDate, latestDate }). */
export function tagsOfContacts(contacts = []) {
  const out = new Map();
  for (const c of contacts) {
    const created = c?.created_date || c?.created_at;
    const updated = c?.updated_date || c?.updated_at || created;
    for (const raw of Array.isArray(c?.tags) ? c.tags : []) {
      const name = typeof raw === "string" ? raw.trim() : "";
      if (!name) continue;
      const cur = out.get(name.toLowerCase());
      if (!cur) {
        out.set(name.toLowerCase(), { name, count: 1, earliestDate: created, latestDate: updated });
        continue;
      }
      cur.count += 1;
      if (created && (!cur.earliestDate || new Date(created) < new Date(cur.earliestDate))) cur.earliestDate = created;
      if (updated && (!cur.latestDate || new Date(updated) > new Date(cur.latestDate))) cur.latestDate = updated;
    }
  }
  return out;
}

/** A contact's tags with `oldTag` renamed to `newTag` (or removed when there is none), or null when it doesn't have it. */
export function retagged(tags, oldTag, newTag = null) {
  const list = Array.isArray(tags) ? tags : [];
  const old = String(oldTag || "").toLowerCase();
  const isOld = (t) => String(t).toLowerCase() === old;
  if (!list.some(isOld)) return null;
  return newTag ? list.map((t) => (isOld(t) ? newTag : t)) : list.filter((t) => !isOld(t));
}

/** Splits `list` in parts of `size`. */
export function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Runs `job` over the items, at most `size` at a time, in order. */
export async function inBatches(items, size, job) {
  const out = [];
  for (const part of chunk(items, size)) out.push(...(await Promise.all(part.map(job))));
  return out;
}
