/**
 * The three pipelines every new sub-account starts with (Cold / Warm / Hot Opportunities), created on the server so
 * the board, the public API and workflows all find a pipeline from day one.
 *
 * Fixed ids keep it idempotent and race-safe: Pipeline `${accountId}_cold` / `_warm` / `_hot`, and stage ids that are
 * unique per pipeline (`cold_new_lead`, `warm_lead_in` ...), so two pipelines never share a stage id.
 * Stage names, colours, probabilities and rot_days are copied from src/components/pipeline/pipelineConstants.js (COLD / WARM / HOT_OPPORTUNITIES_STAGES).
 */
const { normalizeStages } = require("./dealModel");

const DEFAULT_PIPELINES = [
  {
    key: "cold",
    name: "Cold Opportunities",
    is_default: true,
    stages: [
      { id: "cold_new_lead", name: "New Lead", color: "#3b82f6", probability: 10, rot_days: 7 },
      { id: "cold_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
      { id: "cold_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 14 },
      { id: "cold_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
    ],
  },
  {
    key: "warm",
    name: "Warm Opportunities",
    is_default: false,
    stages: [
      { id: "warm_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 7 },
      { id: "warm_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 14 },
      { id: "warm_followup", name: "Follow Up", color: "#8b5cf6", probability: 40, rot_days: 14 },
      { id: "warm_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 21 },
      { id: "warm_closed", name: "Closed", color: "#10b981", probability: 90, rot_days: null },
    ],
  },
  {
    key: "hot",
    name: "Hot Opportunities",
    is_default: false,
    stages: [
      { id: "hot_lead_in", name: "Lead In", color: "#3b82f6", probability: 10, rot_days: 3 },
      { id: "hot_contacted", name: "Contacted", color: "#6366f1", probability: 25, rot_days: 5 },
      { id: "hot_meeting", name: "Meeting Scheduled", color: "#8b5cf6", probability: 40, rot_days: 7 },
      { id: "hot_proposal", name: "Proposal Sent", color: "#f59e0b", probability: 60, rot_days: 10 },
      { id: "hot_negotiation", name: "Negotiation", color: "#ec4899", probability: 80, rot_days: 10 },
      { id: "hot_closed_won", name: "Closed Won", color: "#10b981", probability: 95, rot_days: null },
    ],
  },
];

/** The default Pipeline documents for one sub-account: [{ id, ...data }]. Pure. */
function defaultPipelineDocs(accountId, agencyId = null, now = new Date().toISOString()) {
  return DEFAULT_PIPELINES.map((p) => ({
    id: `${accountId}_${p.key}`,
    name: p.name,
    is_default: p.is_default,
    stages: normalizeStages(p.stages),
    lost_reasons: [],
    sub_account_id: accountId,
    agency_id: agencyId || null,
    created_via: "default",
    created_at: now,
    updated_at: now,
  }));
}

/**
 * Creates the three default pipelines when the sub-account has no pipeline at all (does nothing otherwise).
 * Returns the pipelines it created ([{ id, ...data }], empty when it did nothing).
 */
async function ensureDefaultPipelines(db, accountId, agencyId = null, { now = new Date().toISOString() } = {}) {
  if (!accountId) return [];
  const existing = await db.collection("Pipeline").where("sub_account_id", "==", accountId).limit(1).get();
  if (!existing.empty) return [];
  const docs = defaultPipelineDocs(accountId, agencyId, now);
  const batch = typeof db.batch === "function" ? db.batch() : null;
  for (const { id, ...data } of docs) {
    const ref = db.collection("Pipeline").doc(id);
    if (batch) batch.set(ref, data);
    else await ref.set(data);
  }
  if (batch) await batch.commit();
  return docs;
}

module.exports = { DEFAULT_PIPELINES, defaultPipelineDocs, ensureDefaultPipelines };
