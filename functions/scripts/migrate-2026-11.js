#!/usr/bin/env node
/**
 * One-time migration after deploying the November 2026 changes. See src/migrations/2026-11-staff-billing-locks.js.
 *
 *   cd functions
 *   FIREBASE_SERVICE_ACCOUNT=/path/to/service-account.json node scripts/migrate-2026-11.js            # dry run
 *   FIREBASE_SERVICE_ACCOUNT=/path/to/service-account.json node scripts/migrate-2026-11.js --apply    # write
 *
 * Options: --plan=starter|unlimited|agency_pro (plan for agencies that never had billing, default unlimited)
 *          --grandfather-days=365              (how long they stay active before they must add a card)
 * Safe to run more than once.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, "").split("=");
  return [k, v === undefined ? true : v];
}));

(async () => {
  const { db } = require("../src/lib/admin");
  const { billingService } = require("../src/billing/hooks");
  const { runMigration } = require("../src/migrations/2026-11-staff-billing-locks");
  const dryRun = !args.apply;
  const report = await runMigration({
    db, svc: billingService(), dryRun,
    plan: args.plan || "unlimited",
    grandfatherDays: Number(args["grandfather-days"]) || 365,
  });
  console.log(JSON.stringify(report, null, 2));
  if (dryRun) console.log("\nDry run: nothing was written. Re-run with --apply to make these changes.");
  process.exit(0);
})().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
