/**
 * Page test: the Conversations right-rail Notes panel (railPanels/NotesPanel.jsx), in Spanish, against the REAL VPS
 * API (vps-harness.mjs: Fastify app + PostgreSQL).
 *   empty: a contact without notes says so
 *   add: the note is stored in PostgreSQL for this contact and listed with its author; another contact's note never shows
 *   search, edit, delete (with the confirm window)
 *   no English interface text left (spanish-check.mjs)
 * Run: node tests/integration/rail-notes-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, toasts, finish, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const { default: NotesPanel } = await t.server.ssrLoadModule('/src/components/conversations/railPanels/NotesPanel.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const A = `/v1/accounts/${ACCOUNT}`;

const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const other = (await api('POST', `${A}/contacts`, { first_name: 'Other', last_name: 'Person' })).contact;
await api('POST', `${A}/activities`, { activity: { type: 'note', description: 'Note of someone else', contact_id: other.id } });
const DATA = ['Test Owner', 'owner@example.com', 'Call back after the implant review', 'Call back after the implant review (edited)'];
const noEnglish = (name) => { const left = englishLeft(document.body, { allow: DATA }); check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 6))); };
const notesOf = async (id) => (await db.pool.query("SELECT body, data FROM activities WHERE sub_account_id = $1 AND contact_id = $2 AND type = 'note'", [ACCOUNT, id])).rows;

await act(async () => { await i18n.setLanguage('es'); });
let closed = 0;
await mount(h(t.React.Fragment, null, h('div', { style: { height: '600px' } }, h(NotesPanel, { accountId: ACCOUNT, contactId: jane.id, conversationId: jane.id, onClose: () => { closed++; } })), h(ConfirmHost)));
await waitFor(() => text().includes('Aún no hay notas'));
check('empty: "Aún no hay notas", title and Add', ['Notas', 'Aún no hay notas', 'Agregar'].every((s) => text().includes(s)), text().slice(0, 300));
check('empty: the other contact\'s note is not shown', !text().includes('Note of someone else'));
noEnglish('empty panel');

await click(btn('Agregar'));
const box = document.querySelector('textarea[aria-label="Nueva nota"]');
check('add: the note box opens', Boolean(box));
await typeInto(box, 'Call back after the implant review');
await click(btn('Guardar nota'));
await waitFor(() => text().includes('Call back after the implant review') && !document.querySelector('textarea[aria-label="Nueva nota"]'));
const stored = await notesOf(jane.id);
check('add: stored in PostgreSQL for this contact', stored.length === 1 && (stored[0].body || stored[0].data?.description) === 'Call back after the implant review', JSON.stringify(stored));
check('add: listed with the author and toast "Nota guardada"', text().includes('Test Owner') && toasts.list.some((x) => x.message === 'Nota guardada'), JSON.stringify(toasts.list.slice(-2)) + text().slice(0, 300));
check('add: count shows (1)', text().includes('(1)'), text().slice(0, 200));
noEnglish('panel with a note');

const search = document.querySelector('input[type="search"]');
check('search: "Buscar notas" box', search?.getAttribute('placeholder') === 'Buscar notas');
await typeInto(search, 'zzz');
await settle(3);
check('search: no match says so', text().includes('Nada coincide con tu búsqueda.'), text().slice(0, 300));
await typeInto(search, 'implant');
await settle(3);
check('search: a match is listed', text().includes('Call back after the implant review'));

await click(btn('Editar nota'));
const editBox = document.querySelector('textarea[aria-label="Editar nota"]');
await typeInto(editBox, 'Call back after the implant review (edited)');
await click(btn('Guardar nota'));
await waitFor(async () => ((await notesOf(jane.id))[0]?.body || (await notesOf(jane.id))[0]?.data?.description) === 'Call back after the implant review (edited)');
check('edit: saved', text().includes('(edited)') && toasts.list.some((x) => x.message === 'Nota actualizada'), text().slice(0, 300));

await click(btn('Eliminar nota'));
await waitFor(() => Boolean(document.querySelector('[role="alertdialog"], [role="dialog"]')));
check('delete: confirm window in Spanish', text().includes('¿Eliminar esta nota?'), text().slice(-300));
const confirmBtn = [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((b) => b.textContent.trim() === 'Eliminar nota');
await click(confirmBtn);
await waitFor(async () => (await notesOf(jane.id)).length === 0);
check('delete: removed from PostgreSQL and the list', (await notesOf(jane.id)).length === 0 && !text().includes('(edited)'), text().slice(0, 300));

await click(btn('Cerrar panel'));
check('close: onClose called', closed === 1);
await act(async () => { await i18n.setLanguage('en'); });
await finish();
