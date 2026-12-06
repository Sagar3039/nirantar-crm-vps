/**
 * Integration test: the document / template editor (DocumentEditorPage) mounted in jsdom against the REAL VPS API
 * (vps-harness.mjs: Fastify app + PostgreSQL). QA round 3 found every autosave failing on production with
 * "No sub-account is selected." (the save callback kept the record of the first render, which is null while loading),
 * so no template edit was ever saved. What a person sees and what reaches PostgreSQL:
 *   renaming a template autosaves: the new name is stored, the header says "Saved", no "Not saved"
 * Run: node tests/integration/documents-editor-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/documents/templates/x', quietErrors: ['not wrapped in act'] }); // autosave timers and the lazy editor finish outside act()
const { h, check, text, typeInto, waitFor, mount, api, db, settle, finish, ACCOUNT } = t;
const { default: DocumentEditorRoute } = await t.server.ssrLoadModule('/src/components/documents/manage/DocumentEditorPage.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const { id } = await api('POST', `${A}/document-templates`, {
  name: 'QA Template', kind: 'contract',
  roles: [{ id: 'client', name: 'Client', color: '#2563eb' }],
  blocks: [{ id: 'b1', type: 'heading', text: 'QA Template' }, { id: 'b2', type: 'text', html: '<p>Hello</p>' }],
});
const nameOf = async () => (await db.pool.query('SELECT doc FROM app_document_templates WHERE id = $1', [id])).rows[0]?.doc?.name;

await mount(h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/documents/templates/${id}`] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/documents/templates/:templateId', element: h(DocumentEditorRoute) }))));
const nameBox = () => document.querySelector('input[aria-label="Template name"]');
await waitFor(() => Boolean(nameBox()));
check('editor: opens the template', Boolean(nameBox()) && nameBox().value === 'QA Template', text().slice(0, 300));

await typeInto(nameBox(), 'QA Template Renamed');
await waitFor(async () => (await nameOf()) === 'QA Template Renamed', { tries: 120 });
check('autosave: the new name is stored', (await nameOf()) === 'QA Template Renamed', String(await nameOf()));
await settle(10);
const header = [...document.querySelectorAll('button, span, [role=status]')].map((b) => (b.getAttribute('aria-label') || b.textContent || '').trim());
check('autosave: no "Not saved" state', !header.some((x) => /^Not saved/.test(x)), header.filter((x) => /sav/i.test(x)).join(' | '));
check('autosave: no "No sub-account is selected." error', !t.errors.some((e) => /No sub-account is selected/.test(e)), t.errors.join(' | '));
await finish();
