/** src/lib/liveUpdatesModel.js: which SSE events reload a VPS screen, and the burst debounce. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { LIVE_ENTITY_TYPES, debounced, wantsEvent } from "../src/lib/liveUpdatesModel.js";

test("screens reload on their own record kinds and on resync only", () => {
  const ev = (entity_type, extra = {}) => ({ type: "change", topic: `${entity_type}.updated`, entity_type, entity_id: "x1", ...extra });
  assert.equal(wantsEvent(ev("site"), LIVE_ENTITY_TYPES.sites), true);
  assert.equal(wantsEvent(ev("form"), LIVE_ENTITY_TYPES.sites), true);
  assert.equal(wantsEvent(ev("contact"), LIVE_ENTITY_TYPES.sites), false);
  assert.equal(wantsEvent(ev("member_access"), LIVE_ENTITY_TYPES.memberships), true);
  assert.equal(wantsEvent(ev("ai_suggestion"), LIVE_ENTITY_TYPES.ai), true);
  assert.equal(wantsEvent(ev("review"), LIVE_ENTITY_TYPES.reputation), true);
  assert.equal(wantsEvent(ev("chat_session"), LIVE_ENTITY_TYPES.livechat, (e) => e.entity_id === "x1"), true);
  assert.equal(wantsEvent(ev("chat_session", { entity_id: "other" }), LIVE_ENTITY_TYPES.livechat, (e) => e.entity_id === "x1"), false);
  assert.equal(wantsEvent({ type: "resync" }, LIVE_ENTITY_TYPES.ai), true);
  assert.equal(wantsEvent({ type: "hello" }, LIVE_ENTITY_TYPES.ai), false);
  assert.equal(wantsEvent(null, LIVE_ENTITY_TYPES.ai), false);
});

test("a burst of events is one reload (trailing edge), cancel drops it", () => {
  const timers = new Map();
  let n = 0;
  const clock = { setTimer: (fn) => { const id = ++n; timers.set(id, fn); return id; }, clearTimer: (id) => timers.delete(id) };
  const calls = [];
  const d = debounced((ev) => calls.push(ev), 400, clock);
  for (let i = 0; i < 50; i++) d.push({ id: i });
  assert.equal(timers.size, 1);
  const [[firstId, fire]] = [...timers.entries()];
  timers.delete(firstId);
  fire();
  assert.deepEqual(calls, [{ id: 49 }]);
  d.push({ id: 50 });
  d.cancel();
  assert.equal(timers.size, 0);
});
