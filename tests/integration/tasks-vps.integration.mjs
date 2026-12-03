/**
 * Page test against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL): the Tasks tab (GHLTasksView) of a
 * sub-account on the VPS. What a person sees and what reaches the database:
 *   the list comes from GET /tasks (server filters / sort / paging), with the server's total; nothing else is loaded
 *   Due Today / Overdue / Upcoming, the search box and the status filter are answered by the server
 *   25 tasks at 20 per page: two pages, the second has the rest
 *   ticking a task completes it in PostgreSQL; a repeating task's next occurrence appears in the list
 *   select the page + "Mark Complete" is ONE batch request; "Delete" (confirmed) removes them in PostgreSQL
 * Run: node tests/integration/tasks-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/contacts?tab=Tasks' });
const { w, h, check, settle, text, click, btn, typeInto, waitFor, mount, api, requests, db, finish, ACCOUNT } = t;
const { default: GHLTasksView } = await t.server.ssrLoadModule('/src/components/contacts/tasks/GHLTasksView.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');

const pad = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return local(d); };
const A = `/v1/accounts/${ACCOUNT}`;
const task = (fields) => api('POST', `${A}/activities`, { activity: { type: 'task', status: 'pending', ...fields } }).then((r) => r.activity);
const row = async (id) => (await db.pool.query('SELECT status, data FROM activities WHERE id = $1', [id])).rows[0];

const overdue = await task({ title: 'Call back Priya', due_date: day(-2), assignee_id: 'u1', assignee_name: 'Test Owner' });
await task({ title: 'Send quote today', due_date: day(0) });
await task({ title: 'Upcoming demo', due_date: day(3) });
await task({ title: 'Finished thing', due_date: day(-1), status: 'completed', completed: true });
const repeat = await task({ title: 'Weekly report', due_date: day(0), is_recurring: true, recurring_config: { repeat_interval: 1, repeat_unit: 'weeks', repeat_days: [], ends: 'never' } });
for (let i = 1; i <= 20; i++) await task({ title: `Filler ${pad(i)}`, due_date: day(10 + i) });

await mount(h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/contacts`] },
  h(Routes, null, h(Route, { path: '/account/:accountId/contacts', element: h('div', null, h(GHLTasksView, { accountId: ACCOUNT }), h(ConfirmHost)) }))));
await waitFor(() => text().includes('Call back Priya'));

const taskCalls = () => requests.filter((r) => r.path === `${A}/tasks`);
check('the list is read from the server Tasks API (filtered / paged by PostgreSQL)', taskCalls().length >= 1 && /limit=20/.test(taskCalls().at(-1).query), JSON.stringify(requests.slice(-5)));
check('no browser-side full task download (no /activities?type=task list read)', !requests.some((r) => r.path === `${A}/activities` && r.method === 'GET'), JSON.stringify(requests.filter((r) => r.path.endsWith('/activities'))));
check('footer shows the server total: 25 tasks', /25 tasks/.test(text()), text().slice(-200));
check('page 1 of 2 at 20 rows per page', /Page 1 of 2/.test(text()), text().slice(-200));
check('sorted by due date: the overdue call first', text().indexOf('Call back Priya') < text().indexOf('Send quote today') && text().indexOf('Send quote today') < text().indexOf('Upcoming demo'));

await click(btn('Next page'));
await waitFor(() => /Page 2 of 2/.test(text()));
check('page 2 has the last 5 (offset 20 on the server)', /offset=20/.test(taskCalls().at(-1).query) && text().includes('Filler 20') && !text().includes('Call back Priya'), text().slice(0, 400));
await click(btn('Previous page'));

await click(btn('Overdue'));
await waitFor(() => /1 task\b/.test(text()));
check('Overdue: asked of the server (list=overdue), only the overdue open task', /list=overdue/.test(taskCalls().at(-1).query) && text().includes('Call back Priya') && !text().includes('Finished thing') && !text().includes('Send quote today'), text().slice(0, 500));
await click(btn('Due Today'));
await waitFor(() => /2 tasks/.test(text()));
check('Due Today: the two tasks due today', text().includes('Send quote today') && text().includes('Weekly report') && !text().includes('Upcoming demo'));
await click(btn('All Tasks'));
await waitFor(() => /25 tasks/.test(text()));

const search = document.querySelector('input[aria-label="Search tasks"]');
await typeInto(search, 'priya');
await waitFor(() => /1 task\b/.test(text()), { tries: 80 });
check('search runs on the server (q=priya) and finds the task', /q=priya/.test(taskCalls().at(-1).query) && text().includes('Call back Priya'), taskCalls().at(-1)?.query);
await typeInto(search, '');
await waitFor(() => /25 tasks/.test(text()), { tries: 80 });

// tick one task: completed in PostgreSQL
await click(btn('Mark Call back Priya complete'));
await waitFor(async () => (await row(overdue.id)).status === 'completed');
const r1 = await row(overdue.id);
check('ticking a task completes it in PostgreSQL', r1.status === 'completed' && r1.data.completed === true, JSON.stringify(r1));

// a repeating task: completing it creates the next one, which the list shows
await click(btn('Mark Weekly report complete'));
await waitFor(async () => (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE data ->> 'recurrence_of' = $1", [repeat.id])).rows[0].n === 1);
await waitFor(() => /25 tasks/.test(text()));
const next = (await db.pool.query("SELECT data FROM activities WHERE data ->> 'recurrence_of' = $1", [repeat.id])).rows[0];
check('repeating task: the next occurrence is created a week later and listed', next?.data?.due_date === day(7) && (text().match(/Weekly report/g) || []).length === 2, JSON.stringify(next?.data));

// bulk: select the page, Mark Complete -> one batch request
const selectAll = document.querySelector('thead button[role="checkbox"]');
await click(selectAll);
const before = requests.length;
await click(btn('Mark Complete'));
await waitFor(async () => (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE type = 'task' AND status = 'pending'")).rows[0].n <= 7);
const batchCalls = requests.slice(before).filter((r) => r.path === `${A}/tasks/batch`);
const pending = (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE type = 'task' AND status = 'pending'")).rows[0].n;
// 23 open before: the 17 open ones on the page are completed; the repeating one among them makes its next occurrence
check('bulk Mark Complete: one batch request, the open tasks on the page are completed in PostgreSQL (a repeating one continues)', batchCalls.length === 1 && requests.slice(before).filter((r) => r.method === 'PATCH').length === 0 && pending === 7, `${JSON.stringify(batchCalls)} pending=${pending}`);

// bulk delete (with the confirmation)
await click(btn('Overdue'));
await click(btn('All Tasks'));
await waitFor(() => /27 tasks/.test(text()));
await click(document.querySelector('thead button[role="checkbox"]'));
await click(btn('Delete'));
const confirmBtn = btn('Delete Tasks');
check('bulk delete asks first', Boolean(confirmBtn), text().slice(-300));
if (confirmBtn) await click(confirmBtn);
await waitFor(async () => (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE type = 'task'")).rows[0].n === 7);
const left = (await db.pool.query("SELECT count(*)::int AS n FROM activities WHERE type = 'task'")).rows[0].n;
check('bulk delete removes the selected page in PostgreSQL (27 -> 7)', left === 7, `left=${left}`);
await waitFor(() => /7 tasks/.test(text()));
check('the list follows: 7 tasks, one page', /7 tasks/.test(text()) && /Page 1 of 1/.test(text()), text().slice(-200));

void w; void settle;
await finish();
