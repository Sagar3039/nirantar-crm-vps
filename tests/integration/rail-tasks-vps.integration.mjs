/**
 * Page test: the Conversations right-rail Tasks panel (railPanels/TasksPanel.jsx), in Spanish, against the REAL VPS
 * API (vps-harness.mjs: Fastify app + PostgreSQL).
 *   empty: a contact without tasks says so; another contact's task never shows
 *   add: the Tasks page's window (TaskDrawer) opens as "Nueva tarea" with the contact linked; the task is stored for this contact
 *   complete (checkbox, through /tasks/batch), the Open / Done filter, "Buscar por título" (searched on the server), delete
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-tasks-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, toasts, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: TasksPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/TasksPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person' })).contact;
await api('POST', `${A}/activities`, { activity: { type: 'task', title: 'Task of someone else', contact_id: other.id, status: 'pending' } });
const DATA = ['Jane Doe', 'Jane', 'Doe', 'jane@example.com', 'Test Owner', 'owner@example.com', 'Team Mate', 'mate@example.com', 'viewer@example.com', 'Send the implant quote'];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };
const tasksOf = async (id) => (await db.pool.query("SELECT id, title, status, data FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND type = 'task'", [ACCOUNT, id])).rows;

await act(async () => { await i18n.setLanguage('es'); });
await mount(h(t.React.Fragment, null, h(TasksPanel, { accountId: ACCOUNT, contactId: jane.id, contact: jane, onClose: () => {} }), h(ConfirmHost)));
await waitFor(() => text().includes('No hay tareas'));
check('empty: title, filters, search and "No hay tareas"', ['Tareas', 'Abiertas', 'Hechas', 'Todas', 'No hay tareas', 'Agregar'].every((s) => text().includes(s)), text().slice(0, 300));
check('empty: search box "Buscar por título"', document.querySelector('input[type="search"]')?.getAttribute('placeholder') === 'Buscar por título');
check('empty: the other contact\'s task is not shown', !text().includes('Task of someone else'));
noEnglish('empty panel');

await click(btn('Agregar'));
await waitFor(() => text().includes('Nueva tarea'));
check('add: the window opens as "Nueva tarea" with the contact linked', text().includes('Nueva tarea') && text().includes('Jane Doe'), text().slice(-600));
noEnglish('task window');
await typeInto(document.querySelector('input[placeholder="p. ej., Devolver la llamada sobre la propuesta"]'), 'Send the implant quote');
await click(btn('Guardar tarea'));
await waitFor(() => text().includes('Send the implant quote') && !text().includes('Nueva tarea'));
let rows = await tasksOf(jane.id);
check('add: stored in PostgreSQL for this contact', rows.length === 1 && rows[0].title === 'Send the implant quote', JSON.stringify(rows));
check('add: listed, toast "Tarea creada"', text().includes('Send the implant quote') && toasts.list.some((x) => x.message === 'Tarea creada'), JSON.stringify(toasts.list.slice(-2)));
noEnglish('panel with a task');

const box = document.querySelector('input[type="search"]');
await typeInto(box, 'zzz');
await waitFor(() => text().includes('Nada coincide con tu búsqueda.'));
check('search: no match (searched on the server)', text().includes('Nada coincide con tu búsqueda.'));
await typeInto(box, 'implant');
await waitFor(() => text().includes('Send the implant quote'));
check('search: a match is listed', text().includes('Send the implant quote'));

const cb = document.querySelector('input[type="checkbox"][aria-label="Marcar Send the implant quote como hecha"]');
check('complete: the checkbox is labelled in Spanish', Boolean(cb));
await click(cb);
await waitFor(async () => (await tasksOf(jane.id))[0]?.status === 'completed' || (await tasksOf(jane.id))[0]?.data?.completed === true);
rows = await tasksOf(jane.id);
check('complete: stored as done', rows[0]?.status === 'completed' || rows[0]?.data?.completed === true, JSON.stringify(rows[0]));
await waitFor(() => !text().includes('Send the implant quote'));
check('complete: gone from "Abiertas"', !text().includes('Send the implant quote'), text().slice(0, 300));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'Hechas'));
await waitFor(() => text().includes('Send the implant quote'));
check('filter "Hechas": the done task is listed', text().includes('Send the implant quote'));

await click(btn('Eliminar Send the implant quote'));
await waitFor(() => text().includes('¿Eliminar esta tarea?'));
await click([...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent.trim() === 'Eliminar tarea'));
await waitFor(async () => (await tasksOf(jane.id)).length === 0);
check('delete: removed from PostgreSQL and the list', (await tasksOf(jane.id)).length === 0 && !text().includes('Send the implant quote'));

await act(async () => { await i18n.setLanguage('en'); });
await finish();
