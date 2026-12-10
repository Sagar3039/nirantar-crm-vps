/**
 * Contacts > Smart Lists > Settings (GoHighLevel "Smart lists settings"): which list Contacts opens on, how rows look.
 * Kept per person and sub-account on this device. Pure apart from the storage passed in.
 */
export const ROW_STYLES = ["basic", "striped"];
export const ROW_HEIGHTS = ["compact", "comfortable", "spacious"];
export const DEFAULT_LIST_PREFS = Object.freeze({ open: "chosen", rowStyle: "basic", rowHeight: "comfortable" });
export const ROW_HEIGHT_CLASS = { compact: "h-8", comfortable: "h-11", spacious: "h-14" };

export const listPrefsKey = (uid, accountId) => `contacts.listPrefs.${uid || "anon"}.${accountId || ""}`;
export const lastListKey = (uid, accountId) => `contacts.lastList.${uid || "anon"}.${accountId || ""}`;

/** Saved value (JSON text or object) -> valid preferences; anything unknown is the default. */
export function normalizeListPrefs(saved) {
  let v = saved;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
  return {
    open: v?.open === "last" ? "last" : "chosen",
    rowStyle: ROW_STYLES.includes(v?.rowStyle) ? v.rowStyle : DEFAULT_LIST_PREFS.rowStyle,
    rowHeight: ROW_HEIGHTS.includes(v?.rowHeight) ? v.rowHeight : DEFAULT_LIST_PREFS.rowHeight,
  };
}

/** Saved lists in the order people dragged them to (`position`); lists never moved keep their order, after the moved ones. */
export function sortByPosition(lists = []) {
  const pos = (l) => (Number.isFinite(l?.position) ? l.position : Infinity);
  return lists.map((l, i) => [l, i]).sort((a, b) => (pos(a[0]) === pos(b[0]) ? a[1] - b[1] : pos(a[0]) - pos(b[0]))).map(([l]) => l);
}

/** `id` takes the place of `ontoId`. -> a new array. */
export function moveList(lists, id, ontoId) {
  const out = [...lists];
  const from = out.findIndex((l) => l.id === id);
  const to = out.findIndex((l) => l.id === ontoId);
  if (from < 0 || to < 0 || from === to) return out;
  out.splice(to, 0, out.splice(from, 1)[0]);
  return out;
}

const CONTACT_TABS = ["Contacts", "Smart Lists", "Duplicates", "Bulk Actions", "Custom Fields", "Tasks", "Companies", "Recycle Bin"];
/** `?tab=` of the Contacts page in any spelling ("tasks", "bulk-actions", "Bulk Actions") -> the tab, or null. */
export function contactTabFromParam(value) {
  const key = String(value || "").trim().toLowerCase().replace(/[\s_+-]+/g, " ");
  if (key === "business") return "Companies";
  return CONTACT_TABS.find((tab) => tab.toLowerCase() === key) || null;
}
