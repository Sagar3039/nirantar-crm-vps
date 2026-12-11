/**
 * Website chat / Facebook / Instagram in the Conversations inbox and the workflow builder:
 * read / unread classification, the inbox channel filter, the composer's channel choice, friendly send errors,
 * context-panel details, and the "Send social / chat message" step in the builder model (parity with the engine).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as R from '../src/lib/conversationReadModel.js';
import * as C from '../src/lib/conversationChannels.js';
import * as M from '../src/components/automation/workflowModel.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');

const msg = (id, ts, type, dir, extra = {}) => ({
  id, type, timestamp: ts, read: false, manual_unread_at: 0, text: 'x',
  direction: dir, isIncoming: dir === 'inbound', from: dir === 'inbound' ? 'contact' : 'me', ...extra,
});
const inbound = (id, ts, type, extra) => msg(id, ts, type, 'inbound', extra);
const outbound = (id, ts, type, extra) => msg(id, ts, type, 'outbound', extra);

describe('read / unread: chat, Facebook and Instagram messages count like texts', () => {
  for (const type of C.CHAT_CHANNELS) {
    it(`${type}: an inbound message is a customer message that makes the conversation unread`, () => {
      assert.equal(R.messageRole(inbound('a', 100, type)), 'customer');
      const st = R.conversationReadState([inbound('a', 100, type)]);
      assert.equal(st.unread, true);
      assert.equal(st.unreadMessages, 1);
    });
    it(`${type}: a reply from the team reads it; a workflow message does not; outbound alone is never unread`, () => {
      assert.equal(R.messageRole(outbound('b', 200, type)), 'team');
      assert.equal(R.conversationReadState([inbound('a', 100, type), outbound('b', 200, type)]).unread, false);
      assert.equal(R.conversationReadState([inbound('a', 100, type), outbound('b', 200, type, { automated: true })]).unread, true);
      assert.equal(R.conversationReadState([outbound('b', 200, type)]).unread, false);
    });
  }
  it('mixed channels add up, and mark-read stamps the chat messages too', () => {
    const thread = [inbound('s', 100, 'sms'), inbound('f', 200, 'facebook'), inbound('i', 300, 'instagram'), inbound('c', 400, 'live_chat')];
    assert.equal(R.conversationReadState(thread).unreadMessages, 4);
    assert.deepEqual(R.buildMarkReadWrites(thread, 'now').map((w) => w.id), ['s', 'f', 'i', 'c']);
  });
});

describe('inbox channel filter and labels', () => {
  const thread = [inbound('a', 1, 'sms'), outbound('b', 2, 'facebook'), msg('n', 3, 'note', 'internal')];
  it('offers All, SMS, WhatsApp, Email, Chat, Facebook, Instagram', () => {
    assert.deepEqual(C.INBOX_CHANNEL_FILTERS.map((f) => f.key), ['all', 'sms', 'whatsapp', 'email', 'live_chat', 'facebook', 'instagram']);
    assert.deepEqual(C.INBOX_CHANNEL_FILTERS.slice(4).map((f) => f.label), ['Chat', 'Facebook', 'Instagram']);
  });
  it('a conversation matches a channel when it has a message on it (notes do not count)', () => {
    assert.equal(C.threadMatchesChannelFilter(thread, 'all'), true);
    assert.equal(C.threadMatchesChannelFilter(thread, 'facebook'), true);
    assert.equal(C.threadMatchesChannelFilter(thread, 'sms'), true);
    assert.equal(C.threadMatchesChannelFilter(thread, 'instagram'), false);
    assert.equal(C.threadMatchesChannelFilter([msg('n', 3, 'note', 'internal')], 'note'), false);
    assert.equal(C.threadMatchesChannelFilter([], 'live_chat'), false);
  });
  it('labels and the inbox listens to the new Activity types', () => {
    assert.deepEqual(['live_chat', 'facebook', 'instagram', 'sms', 'nonsense'].map(C.channelLabel), ['Chat', 'Facebook', 'Instagram', 'SMS', 'SMS']);
    for (const t of ['sms', 'whatsapp', 'email', 'call', 'note', 'live_chat', 'facebook', 'instagram']) assert.ok(C.INBOX_MESSAGE_TYPES.includes(t), t);
  });
});

describe('composer channel choice', () => {
  const fbContact = { id: 'c1', phone: '+15550001111', facebook_psid: 'p1' };
  it('chat channels are offered when the contact has the id or the thread has messages on it', () => {
    assert.deepEqual(C.reachableChatChannels({ id: 'c' }, []), []);
    assert.deepEqual(C.reachableChatChannels(fbContact, []), ['facebook']);
    assert.deepEqual(C.reachableChatChannels({ id: 'c', chat_session_id: 's', instagram_igsid: 'i' }, []), ['live_chat', 'instagram']);
    assert.deepEqual(C.reachableChatChannels({ id: 'c' }, [inbound('a', 1, 'instagram')]), ['instagram']);
    assert.deepEqual(C.composerChannelOptions(fbContact, []), ['SMS', 'WhatsApp', 'Email', 'Facebook']);
  });
  it('starts on the channel of the latest inbound message (calls and notes are skipped)', () => {
    const thread = [inbound('a', 1, 'sms'), inbound('b', 2, 'facebook'), outbound('c', 3, 'sms'), inbound('d', 4, 'call'), msg('n', 5, 'note', 'internal')];
    assert.equal(C.defaultComposerChannel(fbContact, thread, 'Email'), 'Facebook');
    assert.equal(C.defaultComposerChannel(fbContact, [inbound('a', 1, 'live_chat')], 'SMS'), 'Chat');
    assert.equal(C.defaultComposerChannel(fbContact, [inbound('a', 1, 'email')], 'SMS'), 'Email');
  });
  it('without inbound messages it keeps a usable choice, else SMS / Email / a chat channel', () => {
    assert.equal(C.defaultComposerChannel(fbContact, [], 'WhatsApp'), 'WhatsApp');
    assert.equal(C.defaultComposerChannel(fbContact, [], 'Note'), 'SMS', 'notes are never the default');
    assert.equal(C.defaultComposerChannel({ id: 'c', email: 'a@b.co' }, [], 'SMS'), 'Email', 'no phone');
    assert.equal(C.defaultComposerChannel({ id: 'c', chat_session_id: 's' }, [], 'SMS'), 'Chat', 'a website visitor with no phone / email');
    assert.equal(C.defaultComposerChannel({ id: 'c' }, [], 'Instagram'), 'SMS', 'an unreachable chat channel is dropped');
  });
  it('maps composer buttons to Activity types', () => {
    assert.equal(C.COMPOSER_CHANNEL_TYPE.Chat, 'live_chat');
    assert.equal(C.composerChannelFor('instagram'), 'Instagram');
    assert.equal(C.composerChannelFor('call'), null);
    assert.equal(C.isChatComposerChannel('Facebook'), true);
    assert.equal(C.isChatComposerChannel('SMS'), false);
    assert.equal(C.canUseComposerChannel('Facebook', fbContact, []), true);
    assert.equal(C.canUseComposerChannel('Instagram', fbContact, []), false);
  });
  it('replies go to the contact doc that holds the channel (merged duplicates)', () => {
    const canonical = C.mergeChannelFields({ id: 'main', phone: '+1', _allIds: ['main', 'dup'] }, null);
    C.mergeChannelFields(canonical, { id: 'dup', facebook_psid: 'p9', facebook_page_name: 'Acme' });
    assert.equal(canonical.facebook_psid, 'p9');
    assert.equal(canonical.facebook_page_name, 'Acme');
    assert.equal(C.channelContactId('facebook', canonical, []), 'dup');
    assert.equal(C.channelContactId('facebook', canonical, [inbound('m', 1, 'facebook', { contact_id: 'other' })]), 'other', 'the newest message on that channel wins');
    assert.equal(C.channelContactId('instagram', canonical, []), 'main');
    // the canonical contact's own id is kept when it already has one
    const own = C.mergeChannelFields({ id: 'main', instagram_igsid: 'i1' }, { id: 'dup', instagram_igsid: 'i2' });
    assert.equal(own.instagram_igsid, 'i1');
    assert.equal(C.channelContactId('instagram', own, []), 'main');
  });
  it('per-channel DND (dnd_settings, legacy dnd, all)', () => {
    assert.equal(C.isChannelDnd({ dnd_settings: { facebook: true } }, 'facebook'), true);
    assert.equal(C.isChannelDnd({ dnd_settings: { facebook: true } }, 'instagram'), false);
    assert.equal(C.isChannelDnd({ dnd: { live_chat: true } }, 'live_chat'), true);
    assert.equal(C.isChannelDnd({ dnd_settings: { all: true } }, 'instagram'), true);
    assert.deepEqual(C.CHAT_DND_TOGGLES.map((t) => t.key), ['live_chat', 'facebook', 'instagram']);
  });
});

describe('friendly send errors', () => {
  it('shows the server explanation (24-hour rule, no session) as is', () => {
    const err = { code: 'functions/failed-precondition', message: 'Facebook only allows replies within 24 hours of the last message.' };
    assert.equal(C.channelSendErrorMessage(err, 'Facebook'), err.message);
  });
  it('plain words for transport / internal failures', () => {
    assert.match(C.channelSendErrorMessage({ code: 'functions/unavailable', message: 'unavailable' }, 'Chat'), /Couldn't reach the server/);
    assert.equal(C.channelSendErrorMessage({ code: 'functions/internal', message: 'internal' }, 'Instagram'), "Couldn't send the Instagram message. Please try again.");
    assert.match(C.channelSendErrorMessage({ code: 'functions/unauthenticated', message: 'x' }, 'Chat'), /Sign in again/);
    assert.equal(C.channelSendErrorMessage({}, 'Chat'), "Couldn't send the Chat message. Please try again.");
  });
});

describe('context panel details', () => {
  it('reads a chat session under its different field names', () => {
    const d = C.chatSessionDetails({ current_page_url: 'https://acme.com/pricing', created_at: '2026-11-17T10:00:00.000Z', visitor_name: 'Jo', referrer: 'https://google.com' });
    assert.equal(d.pageUrl, 'https://acme.com/pricing');
    assert.equal(d.startedAt, '2026-11-17T10:00:00.000Z');
    assert.equal(d.visitorName, 'Jo');
    assert.equal(d.referrer, 'https://google.com');
    assert.equal(C.chatSessionDetails({ started_at: { seconds: 0 } }).startedAt, '1970-01-01T00:00:00.000Z', 'Firestore timestamps');
    assert.equal(C.chatSessionDetails(null), null);
  });
  it('Facebook / Instagram identity', () => {
    assert.equal(C.socialIdentity({ id: 'c' }), null);
    assert.deepEqual(C.socialIdentity({ instagram_igsid: 'i', instagram_username: '@jo' }).instagram.username, 'jo');
    assert.equal(C.socialIdentity({ facebook_psid: 'p', facebook_page_name: 'Acme' }).facebook.pageName, 'Acme');
    assert.equal(C.hasContactChannels({ chat_session_id: 's' }), true);
    assert.equal(C.hasContactChannels({}, ['facebook']), true);
    assert.equal(C.hasContactChannels({}), false);
  });
});

describe('texting set-up (no phone number connected yet)', () => {
  const notConnected = Object.assign(new Error('Twilio is not configured for this account.'), { status: 412, code: 'failed-precondition' });
  it('only a known "no number" turns texting off', () => {
    assert.deepEqual(C.textingSetup({ loading: true, numbers: [] }), { phoneOff: false, smsOff: false }, 'still loading');
    assert.deepEqual(C.textingSetup({ numbers: ['+15550001111'] }), { phoneOff: false, smsOff: false });
    assert.deepEqual(C.textingSetup({ numbers: [] }), { phoneOff: false, smsOff: true }, 'a phone account without any number');
    assert.deepEqual(C.textingSetup({ numbers: [], allNumbers: ['+15550001111'] }), { phoneOff: false, smsOff: false }, "its agency's number may carry the texts");
    assert.deepEqual(C.textingSetup({ numbers: [], error: notConnected }), { phoneOff: true, smsOff: true });
    assert.deepEqual(C.textingSetup({ numbers: [], error: Object.assign(new Error('Too many requests.'), { status: 429 }) }), { phoneOff: false, smsOff: false }, 'a hiccup says nothing');
    assert.deepEqual(C.textingSetup({ numbers: [], error: notConnected, msg91: true }), { phoneOff: true, smsOff: false }, 'MSG91 texts without a number');
    assert.deepEqual(C.textingSetup({ numbers: [], providerLoading: true }), { phoneOff: false, smsOff: false });
  });
  it('the composer then starts on Email, when the contact has an address', () => {
    const both = { phone: '+15551230000', email: 'a@example.com' };
    const sms = [inbound('m', 1, 'sms')];
    assert.equal(C.defaultComposerChannel(both, [], 'SMS'), 'SMS');
    assert.equal(C.defaultComposerChannel(both, [], 'SMS', { smsOff: true }), 'Email');
    assert.equal(C.defaultComposerChannel(both, sms, 'SMS', { smsOff: true }), 'Email');
    assert.equal(C.defaultComposerChannel({ phone: '+15551230000' }, sms, 'SMS', { smsOff: true }), 'SMS');
    assert.equal(C.defaultComposerChannel(both, [], 'WhatsApp', { smsOff: true }), 'WhatsApp');
  });
});

describe('workflow builder: chat channels', () => {
  it('reply channels match the engine, with readable labels', () => {
    assert.deepEqual(M.REPLY_CHANNEL_OPTIONS.map((o) => o.value), [...engine.REPLY_CHANNELS]);
    assert.deepEqual(M.MESSAGE_CHANNELS, [...engine.REPLY_CHANNELS]);
    const trigger = M.TRIGGER_BY_TYPE.inbound_message_received;
    const channel = trigger.fields.find((f) => f.key === 'channel');
    assert.deepEqual(channel.options.slice(-3).map((o) => o.label), ['Chat', 'Facebook', 'Instagram']);
    const goal = M.GOAL_EVENT_OPTIONS.find((g) => g.value === 'replied');
    assert.ok(goal.filters[0].options.some((o) => o.value === 'instagram'));
  });
  it('Send social / chat message: catalog, defaults, validation, canvas text', () => {
    assert.ok(engine.VALID_ACTIONS.has('send_channel_message'));
    assert.equal(M.STEP_BY_TYPE.send_channel_message.label, 'Send social / chat message');
    const step = M.createStep('send_channel_message');
    assert.deepEqual(step.config, { channel: 'auto', text: '' });
    const wf = (s) => ({ name: 'W', triggers: [{ id: 't', type: 'contact_created', config: {} }], steps: [s] });
    const msgs = (s) => M.validateWorkflow(wf(s), {}).map((i) => i.message).join(' | ');
    assert.match(msgs(step), /write the message/);
    assert.match(msgs({ ...step, config: { channel: 'twitter', text: 'x' } }), /choose the channel/);
    assert.match(msgs({ ...step, config: { channel: 'facebook', text: 'x'.repeat(2001) } }), /2,000/);
    assert.deepEqual(M.validateWorkflow(wf({ ...step, config: { channel: 'instagram', text: 'Hi {{first_name}}' } }), {}), []);
    assert.equal(M.describeStep({ ...step, config: { channel: 'facebook', text: 'Thanks!' } }), 'Facebook · Thanks!');
    assert.equal(M.describeStep(step), 'Write the message');
  });
  it('DND can be set for the chat channels', () => {
    for (const ch of ['live_chat', 'facebook', 'instagram']) assert.ok(M.DND_CHANNELS.some((d) => d.value === ch), ch);
  });
});
