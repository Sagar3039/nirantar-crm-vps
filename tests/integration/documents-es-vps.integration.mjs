/**
 * Page test: the Documents & Contracts screens in Spanish, against the REAL VPS API (vps-harness.mjs: Fastify app +
 * PostgreSQL). Fails when English interface text is left on a translated screen (spanish-check.mjs); the customer's
 * data (document and template names, roles, recipients, block text) stays as typed.
 * Covered (grows with each i18n/documents-* batch):
 *   the documents list (status buckets, columns, row status), the templates tab
 *   the new document window, the send window, a sent document's details drawer
 *   the editor (header, side panel, blocks)
 * The page frame (pages/account/AccountDocuments.jsx: title, tabs) is the account module's and is not mounted here.
 * Run: node tests/integration/documents-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/documents', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, waitFor, mount, unmount, api, finish, ACCOUNT, UID } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const load = async (p) => (await t.server.ssrLoadModule(p)).default;
const DocumentsList = await load('/src/components/documents/manage/DocumentsList.jsx');
const TemplatesTab = await load('/src/components/documents/manage/TemplatesTab.jsx');
const NewDocumentDialog = await load('/src/components/documents/manage/NewDocumentDialog.jsx');
const SendDocumentDialog = await load('/src/components/documents/manage/SendDocumentDialog.jsx');
const DocumentDetailDrawer = await load('/src/components/documents/manage/DocumentDetailDrawer.jsx');
const DocumentEditorRoute = await load('/src/components/documents/manage/DocumentEditorPage.jsx');
const { useLiveDocuments, useLiveTemplates } = await t.server.ssrLoadModule('/src/components/documents/manage/documentsData.js');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const contact = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const roles = [{ id: 'client', label: 'Client', color: '#2563eb' }];
const blocks = [
  { id: 'b1', type: 'heading', text: 'Implant agreement' },
  { id: 'b2', type: 'text', html: '<p>Treatment terms for Jane.</p>' },
  { id: 'b3', type: 'field', field: { id: 'f1', kind: 'signature', label: 'Signature', required: true, role_id: 'client' } },
];
const tpl = await api('POST', `${A}/document-templates`, { name: 'Implant agreement template', kind: 'contract', roles, blocks });
const draft = await api('POST', `${A}/documents`, { name: 'Implant agreement draft', kind: 'contract', status: 'draft', contact_id: contact.id, roles, blocks,
  recipients: [{ id: 'r1', role_id: 'client', contact_id: contact.id, name: 'Jane Doe', email: 'jane@example.com', order: 1, status: 'pending' }] });
const sentDoc = await api('POST', `${A}/documents`, { name: 'Implant agreement sent', kind: 'contract', status: 'draft', contact_id: contact.id, roles, blocks,
  recipients: [{ id: 'r1', role_id: 'client', contact_id: contact.id, name: 'Jane Doe', email: 'jane@example.com', order: 1, status: 'pending' }] });
// as the send would leave it (no real e-mail): status "sent", the recipient's link sent
await t.db.pool.query(`UPDATE app_documents SET doc = doc || $2::jsonb WHERE id = $1`, [sentDoc.id, JSON.stringify({ status: 'sent', sent_at: new Date().toISOString(),
  recipients: [{ id: 'r1', role_id: 'client', contact_id: contact.id, name: 'Jane Doe', email: 'jane@example.com', order: 1, status: 'sent', sent_at: new Date().toISOString() }] })]);
check('seed: a template and two documents are stored', Boolean(tpl?.id && draft?.id && sentDoc?.id), JSON.stringify({ tpl, draft, sentDoc }).slice(0, 300));

// The customer's data: may stay as typed.
const DATA = ['Jane Doe', 'Jane', 'Doe', 'jane@example.com', 'Implant agreement template', 'Implant agreement draft', 'Implant agreement sent',
  'Implant agreement', 'Treatment terms for Jane.', 'Client', 'Signature', 'Test Account', 'Test Owner', 'owner@example.com', 'Team Mate', 'mate@example.com', 'viewer@example.com'];
const noEnglish = (name, extraAllow = []) => {
  const left = englishLeft(document.body, { allow: [...DATA, ...extraAllow] });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const inRoute = (el, path = `/account/${ACCOUNT}/documents`, pattern = '/account/:accountId/documents') => h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: pattern, element: el }))), h(ConfirmHost));
const show = async (el, ...route) => { await unmount(); await mount(inRoute(el, ...route)); };
const info = { agencyId: 'ag1', currency: 'USD', name: 'Test Account' };
const noop = () => {};

function DocsHarness({ only }) {
  const docs = useLiveDocuments(ACCOUNT);
  const tpls = useLiveTemplates(ACCOUNT);
  const byName = (n) => docs.docs.find((d) => d.name === n) || null;
  if (only === 'list') return h(DocumentsList, { accountId: ACCOUNT, docs: docs.docs, loading: docs.loading, error: docs.error, onRetry: docs.retry, contactsById: { [contact.id]: contact }, canEdit: true, canCreate: true, uid: UID, onNew: noop, onOpen: noop, onDetails: noop, onSend: noop, onCreated: noop });
  if (only === 'templates') return h(TemplatesTab, { accountId: ACCOUNT, templates: tpls.templates, loading: tpls.loading, error: tpls.error, onRetry: tpls.retry, canEdit: true, canCreate: true, uid: UID, info, onUse: noop, onEdit: noop, onCreated: noop });
  if (only === 'new') return h(NewDocumentDialog, { open: true, onOpenChange: noop, accountId: ACCOUNT, templates: tpls.templates, templatesLoading: tpls.loading, info, uid: UID, onCreated: noop });
  if (only === 'send') return h(SendDocumentDialog, { open: Boolean(byName('Implant agreement draft')), onOpenChange: noop, accountId: ACCOUNT, doc: byName('Implant agreement draft'), info, onSent: noop });
  if (only === 'drawer') return h(DocumentDetailDrawer, { open: Boolean(byName('Implant agreement sent')), onOpenChange: noop, accountId: ACCOUNT, doc: byName('Implant agreement sent'), contactName: 'Jane Doe', canEdit: true, uid: UID, onOpenEditor: noop, onCreated: noop, onSend: noop });
  return null;
}

await act(async () => { await i18n.setLanguage('es'); });
await settle(5);
check('the page is in Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

/* ---- documents list ---- */
await show(h(DocsHarness, { only: 'list' }));
await waitFor(() => text().includes('Implant agreement draft'));
check('documents list: both documents listed as typed', text().includes('Implant agreement draft') && text().includes('Implant agreement sent'), text().slice(0, 500));
noEnglish('documents list');

/* ---- templates ---- */
await show(h(DocsHarness, { only: 'templates' }));
await waitFor(() => text().includes('Implant agreement template'));
noEnglish('templates tab');

/* ---- new document window ---- */
await show(h(DocsHarness, { only: 'new' }));
await waitFor(() => Boolean(document.querySelector('[role="dialog"]')));
await settle(5);
noEnglish('new document window');

/* ---- send window ---- */
await show(h(DocsHarness, { only: 'send' }));
await waitFor(() => Boolean(document.querySelector('[role="dialog"]')) && text().includes('Jane'));
await settle(5);
noEnglish('send window');

/* ---- details drawer of a sent document ---- */
await show(h(DocsHarness, { only: 'drawer' }));
await waitFor(() => Boolean(document.querySelector('[role="dialog"]')) && text().includes('Implant agreement sent'));
await settle(8);
noEnglish('details drawer');

/* ---- editor ---- */
await show(h(DocumentEditorRoute), `/account/${ACCOUNT}/documents/templates/${tpl.id}`, '/account/:accountId/documents/templates/:templateId');
await waitFor(() => Boolean(document.querySelector('input[aria-label]')) && text().includes('Treatment terms'), { tries: 120 });
await settle(10);
check('template editor: opens with the template blocks (no crash screen)', text().includes('Treatment terms') && !t.errors.some((e) => /Document editor crashed/.test(e)), text().slice(0, 400));
noEnglish('template editor');

await unmount();
await act(async () => { await i18n.setLanguage('en'); });
await finish();
