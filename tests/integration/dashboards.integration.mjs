/**
 * Page test against the REAL VPS API (vps-harness.mjs): custom dashboards on the sub-account Dashboard page.
 *   the built-in Overview is the first choice and stays as it was; New Dashboard makes one and opens it for editing
 *   widgets show the numbers PostgreSQL counted; add / settings / move / resize / remove, Save and Cancel
 *   only a changed widget asks the server again; a save that came too late says so
 *   rename and share, duplicate, open first for everyone, delete; a person it is not shared with; a viewer; Spanish
 * Run: node tests/integration/dashboards.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/dashboard', quietErrors: ['Warning:'] });
const { h, w, act, check, settle, text, click, btn, typeInto, waitFor, openMenu, menuItem, mount, unmount, api, requests, toasts, signInAs, imp, finish, ACCOUNT } = t;
const load = (p) => t.server.ssrLoadModule(p);
const { default: AccountDashboard } = await load('/src/pages/account/AccountDashboard.jsx');
const { ConfirmHost } = await load('/src/components/app/confirm.jsx');
const catalog = await load('/src/components/dashboard/custom/widgetCatalog.js');
const { MemoryRouter, Routes, Route, useLocation } = await load('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

/* ---- the two lists of widgets agree ---- */
const server = await imp('src/dashboards/model.js');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
check('the page and the server know the same widgets, charts and settings', same(Object.entries(catalog.METRICS).map(([k, m]) => [k, m.charts, m.options]), Object.entries(server.METRICS).map(([k, m]) => [k, m.charts, m.options])));
check('... and the same sizes', same([catalog.WIDTHS, catalog.HEIGHTS, catalog.MAX_WIDGETS], [server.WIDTHS, server.HEIGHTS, server.MAX_WIDGETS]));
check('the starter widgets pass the server\'s rules unchanged in kind', same(server.cleanLayout(catalog.starterWidgets()).map((x) => [x.metric, x.chart, x.width]), catalog.starterWidgets().map((x) => [x.metric, x.chart, x.width])));

/* ---- data ---- */
const P = (await api('GET', `${A}/pipelines`)).pipelines.find((p) => p.is_default);
for (const [first, source] of [['Asha', 'Facebook'], ['Ben', 'Facebook'], ['Chen', 'Website']]) await api('POST', `${A}/contacts`, { first_name: first, source });
const deal = (title, value, extra = {}) => api('POST', `${A}/deals`, { title, value, pipeline_id: P.id, ...extra }).then((r) => r.deal);
await deal('Open', 100, { stage_id: P.stages[0].id });
const won = await deal('Win', 9000);
await api('PATCH', `${A}/deals/${won.id}`, { status: 'won' });

let where = null;
const Spy = () => { where = useLocation(); return null; };
const show = async (entry = `/account/${ACCOUNT}/dashboard`) => {
  await unmount();
  await mount(h(MemoryRouter, { initialEntries: [entry] }, h(Spy), h(ConfirmHost), h(Routes, null, h(Route, { path: '/account/:accountId/dashboard', element: h(AccountDashboard) }))));
};
const grid = () => document.querySelector('[data-testid="custom-dashboard"]');
const widget = (metric) => document.querySelector(`[data-widget="${metric}"]`);
const order = () => [...document.querySelectorAll('[data-widget]')].map((x) => x.dataset.widget);
const dialog = () => document.querySelector('[role="dialog"]');
const alertDialog = () => document.querySelector('[role="alertdialog"]');
const pick = async (el, value) => {
  await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLSelectElement.prototype, 'value').set.call(el, value); el.dispatchEvent(new w.Event('change', { bubbles: true })); });
  await settle(3);
};
const select = (label, root = dialog()) => [...root.querySelectorAll('select')].find((s) => s.getAttribute('aria-label') === label);
const submit = async () => { await act(async () => { dialog().querySelector('form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
const pickerButton = () => [...document.querySelectorAll('button')].find((b) => /^Dashboard: /.test(b.getAttribute('aria-label') || ''));
const dataCalls = () => requests.filter((r) => r.path === `${A}/dashboards/data`).length;

/* ---- Overview and a new dashboard ---- */
await show();
await waitFor(() => /New opportunities\s*2/.test(text()));
check('the Overview opens first, with its own widgets', Boolean(document.querySelector('[data-testid="range-widgets"]')) && /New opportunities\s*2/.test(text()), text().slice(0, 300));
check('no dashboards yet: no picker, only New Dashboard', !pickerButton() && Boolean(btn('New Dashboard')));

await click(btn('New Dashboard'));
check('Create is off until there is a name', btn('Create Dashboard').disabled === true);
await typeInto(dialog().querySelector('input[maxlength="80"]'), 'Sales');
await submit();
await waitFor(() => /New contacts\s*3/.test(text(widget('contacts_new'))));
const id = new URLSearchParams(where.search).get('dashboard');
check('the new dashboard opens, is in the address and starts in edit mode', Boolean(id) && Boolean(btn('Save')) && text(document.querySelector('h1')) === 'Sales', where.search);
check('the starter widgets show real numbers', /New contacts\s*3/.test(text(widget('contacts_new'))) && /New opportunities\s*2/.test(text(widget('opportunities_new'))) && /9,000/.test(text(widget('opportunities_won'))) && /100%/.test(text(widget('conversion_rate'))), text(grid()).slice(0, 400));
check('lead sources as bars', /Facebook\s*2/.test(text(widget('lead_sources'))) && /Website\s*1/.test(text(widget('lead_sources'))), text(widget('lead_sources')));
check('the funnel: both reached the first stage, one was won', text(widget('funnel')).includes(`${P.stages[0].name}2 ·`) && /Won1 ·.*50%/.test(text(widget('funnel'))), text(widget('funnel')));
check('one request for all the widgets', dataCalls() === 1, String(dataCalls()));

/* ---- edit ---- */
const before = order();
await click(btn('Move New opportunities earlier'));
check('move earlier (button) puts it first', order()[0] === 'opportunities_new', order().join(','));
check('the first one cannot move earlier', btn('Move New opportunities earlier').disabled === true);
check('the move is said to screen readers', /New opportunities is now number 1 of 9/.test(text(document.querySelector('[aria-live="polite"]'))));
await click(btn('Make New opportunities wider'));
check('wider: a quarter becomes a third', widget('opportunities_new').parentElement.className.includes('lg:col-span-4'), widget('opportunities_new').parentElement.className);
{ // drag the conversion rate onto the first widget
  const card = widget('conversion_rate').parentElement;
  const handle = card.querySelector('[draggable="true"]');
  const fire = async (el, type) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); e.dataTransfer = { setData() {}, effectAllowed: '' }; await act(async () => { el.dispatchEvent(e); }); await settle(2); };
  await fire(handle, 'dragstart');
  await fire(widget('opportunities_new').parentElement, 'dragover');
  await fire(widget('opportunities_new').parentElement, 'drop');
  check('drag and drop puts it in that place', order()[0] === 'conversion_rate' && order()[1] === 'opportunities_new', order().join(','));
}
await click(btn('Remove Funnel'));
check('remove takes the widget off', !widget('funnel'));
check('moving, sizing and removing ask for no numbers', dataCalls() === 1, String(dataCalls()));

await click(btn('Add Widget'));
await pick(select('What to show'), 'opportunity_status');
await pick(select('Show it as'), 'table');
check('a metric offers only its own charts and settings', [...select('Show it as').options].map((o) => o.value).join() === 'donut,bar,table' && Boolean(select('Pipeline')) && !select('Count'));
check('the team is offered', [...select('Team member').options].some((o) => o.textContent === 'Team Mate'), text(dialog()));
await typeInto(dialog().querySelector('input[maxlength="80"]'), 'How it goes');
await submit();
await waitFor(() => /Won/.test(text(widget('opportunity_status'))));
check('the added widget has its title and a table', text(widget('opportunity_status')).startsWith('How it goes') && /Won\s*1\s*₹9,000/.test(text(widget('opportunity_status').querySelector('tbody'))), text(widget('opportunity_status')));
check('only the new widget was asked for', dataCalls() === 2, String(dataCalls()));
await click(btn('Settings of How it goes'));
await pick(select('Team member'), 'teammate');
await submit();
await waitFor(() => /Nothing in this period/.test(text(widget('opportunity_status'))));
check('settings: another owner, nothing to show says so', /Nothing in this period/.test(text(widget('opportunity_status'))), text(widget('opportunity_status')));

await click(btn('Add Widget'));
await pick(select('What to show'), 'text');
check('text needs some words', [...dialog().querySelectorAll('button')].find((b) => b.type === 'submit').disabled === true);
await typeInto(dialog().querySelector('textarea'), 'Goal: 10 wins');
await submit();
check('a text widget shows the words', text(widget('text')) === 'Goal: 10 wins', text(widget('text')));

await click(btn('Save'));
await waitFor(() => Boolean(btn('Edit Dashboard')));
const saved = (await api('GET', `${A}/dashboards/${id}`)).dashboard;
check('Save stores the widgets in their order', same(saved.layout.map((x) => x.metric), order()) && saved.version === 2 && saved.layout[1].width === 4 && saved.layout.find((x) => x.metric === 'opportunity_status').owner_id === 'teammate', JSON.stringify(saved.layout.map((x) => x.metric)));

await click(btn('Edit Dashboard'));
await click(btn('Remove Tasks') || btn('Remove Open tasks'));
check('removed while editing', !widget('tasks'));
await click(btn('Cancel'));
check('Cancel with changes asks first', /Leave without saving/.test(text(alertDialog())), text().slice(-200));
await click(btn('Discard Changes'));
check('... and puts everything back', Boolean(widget('tasks')) && Boolean(btn('Edit Dashboard')));

/* ---- dates and refresh ---- */
const calls = dataCalls();
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === '7 days'));
await waitFor(() => dataCalls() > calls);
check('other dates ask for all the numbers again', dataCalls() === calls + 1);
await click(btn('Refresh'));
await waitFor(() => dataCalls() > calls + 1);
check('Refresh asks again', dataCalls() === calls + 2);

/* ---- a save that came too late ---- */
await click(btn('Edit Dashboard'));
await click(btn('Remove Goal: 10 wins') || btn('Remove Text'));
await api('PATCH', `${A}/dashboards/${id}`, { version: 2, layout: saved.layout.slice(0, 3) });
await click(btn('Save'));
await waitFor(() => /Someone else changed this dashboard/.test(text()));
check('someone else saved first: it says so and does not overwrite', /Someone else changed this dashboard/.test(text()) && btn('Save').disabled === true && (await api('GET', `${A}/dashboards/${id}`)).dashboard.version === 3);
await click(btn('Load Newest Version'));
await waitFor(() => order().length === 3);
check('the newest version loads', order().length === 3 && Boolean(btn('Edit Dashboard')), order().join(','));

/* ---- share, default, copy ---- */
const menu = async (label) => { await openMenu(btn('More actions')); await click(menuItem(label)); };
await menu('Rename and share');
await typeInto(dialog().querySelector('input[maxlength="80"]'), 'Team sales');
await pick(select('Who can see it'), 'people');
check('chosen people: at least one is needed', btn('Save', dialog()).disabled === true && text(dialog()).includes('Team Mate'), text(dialog()));
await click([...dialog().querySelectorAll('label')].find((l) => l.textContent.includes('Team Mate')).querySelector('button'));
await submit();
await waitFor(() => text(document.querySelector('h1')) === 'Team sales');
const shared = (await api('GET', `${A}/dashboards/${id}`)).dashboard;
check('the new name and the people are stored', shared.name === 'Team sales' && shared.visibility === 'people' && shared.shared_with.join() === 'teammate' && shared.layout.length === 3, JSON.stringify(shared));

await openMenu(btn('More actions'));
check('opening first needs sharing with everyone', Boolean(menuItem('Open first (share with everyone)')));
await click(menuItem('Duplicate'));
await waitFor(() => text(document.querySelector('h1')) === 'Team sales (copy)');
check('a copy opens and is private', text(document.querySelector('h1')) === 'Team sales (copy)' && text().includes('Only me'));
await menu('Delete');
await click(btn('Delete Dashboard'));
await waitFor(() => Boolean(document.querySelector('[data-testid="range-widgets"]')));
check('deleting goes back to the Overview', where.search.includes('dashboard=overview') && (await api('GET', `${A}/dashboards`)).dashboards.length === 1, where.search);

await openMenu(pickerButton());
check('the picker lists the Overview and the dashboard', Boolean(menuItem('Overview')) && Boolean(menuItem('Team sales')));
await click(menuItem('Team sales'));
await waitFor(() => text(document.querySelector('h1')) === 'Team sales');
check('the picker opens it', text(document.querySelector('h1')) === 'Team sales');
await api('PATCH', `${A}/dashboards/${id}`, { version: 4, visibility: 'everyone' });
await show(`/account/${ACCOUNT}/dashboard?dashboard=${id}`);
await waitFor(() => Boolean(grid()));
await menu('Open first for everyone');
await waitFor(() => toasts.list.some((x) => /opens first/.test(x.message)));
await show();
await waitFor(() => Boolean(grid()));
check('the default dashboard opens first', text(document.querySelector('h1')) === 'Team sales');

/* ---- other people ---- */
signInAs('viewer1');
await show();
await waitFor(() => Boolean(grid()));
check('a viewer sees it but cannot change or make one', text(document.querySelector('h1')) === 'Team sales' && !btn('Edit Dashboard') && !btn('New Dashboard') && !btn('More actions'));
signInAs('teammate');
const own = (await api('POST', `${A}/dashboards`, { name: 'Private one', layout: [{ metric: 'payments' }, { metric: 'calls' }] })).dashboard;
await show(`/account/${ACCOUNT}/dashboard?dashboard=${own.id}`);
await waitFor(() => /This dashboard is not here/.test(text()));
check('a private dashboard of someone else is not there', /not shared with you/.test(text()));
await click(btn('Go to Overview'));
check('... and leads to the Overview', where.search.includes('dashboard=overview'));
await api('PATCH', `${A}/dashboards/${own.id}`, { version: 1, visibility: 'everyone' });
signInAs('viewer1');
await show(`/account/${ACCOUNT}/dashboard?dashboard=${own.id}`);
await waitFor(() => /do not have permission/.test(text()));
check('payments without the permission: that widget says so, the next one still answers', /do not have permission to see this/.test(text(widget('payments'))) && /Nothing in this period/.test(text(widget('calls'))), text(grid()));
signInAs('u1');

/* ---- Spanish ---- */
const { default: i18n } = await load('/src/i18n/index.js');
if (i18n?.changeLanguage) {
  await i18n.changeLanguage('es');
  await show(`/account/${ACCOUNT}/dashboard?dashboard=${id}`);
  await waitFor(() => /Editar panel/.test(text()));
  check('the page is in Spanish', /Editar panel/.test(text()) && /Actualizar/.test(text()) && !/custom\./.test(text()), text().slice(0, 300));
}

await finish();
