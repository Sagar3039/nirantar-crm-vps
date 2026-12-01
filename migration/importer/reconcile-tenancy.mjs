#!/usr/bin/env node
/**
 * One-off reconciliation of tenancy between Firebase and the VPS for the sub-accounts that run on the VPS
 * (docs/vps/FIRESTORE_LEFTOVERS.md, "SubAccount settings"). DRY RUN BY DEFAULT: it only reads.
 *
 * Since branch fix-subaccount-settings the app writes a VPS sub-account's SubAccount document to the VPS first and then
 * mirrors it to Firestore (src/lib/tenancyWrites.js); profile and agency edits are mirrored the same way. Edits made
 * before that (they reached the VPS only through a tenancy reload), and mirrors that failed, leave the two copies
 * different. This lists every difference, field by field, for
 *
 *   SubAccount   the live VPS sub-accounts (backend_config.pg_accounts, or --sub-account a,b)
 *   Agency       their agencies
 *   Users        the people of those sub-accounts (assigned, invited, owner) and of their agencies
 *
 * Firestore side: a READ-ONLY export folder (node migration/firestore/export.mjs --collections SubAccount,Users,Agency
 * --out <dir>; DECISIONS.md #8: no service account, nothing reads Firestore live). VPS side: PostgreSQL.
 *
 * Usage:
 *   RECONCILE_DATABASE_URL=postgres://... node migration/importer/reconcile-tenancy.mjs <export-dir> [options]
 *     --sub-account a,b      only these (default: backend_config pg_accounts)
 *     --only SubAccount,Users,Agency
 *     --json <file>          also write the full report as JSON (outside any git repo: it holds customer data)
 *     --allow-production     needed when the database is "nirantar" (production), also for a dry run
 *     --apply                copy the Firestore value onto the VPS for documents whose Firestore copy is NEWER
 *                            (updated_at); documents where the VPS is newer are only listed (re-save them in the app
 *                            so the mirror runs, or fix Firestore by hand). Runs in one transaction.
 *     --prefer firestore     with --apply: copy every differing document from Firestore, newer or not
 *
 * Exit code: 0 = no differences (or applied), 1 = differences listed (dry run), 2 = usage / connection error.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { readCollection } from "./lib/ndjson.mjs";
import { connectChecked, assertOutsideGit } from "./lib/db.mjs";
import { cleanValue } from "./lib/map.mjs";
import * as tenancy from "../../server/src/repo/tenancy.js";
import { diffDocs, newerSide } from "../../src/lib/tenancyWritesModel.js";

const argv = process.argv.slice(2);
const flag = (k) => argv.includes(`--${k}`);
const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null; };
const list = (v) => (v ? String(v).split(",").map((s) => s.trim()).filter(Boolean) : []);

const dir = argv[0] && !argv[0].startsWith("--") ? path.resolve(argv[0]) : null;
if (!dir) { console.error("usage: reconcile-tenancy.mjs <export-dir> [--sub-account a,b] [--only SubAccount,Users,Agency] [--json file] [--apply [--prefer firestore]] [--allow-production]"); process.exit(2); }
const url = process.env.RECONCILE_DATABASE_URL || process.env.IMPORT_DATABASE_URL;
if (!url) { console.error("Set RECONCILE_DATABASE_URL (or IMPORT_DATABASE_URL) to the VPS database."); process.exit(2); }
const APPLY = flag("apply");
const PREFER_FS = opt("prefer") === "firestore";
const ONLY = new Set(list(opt("only")).length ? list(opt("only")) : ["SubAccount", "Users", "Agency"]);
const jsonOut = opt("json");
if (jsonOut) assertOutsideGit(path.dirname(path.resolve(jsonOut)));

/** Short display of a value (the console report; the JSON file keeps the whole value). */
const show = (v) => { const s = v === undefined ? "(absent)" : JSON.stringify(v); return s.length > 120 ? `${s.slice(0, 117)}...` : s; };

async function readExport(key, wanted) {
  const out = new Map();
  for await (const r of readCollection(dir, key)) {
    if (r._bad || !r.id || !r.data) continue;
    if (wanted && !wanted(r.id, r.data)) continue;
    out.set(r.id, cleanValue(r.data));
  }
  return out;
}

async function main() {
  const { client, database } = await connectChecked(url, { allowProduction: flag("allow-production"), needTables: ["sub_accounts", "users", "agencies"] });
  const report = { database, at: new Date().toISOString(), apply: APPLY, docs: [] };
  try {
    await client.query(APPLY ? "BEGIN" : "BEGIN READ ONLY");
    let accounts = list(opt("sub-account"));
    if (!accounts.length) {
      const r = await client.query("SELECT pg_accounts FROM backend_config WHERE id = 'default'");
      accounts = (r.rows[0]?.pg_accounts || []).filter((x) => x !== "*");
      if ((r.rows[0]?.pg_accounts || []).includes("*")) accounts = (await client.query("SELECT id FROM sub_accounts ORDER BY id")).rows.map((x) => x.id);
    }
    if (!accounts.length) { console.log("No VPS sub-accounts (backend_config.pg_accounts is empty); nothing to compare."); await client.query("ROLLBACK"); return 0; }
    const accSet = new Set(accounts);
    console.log(`${database}: ${accounts.length} VPS sub-account(s): ${accounts.join(", ")}${APPLY ? "  [APPLY]" : "  [dry run]"}`);

    // Firestore side
    const fsSubs = await readExport("SubAccount", (id) => accSet.has(id));
    const agencyIds = new Set();
    const vpsSubs = new Map();
    for (const id of accounts) {
      const v = await tenancy.getSubAccountDoc(client, id);
      if (v) vpsSubs.set(id, v);
      for (const a of [v?.agency_id, fsSubs.get(id)?.agency_id]) if (a) agencyIds.add(a);
    }
    const peopleOf = (u) => (u?.agency_id && agencyIds.has(u.agency_id))
      || (Array.isArray(u?.assigned_subaccounts) && u.assigned_subaccounts.some((x) => accSet.has(x)))
      || Object.keys(u?.subaccount_access || {}).some((x) => accSet.has(x));
    const fsAgencies = ONLY.has("Agency") ? await readExport("Agency", (id) => agencyIds.has(id)) : new Map();
    const fsUsers = ONLY.has("Users") ? await readExport("Users", (_id, d) => peopleOf(d)) : new Map();

    // VPS side of agencies and people
    const vpsAgencies = new Map();
    for (const id of agencyIds) { const a = await tenancy.getAgencyDoc(client, id); if (a) vpsAgencies.set(id, a); }
    const vpsUsers = new Map();
    if (ONLY.has("Users")) {
      const { rows } = await client.query(
        `SELECT DISTINCT u.id FROM users u LEFT JOIN user_subaccount_access s ON s.user_id = u.id
          WHERE u.agency_id = ANY($1::text[]) OR u.assigned_subaccounts && $2::text[] OR s.sub_account_id = ANY($2::text[])`,
        [[...agencyIds], accounts],
      );
      for (const r of rows) vpsUsers.set(r.id, await tenancy.getUserDoc(client, r.id));
    }

    const kinds = [
      ["SubAccount", fsSubs, vpsSubs, tenancy.upsertSubAccountDoc],
      ["Agency", fsAgencies, vpsAgencies, tenancy.upsertAgencyDoc],
      ["Users", fsUsers, vpsUsers, tenancy.upsertUserDoc],
    ].filter(([k]) => ONLY.has(k));
    let differing = 0;
    let applied = 0;
    for (const [kind, fsMap, vpsMap, upsert] of kinds) {
      const ids = [...new Set([...fsMap.keys(), ...vpsMap.keys()])].sort();
      let same = 0;
      for (const id of ids) {
        const f = fsMap.get(id);
        const v = vpsMap.get(id);
        if (!f || !v) {
          differing++;
          report.docs.push({ kind, id, missing: f ? "vps" : "firestore" });
          console.log(`\n${kind}/${id}: only in ${f ? "Firestore" : "the VPS"}${f ? " (a tenancy reload adds it)" : " (Firestore export older than the VPS, or deleted in Firebase)"}`);
          continue;
        }
        const diffs = diffDocs(f, v);
        if (!diffs.length) { same++; continue; }
        differing++;
        const newer = newerSide(f, v);
        const entry = { kind, id, newer, firestore_updated_at: f.updated_at ?? null, vps_updated_at: v.updated_at ?? null, diffs };
        report.docs.push(entry);
        console.log(`\n${kind}/${id}  newer: ${newer}  (Firestore updated_at ${f.updated_at ?? "-"}, VPS ${v.updated_at ?? "-"})`);
        for (const d of diffs) console.log(`  ${d.field.padEnd(32)} firestore=${show(d.firestore)}  vps=${show(d.vps)}`);
        if (APPLY && (PREFER_FS || newer === "firestore")) {
          const next = { ...v };
          for (const d of diffs) {
            if (d.firestore === null && !(d.field in f)) delete next[d.field];
            else next[d.field] = f[d.field];
          }
          const { id: _id, ...doc } = next;
          await upsert(client, id, doc);
          entry.applied = true;
          applied++;
          console.log("  -> VPS updated from Firestore");
        } else if (APPLY) {
          console.log("  -> kept (the VPS copy is newer or the age is unknown; re-save it in the app, or --prefer firestore)");
        }
      }
      console.log(`\n${kind}: ${ids.length} compared, ${same} identical, ${ids.length - same} different`);
    }
    if (APPLY) await client.query("COMMIT");
    else await client.query("ROLLBACK");
    report.differing = differing;
    report.applied = applied;
    if (jsonOut) { writeFileSync(jsonOut, JSON.stringify(report, null, 2)); console.log(`\nreport written to ${jsonOut}`); }
    console.log(APPLY ? `\n${applied} document(s) updated on the VPS.` : `\n${differing} document(s) differ. Dry run: nothing written.`);
    return !APPLY && differing ? 1 : 0;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().then((code) => { process.exitCode = code; }).catch((err) => { console.error(err.message || err); process.exitCode = 2; });
