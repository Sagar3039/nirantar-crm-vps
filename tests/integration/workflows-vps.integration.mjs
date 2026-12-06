/**
 * Integration test: Automation > Workflows list and the workflow builder, mounted in jsdom against the REAL VPS API
 * (vps-harness.mjs: Fastify app + PostgreSQL). What a person sees and what reaches PostgreSQL:
 *   the list shows the sub-account's workflows with their status and creator
 *   Create Workflow > Start From Scratch makes a draft owned by the person and opens the builder
 *   the builder shows the workflow's name and trigger, and the Publish switch publishes it
 *   row menu > Delete moves a workflow to Deleted (soft delete), after the confirm dialog
 * Run: node tests/integration/workflows-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/automation' });
const { h, check, text, click, btn, waitFor, mount, unmount, api, db, openMenu, menuItem, settle, finish, ACCOUNT, UID } = t;
const { default: AccountAutomation } = await t.server.ssrLoadModule('/src/pages/account/AccountAutomation.jsx');
const { default: AccountWorkflowBuilder } = await t.server.ssrLoadModule('/src/pages/account/AccountWorkflowBuilder.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;
const rows = async () => (await db.pool.query('SELECT id, name, status, owner_uid, deleted_at FROM automations WHERE sub_account_id = $1 ORDER BY created_at', [ACCOUNT])).rows;

const seeded = (await api('POST', `${A}/workflows`, { workflow: {
  name: 'Seeded Follow-Up',
  triggers: [{ id: 't1', type: 'contact_created', config: {} }],
  steps: [{ id: 'a1', kind: 'action', type: 'add_tag', config: { tag: 'welcomed' } }],
} })).workflow;

const at = (path) => h(t.React.Fragment, null,
  h(MemoryRouter, { initialEntries: [path] }, h(Routes, null,
    h(Route, { path: '/account/:accountId/automation', element: h(AccountAutomation) }),
    h(Route, { path: '/account/:accountId/automation/:workflowId', element: h(AccountWorkflowBuilder) }))),
  h(ConfirmHost));

// ---- list ----
await mount(at(`/account/${ACCOUNT}/automation`));
await waitFor(() => text().includes('Seeded Follow-Up'));
check('list: the workflow is shown', text().includes('Seeded Follow-Up'), text().slice(0, 400));
check('list: it is a draft', /Seeded Follow-Up.*Draft/.test(text()), text().slice(0, 600));
check('list: the creator is named (not "Former team member")', !text().includes('Former team member'), text().slice(0, 600));

// ---- create from scratch ----
const before = (await rows()).length;
await openMenu(btn('Create Workflow'));
await click(menuItem('Start From Scratch'));
await waitFor(async () => (await rows()).length === before + 1);
const created = (await rows()).at(-1);
check('create: a new workflow is saved', (await rows()).length === before + 1, JSON.stringify(await rows()));
check('create: it starts as a draft owned by the person', created?.status === 'draft' && created?.owner_uid === UID, JSON.stringify(created));
await waitFor(() => Boolean(document.querySelector('nav[aria-label="Workflow sections"]')));
check('create: the builder opens', Boolean(document.querySelector('nav[aria-label="Workflow sections"]')) && text().includes(created?.name || '?'), text().slice(0, 400));
await unmount();

// ---- builder: open + publish ----
await mount(at(`/account/${ACCOUNT}/automation/${seeded.id}`));
await waitFor(() => text().includes('Seeded Follow-Up'));
check('builder: shows the workflow name', Boolean(btn('Rename workflow Seeded Follow-Up')), text().slice(0, 400));
check('builder: shows the trigger', /Contact Created/i.test(text()), text().slice(0, 800));
const sw = document.querySelector('[role="switch"][aria-label^="Draft"]');
check('builder: the Publish switch is there and off', Boolean(sw) && sw.getAttribute('aria-checked') === 'false');
if (sw) await click(sw);
await waitFor(async () => (await rows()).find((r) => r.id === seeded.id)?.status === 'active');
check('builder: the switch publishes the workflow', (await rows()).find((r) => r.id === seeded.id)?.status === 'active', JSON.stringify(await rows()));
await settle(5);
check('builder: the switch shows published', document.querySelector('[role="switch"]')?.getAttribute('aria-checked') === 'true');
await unmount();

// ---- list: delete (soft) ----
await mount(at(`/account/${ACCOUNT}/automation`));
await waitFor(() => Boolean(btn(`Actions for ${created?.name}`)));
await openMenu(btn(`Actions for ${created?.name}`));
await click(menuItem('Delete'));
await waitFor(() => Boolean(btn('Move to Deleted')));
await click(btn('Move to Deleted'));
await waitFor(async () => Boolean((await rows()).find((r) => r.id === created?.id)?.deleted_at));
check('delete: the workflow moves to Deleted (soft delete)', Boolean((await rows()).find((r) => r.id === created?.id)?.deleted_at), JSON.stringify(await rows()));
await waitFor(() => !text().includes(created?.name));
check('delete: it leaves the list', !text().includes(created?.name), text().slice(0, 400));
check('delete: the published workflow stays', text().includes('Seeded Follow-Up') && /Seeded Follow-Up.*Published/.test(text()), text().slice(0, 600));
await finish();
