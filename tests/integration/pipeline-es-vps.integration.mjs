/**
 * Page test: the Opportunities screens in Spanish, against the REAL VPS API (vps-harness.mjs: Fastify app +
 * PostgreSQL). Fails when English interface text is left on a translated screen (spanish-check.mjs); the customer's
 * data (contact, deal titles, pipeline and stage names, the note and task typed here) stays as typed.
 * Covered so far (grows with each i18n/pipeline-* batch):
 *   a contact's Opportunities section (list, status, "Agregar oportunidad")
 *   the opportunity window's tabs: Notas, Tareas (add a task: toast and the new row), Citas, Actividad
 *   the dialogs: lost reason, empty pipeline, move a stage's deals, pick a pipeline and stage
 *   the board's tools: list view, sort menu, status and filter buttons, filter chips, saved views, bulk action bar,
 *     status drop dock
 *   managing pipelines: the Pipelines list, the edit window (stages, lost reasons), the delete dialog
 *   the opportunity card (fields, smart tags, quick actions), Customize Card, the quick Create Contact dialog
 *   the opportunity window (new: details form and a validation message; edit: title, status, tabs, footer)
 *   the whole board page (header, tabs, pipeline menu, search, layout, totals, Kanban columns and cards)
 *   the Forecast tab (summary widgets and the timeline) and the import window (upload, columns, review with a row
 *     problem)
 * Run: node tests/integration/pipeline-es-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';
import { englishLeft } from './spanish-check.mjs';

const t = await startVpsPage({ path: '/account/acc1/contacts', quietErrors: ['not wrapped in act'] });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, finish, toasts, ACCOUNT, UID } = t;
const i18n = await t.server.ssrLoadModule('/src/i18n/index.js');
const load = async (p) => (await t.server.ssrLoadModule(p)).default;
const ContactOpportunities = await load('/src/components/pipeline/modal/ContactOpportunities.jsx');
const NotesTab = await load('/src/components/pipeline/modal/NotesTab.jsx');
const TasksTab = await load('/src/components/pipeline/modal/TasksTab.jsx');
const AppointmentsTab = await load('/src/components/pipeline/modal/AppointmentsTab.jsx');
const ActivityTab = await load('/src/components/pipeline/modal/ActivityTab.jsx');
const LostReasonDialog = await load('/src/components/pipeline/LostReasonDialog.jsx');
const EmptyOpportunitiesState = await load('/src/components/pipeline/EmptyOpportunitiesState.jsx');
const MoveStageDealsDialog = await load('/src/components/pipeline/manage/MoveStageDealsDialog.jsx');
const PipelineStageDialog = await load('/src/components/pipeline/board/PipelineStageDialog.jsx');
const ListView = await load('/src/components/pipeline/board/ListView.jsx');
const SortMenu = await load('/src/components/pipeline/board/SortMenu.jsx');
const SavedViews = await load('/src/components/pipeline/board/SavedViews.jsx');
const BulkActionBar = await load('/src/components/pipeline/board/BulkActionBar.jsx');
const BottomStatusDropDock = await load('/src/components/pipeline/BottomStatusDropDock.jsx');
const { default: FilterBar, StatusFilterMenu, ActiveFilterChips } = await t.server.ssrLoadModule('/src/components/pipeline/board/FilterBar.jsx');
const PipelineManagerModal = await load('/src/components/pipeline/PipelineManagerModal.jsx');
const PipelinesTab = await load('/src/components/pipeline/PipelinesTab.jsx');
const { DeletePipelineDialog } = await t.server.ssrLoadModule('/src/components/pipeline/manage/DeletePipelineDialog.jsx');
const OpportunityCard = await load('/src/components/pipeline/OpportunityCard.jsx');
const CustomizeCardDrawer = await load('/src/components/pipeline/CustomizeCardDrawer.jsx');
const QuickContactModal = await load('/src/components/pipeline/QuickContactModal.jsx');
const OpportunityModal = await load('/src/components/pipeline/OpportunityModal.jsx');
const PipelineBoard = await load('/src/components/pipeline/PipelineBoard.jsx');
const ForecastTab = await load('/src/components/pipeline/ForecastTab.jsx');
const ImportOpportunitiesModal = await load('/src/components/pipeline/ImportOpportunitiesModal.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const pipes = (await api('GET', `${A}/pipelines`)).pipelines;
const P = pipes.find((p) => p.is_default) || pipes[0];
const contact = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const deal = (await api('POST', `${A}/deals`, { pipeline_id: P.id, title: 'Implant plan', value: 1500, stage_id: P.stages[0].id, contact_id: contact.id })).deal;
const user = { uid: UID, email: 'owner@example.com', displayName: 'Test Owner' };
// The customer's data: may stay as typed.
const DATA = ['Jane Doe', 'Jane', 'Doe', 'jane@example.com', 'Implant plan', 'owner@example.com', 'Test Owner',
  ...pipes.flatMap((p) => [p.name, ...(p.stages || []).map((s) => s.name)]), 'Price too high', 'Went elsewhere', 'Call Jane about the quote'];

const inRoute = (el) => h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/contacts/${contact.id}`] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/contacts/:contactId', element: el }))), h(ConfirmHost));
const noEnglish = (name, extraAllow = []) => {
  const left = englishLeft(document.body, { allow: [...DATA, ...extraAllow] });
  check(`${name}: no English interface text left`, left.length === 0, JSON.stringify(left.slice(0, 8)));
};
const show = async (el) => { await unmount(); await mount(inRoute(el)); };

await act(async () => { await i18n.setLanguage('es'); });
await settle(5);
check('the page is in Spanish', i18n.currentLanguage() === 'es', i18n.currentLanguage());

/* ---- a contact's Opportunities section ---- */
await show(h(ContactOpportunities, { accountId: ACCOUNT, contact }));
await waitFor(() => text().includes('Implant plan'));
check('opportunities section: Spanish heading, button and status, the deal as typed', ['Oportunidades', 'Agregar oportunidad', 'Abierta', 'Implant plan'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('opportunities section');

/* ---- the window's tabs ---- */
const tabProps = { idBase: 'es', accountId: ACCOUNT, agencyId: 'ag1', contact, deal, user };
await show(h(NotesTab, tabProps));
await waitFor(() => text().includes('Agregar nota'));
noEnglish('notes tab');

await show(h(TasksTab, { ...tabProps, people: [] }));
await waitFor(() => text().includes('Nueva tarea'));
check('tasks tab: Spanish form and filters', ['Nueva tarea', 'Fecha de vencimiento', 'Asignar a', 'Abiertas', 'Hechas', 'Todas'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('tasks tab (empty)');
await typeInto(document.getElementById('es-task-title'), 'Call Jane about the quote');
await click(btn('Agregar tarea'));
await waitFor(() => text().includes('Call Jane about the quote'));
check('tasks tab: adding a task says "Tarea creada" and lists it', toasts.list.some((x) => x.message === 'Tarea creada') && text().includes('Call Jane about the quote'), JSON.stringify(toasts.list.slice(-2)));
noEnglish('tasks tab (with a task)');

await show(h(AppointmentsTab, { ...tabProps, onNavigate: () => {} }));
await waitFor(() => text().includes('citas'));
noEnglish('appointments tab');

await show(h(ActivityTab, { accountId: ACCOUNT, deal }));
await settle(10);
noEnglish('activity tab');

/* ---- dialogs ---- */
await show(h(LostReasonDialog, { open: true, onOpenChange: () => {}, dealTitle: 'Implant plan', reasons: ['Price too high', 'Went elsewhere'], onSubmit: async () => {} }));
check('lost reason dialog: Spanish title and button', text().includes('¿Marcar la oportunidad como perdida?') && text().includes('Marcar como perdida'), text().slice(0, 400));
noEnglish('lost reason dialog');

await show(h(EmptyOpportunitiesState, { pipelineName: P.name, onAddOpportunity: () => {}, onImport: () => {} }));
check('empty pipeline: Spanish text and buttons', text().includes('Aún no hay oportunidades') && text().includes('Importar CSV'), text().slice(0, 400));
noEnglish('empty pipeline');

await show(h(MoveStageDealsDialog, { open: true, onOpenChange: () => {}, stageName: P.stages[0].name, count: 2, options: P.stages.slice(1).map((s) => ({ id: s.id, name: s.name })), onConfirm: () => {} }));
check('move a stage\'s deals: Spanish plural and button', text().includes('Hay 2 oportunidades en esta etapa') && text().includes('Mover 2 y eliminar la etapa'), text().slice(0, 400));
noEnglish('move stage deals dialog');

await show(h(PipelineStageDialog, { open: true, onOpenChange: () => {}, title: 'Mover', pipelines: pipes, onSubmit: async () => true }));
check('pick a pipeline and stage: Spanish labels and default button', ['Embudo', 'Etapa', 'Mover'].every((s) => text().includes(s)), text().slice(0, 400));
noEnglish('pipeline and stage dialog');

/* ---- the board's tools ---- */
await show(h(ListView, { deals: [deal], stages: P.stages, currency: 'USD', sort: { key: 'created', dir: 'desc' }, onSortChange: () => {}, selectedIds: new Set(), onToggleSelect: () => {}, onSelectAll: () => {}, onOpen: () => {} }));
check('list view: Spanish column headers, the deal as typed', ['Oportunidad', 'Contacto', 'Etapa', 'Estado', 'Valor', 'Días en la etapa', 'Abierta', 'Implant plan'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('list view');

await show(h('div', null,
  h(SortMenu, { sort: { key: 'value', dir: 'desc' }, onChange: () => {} }),
  h(StatusFilterMenu, { value: 'all', onChange: () => {} }),
  h(FilterBar, { filters: {}, onChange: () => {}, uid: UID, stages: P.stages }),
  h(SavedViews, { accountId: ACCOUNT, uid: UID, filters: {}, sort: null, onApply: () => {}, onReset: () => {} }),
  h(ActiveFilterChips, { filters: { status: 'won', staleOnly: true, valueMin: '100', owners: ['__me'] }, onChange: () => {}, stages: P.stages })));
check('board tools: sort, status, filters, views and chips in Spanish', ['Mayor valor', 'Estado', 'Todos', 'Filtros', 'Vistas', 'Estado: Ganadas', 'Solo estancadas', 'Valor: al menos 100', 'Propietario: Yo', 'Borrar todo'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('board tools');

await show(h('div', null,
  h(BulkActionBar, { count: 2, accountId: ACCOUNT, stages: P.stages, otherPipelines: [], canDelete: true, onClear: () => {}, onStatus: () => {}, onStage: () => {}, onMovePipeline: () => {}, onOwner: () => {}, onTags: () => {}, onWorkflow: () => {}, onExport: () => {}, onDelete: () => {} }),
  h(BottomStatusDropDock, { isVisible: true, showDelete: true })));
check('bulk bar and drop dock in Spanish', ['2 seleccionadas', 'Etiquetas', 'Exportar', 'Eliminar', 'Ganada', 'Suelta para marcarla como perdida'].every((s) => text().includes(s)), text().slice(0, 500));
noEnglish('bulk bar and drop dock');

/* ---- managing pipelines ---- */
const other = (await api('POST', `${A}/pipelines`, { name: 'Renewals', stages: [{ name: 'Due' }, { name: 'Renewed' }] })).pipeline;
const pipes2 = (await api('GET', `${A}/pipelines`)).pipelines;
DATA.push(...pipes2.flatMap((p) => [p.name, ...(p.stages || []).map((st) => st.name)]));
await show(h(PipelinesTab, { pipelines: pipes2, deals: [deal], accountId: ACCOUNT, activePipelineId: P.id, currency: 'USD', onSelectPipeline: () => {}, onCreatePipeline: () => {}, onEditPipeline: () => {}, onDeletePipeline: async () => true, onSetDefaultPipeline: () => {}, onDuplicatePipeline: () => {}, canCreate: true, canManage: true, canDelete: true }));
check('pipelines list in Spanish', ['Embudos', 'Crear embudo', 'Etapas', 'Oportunidades', 'Valor abierto', 'Predeterminado', 'En el tablero', 'Editar'].every((x) => text().includes(x)), text().slice(0, 500));
noEnglish('pipelines list');

await show(h(PipelineManagerModal, { open: true, onOpenChange: () => {}, pipeline: P, pipelines: pipes2, accountId: ACCOUNT, onSavePipeline: async () => ({}), onCreatePipeline: async () => ({}), onDeletePipeline: async () => true }));
await waitFor(() => text().includes('Nombre del embudo'));
const lostDefaults = [...document.querySelectorAll('ul[aria-label="Motivos de pérdida de la cuenta"] li')].map((li) => li.textContent.trim()); // the account's lost reasons: data
check('pipeline window in Spanish: name, stages, lost reasons, buttons', ['Administrar embudos', 'Nombre del embudo', 'Etapas', 'Probabilidad de ganar', 'Estancada tras', 'Agregar etapa', 'Motivos de pérdida', 'Guardar embudo', 'Cancelar'].every((x) => text().includes(x)), text().slice(0, 600));
noEnglish('pipeline window', lostDefaults);

await show(h(DeletePipelineDialog, { open: true, onOpenChange: () => {}, pipeline: other, count: 3, others: [P], onConfirm: async () => {} }));
check('delete pipeline dialog: Spanish plural and button', text().includes('Hay 3 oportunidades en este embudo') && text().includes('Mover 3 oportunidades y eliminar'), text().slice(0, 400));
noEnglish('delete pipeline dialog');

/* ---- the opportunity card, Customize Card, Create Contact ---- */
const cardConfig = { layout: 'default', enabledFields: ['opportunity_name', 'smart_tags', 'opportunity_owner', 'value', 'contact', 'status', 'source', 'created_on', 'days_since_stage_change', 'stage'], quickActions: { call: true, chat: true, notes: true, tasks: true, appointment: true, tags: true } };
const cardDeal = { ...deal, contact_name: 'Jane Doe', contact_email: 'jane@example.com', contact_phone: '+15551230009', owner_name: 'Test Owner', source: 'Website', tags: ['vip'], created_at: new Date().toISOString(), last_stage_change: new Date(Date.now() - 3 * 86400000).toISOString() };
await show(h(OpportunityCard, { deal: cardDeal, stages: P.stages, cardConfig, accountId: ACCOUNT, currency: 'USD', pipelineName: P.name, onEdit: () => {}, onStatusChange: () => {}, onMoveToStage: () => {}, onDelete: () => {} }));
check('opportunity card in Spanish: smart tag, field labels, days in stage', ['Prospecto nuevo', 'Origen', 'Creada el', 'en la etapa', 'Implant plan'].every((x) => text().includes(x)), text().slice(0, 500));
noEnglish('opportunity card', ['Website', 'vip']);

await show(h(CustomizeCardDrawer, { open: true, onClose: () => {}, onApply: () => {}, cardConfig, accountId: ACCOUNT }));
check('Customize Card in Spanish', ['Personalizar tarjeta', 'Vista previa', 'Diseño', 'Campos', 'Acciones rápidas', 'Mostrados en la tarjeta', 'Agregar campos', 'Aplicar cambios'].every((x) => text().includes(x)), text().slice(0, 600));
noEnglish('Customize Card');

await show(h(QuickContactModal, { open: true, onOpenChange: () => {}, accountId: ACCOUNT, onContactCreated: () => {} }));
check('Create Contact dialog in Spanish', ['Crear contacto', 'Nombre', 'Apellido', 'Correo electrónico', 'Teléfono', 'Empresa', 'Guardar contacto'].every((x) => text().includes(x)), text().slice(0, 400));
noEnglish('Create Contact dialog', ['Acme']);

/* ---- the opportunity window ---- */
await show(h(OpportunityModal, { open: true, onOpenChange: () => {}, pipelines: pipes2, activePipelineId: P.id, contacts: [], accountId: ACCOUNT, agencyId: 'ag1', user, onSave: async () => {} }));
await waitFor(() => text().includes('Agregar oportunidad'));
check('new opportunity window in Spanish', ['Agregar oportunidad', 'Contacto principal', 'Nombre de la oportunidad', 'Embudo', 'Etapa', 'Estado', 'Probabilidad de ganar (%)', 'Fecha de cierre prevista', 'Responsable', 'Seguidores', 'Etiquetas', 'Campos personalizados', 'Crear oportunidad', 'Cancelar'].every((x) => text().includes(x)), text().slice(0, 800));
noEnglish('new opportunity window');
await click(btn('Crear oportunidad'));
await settle(5);
check('new opportunity window: the validation message is Spanish', text().includes('Ponle nombre a la oportunidad.'), text().slice(0, 800));
noEnglish('new opportunity window (validation)');

await show(h(OpportunityModal, { open: true, onOpenChange: () => {}, deal: { ...deal, status: 'open' }, pipelines: pipes2, contacts: [contact], accountId: ACCOUNT, agencyId: 'ag1', user, onSave: async () => {}, onDelete: async () => {}, onApplyCardConfig: () => {} }));
await waitFor(() => text().includes('Editar oportunidad'));
await settle(10);
check('edit opportunity window in Spanish: title, status, tabs, footer', ['Editar oportunidad', 'Abierta', 'Detalles', 'Notas', 'Tareas', 'Citas', 'Actividad', 'Eliminar', 'Campos de la tarjeta', 'Guardar cambios'].every((x) => text().includes(x)), text().slice(0, 800));
noEnglish('edit opportunity window');

/* ---- the whole board page ---- */
await unmount();
await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/opportunities`] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: ACCOUNT }) }))),
  h(ConfirmHost)));
await waitFor(() => [...document.querySelectorAll('article')].some((a) => a.textContent.includes('Implant plan')), { tries: 80 });
await settle(5);
check('board page in Spanish: header, tabs, tools', ['Oportunidades', 'Pronóstico', 'Embudos', 'Acciones masivas', 'Agregar oportunidad', 'Importar', 'Tablero', 'Lista', 'ponderado'].every((x) => text().includes(x)), text().slice(0, 800));
check('board page: search box in Spanish', Boolean(document.querySelector('input[placeholder="Buscar nombre, contacto, teléfono, etiqueta…"]')), [...document.querySelectorAll('input')].map((i) => i.placeholder).join(' | '));
noEnglish('board page');
await click(btn('Agregar oportunidad'));
await waitFor(() => text().includes('Crear oportunidad'));
check('board page: Agregar oportunidad opens the Spanish window', text().includes('Contacto principal'), text().slice(-600));
noEnglish('board page with the opportunity window');
await unmount();

/* ---- the Forecast tab ---- */
const now = new Date().toISOString();
const fDeals = [
  { ...deal, status: 'open', value: 1500, close_date: now.slice(0, 10), created_at: now },
  { ...deal, id: 'won1', title: 'Implant plan', status: 'won', value: 800, won_at: now, created_at: now, source: 'Website' },
  { ...deal, id: 'lost1', title: 'Implant plan', status: 'lost', value: 300, lost_at: now, created_at: now, lost_reason: 'Price too high' },
];
await show(h(ForecastTab, { pipeline: P, stages: P.stages, deals: fDeals, currency: 'USD', pipelines: pipes2, accountId: ACCOUNT, onOpenOpportunity: () => {} }));
await settle(10);
check('Forecast in Spanish: widgets', ['Resumen', 'Valor abierto del embudo', 'Pronóstico ponderado', 'Ingresos ganados', 'Tasa de éxito', 'Embudo abierto por etapa', 'Motivos de pérdida', 'Clasificación', 'Próximos cierres'].every((x) => text().includes(x)), text().slice(0, 800));
noEnglish('Forecast summary', ['Website']);
await click(btn('Cronograma del pronóstico'));
await settle(5);
check('Forecast timeline in Spanish', text().includes('Sin fecha de cierre') && text().includes('Ponderado:'), text().slice(0, 600));
noEnglish('Forecast timeline');

/* ---- the import window ---- */
await show(h(ImportOpportunitiesModal, { open: true, onOpenChange: () => {}, accountId: ACCOUNT, activePipeline: P, pipelines: pipes2, contacts: [], assignees: [], subAccount: { id: ACCOUNT } }));
await waitFor(() => text().includes('Importar oportunidades'));
check('import window in Spanish: upload step', ['Importar oportunidades', 'Subir', 'Asignar columnas', 'Elige un archivo CSV', 'Descargar plantilla'].every((x) => text().includes(x)), text().slice(0, 500));
noEnglish('import window: upload');
const fileInput = document.querySelector('input[type="file"]');
const w = document.defaultView;
Object.defineProperty(fileInput, 'files', { value: [new w.File(['Opportunity Name,Value,Status\nDeal one,100,bogus\n'], 'deals.csv', { type: 'text/csv' })], configurable: true });
await act(async () => { fileInput.dispatchEvent(new w.Event('change', { bubbles: true })); });
await waitFor(() => text().includes('Asigna tus columnas'));
const FILE = ['deals.csv', 'Opportunity Name', 'Value', 'Status', 'Deal one', 'bogus', '100'];
check('import window: column step in Spanish, fields in Spanish', ['Asigna tus columnas', 'Columna de tu archivo', 'Nombre de la oportunidad', 'Embudo para las filas que no tienen', 'Omitir la fila', 'Revisar importación'].every((x) => text().includes(x)), text().slice(0, 900));
noEnglish('import window: columns', FILE);
await click(btn('Revisar importación'));
await waitFor(() => text().includes('Primeras'), { tries: 80 });
check('import window: review in Spanish, the row problem too', text().includes('Problemas') && text().includes('El estado «bogus» no es abierta, ganada, perdida ni abandonada'), text().slice(0, 900));
noEnglish('import window: review', FILE);

await act(async () => { await i18n.setLanguage('en'); });
await finish();
