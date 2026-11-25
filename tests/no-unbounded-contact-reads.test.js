/**
 * No screen may read every Contact or every Activity of a sub-account: one had 78,883 contacts (and one "Contact created"
 * activity each) and froze the browser. This scans src/ for reads of those two collections and fails on any that is not
 *   - limited (limit(...) in the query),
 *   - counted (getCountFromServer / getAggregateFromServer: nothing is downloaded), or
 *   - about one record (a contact_id, deal_id, email, phone ... condition).
 * Use src/lib/contactsData.js, accountStats.js, scopedContacts.js or tenantScope's newestScoped / countScoped instead.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Files whose reads are bounded elsewhere (other owners). Take an entry out once its file has none left. */
const OWNED_ELSEWHERE = [];

/** The shared read helpers themselves: contactsData builds every query from contactsOf(accountId, ...conds). */
const HELPERS = new Set([
  'src/lib/contactsData.js',
  // Import duplicate check: looks up the file's own ids / emails / phones ('in', a few dozen values a query).
  'src/lib/backgroundImport.js',
  // Query builders: every caller in the file adds limit(...) (checked below: no caller without one).
  'src/components/conversations/useInboxMessages.js',
  'src/components/conversations/ManualActionsView.jsx',
]);

/** A condition on one of these makes the read about a given record, not about the whole sub-account. */
const KEYED = /["']?(contact_id|deal_id|appointment_id|campaign_id|email|phone|referred_by)["']?\s*[,:]/;
const LIMITED = /\blimit(ToLast)?\(/;

const READERS = new Set(['_getDocs', '_listDocs', 'listScoped', 'listScopedAsSnap', 'listWhere', 'listWhereIn', 'getAll']);
const WRITES = new Set(['attempt', '_addDoc', '_updateDoc', '_deleteDoc', '_getDoc', 'withActorStamp', 'stamped']);
const BOUNDED_READERS = new Set(['newestScoped', 'listScopedUpTo', 'countScoped', 'docsFor']); // docsFor: given contact ids
const COUNTERS = /(countOf|getCountFromServer|getAggregateFromServer|agg)\(\s*$/;

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? files(p) : /\.(jsx?|tsx?|mjs)$/.test(e.name) ? [p] : [];
});

/** Text from `open` (index of "(") to its matching ")". */
function balanced(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth += 1;
    else if (src[i] === ')' && (depth -= 1) === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

const withoutComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:"'`])\/\/[^\n]*/g, (m, a) => a + ' '.repeat(m.length - a.length));

/** Reads of Contact / Activity in `code` that could return a whole sub-account: [{ line, text, why }]. */
export function findUnboundedReads(code) {
  const src = withoutComments(code);
  const out = [];
  const lineAt = (i) => src.slice(0, i).split('\n').length;
  const report = (i, why) => out.push({ line: lineAt(i), text: src.slice(i, i + 90).split('\n')[0].trim(), why });

  // collection(db, "Contact"): inside addDoc( / doc( it is a write, inside query(...) look at the conditions, else it is
  // the whole collection.
  for (const m of src.matchAll(/collection\(\s*db\s*,\s*["'](Contact|Activity)["']\s*\)/g)) {
    const before = src.slice(Math.max(0, m.index - 60), m.index);
    if (/\b(addDoc|doc)\(\s*$/.test(before)) continue;
    const q = /\b(query|fsQuery)\(\s*$/.exec(before);
    if (!q) { report(m.index, 'the whole collection'); continue; }
    const start = m.index - (before.length - q.index);
    const text = balanced(src, src.indexOf('(', start));
    if (LIMITED.test(text) || KEYED.test(text) || COUNTERS.test(src.slice(Math.max(0, start - 40), start))) continue;
    report(m.index, 'a query without limit(...)');
  }

  // helper("Contact", ...): known writes and bounded readers pass, readers need a record condition, a query builder needs
  // limit(...) or a count around it. An unknown helper fails, so that a new one is looked at.
  for (const m of src.matchAll(/([A-Za-z_$][\w$]*)\(\s*["'](Contact|Activity)["']\s*(?=[,)])/g)) {
    const [, name] = m;
    if (WRITES.has(name) || BOUNDED_READERS.has(name)) continue;
    const text = balanced(src, m.index + name.length);
    if (READERS.has(name)) {
      if (!KEYED.test(text)) report(m.index, `${name} without a record condition`);
      continue;
    }
    if (['useState', 'setActiveTab', 'setRightPanel', 'openPanel', 'setInternalTab', 'setContextPanelTab', 'newPage', 'String'].includes(name)) continue; // a UI label
    if (LIMITED.test(text) || COUNTERS.test(src.slice(Math.max(0, m.index - 60), m.index))) continue;
    report(m.index, `${name}(...) is neither limited nor counted`);
  }
  return out;
}

describe('large sub-accounts: no unbounded Contact / Activity read in src/', () => {
  const all = files(path.join(root, 'src')).map((p) => path.relative(root, p).split(path.sep).join('/'));

  it('every read is limited, counted or about one record', () => {
    const bad = [];
    for (const f of all) {
      if (HELPERS.has(f) || OWNED_ELSEWHERE.some((re) => re.test(f))) continue;
      for (const r of findUnboundedReads(readFileSync(path.join(root, f), 'utf8'))) bad.push(`${f}:${r.line}  ${r.why}: ${r.text}`);
    }
    assert.deepEqual(bad, [], `Unbounded reads (use src/lib/contactsData.js / accountStats.js / scopedContacts.js):\n${bad.join('\n')}`);
  });

  it('contactsData reads lists only with limit(...), by id, or by given emails / phones', () => {
    const src = withoutComments(readFileSync(path.join(root, 'src/lib/contactsData.js'), 'utf8'));
    for (const m of src.matchAll(/getDocs\(/g)) {
      const text = balanced(src, m.index + 'getDocs'.length);
      assert.ok(LIMITED.test(text) || /documentId\(\)|where\(f, "in", v\)|prefix\(/.test(text), `unbounded: ${text.slice(0, 120)}`);
    }
    assert.match(src, /const prefix = [^\n]*limit\(max\)/);
  });

  it('listScoped cuts Contact / Activity off even when someone asks for all of them', () => {
    const src = readFileSync(path.join(root, 'src/lib/tenantScope.js'), 'utf8');
    assert.match(src, /HUGE_COLLECTIONS = new Set\(\["Contact", "Activity"\]\)/);
    assert.equal((src.match(/\.\.\.bounded\(coll\)/g) || []).length, 2);
  });
});

describe('the scan itself', () => {
  const count = (code) => findUnboundedReads(code).length;

  it('finds whole-account reads', () => {
    assert.equal(count('getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", id)))'), 1);
    assert.equal(count('getDocs(collection(db, "Activity"))'), 1);
    assert.equal(count('onSnapshot(query(\n  collection(db, "Activity"),\n  where("sub_account_id", "==", id),\n  where("type", "==", "call")\n), cb)'), 1);
    assert.equal(count('_getDocs("Contact", { sub_account_id: accountId })'), 1);
    assert.equal(count('listScoped("Contact")'), 1);
    assert.equal(count('_listDocs("Activity", "-created_date", 1000)'), 1);
    assert.equal(count('loadEverything("Contact", accountId)'), 1);
    assert.equal(count('getDocs(scoped("Contact", accountId, ...conds))'), 1);
  });

  it('accepts limited, counted and record reads, writes and labels', () => {
    assert.equal(count('getDocs(query(collection(db, "Contact"), where("sub_account_id", "==", id), limit(50)))'), 0);
    assert.equal(count('getDocs(query(collection(db, "Activity"), where("sub_account_id", "==", id), where("contact_id", "==", c)))'), 0);
    assert.equal(count('getCountFromServer(query(collection(db, "Contact"), where("sub_account_id", "==", id)))'), 0);
    assert.equal(count('countOf(scoped("Contact", accountId, ...conds))'), 0);
    assert.equal(count('_getDocs("Activity", { contact_id: contactId, sub_account_id: accountId })'), 0);
    assert.equal(count('addDoc(collection(db, "Activity"), data); const ref = doc(collection(db, "Contact"));'), 0);
    assert.equal(count('_addDoc("Contact", data); _updateDoc("Contact", id, patch); useState("Contact")'), 0);
    assert.equal(count('// getDocs(collection(db, "Contact"))'), 0);
  });
});

describe('query builders are always called with a limit', () => {
  for (const [file, builder] of [['src/components/conversations/useInboxMessages.js', 'activities'], ['src/components/conversations/ManualActionsView.jsx', 'pendingTasks']]) {
    it(file, () => {
      const src = withoutComments(readFileSync(path.join(root, file), 'utf8'));
      const calls = [...src.matchAll(new RegExp(`(?<!const )\\b${builder}\\(`, 'g'))].filter((m) => !src.slice(0, m.index).endsWith('getCountFromServer(')).map((m) => balanced(src, m.index + m[0].length - 1)); // a count downloads nothing
      assert.ok(calls.length > 1, 'builder not used');
      for (const c of calls) assert.match(c, /\blimit\(/, `${builder}${c.slice(0, 120)}`);
    });
  }
});
