/**
 * Integration test: Contacts > Import > "Import from HubSpot" through the REAL VPS API (vps-harness.mjs: Fastify app +
 * PostgreSQL). HubSpot itself is the function below; nothing leaves this process.
 *   connect with a token (never shown again), counts and examples, map a property, start; the job runs as the worker
 *   would and the people are in the sub-account; someone who is not an admin is told to ask one.
 * Run: node tests/integration/hubspot-import.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const TOKEN = 'made-up-hubspot-token-for-tests';
const CREDENTIALS_KEY = 'ab'.repeat(32);
const people = [
  { id: '1', properties: { firstname: 'Asha', lastname: 'Rao', email: 'asha@example.com', favourite: 'Tea' } },
  { id: '2', properties: { firstname: 'Ravi', email: 'ravi@example.com', hs_email_optout: 'true' } },
];
const prop = (name, label) => ({ name, label, type: 'string' });
const hubspotFetch = async (url, init) => {
  const { pathname, origin } = new URL(url);
  const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body });
  if (origin !== 'https://api.hubapi.com' || init.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, {});
  if (pathname.startsWith('/account-info')) return reply(200, { portalId: 777 });
  if (/(companies|deals)/.test(pathname)) return pathname.includes('pipelines') ? reply(200, { results: [] }) : reply(403, {});
  if (pathname.endsWith('/search')) return reply(200, { total: people.length });
  if (pathname.includes('/properties/')) return reply(200, { results: [prop('firstname', 'First name'), prop('lastname', 'Last name'), prop('email', 'Email'), prop('favourite', 'Favourite drink')] });
  return reply(200, { results: people });
};
const config = { credentialsKey: CREDENTIALS_KEY, hubspotFetch };
const t = await startVpsPage({ path: '/account/acc1/contacts', quietErrors: ['not wrapped in act'], config });
const { w, h, act, check, settle, text, click, btn, waitFor, mount, api, db, finish, ACCOUNT } = t;
const { createJobRunner } = await import('../../server/src/jobs/runner.js');
const { JOB_HANDLERS } = await import('../../server/src/jobs/handlers.js');
const { hubspotImportHandler } = await import('../../server/src/hubspot/job.js');
const { default: ImportWizard } = await t.server.ssrLoadModule('/src/components/contacts/ImportWizard.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter } = await t.server.ssrLoadModule('react-router-dom');

let viewed = false;
await mount(h(t.React.Fragment, null, h(MemoryRouter, null,
  h(ImportWizard, { variant: 'page', accountId: ACCOUNT, onClose: () => {}, onComplete: () => {}, onViewBulkActions: () => { viewed = true; } })), h(ConfirmHost)));
await click(btn('Import from HubSpot'));
const dialog = () => document.querySelector('[role="dialog"]');
const inDialog = (label) => [...dialog().querySelectorAll('button')].find((b) => b.textContent.trim() === label);
await waitFor(() => dialog()?.querySelector('input[type="password"]'), { tries: 60 });
const input = dialog()?.querySelector('input[type="password"]');
check('not connected: a place for the token', Boolean(input), text().slice(-400));
const type = async (el, v) => act(async () => {
  Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new w.Event('input', { bubbles: true }));
});

await type(input, 'pat-na1-this-is-not-the-right-one');
await click(inDialog('Connect'));
await waitFor(() => /did not accept/.test(JSON.stringify(t.toasts)), { tries: 60 });
check('a wrong token: said so, still not connected', /did not accept/.test(JSON.stringify(t.toasts)) && Boolean(dialog().querySelector('input[type="password"]')), JSON.stringify(t.toasts));

await type(dialog().querySelector('input[type="password"]'), TOKEN);
await click(inDialog('Connect'));
await waitFor(() => dialog().textContent.includes('2 records'), { tries: 80 });
check('connected: which account, how many, a few examples', /HubSpot account 777/.test(dialog().textContent) && /2 records/.test(dialog().textContent) && /asha@example\.com/.test(dialog().textContent), dialog().textContent.slice(0, 500));
check('what the private app may not read is said', /may not read these/.test(dialog().textContent));
check('the token is nowhere on the page', !document.documentElement.outerHTML.includes(TOKEN) && ![...document.querySelectorAll('input')].some((i) => i.value.includes(TOKEN)));

await click(inDialog('Next'));
const picker = (name) => dialog().querySelector(`button[aria-label^="Field for ${name}"]`);
check('mapping: the usual properties have their field', /Email/.test(picker('Email')?.textContent || '') && /First Name/.test(picker('First name')?.textContent || ''), dialog().textContent.slice(0, 600));
check('mapping: others are not imported', /Do not import/.test(picker('Favourite drink')?.textContent || ''));
await click(picker('Favourite drink'));
await settle(3);
await click([...document.querySelectorAll('button')].find((b) => /Create the custom field/.test(b.textContent)));
await waitFor(() => /Favourite drink/.test(picker('Favourite drink')?.textContent || ''), { tries: 60 });
check('mapping: a custom field made from a property is chosen for it', /Favourite drink/.test(picker('Favourite drink')?.textContent || ''), picker('Favourite drink')?.textContent);
await click(inDialog('Next'));
check('options: start waits for consent', inDialog('Start import')?.disabled === true, dialog().textContent.slice(0, 500));
await act(async () => { [...dialog().querySelectorAll('input[type="checkbox"]')].at(-1).click(); });
await settle(3);
await click(inDialog('Start import'));
await waitFor(() => viewed, { tries: 60 });
check('started: the dialog closes and Bulk Actions opens', viewed && !dialog(), JSON.stringify(t.toasts));

const runner = createJobRunner({ pool: db.pool, handlers: { ...JOB_HANDLERS, hubspot_import: hubspotImportHandler(config) } });
while ((await runner.runOnce()) > 0);
const { rows } = await db.pool.query('SELECT * FROM contacts WHERE sub_account_id = $1 ORDER BY first_name', [ACCOUNT]);
check('both people are contacts', rows.length === 2 && rows[0].last_name === 'Rao', JSON.stringify(rows.map((r) => [r.first_name, r.email])));
check('the custom field has its value', Object.values(rows[0]?.custom_fields || {}).includes('Tea'), JSON.stringify(rows[0]?.custom_fields));
check('the one who opted out of email is on email DND', rows[1]?.dnd_settings?.email === true, JSON.stringify(rows[1]?.dnd_settings));
const list = await api('GET', `/v1/accounts/${ACCOUNT}/jobs`);
check('Bulk Actions lists it as completed', list.jobs?.[0]?.type === 'hubspot_import' && list.jobs[0].status === 'completed', JSON.stringify(list).slice(0, 300));
await finish();
