#!/usr/bin/env node
/**
 * One-off: load EVERY tenancy collection of a full Firestore export into PostgreSQL, so the VPS serves tenancy, users
 * and admin with nothing left behind in Firestore (branch firebase-zero-tenancy, docs/vps/AUTH_ADMIN.md).
 *
 *   Steps run (load.mjs, idempotent upserts by Firestore id, outbox suppressed):
 *     tenancy        Users, Agency, SubAccount, TenantLock, SystemSettings (platform settings + announcements)
 *     admin          Notification (bell), SubAccountInvitations (invites), AuditLog, CustomValue  (no roll-up rebuild)
 *     tenancyextras  AccessRequest, AccountSnapshot, BrandSettings, SaasPlan, SaasSubscription, SaasSignup, PushDevice,
 *                    System/bootstrap
 *
 * DRY RUN BY DEFAULT: reads and validates the export, prints the counts, writes nothing. --apply writes.
 * Refuses an export that lacks Users, Agency or SubAccount or has unfinished collections (pass --allow-partial to load
 * what is finished). Production needs --allow-production (connectChecked in lib/db.mjs).
 *
 *   node migration/firestore/export.mjs --collections Users,Agency,SubAccount,TenantLock,SystemSettings,System,Notification,SubAccountInvitations,AuditLog,CustomValue,AccessRequest,AccountSnapshot,BrandSettings,SaasPlan,SaasSubscription,SaasSignup,PushDevice --out <dir outside git>
 *   node migration/importer/tenancy-firebase-zero.mjs <dir>                                    (dry run)
 *   IMPORT_DATABASE_URL=<owner-role URL> node migration/importer/tenancy-firebase-zero.mjs <dir> --apply --allow-production [--report <file>]
 * Then on the VPS: pg_accounts = '{*}' (every sub-account served from PostgreSQL), see docs/vps/AUTH_ADMIN.md.
 */
import path from "node:path";
import { runLoad, writeReport } from "./load.mjs";
import { collectionState } from "./lib/ndjson.mjs";
import { TENANCY_ZERO_COLLECTIONS } from "./lib/tenancyExtras.mjs";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--") && !["--report", "--via", "--local-pg", "--expect-db"].includes(args[args.indexOf(a) - 1]));
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
if (!dir) {
  console.error("usage: node migration/importer/tenancy-firebase-zero.mjs <export dir> [--apply] [--allow-production] [--allow-partial] [--report <file>] [--via host:port] [--local-pg <dir>] [--expect-db <name>]");
  process.exit(2);
}

/** What the export holds for the tenancy collections: { present: [], missing: [], unfinished: [] }. */
function exportCoverage(exportDir, names = TENANCY_ZERO_COLLECTIONS) {
  const out = { present: [], missing: [], unfinished: [] };
  for (const n of names) {
    const st = collectionState(exportDir, n);
    if (!st.exists) out.missing.push(n);
    else if (!st.done) out.unfinished.push(n);
    else out.present.push(n);
  }
  return out;
}

const apply = flag("apply");
const cov = exportCoverage(path.resolve(dir));
console.log(`export: ${cov.present.length} tenancy collections finished; missing: ${cov.missing.join(", ") || "none"}; unfinished: ${cov.unfinished.join(", ") || "none"}`);
for (const must of ["Users", "Agency", "SubAccount"]) {
  if (!cov.present.includes(must)) { console.error(`refused: ${must} is missing or unfinished in the export (a partial tenancy load would lose people / accounts).`); process.exit(1); }
}
if (cov.unfinished.length && !flag("allow-partial")) { console.error("refused: unfinished collections (pass --allow-partial to load the finished ones only)."); process.exit(1); }

const opts = {
  export: dir, only: "tenancy,admin,tenancyextras", noRollups: true, dryRun: !apply, allowProduction: flag("allow-production"), allowPartial: flag("allow-partial"),
  ...(opt("via") ? { via: opt("via") } : {}), ...(opt("local-pg") ? { localPg: opt("local-pg") } : {}), ...(opt("expect-db") ? { expectDb: opt("expect-db") } : {}),
};
runLoad(opts, { log: (m) => console.log(m) })
  .then((report) => {
    const file = writeReport(report, opt("report"), dir);
    console.log(`\n${apply ? "LOADED" : "dry run (nothing written; add --apply)"}; report: ${file}`);
  })
  .catch((e) => { console.error(`failed: ${e.message}`); process.exitCode = 1; });
