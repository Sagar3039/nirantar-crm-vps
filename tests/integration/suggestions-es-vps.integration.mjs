/**
 * Page test: the suggestions channel in Spanish, against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL;
 * the `ideas` callable at POST /v1/callables/ideas). Fails when English interface text is left on a translated screen
 * (spanish-check.mjs); what people wrote (titles, descriptions, keywords, comments, notes, the team's reply) and their
 * names stay as typed.
 * Covered: the board (tabs, filters, rows, popular keywords, "Cómo funciona"), the empty board, a suggestion's page
 *   (status timeline, the team's reply, comments, buttons), the form (new and edit), the team's drawer and its merge
 *   dialog.
 * Run: node tests/integration/suggestions-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/suggestions', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, waitFor, mount, unmount, api, finish, signInAs, ACCOUNT } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const load = async (p) => (await t.server.ssrLoadModule(p)).default;
const SuggestionsBoard = await load('/src/components/suggestions/SuggestionsBoard.jsx');
const SuggestionFormDialog = await load('/src/components/suggestions/SuggestionFormDialog.jsx');
const TeamSuggestionDrawer = await load('/src/components/suggestions/team/TeamSuggestionDrawer.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');

// a platform admin for the team's console (the API reads people from the user documents)
const { USERS } = await t.imp('test/helpers/fixtures.js');
const tenancy = await t.imp('src/repo/tenancy.js');
USERS.platform = { status: 'active', role: 'platform_admin', email: 'team@example.com', full_name: 'Platform Team' };
await tenancy.upsertUserDoc(t.db.pool, 'platform', USERS.platform);
const ideas = (body, uid) => api('POST', '/v1/callables/ideas', body, uid);
const first = (await ideas({ action: 'create', title: 'Outlook calendar sync', body: 'Meetings should show up both ways.', category: 'calendars', tags: ['outlook', 'calendars'] })).idea;
const second = (await ideas({ action: 'create', title: 'Bulk edit opportunities', body: 'Change one field on many deals.', category: 'opportunities', tags: ['bulk-edit'] }, 'teammate')).idea;
await ideas({ action: 'comment', ideaId: first.id, body: 'We need this for our clinic.' }, 'teammate');
await ideas({ action: 'admin_update', ideaId: first.id, changes: { status: 'planned' }, note: 'Scheduled for January.' }, 'platform');
await ideas({ action: 'admin_reply', ideaId: first.id, body: 'Thanks, we are on it.' }, 'platform');
await ideas({ action: 'admin_note', ideaId: first.id, body: 'Check the Graph API quota.' }, 'platform');
const full = (await ideas({ action: 'admin_get', ideaId: first.id }, 'platform')).idea;

// What people wrote and their names: may stay as typed.
const DATA = ['Outlook calendar sync', 'Bulk edit opportunities', 'Meetings should show up both ways.', 'Change one field on many deals.',
  'outlook', 'calendars', 'bulk-edit', 'We need this for our clinic.', 'Scheduled for January.', 'Thanks, we are on it.',
  'Check the Graph API quota.', 'Test Owner', 'Team Mate', 'owner@example.com', 'mate@example.com', 'Platform Team', 'team@example.com', full.author, full.page_path, full.app_version,
  ...(full.comments?.items || []).map((c) => c.author)].filter(Boolean);

const inRoute = (el, entry = `/account/${ACCOUNT}/suggestions`) => h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [entry] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/suggestions', element: el }))), h(ConfirmHost));
const noEnglish = (name, extraAllow = []) => {
  const left = englishLeft(document.body, { allow: [...DATA, ...extraAllow] });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const show = async (el, entry) => { await unmount(); await mount(inRoute(el, entry)); };

await act(async () => { await i18n.setLanguage('es'); await i18n.default.loadNamespaces(['suggestions', 'lib']); });
await settle(5);
check('the page is in Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

/* ---- the board ---- */
await show(h(SuggestionsBoard));
await waitFor(() => text().includes('Bulk edit opportunities'));
check('board: Spanish title, button, tabs, filters and help', ['Sugerencias', 'Sugerir una mejora', 'Todas', 'Mis publicaciones', 'Mis votos', 'Cualquier estado', 'Cualquier categoría', 'Tendencia', 'Palabras clave populares', 'Cómo funciona'].every((s) => text().includes(s)), text().slice(0, 600));
check('board: rows as typed, status and category labels in Spanish', ['Outlook calendar sync', 'Planificada', 'Nueva', 'Calendarios', 'Oportunidades'].every((s) => text().includes(s)), text().slice(0, 600));
noEnglish('board');

await show(h(SuggestionsBoard), `/account/${ACCOUNT}/suggestions?view=voted&q=zzzz`);
await waitFor(() => text().includes('Ninguna sugerencia coincide'));
check('board: empty search says so in Spanish', text().includes('Ninguna sugerencia coincide') && Boolean(btn('Borrar filtros')), text().slice(0, 400));
noEnglish('empty board', ['zzzz']);

/* ---- a suggestion's page ---- */
await show(h(SuggestionsBoard), `/account/${ACCOUNT}/suggestions?s=${first.id}`);
await waitFor(() => text().includes('We need this for our clinic.'));
check('detail: Spanish buttons, sections and the team badge; the text as typed', ['Todas las sugerencias', 'Copiar enlace', 'Dejar de recibir novedades', 'Estado', 'Comentarios', 'Agregar un comentario', 'Publicar comentario', 'Equipo de Inasuitcase', 'Scheduled for January.', 'Thanks, we are on it.'].every((s) => text().includes(s)), text().slice(0, 800));
noEnglish('detail');

/* ---- the form ---- */
await show(h(SuggestionFormDialog, { open: true, onOpenChange: () => {}, popular: [{ tag: 'outlook', count: 2 }], fromPath: '/account/acc1/contacts', initial: { title: '', category: 'other', tags: [] }, onSaved: () => {} }));
await waitFor(() => text().includes('Sugerir una mejora'));
check('form: Spanish title, fields and buttons', ['Sugerir una mejora', 'Título', 'Palabras clave', 'Categoría', 'Descripción', 'Capturas de pantalla', 'Agregar captura de pantalla', 'Publicar sugerencia', 'Otra'].every((s) => text().includes(s)), text().slice(0, 600));
noEnglish('form (new)');
await show(h(SuggestionFormDialog, { open: true, onOpenChange: () => {}, editing: full, popular: [], onSaved: () => {} }));
await waitFor(() => text().includes('Editar tu sugerencia'));
check('form: editing in Spanish', ['Editar tu sugerencia', 'Guardar cambios'].every((s) => text().includes(s)), text().slice(0, 400));
noEnglish('form (edit)');

/* ---- the team's drawer and the merge dialog ---- */
signInAs('platform');
await show(h(TeamSuggestionDrawer, { ideaId: first.id, people: [], popular: [], onClose: () => {}, onSaved: () => {}, onOpen: () => {} }));
await waitFor(() => text().includes('Check the Graph API quota.'));
check('team drawer: Spanish sections and buttons', ['Planificación', 'Prioridad', 'Responsable', 'Respuesta oficial', 'Actualizar respuesta', 'Notas internas', 'Agregar nota', 'Actualizar estado', 'Fijar', 'Combinar…', 'Ocultar', 'Abrir en el tablero', '1 comentario'].every((s) => text().includes(s)), text().slice(0, 900));
noEnglish('team drawer');
await click(btn('Combinar…'));
const mergeDialog = () => [...document.querySelectorAll('[role="dialog"]')].at(-1);
await waitFor(() => text(mergeDialog()).includes('Ninguna otra sugerencia coincide.'));
check('merge dialog: Spanish title, text and button; nothing else matches its own title', ['Combinar duplicado', 'Combinar sugerencia', 'No se puede deshacer.', 'Ninguna otra sugerencia coincide.'].every((s) => text(mergeDialog()).includes(s)), text(mergeDialog()).slice(0, 600));
noEnglish('merge dialog (no match)');
await t.typeInto(mergeDialog().querySelector('input'), '');
await waitFor(() => text(mergeDialog()).includes('Bulk edit opportunities'));
check('merge dialog: the most voted others listed with Spanish vote counts', text(mergeDialog()).includes('Bulk edit opportunities') && /\d+ votos?/.test(text(mergeDialog())), text(mergeDialog()).slice(0, 600));
noEnglish('merge dialog (list)');
signInAs(t.UID);

await act(async () => { await i18n.setLanguage('en'); });
await finish();
