/**
 * Integration test: the Opportunities board (PipelineBoard) mounted for real in jsdom against the REAL VPS API
 * (vps-harness.mjs: Fastify app + PostgreSQL; every sub-account is on the VPS, Firebase is sign-in only).
 * What a person sees and what reaches PostgreSQL:
 *   an Indian account without a saved currency shows ₹ totals (and no $)
 *   dragging a card to another column writes the stage (id + name + last_stage_change) and the card moves
 *   a refused move (a viewer) says so in words and the card stays where it was
 *   a teammate's change shows on the board after the live event, and saving the opportunity window afterwards keeps it
 *     (only the fields changed in the window are written)
 *   the Filters panel offers only custom fields something writes (not "Deal Value", "Close Date"...)
 *   pipelines made in Settings are listed after the older ones (default first)
 *   the board never touches Firestore
 * Run: node tests/integration/opportunities-board.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/opportunities', quietErrors: ['Move failed'] });
const { w, h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, toasts, mock, signInAs, finish, ACCOUNT } = t;
const { default: PipelineBoard } = await t.server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const P = (await api('GET', `${A}/pipelines`)).pipelines.find((p) => p.is_default);
const [S0, S1, S2] = P.stages;
const jane = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', phone: '+919876543210' })).contact;
const ravi = (await api('POST', `${A}/contacts`, { first_name: 'Ravi', last_name: 'Kumar' })).contact;
const d1 = (await api('POST', `${A}/deals`, { title: 'Implant plan', value: 150000, pipeline_id: P.id, stage_id: S0.id, contact_id: jane.id })).deal;
const d2 = (await api('POST', `${A}/deals`, { title: 'Braces', value: 50000, pipeline_id: P.id, stage_id: S1.id, contact_id: ravi.id })).deal;
await api('POST', `${A}/pipelines`, { name: 'Made In Settings', stages: [{ name: 'New' }] });
// What Settings > Custom Fields creates by default for opportunities, plus one of the clinic's own.
for (const [i, name] of ['Deal Value', 'Close Date', 'Stage', 'Lost Reason', 'Campaign'].entries()) {
  await db.pool.query('INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type, data) VALUES ($1, $2, $3, $4, $5, $6)',
    [`cf${i}`, ACCOUNT, 'Opportunity', name, 'text', { sub_account_id: ACCOUNT, object_type: 'Opportunity', field_name: name, field_type: 'text' }]);
}
const dbDeal = async (id) => (await db.pool.query('SELECT * FROM deals WHERE id = $1', [id])).rows[0];
const firestoreBefore = mock.log.length;

await mount(h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/opportunities`] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: ACCOUNT, title: 'Opportunities' }) }))),
  h(ConfirmHost)));
const column = (name) => [...document.querySelectorAll('section[aria-label]')].find((s) => s.getAttribute('aria-label').startsWith(`${name}:`));
const card = (title) => [...document.querySelectorAll('article')].find((a) => a.textContent.includes(title));
await waitFor(() => Boolean(card('Implant plan') && card('Braces')));

check('board: both opportunities are shown', Boolean(card('Implant plan')) && Boolean(card('Braces')), text().slice(0, 400));
check('board: an Indian account without a saved currency shows ₹ totals', text().includes('₹1,50,000') || text().includes('₹150,000'), text().slice(0, 600));
check('board: no dollar sign anywhere', !text().includes('$'), text().slice(0, 600));

const dragTo = async (cardEl, columnEl) => {
  const data = {};
  const dataTransfer = { setData: (k, v) => { data[k] = v; }, getData: (k) => data[k] || '', effectAllowed: 'all', dropEffect: 'move' };
  const fire = (el, type) => { const e = new w.Event(type, { bubbles: true, cancelable: true }); e.dataTransfer = dataTransfer; el.dispatchEvent(e); };
  await act(async () => { fire(cardEl, 'dragstart'); });
  await act(async () => { fire(columnEl, 'dragover'); });
  await act(async () => { fire(columnEl, 'drop'); });
  await act(async () => { fire(cardEl, 'dragend'); });
  await settle(8);
};
const before = await dbDeal(d1.id);
await dragTo(card('Implant plan'), column(S2.name));
await waitFor(async () => (await dbDeal(d1.id)).stage_id === S2.id);
const moved = await dbDeal(d1.id);
check('drag: the stage id and name are written together', moved.stage_id === S2.id && moved.stage === S2.name, JSON.stringify({ id: moved.stage_id, name: moved.stage }));
check('drag: the time in stage restarts', new Date(moved.last_stage_change || 0).getTime() > new Date(before.last_stage_change || before.created_at).getTime());
t.stream.emit({ entity_type: 'deal', entity_id: d1.id });
await waitFor(() => Boolean(column(S2.name)?.textContent.includes('Implant plan')));
check('drag: the card shows in its new column', Boolean(column(S2.name)?.textContent.includes('Implant plan')) && !column(S0.name)?.textContent.includes('Implant plan'), text(column(S2.name)));
check('drag: confirmation toast', toasts.list.some((x) => x.type === 'success' && x.message.includes(`Moved to "${S2.name}"`)), JSON.stringify(toasts.list));
const moveRows = (await db.pool.query("SELECT topic FROM outbox WHERE entity_id = $1 AND topic = 'deal.stage_changed'", [d1.id])).rows;
check('drag: the move is recorded as a stage change (workflow triggers, Forecast)', moveRows.length >= 1);

// ---- refused move: a viewer drags a card ----
signInAs('viewer1');
toasts.list.length = 0;
await dragTo(card('Braces'), column(S0.name));
await settle(6);
signInAs('u1');
check('refused move: the card stays in its column (PostgreSQL unchanged)', (await dbDeal(d2.id)).stage_id === S1.id && Boolean(column(S1.name)?.textContent.includes('Braces')), text(column(S1.name)));
check('refused move: says why in words (no error code)', toasts.list.some((x) => x.type === 'error' && /permission/i.test(x.message) && !/\[\d{3}\]|permission-denied/.test(x.message)), JSON.stringify(toasts.list));

// ---- a teammate's change + the opportunity window ----
await click(btn('Braces', card('Braces')));
const dialog = () => document.querySelector('[role="dialog"]');
check('window: opens on the card', Boolean(dialog()) && text(dialog()).includes('Edit Opportunity'), text().slice(0, 300));
await api('PATCH', `${A}/deals/${d2.id}`, { stage_id: S2.id, tags: ['hot'] }, 'teammate');
t.stream.emit({ entity_type: 'deal', entity_id: d2.id });
await waitFor(() => Boolean(column(S2.name)?.textContent.includes('Braces')));
check("live: the teammate's move shows on the board", Boolean(column(S2.name)?.textContent.includes('Braces')), text(column(S2.name)));
if (dialog()) {
  await typeInto(dialog().querySelector('#opp-value'), '65000');
  await click(btn('Save Changes', dialog()));
}
await waitFor(async () => Number((await dbDeal(d2.id)).value) === 65000);
const saved = await dbDeal(d2.id);
check('window: the new value is saved', Number(saved.value) === 65000, JSON.stringify(saved.value));
check("window: saving keeps the teammate's stage (no lost update)", saved.stage_id === S2.id && saved.stage === S2.name, JSON.stringify(saved.stage_id));
check("window: saving keeps the teammate's tag", Array.isArray(saved.tags) && saved.tags.includes('hot'), JSON.stringify(saved.tags));
await waitFor(() => !dialog());
check('window: closes after saving', !dialog());

// ---- filters ----
await click(btn('Filters'));
const panel = text();
check("filters: the clinic's own custom field is offered", panel.includes('Campaign'), panel.slice(-800));
check('filters: built-in-named custom fields nothing writes are not offered', !/Deal Value|Close Date|Lost Reason/.test(panel), panel.slice(-800));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(3);

// ---- pipelines order ----
await click([...document.querySelectorAll('[role="tab"]')].find((x) => x.textContent.includes('Pipelines')));
await settle(6);
const rows = [...document.querySelectorAll('tbody tr')].map((tr) => tr.querySelector('td button')?.textContent.trim()).filter(Boolean);
check('pipelines: default first, a pipeline made in Settings last', rows[0] === P.name && rows.at(-1) === 'Made In Settings' && rows.length === 4, JSON.stringify(rows));

check('the board never reads or writes Firestore', mock.log.length === firestoreBefore && [...mock.store.keys()].every((k) => !/^(Deal|Pipeline|Activity|OpportunityView)\//.test(k)), JSON.stringify(mock.log.slice(firestoreBefore, firestoreBefore + 3)));
await finish();
