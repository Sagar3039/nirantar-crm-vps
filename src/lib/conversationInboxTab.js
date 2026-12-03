/**
 * Which inbox tab the Conversations page opens on - pure (unit-tested in tests/conversation-inbox-ux.test.js).
 *
 * Like GoHighLevel: the inbox opens on Unread (the owner: "the page should default launch in the Unread section"),
 * the tabs are Unread, All, Recent, Starred (the order in GHL's Team inbox), and the tab picked last is kept for the rest of the browser session
 * (sessionStorage: a new tab / window of the browser starts on Unread again). A link may name the tab
 * (`?tab=recent|all|unread|starred`); a link to one conversation (`?contactId=`) without a tab opens All, so the
 * linked conversation is in the list even when it is read. Neither kind of link changes the remembered choice.
 */
export const INBOX_TABS = ["Unread", "All", "Recent", "Starred"];
export const DEFAULT_INBOX_TAB = "Unread";
export const INBOX_TAB_STORAGE_KEY = "inasuitcase_inbox_tab";

/** "recent", "Recents", "UNREAD" ... -> the tab id, or null. */
export function parseInboxTab(value) {
  const v = String(value || "").trim().toLowerCase().replace(/s$/, "");
  if (!v) return null;
  return INBOX_TABS.find((t) => t.toLowerCase().replace(/s$/, "") === v) || null;
}

/**
 * The tab to open on.
 * @param search   location.search of the page (`?tab=` / `?contactId=`)
 * @param stored   the tab remembered for this session (or null)
 * @returns {{ tab: string, fromLink: boolean }}
 */
export function initialInboxTab(search = "", stored = null) {
  const params = new URLSearchParams(search || "");
  const linked = parseInboxTab(params.get("tab"));
  if (linked) return { tab: linked, fromLink: true };
  if (params.get("contactId") || params.get("contact")) return { tab: "All", fromLink: true };
  return { tab: parseInboxTab(stored) || DEFAULT_INBOX_TAB, fromLink: false };
}

/** The tab remembered for this browser session (null when none, or storage is blocked). */
export function loadInboxTab(storage = globalThis.sessionStorage) {
  try {
    return parseInboxTab(storage?.getItem(INBOX_TAB_STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Remembers the tab the person picked, for the rest of the session. */
export function saveInboxTab(tab, storage = globalThis.sessionStorage) {
  const t = parseInboxTab(tab);
  if (!t) return;
  try {
    storage?.setItem(INBOX_TAB_STORAGE_KEY, t);
  } catch {
    /* private mode / blocked storage: the choice just is not remembered */
  }
}
