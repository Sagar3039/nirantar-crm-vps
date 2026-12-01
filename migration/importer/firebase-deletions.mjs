#!/usr/bin/env node
/**
 * Deletions that happened on Firebase while tenancy is still served there (server/src/billing/accountDeletion.js
 * reconcileFirebaseDeletions): sub-accounts, agencies and logins that are in PostgreSQL but no longer in a complete,
 * fresh Firebase export. Dry run by default (lists them). With --apply:
 *   sub-account -> scheduled for deletion on the VPS with the 24 h undo window (the daily deletion sweep purges it
 *                  afterwards when BILLING_PURGE=on; a tenancy reload that still has it restores it)
 *   agency      -> an agency deletion request with the full 14-day window
 *   login       -> leaves support / the suggestions board (requests deleted, posts anonymous) and its VPS profile goes
 * Nothing is purged by this script itself. Refused when the export looks partial (fewer than half the VPS rows).
 *
 *   node migration/importer/firebase-deletions.mjs <export dir> [--apply] [--allow-production] [--via host:port]
 * The export dir needs SubAccount, Agency and Users (finished): node migration/firestore/export.mjs --collections
 * SubAccount,Agency,Users --out <dir>. Database: IMPORT_DATABASE_URL (as the importer), or --local-pg <dir>.
 */
import { readCollection, collectionState } from "./lib/ndjson.mjs";
import { openTarget, pg } from "./lib/db.mjs";
import { reconcileFirebaseDeletions } from "../../server/src/billing/accountDeletion.js";
import { filesConfig } from "../../server/src/files/store.js";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
if (!dir) {
  console.error("usage: node migration/importer/firebase-deletions.mjs <export dir> [--apply] [--allow-production] [--via host:port] [--local-pg <dir>]");
  process.exit(2);
}

async function ids(collection) {
  const st = collectionState(dir, collection);
  if (!st.exists || !st.done) throw new Error(`${collection} is missing or not finished in ${dir}; export it completely first.`);
  const out = new Set();
  for await (const rec of readCollection(dir, collection)) if (rec && !rec._bad && typeof rec.id === "string") out.add(rec.id);
  return out;
}

const target = await openTarget({ localPg: opt("local-pg"), via: opt("via") });
const pool = new pg.Pool({ connectionString: target.url, max: 2, application_name: "nirantar-firebase-deletions" });
try {
  const db = (await pool.query("SELECT current_database() AS d")).rows[0].d;
  if (db === "nirantar" && !flag("allow-production")) throw new Error('Refusing to touch the production database "nirantar" without --allow-production (owner decision).');
  const out = await reconcileFirebaseDeletions(pool, {
    subAccountIds: await ids("SubAccount"), agencyIds: await ids("Agency"), userIds: await ids("Users"),
    apply: flag("apply"), files: process.env.FILES_DIR ? filesConfig(process.env) : null, log: (m) => console.warn(m),
  });
  console.log(JSON.stringify({ database: db, ...out }, null, 2));
  if (out.refused) process.exitCode = 1;
} finally {
  await pool.end();
  await target.stop?.();
}
