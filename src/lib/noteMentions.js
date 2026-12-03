/**
 * @mentions in internal comments, like GoHighLevel ("@" in an internal comment tags a teammate, who gets a
 * notification; the inbox filter "Mention" lists them) - pure, unit-tested in tests/conversation-parity.test.js.
 *
 * The composer shows the team when the word being typed starts with "@" (mentionQuery), picking one writes
 * "@First Last " (insertMention), and on send the note carries the uids whose "@Name" is in the text (mentionedUids).
 * The server keeps only people who can use the sub-account and rings their bell (server/src/conversations/routes.js).
 */
export const memberName = (m) => String(m?.name || m?.display_name || m?.full_name || m?.email || "").trim();
const memberId = (m) => m?.uid || m?.id || "";

/** The "@partial" right before the caret -> { query, start } (start = index of "@"), else null. */
export function mentionQuery(text, caret = String(text || "").length) {
  const before = String(text || "").slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!m) return null;
  return { query: m[2], start: before.length - m[2].length - 1 };
}

/** Team members whose name or email starts a word with `query` (case-insensitive), at most `max`. */
export function mentionSuggestions(members = [], query = "", max = 6) {
  const q = String(query || "").toLowerCase();
  const seen = new Set();
  return members.filter((m) => {
    const id = memberId(m);
    const name = memberName(m);
    if (!id || !name || seen.has(id)) return false;
    seen.add(id);
    if (!q) return true;
    return name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || String(m.email || "").toLowerCase().startsWith(q);
  }).slice(0, max);
}

/** Replaces "@partial" (from `start` to the caret) with "@Full Name ". -> { text, caret } */
export function insertMention(text, start, caret, member) {
  const t = String(text || "");
  const insert = `@${memberName(member)} `;
  return { text: t.slice(0, start) + insert + t.slice(caret), caret: start + insert.length };
}

/** The uids mentioned in a note: every member whose "@Name" appears, not followed by more letters. */
export function mentionedUids(text, members = []) {
  const t = String(text || "").toLowerCase();
  const out = [];
  for (const m of members) {
    const id = memberId(m);
    const name = memberName(m).toLowerCase();
    if (!id || !name || out.includes(id)) continue;
    let i = t.indexOf(`@${name}`);
    while (i !== -1) {
      const next = t.charAt(i + name.length + 1);
      const startsWord = i === 0 || /\s/.test(t.charAt(i - 1));
      if (!/[\p{L}\p{N}_]/u.test(next) && startsWord) { out.push(id); break; }
      i = t.indexOf(`@${name}`, i + 1);
    }
  }
  return out;
}
