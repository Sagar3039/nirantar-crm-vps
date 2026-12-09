/**
 * Page test: the Conversations right-rail Associations panel (railPanels/AssociationsPanel.jsx), in Spanish, against
 * the REAL VPS API (vps-harness.mjs).
 *   empty: "Empresas (0)", "No hay ninguna empresa vinculada"
 *   add: link the contact to an existing company (searched on the server): contacts.company_id in PostgreSQL
 *   unlink (with the confirm window), then link a new company created in the same window
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-associations-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, toasts, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: AssociationsPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/AssociationsPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const acme = (await api('POST', `${A}/companies`, { name: 'Acme Dental', website: 'acme.example' })).company;
await api('POST', `${A}/companies`, { name: 'Zen Clinic' });
const companyOf = async () => (await db.pool.query('SELECT company_id FROM contacts WHERE sub_account_id = $1 AND id = $2', [ACCOUNT, jane.id])).rows[0]?.company_id || null;
const DATA = ['Acme Dental', 'acme.example', 'Zen Clinic', 'Bright Smiles'];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };
const dialog = () => document.querySelector('[role="dialog"]');

await act(async () => { await i18n.setLanguage('es'); });
await mount(h(t.React.Fragment, null, h(AssociationsPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => {} }), h(ConfirmHost)));
await waitFor(() => text().includes('No hay ninguna empresa vinculada'));
check('empty: title, "Empresas (0)", Add and the empty text', ['Empresas (0)', 'Agregar', 'No hay ninguna empresa vinculada'].every((s) => text().includes(s)), text().slice(0, 300));
noEnglish('empty panel');

await click(btn('Agregar'));
await waitFor(() => text().includes('Acme Dental') && text().includes('Zen Clinic'));
check('add: the window lists the companies', text().includes('Vincular una empresa'), text().slice(-400));
noEnglish('link window');
await typeInto(dialog().querySelector('input[type="search"]'), 'acme');
await waitFor(() => !text().includes('Zen Clinic') && Boolean([...dialog().querySelectorAll('[role="option"] button')].find((b) => b.textContent.trim() === 'Acme Dental')));
check('add: searched on the server', text().includes('Acme Dental') && !text().includes('Zen Clinic'));
await click([...dialog().querySelectorAll('[role="option"] button')].find((b) => b.textContent.trim() === 'Acme Dental'));
await click(btn('Vincular', dialog()));
await waitFor(async () => (await companyOf()) === acme.id);
check('add: contacts.company_id stored', (await companyOf()) === acme.id);
await waitFor(() => text().includes('Empresas (1)'));
check('add: listed, toast "Vinculado con Acme Dental"', text().includes('Empresas (1)') && text().includes('acme.example') && toasts.list.some((x) => x.message === 'Vinculado con Acme Dental'), text().slice(0, 300));
noEnglish('panel with a company');

await click(btn('Desvincular Acme Dental'));
await waitFor(() => text().includes('¿Desvincular Acme Dental?'));
await click([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent.trim() === 'Desvincular'));
await waitFor(async () => (await companyOf()) === null);
check('unlink: removed in PostgreSQL and the list', (await companyOf()) === null && text().includes('Empresas (0)'), text().slice(0, 300));

await click(btn('Agregar'));
await waitFor(() => Boolean(dialog()));
await click([...dialog().querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'Empresa nueva'));
await typeInto(dialog().querySelector('input:not([type="search"])'), 'Bright Smiles');
await click(btn('Vincular', dialog()));
await waitFor(() => text().includes('Bright Smiles') && text().includes('Empresas (1)'));
const newId = await companyOf();
const created = newId ? (await db.pool.query('SELECT name FROM companies WHERE sub_account_id = $1 AND id = $2', [ACCOUNT, newId])).rows[0] : null;
check('new company: created and linked', created?.name === 'Bright Smiles', JSON.stringify(created));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
