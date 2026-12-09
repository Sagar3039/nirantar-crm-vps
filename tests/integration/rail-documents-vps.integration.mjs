/**
 * Page test: the Conversations right-rail Documents panel (railPanels/DocumentsPanel.jsx), in Spanish, against the
 * REAL VPS API (vps-harness.mjs). Nothing is sent.
 *   empty: "Aún no hay documentos"; another contact's document never shows
 *   add: a document from a template, prefilled with this contact; stored for this contact; the send window opens next
 *   the list (status), "Buscar por nombre de documento", opening a draft opens the send window again
 *   Files: the contact's uploaded files and links (ContactFile, lib/contactFiles.js shared with the contact page):
 *   empty, upload a file (the real upload route), add a link, open, delete with the confirm; another contact's not shown
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-documents-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { w, h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, finish, openMenu, menuItem, toasts, ACCOUNT } = t;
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


// ---- Files: uploads and links (ContactFile), the same records as the contact page ----
// The upload goes through XMLHttpRequest (progress): answered by the real API, like fetch in vps-harness.mjs.
class FakeXHR {
  constructor() { this.upload = {}; this.headers = {}; }
  open(method, url) { this.method = method; this.url = new URL(url); }
  setRequestHeader(k, v) { this.headers[k.toLowerCase()] = v; }
  async send(blob) {
    const payload = Buffer.from(await blob.arrayBuffer());
    this.upload.onprogress?.({ lengthComputable: true, loaded: payload.length, total: payload.length });
    const r = await t.app.inject({ method: this.method, url: this.url.pathname + this.url.search, headers: this.headers, payload });
    this.status = r.statusCode; this.responseText = r.body; this.onload?.();
  }
}
globalThis.XMLHttpRequest = w.XMLHttpRequest = FakeXHR;
const filesOf = async (id) => (await db.pool.query("SELECT doc FROM account_records WHERE sub_account_id = $1 AND collection = 'ContactFile' AND doc->>'contact_id' = $2", [ACCOUNT, id])).rows.map((r) => r.doc);
await api('POST', `${A}/records/ContactFile`, { record: { contact_id: other.id, title: 'File of someone else', url: 'https://example.com/x.pdf', source: 'link', category: 'Other' } });
const filesBox = () => document.querySelector('[data-testid="rail-files"]');
await waitFor(() => filesBox()?.textContent.includes('Aún no hay archivos'));
check('files: the "Archivos" section, empty, under Documentos y contratos', filesBox()?.textContent.includes('Archivos') && text().indexOf('Documentos y contratos') < text().indexOf('Aún no hay archivos') && !text().includes('File of someone else'), filesBox()?.textContent);

await openMenu(document.querySelector('[data-testid="rail-files-add"]'));
check('files: Add offers "Subir archivo" and "Agregar enlace"', Boolean(menuItem('Subir archivo')) && Boolean(menuItem('Agregar enlace')));
await click(menuItem('Subir archivo'));
await waitFor(() => Boolean(document.querySelector('[data-testid="rail-file-input"]')));
noEnglish('upload window', [docName]);
const input = document.querySelector('[data-testid="rail-file-input"]');
Object.defineProperty(input, 'files', { value: [new w.File(['%PDF-1.4 x-ray report'], 'xray-report.pdf', { type: 'application/pdf' })], configurable: true });
await act(async () => { input.dispatchEvent(new w.Event('change', { bubbles: true })); });
await click(btn('Subir archivo', document.querySelector('[role="dialog"]')));
await waitFor(async () => (await filesOf(jane.id)).length === 1);
const up = (await filesOf(jane.id))[0];
check('upload: stored in the file store and as a ContactFile of Jane', up?.source === 'file' && up?.title === 'xray-report.pdf' && up?.vps_file === true && String(up?.storage_path || '').includes(`contacts/${jane.id}`), JSON.stringify(up));
await waitFor(() => filesBox()?.textContent.includes('xray-report.pdf') && !document.querySelector('[role="dialog"]'));
check('upload: listed with size and toast "Archivo subido"', filesBox().textContent.includes('xray-report.pdf') && /\d+[.,]?\d* ?kB/.test(filesBox().textContent) && toasts.list.some((x) => x.message === 'Archivo subido'), filesBox().textContent);

await openMenu(document.querySelector('[data-testid="rail-files-add"]'));
await click(menuItem('Agregar enlace'));
await waitFor(() => Boolean(document.querySelector('[data-testid="rail-file-url"]')));
await typeInto(document.querySelector('[data-testid="rail-file-url"]'), 'drive.example.com/plan');
await typeInto(document.querySelector('[data-testid="rail-file-title"]'), 'Treatment plan');
await act(async () => { const sel = document.querySelector('[data-testid="rail-file-category"]'); sel.value = 'Proposal'; sel.dispatchEvent(new w.Event('change', { bubbles: true })); });
await click(btn('Guardar enlace', document.querySelector('[role="dialog"]')));
await waitFor(async () => (await filesOf(jane.id)).length === 2);
const link = (await filesOf(jane.id)).find((f) => f.source === 'link');
check('link: saved with https:// and its category', link?.url === 'https://drive.example.com/plan' && link?.category === 'Proposal', JSON.stringify(link));
await waitFor(() => filesBox()?.textContent.includes('Treatment plan'));
const linkRow = [...document.querySelectorAll('[data-testid="rail-file-row"]')].find((r) => r.textContent.includes('Treatment plan'));
check('link: listed as "Propuesta · Enlace", opens in a new tab', linkRow?.textContent.includes('Propuesta · Enlace') && linkRow.querySelector('[data-testid="rail-file-open"]')?.getAttribute('href') === 'https://drive.example.com/plan' && linkRow.querySelector('[data-testid="rail-file-open"]')?.getAttribute('target') === '_blank', linkRow?.textContent);
noEnglish('panel with files', [docName, 'xray-report.pdf', 'Treatment plan', 'owner@example.com']);

await click(linkRow.querySelector('[data-testid="rail-file-delete"]'));
await waitFor(() => text().includes('¿Eliminar este documento?'));
await click([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent.trim() === 'Eliminar documento'));
await waitFor(async () => (await filesOf(jane.id)).length === 1);
await waitFor(() => !filesBox()?.textContent.includes('Treatment plan'));
check('delete: removed from PostgreSQL and the list, toast "Documento eliminado"', (await filesOf(jane.id)).length === 1 && toasts.list.some((x) => x.message === 'Documento eliminado'));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
