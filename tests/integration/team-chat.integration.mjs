/**
 * Page test: Conversations > Team Chat on the real page against the REAL VPS API (vps-harness.mjs: Fastify +
 * PostgreSQL). Starts a direct message and a channel, reads / unread badge over the live stream, @mention, edit, delete,
 * leave, the bell's ?teamChat= link, and what a person who is not in a chat sees.
 * Run: node tests/integration/team-chat.integration.mjs   (also part of `npm run test:pages`)
 */
import { startVpsPage } from './vps-harness.mjs';

const t = await startVpsPage({ path: '/account/acc1/conversations', quietErrors: ['Failed to load Twilio numbers'] });
const { h, w, act, check, settle, text, click, btn, typeInto, waitFor, mount, unmount, api, stream, finish, ACCOUNT } = t;
const { default: Conversations } = await t.server.ssrLoadModule('/src/pages/account/Conversations.jsx');
const { ConfirmHost } = await t.server.ssrLoadModule('/src/components/app/confirm.jsx');
const { MemoryRouter, Routes, Route } = await t.server.ssrLoadModule('react-router-dom');
const A = `/v1/accounts/${ACCOUNT}/team-chats`;
const page = (url = `/account/${ACCOUNT}/conversations`) => h(MemoryRouter, { initialEntries: [url] }, h(Routes, null, h(Route, { path: '/account/:accountId/conversations', element: h(Conversations) })), h(ConfirmHost));
const tab = () => [...document.querySelectorAll('[role="tab"]')].find((b) => b.textContent.startsWith('Team Chat'));
const box = () => document.querySelector('textarea[aria-label="Message"]');
const log = () => document.querySelector('[role="log"]');
const key = async (el, k, opts = {}) => { await act(async () => { el.dispatchEvent(new w.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...opts })); }); await settle(); };
const dialog = () => document.querySelector('[role="dialog"]');

// jsdom's own AbortSignal for react-resizable-panels' listeners
globalThis.AbortController = w.AbortController; globalThis.AbortSignal = w.AbortSignal;
await mount(page());
await waitFor(() => tab());
check('the page has a Team Chat tab', Boolean(tab()));
await click(tab());
check('no chats yet: says what to do', await waitFor(() => text().includes('No chats yet')), text().slice(0, 300));

// direct message
await click(btn('New'));
check('the team is offered, without myself', text(dialog()).includes('Team Mate') && !text(dialog()).includes('Test Owner'), text(dialog()));
await click(document.querySelector('[role="dialog"] button[role="checkbox"][aria-label="Team Mate"]'));
await click(btn('Start chat'));
check('the direct chat opens', await waitFor(() => box() && text().includes('No messages yet')), text().slice(0, 300));
await typeInto(box(), 'Hello mate');
await key(box(), 'Enter');
check('Enter sends; the message shows', await waitFor(() => text(log()).includes('Hello mate')), text(log()));
check('the box is empty again', box().value === '');
const dm = (await api('GET', A, undefined, 'teammate')).chats[0];
check('the teammate has it unread', dm?.unread === 1 && dm.last_message.body === 'Hello mate', JSON.stringify(dm));

// the teammate reads and answers; the stream event brings it here
await api('POST', `${A}/${dm.id}/read`, { seq: 1 }, 'teammate');
await api('POST', `${A}/${dm.id}/messages`, { body: 'Hi owner, see https://example.com/x' }, 'teammate');
await act(async () => { stream.emit({ entity_type: 'team_chat', entity_id: dm.id, topic: 'team_chat.updated' }); });
check('the answer appears live', await waitFor(() => text(log()).includes('Hi owner')), text(log()));
check('a web link is clickable', Boolean(log().querySelector('a[href="https://example.com/x"][rel~="noopener"]')));
check('"Seen" under my message', text(log()).includes('Seen'), text(log()));
check('on screen = read', await waitFor(async () => (await api('GET', `${A}/unread`)).unread === 0));
check('no edit / delete on the other person\'s message', [...log().querySelectorAll('[data-message]')].find((m) => m.textContent.includes('Hi owner')).querySelectorAll('button').length === 0);

// edit, delete
await click(btn('Edit message'));
await typeInto(document.querySelector('textarea[aria-label="Edit message"]'), 'Hello my mate');
await key(document.querySelector('textarea[aria-label="Edit message"]'), 'Enter');
check('the edited text shows, marked Edited', await waitFor(() => text(log()).includes('Hello my mate') && text(log()).includes('Edited')), text(log()));
await click(btn('Delete message'));
await click([...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === 'Delete message'));
check('a deleted message leaves a note', await waitFor(() => text(log()).includes('This message was deleted') && !text(log()).includes('Hello my mate')), text(log()));

// channel
await click(btn('New'));
await click([...document.querySelectorAll('[role="radio"]')].find((b) => b.textContent === 'Channel'));
const nameInput = [...document.querySelectorAll('[role="dialog"] input')].find((i) => i.maxLength === 80);
await typeInto(nameInput, 'Sales floor');
check('a channel needs people', btn('Create channel').disabled);
await click(document.querySelector('[role="dialog"] button[role="checkbox"][aria-label="Team Mate"]'));
await click(btn('Create channel'));
check('the channel opens', await waitFor(() => text().includes('# Sales floor')), text().slice(0, 400));
await typeInto(box(), '@Tea');
await act(async () => { box().setSelectionRange(4, 4); box().dispatchEvent(new w.Event('select', { bubbles: true })); });
await settle(3);
check('typing @ offers the people of the channel', [...document.querySelectorAll('[role="option"]')].some((o) => o.textContent === 'Team Mate'));
await key(box(), 'Enter');
check('Enter picks the person', box().value.startsWith('@Team Mate'), box().value);
await key(box(), 'Enter');
check('the mention is sent', await waitFor(() => text(log()).includes('@Team Mate')), text(log()));
const bells = (await api('GET', '/v1/notifications', undefined, 'teammate')).notifications;
const bell = bells.find((b) => b.type === 'team_chat_mention');
check('the teammate is told, with a link to the chat', /mentioned you in Sales floor/.test(bell?.title || '') && /teamChat=/.test(bell?.link || ''), JSON.stringify(bells.map((b) => b.title)));

// rename + unread badge while the other chat is open
await click(btn('Details'));
const rename = [...document.querySelectorAll('[role="dialog"] input')].find((i) => i.maxLength === 80);
await typeInto(rename, 'Sales team');
await click(btn('Rename'));
check('renamed', await waitFor(() => text().includes('# Sales team')), text().slice(0, 300));
await key(document.querySelector('[role="dialog"]'), 'Escape');
const sales = (await api('GET', A)).chats.find((c) => c.name === 'Sales team');
await click([...document.querySelectorAll('nav[aria-label="Team Chat"] button')].find((b) => b.textContent.includes('Team Mate') && !b.textContent.includes('Sales')));
await api('POST', `${A}/${sales.id}/messages`, { body: 'New lead!' }, 'teammate');
await act(async () => { stream.emit({ entity_type: 'team_chat', entity_id: sales.id }); });
check('the tab counts unread messages', await waitFor(() => /1$/.test(tab().textContent)), tab().textContent);
check('the row counts them too', Boolean(document.querySelector('nav[aria-label="Team Chat"] [aria-label="1 unread message"]')));

// leaving
await click([...document.querySelectorAll('nav[aria-label="Team Chat"] button')].find((b) => b.textContent.includes('Sales team')));
check('opening the chat clears the badge', await waitFor(() => tab().textContent === 'Team Chat'), tab().textContent);
await click(btn('Details'));
await click(btn('Leave channel'));
await click([...document.querySelectorAll('[role="alertdialog"] button')].find((b) => b.textContent.trim() === 'Leave channel'));
check('left: the channel is gone from my list', await waitFor(() => !text(document.querySelector('nav[aria-label="Team Chat"]')).includes('Sales team')), text().slice(0, 300));

// the bell's link
await unmount();
await mount(page(`/account/${ACCOUNT}/conversations?teamChat=${dm.id}`));
check('a bell link opens the chat', await waitFor(() => log() && text(log()).includes('Hi owner')), text().slice(0, 300));
await unmount();

// a person who is not in the chat
const made = await api('POST', A, { kind: 'channel', name: 'Owners only', member_ids: ['viewer1'] });
t.signInAs('teammate');
await mount(page(`/account/${ACCOUNT}/conversations?teamChat=${made.chat.id}`));
await waitFor(() => tab());
await settle(10);
check('someone outside a chat neither sees nor opens it', !text().includes('Owners only') && !log(), text().slice(0, 300));
await finish();
