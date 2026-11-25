/**
 * Large contact imports: batched saving (a bad row fails alone, ids made beforehand, cancel, retry), the duplicate
 * check by the file's own keys (same plan as with the whole contact list), re-running an interrupted import, and the
 * chunked CSV reader.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { File } from 'node:buffer';
import {
  batchImportContacts, buildImportUpdate, createCsvParser, parseContactsCsvFile, parseContactsCsvReport, parseCsvFile, parseRFC4180Csv, planContactImport,
} from '../src/utils/csvHelper.js';
import { buildContactImportRecords, buildContactImportRecordsAsync, autoMapContactColumns, contactImportFields } from '../src/lib/contactImportModel.js';
import { findExistingForImport, stampImportIds, storedEmailForms, storedFormats, storedPhoneForms } from '../src/lib/importDuplicates.js';
import { createPacer, isTransientError, saveInBatches, withRetry } from '../src/lib/importRun.js';

const fast = { wait: async () => {} };
const err = (code, message = code) => Object.assign(new Error(message), { code });
console.error = () => {}; // failed rows are logged

/** A batch writer over a Map, like Firestore: a batch is all or nothing. */
function fakeDb({ bad = () => null, batchSize = 200, inFlight = 4 } = {}) {
  const docs = new Map();
  const log = { commits: 0, singles: 0, sizes: [], most: 0 };
  let under = 0;
  let n = 0;
  const apply = (op) => {
    const e = bad(op);
    if (e) throw e;
    if (op.kind === 'update' && !docs.has(op.id)) throw err('not-found');
    docs.set(op.id, op.kind === 'create' ? structuredClone(op.data) : { ...docs.get(op.id), ...structuredClone(op.data) });
  };
  return {
    docs,
    log,
    write: {
      batchSize,
      inFlight,
      newId: () => `id${++n}`,
      addToTags: (tags) => tags,
      async commit(ops) {
        log.commits += 1;
        log.sizes.push(ops.length);
        under += 1;
        log.most = Math.max(log.most, under);
        await new Promise((r) => { setTimeout(r, 1); });
        under -= 1;
        const before = new Map(docs);
        try {
          ops.forEach(apply);
        } catch (e) {
          docs.clear();
          before.forEach((v, k) => docs.set(k, v));
          throw e;
        }
      },
      async saveOne(op) {
        log.singles += 1;
        apply(op);
      },
    },
  };
}

const people = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ first_name: `P${i}`, email: `p${i}@x.com`, ...extra }));

describe('batched saving', () => {
  it('saves 200 per batch, at most 4 under way, with ids made beforehand and kept in row order', async () => {
    const db = fakeDb();
    const progress = [];
    const res = await batchImportContacts(people(1050), (done, total, counts) => progress.push({ done, total, ...counts }), [], null, { write: db.write });
    assert.equal(res.imported, 1050);
    assert.equal(res.errors, 0);
    assert.deepEqual(db.log.sizes, [200, 200, 200, 200, 200, 50]);
    assert.ok(db.log.most <= 4 && db.log.most > 1, `under way at once: ${db.log.most}`);
    assert.equal(db.log.singles, 0);
    assert.equal(db.docs.size, 1050);
    assert.deepEqual(res.createdIds, Array.from({ length: 1050 }, (_, i) => `id${i + 1}`), 'one id per row, in row order');
    assert.ok(res.createdIds.every((id, i) => db.docs.get(id).email === `p${i}@x.com`));
    assert.deepEqual(res.written, Array.from({ length: 1050 }, (_, i) => i));
    assert.equal(progress.at(-1).imported, 1050);
    assert.equal(progress.length, 6, 'one progress report per batch');
  });

  it('a bad row fails alone, with its own reason; the rest of its batch is saved', async () => {
    const db = fakeDb({ bad: (op) => (op.data.email === 'p250@x.com' ? err('invalid-argument', 'Unsupported field value: undefined') : null) });
    const res = await batchImportContacts(people(500), null, [], null, { write: db.write });
    assert.equal(res.imported, 499);
    assert.equal(res.errors, 1);
    assert.deepEqual(res.failures, [{ index: 250, reason: "A value in this row can't be saved: Unsupported field value: undefined" }]);
    assert.equal(db.docs.size, 499);
    assert.equal(res.createdIds.length, 499);
    assert.ok(res.createdIds.every((id) => db.docs.has(id)), 'createdIds are exactly the contacts that exist');
    assert.ok(!res.written.includes(250));
    assert.equal(db.log.singles, 200, 'only the refused batch was saved one by one');
  });

  it('updates and creates share batches; an update with nothing to change is not written', async () => {
    const db = fakeDb();
    db.docs.set('e1', { email: 'p1@x.com', first_name: 'Old', tags: ['a'] });
    db.docs.set('e2', { email: 'p2@x.com', first_name: 'P2', tags: [] });
    const existing = [...db.docs].map(([id, d]) => ({ id, ...d }));
    const res = await batchImportContacts(people(3, { tags: ['vip'] }).map((p, i) => (i === 2 ? { first_name: 'P2', email: 'p2@x.com' } : p)), null, existing, null, { mode: 'create_update', write: db.write });
    assert.equal(res.imported, 1);
    assert.equal(res.updated, 2);
    assert.deepEqual(res.updatedIds, ['e1', 'e2']);
    assert.equal(db.docs.get('e1').first_name, 'P1');
    assert.deepEqual(db.docs.get('e1').tags, ['vip']);
    assert.equal('updated_at' in db.docs.get('e2'), false, 'nothing changed: not written');
    assert.deepEqual(db.log.sizes, [2]);
  });

  it('rows that repeat an earlier row of the file are folded into its contact', async () => {
    const db = fakeDb();
    const res = await batchImportContacts([{ first_name: 'A', email: 'a@x.com', tags: ['one'] }, { first_name: 'A', email: 'A@x.com', city: 'Pune', tags: ['two'] }], null, [], null, { mode: 'create_update', write: db.write });
    assert.equal(res.imported, 1);
    assert.deepEqual(res.written, [0, 1]);
    const [saved] = [...db.docs.values()];
    assert.equal(saved.city, 'Pune');
    assert.deepEqual(saved.tags, ['one', 'two']);
  });

  it('Cancel stops between batches; what is saved stays and is counted', async () => {
    const db = fakeDb({ inFlight: 1 });
    let batches = 0;
    const res = await batchImportContacts(people(1000), () => { batches += 1; }, [], null, { write: db.write, shouldStop: () => batches >= 2 });
    assert.equal(res.stopped, true);
    assert.equal(res.imported, 400);
    assert.equal(db.docs.size, 400);
    assert.equal(res.createdIds.length, 400);
  });

  it('a lost connection is tried again with the same ids: nothing is doubled', async () => {
    const db = fakeDb();
    let drops = 0;
    const commit = db.write.commit;
    db.write.commit = async (ops) => {
      await commit(ops); // it reached the server, the answer did not come back
      if (drops < 3) {
        drops += 1;
        throw err('unavailable');
      }
    };
    const waits = [];
    const res = await batchImportContacts(people(600), null, [], null, { write: db.write, retry: { wait: async (ms) => { waits.push(ms); } } });
    assert.equal(res.imported, 600);
    assert.equal(db.docs.size, 600);
    assert.equal(res.interrupted, null);
    assert.equal(waits.length, 3);
    assert.ok(waits.every((ms) => ms >= 1000), 'it waits before trying again');
    assert.equal(db.log.singles, 0, 'a lost connection is not a bad row');
  });

  it('a connection that does not come back ends the import, keeping what was saved', async () => {
    const db = fakeDb({ inFlight: 1 });
    let n = 0;
    const commit = db.write.commit;
    db.write.commit = async (ops) => {
      if (++n > 2) throw err('unavailable');
      await commit(ops);
    };
    const res = await batchImportContacts(people(1000), null, [], null, { write: db.write, retry: { ...fast, tries: 4 } });
    assert.equal(res.imported, 400);
    assert.equal(res.errors, 0, 'the rows that were not tried are not failures');
    assert.equal(res.interrupted?.code, 'unavailable');
    assert.equal(n, 2 + 4);
  });

  it('without permission it stops trying after a few refusals instead of 1,000', async () => {
    const db = fakeDb({ bad: () => err('permission-denied') });
    const res = await batchImportContacts(people(1000), null, [], null, { write: db.write });
    assert.equal(res.errors, 1000);
    assert.equal(res.imported, 0);
    assert.ok(db.log.singles <= 100, `single writes tried: ${db.log.singles}`);
    assert.equal(res.failures[999].reason, "You don't have permission to save this contact");
  });

  it('creates can be refused while updates still work', async () => {
    const db = fakeDb({ bad: (op) => (op.kind === 'create' ? err('permission-denied') : null) });
    const existing = people(300).map((p, i) => ({ id: `e${i}`, ...p, first_name: 'Old' }));
    existing.forEach(({ id, ...d }) => db.docs.set(id, d));
    const rows = [...people(300), ...people(300).map((p) => ({ ...p, email: `new-${p.email}` }))];
    const res = await batchImportContacts(rows, null, existing, null, { mode: 'create_update', write: db.write });
    assert.equal(res.updated, 300);
    assert.equal(res.errors, 300);
  });

  it('batches that are too much for one request are halved, not saved one by one for ever', async () => {
    const db = fakeDb({ inFlight: 1 });
    const commit = db.write.commit;
    db.write.commit = async (ops) => {
      if (ops.length > 60) throw err('permission-denied');
      await commit(ops);
    };
    const res = await batchImportContacts(people(1000), null, [], null, { write: db.write });
    assert.equal(res.imported, 1000);
    assert.equal(res.errors, 0);
    assert.equal(db.log.singles, 300, 'a batch of 200 and one of 100, then batches of 50');
    assert.deepEqual([...new Set(db.log.sizes)], [50]);
  });

  it('withRetry: only transient errors are tried again', async () => {
    assert.ok(isTransientError(err('unavailable')) && isTransientError(err('firestore/deadline-exceeded')));
    assert.ok(!isTransientError(err('permission-denied')) && !isTransientError(new Error('x')));
    let n = 0;
    await assert.rejects(withRetry(async () => { n += 1; throw err('permission-denied'); }, fast), /permission-denied/);
    assert.equal(n, 1);
    n = 0;
    assert.equal(await withRetry(async () => { n += 1; if (n < 4) throw err('unavailable'); return 'ok'; }, fast), 'ok');
    assert.equal(n, 4);
  });
});

/* ---- the duplicate check ------------------------------------------------------------------------------------------ */

const FORMATS = [
  (d) => `+91${d}`, (d) => d, (d) => `+91 ${d.slice(0, 5)} ${d.slice(5)}`, (d) => `0${d}`, (d) => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`,
];
let seed = 7;
const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
const ten = (i) => String(9000000000 + i * 7);

/** 3,000 contacts whose phones / emails are written in many ways, some sharing one. */
function account() {
  return Array.from({ length: 3000 }, (_, i) => ({
    id: `c${String(rnd(1e9)).padStart(9, '0')}${i}`,
    first_name: `C${i}`,
    email: i % 7 === 0 ? '' : i % 5 === 0 ? `Person${i % 2500}@X.com` : `person${i % 2500}@x.com`,
    phone: i % 4 === 0 ? '' : FORMATS[i % FORMATS.length](ten(i % 2800)),
    city: i % 3 ? 'Pune' : '',
    status: i % 2 ? 'customer' : '',
    tags: ['old'],
    custom_fields: { f1: `v${i}`, keep: i },
    notes: 'x'.repeat(200),
  })).sort((a, b) => (a.id < b.id ? -1 : 1));
}

function file() {
  return Array.from({ length: 1500 }, (_, i) => ({
    first_name: `R${i}`,
    ...(i % 3 ? { email: i % 11 === 0 ? ` PERSON${i * 2}@x.com` : `person${i * 2}@x.com` } : {}),
    ...(i % 2 ? { phone: FORMATS[(i * 3) % FORMATS.length](ten(i * 2)) } : {}),
    ...(i % 13 === 0 ? { _contact_id: `nope${i}` } : {}),
    city: 'Mumbai',
    status: 'lead',
    tags: ['new'],
    custom_fields: { f1: `r${i}`, ...(i % 2 ? { f2: i } : {}) },
  }));
}

/** whereIn over a list, as Firestore answers it (exact values, at most 30). */
function reader(contacts) {
  const stats = { queries: 0, docs: 0, most: 0 };
  let under = 0;
  const whereIn = async (field, values) => {
    assert.ok(values.length > 0 && values.length <= (field === 'id' ? 10 : 30));
    stats.queries += 1;
    under += 1;
    stats.most = Math.max(stats.most, under);
    await new Promise((r) => { setImmediate(r); });
    under -= 1;
    const set = new Set(values);
    const hits = contacts.filter((c) => set.has(c[field]));
    stats.docs += hits.length;
    return hits;
  };
  return { whereIn, stats, sample: async () => contacts.filter((_, i) => i % 10 === 0) };
}

const shape = (plan) => plan.map((p) => ({ action: p.action, reason: p.reason, target: p.target?.id || (p.target ? plan.indexOf(p.target) : undefined) }));

describe('duplicate check by the file\'s own keys', () => {
  const contacts = account();

  for (const mode of ['create', 'create_update', 'update', undefined]) {
    it(`gives the same plan as the whole contact list (${mode || 'quick import'})`, async () => {
      const rows = file();
      rows[5]._contact_id = contacts[77].id; // a Contact ID beats the email
      const { whereIn, sample, stats } = reader(contacts);
      const { existing, stopped } = await findExistingForImport(rows, { whereIn, sample, mode });
      assert.equal(stopped, false);
      const full = planContactImport(rows, contacts, { mode });
      const keyed = planContactImport(rows, existing, { mode });
      assert.deepEqual(shape(keyed), shape(full));
      assert.ok(full.some((p) => p.action === (mode === 'create_update' || mode === 'update' ? 'update' : 'skip')), 'the fixture has matches');
      assert.ok(stats.docs < contacts.length / 1.5 && existing.length < contacts.length, `read ${stats.docs} of ${contacts.length}`);
      assert.ok(stats.most <= 16, `queries at once: ${stats.most}`);
      if (mode === 'create_update' || mode === 'update') {
        const patches = (plan) => plan.filter((p) => p.action === 'update' && p.target.id).map((p) => buildImportUpdate(p.row, p.target));
        assert.deepEqual(patches(keyed), patches(full), 'the updates are the same too');
        assert.ok(existing.every((c) => !('notes' in c) && !('keep' in (c.custom_fields || {}))), 'only the fields the import compares are kept');
      } else {
        assert.ok(existing.every((c) => Object.keys(c).length === 3), 'only id, email and phone are kept');
      }
    });
  }

  it('keeps the whole custom field map when a key can not be a field path', async () => {
    const rows = [{ email: 'person1@x.com', custom_fields: { 'a.b': 'x' } }];
    const { existing } = await findExistingForImport(rows, { ...reader(contacts), mode: 'update' });
    assert.ok(existing.length && existing.every((c) => 'keep' in c.custom_fields));
  });

  it('phones: looked up in the ways they may be stored, matched on the last 10 digits', () => {
    const formats = storedFormats([{ phone: '+91 98765-43210' }, { phone: '+91 91234-56789' }, { phone: '(022) 2345 6789' }, { phone: '12345' }, { email: 'Asha@X.com' }]);
    assert.equal(formats.phones[0], '+91 #####-#####');
    const forms = storedPhoneForms('98765 43210', formats, ['91', '1']);
    for (const f of ['98765 43210', '9876543210', '+919876543210', '+19876543210', '+91 98765-43210']) assert.ok(forms.includes(f), f);
    const full = storedPhoneForms('+91 98765 43210', formats, ['91', '1']);
    for (const f of ['+91 98765 43210', '919876543210', '9876543210', '+919876543210', '+91 98765-43210']) assert.ok(full.includes(f), f);
    assert.ok(!full.includes('+19876543210'), 'a number with its country code is not tried in another country');
    assert.deepEqual(storedPhoneForms('12345', formats), [], 'too short to match');
    assert.deepEqual(storedPhoneForms('1234567'), ['1234567', '+1234567']);
    assert.ok(storedPhoneForms('2223456789', formats).includes('(022) 2345 6789'), 'a format learned from the sub-account');
  });

  it('emails: as typed, in lower case, and in the casings this sub-account uses', () => {
    assert.deepEqual(storedEmailForms('asha@x.com', storedFormats([{ email: 'ravi@x.com' }])), ['asha@x.com']);
    assert.deepEqual(storedEmailForms(' ASHA@x.com ', storedFormats([{ email: 'Ravi@x.com' }])), ['ASHA@x.com', 'asha@x.com', 'Asha@x.com']);
    assert.deepEqual(storedEmailForms('asha.rao@gmail.com', storedFormats([{ email: 'Ravi.Kumar@Gmail.com' }])), ['asha.rao@gmail.com', 'Asha.Rao@Gmail.com']);
    assert.ok(storedEmailForms('asha@x.com', storedFormats([{ email: 'RAVI@X.COM' }])).includes('ASHA@X.COM'));
  });

  it('reports progress, and a matched row is not looked up by its phone', async () => {
    const rows = people(900).map((p, i) => ({ ...p, email: `person${i + 1}@x.com`, phone: ten(5000 + i) }));
    const all = rows.map((r, i) => ({ id: `m${i}`, email: r.email }));
    const { whereIn, stats } = reader(all);
    const seen = [];
    const { existing } = await findExistingForImport(rows, { whereIn, mode: 'create', onProgress: (n, total) => { seen.push(n); assert.equal(total, 900); } });
    assert.equal(existing.length, 900);
    assert.equal(stats.queries, 30, '900 emails / 30, no phone queries');
    assert.equal(seen[0], 0);
    assert.equal(seen.at(-1), 900);
    assert.ok(seen.every((n, i) => i === 0 || n >= seen[i - 1]), 'it never goes back');
  });

  it('a lost connection is waited out, never taken for "no duplicates"', async () => {
    const { whereIn } = reader(contacts);
    let n = 0;
    const flaky = async (f, v) => { n += 1; if (n % 3 === 0) throw err('unavailable'); return whereIn(f, v); };
    const rows = file();
    const { existing } = await findExistingForImport(rows, { whereIn: flaky, sample: reader(contacts).sample, mode: 'create', retry: fast });
    assert.deepEqual(shape(planContactImport(rows, existing, { mode: 'create' })), shape(planContactImport(rows, contacts, { mode: 'create' })));
    await assert.rejects(findExistingForImport(rows, { whereIn: async () => { throw err('unavailable'); }, mode: 'create', retry: { ...fast, tries: 3 } }), /unavailable/);
  });

  it('Cancel ends the check', async () => {
    const { whereIn } = reader(contacts);
    let n = 0;
    const res = await findExistingForImport(file(), { whereIn: async (f, v) => { n += 1; return whereIn(f, v); }, mode: 'create', shouldStop: () => n >= 5 });
    assert.equal(res.stopped, true);
    assert.ok(n < 30, `queries: ${n}`);
  });
});

describe('running an interrupted import again', () => {
  const rows = () => [
    ...people(300),
    ...Array.from({ length: 200 }, (_, i) => ({ first_name: `Only ${i}`, last_name: 'Name' })), // nothing to match on
    { company: 'Acme' }, { company: 'Acme' },
  ];
  const lines = (list) => list.map((_, i) => i + 2);
  const run = async (db, mode, stopAfter = Infinity) => {
    const list = rows();
    stampImportIds(list, lines(list), { accountId: 'acc1', fileName: 'leads.csv' });
    const existing = [...db.docs].map(([id, d]) => ({ id, ...d }));
    let batches = 0;
    return batchImportContacts(list, () => { batches += 1; }, existing, null, { mode, fileName: 'leads.csv', write: db.write, shouldStop: () => batches >= stopAfter });
  };

  for (const mode of ['create', 'create_update']) {
    it(`adds the rest and nothing twice (${mode})`, async () => {
      const db = fakeDb({ batchSize: 100, inFlight: 1 });
      const first = await run(db, mode, 4);
      assert.equal(first.imported, 400);
      const second = await run(db, mode);
      assert.equal(second.imported, 102);
      assert.equal(mode === 'create' ? second.skippedDuplicates : second.updated, 400);
      assert.equal(db.docs.size, 502, 'every row once');
      const third = await run(db, mode);
      assert.equal(third.imported, 0);
      assert.equal(db.docs.size, 502);
    });
  }

  it('only rows without an email and phone get an id from the file, and it never reaches the contact', async () => {
    const list = rows();
    stampImportIds(list, lines(list), { accountId: 'acc1', fileName: 'leads.csv' });
    assert.ok(list.slice(0, 300).every((r) => !r._import_id));
    const ids = list.slice(300).map((r) => r._import_id);
    assert.ok(ids.every((id) => /^[a-z0-9]{20,24}$/.test(id)));
    assert.equal(new Set(ids).size, ids.length, 'the same name on two lines is two contacts');
    const other = rows();
    stampImportIds(other, lines(other), { accountId: 'acc1', fileName: 'other.csv' });
    assert.notEqual(other[300]._import_id, list[300]._import_id, 'another file is another import');
    const ids2 = (extra) => { const r = rows().map((x) => ({ ...x, ...extra })); stampImportIds(r, lines(r), { accountId: 'acc1', fileName: 'leads.csv' }); return r.slice(300).map((x) => x._import_id); };
    assert.deepEqual(ids2({ tags: ['import_2'], created_date: '2030-01-01', updated_at: 'x', import_file: 'leads.csv' }), ids, 'the tags and dates of another run do not matter');
    assert.notDeepEqual(ids2({ city: 'Pune' }), ids, 'other values: another contact');
    const db = fakeDb();
    await batchImportContacts(list, null, [], null, { write: db.write });
    assert.ok([...db.docs.values()].every((d) => !Object.keys(d).some((k) => k.startsWith('_'))));
  });
});

/* ---- reading the file ---------------------------------------------------------------------------------------------- */

const CSV = '﻿First Name,Email,Note\r\nAsha,"asha@x.com","says ""hi"", twice"\r\n\r\n"Line\nbreak",b@x.com,\r"CR only",c@x.com,"é ü 漢字 🙂"\n,,\n "padded" ,d@x.com,"""quoted"""\nlast,e@x.com,"open';

describe('chunked CSV reader', () => {
  const whole = parseRFC4180Csv(CSV);

  it('reads the text as before', () => {
    assert.deepEqual(whole, [
      ['First Name', 'Email', 'Note'], ['Asha', 'asha@x.com', 'says "hi", twice'], ['Line\nbreak', 'b@x.com', ''], ['CR only', 'c@x.com', 'é ü 漢字 🙂'],
      ['padded', 'd@x.com', '"quoted"'], ['last', 'e@x.com', 'open'],
    ]);
    assert.deepEqual(parseRFC4180Csv(''), []);
    assert.deepEqual(parseRFC4180Csv(null), []);
    assert.deepEqual(parseRFC4180Csv('a,b'), [['a', 'b']]);
    assert.deepEqual(parseRFC4180Csv('a,"b"'), [['a', 'b']]);
  });

  it('gives the same rows however the text is cut (quotes and CRLF in two pieces)', () => {
    for (let size = 1; size <= 9; size++) {
      const p = createCsvParser();
      const rows = [];
      for (let i = 0; i < CSV.length; i += size) {
        p.push(CSV.slice(i, i + size));
        rows.push(...p.take());
      }
      p.finish();
      rows.push(...p.take());
      assert.deepEqual(rows, whole, `pieces of ${size}`);
    }
  });

  it('parseCsvFile: the same rows from bytes cut anywhere (also inside a character), with progress', async () => {
    const f = new File([CSV], 'a.csv');
    for (const chunkBytes of [1, 2, 3, 7, 64, 1024 * 1024]) {
      const seen = [];
      assert.deepEqual(await parseCsvFile(f, { chunkBytes, onProgress: (p) => seen.push(p) }), whole, `chunks of ${chunkBytes}`);
      assert.equal(seen.at(-1).percent, 100);
    }
    const utf16 = new File([Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Name,City\nÉva,Pune\n', 'utf16le')])], 'u.csv');
    assert.deepEqual(await parseCsvFile(utf16, { chunkBytes: 5 }), [['Name', 'City'], ['Éva', 'Pune']]);
  });

  it('can be stopped', async () => {
    let n = 0;
    assert.equal(await parseCsvFile(new File([CSV], 'a.csv'), { chunkBytes: 10, isCancelled: () => ++n > 3 }), null);
  });

  it('a 160,000-row file never holds the tab for long', async () => {
    const line = 'Asha,Rao,asha@example.com,+919876543210,Rao Dental,Owner,"12, MG Road",Pune,Maharashtra,411001\n';
    const f = new File(['First Name,Last Name,Email,Phone,Company,Job Title,Address,City,State,Postal Code\n', line.repeat(160000)], 'big.csv');
    let longest = 0;
    let last = performance.now();
    const tick = setInterval(() => { const t = performance.now(); longest = Math.max(longest, t - last); last = t; }, 0);
    const rows = await parseCsvFile(f);
    clearInterval(tick);
    assert.equal(rows.length, 160001);
    assert.deepEqual(rows[160000].slice(0, 4), ['Asha', 'Rao', 'asha@example.com', '+919876543210']);
    assert.ok(longest < 1000, `longest pause ${Math.round(longest)} ms`);
  });

  it('building the records in slices gives the same records', async () => {
    const rows = parseRFC4180Csv(`First Name,Email,Date Of Birth,City\n${Array.from({ length: 5000 }, (_, i) => `N${i},n${i}@x.com,13/04/19${10 + (i % 80)},${i % 9 ? 'Pune' : ''}`).join('\n')}\n,,,`);
    const opts = { rows: rows.slice(1), mapping: autoMapContactColumns(rows[0]), fields: contactImportFields(), skipEmpty: { 3: false }, accountId: 'acc1', fileName: 'a.csv', now: '2026-11-25T00:00:00.000Z' };
    const seen = [];
    assert.deepEqual(await buildContactImportRecordsAsync(opts, { onProgress: (n) => seen.push(n) }), buildContactImportRecords(opts));
    assert.deepEqual(seen, [2000, 4000, 5000]);
    assert.equal(await buildContactImportRecordsAsync(opts, { isCancelled: () => true }), null);
  });

  it('parseContactsCsvFile is parseContactsCsvReport of a file', async () => {
    const csv = 'First Name,Email,Nope\nAsha,a@x.com,1\n,,x\nRavi,r@x.com,2';
    const strip = (r) => ({ ...r, contacts: r.contacts.map(({ created_date: _c, updated_at: _u, ...c }) => c) });
    assert.deepEqual(strip(await parseContactsCsvFile(new File([csv], 'a.csv'), 'acc1')), strip(parseContactsCsvReport(csv, 'acc1', 'a.csv', { customFields: [] })));
  });
});

describe('pace of a large import (the triggers behind every contact must keep up)', () => {
  const clock = () => { let t = 0; return { now: () => t, pause: async (ms) => { t += ms; }, add: (ms) => { t += ms; } }; };
  it('a burst goes out at once, then the average rate holds', async () => {
    const c = clock();
    const wait = createPacer({ perSecond: 40, burst: 2000, now: c.now, pause: c.pause });
    for (let i = 0; i < 10; i++) await wait(200);
    assert.equal(c.now(), 0, '2,000 rows without waiting');
    for (let i = 0; i < 365; i++) await wait(200); // 75,000 rows in all
    const minutes = c.now() / 60000;
    assert.ok(minutes > 29 && minutes < 32, `75,000 rows take ${minutes.toFixed(1)} min`);
  });
  it('time spent asleep (a hidden tab) is made up for', async () => {
    const c = clock();
    const wait = createPacer({ perSecond: 40, burst: 0, now: c.now, pause: c.pause });
    await wait(200);
    c.add(60000);
    const before = c.now();
    for (let i = 0; i < 11; i++) await wait(200); // 2,200 of the 2,400 a minute allows
    assert.equal(c.now(), before);
  });
  it('cancel does not wait for the pace', async () => {
    const c = clock();
    let stop = false;
    const pause = async (ms) => { c.add(ms); stop = true; };
    const saved = [];
    const r = await saveInBatches(1000, (i) => ({ kind: 'create', id: String(i) }), { commit: async (ops) => { saved.push(...ops); }, saveOne: async () => {}, batchSize: 100, inFlight: 1, shouldStop: () => stop, pace: { perSecond: 1, burst: 200, now: c.now, pause } });
    assert.equal(r.stopped, true);
    assert.equal(saved.length, 200);
  });
  it('no pace: never waits', async () => { await createPacer()(1e9); });
});

describe('the smart list of an import', () => {
  it('an updated contact is added to the list, keeps its other lists and gets no tag', () => {
    const patch = buildImportUpdate({ first_name: 'A', email: 'a@x.com', tags: [], import_lists: ['import_b'] }, { id: '1', first_name: 'A', email: 'a@x.com', tags: ['vip'], import_lists: ['import_a'] });
    assert.deepEqual(patch, { import_lists: ['import_b'] }); // written with arrayUnion
  });
  it('already in the list: nothing to write', () => {
    assert.equal(buildImportUpdate({ email: 'a@x.com', import_lists: ['import_a'] }, { id: '1', email: 'a@x.com', import_lists: ['import_a'] }), null);
  });
  it('a list key never replaces the lists of a contact', async () => {
    const ops = [];
    await batchImportContacts([{ first_name: 'B', email: 'b@x.com', import_lists: ['import_b'] }], null, [{ id: '9', first_name: 'B', email: 'b@x.com', import_lists: ['import_a'] }], null, { mode: 'create_update', write: { newId: () => 'n', commit: async (o) => { ops.push(...o); }, saveOne: async () => {}, addToTags: (v) => ({ union: v }), batchSize: 10, inFlight: 1 } });
    assert.deepEqual(ops[0].data?.import_lists ?? 'released', ops[0].data ? { union: ['import_b'] } : 'released');
  });
});
