/** ConversationState (Firestore read receipts + stars): pure model in src/lib/conversationStateModel.js. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../src/lib/conversationStateModel.js';
import { conversationReadState } from '../src/lib/conversationReadModel.js';

const inbound = (id, ts) => ({ id, text: 'hi', isIncoming: true, from: 'contact', direction: 'inbound', type: 'sms', timestamp: ts, read: false, manual_unread_at: 0 });

describe('ConversationState receipts', () => {
  it('doc id is accountId_contactId', () => {
    assert.equal(S.conversationStateId('acc1', 'c1'), 'acc1_c1');
  });
  it('receipt = newer of the team read time and my own', () => {
    assert.equal(S.stateReceipt(null, 'u1'), 0);
    assert.equal(S.stateReceipt({ last_read_at: 100, read_by: { u1: 50 } }, 'u1'), 100);
    assert.equal(S.stateReceipt({ last_read_at: 0, read_by: { u1: 70 } }, 'u1'), 70);
    assert.equal(S.effectiveReceipt(200, { last_read_at: 100 }, 'u1'), 200, 'the device cache can be ahead');
  });
  it('a teammate reading the conversation makes it read for me (team-shared), a newer message makes it unread again', () => {
    const state = { last_read_at: 100, read_by: { u2: 100 } };
    assert.equal(conversationReadState([inbound('a', 100)], { receipt: S.effectiveReceipt(0, state, 'u1') }).unread, false);
    assert.equal(conversationReadState([inbound('a', 100), inbound('b', 150)], { receipt: S.effectiveReceipt(0, state, 'u1') }).unread, true);
  });
  it('readPatch moves forward only and records who read it', () => {
    const p = S.readPatch(null, { accountId: 'acc1', contactId: 'c1', uid: 'u1', seenUpTo: 100, nowIso: 'T' });
    assert.deepEqual(p, { sub_account_id: 'acc1', contact_id: 'c1', updated_at: 'T', last_read_at: 100, last_read_by: 'u1', read_by: { u1: 100 } });
    assert.equal(S.readPatch({ last_read_at: 200, read_by: { u1: 200 } }, { accountId: 'acc1', contactId: 'c1', uid: 'u1', seenUpTo: 100 }), null);
    const p2 = S.readPatch({ last_read_at: 200, read_by: { u2: 200 } }, { accountId: 'acc1', contactId: 'c1', uid: 'u1', seenUpTo: 150, nowIso: 'T' });
    assert.equal(p2.last_read_at, 200, 'never moves the team time back');
    assert.deepEqual(p2.read_by, { u2: 200, u1: 150 });
  });
  it('unreadPatch clears every receipt (team-shared unread); nothing to do when already unread', () => {
    const p = S.unreadPatch({ last_read_at: 200, read_by: { u1: 200, u2: 100 } }, { accountId: 'acc1', contactId: 'c1', nowIso: 'T' });
    assert.deepEqual(p, { sub_account_id: 'acc1', contact_id: 'c1', updated_at: 'T', last_read_at: 0, read_by: { u1: 0, u2: 0 } });
    assert.equal(S.unreadPatch({ last_read_at: 0 }, { accountId: 'acc1', contactId: 'c1' }), null);
    assert.equal(S.unreadPatch(null, { accountId: 'acc1', contactId: 'c1' }), null);
  });
});

describe('personal inbox preference "Mark conversations as read when I open them" (Users/{uid}.conversation_prefs)', () => {
  it('is OFF unless the profile explicitly says true', () => {
    assert.deepEqual(S.conversationPrefsFrom(null), { mark_read_on_open: false });
    assert.deepEqual(S.conversationPrefsFrom({}), { mark_read_on_open: false });
    for (const v of [undefined, false, 'true', 1, null]) assert.equal(S.conversationPrefsFrom({ conversation_prefs: { mark_read_on_open: v } }).mark_read_on_open, false, String(v));
    assert.equal(S.conversationPrefsFrom({ conversation_prefs: 'yes' }).mark_read_on_open, false);
    assert.equal(S.conversationPrefsFrom({ conversation_prefs: { mark_read_on_open: true } }).mark_read_on_open, true);
  });
  it('only known keys are kept (what is saved back to the profile)', () => {
    assert.deepEqual(S.conversationPrefsFrom({ conversation_prefs: { mark_read_on_open: true, role: 'admin' } }), { mark_read_on_open: true });
  });
});

describe('ConversationState stars (personal)', () => {
  it('starPatch adds / removes only my uid', () => {
    const add = S.starPatch({ starred_by: ['u2'] }, { accountId: 'a', contactId: 'c', uid: 'u1', starred: true, nowIso: 'T' });
    assert.deepEqual(add.starred_by, ['u2', 'u1']);
    const rm = S.starPatch({ starred_by: ['u2', 'u1'] }, { accountId: 'a', contactId: 'c', uid: 'u1', starred: false, nowIso: 'T' });
    assert.deepEqual(rm.starred_by, ['u2']);
    assert.equal(S.starPatch({ starred_by: ['u1'] }, { accountId: 'a', contactId: 'c', uid: 'u1', starred: true }), null);
    assert.equal(S.starPatch(null, { accountId: 'a', contactId: 'c', uid: null, starred: true }), null);
  });
  it('starredIds lists the conversations I starred', () => {
    const states = { c1: { contact_id: 'c1', starred_by: ['u1'] }, c2: { contact_id: 'c2', starred_by: ['u2'] }, c3: { contact_id: 'c3' } };
    assert.deepEqual(S.starredIds(states, 'u1'), ['c1']);
    assert.equal(S.isStarredBy(states.c2, 'u1'), false);
  });
});
