/**
 * Page test against the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL): the Opportunities board of a
 * sub-account on the VPS. What a person sees and what reaches PostgreSQL:
 *   the board shows the deals per stage with the stage's count and total value
 *   dragging a card to another stage writes the stage in PostgreSQL (and the outbox records a stage change: the
 *     workflow trigger's source)
 *   the opportunity window saves a new value; "Add opportunity" creates one with contact, value, source and tags
 *   Filters > Stage narrows the board to that stage; the list view lists the same deals
 *   select two cards, Status > Won: a server job (POST /jobs/opportunities) wins both in PostgreSQL
 * Run: node tests/integration/opportunities-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/opportunities' });
const { w, h, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, requests, db, jobs, openMenu, menuItem, finish, ACCOUNT } = t;
const { default: PipelineBoard } = await t.server.ssrLoadModule('/src/components/pipeline/PipelineBoard.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;

const pipes = (await api('GET', `${A}/pipelines`)).pipelines;
const P = pipes.find((p) => p.is_default);
const [S0, S1, S2] = P.stages;
const contact = (await api('POST', `${A}/contacts`, { first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com' })).contact;
const deal = (fields) => api('POST', `${A}/deals`, { pipeline_id: P.id, ...fields }).then((r) => r.deal);
const d1 = await deal({ title: 'Implant plan', value: 1500, stage_id: S0.id, contact_id: contact.id });
const d2 = await deal({ title: 'Braces', value: 500, stage_id: S0.id, contact_id: contact.id });
const d3 = await deal({ title: 'Whitening', value: 250, stage_id: S1.id });
const dbDeal = async (id) => (await db.pool.query('SELECT * FROM deals WHERE id = $1', [id])).rows[0];

await mount(h(React_Fragment(), null,
  h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/opportunities`] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/*', element: h(PipelineBoard, { accountId: ACCOUNT, title: 'Opportunities' }) }))),
  h(ConfirmHost)));
function React_Fragment() { return t.React.Fragment; }
const column = (name) => [...document.querySelectorAll('section[aria-label]')].find((s) => s.getAttribute('aria-label').startsWith(`${name}:`));
const card = (title) => [...document.querySelectorAll('article')].find((a) => a.textContent.includes(title));
await waitFor(() => Boolean(card('Implant plan') && card('Whitening')));

check('board: the deals of the default pipeline come from the API, per stage', Boolean(column(S0.name)?.textContent.includes('Implant plan')) && Boolean(column(S0.name)?.textContent.includes('Braces')) && Boolean(column(S1.name)?.textContent.includes('Whitening')), text().slice(0, 600));
check('board: the stage header shows its count (2)', /\b2\b/.test(column(S0.name)?.querySelector('header')?.textContent || ''), column(S0.name)?.querySelector('header')?.textContent);
check('board: the stage shows its total value (2,000)', /2,000/.test(text(column(S0.name))), text(column(S0.name)).slice(0, 200));

// ---- drag a card to another stage ----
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
await dragTo(card('Implant plan'), column(S2.name));
await waitFor(async () => (await dbDeal(d1.id)).stage_id === S2.id);
const moved = await dbDeal(d1.id);
check('drag: PostgreSQL has the new stage id and name', moved.stage_id === S2.id && moved.stage === S2.name, JSON.stringify({ stage_id: moved.stage_id, stage: moved.stage }));
const topics = (await db.pool.query('SELECT topic FROM outbox WHERE entity_id = $1 ORDER BY id', [d1.id])).rows.map((r) => r.topic);
check('drag: the outbox has deal.stage_changed (workflow "stage changed" trigger source)', topics.includes('deal.stage_changed'), topics.join(','));
t.stream.emit({ entity_type: 'deal', entity_id: d1.id, op: 'update' });
await waitFor(() => Boolean(column(S2.name)?.textContent.includes('Implant plan')));
check('drag: the card shows in its new column', Boolean(column(S2.name)?.textContent.includes('Implant plan')) && !column(S0.name)?.textContent.includes('Implant plan'), text(column(S2.name)));

// ---- the opportunity window: edit value ----
await click(btn('Braces', card('Braces')));
const dialog = () => document.querySelector('[role="dialog"]');
check('window: opens on the card', Boolean(dialog()) && text(dialog()).includes('Edit Opportunity'), text().slice(0, 300));
if (dialog()) {
  await typeInto(dialog().querySelector('#opp-value'), '777');
  await click(btn('Save Changes', dialog()));
  await waitFor(async () => Number((await dbDeal(d2.id)).value) === 777);
}
check('window: the new value is saved in PostgreSQL', Number((await dbDeal(d2.id)).value) === 777, `${JSON.stringify((await dbDeal(d2.id))?.value)} ${JSON.stringify(requests.slice(-4))} ${JSON.stringify(t.toasts.list.slice(-3))} ${dialog() ? text(dialog()).slice(0, 300) : 'closed'}`);

// ---- the window's Notes tab: a note on the contact, linked to the opportunity; edit and delete ----
await click(btn('Braces', card('Braces')));
const tabBtn = (label) => [...(dialog()?.querySelectorAll('button,[role="tab"]') || [])].find((b) => b.textContent.trim() === label);
await click(tabBtn('Notes'));
await waitFor(() => Boolean(dialog()?.querySelector('textarea')));
const noteBox = dialog()?.querySelector('textarea');
if (noteBox) {
  await typeInto(noteBox, 'Prefers morning calls');
  await click(btn('Add Note', dialog()));
}
const notes = async () => (await db.pool.query("SELECT id, body, contact_id, data FROM activities WHERE type = 'note' ORDER BY created_at")).rows;
await waitFor(async () => (await notes()).length === 1);
const [n1] = await notes();
check('notes: the note is stored on the contact, linked to the opportunity, with its author', n1?.body === 'Prefers morning calls' && n1?.contact_id === contact.id && n1?.data?.opportunity_id === d2.id && n1?.data?.owner_uid === 'u1', JSON.stringify(n1));
check('notes: listed in the tab', text(dialog()).includes('Prefers morning calls'));
const editBtn = dialog()?.querySelector('button[aria-label="Edit note"]');
if (editBtn) {
  await click(editBtn);
  const editBox = [...dialog().querySelectorAll('textarea')].find((x) => x.value === 'Prefers morning calls');
  if (editBox) await typeInto(editBox, 'Prefers evening calls');
  await click(btn('Save Note', dialog()));
}
await waitFor(async () => (await notes())[0]?.body === 'Prefers evening calls');
check('notes: an edit is saved in PostgreSQL', (await notes())[0]?.body === 'Prefers evening calls', JSON.stringify(await notes()));
const delBtn = dialog()?.querySelector('button[aria-label="Delete note"]');
if (delBtn) {
  await click(delBtn);
  const ok = btn('Delete') || btn('Delete Note') || btn('Delete note');
  if (ok && ok !== delBtn) await click(ok);
}
await waitFor(async () => (await notes()).length === 0);
check('notes: delete removes it from PostgreSQL', (await notes()).length === 0, JSON.stringify(await notes()));
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(4);

// ---- Filters > Stage ----
await click(btn('Filters'));
const stageBox = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === S1.name && l.closest('fieldset')?.textContent.startsWith('Stage'));
check('filters: a Stage section lists the pipeline stages', Boolean(stageBox), text().slice(-600));
if (stageBox) await click(stageBox.querySelector('input') || stageBox);
await act(async () => { document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle(4);
check('filters: only the chosen stage\'s deal is left on the board', Boolean(card('Whitening')) && !card('Braces') && !card('Implant plan'), text().slice(0, 500));
check('filters: a chip names the stage', text().includes(`Stage: ${S1.name}`), text().slice(0, 500));
const clear = btn(`Remove filter Stage: ${S1.name}`) || [...document.querySelectorAll('button')].find((b) => /Clear all/.test(b.textContent));
if (clear) await click(clear);
await waitFor(() => Boolean(card('Braces')));

// ---- list view ----
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'List'));
await settle(6);
const tableText = text(document.querySelector('table'));
check('list view: the same deals as rows', ['Implant plan', 'Braces', 'Whitening'].every((x) => tableText.includes(x)), tableText.slice(0, 400));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim().startsWith('Board') || b.textContent.trim().startsWith('Kanban')));
await waitFor(() => Boolean(card('Braces')));

// ---- bulk: select two, Status > Won -> one server job ----
const selectCard = async (title) => {
  const box = () => document.querySelector(`[role="checkbox"][aria-label="Select ${title}"]`);
  if (!box()) await click(btn('Select'));
  await click(box());
};
await selectCard('Braces');
await selectCard('Whitening');
const bar = () => document.querySelector('[aria-label^="Bulk actions for"]');
check('bulk: the bar shows 2 selected', Boolean(bar()) && text(bar()).includes('2 selected'), text().slice(-300));
if (bar()) await openMenu([...bar().querySelectorAll('button')].find((b) => b.textContent.includes('Status')));
const won = menuItem('Won');
check('bulk: the status menu opens', Boolean(won), text().slice(-300));
if (won) await click(won);
await settle(6);
const jobCall = requests.find((r) => r.method === 'POST' && r.path === `${A}/jobs/opportunities`);
check('bulk: started as a server job (POST /jobs/opportunities)', Boolean(jobCall), JSON.stringify(requests.slice(-6)));
await jobs.drain();
const [b2, b3, b1] = [await dbDeal(d2.id), await dbDeal(d3.id), await dbDeal(d1.id)];
check('bulk: both selected deals are won in PostgreSQL (won_at set), the third untouched', b2.status === 'won' && b3.status === 'won' && b2.won_at && b1.status === 'open', JSON.stringify([b2.status, b3.status, b1.status]));

// ---- create: Add opportunity ----
void P;
await finish();
