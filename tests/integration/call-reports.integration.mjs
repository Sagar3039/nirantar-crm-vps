/**
 * Integration test: Reporting > Calls, Appointments and Agents, and Phone System > Call tracking, on a real VPS API
 * (vps-harness.mjs). Run: node tests/integration/call-reports.integration.mjs
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/reporting?tab=calls' });
const { h, check, text, waitFor, mount, db, click, settle, finish, ACCOUNT } = t;
const { default: AccountReporting } = await t.server.ssrLoadModule('/src/pages/account/AccountReporting.jsx');
const { default: CallTrackingSection } = await t.server.ssrLoadModule('/src/components/settings/CallTrackingSection.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const q = (sql, p) => db.pool.query(sql, p);
const OURS = '+15551110001';

await q("INSERT INTO phone_number_assignments (sub_account_id, digits, phone_number, is_default) VALUES ($1, '15551110001', $2, true)", [ACCOUNT, OURS]);
await q("INSERT INTO phone_number_assignments (sub_account_id, digits, phone_number) VALUES ($1, '15551110002', '+15551110002')", [ACCOUNT]);
await q("INSERT INTO contacts (id, sub_account_id, first_name, last_name, phone, source) VALUES ('crc1', $1, 'Asha', 'Rao', '+15558880001', 'Facebook')", [ACCOUNT]);
const call = (id, dir, status, from, to, data) => q("INSERT INTO activities (id, sub_account_id, type, direction, status, contact_id, from_number, to_number, data, created_at) VALUES ($1, $2, 'call', $3, $4, $5, $6, $7, $8, now() - interval '1 day')",
  [id, ACCOUNT, dir, status, dir === 'inbound' ? 'crc1' : null, from, to, data]);
await call('cr_1', 'inbound', 'completed', '+15558880001', OURS, { duration_seconds: 125 });
await call('cr_2', 'inbound', 'missed', '+15558880001', OURS, {});
await call('cr_3', 'outbound', 'busy', OURS, '+15558880009', {});
await q("INSERT INTO appointments (id, sub_account_id, title, status, start_time) VALUES ('cra1', $1, 'Roof check', 'showed', now() - interval '1 day')", [ACCOUNT]);

const page = (tab) => h(MemoryRouter, { key: tab, initialEntries: [`/account/${ACCOUNT}/reporting?tab=${tab}`] }, h(Routes, null, h(Route, { path: '/account/:accountId/*', element: h(AccountReporting) })));
const rows = () => [...document.querySelectorAll('tbody tr')].map((r) => r.textContent);
const button = (name) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === name || b.getAttribute('aria-label') === name);

await t.unmount();
await mount(page('calls'));
await waitFor(() => rows().some((r) => r.includes('Asha Rao')));
check('calls: the list shows the caller, the real length and the status', rows().some((r) => r.includes('Asha Rao') && r.includes('2m 5s') && r.includes('Answered')), rows().join(' | '));
check('calls: missed and busy calls are listed', rows().some((r) => r.includes('Missed')) && rows().some((r) => r.includes('Busy')), rows().join(' | '));
check('calls: a call without a recording says so', text().includes('No recording'));
check('calls: donuts and sources', text().includes('First-time calls by status') && rows().some((r) => r.startsWith('Facebook2')), rows().join(' | '));
const radios = () => [...document.querySelectorAll('[role=radiogroup]')].find((g) => g.getAttribute('aria-label') === 'Call list');
await click([...radios().querySelectorAll('button')].find((b) => b.textContent === 'Outgoing'));
await waitFor(() => !rows().some((r) => r.includes('Asha Rao')));
check('calls: the outgoing list leaves incoming calls out', rows().some((r) => r.includes('+15558880009')) && !rows().some((r) => r.includes('Asha Rao')), rows().join(' | '));

await t.unmount();
await mount(page('appointments'));
await waitFor(() => rows().some((r) => r.includes('Roof check')));
check('appointments: the list, the show rate and the outcome', rows().some((r) => r.includes('Roof check') && r.includes('Showed')) && text().includes('100%'), rows().join(' | '));

await t.unmount();
await mount(page('agents'));
await waitFor(() => rows().length > 0);
check('agents: every person has a row', text().includes('Calls answered') && rows().length >= 1, text().slice(0, 300));

await t.unmount();
await mount(h(MemoryRouter, { key: 'trk' }, h(CallTrackingSection, { accountId: ACCOUNT, canEdit: true })));
await waitFor(() => text().includes('Number pools'));
check('tracking: the numbers are listed', text().includes(OURS) && text().includes('No source'));
await click(button('New number pool'));
await waitFor(() => document.querySelector('[role=dialog]'));
check('tracking: nothing is bought here', document.querySelector('[role=dialog]').textContent.includes('Nothing is bought here'));
const inputs = [...document.querySelectorAll('[role=dialog] input')];
await t.typeInto(inputs[0], 'Website');
await t.typeInto(inputs[1], OURS);
await t.typeInto(inputs[2], 'example.com');
await click(inputs.find((i) => i.type === 'checkbox' && i.closest('label').textContent.includes('+15551110002')));
await click([...document.querySelectorAll('[role=dialog] button')].find((b) => b.type === 'submit'));
await waitFor(() => !document.querySelector('[role=dialog]'));
await settle(4);
const saved = (await q('SELECT * FROM call_number_pools WHERE sub_account_id = $1', [ACCOUNT])).rows[0];
check('tracking: the pool is saved with its site and number', saved?.name === 'Website' && saved.domains[0] === 'example.com' && text().includes('Website'), JSON.stringify(saved));
await t.unmount();
await mount(h(MemoryRouter, { key: 'ro' }, h(CallTrackingSection, { accountId: ACCOUNT, canEdit: false })));
await waitFor(() => text().includes('Number pools'));
check('tracking: people who cannot change settings get no buttons to change', !button('New number pool') && !button('Delete Website'));
await finish();
