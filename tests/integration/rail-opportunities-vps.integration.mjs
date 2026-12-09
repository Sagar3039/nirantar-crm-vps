/**
 * Page test: the Conversations right-rail Opportunities panel (railPanels/OpportunitiesPanel.jsx: the contact page's
 * Opportunities section in the narrow panel), in Spanish, against the REAL VPS API (vps-harness.mjs).
 *   empty: "Aún no hay oportunidades"; another contact's deal never shows
 *   add: the Opportunities page's window, prefilled with this contact; the deal is stored for this contact
 *   inline stage change: the stage menu under an open deal moves it in PostgreSQL
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-opportunities-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { w, h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, toasts, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: OpportunitiesPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/OpportunitiesPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const pipes = (await api('GET', `${A}/pipelines`)).pipelines;
const P = pipes.find((p) => p.is_default) || pipes[0];
const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person' })).contact;
await api('POST', `${A}/deals`, { pipeline_id: P.id, title: 'Deal of someone else', value: 10, stage_id: P.stages[0].id, contact_id: other.id });
const DATA = ['Jane Doe', 'Jane', 'Doe', 'jane@example.com', 'Implant plan', 'Test Owner', 'owner@example.com', 'Team Mate', 'mate@example.com', 'viewer@example.com',
  ...pipes.flatMap((p) => [p.name, ...(p.stages || []).map((s) => s.name)])];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };
const dealsOf = async (id) => (await db.pool.query('SELECT id, title, stage_id, pipeline_id FROM deals WHERE sub_account_id = $1 AND contact_id = $2', [ACCOUNT, id])).rows;

await act(async () => { await i18n.setLanguage('es'); });
let closed = 0;
await mount(h(t.React.Fragment, null, h(MemoryRouter, null, h(OpportunitiesPanel, { accountId: ACCOUNT, contactId: jane.id, onClose: () => { closed++; } })), h(ConfirmHost)));
await waitFor(() => text().includes('Aún no hay oportunidades'));
check('empty: heading, Add and "Aún no hay oportunidades"', ['Oportunidades', 'Agregar oportunidad', 'Aún no hay oportunidades'].every((s) => text().includes(s)), text().slice(0, 300));
check('empty: the other contact\'s deal is not shown', !text().includes('Deal of someone else'));
noEnglish('empty panel');

await click(btn('Agregar oportunidad'));
await waitFor(() => Boolean(document.querySelector('#opp-name')));
check('add: the opportunity window opens prefilled with Jane', Boolean(document.querySelector('#opp-name')) && text().includes('Jane'), text().slice(-500));
await typeInto(document.querySelector('#opp-name'), 'Implant plan');
const value = document.querySelector('#opp-value');
if (value) await typeInto(value, '1500');
await click(btn('Crear oportunidad'));
await waitFor(async () => (await dealsOf(jane.id)).length === 1);
let deals = await dealsOf(jane.id);
check('add: stored in PostgreSQL for this contact', deals.length === 1 && deals[0].title === 'Implant plan', JSON.stringify(deals));
await waitFor(() => text().includes('Implant plan') && !document.querySelector('#opp-name'));
check('add: listed with its pipeline and stage, toast "Oportunidad creada"', text().includes('Implant plan') && text().includes(P.stages[0].name) && toasts.list.some((x) => x.message === 'Oportunidad creada'), JSON.stringify(toasts.list.slice(-2)));
noEnglish('panel with a deal');

const menu = document.querySelector('select[aria-label="Etapa de Implant plan"]');
check('stage: a Spanish-labelled stage menu under the open deal', Boolean(menu));
if (menu) {
  await act(async () => { menu.value = P.stages[1].id; menu.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await waitFor(async () => (await dealsOf(jane.id))[0]?.stage_id === P.stages[1].id);
}
deals = await dealsOf(jane.id);
check('stage: moved in PostgreSQL', deals[0]?.stage_id === P.stages[1].id, JSON.stringify(deals[0]));
await waitFor(() => toasts.list.some((x) => x.message === 'Oportunidad actualizada'));
check('stage: toast "Oportunidad actualizada"', toasts.list.some((x) => x.message === 'Oportunidad actualizada'), JSON.stringify(toasts.list.slice(-2)));

await click(btn('Cerrar panel'));
check('close: onClose called', closed === 1);
await act(async () => { await i18n.setLanguage('en'); });
await finish();
