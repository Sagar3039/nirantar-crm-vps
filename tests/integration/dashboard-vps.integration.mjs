/**
 * Page test against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL): the sub-account Dashboard of a
 * sub-account on the VPS, its date-range widgets (GHL dashboard) counted by PostgreSQL:
 *   new opportunities (count + value), won / lost value and the conversion rate for the range
 *   the funnel per stage of the default pipeline, lead sources of the new contacts
 *   tasks (overdue / due today / upcoming) and appointments (by status, the next ones)
 *   changing the range asks the server again (from / to) and the numbers follow
 * Run: node tests/integration/dashboard-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/dashboard', quietErrors: ['Warning:'] });
const { h, check, settle, text, click, waitFor, mount, api, db, requests, finish, ACCOUNT } = t;
const { default: AccountDashboard } = await t.server.ssrLoadModule('/src/pages/account/AccountDashboard.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const P = (await api('GET', `${A}/pipelines`)).pipelines.find((p) => p.is_default);
for (const [first, source] of [['Asha', 'Facebook'], ['Ben', 'Facebook'], ['Chen', 'Website']]) await api('POST', `${A}/contacts`, { first_name: first, source });
const old = (await api('POST', `${A}/contacts`, { first_name: 'Old', source: 'Referral' })).contact;
await db.pool.query("UPDATE contacts SET created_at = now() - interval '60 days' WHERE id = $1", [old.id]);
const deal = (title, value, extra = {}) => api('POST', `${A}/deals`, { title, value, pipeline_id: P.id, ...extra }).then((r) => r.deal);
await deal('Open one', 100, { stage_id: P.stages[0].id });
await deal('Open two', 50, { stage_id: P.stages[1].id });
const w1 = await deal('Big win', 9000);
const l1 = await deal('Lost one', 300);
const oldWin = await deal('Old win', 4000);
await api('PATCH', `${A}/deals/${w1.id}`, { status: 'won' });
await api('PATCH', `${A}/deals/${l1.id}`, { status: 'lost' });
await api('PATCH', `${A}/deals/${oldWin.id}`, { status: 'won' });
await db.pool.query("UPDATE deals SET created_at = now() - interval '60 days', won_at = now() - interval '50 days' WHERE id = $1", [oldWin.id]);
const pad = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return local(d); };
for (const [title, due] of [['late', day(-1)], ['late 2', day(-3)], ['now', day(0)], ['soon', day(2)]]) await api('POST', `${A}/activities`, { activity: { type: 'task', title, due_date: due } });
const appt = (title, days, status) => api('POST', `${A}/appointments`, { title, start_time: new Date(Date.now() + days * 86400000).toISOString(), end_time: new Date(Date.now() + days * 86400000 + 1800000).toISOString(), status });
await appt('Showed up', -2, 'showed');
await appt('Next consult', 1, 'confirmed');

await mount(h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/dashboard`] }, h(Routes, null, h(Route, { path: '/account/:accountId/dashboard', element: h(AccountDashboard) }))));
const widgets = () => document.querySelector('[data-testid="range-widgets"]');
await waitFor(() => Boolean(widgets()) && /New opportunities\s*4/.test(text(widgets())));
const wt = () => text(widgets());
check('range widgets are shown for a VPS sub-account', Boolean(widgets()), text().slice(0, 300));
check('the numbers come from GET /dashboard with the range (from / to / tz)', requests.some((r) => r.path === `${A}/dashboard` && /from=/.test(r.query) && /to=/.test(r.query) && /tz=/.test(r.query)), JSON.stringify(requests.filter((r) => r.path.endsWith('/dashboard'))));
check('30 days: 4 new opportunities worth 9,450', /New opportunities\s*4/.test(wt()) && /9,450/.test(wt()), wt().slice(0, 400));
check('30 days: won 9,000 (1), lost 300 (1), conversion 50%', /9,000/.test(wt()) && /1 won/.test(wt()) && /1 lost/.test(wt()) && /50%/.test(wt()), wt().slice(0, 500));
check('funnel: the default pipeline\'s stages with their open counts', wt().includes(P.stages[0].name) && wt().includes(P.stages[1].name), wt().slice(0, 800));
check('lead sources: Facebook 2, Website 1 (the old Referral contact is outside the range)', /Facebook\s*2/.test(wt()) && /Website\s*1/.test(wt()) && !wt().includes('Referral'), wt());
check('tasks: 2 overdue, 1 due today, 1 upcoming', /Overdue\s*2/.test(wt()) && /Due today\s*1/.test(wt()) && /Upcoming\s*1/.test(wt()), wt());
check('appointments: the range by status (the past "showed" one) and the next upcoming one', /Showed 1/.test(wt()) && /1 in this period/.test(wt()) && wt().includes('Next consult'), wt());

const radio = (label) => [...widgets().querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === label);
const calls = requests.length;
await click(radio('90 days'));
await waitFor(() => /New opportunities\s*5/.test(wt()));
check('90 days: asked again, the older win and contact are counted', requests.slice(calls).some((r) => r.path === `${A}/dashboard`) && /New opportunities\s*5/.test(wt()) && /13,000/.test(wt()) && wt().includes('Referral'), wt().slice(0, 600));
await click(radio('Today'));
await settle(6);
check('today: the range follows (no new opportunities created before today are counted)', /New opportunities\s*4/.test(wt()), wt().slice(0, 300));

await finish();
