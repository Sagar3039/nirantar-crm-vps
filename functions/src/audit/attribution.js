/**
 * Who made a write the record triggers saw, in this order:
 *
 *  1. A browser (Firestore auth context: the signed-in uid). Unforgeable. Its own stamp, when this write set one, only
 *     adds whether it came from the web app or the installed mobile app (firestore.rules make sure a browser stamp
 *     names the caller).
 *  2. A workflow step (runner.workflowStamp: automation_meta.write_id new in this write).
 *  3. A server stamp set by this write (model.stampFields via audit/context.js or explicitly): bulk actions, the public
 *     API, merges, payments callables, imports ...
 *  4. Otherwise the server did it on its own: "System" (or the public form / booking page / integration that created
 *     the record, from its created_via / source). Deletes nobody can be named for (sub-account purges, cascades) are
 *     not logged: return null.
 *
 * Profile / workflow / sub-account reads are cached per instance (CACHE_MS) so a burst of writes costs one read each.
 */
const model = require("./model");

const CACHE_MS = 5 * 60 * 1000;

/** Did a person (not a Cloud Function / system job) make this write? (same rule as agency/auditTriggers.isClientWrite) */
function isClientWrite(authType) {
  return Boolean(authType) && !["service_account", "system"].includes(authType);
}

/** Where a record nobody stamped came from, for creates: [type, name, source]. */
const ORIGINS = {
  form: ["public", "Form submission", "public"],
  forms: ["public", "Form submission", "public"],
  survey: ["public", "Survey submission", "public"],
  booking: ["public", "Booking page", "public"],
  booking_page: ["public", "Booking page", "public"],
  public_booking: ["public", "Booking page", "public"],
  chat_widget: ["public", "Chat widget", "public"],
  live_chat: ["public", "Chat widget", "public"],
  lead_ads: ["integration", "Facebook Lead Ads", "integration"],
  facebook_lead_ads: ["integration", "Facebook Lead Ads", "integration"],
  meta: ["integration", "Facebook / Instagram", "integration"],
  whatsapp: ["integration", "WhatsApp", "integration"],
  sms: ["system", "Inbound message", "webhook"],
  inbound_sms: ["system", "Inbound message", "webhook"],
  inbound_call: ["system", "Inbound call", "webhook"],
  email: ["system", "Inbound email", "webhook"],
  api: ["api_key", "Public API", "api"],
  calendly: ["integration", "Calendly", "integration"],
  calcom: ["integration", "Cal.com", "integration"],
  google: ["integration", "Google Calendar", "integration"],
  google_calendar: ["integration", "Google Calendar", "integration"],
  stripe: ["integration", "Stripe", "integration"],
  razorpay: ["integration", "Razorpay", "integration"],
  snapshot: ["system", "Snapshot", "system"],
  workflow: ["workflow", "Workflow", "workflow"],
  ai_agent: ["ai_agent", "AI Agent", "ai_agent"],
};

function originActor(doc) {
  // Not `source`: on contacts that is the lead source a person typed ("Google Ads"), not what created the record.
  const keys = [doc?.created_via, doc?.created_source, doc?.origin].map((v) => String(v || "").trim().toLowerCase().replace(/[\s-]+/g, "_"));
  for (const k of keys) {
    if (k && ORIGINS[k]) {
      const [type, name, source] = ORIGINS[k];
      return model.normalizeActor({ type, id: type === "system" ? "system" : k, name, source });
    }
  }
  return null;
}

function createAttribution({ db, cacheMs = CACHE_MS, clock = () => Date.now() }) {
  const cache = new Map();
  async function cached(key, load) {
    const hit = cache.get(key);
    if (hit && clock() - hit.at < cacheMs) return hit.value;
    let value = null;
    try {
      value = await load();
    } catch (err) {
      console.warn(`[audit] lookup ${key} failed:`, err?.message || err);
    }
    if (cache.size > 2000) cache.clear();
    cache.set(key, { at: clock(), value });
    return value;
  }
  const profileOf = (uid) => (uid ? cached(`u:${uid}`, async () => {
    const s = await db.collection("Users").doc(String(uid)).get();
    return s.exists ? s.data() : null;
  }) : null);
  const workflowName = (id) => cached(`w:${id}`, async () => {
    const s = await db.collection("Automation").doc(String(id)).get();
    return s.exists ? s.data().name || null : null;
  });
  const agencyOf = (subAccountId) => (subAccountId ? cached(`s:${subAccountId}`, async () => {
    const s = await db.collection("SubAccount").doc(String(subAccountId)).get();
    return s.exists ? s.data().agency_id || null : null;
  }) : null);

  /**
   * { actor, links } for one write, or null when it should not be logged (an unattributed server delete).
   * event: { authType, authId, before, after, tenantAgencyId }
   */
  async function resolve({ authType, authId, before, after, tenantAgencyId = null, browserStamps = true }) {
    let stamp = model.freshStamp(before, after);
    // Where firestore.rules do not check browser stamps, a web / mobile stamp proves nothing: ignore it.
    if (stamp && !browserStamps && model.BROWSER_SOURCES.has(stamp.source)) stamp = null;
    if (isClientWrite(authType) && authId) {
      const source = stamp && stamp.by === authId && model.BROWSER_SOURCES.has(stamp.source) ? stamp.source : "web";
      return { actor: model.userActor(authId, await profileOf(authId), { source, tenantAgencyId }), links: {} };
    }
    const wf = model.freshWorkflowWrite(before, after);
    if (wf) {
      return {
        actor: model.workflowActor(wf.automationId, await workflowName(wf.automationId)),
        links: { workflow_id: wf.automationId, workflow_run_id: wf.runId },
      };
    }
    if (stamp) return fromStamp(stamp, tenantAgencyId);
    if (!after) return null;
    if (!before) {
      // A record the server created for a signed-in person (Media Storage imports carry uploaded_by).
      const owner = typeof after.uploaded_by === "string" ? after.uploaded_by : typeof after.created_by_uid === "string" ? after.created_by_uid : null;
      if (owner) return { actor: model.userActor(owner, await profileOf(owner), { tenantAgencyId }), links: {} };
      const origin = originActor(after);
      if (origin) return { actor: origin, links: {} };
    }
    return { actor: model.systemActor(), links: {} };
  }

  async function fromStamp(stamp, tenantAgencyId) {
    const links = {};
    switch (stamp.source) {
      case "web":
      case "mobile":
      case "import":
      case "bulk_action": {
        if (stamp.source === "bulk_action" && stamp.ref) links.bulk_action_id = stamp.ref;
        if (!stamp.by) return { actor: model.systemActor(stamp.name || "System", stamp.source), links };
        const profile = await profileOf(stamp.by);
        const actor = model.userActor(stamp.by, profile, { source: stamp.source, tenantAgencyId });
        if (!profile && stamp.name) actor.name = String(stamp.name).slice(0, 120);
        if (stamp.ref) actor.ref = String(stamp.ref).slice(0, 128);
        return { actor, links };
      }
      case "api":
        if (stamp.ref) links.api_key_id = stamp.ref;
        return { actor: model.normalizeActor({ type: "api_key", id: stamp.ref || stamp.by || "api", name: stamp.name || "API key", source: "api" }), links };
      case "workflow":
        if (stamp.by) links.workflow_id = stamp.by;
        return { actor: model.workflowActor(stamp.by, stamp.name || (stamp.by ? await workflowName(stamp.by) : null)), links };
      case "ai_agent":
        return { actor: model.normalizeActor({ type: "ai_agent", id: stamp.by || stamp.ref || "ai_agent", name: stamp.name || "AI Agent", source: "ai_agent" }), links };
      case "public":
        return { actor: model.publicActor(stamp.name || "Public visitor"), links };
      case "integration":
        return { actor: model.normalizeActor({ type: "integration", id: stamp.by || stamp.ref || "integration", name: stamp.name || "Integration", source: "integration" }), links };
      default:
        return { actor: model.systemActor(stamp.name || "System", stamp.source), links };
    }
  }

  return { resolve, profileOf, workflowName, agencyOf };
}

module.exports = { createAttribution, isClientWrite, originActor, ORIGINS };
