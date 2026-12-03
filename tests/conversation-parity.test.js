/**
 * GHL Conversations parity (docs/vps/PARITY_CONVERSATIONS.md): pure parts added for it - internal comment @mentions
 * (src/lib/noteMentions.js) and the Mention filter. Server side: server/test/conversations.test.js
 * "internal comment @mentions"; page: tests/integration/conversations-ux.integration.mjs (M.*).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as N from '../src/lib/noteMentions.js';
import { matchesContactFilters, normalizeContactFilters, contactFilterQuery } from '../src/lib/conversationContactFilters.js';

const team = [
  { uid: 'u1', name: 'Asha Rao', email: 'asha@x.com' },
  { uid: 'u2', name: 'Ravi', email: 'ravi@x.com' },
  { id: 'u3', display_name: 'Ravindra Singh' },
  { uid: 'u4', email: 'ops@x.com' },
];

describe('@mentions in internal comments', () => {
  it('opens the list only while an @word is being typed at the caret', () => {
    assert.deepEqual(N.mentionQuery('Hi @Ra'), { query: 'Ra', start: 3 });
    assert.deepEqual(N.mentionQuery('@'), { query: '', start: 0 });
    assert.equal(N.mentionQuery('mail me at a@b.com'), null, 'an email address is not a mention');
    assert.equal(N.mentionQuery('Hi @Ravi done'), null);
    assert.deepEqual(N.mentionQuery('Hi @Ra and more', 6), { query: 'Ra', start: 3 });
  });
  it('suggests teammates by any word of the name or the email, no repeats', () => {
    assert.deepEqual(N.mentionSuggestions(team, 'ra').map((m) => m.uid || m.id), ['u1', 'u2', 'u3']);
    assert.deepEqual(N.mentionSuggestions(team, 'sin').map((m) => m.id), ['u3']);
    assert.deepEqual(N.mentionSuggestions(team, 'ops').map((m) => m.uid), ['u4']);
    assert.equal(N.mentionSuggestions([...team, team[0]], '').length, 4);
  });
  it('picking one writes "@Full Name " and puts the caret after it', () => {
    assert.deepEqual(N.insertMention('Hi @Ra please', 3, 6, team[0]), { text: 'Hi @Asha Rao  please', caret: 13 });
  });
  it('finds the uids whose @Name is in the text (whole name, any case)', () => {
    assert.deepEqual(N.mentionedUids('@asha rao and @Ravindra Singh, check', team), ['u1', 'u3']);
    assert.deepEqual(N.mentionedUids('@Ravindra Singh only', team), ['u3'], '"@Ravi" inside "@Ravindra" is not Ravi');
    assert.deepEqual(N.mentionedUids('email ravi@x.com', team), []);
    assert.deepEqual(N.mentionedUids('cc @ops@x.com', team), ['u4']);
  });
});

describe('Mention filter (GHL filter type)', () => {
  const thread = [{ id: 'n1', type: 'note', mentions: ['u2'] }, { id: 'm1', type: 'sms', direction: 'inbound' }];
  it('matches a conversation whose internal comment mentions the person (Me = the signed-in uid)', () => {
    const f = (value) => ({ conditions: [{ type: 'mention', op: 'is', value }] });
    assert.equal(matchesContactFilters({ id: 'c1' }, thread[1], f('u2'), { thread }), true);
    assert.equal(matchesContactFilters({ id: 'c1' }, thread[1], f('me'), { thread, myUid: 'u2' }), true);
    assert.equal(matchesContactFilters({ id: 'c1' }, thread[1], f('u1'), { thread }), false);
    assert.equal(normalizeContactFilters({ conditions: [{ type: 'mention', op: 'is_not', value: 'u1' }] }).conditions[0].op, 'is');
    assert.equal(JSON.parse(contactFilterQuery(f('me'), { myUid: 'u7' }).filters).conditions[0].value, 'u7');
  });
});
