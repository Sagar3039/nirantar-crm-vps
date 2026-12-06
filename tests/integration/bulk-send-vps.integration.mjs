/**
 * Integration test: a bulk SMS and a bulk email from Contacts, end to end on the REAL VPS API (vps-harness.mjs: Fastify
 * app + PostgreSQL), against fake providers (Twilio answered by a fake fetch, Amazon SES by the fake email transport):
 * nothing is ever really sent. bulk-vps.integration.mjs checks the dialogs against a fake API; this one checks that what
 * the dialog sends is accepted by the server and really goes out:
 *   Send SMS: the job and its recipients are created; the worker sends one Twilio message per contact, from the
 *   sub-account's number, with the merge fields filled in; the recipients end up "sent"
 *   Send Email: the email dispatcher hands one email per contact to the transport, subject and body merged
 * Run: node tests/integration/bulk-send-vps.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const KEY = '44'.repeat(32);
const API = 'http://api.test';
const AC = `AC${'b'.repeat(32)}`;
const MAIN = '+15557770001';

/* ---- fake Twilio ---- */
const twilio = [];
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
async function twilioFetch(url, opts = {}) {
  const body = opts.body ? Object.fromEntries(new URLSearchParams(opts.body)) : null;
  twilio.push({ url, method: opts.method, body });
  if (url.endsWith('/Messages.json') && opts.method === 'POST') return json(201, { sid: `SM${String(twilio.length).padStart(32, '0')}`, status: 'queued' });
  if (/IncomingPhoneNumbers\.json/.test(url)) return json(200, { incoming_phone_numbers: [] });
  return json(404, { message: 'not faked' });
}
const smsSends = () => twilio.filter((c) => c.url.endsWith('/Messages.json') && c.method === 'POST');

// the server modules are imported through the harness (t.imp) after it has started
let emailTransport = null;
const harnessConfig = { credentialsKey: KEY, twilioFetch, publicBaseUrl: 'http://localhost', publicApiUrl: API, emailEnv: { EMAIL_MAX_RATE: '1000' } };
const { createFakeTransport } = await import(new URL('../../server/src/email/transport.js', import.meta.url).href);
emailTransport = createFakeTransport();
const t = await startVpsPage({ path: '/account/acc1/contacts', quietErrors: ['not wrapped in act'], config: { ...harnessConfig, emailTransport } });
const { h, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, db, finish, ACCOUNT, imp } = t;

const { createSecretBox } = await imp('src/lib/secretBox.js');
const repo = await imp('src/conversations/repo.js');
const { createConversationsContext } = await imp('src/conversations/context.js');
const { messagingJobHandlers } = await imp('src/conversations/messagingRegister.js');
const { createJobRunner } = await imp('src/jobs/runner.js');
const { createEmailService } = await imp('src/email/service.js');
const { createEmailDispatcher } = await imp('src/email/dispatcher.js');
const { insertAccount, newAccountDoc, agencyKey } = await imp('src/billing/accounts.js');

// the sub-account's Twilio (a number assigned) and an active agency plan
await repo.upsertTwilioCredDoc(db.pool, createSecretBox(KEY), `tcg${ACCOUNT}`, { sub_account_id: ACCOUNT, agency_id: 'ag1', account_sid: AC, auth_token: 'tok', default_number: MAIN, assigned_numbers: [MAIN], default_country_code: '1' });
const acc = newAccountDoc(agencyKey('ag1'), { agencyId: 'ag1' });
await insertAccount(db.pool, { ...acc, status: 'active', plan_id: 'unlimited', current_period_end: Date.now() + 20 * 86400000 });

const cx = createConversationsContext({ pool: db.pool, config: harnessConfig });
let clock = Date.now();
const workSms = async () => {
  clock += 3 * 60000;
  await db.pool.query("UPDATE jobs SET run_after = now() WHERE type IN ('send_sms') AND status IN ('queued', 'in_progress') AND run_after > now()");
  await createJobRunner({ pool: db.pool, handlers: messagingJobHandlers(cx, { config: harnessConfig, now: () => clock }) }).drain();
};
const email = createEmailService({ pool: db.pool, transport: emailTransport, env: { EMAIL_MAX_RATE: '1000' } });
const dispatcher = createEmailDispatcher({ pool: db.pool, email, apiUrl: API });
const drainEmail = async () => { for (let i = 0; i < 20 && (await dispatcher.runOnce()) > 0;); };

const A = `/v1/accounts/${ACCOUNT}`;
const asha = (await api('POST', `${A}/contacts`, { first_name: 'Asha', last_name: 'Rao', phone: '+15551230001', email: 'asha@example.test' })).contact;
const ben = (await api('POST', `${A}/contacts`, { first_name: 'Ben', phone: '+15551230002', email: 'ben@example.test' })).contact;
const people = [asha, ben];

const { default: BulkSmsModal } = await t.server.ssrLoadModule('/src/components/contacts/BulkSmsModal.jsx');
const { default: BulkEmailModal } = await t.server.ssrLoadModule('/src/components/contacts/BulkEmailModal.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const inRoute = (el) => h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/contacts`] }, h(Routes, null,
  h(Route, { path: '/account/:accountId/contacts', element: h(t.React.Fragment, null, el, h(ConfirmHost)) })));
const selection = { contactIds: people.map((c) => c.id), spec: null, total: 2 };
const tick = async (el) => { if (el && !el.checked) await act(async () => { el.click(); }); await settle(3); };
const jobsOf = async (type) => (await db.pool.query('SELECT * FROM jobs WHERE sub_account_id = $1 AND type = $2 ORDER BY created_at', [ACCOUNT, type])).rows;
const recipientsOf = async (id) => (await db.pool.query('SELECT * FROM campaign_recipients WHERE campaign_id = $1', [id])).rows;

/* ---- 1. Bulk SMS ---- */
let closed = 0;
await mount(inRoute(h(BulkSmsModal, { open: true, onClose: () => { closed += 1; }, selectedContacts: people, selection, accountId: ACCOUNT, timeZone: 'UTC' })));
await waitFor(() => text().includes('2 will receive it') || text().includes(MAIN), { tries: 60 });
await typeInto(document.getElementById('bulk-sms-name'), 'QA bulk SMS');
await typeInto(document.getElementById('bulk-sms-message'), 'Hi {{contact.first_name}}, your offer is ready');
await tick(document.getElementById('bulk-sms-consent'));
check('SMS: Send SMS is enabled once name, message and consent are set', btn('Send SMS') && !btn('Send SMS').disabled, text().slice(0, 500));
await click(btn('Send SMS'));
await waitFor(async () => (await jobsOf('send_sms')).length > 0, { tries: 60 });
const [smsJob] = await jobsOf('send_sms');
check('SMS: the server accepted the dialog and created the job', Boolean(smsJob), text().slice(-400));
check('SMS: the dialog closes', closed > 0, text().slice(-300));
await unmount();
await workSms();
const sms = smsSends();
check('SMS: one Twilio message per contact', sms.length === 2, JSON.stringify(sms.map((s) => s.body?.To)));
// A contact's first bulk text carries the opt-out footer (email-agent/bulk-sms-compliance, on by default like GHL).
const smsBody = (to) => sms.find((s) => s.body.To === to)?.body.Body || '';
const merged = (to, text) => smsBody(to) === text || smsBody(to) === `${text}\n\nReply STOP to opt out.`;
check('SMS: merge fields filled in per contact', merged('+15551230001', 'Hi Asha, your offer is ready') && merged('+15551230002', 'Hi Ben, your offer is ready'), JSON.stringify(sms.map((s) => s.body)));
check('SMS: first text to a contact carries the opt-out footer', sms.length === 2 && sms.every((s) => s.body.Body.endsWith('\n\nReply STOP to opt out.')), JSON.stringify(sms.map((s) => s.body.Body)));
check('SMS: sent from the sub-account number', sms.length > 0 && sms.every((s) => s.body.From === MAIN), JSON.stringify(sms.map((s) => s.body.From)));
const smsDone = smsJob && (await db.pool.query('SELECT status, stats FROM jobs WHERE id = $1', [smsJob.id])).rows[0];
check('SMS: the job completes with 2 sent', smsDone?.status === 'completed' && smsDone?.stats?.sent === 2, JSON.stringify(smsDone));
const smsRows = smsJob ? await recipientsOf(smsJob.id) : [];
check('SMS: both recipients are marked sent', smsRows.length === 2 && smsRows.every((r) => ['sent', 'delivered', 'queued'].includes(r.status) && r.provider_message_id), JSON.stringify(smsRows.map((r) => [r.status, r.provider_message_id])));

/* ---- 2. Bulk email ---- */
closed = 0;
await mount(inRoute(h(BulkEmailModal, { open: true, onClose: () => { closed += 1; }, selectedContacts: people, selection, accountId: ACCOUNT, timeZone: 'UTC' })));
await settle(20);
await typeInto(document.getElementById('bulk-email-name'), 'QA bulk email');
const subject = [...document.querySelectorAll('input')].find((i) => i.placeholder === 'Hello {{first_name}}');
await typeInto(subject, 'Hello {{contact.first_name}}');
await typeInto(document.getElementById('bulk-email-body'), '<p>Dear {{contact.first_name}}, see our offer.</p>');
await tick(document.getElementById('bulk-email-consent'));
check('email: Send Email is enabled', btn('Send Email') && !btn('Send Email').disabled, text().slice(-600));
await click(btn('Send Email'));
await waitFor(async () => (await db.pool.query("SELECT count(*)::int AS n FROM campaign_recipients WHERE campaign_id IN (SELECT id FROM jobs WHERE sub_account_id = $1 AND type <> 'send_sms')", [ACCOUNT])).rows[0].n > 0, { tries: 60 });
check('email: the dialog closes', closed > 0, text().slice(-300));
await unmount();
await drainEmail();
const mails = emailTransport.sent;
check('email: one email per contact through the transport', mails.length === 2, JSON.stringify(mails.map((m) => m.to)));
const toAsha = mails.find((m) => m.to === 'asha@example.test');
check('email: subject and body merged per contact', toAsha?.subject === 'Hello Asha' && /Dear Asha, see our offer/.test(toAsha?.html || '') && mails.some((m) => m.to === 'ben@example.test' && m.subject === 'Hello Ben'), JSON.stringify(mails.map((m) => [m.to, m.subject])));
await finish();
