/**
 * Contact views (GoHighLevel "Customize contact view"): up to 5 layouts of the contact page, each given to some
 * people. Kept on the sub-account as contact_settings.views; pure (tests/contact-view.test.js loads it in Node):
 *   { id, name, everyone, users: [uid], columns: 3 | 2, centre_style: "tabs" | "dropdown",
 *     sections: [{ id, visible }], centre: [{ id, visible }], rail: [{ id, visible }] }
 * columns 3: details | centre | side panel. columns 2: details | centre, the side panels are more centre tabs.
 * A person sees the first view with their name, else the first one for everyone, else the standard layout.
 * A folder or panel added to the app later shows, after the saved ones.
 */
export const MAX_VIEWS = 5;
export const CENTRE_IDS = Object.freeze(["Conversation", "Activity"]);
export const VIEW_RAIL_IDS = Object.freeze(["associations", "opportunities", "tasks", "notes", "appointments", "documents", "payments", "agent-logs"]);
export const LOCKED_CENTRE = "Conversation"; // replying to the person always stays possible

/** Section ids of the details pane, its own order: built-in sections then the custom-field folders. */
export const sectionIdOfFolder = (folder) => `folder-${folder?.id || "none"}`;

/** The saved entries that still exist (all of them when `known` is null), then every known id not saved. */
export function mergeEntries(saved, known, locked = null) {
  const out = [];
  const seen = new Set();
  for (const e of Array.isArray(saved) ? saved : []) {
    const id = typeof e?.id === "string" ? e.id : "";
    if (!id || seen.has(id) || (known && !known.includes(id))) continue;
    seen.add(id);
    out.push({ id, visible: id === locked || e.visible !== false });
  }
  for (const id of known || []) if (!seen.has(id)) out.push({ id, visible: true });
  return out;
}

export function normalizeView(v, sectionIds = null) {
  return {
    id: String(v?.id || ""),
    name: String(v?.name || "").slice(0, 60),
    everyone: v?.everyone === true,
    users: [...new Set((Array.isArray(v?.users) ? v.users : []).filter((u) => typeof u === "string" && u))],
    columns: v?.columns === 2 ? 2 : 3,
    centre_style: v?.centre_style === "dropdown" ? "dropdown" : "tabs",
    sections: mergeEntries(v?.sections, sectionIds),
    centre: mergeEntries(v?.centre, CENTRE_IDS, LOCKED_CENTRE),
    rail: mergeEntries(v?.rail, VIEW_RAIL_IDS),
  };
}

export const savedViews = (subAccount) => {
  const list = subAccount?.contact_settings?.views;
  return (Array.isArray(list) ? list : []).filter((v) => v && typeof v.id === "string" && v.id).slice(0, MAX_VIEWS);
};

/** The view this person gets, normalized, or null for the standard layout. */
export function viewFor(subAccount, uid) {
  const views = savedViews(subAccount);
  const v = (uid && views.find((x) => Array.isArray(x.users) && x.users.includes(uid))) || views.find((x) => x.everyone === true);
  return v ? normalizeView(v) : null;
}

const shownIds = (entries) => entries.filter((e) => e.visible).map((e) => e.id);

/** What the contact page shows: { columns, dropdown, centre: ids, rail: ids of the right rail, sections }. */
export function pageLayout(view) {
  const v = normalizeView(view || {});
  const centre = shownIds(v.centre);
  const rail = shownIds(v.rail);
  return v.columns === 2
    ? { columns: 2, dropdown: v.centre_style === "dropdown", centre: [...centre, ...rail], rail: [], sections: v.sections }
    : { columns: 3, dropdown: v.centre_style === "dropdown", centre, rail, sections: v.sections };
}

/** Items with an `id`, hidden ones dropped, in the view's order (unknown ones after, as they were). */
export function arrangeSections(items, entries) {
  if (!entries?.length) return items;
  const at = new Map(entries.map((e, i) => [e.id, { i, visible: e.visible }]));
  return items
    .map((item, i) => ({ item, hidden: at.get(item.id)?.visible === false, order: at.has(item.id) ? at.get(item.id).i : entries.length + i }))
    .filter((x) => !x.hidden)
    .sort((a, b) => a.order - b.order)
    .map((x) => x.item);
}

export function moveEntry(entries, id, ontoId) {
  const list = [...entries];
  const from = list.findIndex((e) => e.id === id);
  const to = list.findIndex((e) => e.id === ontoId);
  if (from < 0 || to < 0 || from === to) return list;
  list.splice(to, 0, list.splice(from, 1)[0]);
  return list;
}

/** Save one view into the list: a person, and "everyone", belong to one view only. -> the new list */
export function putView(views, view) {
  const v = normalizeView(view);
  const others = views.filter((x) => x.id !== v.id).map((x) => ({
    ...x,
    users: (x.users || []).filter((u) => !v.users.includes(u)),
    everyone: v.everyone ? false : x.everyone === true,
  }));
  const i = views.findIndex((x) => x.id === v.id);
  if (i < 0) return [...others, v].slice(0, MAX_VIEWS);
  others.splice(i, 0, v);
  return others;
}

/** Undo / redo of the editor. */
export const history = (present) => ({ past: [], present, future: [] });
export const change = (h, present) => ({ past: [...h.past, h.present].slice(-50), present, future: [] });
export const undo = (h) => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h);
export const redo = (h) => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h);
