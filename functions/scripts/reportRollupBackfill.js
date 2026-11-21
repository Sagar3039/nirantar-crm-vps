#!/usr/bin/env node
/**
 * Builds the report roll-ups (ReportRollup, functions/src/reporting) for every sub-account, once, after the
 * reportSummary release is deployed. NOT a deployed function. Optional: the first report a sub-account opens builds
 * its own roll-ups anyway - this just keeps that first report fast. Safe to re-run (it recomputes from the records).
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/reportRollupBackfill.js                 # dry run: what would be built
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/reportRollupBackfill.js --apply         # build every sub-account
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/reportRollupBackfill.js --apply --account=<id>   # one sub-account
 *   add --force to rebuild accounts that are already current (e.g. after fixing data by hand)
 *
 * Each account is read page by page (only the fields the reports count) and its roll-up docs replaced. Order:
 * deploy functions + indexes first (the trigger keeps new writes counted), then run this.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));

async function main() {
  const { db } = require("../src/lib/admin");
  const R = require("../src/reporting/rollup");
  const report = require("../src/reporting/report");
  const ids = args.account ? [String(args.account)] : (await db.collection("SubAccount").select().get()).docs.map((d) => d.id);
  console.log(`${ids.length} sub-account(s)${args.apply ? "" : " (dry run: add --apply to build)"}`);
  let built = 0;
  for (const id of ids) {
    const meta = await db.collection(R.COLLECTION).doc(R.metaId(id)).get();
    const current = meta.exists && meta.data().version === R.ROLLUP_VERSION && !meta.data().building_until;
    if (current && !args.force) {
      console.log(`  ${id}: current (built ${meta.data().built_at})`);
      continue;
    }
    if (!args.apply) {
      console.log(`  ${id}: would build`);
      continue;
    }
    const started = Date.now();
    const out = await report.rebuildRollups(db, id);
    built += 1;
    console.log(`  ${id}: ${out.docs} roll-up docs from ${out.records.contacts} contacts, ${out.records.activities} calls / messages, ${out.records.appointments} appointments (${Date.now() - started} ms)`);
  }
  console.log(args.apply ? `Built ${built}.` : "Dry run done.");
}

main().then(() => process.exit(0), (err) => {
  console.error(err);
  process.exit(1);
});
