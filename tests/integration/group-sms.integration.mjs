/**
 * Page test: Conversations > Group Messages on the real page against the REAL VPS API (vps-harness.mjs) with a fake
 * Twilio: off by default, turned on under Settings, a group made from the inbox, sending, an answer coming in through
 * the signed webhook, the people list and a blocked person. Nothing here reaches Twilio.
 * Run: node tests/integration/group-sms.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const KEY = '11'.repeat(32);
const BASE = 'https://crm.test';
const AC = `AC${'0'.repeat(31)}1`;
const OURS = '+15550001111';
const calls = [];
let n = 0;
const twilioFetch = async (url, opts = {}) => {
  calls.push({ url, p: new URLSearchParams(opts.body || '') });
  const prefix = /\/Participants$/.test(url) ? 'MB' : /\/Webhooks$/.test(url) ? 'WH' : /\/Messages$/.test(url) ? 'IM' : 'CH';
  return new Response(opts.method === 'DELETE' ? null : JSON.stringify({ sid: `${prefix}${++n}` }), { status: opts.method === 'DELETE' ? 204 : 201, headers: { 'content-type': 'application/json' } });
};

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['Failed to load Twilio numbers'], config: { credentialsKey: KEY, publicBaseUrl: BASE, twilioFetch } });
const { h, w, act, check, settle, text, click, btn, typeInto, waitFor, mount, api, db, stream, finish, ACCOUNT } = t;
const repo = await import('../../server/src/conversations/repo.js');
const { createSecretBox } = await import('../../server/src/lib/secretBox.js');
const { twilioSignature } = await import('../../server/src/conversations/twilio.js');
await repo.upsertTwilioCredDoc(db.pool, createSecretBox(KEY), 'tc1', { sub_account_id: ACCOUNT, agency_id: 'ag1', account_sid: AC, auth_token: 'tok', default_number: OURS, assigned_numbers: [OURS], default_country_code: '1' });
const ann = (await api('POST', `/v1/accounts/${ACCOUNT}/contacts`, { first_name: 'Ann', last_name: 'Alpha', phone: '+15552220001' })).contact;
await api('POST', `/v1/accounts/${ACCOUNT}/contacts`, { first_name: 'Bob', last_name: 'Beta', phone: '+15552220002' });
await api('POST', `/v1/accounts/${ACCOUNT}/contacts`, { first_name: 'Cy', last_name: 'Gamma', phone: '+15552220003' });

const { default: Conversations } = await t.server.ssrLoadModule('/src/pages/account/Conversations.jsx');
const { default: Section } = await t.server.ssrLoadModule('/src/components/conversations/chat/GroupSmsSettingsSection.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = Object.assign(w.AbortSignal, { timeout: AbortSignal.timeout }); // jsdom's own AbortSignal for react-resizable-panels
const tabOf = (name) => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith(name));
const log = () => document.querySelector('[role="log"]');
const emit = (entity_id) => act(async () => { stream.emit({ entity_type: 'group_sms', entity_id, topic: 'group_sms.updated' }); });
const box = (name) => document.querySelector(`[role="dialog"] button[role="checkbox"][aria-label="${name}"]`);

// the setting
await mount(h(Section, { accountId: ACCOUNT }));
await waitFor(() => document.getElementById('conv-group-sms'));
check('Settings: off by default, lists the usable number', document.getElementById('conv-group-sms').getAttribute('aria-checked') === 'false' && text().includes(OURS), text());

await t.unmount();
await mount(h(MemoryRouter, { initialEntries: [`/account/${ACCOUNT}/conversations`] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Conversations) })), h(ConfirmHost)));
await waitFor(() => tabOf('Team Chat'));
await settle(10);
check('off: no Group Messages tab', !tabOf('Group Messages'));
await api('PUT', `/v1/accounts/${ACCOUNT}/group-sms/settings`, { enabled: true });
await emit('settings');
check('turned on: the tab appears', await waitFor(() => Boolean(tabOf('Group Messages'))));

// from the inbox: New Conversation > New group
await click([...document.querySelectorAll('header button')].find((b) => /conversation/i.test(b.textContent)));
await waitFor(() => btn('New group'));
await click(btn('New group'));
await waitFor(() => document.querySelector('[role="dialog"]')?.textContent.includes('New group message'));
check('the dialog offers the number and says who sees what', text(document.querySelector('[role="dialog"]')).includes('each other\'s number') && document.querySelector('[role="dialog"] select').value === OURS);
await waitFor(() => box('Ann Alpha'));
await click(box('Ann Alpha'));
check('one contact is not a group', btn('Create group').disabled);
await click(box('Bob Beta'));
await typeInto(document.querySelector('[role="dialog"] input[type="search"], [role="dialog"] input[aria-label="Search contacts"]'), 'Gamma');
await waitFor(() => box('Cy Gamma'));
await click(box('Cy Gamma'));
check('picks stay while searching', text(document.querySelector('[role="dialog"] ul[aria-label="People in the group"]')) .includes('Ann Alpha'));
await click(btn('Create group'));
check('the group opens', await waitFor(() => Boolean(document.querySelector('textarea[aria-label="Message"]')) && text().includes('3 contacts')), text().slice(0, 400));
check('Twilio got our number and the three contacts', calls.filter((c) => /\/Participants$/.test(c.url)).length === 4);

// send
const ta = () => document.querySelector('textarea[aria-label="Message"]');
await typeInto(ta(), 'Hello group');
await click(btn('Send'));
check('the message shows', await waitFor(() => text(log()).includes('Hello group')), text(log()));
const g = (await api('GET', `/v1/accounts/${ACCOUNT}/group-sms`)).threads[0];

// an answer
const conv = (await db.pool.query('SELECT conversation_sid FROM group_sms_threads')).rows[0].conversation_sid;
const hook = (params) => t.app.inject({ method: 'POST', url: '/webhooks/group-sms', payload: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': twilioSignature('tok', `${BASE}/webhooks/group-sms`, params) } });
await hook({ AccountSid: AC, EventType: 'onMessageAdded', ConversationSid: conv, MessageSid: 'IMin1', Author: '+15552220001', Body: 'Hi from Ann' });
await emit(g.id);
check('the answer appears with the sender\'s name', await waitFor(() => text(log()).includes('Hi from Ann') && text(log()).includes('Ann Alpha')), text(log()));

// people; a blocked one
await api('PATCH', `/v1/accounts/${ACCOUNT}/contacts/${ann.id}`, { dnd_settings: { sms: true } });
await click(btn('People'));
check('the people list marks a Do Not Disturb contact', await waitFor(() => text(document.querySelector('[role="dialog"]')).includes('Do Not Disturb')), text(document.querySelector('[role="dialog"]')));
await act(async () => { document.querySelector('[role="dialog"]').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
await settle();
await typeInto(ta(), 'Blocked?');
await click(btn('Send'));
await settle(10);
check('sending is refused with the reason, the text stays', ta().value === 'Blocked?' && /Ann Alpha/.test(JSON.stringify(t.toasts)), JSON.stringify(t.toasts));
await click(btn('People'));
await waitFor(() => btn('Remove Ann Alpha'));
await click(btn('Remove Ann Alpha'));
await click([...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === 'Take out'));
check('taken out of the group', await waitFor(() => !btn('Remove Ann Alpha')), text(document.querySelector('[role="dialog"]')));
await finish();
