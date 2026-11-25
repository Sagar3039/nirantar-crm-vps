#!/usr/bin/env node
/**
 * Lists custom fields, custom values and custom field folders that already duplicate each other, per sub-account.
 * Read-only: it changes nothing (there is no --apply). NOT a deployed function.
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/reportDuplicateCustomFields.js                          # everything
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/reportDuplicateCustomFields.js --account=<subAccountId> # one
 *   options: --json (machine-readable)
 *
 * What counts as a duplicate is lib/customFieldNames.js, the same rules the app applies to new ones: fields of one object
 * with the same name or key, values with the same name or key, folders of one object with the same name. Contact fields
 * that copy a standard field (the seeded "Email", "First Name", ...) are not duplicates and are not listed.
 * Duplicates found here keep working. To tidy one up: move its data to the field you keep, then delete it in
 * Settings > Custom Fields / Custom Values (or rename it).
 */
const N = require("../src/lib/customFieldNames");

const KINDS = [
  { kind: "field", coll: "CustomField", label: "Custom fields", nameOf: N.fieldName, keyOf: (d) => d.unique_key || d.field_key || "" },
  { kind: "value", coll: "CustomValue", label: "Custom values", nameOf: N.valueName, keyOf: (d) => d.unique_key || d.key || "" },
  { kind: "folder", coll: "Folder", label: "Custom field folders", nameOf: (d) => d.name || "", keyOf: () => "" },
];

/** Duplicates of one collection: Map(sub-account id -> [[{ id, name, key, object, folder, created }]]). */
function duplicatesByAccount(docs, { kind, nameOf, keyOf }) {
  const byAccount = new Map();
  for (const d of docs) {
    const acc = d.sub_account_id || "(no sub-account)";
    if (!byAccount.has(acc)) byAccount.set(acc, []);
    byAccount.get(acc).push(d);
  }
  const out = new Map();
  for (const [acc, list] of byAccount) {
    const groups = N.duplicateGroups(list, kind);
    if (!groups.length) continue;
    out.set(acc, groups.map((g) => g.map((d) => ({
      id: d.id,
      name: nameOf(d),
      key: keyOf(d),
      object: kind === "value" ? null : N.objectOf(d),
      folder: d.folder || null,
      created: typeof (d.created_date || d.created_at) === "string" ? d.created_date || d.created_at : null,
    }))));
  }
  return out;
}

async function buildReport(db, { account = null } = {}) {
  const accounts = new Map(); // id -> { id, name, field: [], value: [], folder: [] }
  const totals = { field: 0, value: 0, folder: 0 };
  for (const K of KINDS) {
    const ref = db.collection(K.coll);
    const snap = await (account ? ref.where("sub_account_id", "==", account) : ref).get();
    const found = duplicatesByAccount(snap.docs.map((d) => ({ ...d.data(), id: d.id })), K);
    for (const [acc, groups] of found) {
      if (!accounts.has(acc)) accounts.set(acc, { id: acc, name: "", field: [], value: [], folder: [] });
      accounts.get(acc)[K.kind] = groups;
      totals[K.kind] += groups.length;
    }
  }
  for (const acc of accounts.values()) {
    const snap = acc.id.startsWith("(") ? null : await db.collection("SubAccount").doc(acc.id).get();
    acc.name = snap && snap.exists ? snap.data().name || "" : "";
  }
  return { totals, accounts: [...accounts.values()].sort((a, b) => a.id.localeCompare(b.id)) };
}

/** The report as text lines. */
function reportLines({ totals, accounts }) {
  const lines = [];
  for (const acc of accounts) {
    lines.push(`${acc.name || "(unnamed)"}  [${acc.id}]`);
    for (const K of KINDS) {
      if (!acc[K.kind].length) continue;
      lines.push(`  ${K.label}:`);
      for (const group of acc[K.kind]) {
        lines.push(`    ${group.length} x ${group[0].object ? `${group[0].object} ` : ""}“${group[0].name}”`);
        for (const d of group) {
          lines.push(`      ${d.id}  “${d.name}”${d.key ? `  ${d.key}` : ""}${d.folder ? `  folder: ${d.folder}` : ""}${d.created ? `  created: ${d.created}` : ""}`);
        }
      }
    }
    lines.push("");
  }
  lines.push(`Duplicates: ${totals.field} custom field name(s), ${totals.value} custom value name(s), ${totals.folder} folder name(s) in ${accounts.length} sub-account(s). Nothing was changed.`);
  return lines;
}

async function main(argv = process.argv.slice(2)) {
  const account = (argv.find((a) => a.startsWith("--account=")) || "").slice("--account=".length) || null;
  const { db } = require("../src/lib/admin");
  const report = await buildReport(db, { account });
  console.log(argv.includes("--json") ? JSON.stringify(report, null, 2) : reportLines(report).join("\n"));
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { buildReport, reportLines, duplicatesByAccount };
