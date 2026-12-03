/**
 * Page tests: opportunity bulk work runs as server jobs on the VPS (server/src/jobs, the `jobs` table), against the
 * REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL; Firebase is sign-in only). The job runner is drained by the
 * test the way the worker would, so a job can be left half-way while the page closes. Checks:
 *   the board's bulk status / delete start a server job, and the job finishes after the page is closed mid-way;
 *   an opportunity import planned in the browser is done by the server: new contacts once, the per-row report, and it
 *     carries on when the window stops following it;
 *   Contacts > "Create opportunities" (startDealsJob create_opportunities) runs the same way;
 *   deleting a pipeline with opportunities (usePipelineDelete): a server job moves them all, then deletes the pipeline
 *     and makes the destination the default - also when the window is closed right after it started; the pipeline
 *     editor's stage deletes / renames go with the save (PATCH .../pipelines/:id { moves }) and run as a job.
 * Company imports are covered by the companies suites (their own owner).
 * Run: node tests/integration/opportunity-server-jobs.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/opportunities', quietErrors: ['[oppImport]'] });
const { h, act, check, settle, text, click, btn, waitFor, mount, unmount, api, db, jobs, openMenu, menuItem, toasts, finish, ACCOUNT } = t;
const { default: PipelineBoard } = await t.server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const importModel = await t.server.ssrLoadModule('/src/components/pipeline/manage/importModel.js');
const runner = await t.server.ssrLoadModule('/src/components/pipeline/manage/importRunner.js');
const { startDealsJob } = await t.server.ssrLoadModule('/src/lib/bulkActions.js');
const { pgUpdatePipeline } = await t.server.ssrLoadModule('/src/lib/opportunitiesApi.js');
const { usePipelineDelete } = await t.server.ssrLoadModule('/src/components/pipeline/manage/DeletePipelineDialog.jsx');
const A = `/v1/accounts/${ACCOUNT}`;
const q = (sql, vals) => db.pool.query(sql, vals).then((r) => r.rows);

const P = (await api('GET', `${A}/pipelines`)).pipelines.find((p) => p.is_default);
const [S0, S1] = P.stages;
const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@x.com' })).contact;
const ravi = (await api('POST', `${A}/contacts`, { first_name: 'Ravi', last_name: 'Kumar' })).contact;
const deal = (title) => api('POST', `${A}/deals`, { title, value: 100, pipeline_id: P.id, stage_id: S0.id }).then((r) => r.deal);
const d1 = await deal('Implant plan');
const d2 = await deal('Braces');
const d3 = await deal('Whitening');
const dealRow = async (id) => (await q('SELECT * FROM deals WHERE id = $1', [id]))[0];
const jobsOf = (type) => q('SELECT * FROM jobs WHERE sub_account_id = $1 AND type = $2 ORDER BY created_at', [ACCOUNT, type]);

const board = () => h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/opportunities`] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: ACCOUNT, title: 'Opportunities' }) }))),
  h(ConfirmHost));
const card = (title) => [...document.querySelectorAll('article')].find((a) => a.textContent.includes(title));
const bar = () => document.querySelector('[aria-label^="Bulk actions for"]');
const selectCard = async (title) => {
  const box = () => document.querySelector(`[role="checkbox"][aria-label="Select ${title}"]`);
  if (!box()) await click(btn('Select'));
  await click(box());
};
const pickStatus = async (label) => {
  await openMenu([...(bar() || document.body).querySelectorAll('button')].find((b) => b.textContent.includes('Status')));
  await click(menuItem(label));
};

// ---- board: bulk status on the server ----
await mount(board());
await waitFor(() => Boolean(card('Implant plan') && card('Whitening')));
await selectCard('Implant plan');
await selectCard('Braces');
check('board: the bulk bar shows 2 selected', Boolean(bar()) && text(bar()).includes('2 selected'), text().slice(0, 300));
await pickStatus('Won');
await settle(4);
let [job] = await jobsOf('opportunities_update');
check('board: a server job was started (the jobs table)', Boolean(job), JSON.stringify(await q('SELECT type FROM jobs')));
await jobs.drain();
job = (await jobsOf('opportunities_update'))[0];
check('board: both deals are won, the third untouched', (await dealRow(d1.id)).status === 'won' && (await dealRow(d2.id)).status === 'won' && (await dealRow(d3.id)).status === 'open');
check('board: written through the deal rules (won_at) and stamped as the bulk action', Boolean((await dealRow(d1.id)).won_at) && (await q("SELECT count(*)::int AS n FROM outbox WHERE entity_id = $1 AND topic = 'deal.status_changed' AND actor ->> 'source' = 'bulk'", [d1.id]))[0].n >= 1);
check('board: the job finished, 2 changed', job?.status === 'completed' && Number(job?.stats?.changed) === 2, JSON.stringify({ s: job?.status, st: job?.stats }));
check('board: says it runs on the server', toasts.list.some((x) => x.type === 'success' && /on the server/.test(x.message)), JSON.stringify(toasts.list));

// ---- the page is closed while the job runs: it still finishes ----
toasts.list.length = 0;
t.stream.emit({ entity_type: 'deal' });
await waitFor(() => !card('Implant plan'));
await selectCard('Whitening');
await pickStatus('Abandoned');
await settle(4);
const queued = (await jobsOf('opportunities_update')).at(-1);
check('closed page: the job exists before the page goes', queued && ['queued', 'in_progress'].includes(queued.status), JSON.stringify(queued?.status));
await unmount();
await jobs.drain();
check('closed page: the job finished without the page', (await dealRow(d3.id)).status === 'abandoned' && (await q('SELECT status FROM jobs WHERE id = $1', [queued?.id]))[0]?.status === 'completed');

// ---- board: bulk delete on the server ----
const e1 = await deal('Delete me');
await deal('Keep me');
await mount(board());
await waitFor(() => Boolean(card('Delete me')));
await selectCard('Delete me');
await click([...bar().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Delete'));
const confirmBtn = [...document.querySelectorAll('button')].find((b) => /^Delete 1$/.test(b.textContent.trim()));
check('delete: asks first', Boolean(confirmBtn), text().slice(-300));
if (confirmBtn) await click(confirmBtn);
await settle(4);
await jobs.drain();
const del = (await jobsOf('opportunities_delete'))[0];
check('delete: a server job deleted the deal, the others stay', !(await dealRow(e1.id)) && (await q("SELECT count(*)::int AS n FROM deals WHERE title = 'Keep me'"))[0].n === 1 && del?.status === 'completed', JSON.stringify(del?.stats));
t.stream.emit({ entity_type: 'deal' });
await waitFor(() => !card('Delete me'));
check('delete: the card leaves the board', !card('Delete me'), text().slice(0, 300));
await unmount();

// ---- opportunity import: planned here, done by the server ----
const pipeline = { id: P.id, name: P.name, stages: P.stages };
const csv = [
  ['Opportunity Name', 'Value', 'Contact Name', 'Contact Email'],
  ['Deal A', '100', 'Asha Rao', 'asha@x.com'],
  ['Deal B', '200', 'Jane Doe', 'jane@x.com'],
  ['Deal C', '300', 'Asha Rao', 'asha@x.com'],
  ['', '', '', ''],
];
const mapping = importModel.autoMapColumns(csv[0]);
const rows = importModel.buildImportRows(csv.slice(1), mapping, { pipelines: [pipeline], defaultPipelineId: P.id });
const plan = importModel.planImport(rows, { contacts: [jane], deals: [], duplicateMode: 'create', createContacts: true });
const progress = [];
/** Runs an import while the "worker" drains the jobs. */
const withWorker = async (p) => {
  let done = false;
  const out = p.finally(() => { done = true; });
  while (!done) { await jobs.drain(); await new Promise((r) => setTimeout(r, 30)); }
  return out;
};
const res = await withWorker(runner.runOpportunityImport(plan, { accountId: ACCOUNT, uid: 'u1', fileName: 'deals.csv', batchId: 'imp_page1', duplicateMode: 'create' }, (done, total, phase) => progress.push(phase)));
const imported = await q("SELECT * FROM deals WHERE title IN ('Deal A', 'Deal B', 'Deal C')");
check('import: 3 opportunities created by the server', imported.length === 3 && res.counts.created === 3, JSON.stringify(res.counts));
const asha = await q("SELECT id FROM contacts WHERE email = 'asha@x.com'");
check('import: the new contact two rows share is made once', asha.length === 1 && imported.filter((d) => d.contact_id === asha[0].id).length === 2, JSON.stringify(asha));
check('import: the existing contact is linked', imported.find((d) => d.title === 'Deal B')?.contact_id === jane.id);
check('import: the report covers every row (the empty one failed with its reason)', res.results.length === 4 && res.results.find((r) => r.line === 5)?.outcome === 'failed', JSON.stringify(res.results));
check('import: progress went from sending to saving', progress[0] === 'sending' && progress.includes('saving'), progress.join());
const impJob = (await jobsOf('opportunities_import'))[0];
check('import: the server ran it (a job in the jobs table)', Boolean(impJob) && ['completed', 'completed_with_errors'].includes(impJob.status), JSON.stringify(impJob?.status));

// The window stops following the import (closed): the server carries on.
const rows2 = importModel.buildImportRows([['Deal D', '1', 'Zed', 'zed@x.com']], mapping, { pipelines: [pipeline], defaultPipelineId: P.id });
const plan2 = importModel.planImport(rows2, { contacts: [], deals: [], duplicateMode: 'create', createContacts: true });
const watchRef = { current: null };
let startedId = null;
const pending = runner.runOpportunityImport(plan2, { accountId: ACCOUNT, uid: 'u1', fileName: 'more.csv', batchId: 'imp_page2' }, null, { watchRef, onStarted: (id) => { startedId = id; } });
for (let i = 0; i < 400 && !watchRef.current; i++) await new Promise((r) => setTimeout(r, 10));
watchRef.current?.stop();
const left = await pending;
check('import closed: the window stops following, the job is still queued', left.running === true && Boolean(startedId), JSON.stringify(left));
await jobs.drain();
check('import closed: the server finished it anyway', (await q("SELECT count(*)::int AS n FROM deals WHERE title = 'Deal D'"))[0].n === 1);

// ---- Contacts > Create opportunities ----
const cj = await startDealsJob({ accountId: ACCOUNT, op: 'create_opportunities', ids: [jane.id, ravi.id], params: { pipeline_id: P.id, stage: S1.name, value: 50 } });
await jobs.drain();
const fromContacts = await q('SELECT * FROM deals WHERE contact_id = ANY($1::text[]) AND value = 50', [[jane.id, ravi.id]]);
check('create opportunities: one per contact, in the chosen stage', fromContacts.length === 2 && fromContacts.every((d) => d.stage_id === S1.id), JSON.stringify(fromContacts.map((d) => [d.stage_id, d.value])));
check('create opportunities: a server job', (await q('SELECT status FROM jobs WHERE id = $1', [cj.actionId]))[0]?.status === 'completed', JSON.stringify(cj));

// ---- pipeline delete with opportunities: moved and deleted by the server ----
const partners = (await api('POST', `${A}/pipelines`, { name: 'Partners', stages: [{ name: 'Intro' }, { name: 'Signed' }] })).pipeline;
for (let i = 0; i < 230; i++) await db.pool.query(`INSERT INTO deals (id, sub_account_id, agency_id, pipeline_id, stage_id, stage, status, title) VALUES ($1, $2, 'ag1', $3, $4, $5, 'open', $6)`, [`m${String(i).padStart(3, '0')}`, ACCOUNT, P.id, S1.id, S1.name, `Bulk ${i}`]);
const onSales = async () => (await q('SELECT count(*)::int AS n FROM deals WHERE pipeline_id = $1', [P.id]))[0].n;
const total = await onSales();
const pipelinesNow = (await api('GET', `${A}/pipelines`)).pipelines;
function Harness() {
  const { requestDelete, dialog } = usePipelineDelete({ accountId: ACCOUNT, pipelines: pipelinesNow, onDeleted: () => {} });
  return h('div', null, h('button', { type: 'button', onClick: () => requestDelete(pipelinesNow.find((x) => x.id === P.id)) }, 'Delete Sales'), dialog);
}
await mount(h(t.React.Fragment, null, h(Harness), h(ConfirmHost)));
await click(btn('Delete Sales'));
await settle(6);
const moveBtn = [...document.querySelectorAll('button')].find((b) => new RegExp(`^Move ${total} opportunities & Delete$`).test(b.textContent.trim()));
check(`pipeline delete: asks where its ${total} opportunities go`, Boolean(moveBtn), text().slice(0, 400));
if (moveBtn) await click(moveBtn);
await settle(4);
const pj = (await jobsOf('opportunities_stage_move')).at(-1) || (await q("SELECT * FROM jobs WHERE type LIKE '%pipeline%' ORDER BY created_at DESC LIMIT 1"))[0];
check('pipeline delete: one server job, named for what it does', Boolean(pj) && new RegExp(`Move opportunities from "${P.name}"`).test(pj.title || ''), JSON.stringify(pj?.title));
check('pipeline delete: nothing deleted by the browser', (await q('SELECT count(*)::int AS n FROM pipelines WHERE id = $1', [P.id]))[0].n === 1 && (await onSales()) === total);
await unmount(); // the window / tab goes away
await jobs.drain();
check('pipeline delete: the server moved every opportunity and then deleted the pipeline', (await onSales()) === 0 && (await q('SELECT count(*)::int AS n FROM pipelines WHERE id = $1', [P.id]))[0].n === 0, JSON.stringify((await q('SELECT status, stats FROM jobs WHERE id = $1', [pj?.id]))[0]));
const dest = (await q('SELECT params FROM jobs WHERE id = $1', [pj?.id]))[0]?.params || {};
const destPipe = dest.to_pipeline_id || dest.toPipelineId;
check('pipeline delete: every moved deal is in the chosen pipeline and stage', Boolean(destPipe) && (await q("SELECT count(*)::int AS n FROM deals WHERE title LIKE 'Bulk %' AND pipeline_id <> $1", [destPipe]))[0].n === 0, JSON.stringify(dest));
check('pipeline delete: a default pipeline remains', (await q('SELECT count(*)::int AS n FROM pipelines WHERE sub_account_id = $1 AND is_default', [ACCOUNT]))[0].n === 1);

// ---- pipeline editor: deleted stage + renamed stage go with the save ----
const [I0, I1] = partners.stages;
await db.pool.query("UPDATE deals SET pipeline_id = $1, stage_id = $2, stage = $3 WHERE id IN ('m000', 'm001')", [partners.id, I1.id, I1.name]);
const saved = await pgUpdatePipeline(ACCOUNT, partners.id, { name: 'Partners', stages: [{ ...I0, name: 'Introduction' }], moves: [{ from: { id: I1.id, name: I1.name }, to: { id: I0.id, name: 'Introduction' } }] });
await jobs.drain();
check('stage changes: the save answers the job id (the settings page follows it)', Boolean(saved?.actionId), JSON.stringify(Object.keys(saved || {})));
const afterEdit = await q('SELECT DISTINCT stage_id, stage FROM deals WHERE pipeline_id = $1', [partners.id]);
check("stage changes: the deleted stage's deals moved and the renamed stage's name is written, by the server", afterEdit.length === 1 && afterEdit[0].stage_id === I0.id && afterEdit[0].stage === 'Introduction', JSON.stringify(afterEdit));

void act;
await finish();
