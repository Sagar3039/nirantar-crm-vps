/**
 * Workflow events reported by module code, for records no Firestore trigger watches (no new Cloud Functions: the
 * project is near its Cloud Run quota):
 *
 *   payments.js     PaySubscription created / cancelled   -> subscription_created / subscription_cancelled
 *   memberships.js  access granted / revoked              -> membership_access_granted / membership_access_revoked
 *
 * The runs are QUEUED (resume_at = now): the caller - a callable, the Stripe webhook, a renewal job - returns right
 * away and the per-minute resume worker starts the workflow within a minute. Emitting never throws: a workflow problem
 * must never fail a payment or a membership change.
 *
 * Kept light on purpose (no top-level Firebase requires) so modules can require it in unit tests. It only does
 * something inside Cloud Functions (or the emulator), or after setSink() in a test.
 */
const engine = require("./engine");

let sink = null;

/** Tests: receive the events instead of running workflows (`fn(events, eventId)`); null restores the default. */
function setSink(fn) {
  sink = typeof fn === "function" ? fn : null;
}

function enabled() {
  return Boolean(sink) || Boolean(process.env.K_SERVICE || process.env.FUNCTION_TARGET || process.env.FUNCTIONS_EMULATOR);
}

/** Doc-id-safe event id. */
const safeId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);

/**
 * Run the workflows listening for `events` (engine event objects; `contactEmail` is resolved to a contact of the
 * same sub-account when there is no contactId). Events without a contact are dropped, like the payment triggers.
 * Returns what processEvents returned ([] when disabled or on error).
 */
async function emitEvents(events, eventId, { queue = true } = {}) {
  const list = (Array.isArray(events) ? events : [events]).filter((e) => e && e.subAccountId && e.type);
  if (!list.length || !enabled()) return [];
  try {
    if (sink) return (await sink(list, safeId(eventId))) || [];
    const { resolveContactId } = require("./growthTriggers");
    const ready = [];
    for (const e of list) {
      const contactId = await resolveContactId(e).catch(() => null);
      if (!contactId) continue;
      const { contactEmail, ...rest } = e; // eslint-disable-line no-unused-vars
      ready.push({ ...rest, contactId });
    }
    if (!ready.length) return [];
    return await require("./runner").processEvents(ready, safeId(eventId), queue ? { queueAt: new Date().toISOString() } : {});
  } catch (err) {
    console.error(`[automation] could not report ${list.map((e) => e.type).join(", ")}:`, err);
    return [];
  }
}

const DETECTORS = {
  PaySubscription: engine.detectSubscriptionEvents,
};

/**
 * A write to a record of `collection` (before / after = the doc data, null when absent), e.g.
 * emitDocChange("PaySubscription", id, prev, next). One event id per event type and record, so a retried webhook /
 * callable never enrolls twice.
 */
async function emitDocChange(collection, id, before, after, opts = {}) {
  const detect = DETECTORS[collection];
  if (!detect || !id || !enabled()) return [];
  let events = [];
  try {
    events = detect(id, before || null, after || null).map((e) => ({ ...e, record: after ? { id, ...after } : null }));
  } catch (err) {
    console.error(`[automation] could not read the change to ${collection}/${id}:`, err);
    return [];
  }
  const out = [];
  for (const e of events) out.push(...(await emitEvents([e], `${e.type}_${id}`, opts)));
  return out;
}

/** Membership access granted / revoked (memberships.js). kind: "granted" | "revoked". */
async function emitMembership(kind, { subAccountId, member, offer, source = "" }, opts = {}) {
  const event = engine.membershipEvent(kind, { subAccountId, member, offer, source });
  if (!event) return [];
  return emitEvents([event], `${event.type}_${member?.id || "member"}_${offer?.id || "all"}_${Date.now()}`, opts);
}

module.exports = { setSink, enabled, emitEvents, emitDocChange, emitMembership };
