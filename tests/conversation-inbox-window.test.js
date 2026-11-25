/**
 * Which messages the Conversations inbox holds (src/lib/inboxWindow.js): a "newest N" window fed by snapshots, with and
 * without change lists, older pages, the open conversation's history, deletions, and what a conversation is read by.
 * Run: node --test tests/conversation-inbox-window.test.js
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { conversationFloor, createInboxStore, messageKey, messagesFrom, threadTarget } from "../src/lib/inboxWindow.js";

const iso = (n) => new Date(1_700_000_000_000 + n * 1000).toISOString();
const toMessage = (a) => ({
  id: a.id, contact_id: a.contact_id || null, isIncoming: a.direction === "inbound", from_number: a.from_number || "", to_number: a.to_number || "",
  text: a.description || "", rawDate: a.created_date, timestamp: Date.parse(a.created_date), read: a.read === true,
});
const doc = (id, n, extra = {}) => ({ id, data: () => ({ contact_id: "c1", direction: "inbound", created_date: iso(n), description: id, ...extra }) });
const snap = (docs, changes = null, meta = { fromCache: false }) => ({ docs, metadata: meta, docChanges: () => changes || [] });
const change = (type, d) => ({ type, doc: d });
const ids = (store, key = "c1") => (store.groups()[key] || []).map((m) => m.id);

describe("inbox window", () => {
  test("groups messages by contact, else by the other party's number, oldest first", () => {
    const s = createInboxStore(toMessage);
    s.live("window", snap([
      doc("m3", 3), doc("m1", 1), doc("m2", 2, { contact_id: null, from_number: "+1555" }), doc("m4", 4, { contact_id: "", direction: "outbound", to_number: "+1555" }),
    ]), { max: 10 });
    assert.deepEqual(ids(s), ["m1", "m3"]);
    assert.deepEqual(ids(s, "+1555"), ["m2", "m4"]);
    assert.equal(messageKey({ isIncoming: true, from_number: "", to_number: "" }), null);
  });

  test("only what changed is applied; conversations that did not change keep their array", () => {
    const s = createInboxStore(toMessage);
    const a = doc("a", 1); const b = doc("b", 2, { contact_id: "c2" });
    s.live("window", snap([b, a], [change("added", b), change("added", a)]), { max: 10, fresh: true });
    const before = s.groups();
    const b2 = doc("b", 2, { contact_id: "c2", read: true });
    s.live("window", snap([b2, a], [change("modified", b2)]), { max: 10 });
    const after = s.groups();
    assert.equal(after.c1, before.c1, "untouched conversation: same array");
    assert.notEqual(after.c2, before.c2);
    assert.equal(after.c2[0].read, true);
  });

  for (const [name, withChanges] of [["with a change list", true], ["comparing whole lists", false]]) {
    const ch = (list) => (withChanges ? list : null);

    test(`a deleted message goes, also from the other copies (${name})`, () => {
      const s = createInboxStore(toMessage);
      const a = doc("a", 1); const b = doc("b", 2); const c = doc("c", 3);
      s.live("window", snap([c, b, a], ch([change("added", c), change("added", b), change("added", a)])), { max: 3, fresh: true });
      s.add("tails", [a, b, c]);
      const older = doc("z", 0);
      s.live("window", snap([c, a, older], ch([change("removed", b), change("added", older)])), { max: 3 }); // full again: z moved up
      assert.deepEqual(ids(s), ["z", "a", "c"]);
      s.live("window", snap([c, older], ch([change("removed", a)])), { max: 3 }); // not full
      assert.deepEqual(ids(s), ["z", "c"]);
    });

    test(`a message pushed out by newer ones is not a deleted one (${name})`, () => {
      const s = createInboxStore(toMessage);
      const a = doc("a", 1); const b = doc("b", 2); const c = doc("c", 3);
      s.live("window", snap([b, a], ch([change("added", b), change("added", a)])), { max: 2, fresh: true });
      s.live("thread:c1", snap([b, a]), { max: 200 });
      s.live("window", snap([c, b], ch([change("removed", a), change("added", c)])), { max: 2 });
      assert.deepEqual(ids(s), ["a", "b", "c"], "still held by the open conversation");
      s.clear("thread:c1");
      assert.deepEqual(ids(s), ["b", "c"], "and forgotten by the window itself");
    });

    test(`...and is kept once older pages are loaded, so the list has no gap (${name})`, () => {
      const s = createInboxStore(toMessage);
      const a = doc("a", 1); const b = doc("b", 2); const c = doc("c", 3);
      s.live("window", snap([b, a], ch([change("added", b), change("added", a)])), { max: 2, fresh: true });
      s.add("older", [doc("z", 0)]);
      s.live("window", snap([c, b], ch([change("removed", a), change("added", c)])), { max: 2, keep: () => "older" });
      assert.deepEqual(ids(s), ["z", "a", "b", "c"]);
      assert.equal(s.size("older"), 2);
    });
  }

  test("a first answer from this browser's cache is incomplete: nothing is taken for deleted", () => {
    const s = createInboxStore(toMessage);
    const a = doc("a", 1); const b = doc("b", 2);
    s.live("thread:c1", snap([b, a]), { max: 5, fresh: true });
    s.live("thread:c1", snap([b], null, { fromCache: true }), { max: 5, fresh: true });
    assert.deepEqual(ids(s), ["a", "b"]);
    s.live("thread:c1", snap([b]), { max: 5, fresh: true });
    assert.deepEqual(ids(s), ["b"]);
  });

  test("without the index the list is unordered: leaving a full list proves nothing, leaving a short one does", () => {
    const s = createInboxStore(toMessage);
    const a = doc("a", 1); const b = doc("b", 2); const c = doc("c", 3);
    s.live("window", snap([a, b]), { max: 2, ordered: false, fresh: true });
    s.add("tails", [b]);
    s.live("window", snap([a, c]), { max: 2, ordered: false });
    assert.deepEqual(ids(s), ["a", "b", "c"], "b may only have been pushed out");
    s.live("window", snap([a]), { max: 2, ordered: false });
    assert.deepEqual(ids(s), ["a", "b"], "c is gone");
  });

  test("the window's copy of a message wins over older copies; saved fields reach every copy", () => {
    const s = createInboxStore(toMessage);
    s.add("older", [doc("a", 1)]);
    s.live("thread:c1", snap([doc("a", 1)]), { max: 5 });
    s.live("window", snap([doc("a", 1, { read: true })]), { max: 5 });
    assert.equal(s.groups().c1[0].read, true);
    s.clear("window");
    assert.equal(s.groups().c1[0].read, false);
    s.patch("a", { read: true });
    assert.equal(s.groups().c1[0].read, true);
  });

  test("the server's list of a conversation removes older copies of its deleted messages, not older history", () => {
    const s = createInboxStore(toMessage);
    s.add("older", [doc("a", 1), doc("b", 2), doc("c", 3), doc("other", 2, { contact_id: "c2" })]);
    s.confirm("c1", new Set(["c"]), iso(1));
    assert.deepEqual(ids(s), ["a", "c"], "b is gone; a is older than what the list covers");
    assert.deepEqual(ids(s, "c2"), ["other"]);
    s.confirm("c1", new Set(["c"]), null);
    assert.deepEqual(ids(s), ["c"]);
    s.forget(["c"]);
    assert.deepEqual(ids(s), []);
  });

  test("accept: only matching documents of a wider query count", () => {
    const s = createInboxStore(toMessage);
    s.live("thread:from:x", snap([doc("a", 1, { contact_id: null, from_number: "+1" }), doc("b", 2, { contact_id: "c9", from_number: "+1" })]), { max: 5, ordered: false, accept: (a) => !a.contact_id });
    assert.deepEqual(Object.keys(s.groups()), ["+1"]);
  });
});

describe("the part of a conversation without holes", () => {
  test("conversationFloor: what is loaded of each of its contacts, never less than the window", () => {
    const held = new Map([["a", 50], ["b", 0], ["late", 900]]);
    assert.equal(conversationFloor(["a"], 0, held), 0, "everything is loaded");
    assert.equal(conversationFloor(["a"], 500, held), 50);
    assert.equal(conversationFloor(["a", "b"], 500, held), 50, "complete for both only from the later one on");
    assert.equal(conversationFloor(["x"], 500, held), 500, "nothing but the window");
    assert.equal(conversationFloor(["a", "x"], 500, held), 500);
    assert.equal(conversationFloor(["late"], 500, held), 500, "the window reaches further back than what was read");
    assert.equal(conversationFloor([], 500, held), 0, "an unsaved number");
  });

  test("messagesFrom: from the floor on, unsent bubbles included, the same array when nothing is left out", () => {
    const thread = [{ id: "a", timestamp: 10 }, { id: "b", timestamp: 20 }, { id: 5, timestamp: 3 }];
    assert.deepEqual(messagesFrom(thread, 15).map((m) => m.id), ["b", 5]);
    assert.equal(messagesFrom(thread, 10), thread);
    assert.equal(messagesFrom(thread, 0), thread);
    assert.deepEqual(messagesFrom(undefined, 10), []);
  });
});

describe("threadTarget", () => {
  const variants = (p) => [p, p.replace(/\D/g, ""), `+${p.replace(/\D/g, "")}`];

  test("a saved contact: its merged duplicates, contacts its messages name, and its number's unassigned messages", () => {
    const t = threadTarget({ id: "b", _allIds: ["b", "a"], phone: "+91 98000 00001" }, [{ contact_id: "gone", isIncoming: true, from_number: "+919800000001" }], { saved: true, phoneVariants: variants });
    assert.deepEqual(t.contactIds, ["a", "b", "gone"]);
    assert.equal(t.unassignedOnly, true);
    assert.ok(t.numbers.includes("+919800000001") && t.numbers.includes("whatsapp:+919800000001") && t.numbers.includes("919800000001"));
    assert.ok(t.numbers.length <= 30);
  });

  test("an unsaved number is read by the spelling its messages were saved with", () => {
    const t = threadTarget({ id: "phone_9800000002", _allIds: ["phone_9800000002"], phone: "whatsapp:+919800000002" }, [{ contact_id: null, isIncoming: true, from_number: "whatsapp:+919800000002", to_number: "+1555" }], { saved: false, phoneVariants: variants });
    assert.equal(t.unassignedOnly, false);
    assert.ok(t.numbers.includes("whatsapp:+919800000002") && t.numbers.includes("+919800000002"));
    assert.ok(!t.numbers.includes("+1555"));
  });

  test("unsent bubbles, no phone, no contact", () => {
    assert.equal(threadTarget(null), null);
    const t = threadTarget({ id: "x", _allIds: ["x"] }, [{ id: 123, status: "sending" }], { phoneVariants: variants });
    assert.deepEqual(t, { id: "x", contactIds: ["x"], numbers: [], unassignedOnly: true });
  });
});
