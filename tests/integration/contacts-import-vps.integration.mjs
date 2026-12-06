/**
 * Integration test: Contacts > Import with a CSV through the REAL VPS API (vps-harness.mjs: Fastify app + PostgreSQL),
 * through to the contacts list. The older contacts-import test runs against the Firebase fake; imports now run as a
 * server job (POST /jobs/imports, drained here as the worker would). What a person sees and what reaches PostgreSQL:
 *   the wizard reads the file, maps the columns by name and starts the import; it closes and the job runs on the server
 *   new rows become contacts (name, email, phone in E.164, tags); a row with an existing contact's email updates it
 *   (no duplicate); the Contacts list then shows the imported people and the new total
 * Run: node tests/integration/contacts-import-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/contacts', quietErrors: ['not wrapped in act'] });
const { w, h, act, check, settle, text, click, btn, waitFor, mount, unmount, api, db, jobs, finish, ACCOUNT } = t;
const { default: ImportWizard } = await t.server.ssrLoadModule('/src/components/contacts/ImportWizard.jsx');
const { default: AccountContacts } = await t.server.ssrLoadModule('/src/pages/account/AccountContacts.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}`;
const contactsBy = async (email) => (await db.pool.query('SELECT * FROM contacts WHERE sub_account_id = $1 AND lower(email) = $2 AND deleted_at IS NULL', [ACCOUNT, email])).rows;

await api('POST', `${A}/contacts`, { first_name: 'Old', last_name: 'Timer', email: 'old.timer@example.com', phone: '+919800000001' });

const CSV = [
  'First Name,Last Name,Email,Phone,Tags',
  'Asha,Rao,asha.rao@example.com,+919876543210,csv-import',
  'Ravi,Kumar,ravi.kumar@example.com,+919812345678,csv-import',
  'Old,Timer,old.timer@example.com,+919800000001,returning',
].join('\n');

let closed = false;
await mount(h(t.React.Fragment, null, h(MemoryRouter, null,
  h(ImportWizard, { variant: 'page', accountId: ACCOUNT, onClose: () => { closed = true; }, onComplete: () => {} })), h(ConfirmHost)));
await click(btn('Continue'));
const input = document.querySelector('input[type="file"]');
const file = new w.File([CSV], 'leads.csv', { type: 'text/csv' });
Object.defineProperty(input, 'files', { value: [file], configurable: true });
await act(async () => { input.dispatchEvent(new w.Event('change', { bubbles: true })); });
await settle(15);
check('wizard: the file is read', text().includes('leads.csv'), text().slice(0, 300));
await click(btn('Continue'));
check('wizard: the mapping step', text().includes('Mapped columns'), text().slice(0, 300));
const picker = (col) => [...document.querySelectorAll('button[aria-haspopup="listbox"]')].find((b) => (b.getAttribute('aria-label') || '').startsWith(`Field for column ${col}: `));
check('wizard: columns map by name', ['First Name', 'Last Name', 'Email', 'Phone', 'Tags'].every((c) => picker(c) && !/Please select/.test(picker(c).textContent)), ['First Name', 'Email', 'Tags'].map((c) => picker(c)?.textContent).join(' | '));
await click(btn('Continue'));
const consent = [...document.querySelectorAll('input[type="checkbox"]')].at(-1);
if (consent && !consent.checked) await act(async () => { consent.click(); });
await settle(3);
await click(btn('Start Import'));
await waitFor(async () => (await db.pool.query("SELECT count(*)::int AS n FROM jobs WHERE sub_account_id = $1", [ACCOUNT]).catch(() => ({ rows: [{ n: 0 }] }))).rows[0].n > 0 || closed, { tries: 60 });
check('wizard: closes once the import is handed to the server', closed, text().slice(-300));
await jobs.drain();
await settle(5);

const asha = (await contactsBy('asha.rao@example.com'))[0];
check('import: a new row becomes a contact with its name, phone and tag', asha?.first_name === 'Asha' && asha?.last_name === 'Rao' && asha?.phone === '+919876543210' && (asha?.tags || []).includes('csv-import'), JSON.stringify(asha && { f: asha.first_name, l: asha.last_name, p: asha.phone, t: asha.tags }));
check('import: the second new row too', (await contactsBy('ravi.kumar@example.com')).length === 1);
const old = await contactsBy('old.timer@example.com');
check('import: an existing email updates that contact (no duplicate)', old.length === 1 && (old[0].tags || []).includes('returning'), JSON.stringify(old.map((c) => ({ id: c.id, t: c.tags }))));
const total = (await db.pool.query('SELECT count(*)::int AS n FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL', [ACCOUNT])).rows[0].n;
check('import: 2 created + 1 updated = 3 contacts in all', total === 3, String(total));
await unmount();

// ---- the Contacts list ----
await mount(h(t.React.Fragment, null, h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/contacts`] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/contacts', element: h(AccountContacts) }))), h(ConfirmHost)));
await waitFor(() => text().includes('Asha') && text().includes('Ravi'), { tries: 90 });
check('list: the imported contacts are listed', ['Asha', 'Ravi', 'Old'].every((n) => text().includes(n)), text().slice(0, 600));
check('list: the total says 3 contacts', (text().match(/\d+ contacts?/g) || []).includes('3 contacts'), (text().match(/\d+ contacts?/g) || []).join(' | '));
await finish();
