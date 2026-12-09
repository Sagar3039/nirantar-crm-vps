/**
 * Page test: the Conversations right-rail Documents panel (railPanels/DocumentsPanel.jsx), in Spanish, against the
 * REAL VPS API (vps-harness.mjs). Nothing is sent.
 *   empty: "Aún no hay documentos"; another contact's document never shows
 *   add: a document from a template, prefilled with this contact; stored for this contact; the send window opens next
 *   the list (status), "Buscar por nombre de documento", opening a draft opens the send window again
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-documents-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: DocumentsPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/DocumentsPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person', email: 'other@example.com' })).contact;
const roles = [{ id: 'client', label: 'Client', color: '#2563eb' }];
const blocks = [{ id: 'b1', type: 'heading', text: 'Implant agreement' }, { id: 'b2', type: 'field', field: { id: 'f1', kind: 'signature', label: 'Signature', required: true, role_id: 'client' } }];
await api('POST', `${A}/document-templates`, { name: 'Implant agreement template', kind: 'contract', roles, blocks });
await api('POST', `${A}/documents`, { name: 'Document of someone else', kind: 'contract', status: 'draft', contact_id: other.id, roles, blocks, recipients: [] });
const docsOf = async (id) => (await db.pool.query("SELECT id, doc FROM app_documents WHERE sub_account_id = $1 AND doc->>'contact_id' = $2", [ACCOUNT, id])).rows;
const templateNames = async () => (await db.pool.query('SELECT doc FROM app_document_templates WHERE sub_account_id = $1', [ACCOUNT])).rows.map((r) => r.doc?.name).filter(Boolean);
const DATA = ['Jane Doe', 'Jane', 'Doe', 'jane@example.com', 'Implant agreement template', 'Implant agreement', 'Client', 'Signature', 'Test Owner', 'owner@example.com', 'Test Account', 'Team Mate', 'mate@example.com', 'viewer@example.com'];
const noEnglish = async (name, extra = []) => { const left = englishLeft(document.body, { allow: [...DATA, ...(await templateNames()), ...extra] }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };

await act(async () => { await i18n.setLanguage('es'); });
await mount(h(t.React.Fragment, null, h(MemoryRouter, null, h(DocumentsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} })), h(ConfirmHost)));
await waitFor(() => text().includes('Aún no hay documentos'));
check('empty: title, Add and "Aún no hay documentos"', ['Agregar', 'Aún no hay documentos'].every((s) => text().includes(s)), text().slice(0, 300));
check('empty: "Buscar por nombre de documento"', document.querySelector('input[type="search"]')?.getAttribute('placeholder') === 'Buscar por nombre de documento');
check('empty: another contact\'s document is not shown', !text().includes('Document of someone else'));
await noEnglish('empty panel');

await click(btn('Agregar'));
await waitFor(() => text().includes('Nuevo documento') && text().includes('Implant agreement template'));
const tpl = [...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.includes('Implant agreement template'));
check('add: the template is offered', Boolean(tpl));
await click(tpl);
check('add: the window is prefilled with Jane', text().includes('Jane Doe'), text().slice(-500));
await noEnglish('new document window');
await click(btn('Crear documento'));
await waitFor(async () => (await docsOf(jane.id)).length === 1);
const docs = await docsOf(jane.id);
check('add: stored as a draft for this contact', docs.length === 1 && docs[0].doc?.status === 'draft', JSON.stringify(docs.map((d) => [d.doc?.name, d.doc?.status])));
const docName = docs[0]?.doc?.name || '';
await waitFor(() => text().includes(`Enviar "${docName}"`));
check('add: the send window opens next', text().includes(`Enviar "${docName}"`) && text().includes('Enviar documento'), text().slice(-500));
await noEnglish('send window', [docName]);
await click(btn('Cancelar', document.querySelector('[role="dialog"]')));
await waitFor(() => !document.querySelector('[role="dialog"]') && text().includes(docName));
check('list: the draft is listed with its status', text().includes(docName) && text().includes('Borrador'), text().slice(0, 400));
await noEnglish('panel with a document', [docName]);

const search = document.querySelector('input[type="search"]');
await typeInto(search, 'zzz');
check('search: no match', text().includes('Nada coincide con tu búsqueda.'));
await typeInto(search, 'implant');
check('search: by document name', text().includes(docName));

await click([...document.querySelectorAll('ul button')].find((b) => b.textContent.includes(docName)));
await waitFor(() => text().includes(`Enviar "${docName}"`));
check('open: a draft opens the send window', text().includes(`Enviar "${docName}"`));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
