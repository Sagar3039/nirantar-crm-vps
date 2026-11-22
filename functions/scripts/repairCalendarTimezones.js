#!/usr/bin/env node
/**
 * Repairs calendar schedules left on the old US default time zone ("GMT-05:00 America/New_York (EST)") in Indian
 * sub-accounts. NOT a deployed function. Dry run by default. Rules and why: functions/src/calendar/timezoneRepair.js.
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js            # dry run: list what would change
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js --apply    # repair them
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js --revert   # list what --revert --apply would undo
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairCalendarTimezones.js --revert --apply
 *
 * Options: --schedules-before=<ISO>   Availability schedules saved before this are candidates (default 2026-11-21T09:54:26Z,
 *                                     when the Availability tab stopped defaulting to New York)
 *          --calendars-before=<ISO>   calendars' custom hours saved before this are candidates (default: now; the
 *                                     calendar editor's New York fallback is fixed by the 2026-11-22 calendars sweep)
 *          --json                     print the full plan as JSON
 * Never touches: zones other than that exact label, sub-accounts set to a non-Indian zone, schedules someone kept on
 * New York in the app (timezone_confirmed), or saves after the cutoff. Every change is stamped timezone_repair so the
 * app tells the account what changed (with one click back) and --revert can undo it. Safe to re-run.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));

async function main() {
  const { db } = require("../src/lib/admin");
  const R = require("../src/calendar/timezoneRepair");
  const apply = Boolean(args.apply);
  if (args.revert) {
    const plan = await R.planReverts(db);
    for (const p of plan) console.log(`${p.action.padEnd(6)} ${p.collection}/${p.id} (sub-account ${p.sub_account_id})${p.why ? `: ${p.why}` : ""}`);
    const n = apply ? await R.applyReverts(db, plan) : plan.filter((p) => p.action === "revert").length;
    console.log(apply ? `Reverted ${n}.` : `\nDry run: ${n} would be reverted. Re-run with --revert --apply to undo them.`);
    return;
  }
  const cutoffs = {};
  if (args["schedules-before"]) cutoffs.CalendarSchedule = new Date(args["schedules-before"]).toISOString();
  if (args["calendars-before"]) cutoffs.BookingCalendar = new Date(args["calendars-before"]).toISOString();
  const plan = await R.planRepairs(db, { cutoffs });
  if (args.json) console.log(JSON.stringify(plan, null, 2));
  else for (const p of plan) console.log(`${p.action.padEnd(6)} ${p.collection}/${p.id} (sub-account ${p.sub_account_id})${p.signal ? ` [India by ${p.signal}]` : ""}${p.why ? `: ${p.why}` : ""}`);
  const todo = plan.filter((p) => p.action === "repair").length;
  console.log(`\n${plan.length} on the old New York default; ${todo} to repair, ${plan.length - todo} left as they are.`);
  if (!apply) {
    console.log("Dry run: nothing was written. Re-run with --apply to make these changes.");
    return;
  }
  console.log(`Repaired ${await R.applyRepairs(db, plan)}.`);
}

main().then(() => process.exit(0), (err) => {
  console.error("Repair failed:", err);
  process.exit(1);
});
