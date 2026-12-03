/**
 * Integration test: a large sub-account on the VPS (5,000 contacts, 2,500 tasks), the Dashboard and the Tasks tab
 * mounted for real in jsdom against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL). Nothing may download
 * the lists, and the numbers must still be exact (counted by PostgreSQL):
 *   Dashboard   exact total, the status chart, open tasks, new contacts in the range; no contact list read
 *   Tasks tab   the exact total of 2,500 with 20 rows on the page; only one page is read
 * Run: node tests/integration/crm-large-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/dashboard', quietErrors: ['Warning:'] });
const { h, check, text, waitFor, mount, unmount, db, requests, finish, ACCOUNT } = t;
const { default: AccountDashboard } = await t.server.ssrLoadModule('/src/pages/account/AccountDashboard.jsx');
const { default: GHLTasksView } = await t.server.ssrLoadModule('/src/components/contacts/tasks/GHLTasksView.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

// 5,000 contacts (10% customers, the rest leads; a fifth created in the last 30 days), 2,500 tasks (100 done)
await db.pool.query(`INSERT INTO contacts (id, sub_account_id, agency_id, first_name, last_name, status, source, created_at, updated_at)
  SELECT 'c' || lpad(g::text, 4, '0'), $1, 'ag1', 'Person' || g, 'Import', CASE WHEN g % 10 = 0 THEN 'customer' ELSE 'lead' END,
         CASE WHEN g % 2 = 0 THEN 'Facebook' ELSE 'Website' END,
         CASE WHEN g % 5 = 0 THEN now() - interval '3 days' ELSE now() - interval '200 days' END, now()
    FROM generate_series(0, 4999) g`, [ACCOUNT]);
await db.pool.query(`INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, direction, status, title, data, created_at, updated_at)
  SELECT 't' || lpad(g::text, 4, '0'), $1, 'ag1', 'c' || lpad(g::text, 4, '0'), 'task', 'internal', CASE WHEN g < 100 THEN 'completed' ELSE 'pending' END,
         'Call back ' || g, jsonb_build_object('due_date', to_char(now() + (g % 30) * interval '1 day', 'YYYY-MM-DD')), now() - g * interval '1 minute', now()
    FROM generate_series(0, 2499) g`, [ACCOUNT]);

const route = (path, pattern, el) => h(MemoryRouter, { initialEntries: [path] }, h(Routes, null, h(Route, { path: pattern, element: el })));
const tooBig = () => requests.filter((r) => /limit=([5-9]\d\d|\d{4,})/.test(r.query) && /contacts|activities|tasks/.test(r.path));

// ---- Dashboard ----
await mount(route(`/account/${ACCOUNT}/dashboard`, '/account/:accountId/dashboard', h(AccountDashboard)));
await waitFor(() => text().includes('5,000 contacts in this account') && /New opportunities/.test(text()));
check('dashboard: the exact number of contacts', text().includes('5,000 contacts in this account'), text().slice(0, 900));
check('dashboard: status chart counted exactly', text().includes('Leads4,500 90%') && text().includes('Customers500 10%'), text().slice(0, 1600));
check('dashboard: open tasks counted', text().includes('2,400 pending tasks') || text().includes('2400 pending tasks'), text().slice(0, 2500));
await waitFor(() => /Facebook\s*500/.test(text()));
check('dashboard: lead sources of the 1,000 new contacts (30 days)', /Facebook\s*500/.test(text()) && /Website\s*500/.test(text()), text().slice(0, 3000));
check('dashboard: no contact or task list is downloaded', tooBig().length === 0, JSON.stringify(tooBig().slice(0, 3)));
await unmount();

// ---- Tasks tab ----
const before = requests.length;
await mount(route(`/account/${ACCOUNT}/tasks`, '/account/:accountId/tasks', h(GHLTasksView, { accountId: ACCOUNT })));
await waitFor(() => /2,500 tasks/.test(text()));
check('tasks: the exact total from the server', /2,500 tasks/.test(text()), text().slice(-300));
check('tasks: 20 on the page, page 1 of 125', /Page 1 of 125/.test(text()) && document.querySelectorAll('tbody tr').length === 20, text().slice(-200));
const taskReads = requests.slice(before).filter((r) => r.path === `${A}/tasks`);
check('tasks: one page is read (limit 20), never the whole list', taskReads.length >= 1 && taskReads.every((r) => /limit=20\b/.test(r.query)) && tooBig().length === 0, JSON.stringify(taskReads));
await unmount();

await finish();
