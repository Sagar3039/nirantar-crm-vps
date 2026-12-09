/**
 * Integration test: HighLevel parity of the Contacts list and the contact page (docs/vps/PARITY_CONTACTS.md), END TO END:
 * the real pages mounted in jsdom talk to the REAL VPS API (server/src/app.js buildApp) on a REAL PostgreSQL (the
 * server tests' embedded cluster, server/test/helpers/pg.js), through `fetch`. Every check reads the database back:
 * a button that only exists does not pass.
 *
 *   contact page   "2 / 3" + previous / next from the server; followers, phone type, DND per channel, email
 *                  verification + "Exclude from email verification" saved; notes add / edit / delete; tasks add /
 *                  complete / delete; workflows add / remove; documents (link) add / delete; appointments book;
 *                  opportunities and payments panels list the contact's records; audit logs dialog
 *   contacts list  columns remembered; "Unsaved changes" -> Save writes the smart list; Export runs as a server job
 *                  and downloads the CSV (custom fields included); Trigger automation as a server job; Verify emails
 *
 * Run: node tests/integration/contacts-parity.integration.mjs   (also part of `npm run test:pages`)
 */
import { JSDOM } from 'jsdom';
import { fileURLToPath } from 'node:url';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/account/S1/contacts', pretendToBeVisual: true });
const w = dom.window;
for (const k of Object.getOwnPropertyNames(w)) { if (!(k in globalThis)) { try { Object.defineProperty(globalThis, k, { get: () => w[k], set() {}, configurable: true }); } catch { /* ignore */ } } }
globalThis.localStorage = w.localStorage;
globalThis.sessionStorage = w.sessionStorage;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.Event = w.Event; globalThis.CustomEvent = w.CustomEvent;
w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
globalThis.matchMedia ??= w.matchMedia;
class RO { observe() {} unobserve() {} disconnect() {} } w.ResizeObserver = RO; globalThis.ResizeObserver = RO; w.IntersectionObserver = RO; globalThis.IntersectionObserver = RO;
class ES { constructor() { this.readyState = 0; } addEventListener() {} removeEventListener() {} close() {} } globalThis.EventSource = ES; w.EventSource = ES;
w.Element.prototype.scrollIntoView = () => {}; w.HTMLElement.prototype.scrollTo = () => {}; w.scrollTo = () => {};
w.HTMLElement.prototype.hasPointerCapture = () => false; w.HTMLElement.prototype.releasePointerCapture = () => {};
const errors = [];
console.error = (...a) => { errors.push(String(a[0]).slice(0, 200)); if (process.env.DEBUG_ERRORS) process.stderr.write(`${a.map(String).join(' ').slice(0, 3000)}
`); };
console.warn = () => {};
process.on('unhandledRejection', (e) => { errors.push(`unhandled: ${String(e?.message || e).slice(0, 160)}`); });

/* ---- the real API on a real PostgreSQL ---------------------------------------------------------------------------- */
const { startPg } = await import('../../server/test/helpers/pg.js');
const { fakeIdentity } = await import('../../server/test/helpers/fixtures.js');
const { seedTenancy } = await import('../../server/test/helpers/tenancy.js');
const { buildApp } = await import('../../server/src/app.js');
const { createJobRunner } = await import('../../server/src/jobs/runner.js');
const { createWorker } = await import('../../server/src/events/worker.js');
const { auditEntriesHandler } = await import('../../server/src/admin/audit.js');
const { setEmailResolver } = await import('../../server/src/jobs/contactParityHandlers.js');
setEmailResolver({
  async resolveMx(d) { if (d === 'good.test') return [{ exchange: 'mx.good.test', priority: 10 }]; const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; },
  async resolve4() { const e = new Error('nx'); e.code = 'ENOTFOUND'; throw e; },
});
const pgdb = await startPg();
await seedTenancy(pgdb.pool);
const api = buildApp({ pool: pgdb.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: 's', corsOrigins: [] } });
await api.ready();
const jobRunner = createJobRunner({ pool: pgdb.pool });
const q = (sql, vals) => pgdb.pool.query(sql, vals).then((r) => r.rows);
const AS = 'agencyOwner';
const requests = [];

const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), 'http://localhost');
  if (u.origin !== 'http://api.test') return realFetch ? new Response('{}', { status: 404 }) : null;
  if (u.pathname === '/v1/public/backend-config') return new Response(JSON.stringify({ pgAccounts: ['S1'], frozenAccounts: [], platformBilling: false }), { status: 200, headers: { 'content-type': 'application/json' } });
  const headers = {};
  for (const [k, v] of Object.entries(init.headers || {})) headers[k.toLowerCase()] = v;
  headers.authorization = `Bearer tok:${AS}`;
  requests.push({ method: init.method || 'GET', path: u.pathname, search: u.search });
  const r = await api.inject({ method: init.method || 'GET', url: u.pathname + u.search, headers, payload: init.body });
  const out = new Headers();
  for (const [k, v] of Object.entries(r.headers)) if (v !== undefined) out.set(k, Array.isArray(v) ? v.join(', ') : String(v));
  return new Response(r.statusCode === 204 ? null : r.rawPayload, { status: r.statusCode, headers: out });
};
const asked = (method, re) => requests.filter((r) => r.method === method && re.test(r.path));

/* ---- the app --------------------------------------------------------------------------------------------------------- */
const here = (f) => fileURLToPath(new URL(f, import.meta.url));
const FIREBASE = here('./firebase-mock.js');
const SONNER = here('./sonner-mock.js');
const { createServer } = await import('vite');
const server = await createServer({
  root: process.cwd(), server: { middlewareMode: true, hmr: false, ws: false, watch: null, fs: { strict: false } }, appType: 'custom', logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  resolve: { alias: [
    ...['app', 'auth', 'firestore', 'functions', 'storage'].map((m) => ({ find: new RegExp(`^firebase/${m}$`), replacement: FIREBASE })),
    { find: /^sonner$/, replacement: SONNER },
    { find: /^@\/lib\/AuthContext$/, replacement: here('./auth-context-mock.jsx') },
  ] },
});
const React = (await import('react')).default;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const mock = await server.ssrLoadModule(FIREBASE);
const { toasts } = await server.ssrLoadModule(SONNER);
const { backendEnv } = await server.ssrLoadModule('/src/lib/backendEnv.js');
const { effectiveEnv } = await server.ssrLoadModule('/src/lib/backendFlagsModel.js');
Object.assign(backendEnv, effectiveEnv({ ...backendEnv, VITE_CRM_API_URL: 'http://api.test' }, { pgAccounts: ['S1'], frozenAccounts: [], platformBilling: false }));
const fb = await server.ssrLoadModule('/src/lib/firebase.js');
fb.auth.currentUser.getIdToken = async () => `tok:${AS}`;
const { useAuth } = await server.ssrLoadModule(here('./auth-context-mock.jsx'));
const { setTenantContext } = await server.ssrLoadModule('/src/lib/tenantScope.js');
setTenantContext(useAuth().user);
const { MemoryRouter, Routes, Route, useLocation } = await server.ssrLoadModule('react-router-dom');
const { ConfirmHost } = await server.ssrLoadModule('/src/components/app/confirm.jsx');
const load = async (p) => (await server.ssrLoadModule(p)).default;
const ContactDetail = await load('/src/pages/account/ContactDetail.jsx');
const AccountContacts = await load('/src/pages/account/AccountContacts.jsx');
const h = React.createElement;
// react-resizable-panels (contact page) hands an AbortSignal to jsdom, which only takes its own.
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
await q("UPDATE users SET full_name = 'Sam Staff', email = 'staff@example.test' WHERE id = 'staff'");
await q("UPDATE users SET full_name = 'Ada Admin', email = 'ada@example.test' WHERE id = 'subAdmin'");
// Firebase is for sign-in only: every Firestore read and callable the pages make is counted (must stay 0).
const callableNames = [];
for (const name of ['crmListAssignees', 'listSubAccountStaff', 'bulkJobs', 'contactsQuery', 'mergeContacts', 'crmListContactPayments', 'enrollContactsInWorkflow', 'stopWorkflowEnrollment', 'auditLogs']) mock.callables[name] = async () => { callableNames.push(name); return {}; };

const results = [];
const check = (name, okv, detail = '') => results.push([okv ? 'PASS' : 'FAIL', name, okv ? '' : detail]);
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const until = async (fn, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await settle(2); } return Boolean(await fn()); };
const text = (el = document.body) => (el?.textContent || '').replace(/\s+/g, ' ');
const click = async (el) => { if (!el) return; await act(async () => { el.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(); };
const btn = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim() === label || b.getAttribute('aria-label') === label);
// The contact page is GHL's workspace: details on the left (tabs All fields / DND / Actions), the right rail's panels.
const rail = (view) => document.querySelector(`[data-rail="${view}"]`);
const panelTab = (label) => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.trim() === label);
const btnStarting = (label, root = document.body) => [...root.querySelectorAll('button')].find((b) => b.textContent.replace(/\s+/g, ' ').trim().startsWith(label));
const setValue = async (el, value) => {
  const proto = el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? w.HTMLSelectElement.prototype : w.HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await settle(3);
};
const confirmDialog = async () => { const b = [...document.querySelectorAll('[role="alertdialog"] button, [role="dialog"] button')].find((x) => /^(Delete|Remove|Confirm|Delete Task|Delete Note)/.test(x.textContent.trim())); await click(b); };
const drainJobs = async () => { await act(async () => { while (await jobRunner.runOnce()); }); await settle(6); };
const contactRow = async (id) => (await q('SELECT * FROM contacts WHERE id = $1', [id]))[0];

/* ---- data (through the API, like the app writes it) ------------------------------------------------------------------- */
const post = async (url, body) => { const r = await api.inject({ method: 'POST', url, headers: { authorization: `Bearer tok:${AS}` }, payload: body }); if (r.statusCode >= 300) throw new Error(`${url} ${r.statusCode} ${r.body}`); return r.json(); };
const mk = async (body, minsAgo) => {
  const c = (await post('/v1/accounts/S1/contacts', body)).contact;
  await q('UPDATE contacts SET created_at = now() - make_interval(mins => $2) WHERE id = $1', [c.id, minsAgo]);
  return c;
};
await q("INSERT INTO custom_field_defs (id, sub_account_id, object_type, name, field_type) VALUES ('cfBudgetIntegration1', 'S1', 'contact', 'Budget', 'number')");
const c1 = await mk({ first_name: 'Asha', last_name: 'Rao', email: 'asha@good.test', phone: '+919800000301', tags: ['vip'], custom_fields: { cfBudgetIntegration1: 900 } }, 30);
const c2 = await mk({ first_name: 'Bala', last_name: 'Iyer', email: 'bala@nowhere.test', phone: '+919800000302', tags: ['vip'] }, 20);
const c3 = await mk({ first_name: 'Chitra', last_name: 'Das', email: 'chitra@good.test', phone: '+919800000303' }, 10);
const wfCreated = await post('/v1/accounts/S1/workflows', { workflow: { name: 'Nurture', triggers: [{ id: 't1', type: 'tag_added', config: { tag: 'never' } }], steps: [{ id: 'w1', kind: 'wait', config: { mode: 'duration', amount: 2, unit: 'days' } }], settings: { allow_reenrollment: false } } });
const wf = (await post(`/v1/accounts/S1/workflows/${wfCreated.workflow.id}/publish`, {})).workflow;
await q("INSERT INTO pipelines (id, sub_account_id, name, stages) VALUES ('pIntegration00000001', 'S1', 'Sales', '[{\"id\":\"s1\",\"name\":\"New\"}]')");
await q("INSERT INTO deals (id, sub_account_id, pipeline_id, stage_id, title, value, contact_id, contact_name, status) VALUES ('dIntegration00000001', 'S1', 'pIntegration00000001', 's1', 'Bala renovation', 1200, $1, 'Bala Iyer', 'open')", [c2.id]);
await q("INSERT INTO pay_invoices (id, sub_account_id, status, number, contact_id, total_cents, doc) VALUES ('invIntegration000001', 'S1', 'sent', 'INV-77', $1, 99900, '{\"title\":\"Design fee\",\"currency\":\"inr\"}')", [c2.id]);

let root;
let here_ = '';
const Probe = () => { here_ = useLocation().pathname; return null; };
const mount = async (path, pattern, el, state) => {
  document.body.innerHTML = '<div id="root"></div>';
  toasts.list.length = 0;
  root = createRoot(document.getElementById('root'));
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [{ pathname: path, state }] }, h(Probe), h(ConfirmHost), h(Routes, null, h(Route, { path: pattern, element: el }))));
  });
  await settle(25);
};
const unmount = async () => { await act(async () => { root.unmount(); }); };
const DETAIL = '/account/:accountId/contacts/:contactId';

/* ==== contact page ================================================================================================== */
await mount(`/account/S1/contacts/${c2.id}`, DETAIL, h(ContactDetail), { listSpec: { sortField: 'created_date', sortDirection: 'desc' } });
await until(() => text().includes('Bala'));
check('contact page: loaded from the VPS API', text().includes('Bala') && asked('GET', new RegExp(`/contacts/${c2.id}$`)).length > 0, text().slice(0, 300));
await until(() => document.querySelector('[data-testid="contact-position"]'));
check('prev / next: "2 / 3" from the server for the whole list', document.querySelector('[data-testid="contact-position"]')?.textContent.replace(/\s+/g, ' ').trim() === '2 / 3', document.querySelector('[data-testid="contact-position"]')?.textContent);
await click(btn('Next contact'));
await until(() => here_.endsWith(c1.id));
check('prev / next: Next opens the next (older) contact', here_.endsWith(`/contacts/${c1.id}`), here_);
await until(() => document.querySelector('[data-testid="contact-position"]')?.textContent.includes('3 / 3'));
check('prev / next: the list (filters + sort) travels along', document.querySelector('[data-testid="contact-position"]')?.textContent.includes('3 / 3'), document.querySelector('[data-testid="contact-position"]')?.textContent);
await click(btn('Previous contact'));
await click(btn('Previous contact'));
await until(() => here_.endsWith(c3.id));
check('prev / next: Previous twice reaches the newest contact', here_.endsWith(`/contacts/${c3.id}`), here_);
await unmount();

await mount(`/account/S1/contacts/${c2.id}`, DETAIL, h(ContactDetail));
await until(() => text().includes('Bala'));

// Followers (multi-user)
await click([...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-labelledby') || '').startsWith('panel-followers-label')));
const followBox = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Sam Staff')?.querySelector('input');
if (followBox) await click(followBox);
await until(async () => ((await contactRow(c2.id)).extra?.followers || []).includes('staff'));
check('followers: picking a team member saves their uid on the contact', ((await contactRow(c2.id)).extra?.followers || []).includes('staff'), `${JSON.stringify((await contactRow(c2.id)).extra)} menu: ${text(document.querySelector('[data-workspace]')).slice(0, 300)}`);

// Phone type
const phoneType = document.querySelector('select[aria-label^="Phone type"]');
if (phoneType) await setValue(phoneType, 'work');
await until(async () => (await contactRow(c2.id)).extra?.phone_labels?.['+919800000302'] === 'work');
check('phone type: saved per number', (await contactRow(c2.id)).extra?.phone_labels?.['+919800000302'] === 'work', JSON.stringify((await contactRow(c2.id)).extra?.phone_labels));

// Email verification
await click(btn('Verify here'));
await until(async () => (await contactRow(c2.id)).extra?.email_verification?.status === 'invalid');
check('verify email: checked on the server, the result kept on the contact', (await contactRow(c2.id)).extra?.email_verification?.status === 'invalid', JSON.stringify((await contactRow(c2.id)).extra));
await until(() => text().includes('Invalid'));
check('verify email: the result shows next to the email', text().includes('Invalid'), document.querySelector('[data-testid="email-verification"]')?.textContent);
const exclude = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('Exclude from email verification'))?.querySelector('input');
await click(exclude);
await until(async () => (await contactRow(c2.id)).extra?.email_verification_excluded === true);
check('exclude from email verification: saved', (await contactRow(c2.id)).extra?.email_verification_excluded === true);
check('exclude from email verification: the Verify button goes away', !btn('Verify again') && !btn('Verify here'));

// DND per channel
await click(panelTab('DND'));
await click(document.getElementById('dnd-sms'));
await until(async () => (await contactRow(c2.id)).dnd_settings?.sms === true);
const dndRow = await contactRow(c2.id);
check('DND: one channel turned on and saved (the others untouched)', dndRow.dnd_settings?.sms === true && !dndRow.dnd_settings?.all && !dndRow.dnd_settings?.email, `${JSON.stringify(dndRow.dnd_settings)} labels: ${[...document.querySelectorAll('label')].map((l) => l.textContent.trim()).filter((t) => t.length < 40).join('|')}`);

// Notes: add, edit, delete (the rail's Notes panel: railPanels/NotesPanel.jsx)
const NOTE = (body) => q("SELECT 1 FROM activities WHERE contact_id = $1 AND type = 'note' AND body = $2", [c2.id, body]);
await click(rail('notes'));
await until(() => btn('Add'));
await click(btn('Add'));
await until(() => document.querySelector('textarea[aria-label="New note"]'));
await setValue(document.querySelector('textarea[aria-label="New note"]'), 'Prefers WhatsApp after 6pm');
await click(btn('Save note'));
await until(async () => (await NOTE('Prefers WhatsApp after 6pm')).length === 1);
check('notes: a note is saved on the server', (await NOTE('Prefers WhatsApp after 6pm')).length === 1);
await until(() => text().includes('Prefers WhatsApp after 6pm'));
check('notes: and listed', text().includes('Prefers WhatsApp after 6pm'));
await click(btn('Edit note'));
await until(() => document.querySelector('textarea[aria-label="Edit note"]'));
await setValue(document.querySelector('textarea[aria-label="Edit note"]'), 'Prefers WhatsApp after 7pm');
await click(btn('Save note'));
await until(async () => (await NOTE('Prefers WhatsApp after 7pm')).length === 1);
check('notes: edit saved', (await NOTE('Prefers WhatsApp after 7pm')).length === 1, text().slice(-600));
await click(btn('Delete note'));
await confirmDialog();
await until(async () => (await q("SELECT 1 FROM activities WHERE contact_id = $1 AND type = 'note' AND body LIKE 'Prefers%'", [c2.id])).length === 0);
check('notes: delete removes it on the server', (await q("SELECT 1 FROM activities WHERE contact_id = $1 AND type = 'note' AND body LIKE 'Prefers%'", [c2.id])).length === 0);

// Tasks: add, complete, delete (the rail's Tasks panel: railPanels/TasksPanel.jsx, the task window)
const TASK = () => q("SELECT status FROM activities WHERE contact_id = $1 AND type = 'task' AND title = 'Send the quote'", [c2.id]);
await click(rail('tasks'));
await until(() => btn('Add'));
await click(btn('Add'));
await until(() => document.querySelector('input[placeholder="e.g. Call back about the proposal"]'));
await setValue(document.querySelector('input[placeholder="e.g. Call back about the proposal"]'), 'Send the quote');
await click(btn('Save Task'));
await until(async () => (await TASK()).length === 1);
check('tasks: a task is saved for the contact', (await TASK()).length === 1, text().slice(-400));
const doneBox = () => document.querySelector('input[type="checkbox"][aria-label="Mark Send the quote as done"]');
await until(() => doneBox());
await click(doneBox());
await until(async () => (await TASK())[0]?.status === 'completed');
check('tasks: completing it is saved', (await TASK())[0]?.status === 'completed', JSON.stringify(await TASK()));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent.trim() === 'All'));
await until(() => btn('Delete Send the quote'));
await click(btn('Delete Send the quote'));
await confirmDialog();
await until(async () => (await TASK()).length === 0);
check('tasks: delete removes it on the server', (await TASK()).length === 0);

// Workflows: add, remove
await click(panelTab('Actions'));
await click(btnStarting('Add to workflow'));
await until(() => [...document.querySelectorAll('select')].some((s) => [...s.options].some((o) => o.value === wf.id)));
const wfSelect = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === wf.id));
if (wfSelect) await setValue(wfSelect, wf.id);
await click(btn('Add'));
await until(async () => (await q('SELECT 1 FROM automation_runs WHERE contact_id = $1 AND automation_id = $2', [c2.id, wf.id])).length === 1);
check('workflows: Add to workflow enrolls the contact on the server', (await q('SELECT 1 FROM automation_runs WHERE contact_id = $1 AND automation_id = $2', [c2.id, wf.id])).length === 1);
await q("UPDATE automation_runs SET status = 'waiting', queued = false WHERE contact_id = $1", [c2.id]);
await unmount();
await mount(`/account/S1/contacts/${c2.id}`, DETAIL, h(ContactDetail));
await until(() => text().includes('Bala'));
await click(panelTab('Actions'));
await until(() => text().includes('Nurture'));
const removeWf = [...document.querySelectorAll('button')].find((b) => /^Remove from /.test(b.getAttribute('aria-label') || ''));
await click(removeWf);
await confirmDialog();
await until(async () => (await q('SELECT status FROM automation_runs WHERE contact_id = $1', [c2.id]))[0]?.status === 'stopped');
check('workflows: Remove from workflow stops the run on the server', (await q('SELECT status FROM automation_runs WHERE contact_id = $1', [c2.id]))[0]?.status === 'stopped', JSON.stringify(await q('SELECT status FROM automation_runs WHERE contact_id = $1', [c2.id])));

// Appointments: book from the contact page (railPanels/AppointmentsPanel: "Custom date/time", for a sub-account
// without a booking calendar), saved for the contact at the time picked
await click(rail('appointments'));
await until(() => btn('Add'));
await click(btn('Add'));
await until(() => document.querySelector('[data-testid="rail-appointment-dialog"]'));
const customMode = [...document.querySelectorAll('[data-testid="rail-appointment-dialog"] [role="radio"], [data-testid="rail-appointment-dialog"] button')].find((b) => b.textContent.trim() === 'Custom date/time');
await click(customMode);
await until(() => document.querySelector('[data-testid="rail-appointment-title"]'));
await setValue(document.querySelector('[data-testid="rail-appointment-title"]'), 'Site visit');
await setValue(document.querySelector('[data-testid="rail-appointment-date"]'), '2027-01-15');
await setValue(document.querySelector('[data-testid="rail-appointment-start"]'), '14:30');
await setValue(document.querySelector('[data-testid="rail-appointment-end"]'), '15:15');
await click(btn('Book'));
const APPT = () => q("SELECT * FROM appointments WHERE contact_id = $1 AND title = 'Site visit'", [c2.id]);
await until(async () => (await APPT()).length === 1);
check('appointments: booking from the contact page saves an appointment for the contact', (await APPT()).length === 1, text().slice(-400));
{
  const a = (await APPT())[0] || {};
  // 14:30-15:15 on 15 Jan 2027 in the browser's own time zone (the zone the dialog books in)
  const wantStart = new Date('2027-01-15T14:30').toISOString();
  const wantEnd = new Date('2027-01-15T15:15').toISOString();
  const gotStart = a.start_time ? new Date(a.start_time).toISOString() : null;
  const gotEnd = a.end_time ? new Date(a.end_time).toISOString() : null;
  check('appointments: saved on the day and at the time picked, 45 minutes long',
    gotStart === wantStart && gotEnd === wantEnd && a.extra?.date === '2027-01-15' && a.extra?.time === '14:30',
    JSON.stringify({ start: gotStart, end: gotEnd, wantStart, wantEnd, date: a.extra?.date, time: a.extra?.time }));
}
await until(() => text().includes('Site visit'));
check('appointments: and lists it', text().includes('Site visit'));

// Opportunities and payments panels list the contact's records (railPanels/OpportunitiesPanel, PaymentsPanel)
await click(rail('opportunities'));
await until(() => text().includes('Bala renovation'));
check('opportunities: the contact\'s deal is listed', text().includes('Bala renovation'), text().slice(-500));
await click(rail('payments'));
await until(() => text().includes('INV-77') || text().includes('Design fee'));
check('payments: the contact\'s invoice is listed', text().includes('INV-77') || text().includes('Design fee'), text().slice(-500));

// Documents: the Files section of railPanels/DocumentsPanel (ContactFilesSection): add a link, list it, delete it
const FILES = () => q("SELECT doc FROM account_records WHERE collection = 'ContactFile' AND doc ->> 'contact_id' = $1", [c2.id]);
await click(rail('documents'));
await until(() => document.querySelector('section[aria-label="Files"]'));
const filesSection = document.querySelector('section[aria-label="Files"]');
{ // Radix opens its menu on pointerdown (or Enter), not on click
  const trigger = btn('Add', filesSection);
  await act(async () => { trigger?.dispatchEvent(new (w.PointerEvent || w.MouseEvent)('pointerdown', { bubbles: true, button: 0, ctrlKey: false, pointerType: 'mouse' })); }); await settle(10);
  if (![...document.querySelectorAll('[role="menuitem"]')].length) { await act(async () => { trigger?.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await settle(10); }
}
await until(() => [...document.querySelectorAll('[role="menuitem"]')].some((m) => m.textContent.trim() === 'Add link'));
{ const addLink = [...document.querySelectorAll('[role="menuitem"]')].find((m) => m.textContent.trim() === 'Add link');
  await act(async () => { addLink?.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); }); await settle(10); }
await until(() => document.querySelector('[data-testid="rail-file-url"]'));
await setValue(document.querySelector('[data-testid="rail-file-url"]'), 'https://example.com/quote.pdf');
await setValue(document.querySelector('[data-testid="rail-file-title"]'), 'Quote PDF');
await click(btn('Save Link'));
await until(async () => (await FILES()).length === 1);
const savedFile = (await FILES())[0]?.doc || {};
check('documents: a link is saved as the contact\'s file', (await FILES()).length === 1 && /example\.com\/quote\.pdf/.test(JSON.stringify(savedFile)), JSON.stringify(savedFile).slice(0, 300) + ' ' + text().slice(-300));
await until(() => document.querySelector('[data-testid="rail-file-row"]')?.textContent.includes('Quote PDF'));
check('documents: and listed under Files', Boolean(document.querySelector('[data-testid="rail-file-row"]')?.textContent.includes('Quote PDF')), document.querySelector('section[aria-label="Files"]')?.textContent.slice(0, 300));
await click(document.querySelector('[data-testid="rail-file-delete"]'));
await confirmDialog();
await until(async () => (await FILES()).length === 0);
check('documents: delete removes it', (await FILES()).length === 0);

// Audit logs
await act(async () => { const wk = createWorker({ pool: pgdb.pool, handlers: [auditEntriesHandler] }); while ((await wk.runOnce()) > 0); });
await click(btn('Audit logs'));
await until(() => document.querySelectorAll('[data-testid="audit-entry"]').length > 0);
check('audit logs: the contact\'s entries open in a dialog', document.querySelectorAll('[data-testid="audit-entry"]').length > 0 && asked('GET', /\/audit-logs$/).length > 0, text().slice(-400));
await unmount();

/* ==== contacts list ================================================================================================= */
const LIST = '/account/:accountId/contacts';
localStorage.clear();
await mount('/account/S1/contacts', LIST, h(AccountContacts));
await until(() => text().includes('Asha') && text().includes('Chitra'));
check('list: contacts from the VPS', text().includes('Asha') && text().includes('Chitra'), text().slice(0, 400));
// columns chooser: remembered
await click(btnStarting('Columns'));
const jobTitleBox = [...document.querySelectorAll('label')].find((l) => l.textContent.trim() === 'Job Title')?.querySelector('input');
await click(jobTitleBox);
const stored = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.startsWith('contacts.columns.v1.')) || 'null') || 'null');
check('columns: the choice is saved for this person and sub-account', Array.isArray(stored) && stored.includes('job_title'), JSON.stringify(stored));
await unmount();
await mount('/account/S1/contacts', LIST, h(AccountContacts));
await until(() => text().includes('Asha'));
check('columns: and restored on the next visit', /Columns\s*8\//.test(text()), text().match(/Columns\s*\d+\/\d+/)?.[0]);

// Export: a server job, then the CSV is downloaded
let downloaded = null;
w.URL.createObjectURL = (blob) => { downloaded = blob; return 'blob:x'; }; w.URL.revokeObjectURL = () => {};
globalThis.URL.createObjectURL = w.URL.createObjectURL; globalThis.URL.revokeObjectURL = w.URL.revokeObjectURL;
const exportBtn = btn('More contact actions');
await click(exportBtn);
const exportAll = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Export All Contacts'));
await act(async () => { exportAll?.dispatchEvent(new w.MouseEvent('click', { bubbles: true })); });
await until(async () => (await q("SELECT 1 FROM jobs WHERE type = 'contacts_export'")).length === 1);
await drainJobs();
await until(() => downloaded !== null, 8000);
const csv = downloaded ? await downloaded.text() : '';
check('export: runs as a server job', (await q("SELECT status FROM jobs WHERE type = 'contacts_export'"))[0]?.status === 'completed');
check('export: the CSV is downloaded with every contact and the custom field', csv.includes('Budget') && csv.includes('asha@good.test') && csv.includes('chitra@good.test') && csv.includes(',900,'), csv.slice(0, 400));

// Select rows -> Trigger automation (server job) and Verify emails (server job)
const rowBox = (name) => [...document.querySelectorAll('tr')].find((tr) => tr.textContent.includes(name))?.querySelector('input[type="checkbox"], button[role="checkbox"]');
await click(rowBox('Asha'));
await click(rowBox('Chitra'));
await until(() => text().includes('2 selected'));
await click(btn('Add to Workflow'));
const bulkWf = [...document.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === wf.id));
if (bulkWf) await setValue(bulkWf, wf.id);
await click(btn('Enroll Contacts'));
await until(async () => (await q("SELECT 1 FROM jobs WHERE type = 'contacts_add_to_workflow'")).length === 1);
await drainJobs();
const enrolled = await q('SELECT contact_id FROM automation_runs WHERE automation_id = $1 AND contact_id = ANY ($2::text[])', [wf.id, [c1.id, c3.id]]);
check('trigger automation: the selected contacts are enrolled by a server job', enrolled.length === 2, JSON.stringify(enrolled) + text().slice(-300));

await until(() => text().includes('2 selected') || !text().includes('selected'));
if (!text().includes('2 selected')) { await click(rowBox('Asha')); await click(rowBox('Chitra')); }
await click(btnStarting('More'));
await click([...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes('Verify Email Addresses')));
await until(async () => (await q("SELECT 1 FROM jobs WHERE type = 'contacts_verify_email'")).length === 1);
await drainJobs();
check('verify email addresses (bulk): each selected contact checked and saved', (await contactRow(c1.id)).extra?.email_verification?.status === 'valid' && (await contactRow(c3.id)).extra?.email_verification?.status === 'valid', JSON.stringify((await contactRow(c1.id)).extra));
await unmount();

// Saved smart list: "Unsaved changes" -> Save
await post('/v1/accounts/S1/records/SmartList', { record: { name: 'VIPs', tag: 'vip', status: 'all', sortField: 'created_date', sortDirection: 'desc', visibleColumns: ['name', 'email', 'tags'] } });
await mount('/account/S1/contacts', LIST, h(AccountContacts));
await until(() => text().includes('VIPs'));
await click([...document.querySelectorAll('button,[role="tab"]')].find((b) => b.textContent.trim() === 'VIPs'));
await settle(10);
check('smart list: no "Unsaved changes" when nothing changed', !text().includes('Unsaved changes'), text().slice(0, 600));
await click(btnStarting('Sort:'));
await click([...document.querySelectorAll('[role="menuitemradio"]')].find((b) => b.textContent.includes('Oldest First')));
await until(() => text().includes('Unsaved changes'));
check('smart list: changing the sort shows "Unsaved changes"', text().includes('Unsaved changes'));
await click(btn('Save', document.querySelector('[aria-label="Unsaved changes to this smart list"]') || document.body));
await until(async () => (await q("SELECT doc FROM account_records WHERE collection = 'SmartList' AND doc ->> 'name' = 'VIPs'"))[0]?.doc?.sortDirection === 'asc');
check('smart list: Save writes the new sort to the saved list', (await q("SELECT doc FROM account_records WHERE collection = 'SmartList' AND doc ->> 'name' = 'VIPs'"))[0]?.doc?.sortDirection === 'asc');
await until(() => !text().includes('Unsaved changes'));
check('smart list: and the pill goes away', !text().includes('Unsaved changes'));
await unmount();

check('Firebase is used for sign-in only: no Firestore reads, no callables', (mock.reads.docs || 0) === 0 && callableNames.length === 0, `${JSON.stringify(mock.reads.byColl)} ${callableNames.join(',')}`);
// jsdom has no navigation (the CSV download's link click) and this sub-account has no Twilio numbers on the test server.
/* ==== Tasks tab: every contact's tasks, filters, complete ============================================================ */
const GHLTasksView = await load('/src/components/contacts/tasks/GHLTasksView.jsx');
await post('/v1/accounts/S1/activities', { activity: { type: 'task', title: 'Call Asha back', contact_id: c1.id, status: 'pending' } });
await post('/v1/accounts/S1/activities', { activity: { type: 'task', title: 'Email Chitra the brochure', contact_id: c3.id, status: 'pending' } });
await mount('/account/S1/contacts', LIST, h(GHLTasksView, { accountId: 'S1' }));
await until(() => text().includes('Call Asha back') && text().includes('Email Chitra the brochure'));
check('tasks tab: tasks of every contact listed', text().includes('Call Asha back') && text().includes('Email Chitra the brochure'), text().slice(0, 800));
await setValue(document.querySelector('input[aria-label="Search tasks"]'), 'Chitra');
await until(() => text().includes('Email Chitra the brochure') && !text().includes('Call Asha back'), 6000);
check('tasks tab: the search filter narrows the list', text().includes('Email Chitra the brochure') && !text().includes('Call Asha back'), text().slice(0, 800));
await setValue(document.querySelector('input[aria-label="Search tasks"]'), '');
await until(() => document.querySelector('[aria-label="Mark Call Asha back complete"]'), 6000);
const toggleTask = document.querySelector('[aria-label="Mark Call Asha back complete"]');
await click(toggleTask);
await until(async () => (await q("SELECT status FROM activities WHERE title = 'Call Asha back'"))[0]?.status === 'completed');
check('tasks tab: completing a task is saved on the server', (await q("SELECT status FROM activities WHERE title = 'Call Asha back'"))[0]?.status === 'completed', String(Boolean(toggleTask)));
await unmount();

/* ==== country / time zone and additional emails / phones (lib/contactLocation.js, lib/contactAdditional.js) ========== */
// A US sub-account; the viewer's browser says India. A contact with no country / time zone saved shows the
// sub-account's (never the viewer's): United States / America/New_York. Its additional values sit under the primary.
await q("UPDATE sub_accounts SET timezone = 'America/New_York', country = 'United States' WHERE id = 'S1'");
// the contact panel keeps each sub-account once per page load: this one changed after the first contact opened
(await server.ssrLoadModule('/src/components/contactWorkspace/useContactRecord.js')).forgetSubAccount('S1');
await q(`INSERT INTO contacts (id, sub_account_id, first_name, last_name, email, phone, additional_emails, additional_phones, address)
         VALUES ('locBlankContact00001', 'S1', 'Gina', 'Blank', 'gina@good.test', '4075550100', '{gina.work@good.test}', '{+14075550111,+447700900123}', '{}')`);
const realResolved = w.Intl.DateTimeFormat.prototype.resolvedOptions;
const indiaResolved = function () { return { ...realResolved.call(this), timeZone: 'Asia/Calcutta', locale: 'en-IN' }; };
Intl.DateTimeFormat.prototype.resolvedOptions = indiaResolved;
w.Intl.DateTimeFormat.prototype.resolvedOptions = indiaResolved;
Object.defineProperty(w.navigator, 'language', { value: 'en-IN', configurable: true });
await mount('/account/S1/contacts/locBlankContact00001', DETAIL, h(ContactDetail));
// The details pane edits in place: values show as buttons (data-testid contact-<key>), a click opens the editor
// (contact-<key>-editor). Esc closes an editor without saving.
const shown = (key) => document.querySelector(`[data-testid="contact-${key}"]`);
const editor = (key) => document.querySelector(`[data-testid="contact-${key}-editor"]`);
const escape = async (el) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await settle(); };
await until(() => text().includes('Gina') && shown('country')?.textContent.includes('United States'));
check('location: a blank-country contact in a US sub-account shows United States (browser in India)', Boolean(shown('country')?.textContent.includes('United States')), `${shown('country')?.textContent} / ${text().slice(0, 200)}`);
await until(() => shown('timezone')?.textContent.includes('America/New_York'));
check('location: and America/New_York, never Asia/Calcutta', Boolean(shown('timezone')?.textContent.includes('America/New_York')) && !/Asia\/Calcutta|Asia\/Kolkata/.test(shown('timezone')?.textContent || ''), shown('timezone')?.textContent);
const hintText = document.querySelector('[data-testid="contact-country-hint"]')?.textContent || '';
const savedAddress = (await contactRow('locBlankContact00001')).address;
check('location: marked as the sub-account default, not saved behind the back of the person', /Sub-account default/.test(hintText) && !savedAddress.country && !savedAddress.timezone, `hint: "${hintText}" saved: ${JSON.stringify(savedAddress)}`);
// Phone stored WITHOUT "+" ('4075550100'): the flag defaults to the SUB-ACCOUNT's country (US), not the viewer's
// India, the number reads 4075550100 (never "+91 4075550100"), and nothing is saved just by opening it.
await click(shown('phone'));
await until(() => editor('phone')?.querySelector('select[aria-label="Country Code"]')?.value === 'US');
const phoneFlag = editor('phone')?.querySelector('select[aria-label="Country Code"]');
const phoneBox = editor('phone')?.querySelector('input[type="tel"]');
check('phone: a number without "+" shows the sub-account flag (US) while the browser is in India', phoneFlag?.value === 'US' && text(phoneFlag?.parentElement).startsWith('🇺🇸+1'), `${phoneFlag?.value} ${text(phoneFlag?.parentElement).slice(0, 40)}`);
check('phone: and its national number, readable', phoneBox?.value === '4075550100', phoneBox?.value);
if (phoneBox) await escape(phoneBox);
await settle(10);
check('phone: opening it saves nothing', (await contactRow('locBlankContact00001')).phone === '4075550100', (await contactRow('locBlankContact00001')).phone);
const addPhoneRows = [...document.querySelectorAll('[data-testid="additional-phone"]')];
check('additional phones: listed under the primary Phone', addPhoneRows.length === 2, String(addPhoneRows.length));
const gbRow = addPhoneRows.find((r) => r.textContent.includes('7700900123') || r.textContent.includes('+44'));
await click(gbRow?.querySelector('button[data-inline-value]'));
const addFlag = gbRow?.querySelector('select[aria-label="Country Code"]')?.value;
check('phone: a number with "+" shows its own flag (+44 -> GB)', addFlag === 'GB', String(addFlag));
const gbBox = gbRow?.querySelector('input[type="tel"]');
if (gbBox) await escape(gbBox);
await settle(10);
check('additional phones: opening one saves nothing', JSON.stringify((await contactRow('locBlankContact00001')).additional_phones) === JSON.stringify(['+14075550111', '+447700900123']), JSON.stringify((await contactRow('locBlankContact00001')).additional_phones));
const extraEmail = document.querySelector('[data-testid="additional-email"] button[data-inline-value]');
check('additional emails: listed under the primary Email', Boolean(extraEmail?.textContent.includes('gina.work@good.test')), extraEmail?.textContent);
await click(document.querySelector('[data-testid="additional-email"] button[aria-label="Make this the default email"]'));
await until(async () => (await contactRow('locBlankContact00001')).email === 'gina.work@good.test');
const promoted = await contactRow('locBlankContact00001');
check('additional emails: "make primary" swaps it with the primary (the old one stays in the list)', promoted.email === 'gina.work@good.test' && promoted.additional_emails.includes('gina@good.test'), JSON.stringify([promoted.email, promoted.additional_emails]));
await until(() => document.querySelector('[data-testid="additional-email"] button[aria-label="Remove this email"]'));
await click(document.querySelector('[data-testid="additional-email"] button[aria-label="Remove this email"]'));
await until(async () => (await contactRow('locBlankContact00001')).additional_emails.length === 0);
check('additional emails: remove saves the list without it', (await contactRow('locBlankContact00001')).additional_emails.length === 0, JSON.stringify((await contactRow('locBlankContact00001')).additional_emails));
await click(shown('timezone'));
const tzSel = editor('timezone');
check('location: the time zone opens as a picker', tzSel?.tagName === 'SELECT', tzSel?.outerHTML?.slice(0, 120));
if (tzSel) await setValue(tzSel, 'America/Chicago');
await until(async () => (await contactRow('locBlankContact00001')).address.timezone === 'America/Chicago');
check('location: picking a time zone saves it', (await contactRow('locBlankContact00001')).address.timezone === 'America/Chicago', JSON.stringify((await contactRow('locBlankContact00001')).address));
await unmount();
Intl.DateTimeFormat.prototype.resolvedOptions = realResolved;
w.Intl.DateTimeFormat.prototype.resolvedOptions = realResolved;

const realErrors = errors.filter((e) => !/act\(|not wrapped|ReactDOMTestUtils|validateDOMNesting|navigation to another Document|Failed to load Twilio numbers/.test(e));
check('no React errors or unhandled rejections', realErrors.length === 0, realErrors.slice(0, 6).join(' | '));
const fails = results.filter((r) => r[0] === 'FAIL');
for (const [r, n, d] of results) console.log(r, '-', n, d ? `\n      ${String(d).slice(0, 900)}` : '');
console.log(`\n${results.length - fails.length}/${results.length} passed`);
setEmailResolver(null);
await server.close();
await api.close();
await pgdb.stop();
process.exit(fails.length ? 1 : 0);
