#!/usr/bin/env node
/**
 * Fills the Contact opportunity columns (opportunity_value / opportunity_stage / pipeline) from each contact's deals,
 * once, after the release whose Deal trigger keeps them in step (automation/opportunityJobs.js syncDealToContact).
 * Before that release nothing wrote these fields, so the Contacts table's "Opportunity Value", "Opportunity Stage" and
 * "Pipeline" columns showed "—" for every contact. NOT a deployed function. Safe to re-run: values are recomputed
 * from the deals and only fields that differ are written.
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/contactOpportunityBackfill.js                  # dry run (default)
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/contactOpportunityBackfill.js --apply          # write
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/contactOpportunityBackfill.js --apply --account=<id>
 *
 * Order: deploy functions first (the trigger keeps new deal writes in step), then run this.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));

const BATCH = 400;

async function backfillAccount(db, jobs, accountId, apply) {
  const dealSnap = await db.collection("Deal").where("sub_account_id", "==", accountId)
    .select("contact_id", "value", "status", "stage", "pipeline_id", "created_at", "created_date").get();
  const byContact = new Map();
  for (const d of dealSnap.docs) {
    const deal = { id: d.id, ...d.data() };
    if (!deal.contact_id) continue;
    if (!byContact.has(deal.contact_id)) byContact.set(deal.contact_id, []);
    byContact.get(deal.contact_id).push(deal);
  }
  const pipelines = new Map((await db.collection("Pipeline").where("sub_account_id", "==", accountId).select("name").get())
    .docs.map((p) => [p.id, p.data().name || null]));

  const ids = [...byContact.keys()];
  let changed = 0;
  let batch = db.batch();
  let inBatch = 0;
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map((id) => db.collection("Contact").doc(String(id)));
    const snaps = refs.length ? await db.getAll(...refs) : [];
    for (const snap of snaps) {
      if (!snap.exists) continue;
      const contact = snap.data();
      if (contact.sub_account_id !== accountId) continue;
      const deals = byContact.get(snap.id) || [];
      const newest = jobs.newestOpenDeal(deals);
      const summary = jobs.contactDealSummary(deals, newest ? pipelines.get(newest.pipeline_id) || null : null);
      const patch = {};
      for (const [k, v] of Object.entries(summary)) if ((contact[k] ?? null) !== v) patch[k] = v;
      if (!Object.keys(patch).length) continue;
      changed++;
      if (!apply) continue;
      batch.update(snap.ref, patch);
      if (++inBatch >= BATCH) {
        await batch.commit();
        batch = db.batch();
        inBatch = 0;
      }
    }
  }
  if (apply && inBatch) await batch.commit();
  return { deals: dealSnap.size, contacts: ids.length, changed };
}

async function main() {
  const { db } = require("../src/lib/admin");
  const jobs = require("../src/automation/opportunityJobs");
  const apply = Boolean(args.apply);
  const ids = args.account ? [String(args.account)] : (await db.collection("SubAccount").select().get()).docs.map((d) => d.id);
  console.log(`${ids.length} sub-account(s)${apply ? "" : " (dry run: add --apply to write)"}`);
  let total = 0;
  for (const id of ids) {
    const out = await backfillAccount(db, jobs, id, apply);
    total += out.changed;
    if (out.deals) console.log(`  ${id}: ${out.deals} deals, ${out.contacts} contacts with deals, ${out.changed} ${apply ? "updated" : "would change"}`);
  }
  console.log(apply ? `Updated ${total} contact(s).` : `Dry run done: ${total} contact(s) would change.`);
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { backfillAccount };
