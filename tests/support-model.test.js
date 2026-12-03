// Run with: node --test tests/support-model.test.js
// Customer support: the pure model of the browser (src/lib/supportModel.js), that it agrees with the server's
// (functions/src/support/model.js), and the wiring nobody should break (routes, settings, closed rules, indexes).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as B from '../src/lib/supportModel.js';
import { toCsv } from '../src/lib/csv.js';

const require = createRequire(import.meta.url);
const S = require('../functions/src/support/model.js');
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

describe('browser and server agree', () => {
  it('topics, statuses, priorities, limits', () => {
    assert.deepEqual(B.TOPICS, S.TOPICS);
    assert.deepEqual(B.TOPIC_LABELS, S.TOPIC_LABELS);
    assert.deepEqual(B.STATUSES, S.STATUSES);
    assert.deepEqual(Object.fromEntries(B.STATUSES.map((s) => [s, B.STATUS_META[s].label])), S.STATUS_LABELS);
    assert.deepEqual(B.PRIORITIES, S.PRIORITIES);
    assert.deepEqual(B.LIMITS, S.LIMITS);
  });

  it('contact details are checked the same way', () => {
    const emails = ['care@nirantar.test', ' a.b+c@x.co.in ', 'nope', 'a@b', 'x@y.test?subject=hi', 'a b@c.test', 'javascript:alert(1)', '"x"@y.test', 'a@b.test,c@d.test', `${'x'.repeat(70)}@y.test`, '', null, 5];
    const phones = ['+91 98765 43210', '(080) 1234-5678', '12345', 'call me', '+', '+91 98765 43210 ext 5', '1'.repeat(30), ''];
    const whatsapps = ['+91 98765-43210', '919876543210', '1234567', '1'.repeat(16), 'wa.me/91987', '+91 98765 43210/../x', ''];
    const urls = ['https://help.test', 'https://help.test/a?b=c#d', 'http://help.test', 'javascript:alert(1)', 'https://user:pw@help.test', 'https://a b.test', '//help.test', `https://h.test/${'x'.repeat(400)}`, ''];
    for (const v of emails) assert.equal(B.cleanEmail(v), S.cleanEmail(v), String(v));
    for (const v of phones) assert.equal(B.cleanPhone(v), S.cleanPhone(v), v);
    for (const v of whatsapps) assert.equal(B.cleanWhatsApp(v), S.cleanWhatsApp(v), v);
    for (const v of urls) assert.equal(B.cleanHelpUrl(v), S.cleanHelpUrl(v), v);
    assert.deepEqual(emails.map(B.cleanEmail).filter(Boolean), ['care@nirantar.test', 'a.b+c@x.co.in']);
    assert.deepEqual(phones.map(B.cleanPhone).filter(Boolean), ['+91 98765 43210', '(080) 1234-5678']);
    assert.deepEqual(whatsapps.map(B.cleanWhatsApp).filter(Boolean), ['919876543210', '919876543210']);
    assert.deepEqual(urls.map(B.cleanHelpUrl).filter(Boolean), ['https://help.test', 'https://help.test/a?b=c#d']);
  });

  it('what the form lets through, the server takes, and the other way round', () => {
    const drafts = [
      { topic: 'bug', subject: 'Help', message: 'It broke' }, { topic: 'x', subject: 'Help', message: 'It broke' }, { topic: 'bug', subject: ' a ', message: 'It broke' },
      { topic: 'bug', subject: 'Help', message: ' ' }, { topic: 'bug', subject: 'x'.repeat(151), message: 'It broke' }, { topic: 'bug', subject: 'Help', message: 'y'.repeat(5001) }, {},
    ];
    for (const d of drafts) {
      let ok = true;
      try { S.cleanRequest(d); } catch { ok = false; }
      assert.equal(Object.keys(B.draftErrors(d)).length === 0, ok, JSON.stringify(d).slice(0, 80));
    }
  });
});

describe('server model', () => {
  it('the same message twice has the same key, another one does not', () => {
    const a = S.cleanRequest({ topic: 'bug', subject: ' Help  me ', message: 'It broke' });
    assert.equal(S.dupKey(a), S.dupKey(S.cleanRequest({ topic: 'bug', subject: 'Help me', message: ' It broke' })));
    assert.notEqual(S.dupKey(a), S.dupKey({ ...a, topic: 'other' }));
    assert.match(S.dupKey(a), /^[0-9a-f]{32}$/);
  });

  it('browsers are named, nothing else of the header is kept', () => {
    const cases = {
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36': 'Chrome 131 on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.51': 'Edge 131 on Windows',
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0': 'Firefox 132 on Windows',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Safari/605.1.15': 'Safari 17 on macOS',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1': 'Safari 17 on iOS',
      'Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36': 'Samsung Internet 25 on Android',
      'curl/8.4.0': '', '<script>alert(1)</script>': '', '': '',
    };
    for (const [ua, label] of Object.entries(cases)) assert.equal(S.describeBrowser(ua), label, ua);
    assert.equal(S.describeBrowser(undefined), '');
  });

  it('list parameters: anything unknown is no filter', () => {
    assert.deepEqual(S.adminListParams({ status: 'open', topic: 'billing', assignee: 'uid1', search: '  a  b ', limit: 500, cursor: 'x' }), { status: 'open', topic: 'billing', assignee: 'uid1', search: 'a b', limit: 50, cursor: null });
    assert.deepEqual(S.adminListParams({ status: 'x', topic: {}, assignee: 'a/b', limit: -1 }), { status: null, topic: null, assignee: null, search: '', limit: 1, cursor: null });
  });

  it('search finds a request by number, subject, name, e-mail, agency and sub-account, every word', () => {
    const d = { id: 'abC123xyz', subject: 'Invoice e-mails', requester: { name: 'Vera Viewer', email: 'vera@beta.test' }, agency_name: 'Bright Agency', sub_account_name: 'Beta Gym' };
    const { searchWords } = require('../functions/src/agency/suggestionModel.js');
    for (const q of ['ABC123', 'invoice', 'vera viewer', 'vera@beta.test', 'bright', 'beta gym invoice']) assert.ok(S.matches(d, searchWords(q)), q);
    assert.ok(!S.matches(d, searchWords('invoice acme')));
    assert.ok(S.keywordsFor(d).includes('vera') && S.keywordsFor(d).includes('abc123'));
  });

  it('opening hours alone are not a contact', () => {
    assert.equal(S.cleanContact({ hours: 'Always' }), null);
    assert.equal(S.cleanContact(null), null);
    assert.equal(S.cleanContact({ email: 'a@b.test' }).email, 'a@b.test');
    assert.deepEqual(S.agencyContact({ name: 'Bright', company_settings: { white_label: { support_email: 'a@b.test' } } }), { name: 'Bright', email: 'a@b.test' });
    assert.equal(S.agencyContact({ name: 'Bright', company_settings: { white_label: { support_email: 'not an address' } } }), null);
    assert.equal(S.agencyContact(null), null);
  });
});

describe('browser model', () => {
  it('contact card: agency first, only what is set up, safe links, none when nothing is', () => {
    assert.deepEqual(B.contactGroups(null), []);
    assert.deepEqual(B.contactGroups({ agency: null, nirantar: null }), []);
    assert.deepEqual(B.contactGroups({ agency: null, nirantar: { hours: 'Always' } }), []);
    const g = B.contactGroups({ agency: { name: 'Bright', email: 'help@bright.test' }, nirantar: { email: 'care@n.test', phone: '+91 98765 43210', whatsapp: '919876543210', help_url: 'https://help.n.test/start', hours: 'Mon to Fri' } });
    assert.deepEqual(g.map((x) => [x.title, x.hours]), [['Bright', ''], ['Inasuitcase support', 'Mon to Fri']]);
    assert.deepEqual(g[1].items.map((i) => [i.key, i.value, i.href, i.external]), [
      ['email', 'care@n.test', 'mailto:care@n.test', false], ['phone', '+91 98765 43210', 'tel:+919876543210', false],
      ['whatsapp', '+919876543210', 'https://wa.me/919876543210', true], ['help', 'help.n.test', 'https://help.n.test/start', true],
    ]);
    const bad = B.contactGroups({ agency: { name: 'X', email: 'javascript:alert(1)' }, nirantar: { help_url: 'javascript:alert(1)', phone: 'x', email: 'a@b.test' } });
    assert.deepEqual(bad.map((x) => x.items.map((i) => i.href)), [['mailto:a@b.test']]);
  });

  it('settings form: checks, what is stored', () => {
    assert.deepEqual(B.contactForm(undefined), B.EMPTY_CONTACT);
    assert.deepEqual(B.contactForm({ email: 'a@b.test', phone: 5, extra: 'x' }), { ...B.EMPTY_CONTACT, email: 'a@b.test' });
    assert.deepEqual(B.contactErrors(B.EMPTY_CONTACT), {});
    assert.deepEqual(Object.keys(B.contactErrors({ email: 'x', phone: 'y', whatsapp: '1', help_url: 'http://x.test', hours: 'z'.repeat(200) })), ['email', 'phone', 'whatsapp', 'help_url', 'hours']);
    assert.deepEqual(B.contactToSave({ email: ' a@b.test ', phone: '', whatsapp: '+91 98765 43210', help_url: 'https://h.test', hours: ' Mon  to Fri ' }), { email: 'a@b.test', phone: '', whatsapp: '919876543210', help_url: 'https://h.test', hours: 'Mon to Fri' });
  });

  it('links: the neutral link opens the reader\'s own page', () => {
    assert.equal(B.supportPathFor('/account/a1/contacts'), '/account/a1/support');
    assert.equal(B.supportPathFor('/dashboard'), '/support');
    assert.equal(B.supportHome({ hasAgencyAccess: true }, 'r1'), '/support?r=r1');
    assert.equal(B.supportHome({ isPlatformAdmin: true }, ''), '/support');
    assert.equal(B.supportHome({ assigned_subaccounts: ['s1', 's2'], subaccount_access: { s1: { status: 'suspended' } } }, 'r1'), '/account/s2/support?r=r1');
    assert.equal(B.supportHome({ assigned_subaccounts: [] }, 'r1'), null);
  });

  it('status lines and CSV', () => {
    assert.equal(B.statusLine({ status: 'solved', by: 'user' }), 'Marked as solved by you');
    assert.equal(B.statusLine({ status: 'open', by: 'user' }, { mine: false }), 'Reopened by the requester');
    assert.equal(B.statusLine({ status: 'answered', by: 'team' }), 'Marked as answered by Inasuitcase support');
    const rows = B.supportCsvRows([{ id: 'i1', ref: 'I1', subject: '=HYPERLINK("x")', topic: 'bug', status: 'answered', last_from: 'team', requester: { name: 'Vera', email: 'v@x.test', role: 'sub_account_admin' }, message_count: 2, created_at: 'c', updated_at: 'u' }]);
    assert.equal(rows[0].length, rows[1].length);
    const csv = toCsv(rows);
    assert.ok(csv.includes('"\'=HYPERLINK(""x"")"') && csv.includes('"Something isn\'t working"') && csv.includes('"Sub account admin"') && csv.includes('"Requester"'));
  });
});

describe('wiring', () => {
  it('routes: sub-account page, agency page, inbox behind the platform guard, neutral link', () => {
    const app = read('src/App.jsx');
    const between = (a, b) => app.slice(app.indexOf(a), app.indexOf(b));
    assert.match(between('<Route path="/account/:accountId"', 'path="/v2/location'), /<Route path="support" element={<SupportPage \/>} \/>/);
    assert.match(between('<Route element={<PlatformAdminGuard />}>', '<Route element={<AgencyGuard />}>'), /<Route path="support" element={<PlatformSupport \/>} \/>/);
    assert.match(between('<Route element={<AgencyGuard />}>', '<Route path="/account/:accountId"'), /<Route path="\/support" element={<SupportPage \/>} \/>/);
    assert.match(app, /<Route path="\/support\/:requestId" element={<SupportLink \/>} \/>/);
  });

  it('platform settings: the new key only, the old supportEmail is still removed', () => {
    // Platform Settings > Customer Support saves the new key; every platform_config save removes the old fields.
    assert.match(read('src/components/platform/settings/SupportSection.jsx'), /config\.save\(\{ support_contact: support \}\)/);
    const store = read('src/components/platform/settings/usePlatformConfig.js');
    assert.match(store, /LEGACY_KEYS = \[[^\]]*"supportEmail"/);
    // the VPS removes them on every save (server/src/admin/accounts.js savePlatformSettings)
    assert.match(store, /savePlatformSettings\(patch\)/);
    assert.match(read('server/src/admin/accounts.js'), /const LEGACY_KEYS = \[[^\]]*"supportEmail"[\s\S]*for \(const k of LEGACY_KEYS\) delete next\[k\]/);
  });

  it('no page of it renders stored text as HTML, and screenshots are never linked', () => {
    const dir = path.join(root, 'src/components/support');
    const files = [...fs.readdirSync(dir).map((f) => path.join(dir, f)), ...fs.readdirSync(path.join(dir, 'team')).map((f) => path.join(dir, 'team', f))].filter((f) => f.endsWith('.jsx'));
    files.push(path.join(root, 'src/pages/SupportPage.jsx'), path.join(root, 'src/pages/platform/PlatformSupport.jsx'));
    assert.ok(files.length >= 8);
    for (const f of files) assert.ok(!/dangerouslySetInnerHTML|innerHTML|ReactMarkdown|firebasestorage|getDownloadURL/.test(fs.readFileSync(f, 'utf8')), f);
    const server = read('functions/src/support/api.js') + read('functions/src/support/service.js');
    assert.ok(!/firebaseStorageDownloadTokens|getSignedUrl|makePublic/.test(server));
  });

  it('rules keep both collections and the files closed; the queries have their indexes; the function is in us-west1', () => {
    const rules = read('firestore.rules');
    for (const c of ['SupportRequest', 'SupportMessage']) assert.match(rules, new RegExp(`match /${c}/\\{docId\\} \\{ allow read, write: if false; \\}`), c);
    assert.match(read('storage.rules'), /match \/support\/\{allPaths=\*\*\} \{\n\s+allow read, write: if false;/);
    const { indexes } = JSON.parse(read('firestore.indexes.json'));
    const has = (coll, ...fields) => indexes.some((i) => i.collectionGroup === coll && i.fields.map((f) => `${f.fieldPath}:${f.arrayConfig || f.order}`).join() === fields.join());
    for (const f of ['created_by:ASCENDING', 'status:ASCENDING', 'topic:ASCENDING', 'assignee:ASCENDING', 'keywords:CONTAINS']) assert.ok(has('SupportRequest', f, 'updated_at:DESCENDING'), f);
    assert.ok(has('SupportMessage', 'request_id:ASCENDING', 'created_at:DESCENDING'));
    assert.ok(has('SupportMessage', 'request_id:ASCENDING', 'internal:ASCENDING', 'created_at:DESCENDING'));
    assert.ok(has('SupportMessage', 'kind:ASCENDING', 'created_at:ASCENDING'));
    assert.ok(indexes.length <= 200, 'Firestore allows 200 composite indexes');
    assert.ok(JSON.parse(read('functions/src/functionRegions.json'))['us-west1'].includes('support'));
    assert.deepEqual(JSON.parse(read('functions/src/entryPoints.json')).support, ['src/support/api.js', 'support']);
  });
});
