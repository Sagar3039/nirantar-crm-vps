/**
 * Opportunity jobs that ride on existing Cloud Functions (no new functions: the project is near its Cloud Run quota).
 *
 *   syncContactToDeals   - called by automationOnContactWrite (triggers.js). When a contact's name / email / phone /
 *                          company changes, the copies on its deals (contact_name, contact_email, contact_phone,
 *                          contact_company) follow; when the contact is deleted its deals are kept and marked
 *                          contact_deleted: true.
 *   syncDealToContact    - called by automationOnDealWrite (triggers.js). Keeps the contact's opportunity columns
 *                          (opportunity_value / opportunity_stage / pipeline) in step with its deals.
 *   sweepStaleOpportunities - called by the daily automationBirthdays schedule. Fires the "Stale opportunity"
 *                          trigger for open deals that have sat in their stage for the trigger's number of days,
 *                          once per deal per stage entry per workflow (marker: Deal.stale_notified_for[workflowId]).
 *
 * Neither write touches updated_at or any field the automation engine watches, so they never fire workflows.
 */
const crypto = require("node:crypto");
const { db } = require("../lib/admin");
const engine = require("./engine");
const { processEvents } = require("./runner");

const BATCH_LIMIT = 400;

// ---- Contact -> deal copies -------------------------------------------------

function contactDisplayName(c) {
  return `${c?.first_name || ""} ${c?.last_name || ""}`.trim() || c?.name || c?.full_name || c?.email || c?.phone || "";
}

/** The contact_* copies a deal keeps of its contact. */
function contactCopies(c) {
  return {
    contact_name: contactDisplayName(c) || null,
    contact_email: c?.email || null,
    contact_phone: c?.phone || null,
    contact_company: c?.company || c?.company_name || null,
  };
}

/**
 * What to write on the contact's deals for this Contact write (null = nothing).
 *   updated: only the copies whose source changed;  deleted: { contact_deleted: true };  created: nothing, except a
 *   contact restored from the Recycle Bin (restored_at): its deals have it back, with its current copies.
 */
function contactDealPatch(before, after) {
  if (before && !after) return { contact_deleted: true };
  if (!before && after?.restored_at) return { contact_deleted: false, ...contactCopies(after) };
  if (!before || !after) return null;
  const was = contactCopies(before);
  const now = contactCopies(after);
  const patch = {};
  for (const k of Object.keys(now)) if (was[k] !== now[k]) patch[k] = now[k];
  return Object.keys(patch).length ? patch : null;
}

/** Applies contactDealPatch to every deal of the contact (same sub-account), in batches. Returns the deal count. */
async function syncContactToDeals(contactId, before, after) {
  const patch = contactDealPatch(before, after);
  const subAccountId = (after || before)?.sub_account_id;
  if (!patch || !contactId || !subAccountId) return 0;
  const snap = await db.collection("Deal").where("sub_account_id", "==", subAccountId).where("contact_id", "==", contactId).get();
  const docs = snap.docs.filter((d) => {
    const deal = d.data();
    return Object.entries(patch).some(([k, v]) => (deal[k] ?? null) !== v);
  });
  for (let i = 0; i < docs.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const d of docs.slice(i, i + BATCH_LIMIT)) batch.update(d.ref, patch);
    await batch.commit();
  }
  return docs.length;
}

// ---- Deal -> contact opportunity columns ------------------------------------
//
// The Contacts table's "Opportunity Value", "Opportunity Stage" and "Pipeline" columns (and the smart-list sort by
// opportunity value) read these fields on the Contact, but nothing wrote them, so they always showed "—".
//   opportunity_value  sum of the `value` of the contact's OPEN deals (major units, the deals' own currency)
//   opportunity_stage  stage name of the contact's newest open deal (null when none is open)
//   pipeline           pipeline name of that deal (null when none is open)
// Recomputed from the contact's deals on every relevant deal write, so it is idempotent (a redelivered event or a
// re-run writes the same values) and only fields that differ are written. None of them is a watched contact field
// (engine.CONTACT_WATCHED_FIELDS), so the write never fires a "Contact changed" workflow.

const SUMMARY_FIELDS = ["opportunity_value", "opportunity_stage", "pipeline"];
const SUMMARY_DEAL_FIELDS = ["value", "status", "stage", "stage_id", "pipeline_id", "contact_id", "sub_account_id"];

const dealIsOpen = (d) => String(d?.status || "open").toLowerCase() === "open";
const dealCreated = (d) => String(d?.created_at || d?.created_date || "");

/** The contact's newest open deal (created_at, then id, so the pick never flips between runs), or null. */
function newestOpenDeal(deals) {
  const open = (Array.isArray(deals) ? deals : []).filter((d) => d && dealIsOpen(d));
  open.sort((a, b) => dealCreated(b).localeCompare(dealCreated(a)) || String(b.id || "").localeCompare(String(a.id || "")));
  return open[0] || null;
}

/** The contact's opportunity columns from its deals. `pipelineName` is the newest open deal's pipeline name. */
function contactDealSummary(deals, pipelineName = null) {
  const open = (Array.isArray(deals) ? deals : []).filter((d) => d && dealIsOpen(d));
  const total = open.reduce((s, d) => s + (Number(d.value) || 0), 0);
  const newest = newestOpenDeal(open);
  return {
    opportunity_value: Math.round(total * 100) / 100,
    opportunity_stage: newest ? String(newest.stage || "") || null : null,
    pipeline: newest ? pipelineName || null : null,
  };
}

/** Did this deal write change anything the contact's opportunity columns are built from? */
function dealSummaryChanged(before, after) {
  if (!before || !after) return Boolean(before || after);
  return SUMMARY_DEAL_FIELDS.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

/** Recomputes one contact's opportunity columns from its deals; writes only what differs. Returns true when written. */
async function refreshContactDealSummary(subAccountId, contactId, database = db) {
  if (!subAccountId || !contactId) return false;
  const ref = database.collection("Contact").doc(String(contactId));
  const contactSnap = await ref.get();
  if (!contactSnap.exists) return false;
  const contact = contactSnap.data() || {};
  if (contact.sub_account_id !== subAccountId) return false; // never write across sub-accounts
  const snap = await database.collection("Deal").where("sub_account_id", "==", subAccountId).where("contact_id", "==", String(contactId)).get();
  const deals = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const newest = newestOpenDeal(deals);
  let pipelineName = null;
  if (newest?.pipeline_id) {
    const p = await database.collection("Pipeline").doc(String(newest.pipeline_id)).get().catch(() => null);
    if (p?.exists && p.data().sub_account_id === subAccountId) pipelineName = p.data().name || null;
  }
  const summary = contactDealSummary(deals, pipelineName);
  const patch = {};
  for (const k of SUMMARY_FIELDS) if ((contact[k] ?? null) !== summary[k]) patch[k] = summary[k];
  if (!Object.keys(patch).length) return false;
  await ref.update(patch);
  return true;
}

/** Deal written (automationOnDealWrite bookkeeping): refresh the opportunity columns of the contact(s) involved. */
async function syncDealToContact(dealId, before, after) {
  if (!dealSummaryChanged(before, after)) return 0;
  const targets = new Map();
  for (const d of [before, after]) {
    if (d?.contact_id && d?.sub_account_id) targets.set(`${d.sub_account_id}/${d.contact_id}`, [d.sub_account_id, d.contact_id]);
  }
  let written = 0;
  for (const [subAccountId, contactId] of targets.values()) {
    if (await refreshContactDealSummary(subAccountId, contactId)) written++;
  }
  return written;
}

// ---- Stale opportunities ----------------------------------------------------

/** Doc-id-safe event id for one deal's stage entry (redelivery / re-runs can never enroll twice). */
function staleEventId(dealId, marker) {
  return `stale_${dealId}_${crypto.createHash("sha1").update(marker).digest("hex").slice(0, 16)}`;
}

/**
 * Fire "Stale opportunity" for every published workflow with that trigger. Deals are read per sub-account
 * (open ones only) and each workflow's triggers decide the days / pipeline / stage. `deadline` (epoch ms) is the
 * caller's time budget, passed on to processEvents. Returns { checked, fired }.
 */
async function sweepStaleOpportunities({ now = new Date(), deadline = null } = {}) {
  const T = engine.TRIGGER_TYPES.OPPORTUNITY_STALE;
  const snap = await db.collection("Automation").where("status", "==", "active").where("trigger_types", "array-contains", T).get();
  const bySub = new Map();
  for (const d of snap.docs) {
    const a = { id: d.id, ...d.data() };
    if (!a.sub_account_id || a.deleted_at) continue;
    const triggers = engine.getTriggers(a).filter((t) => t.type === T && Number(t.config?.days) >= 1);
    if (!triggers.length) continue;
    if (!bySub.has(a.sub_account_id)) bySub.set(a.sub_account_id, []);
    bySub.get(a.sub_account_id).push({ automation: a, triggers });
  }

  let checked = 0;
  let fired = 0;
  for (const [subId, workflows] of bySub) {
    const minDays = Math.min(...workflows.flatMap((w) => w.triggers.map((t) => Number(t.config.days))));
    const deals = await db.collection("Deal").where("sub_account_id", "==", subId).where("status", "==", "open").get();
    const pipelines = new Map();
    for (const doc of deals.docs) {
      const deal = { id: doc.id, ...doc.data() };
      checked++;
      if (engine.daysInStage(deal, now) < minDays) continue; // not stale for any workflow yet
      const event = engine.staleOpportunityEvent(deal.id, deal, now);
      if (!event) continue;
      const marker = engine.staleMarker(deal);
      const pid = String(deal.pipeline_id || "");
      if (pid && !pipelines.has(pid)) {
        const p = await db.collection("Pipeline").doc(pid).get().catch(() => null);
        pipelines.set(pid, p?.exists && p.data().sub_account_id === subId ? { id: p.id, ...p.data() } : null);
      }
      const ctx = { pipeline: pipelines.get(pid) || null };
      const notified = deal.stale_notified_for && typeof deal.stale_notified_for === "object" ? { ...deal.stale_notified_for } : {};
      let marked = false;
      for (const { automation, triggers } of workflows) {
        if (notified[automation.id] === marker) continue; // already fired for this stage entry
        if (!triggers.some((t) => engine.triggerMatches(t, event, ctx))) continue;
        try {
          // Past the caller's time budget the run is queued for the resume worker instead of running inline.
          await processEvents([{ ...event, record: deal }], staleEventId(deal.id, marker), { onlyAutomationId: automation.id, deadline });
          fired++;
        } catch (err) {
          console.error(`[automation] stale opportunity run failed for ${automation.id}/${deal.id}:`, err);
        }
        notified[automation.id] = marker;
        marked = true;
      }
      if (marked) await doc.ref.update({ stale_notified_for: notified }).catch((err) => console.warn(`[automation] stale marker not saved on ${deal.id}:`, err?.message));
    }
  }
  return { checked, fired };
}

module.exports = {
  contactCopies, contactDealPatch, syncContactToDeals, sweepStaleOpportunities, staleEventId,
  contactDealSummary, newestOpenDeal, dealSummaryChanged, refreshContactDealSummary, syncDealToContact,
};
