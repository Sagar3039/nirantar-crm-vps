/**
 * The composer spell checker's pure parts (server: server/src/aiAssist/spellcheck.js; hook: useAiSpellcheck).
 * A message is checked in paragraphs (its lines, long lines cut at sentence ends), so editing one line re-checks that
 * line only; each paragraph's answer is kept by its text.
 *   splitChunks(text)            -> [{ start, text }]
 *   nextBatch(chunks, known)     -> the paragraph texts to send next (new ones, within the server's limits)
 *   placeIssues(chunks, results) -> issues with offsets in the whole text, sorted
 *   applySuggestion(text, issue, suggestion) -> { text, caret } | null when the text there changed
 *   applyAll(text, issues)       -> { text, count }
 */
export const MAX_REQUEST_CHARS = 2000;
export const MAX_REQUEST_CHUNKS = 12;
export const MAX_CHUNK = 600;
export const DEBOUNCE_MS = 800;

/** Cut a long line at sentence ends (else at a space) into pieces of at most `max` characters. */
function cutLine(line, start, max) {
  const out = [];
  let at = 0;
  while (line.length - at > max) {
    const window = line.slice(at, at + max);
    let cut = -1;
    const re = /[.!?¡¿…]["')\]]*\s+/g;
    let m;
    while ((m = re.exec(window))) cut = m.index + m[0].length;
    if (cut <= 0) cut = window.lastIndexOf(" ") + 1;
    if (cut <= 0) cut = max;
    out.push({ start: start + at, text: line.slice(at, at + cut) });
    at += cut;
  }
  if (at < line.length) out.push({ start: start + at, text: line.slice(at) });
  return out;
}

export function splitChunks(text, max = MAX_CHUNK) {
  const s = String(text ?? "");
  const out = [];
  let start = 0;
  for (const line of s.split("\n")) {
    if (line.trim()) out.push(...cutLine(line, start, max));
    start += line.length + 1;
  }
  return out;
}

/** Paragraphs not yet checked and not being checked, as many as one request takes. */
export function nextBatch(chunks, known, pending = new Set()) {
  const batch = [];
  let chars = 0;
  for (const c of chunks) {
    if (known.has(c.text) || pending.has(c.text) || batch.includes(c.text)) continue;
    if (batch.length >= MAX_REQUEST_CHUNKS || chars + c.text.length > MAX_REQUEST_CHARS) break;
    batch.push(c.text);
    chars += c.text.length;
  }
  return batch;
}

const issueKey = (i) => `${i.kind}\u0000${String(i.text).toLocaleLowerCase()}`;
export const ignoreKey = issueKey;

/**
 * Issues in the whole text: each paragraph's issues moved by its start. `skip` (keys from ignoreKey) and `words`
 * (dictionary words added in this visit, lower case) are left out.
 */
export function placeIssues(chunks, known, { skip = new Set(), words = new Set() } = {}) {
  const out = [];
  for (const c of chunks) {
    const issues = known.get(c.text);
    if (!issues) continue;
    for (const i of issues) {
      if (skip.has(issueKey(i))) continue;
      if (i.kind === "spelling" && words.has(String(i.text).toLocaleLowerCase())) continue;
      out.push({ ...i, offset: c.start + i.offset, id: `${c.start + i.offset}:${i.length}:${i.text}` });
    }
  }
  return out.sort((a, b) => a.offset - b.offset);
}

/** Does the text still say what the issue was about, at the same place? */
export const stillThere = (text, issue) => String(text).slice(issue.offset, issue.offset + issue.length) === issue.text;

export function applySuggestion(text, issue, suggestion) {
  if (!stillThere(text, issue)) return null;
  const s = String(suggestion ?? "");
  return { text: text.slice(0, issue.offset) + s + text.slice(issue.offset + issue.length), caret: issue.offset + s.length };
}

/** Every issue with a suggestion gets its first suggestion (from the end, so earlier offsets stay right). */
export function applyAll(text, issues) {
  let out = String(text);
  let count = 0;
  for (const i of [...issues].sort((a, b) => b.offset - a.offset)) {
    if (!i.suggestions?.length) continue;
    const r = applySuggestion(out, i, i.suggestions[0]);
    if (r) { out = r.text; count += 1; }
  }
  return { text: out, count };
}

/** Which issue is under the caret (a click on an underlined word puts the caret inside it). */
export const issueAt = (issues, pos) => issues.find((i) => pos >= i.offset && pos <= i.offset + i.length) || null;

/** The text split around the issues, for the underline layer: [{ text, issue? }]. */
export function segments(text, issues) {
  const s = String(text);
  const out = [];
  let at = 0;
  for (const i of issues) {
    if (i.offset < at || !stillThere(s, i)) continue;
    if (i.offset > at) out.push({ text: s.slice(at, i.offset) });
    out.push({ text: s.slice(i.offset, i.offset + i.length), issue: i });
    at = i.offset + i.length;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

/** Errors after which the composer goes back to the browser's spell check for this visit (AI off, no wallet, ...). */
export const disablesSpellcheck = (status) => [401, 402, 403, 404, 409, 503].includes(Number(status));

/** The per-person setting (profile field ai_spellcheck; on unless switched off). */
export const spellcheckWanted = (user) => user?.ai_spellcheck !== false;
