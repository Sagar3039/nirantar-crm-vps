/**
 * Integration test: Opportunities board when the pipeline has deals but none is open (all won / lost).
 * GoHighLevel keeps the stage columns on screen, empty, so a deal can still be added to a stage.
 * QA bug B6 (docs/vps/QA_REPORT.md): the board was replaced by "No Matching Opportunities".
 * Real VPS API (vps-harness.mjs). Run: node tests/integration/opportunities-empty-stages.integration.mjs
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/opportunities' });
const { h, check, text, waitFor, mount, api, settle, typeInto, finish, ACCOUNT } = t;
const { default: PipelineBoard } = await t.server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const P = (await api('GET', `${A}/pipelines`)).pipelines.find((p) => p.is_default);
const deal = (await api('POST', `${A}/deals`, { title: 'Closed deal', value: 1000, pipeline_id: P.id, stage_id: P.stages[0].id })).deal;
await api('PATCH', `${A}/deals/${deal.id}`, { status: 'won' });

await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/opportunities`] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: ACCOUNT, title: 'Opportunities' }) }))),
  h(ConfirmHost)));
const columns = () => [...document.querySelectorAll('section[aria-label]')].filter((s) => /: \d+ opportunit/.test(s.getAttribute('aria-label')));
await waitFor(() => columns().length > 0 || text().includes('No Matching Opportunities'));

const labels = columns().map((s) => s.getAttribute('aria-label'));
check('no open deals: every stage column is shown', labels.length === P.stages.length, JSON.stringify(labels) + ' ' + text().slice(0, 300));
check('no open deals: each column is empty (0)', labels.every((l) => /: 0 opportunities/.test(l)), JSON.stringify(labels));
check('no open deals: no "No Matching Opportunities" panel', !text().includes('No Matching Opportunities'), text().slice(0, 300));
check('no open deals: the won deal is not on the open board', !text().includes('Closed deal'));

// A search that matches nothing still says so.
const search = document.querySelector('input[type="search"], input[placeholder*="Search" i]');
if (search) {
  await typeInto(search, 'zzz-nothing');
  await settle(6);
  check('search with no match: the no-match message shows', text().includes('No Matching Opportunities'), text().slice(0, 300));
} else {
  check('search box found', false);
}
await finish();
