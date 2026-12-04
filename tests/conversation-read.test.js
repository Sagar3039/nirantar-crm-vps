/** Conversations read / unread: the model that drives the inbox rows, the open conversation, the toggle and the badge. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../src/lib/conversationReadModel.js';
import { planMarkUnread } from '../src/lib/conversationBulkModel.js';

const inbound = (id, ts, extra = {}) => ({ id, text: 'hi', isIncoming: true, from: 'contact', direction: 'inbound', type: 'sms', timestamp: ts, read: false, manual_unread_at: 0, ...extra });
const outbound = (id, ts, extra = {}) => ({ id, text: 'hello', isIncoming: false, from: 'me', direction: 'outbound', type: 'sms', timestamp: ts, read: false, manual_unread_at: 0, ...extra });
const note = (id, ts) => ({ id, text: 'internal', type: 'note', from: 'team', direction: 'outbound', timestamp: ts, read: false, manual_unread_at: 0 });
const state = (thread, o) => R.conversationReadState(thread, o);

describe('conversationReadState - customer messages', () => {
  it('an unread customer message makes the conversation unread', () => {
    assert.equal(state([inbound('a', 100)]).unread, true);
  });
  it('read:true (someone on the team read it) makes it read', () => {
    assert.equal(state([inbound('a', 100, { read: true })]).unread, false);
  });
  it('a local receipt at or after the message time makes it read; an older receipt does not', () => {
    assert.equal(state([inbound('a', 100)], { receipt: 100 }).unread, false);
    assert.equal(state([inbound('a', 100)], { receipt: 250 }).unread, false);
    assert.equal(state([inbound('a', 100)], { receipt: 99 }).unread, true);
  });
  it('if we sent the last message there is nothing to read', () => {
    assert.equal(state([inbound('a', 100), outbound('b', 200)]).unread, false);
  });
  it('internal notes never count: a note after an unread message does not hide it, and a note alone is not unread', () => {
    assert.equal(state([inbound('a', 100), note('n', 200)]).unread, true);
    assert.equal(state([note('n', 200)]).unread, false);
  });
  it('an empty conversation is read', () => {
    assert.deepEqual(state([]), { unread: false, inboundUnread: false, manualUnread: false, manualAt: 0, unreadMessages: 0 });
    assert.equal(state(undefined).unread, false);
  });
});

describe('opening a conversation never reads it (the owner: "stay unread until I click read")', () => {
  it('the model has no notion of "open": an unread conversation is unread whether or not it is on screen', () => {
    // Old callers passed isOpen / held; they are ignored now, so nothing can sneak an auto-read back in.
    assert.equal(state([inbound('a', 100)], { isOpen: true }).unread, true);
    assert.equal(state([inbound('a', 100)], { isOpen: true, held: false }).unread, true);
    assert.equal(state([outbound('b', 200, { manual_unread_at: 500 })], { isOpen: true }).unread, true, 'a manual flag too');
  });
  it('the auto-read helpers are gone from the model', () => {
    for (const name of ['shouldAutoMarkRead', 'needsMarkRead', 'hasRepliedSince']) assert.equal(R[name], undefined, name);
  });
  it('only marking it read (the receipt and the shared writes) makes it read', () => {
    const t = [inbound('a', 100), inbound('b', 200)];
    assert.equal(state(t, { receipt: R.receiptAfterReading(t) }).unread, false, 'this device / ConversationState receipt');
    const apply = (thread, writes) => thread.map((m) => ({ ...m, ...(writes.find((w) => w.id === m.id)?.patch || {}) }));
    assert.equal(state(apply(t, R.buildMarkReadWrites(t, 'T'))).unread, false, 'the shared read:true flags');
  });
});

describe('replying marks it read (GoHighLevel); nothing else a person does not choose does', () => {
  it('a reply a person sent handles every customer message before it, and a manual flag on an older message', () => {
    assert.equal(state([inbound('a', 1), inbound('b', 2), outbound('r', 3)]).unread, false);
    assert.equal(state([inbound('a', 1, { manual_unread_at: 9 }), outbound('r', 3)]).unread, false);
  });
  it('a workflow / bulk message is not a reply', () => {
    assert.equal(state([inbound('a', 1), outbound('w', 2, { automated: true })]).unread, true);
  });
  it('a reply that is still sending or failed to send (only on this screen, no saved document) is not a reply yet', () => {
    assert.equal(R.messageRole(outbound(1700, 2, { id: 1700, status: 'sending' })), 'neutral');
    assert.equal(state([inbound('a', 1), outbound(1700, 2, { id: 1700, status: 'sending' })]).unread, true);
    assert.equal(state([inbound('a', 1), outbound(1700, 2, { id: 1700, status: 'failed' })]).unread, true);
  });
  it('a saved reply counts whatever its delivery status (the person did reply)', () => {
    assert.equal(R.messageRole(outbound('r', 2, { status: 'failed' })), 'team');
    assert.equal(state([inbound('a', 1), outbound('r', 2, { status: 'undelivered' })]).unread, false);
  });
  it('an internal note is not a reply', () => {
    assert.equal(state([inbound('a', 1), note('n', 2)]).unread, true);
  });
  it('a new customer message after the reply / after marking read is unread again', () => {
    assert.equal(state([inbound('a', 1), outbound('r', 2), inbound('c', 3)]).unread, true);
    assert.equal(state([inbound('a', 1), inbound('c', 3)], { receipt: 1 }).unread, true);
  });
});

describe('conversationReadState - manual unread', () => {
  it('works even when WE sent the last message', () => {
    const t = [inbound('a', 100, { read: true }), outbound('b', 200, { manual_unread_at: 500 })];
    const s = state(t);
    assert.equal(s.unread, true);
    assert.equal(s.manualUnread, true);
    assert.equal(s.inboundUnread, false);
  });
  it('a stale receipt from before the flag (e.g. another device) cannot hide it', () => {
    const t = [inbound('a', 100, { read: false, manual_unread_at: 500 })];
    assert.equal(state(t, { receipt: 300 }).unread, true, 'receipt at 300 >= message time 100 but older than the flag at 500');
  });
  it('a receipt never touches the manual flag; dismissing that exact flag value (opened since) clears it, even if the shared write failed', () => {
    const t = [outbound('b', 200, { manual_unread_at: 500 })];
    assert.equal(state(t, { receipt: 900 }).unread, true, 'wall-clock-like receipts must not hide the flag');
    assert.equal(state(t, { dismissedManualAt: 500 }).unread, false);
  });
  it('a teammate flagging it again later (a new value) shows again after an earlier dismissal', () => {
    const t = [outbound('b', 200, { manual_unread_at: 700 })];
    assert.equal(state(t, { dismissedManualAt: 500 }).unread, true);
  });
  it('the Firestore status "read" on the message cannot hide a manual flag', () => {
    const t = [inbound('a', 100, { read: true, manual_unread_at: 500 })]; // read:true, e.g. mapped from status === "read"
    assert.equal(state(t).unread, true);
  });
  it('the this-device fallback flag works like the shared one', () => {
    assert.equal(state([outbound('b', 200)], { localManualAt: 500 }).unread, true);
    assert.equal(state([outbound('b', 200)], { localManualAt: 500, dismissedManualAt: 500 }).unread, false);
  });
  it('a flag on an older message is ignored once a newer message exists (a reply handles it)', () => {
    const t = [inbound('a', 100, { manual_unread_at: 500 }), outbound('b', 600)];
    assert.equal(state(t).unread, false);
  });
});

describe('readShortcut (Shift+I = mark read, Shift+U = mark unread, for the open conversation)', () => {
  const key = (k, extra = {}) => ({ key: k, shiftKey: true, ctrlKey: false, metaKey: false, altKey: false, target: { tagName: 'BODY' }, ...extra });
  it('Shift+I reads, Shift+U unreads (either letter case)', () => {
    assert.equal(R.readShortcut(key('I')), 'read');
    assert.equal(R.readShortcut(key('i')), 'read');
    assert.equal(R.readShortcut(key('U')), 'unread');
  });
  it('never while typing: inputs, text areas, selects and editable content', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT', 'input']) assert.equal(R.readShortcut(key('I', { target: { tagName } })), null, tagName);
    assert.equal(R.readShortcut(key('I', { target: { tagName: 'DIV', isContentEditable: true } })), null);
  });
  it('needs Shift and nothing else: plain letters, Ctrl / Cmd / Alt combinations, key repeat and IME input do nothing', () => {
    assert.equal(R.readShortcut(key('i', { shiftKey: false })), null);
    for (const mod of ['ctrlKey', 'metaKey', 'altKey', 'repeat', 'isComposing']) assert.equal(R.readShortcut(key('I', { [mod]: true })), null, mod);
    assert.equal(R.readShortcut(key('K')), null);
    assert.equal(R.readShortcut(null), null);
  });
});

describe('write builders', () => {
  it('buildMarkReadWrites reads unread customer messages and clears manual flags - nothing else', () => {
    const t = [outbound('c', 3, { manual_unread_at: 9 }), inbound('a', 4), inbound('b', 5, { read: true }), note('n', 6), inbound('opt', 7, { id: 123 })];
    const w = R.buildMarkReadWrites(t, '2026-01-01T00:00:00.000Z');
    assert.deepEqual(w, [
      { id: 'c', patch: { manual_unread_at: null } },
      { id: 'a', patch: { read: true, read_at: '2026-01-01T00:00:00.000Z' } },
    ]);
  });
  it('buildMarkReadWrites is empty when there is nothing to do', () => {
    assert.deepEqual(R.buildMarkReadWrites([inbound('a', 1, { read: true }), outbound('b', 2)]), []);
  });
  it('buildMarkUnreadWrites flags the last message; a customer message is also set back to unread', () => {
    assert.deepEqual(R.buildMarkUnreadWrites([outbound('a', 1), inbound('b', 2, { read: true })], 777), [{ id: 'b', patch: { manual_unread_at: 777, read: false, read_at: null } }]);
  });
  it('buildMarkUnreadWrites works when we sent the last message, and ignores a trailing note', () => {
    assert.deepEqual(R.buildMarkUnreadWrites([inbound('a', 1), outbound('b', 2), note('n', 3)], 777), [{ id: 'b', patch: { manual_unread_at: 777 } }]);
  });
  it('buildMarkUnreadWrites cannot flag an empty conversation or an unsaved message', () => {
    assert.deepEqual(R.buildMarkUnreadWrites([], 1), []);
    assert.deepEqual(R.buildMarkUnreadWrites([outbound('x', 1, { id: 42 })], 1), []);
  });
});

describe('countUnreadConversations (the badge)', () => {
  const rows = [
    { contact: { id: 'a' }, isUnread: true },
    { contact: { id: 'b' }, isUnread: false },
    { contact: { id: 'c' }, isUnread: true },
    { contact: { id: 'a' }, isUnread: true }, // duplicate row of the same contact
  ];
  it('counts distinct unread conversations', () => {
    assert.equal(R.countUnreadConversations(rows), 2);
    assert.equal(R.countUnreadConversations([]), 0);
    assert.equal(R.countUnreadConversations(undefined), 0);
  });
  it('counts all rows - a filtered subset would give a different (wrong) number', () => {
    assert.equal(R.countUnreadConversations(rows.filter((r) => r.contact.id === 'b')), 0);
  });
});

describe('map helpers keep the same object when nothing changes (no pointless re-renders / effect loops)', () => {
  it('withoutKeys', () => {
    const m = { a: 1 };
    assert.equal(R.withoutKeys(m, ['x']), m);
    assert.deepEqual(R.withoutKeys(m, ['a']), {});
    assert.deepEqual(R.withoutKeys(undefined, ['a']), {});
  });
  it('withKeys', () => {
    assert.deepEqual(R.withKeys({ a: 1 }, ['b', 'c'], 5), { a: 1, b: 5, c: 5 });
  });
});

describe('planMarkUnread (bulk and single)', () => {
  const canon = [{ id: 'a', _allIds: ['a', 'a2'] }, { id: 'b', _allIds: ['b'] }, { id: 'e' }];
  const threads = { a: [inbound('act1', 1), inbound('act2', 2)], b: [inbound('act3', 1), outbound('act4', 2)], e: [] };
  it('flags every selected conversation that has a message - including ones where we replied last', () => {
    const p = planMarkUnread(['a', 'b'], canon, threads, 900);
    assert.deepEqual(p.done, ['a', 'b']);
    assert.deepEqual(p.writes.map((w) => [w.id, w.conversationId]), [['act2', 'a'], ['act4', 'b']]);
    assert.deepEqual(p.writes[1].patch, { manual_unread_at: 900 });
    assert.ok(['a', 'a2', 'b'].every((id) => p.receiptIds.includes(id)));
  });
  it('skips only conversations with no messages', () => {
    const p = planMarkUnread(['a', 'e'], canon, threads, 900);
    assert.deepEqual(p.skipped, ['e']);
    assert.deepEqual(p.done, ['a']);
  });
});

// ---- end to end: apply the writes to a thread the way Firestore + the mapper would, then read the state back ----
describe('lifecycle: unread -> mark read -> mark unread -> mark read -> reply', () => {
  const apply = (thread, writes) => thread.map((m) => {
    const w = writes.find((x) => x.id === m.id);
    if (!w) return m;
    const p = w.patch;
    return { ...m, ...('read' in p ? { read: p.read === true } : {}), ...('manual_unread_at' in p ? { manual_unread_at: Number(p.manual_unread_at) || 0 } : {}) };
  });

  it('behaves correctly at every step, also for another device that still holds an old receipt', () => {
    let thread = [inbound('m1', 100)];
    const otherDeviceReceipt = 150; // another browser marked it read once, after the message arrived

    assert.equal(state(thread).unread, true, '1. new customer message -> unread');

    thread = apply(thread, R.buildMarkReadWrites(thread, 'now')); // "Mark as read"
    assert.equal(state(thread).unread, false, '2. marked read -> read');

    thread = apply(thread, R.buildMarkUnreadWrites(thread, 1000)); // "Mark as unread"
    assert.equal(state(thread).unread, true, '3. marked unread -> unread');
    assert.equal(state(thread, { receipt: otherDeviceReceipt }).unread, true, '3b. ...also on a device with an older receipt');

    thread = apply(thread, R.buildMarkReadWrites(thread, 'now')); // "Mark as read" again
    assert.equal(state(thread).unread, false, '4. read again');
    assert.equal(state(thread, { receipt: otherDeviceReceipt }).unread, false, '4b. ...on every device');
    assert.deepEqual(R.buildMarkReadWrites(thread, 'now'), [], '4c. nothing left to clear');

    thread = [...thread, outbound('m2', 2000)]; // we reply
    thread = apply(thread, R.buildMarkUnreadWrites(thread, 3000)); // flag it for follow-up although we replied last
    assert.equal(state(thread).unread, true, '5. flagged although we sent the last message');

    thread = [...thread, outbound('m3', 4000)]; // we send another message: handled
    assert.equal(state(thread).unread, false, '6. a newer message from us handles it');

    thread = [...thread, inbound('m4', 5000)]; // customer writes again
    assert.equal(state(thread).unread, true, '7. a new customer message is unread again');
  });
});


// ---------------------------------------------------------------------------------------------------------------
// GoHighLevel-style behaviour
// ---------------------------------------------------------------------------------------------------------------
const call = (id, ts, status, extra = {}) => ({ id, text: 'call', type: 'call', status, isIncoming: true, from: 'contact', direction: 'inbound', timestamp: ts, read: false, manual_unread_at: 0, ...extra });
const auto = (id, ts, extra = {}) => outbound(id, ts, { automated: true, ...extra });

describe('calls: only a MISSED call leaves a conversation unread', () => {
  it('a missed inbound call is unread (also no-answer / busy / failed / voicemail)', () => {
    for (const s of ['missed', 'no-answer', 'busy', 'failed', 'canceled', 'voicemail']) assert.equal(state([call('c', 1, s)]).unread, true, s);
  });
  it('an answered inbound call is not unread', () => {
    for (const s of ['completed', 'answered', 'in-progress']) assert.equal(state([call('c', 1, s)]).unread, false, s);
  });
  it('a call that is still ringing does not flip the conversation either way', () => {
    assert.equal(state([call('c', 1, 'ringing')]).unread, false);
    assert.equal(state([inbound('a', 1), call('c', 2, 'ringing')]).unread, true, 'the earlier unread text is still waiting');
  });
  it('answering a call counts as the team dealing with it: an unread text before it is no longer waiting', () => {
    assert.equal(state([inbound('a', 1), call('c', 2, 'completed')]).unread, false);
  });
  it('a missed call after we replied is unread again; an outbound call is just our message', () => {
    assert.equal(state([outbound('o', 1), call('c', 2, 'no-answer')]).unread, true);
    assert.equal(state([inbound('a', 1), outbound('o', 2, { type: 'call', status: 'completed' })]).unread, false);
  });
  it('marking a missed call read writes read:true on it; an answered call is never rewritten', () => {
    assert.deepEqual(R.buildMarkReadWrites([call('c', 1, 'missed')], 'T'), [{ id: 'c', patch: { read: true, read_at: 'T' } }]);
    assert.deepEqual(R.buildMarkReadWrites([call('c', 1, 'completed')], 'T'), []);
  });
});

describe('automated messages (workflows, bulk campaigns) do not mark a customer message read', () => {
  it('an auto-reply after an unread customer message leaves it unread', () => {
    assert.equal(state([inbound('a', 1), auto('w', 2)]).unread, true);
    assert.equal(state([inbound('a', 1), outbound('h', 2)]).unread, false, 'a person replying does');
  });
  it('a bulk blast to a conversation that is already read does not make it unread', () => {
    assert.equal(state([inbound('a', 1, { read: true }), auto('w', 2)]).unread, false);
  });
  it('a customer message after an automated one is unread, and writes cover the whole waiting tail', () => {
    const t = [inbound('a', 1), auto('w', 2), inbound('b', 3)];
    assert.equal(state(t).unreadMessages, 2);
    assert.deepEqual(R.buildMarkReadWrites(t, 'T').map((w) => w.id), ['a', 'b']);
  });
  it('marking such a conversation unread flags the automated last message without touching read', () => {
    assert.deepEqual(R.buildMarkUnreadWrites([inbound('a', 1, { read: true }), auto('w', 2)], 9), [{ id: 'w', patch: { manual_unread_at: 9 } }]);
  });
});

describe('the number of waiting customer messages (the count next to a conversation)', () => {
  it('counts every customer message since the team last engaged', () => {
    assert.equal(state([inbound('a', 1), inbound('b', 2), inbound('c', 3)]).unreadMessages, 3);
    assert.equal(state([inbound('a', 1), outbound('o', 2), inbound('b', 3), inbound('c', 4)]).unreadMessages, 2);
  });
  it('does not count read ones, notes, or messages covered by a receipt', () => {
    assert.equal(state([inbound('a', 1, { read: true }), inbound('b', 2), note('n', 3)]).unreadMessages, 1);
    assert.equal(state([inbound('a', 1), inbound('b', 2), inbound('c', 3)], { receipt: 2 }).unreadMessages, 1);
  });
  it('a manual unread with nothing waiting has no count (the badge is a plain dot)', () => {
    const s = state([outbound('o', 1, { manual_unread_at: 5 })]);
    assert.deepEqual([s.unread, s.unreadMessages], [true, 0]);
  });
  it('unreadBadge: nothing / 1 (single or marked unread) / number / 99+', () => {
    assert.equal(R.unreadBadge({ isUnread: false, unreadMessages: 4 }), null);
    assert.deepEqual(R.unreadBadge({ isUnread: true, unreadMessages: 0 }), { kind: 'count', count: '1' });
    assert.deepEqual(R.unreadBadge({ isUnread: true }), { kind: 'count', count: '1' });
    assert.deepEqual(R.unreadBadge({ isUnread: true, unreadMessages: 1 }), { kind: 'count', count: '1' });
    assert.deepEqual(R.unreadBadge({ isUnread: true, unreadMessages: 7 }), { kind: 'count', count: '7' });
    assert.deepEqual(R.unreadBadge({ isUnread: true, unreadMessages: 250 }), { kind: 'count', count: '99+' });
  });
});

describe('receipts are message times, never the wall clock (a wrong computer clock cannot break read state)', () => {
  it('receiptAfterReading is the newest message time and never goes backwards', () => {
    const t = [inbound('a', 100), inbound('b', 250), note('n', 999)];
    assert.equal(R.receiptAfterReading(t), 250);
    assert.equal(R.receiptAfterReading(t, 400), 400);
    assert.equal(R.receiptAfterReading([]), 0);
  });
  it('a message that arrives after reading is unread even if this computer\'s clock is far ahead', () => {
    const readAt = R.receiptAfterReading([inbound('a', 1000)]); // wall clock might say 9,999,999 - irrelevant
    assert.equal(state([inbound('a', 1000), inbound('b', 1500)], { receipt: readAt }).unread, true);
    assert.equal(state([inbound('a', 1000)], { receipt: readAt }).unread, false);
  });
  it('a read-only person whose shared write failed still sees it as read, however far behind their clock is', () => {
    const t = [inbound('a', 5_000_000)];
    assert.equal(state(t, { receipt: R.receiptAfterReading(t) }).unread, false);
  });
  it('manualFlagSeen remembers the newest flag value so that exact flag stays dismissed', () => {
    const t = [outbound('o', 1, { manual_unread_at: 700 })];
    assert.equal(R.manualFlagSeen(t), 700);
    assert.equal(R.manualFlagSeen(t, 900), 900);
    assert.equal(state(t, { dismissedManualAt: R.manualFlagSeen(t) }).unread, false);
  });
});

describe('marking a long, already-handled thread read is cheap', () => {
  it('only the waiting messages and the ones the latest reply answered are written - never the whole history', () => {
    const old = Array.from({ length: 200 }, (_, i) => (i % 2 ? outbound(`o${i}`, i + 1) : inbound(`i${i}`, i + 1)));
    const t = [...old, inbound('new1', 1000), inbound('new2', 1001)];
    assert.deepEqual(R.buildMarkReadWrites(t, 'T').map((w) => w.id), ['i198', 'new1', 'new2']);
    assert.equal(R.buildMarkReadWrites(old, 'T').length, 1, 'a handled 200-message thread writes at most the last exchange');
  });
  it('a reply from the composer leaves the customer messages it answered stamped read, and the conversation reads as read', () => {
    const t = [inbound('a', 1), inbound('b', 2), outbound('r', 3)];
    assert.equal(state(t).unread, false);
    assert.deepEqual(R.buildMarkReadWrites(t, 'T').map((w) => w.id), ['a', 'b']);
  });
});
