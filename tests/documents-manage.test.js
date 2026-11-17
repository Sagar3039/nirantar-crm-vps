/**
 * Documents & Contracts management screens: list buckets, filters and sorting, recipient progress and value, new
 * drafts / duplicates (fields per the data contract), the send form (recipients per role, order, expiry, reminders,
 * payment after signing) and the starter templates.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/components/documents/manage/manageModel.js';
import { starterTemplates, starterTemplateDocs, starterTemplateId, STARTER_KEYS } from '../src/components/documents/manage/starterTemplates.js';
import { STATUSES, sendIssues, fieldsOf, fieldsForRole, newBlock, DEFAULT_ROLES } from '../src/components/documents/documentModel.js';

const sig = (role) => newBlock('field', { field: { kind: 'signature', label: `${role} signature`, role_id: role } });
const pricing = (items, extra = {}) => newBlock('pricing', { currency: 'USD', items, ...extra });
const recipient = (id, role, status = 'sent', extra = {}) => ({ id, role_id: role, name: id.toUpperCase(), email: `${id}@x.com`, status, order: 1, channel: 'email', ...extra });

const baseDoc = (extra = {}) => ({
  id: 'd1', name: 'Agreement', kind: 'contract', status: 'sent', sub_account_id: 'acc1', agency_id: 'ag1',
  roles: DEFAULT_ROLES.map((r) => ({ ...r })),
  blocks: [newBlock('heading', { text: 'Agreement' }), sig('client'), sig('company')],
  recipients: [recipient('a', 'client', 'signed'), recipient('b', 'company', 'viewed', { order: 2 })],
  created_at: '2026-01-01T10:00:00.000Z', sent_at: '2026-01-02T10:00:00.000Z',
  ...extra,
});

describe('status buckets', () => {
  it('maps every status to one tab', () => {
    const want = { draft: 'drafts', sent: 'waiting', viewed: 'waiting', partially_signed: 'waiting', completed: 'completed', declined: 'closed', voided: 'closed', expired: 'closed' };
    for (const s of STATUSES) assert.equal(M.bucketOf({ status: s }), want[s], s);
    assert.equal(M.bucketOf({}), 'drafts');
  });

  it('counts buckets', () => {
    const docs = ['draft', 'sent', 'viewed', 'completed', 'voided', 'expired'].map((status, i) => ({ id: `x${i}`, status }));
    assert.deepEqual(M.bucketCounts(docs), { all: 6, drafts: 1, waiting: 2, completed: 1, closed: 2 });
  });

  it('only drafts and voided documents can be deleted; only waiting ones voided / reminded', () => {
    assert.ok(M.canDeleteDocument({ status: 'draft' }));
    assert.ok(M.canDeleteDocument({ status: 'voided' }));
    for (const s of ['sent', 'viewed', 'partially_signed', 'completed', 'declined', 'expired']) assert.ok(!M.canDeleteDocument({ status: s }), s);
    for (const s of ['sent', 'viewed', 'partially_signed']) { assert.ok(M.canVoidDocument({ status: s })); assert.ok(M.canRemindDocument({ status: s })); }
    for (const s of ['draft', 'completed', 'declined', 'voided', 'expired']) assert.ok(!M.canVoidDocument({ status: s }), s);
  });

  it('tells e-signature documents from files uploaded on a contact', () => {
    assert.ok(M.isSignDocument(baseDoc()));
    assert.ok(!M.isSignDocument({ title: 'ID scan', category: 'Other', url: 'https://x', contact_id: 'c1' }));
    assert.ok(!M.isSignDocument(null));
  });
});

describe('progress and value', () => {
  it('counts signers only (roles with fields)', () => {
    const doc = baseDoc({ recipients: [...baseDoc().recipients, recipient('c', 'viewer_role', 'viewed')] });
    assert.deepEqual(M.recipientProgress(doc), { signed: 1, total: 2, label: '1/2 signed' });
    assert.equal(M.recipientProgress({ blocks: [], recipients: [] }).label, 'No recipients');
  });

  it('pending signers respect sequential order', () => {
    const doc = baseDoc({ signing_order: 'sequential', recipients: [recipient('a', 'client', 'sent', { order: 1 }), recipient('b', 'company', 'sent', { order: 2 })] });
    assert.deepEqual(M.pendingSigners(doc).map((r) => r.id), ['a', 'b']);
    assert.deepEqual(M.pendingSigners(doc, { onlyCurrent: true }).map((r) => r.id), ['a']);
  });

  it('sums every pricing table (selected optional items only)', () => {
    const doc = baseDoc({
      blocks: [
        pricing([{ id: 'i1', name: 'A', quantity: 2, unit_price: 100 }, { id: 'i2', name: 'B', quantity: 1, unit_price: 50, optional: true, selected: false }], { tax_percent: 10 }),
        pricing([{ id: 'i3', name: 'C', quantity: 1, unit_price: 30 }], { discount: 10 }),
      ],
    });
    const v = M.documentValue(doc);
    assert.equal(v.total, 220 + 20);
    assert.equal(v.currency, 'USD');
    assert.ok(v.hasPricing);
    const s = M.pricingSummary(doc.blocks);
    assert.deepEqual(s.items.map((i) => i.name), ['A', 'C']);
    assert.equal(M.documentValue({ blocks: [] }).hasPricing, false);
  });
});

describe('dates', () => {
  it('reads ISO strings, Firestore timestamps and serialized admin timestamps', () => {
    assert.equal(M.toMillis('2026-01-02T00:00:00.000Z'), Date.parse('2026-01-02T00:00:00.000Z'));
    assert.equal(M.toMillis({ seconds: 10, nanoseconds: 5e8 }), 10500);
    assert.equal(M.toMillis({ _seconds: 3, _nanoseconds: 0 }), 3000);
    assert.equal(M.toMillis({ toMillis: () => 42 }), 42);
    assert.equal(M.toMillis(null), 0);
    assert.equal(M.toMillis('nope'), 0);
  });

  it('last activity is the newest of the document and recipient times', () => {
    const doc = baseDoc({ recipients: [recipient('a', 'client', 'signed', { signed_at: '2026-03-01T00:00:00.000Z' })] });
    assert.equal(M.lastActivityAt(doc), Date.parse('2026-03-01T00:00:00.000Z'));
  });

  it('end of day for expiry', () => {
    const iso = M.endOfDayIso('2026-05-04');
    const d = new Date(iso);
    assert.equal(d.getFullYear(), 2026);
    assert.equal(d.getMonth(), 4);
    assert.equal(d.getDate(), 4);
    assert.equal(d.getHours(), 23);
    assert.equal(M.endOfDayIso(''), null);
    assert.equal(M.endOfDayIso('2026-13-99'), null);
  });
});

describe('filter and sort', () => {
  const docs = [
    baseDoc({ id: 'a', name: 'Website build', status: 'draft', kind: 'proposal', sent_at: null, created_at: '2026-02-10T12:00:00.000Z', recipients: [recipient('x', 'client', 'pending', { name: 'Jane Roe', email: 'jane@acme.com' })] }),
    baseDoc({ id: 'b', name: 'NDA', status: 'completed', kind: 'contract', sent_at: '2026-02-01T12:00:00.000Z' }),
    baseDoc({ id: 'c', name: 'Retainer', status: 'viewed', kind: 'agreement', sent_at: '2026-03-05T12:00:00.000Z', blocks: [sig('client'), pricing([{ id: 'p', name: 'Fee', quantity: 1, unit_price: 900 }])] }),
  ];

  it('by bucket, status, kind, search (name, contact, recipient) and date range', () => {
    const ids = (o) => M.filterDocuments(docs, o).map((d) => d.id);
    assert.deepEqual(ids({ bucket: 'drafts' }), ['a']);
    assert.deepEqual(ids({ bucket: 'waiting' }), ['c']);
    assert.deepEqual(ids({ status: 'completed' }), ['b']);
    assert.deepEqual(ids({ kind: 'agreement' }), ['c']);
    assert.deepEqual(ids({ q: 'acme.com' }), ['a']);
    assert.deepEqual(ids({ q: 'retain' }), ['c']);
    assert.deepEqual(ids({ q: 'Bob', contactName: (d) => (d.id === 'b' ? 'Bob Smith' : '') }), ['b']);
    assert.deepEqual(ids({ from: '2026-02-05', to: '2026-02-28' }), ['a']);
    assert.deepEqual(ids({ from: '2026-03-01' }), ['c']);
  });

  it('sorts by name, value and sent date, both ways', () => {
    assert.deepEqual(M.sortDocuments(docs, { key: 'name', dir: 'asc' }).map((d) => d.id), ['b', 'c', 'a']);
    assert.deepEqual(M.sortDocuments(docs, { key: 'value', dir: 'desc' })[0].id, 'c');
    assert.deepEqual(M.sortDocuments(docs, { key: 'sent', dir: 'desc' }).map((d) => d.id), ['c', 'a', 'b']);
    assert.deepEqual(M.sortDocuments(docs, { key: 'status', dir: 'asc' }).map((d) => d.id), ['a', 'c', 'b']);
  });

  it('templates: hides deleted ones, newest first, searchable', () => {
    const t = [
      { id: '1', name: 'NDA', updated_at: '2026-01-01T00:00:00Z' },
      { id: '2', name: 'Proposal', updated_at: '2026-02-01T00:00:00Z' },
      { id: '3', name: 'Old', deleted_at: '2026-02-02T00:00:00Z' },
    ];
    assert.deepEqual(M.filterTemplates(t).map((x) => x.id), ['2', '1']);
    assert.deepEqual(M.filterTemplates(t, 'nda').map((x) => x.id), ['1']);
  });
});

describe('new drafts', () => {
  const template = {
    id: 'tpl1', name: 'Service Agreement', kind: 'agreement',
    roles: DEFAULT_ROLES.map((r) => ({ ...r })),
    blocks: [newBlock('heading', { text: 'Hi {{contact.first_name}}' }), sig('client'), sig('company')],
    settings: { signing_order: 'sequential', reminders: { enabled: true, every_days: 2, max: 4 } },
  };
  const contact = { id: 'c1', first_name: 'Jane', last_name: 'Roe', email: 'jane@acme.com', phone: '+15550001' };

  it('from a template: contract fields, copied blocks, contact as the client recipient', () => {
    const d = M.buildDocumentDraft({ template, contact, accountId: 'acc1', agencyId: 'ag1', uid: 'u1', currency: 'inr', opportunityId: 'deal1', now: '2026-01-01T00:00:00.000Z' });
    assert.equal(d.status, 'draft');
    assert.equal(d.sub_account_id, 'acc1');
    assert.equal(d.agency_id, 'ag1');
    assert.equal(d.created_by, 'u1');
    assert.equal(d.created_at, '2026-01-01T00:00:00.000Z');
    assert.equal(d.template_id, 'tpl1');
    assert.equal(d.contact_id, 'c1');
    assert.equal(d.opportunity_id, 'deal1');
    assert.equal(d.name, 'Service Agreement');
    assert.equal(d.kind, 'agreement');
    assert.equal(d.signing_order, 'sequential');
    assert.deepEqual(d.reminders, { enabled: true, every_days: 2, max: 4 });
    assert.equal(d.payment.currency, 'INR');
    assert.equal(d.payment.enabled, false);
    assert.equal(d.recipients.length, 1);
    const [r] = d.recipients;
    assert.equal(r.role_id, 'client');
    assert.equal(r.contact_id, 'c1');
    assert.equal(r.name, 'Jane Roe');
    assert.equal(r.email, 'jane@acme.com');
    assert.equal(r.status, 'pending');
    assert.equal(r.order, 1);
    // blocks and roles are copies, never shared with the template
    d.blocks[0].text = 'changed';
    d.roles[0].label = 'changed';
    assert.equal(template.blocks[0].text, 'Hi {{contact.first_name}}');
    assert.equal(template.roles[0].label, 'Client');
    assert.ok(!JSON.stringify(d).includes('undefined'));
  });

  it('blank: default roles, a heading with the name', () => {
    const d = M.buildDocumentDraft({ name: '  Website deal ', contact, accountId: 'acc1' });
    assert.equal(d.name, 'Website deal');
    assert.equal(d.template_id, null);
    assert.deepEqual(d.roles.map((r) => r.id), ['client', 'company']);
    assert.equal(d.blocks[0].type, 'heading');
    assert.equal(d.blocks[0].text, 'Website deal');
    assert.equal(d.recipients[0].role_id, 'client');
  });

  it('duplicate: a fresh draft without signing data, server fields or the invoice', () => {
    const src = baseDoc({
      status: 'completed', field_values: { f: { value: 'x' } }, final_hash: 'abc', completed_at: 'x', reminder_count: 2,
      payment: { enabled: true, items: [{ name: 'Fee', quantity: 1, unit_price: 5 }], currency: 'USD', invoice_id: 'inv1', collect: 'after_signing' },
      recipients: [recipient('a', 'client', 'signed', { token_hash: 'secret', signed_at: 'x', viewed_at: 'y' })],
    });
    const d = M.duplicateDocumentData(src, { uid: 'u2', now: 'now' });
    assert.equal(d.status, 'draft');
    assert.equal(d.name, 'Agreement (copy)');
    assert.equal(d.created_by, 'u2');
    assert.equal(d.reminder_count, 0);
    for (const k of ['field_values', 'final_hash', 'completed_at', 'sent_at', 'voided_at']) assert.ok(!(k in d), k);
    assert.equal(d.payment.invoice_id, undefined);
    assert.equal(d.recipients[0].status, 'pending');
    assert.ok(!('token_hash' in d.recipients[0]));
    assert.ok(!('signed_at' in d.recipients[0]));
    assert.notEqual(d.recipients[0].id, 'a');
  });

  it('templates: blank, duplicate and save-as-template', () => {
    const b = M.blankTemplateData({ accountId: 'acc1', agencyId: 'ag1', uid: 'u1' });
    assert.equal(b.sub_account_id, 'acc1');
    assert.ok(fieldsForRole(b.blocks, 'client').some((f) => f.kind === 'signature'));
    const c = M.duplicateTemplateData({ ...b, name: 'X' });
    assert.equal(c.name, 'X (copy)');
    const t = M.templateFromDocument(baseDoc({ status: 'completed', field_values: { a: 1 } }));
    assert.ok(!('field_values' in t) && !('status' in t) && !('recipients' in t));
    assert.equal(t.settings.signing_order, 'parallel');
  });
});

describe('send form', () => {
  const draft = () => baseDoc({
    status: 'draft', sent_at: null,
    recipients: [{ id: 'r1', role_id: 'client', contact_id: 'c1', name: 'Jane Roe', email: 'jane@acme.com', phone: '', order: 1, status: 'pending', channel: 'email' }],
    blocks: [sig('client'), sig('company'), pricing([{ id: 'p', name: 'Fee', quantity: 2, unit_price: 250 }])],
  });

  it('starts with one row per role that signs, keeping the draft recipients', () => {
    const f = M.initialSendForm(draft());
    assert.deepEqual(f.recipients.map((r) => r.role_id), ['client', 'company']);
    assert.equal(f.recipients[0].name, 'Jane Roe');
    assert.equal(f.recipients[1].source, 'team');
    assert.equal(f.signing_order, 'parallel');
    assert.equal(f.payment_enabled, false);
  });

  it('prefills the client from the contact when the draft has no recipients', () => {
    const f = M.initialSendForm({ ...draft(), recipients: [] }, { contact: { id: 'c9', first_name: 'Ann', email: 'ann@x.com' } });
    assert.equal(f.recipients[0].contact_id, 'c9');
    assert.equal(f.recipients[0].email, 'ann@x.com');
  });

  it('reports missing details and blocks bad settings', () => {
    const doc = draft();
    const f = M.initialSendForm(doc);
    let issues = M.sendFormIssues(doc, f);
    assert.ok(issues.some((m) => /needs a name/.test(m)), issues.join('|'));
    f.recipients[1] = { ...f.recipients[1], name: 'Sam', email: 'not-an-email' };
    issues = M.sendFormIssues(doc, f);
    assert.ok(issues.includes('Sam needs a valid email.'));
    f.recipients[1].email = 'sam@co.com';
    assert.deepEqual(M.sendFormIssues(doc, f), []);
    assert.ok(M.sendFormIssues(doc, { ...f, expires_on: '2000-01-01' }).includes('Pick an expiry date in the future.'));
    assert.ok(M.sendFormIssues(doc, { ...f, reminders: { enabled: true, every_days: 0, max: 3 } }).some((m) => /every 1 to 30/.test(m)));
    assert.ok(M.sendFormIssues(doc, { ...f, recipients: [{ ...f.recipients[0], channel: 'sms', phone: '' }, f.recipients[1]] }).some((m) => /phone number/.test(m)));
    const noPricing = { ...doc, blocks: [sig('client'), sig('company')] };
    assert.ok(M.sendFormIssues(noPricing, { ...f, payment_enabled: true }).some((m) => /pricing table/.test(m)));
    assert.ok(M.sendFormIssues(doc, { ...f, recipients: [] }).includes('Add at least one recipient.'));
  });

  it('patch: order from the list position, payment from the pricing tables, expiry at the end of the day', () => {
    const doc = draft();
    const f = M.initialSendForm(doc);
    f.recipients[1] = { ...f.recipients[1], name: 'Sam', email: 'sam@co.com', user_id: 'u7' };
    const reordered = { ...f, recipients: M.moveItem(f.recipients, 1, 0), signing_order: 'sequential', payment_enabled: true, expires_on: '2099-06-30', message: '  Please sign  ', reminders: { enabled: true, every_days: '4', max: 2 } };
    const p = M.sendPatch(doc, reordered, { now: 'now' });
    assert.deepEqual(p.recipients.map((r) => [r.role_id, r.order, r.status]), [['company', 1, 'pending'], ['client', 2, 'pending']]);
    assert.equal(p.recipients[0].user_id, 'u7');
    assert.equal(p.recipients[0].contact_id, null);
    assert.equal(p.recipients[1].contact_id, 'c1');
    assert.equal(p.signing_order, 'sequential');
    assert.equal(p.message, 'Please sign');
    assert.deepEqual(p.reminders, { enabled: true, every_days: 4, max: 2 });
    assert.equal(new Date(p.expires_at).getDate(), 30);
    assert.equal(p.payment.enabled, true);
    assert.equal(M.pricingSummary(doc.blocks).total, 500);
    assert.deepEqual(Object.keys(p.payment).sort(), ['collect', 'currency', 'enabled', 'items']);
    assert.equal(p.payment.collect, 'after_signing');
    assert.deepEqual(p.payment.items, [{ product_id: null, name: 'Fee', quantity: 2, unit_price: 250 }]);
    assert.ok(!JSON.stringify(p).includes('undefined'));
    // payment stays off when the total is zero
    const zero = { ...doc, blocks: [sig('client'), sig('company'), pricing([])] };
    assert.equal(M.sendPatch(zero, { ...reordered }).payment.enabled, false);
  });

  it('moveItem ignores out-of-range moves', () => {
    assert.deepEqual(M.moveItem([1, 2, 3], 0, 2), [2, 3, 1]);
    assert.deepEqual(M.moveItem([1, 2, 3], 0, 5), [1, 2, 3]);
  });
});

describe('activity', () => {
  it('device from the user agent', () => {
    assert.equal(M.deviceFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'iPhone · Safari');
    assert.equal(M.deviceFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Edg/120.0'), 'Windows · Edge');
    assert.equal(M.deviceFromUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36'), 'Android phone · Chrome');
    assert.equal(M.deviceFromUserAgent(''), '');
  });

  it('describes events with the recipient, reason and device', () => {
    const byId = { r1: { id: 'r1', name: 'Jane' } };
    const viewed = M.describeEvent({ type: 'viewed', recipient_id: 'r1', user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15', at: '2026-01-01T00:00:00Z' }, byId);
    assert.equal(viewed.title, 'Viewed');
    assert.equal(viewed.who, 'Jane');
    assert.equal(viewed.device, 'Mac · Safari');
    const declined = M.describeEvent({ type: 'declined', recipient_id: 'r1', detail: { reason: 'Price too high' } }, byId);
    assert.equal(declined.detail, 'Price too high');
    assert.equal(M.describeEvent({ type: 'reminder' }).title, 'Reminder sent');
    assert.match(M.describeEvent({ type: 'paid', detail: { amount: 500, currency: 'USD' } }).title, /^Paid /);
    assert.deepEqual(M.sortEvents([{ id: 1, at: '2026-01-01' }, { id: 2, at: '2026-02-01' }]).map((e) => e.id), [2, 1]);
  });

  it('flattens server field values for the renderer', () => {
    assert.deepEqual(M.flattenFieldValues({ a: { value: 'x', recipient_id: 'r', at: 't' }, b: 'y' }), { a: 'x', b: 'y' });
  });
});

describe('starter templates', () => {
  const list = starterTemplates({ currency: 'eur' });

  it('are the Service Agreement, a Proposal with a pricing table and a Simple NDA', () => {
    assert.deepEqual(list.map((t) => t.key), STARTER_KEYS);
    assert.deepEqual(list.map((t) => t.name), ['Service Agreement', 'Proposal', 'Simple NDA']);
    const proposal = list.find((t) => t.key === 'proposal');
    const p = proposal.blocks.find((b) => b.type === 'pricing');
    assert.ok(p, 'proposal has a pricing table');
    assert.equal(p.currency, 'EUR');
    assert.ok(M.pricingSummary(proposal.blocks).total > 0);
  });

  it('use merge tags, have unique ids and a client signature; company signs where natural', () => {
    for (const t of list) {
      const json = JSON.stringify(t.blocks);
      assert.match(json, /\{\{contact\.(name|first_name)\}\}/, t.key);
      assert.match(json, /\{\{location\.name\}\}/, t.key);
      const ids = t.blocks.map((b) => b.id);
      assert.equal(new Set(ids).size, ids.length, `${t.key} block ids`);
      const fids = fieldsOf(t.blocks).map((f) => f.id);
      assert.equal(new Set(fids).size, fids.length, `${t.key} field ids`);
      assert.ok(fieldsForRole(t.blocks, 'client').some((f) => f.kind === 'signature'), `${t.key} client signature`);
      for (const f of fieldsOf(t.blocks)) assert.ok(t.roles.some((r) => r.id === f.role_id), `${t.key}: field role ${f.role_id}`);
    }
    assert.ok(fieldsForRole(list[0].blocks, 'company').some((f) => f.kind === 'signature'), 'service agreement: company signs');
    assert.ok(fieldsForRole(list[2].blocks, 'company').some((f) => f.kind === 'signature'), 'NDA: company signs');
  });

  it('can be sent once recipients are added (sendIssues passes)', () => {
    for (const t of list) {
      const roles = t.roles.filter((r) => fieldsForRole(t.blocks, r.id).length);
      const recipients = roles.map((r, i) => ({ id: `r${i}`, role_id: r.id, name: `Person ${i}`, email: `p${i}@x.com`, order: i + 1, status: 'pending', channel: 'email' }));
      assert.deepEqual(sendIssues({ name: t.name, blocks: t.blocks, roles: t.roles, recipients }), [], t.key);
    }
  });

  it('seed docs have fixed ids per sub-account and the template contract fields', () => {
    const docs = starterTemplateDocs({ accountId: 'acc1', agencyId: 'ag1', uid: 'u1', currency: 'USD', now: 'now' });
    assert.deepEqual(docs.map((d) => d.id), STARTER_KEYS.map((k) => starterTemplateId('acc1', k)));
    for (const { data } of docs) {
      assert.equal(data.sub_account_id, 'acc1');
      assert.equal(data.agency_id, 'ag1');
      assert.equal(data.created_by, 'u1');
      assert.ok(Array.isArray(data.blocks) && Array.isArray(data.roles));
      assert.ok(!JSON.stringify(data).includes('undefined'));
    }
  });
});
