/**
 * The From number a contact is texted / called from (src/lib/conversationNumber.js), "Mark as read" moving on to the
 * next unread conversation (conversationReadModel.nextUnreadRow), and Message info's From for older texts.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSender, senderNoteFor, storedConversationNumber, matchNumber, isContactDocId, sameNumber } from '../src/lib/conversationNumber.js';
import { nextUnreadRow } from '../src/lib/conversationReadModel.js';
import { partiesOf } from '../src/lib/messageInfoModel.js';

const numbers = ['+19792432642', '+18128073133', '+19108078058'];
const contact = (number) => ({ id: 'c507', conversation_number: number ? { number, source: 'inbound_sms', at: '2026-11-28T10:00:00Z' } : undefined });

describe('resolveSender', () => {
  it('the contact texted 812: 812 is the default, not the sub-account default', () => {
    const r = resolveSender({ conversation: storedConversationNumber(contact('+18128073133')), numbers, defaultNumber: '+19792432642' });
    assert.deepEqual(r, { number: '+18128073133', source: 'conversation' });
  });
  it('a number picked by hand wins until the contact changes', () => {
    assert.deepEqual(resolveSender({ manual: '+19108078058', conversation: '+18128073133', numbers, defaultNumber: '+19792432642' }), { number: '+19108078058', source: 'manual' });
  });
  it('a stored number that is no longer assigned falls back to the default, then the first number', () => {
    assert.deepEqual(resolveSender({ conversation: '+15550000000', numbers, defaultNumber: '+19108078058' }), { number: '+19108078058', source: 'default' });
    assert.deepEqual(resolveSender({ conversation: '+15550000000', numbers }), { number: '+19792432642', source: 'default' });
    assert.deepEqual(resolveSender({ numbers: [] }), { number: '', source: 'none' });
  });
  it('numbers compare by digits and come back as the list spells them', () => {
    assert.equal(matchNumber(numbers, '18128073133'), '+18128073133');
    assert.equal(sameNumber('whatsapp:+18128073133', '+1 (812) 807-3133'), true);
    assert.equal(sameNumber('', ''), false);
  });
  it('labels the number the contact last used, else the default', () => {
    assert.equal(senderNoteFor('+18128073133', { conversation: '+18128073133', defaultNumber: '+19792432642' }), 'Last used with this contact');
    assert.equal(senderNoteFor('+19792432642', { conversation: '+18128073133', defaultNumber: '+19792432642' }), 'Default');
    assert.equal(senderNoteFor('+19108078058', { conversation: '+18128073133', defaultNumber: '+19792432642' }), '');
  });
  it('only real contact ids are listened to', () => {
    assert.equal(isContactDocId('abc123XYZ'), true);
    assert.equal(isContactDocId('phone_15075550100'), false);
    assert.equal(isContactDocId('+15075550100'), false);
    assert.equal(isContactDocId('a@b.com'), false);
    assert.equal(isContactDocId(''), false);
  });
});

describe('nextUnreadRow (Mark as read on the open conversation)', () => {
  const row = (id, isUnread) => ({ contact: { id }, isUnread });
  const list = [row('a', true), row('b', false), row('c', true), row('d', false), row('e', true)];
  it('opens the nearest unread one below', () => {
    assert.equal(nextUnreadRow(list, 'c').contact.id, 'e');
    assert.equal(nextUnreadRow(list, 'a').contact.id, 'c');
  });
  it('none below: the nearest unread one above', () => {
    assert.equal(nextUnreadRow(list, 'e').contact.id, 'c');
    assert.equal(nextUnreadRow([row('a', true), row('b', false), row('x', true)], 'x').contact.id, 'a');
  });
  it('no unread left: stays put', () => {
    assert.equal(nextUnreadRow([row('a', false), row('x', true)], 'x'), null);
    assert.equal(nextUnreadRow([], 'x'), null);
  });
  it('follows the list as shown (filters / tabs): only rows in it count; open one not in it -> first unread', () => {
    const unreadTab = [row('c', true), row('e', true)];
    assert.equal(nextUnreadRow(unreadTab, 'c').contact.id, 'e');
    assert.equal(nextUnreadRow(unreadTab, 'zz').contact.id, 'c');
  });
});

describe('Message info From for texts', () => {
  it('shows the stored sender', () => {
    const rows = partiesOf({ type: 'sms', direction: 'outbound', from_number: '+18128073133', to_number: '+15075550100' });
    assert.deepEqual(rows.map((r) => [r.label, r.value]), [['From', '+18128073133'], ['To', '+15075550100']]);
  });
  it('an older text without a stored sender says so instead of leaving From out', () => {
    const rows = partiesOf({ type: 'sms', direction: 'outbound', to_number: '+15075550100' });
    assert.equal(rows[0].label, 'From');
    assert.equal(rows[0].value, 'Not recorded');
  });
  it('an incoming text is unchanged', () => {
    const rows = partiesOf({ type: 'sms', direction: 'inbound', from_number: '+15075550100', to_number: '+18128073133' });
    assert.deepEqual(rows.map((r) => [r.label, r.value]), [['From', '+15075550100'], ['To', '+18128073133']]);
  });
});
