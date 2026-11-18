#!/usr/bin/env node
/**
 * READ-ONLY pre-deploy check: lists Users profiles that the stricter guard (lib/guard.js requireActiveUser) will
 * refuse although the old code let them in - profiles with no `status` (used to count as "active") and profiles
 * with no / an unknown `role`. Uses the Firestore REST API with GET requests only; it never writes.
 *
 *   FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node functions/scripts/usersStatusScan.js <projectId> [--json]
 *
 * Exit code: 0 when nothing needs attention, 1 when at least one profile would lose access, 2 on usage / API errors.
 */
const ACCEPTED_ROLES = new Set([
  "platform_admin", "agency_owner", "sub_account_admin", "sub_account_owner", "staff", "viewer",
  // legacy aliases still honoured by lib/guard.js
  "platformAdmin", "agency_admin", "admin", "owner", "subaccount_admin",
]);
const FIELDS = ["status", "role", "email", "agency_id", "display_name"];
const PAGE_SIZE = 300;

function usage(msg) {
  if (msg) console.error(msg);
  console.error('Usage: FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node functions/scripts/usersStatusScan.js <projectId> [--json]');
  process.exit(2);
}

/** Plain value of a Firestore REST field ({ stringValue } / { nullValue } / ...), "" when absent or null. */
function plain(field) {
  if (!field || "nullValue" in field) return "";
  if ("stringValue" in field) return field.stringValue;
  if ("booleanValue" in field) return String(field.booleanValue);
  if ("integerValue" in field) return String(field.integerValue);
  return JSON.stringify(field);
}

async function* listUsers(projectId, token) {
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/Users`;
  let pageToken = "";
  do {
    const params = new URLSearchParams({ pageSize: String(PAGE_SIZE), showMissing: "false" });
    for (const f of FIELDS) params.append("mask.fieldPaths", f);
    if (pageToken) params.set("pageToken", pageToken);
    const res = await fetch(`${base}?${params}`, { method: "GET", headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Firestore REST ${res.status}: ${body.slice(0, 500)}`);
    }
    const page = await res.json();
    for (const doc of page.documents || []) yield doc;
    pageToken = page.nextPageToken || "";
  } while (pageToken);
}

async function main() {
  const args = process.argv.slice(2);
  const projectId = args.find((a) => !a.startsWith("--"));
  const asJson = args.includes("--json");
  const token = String(process.env.FIRESTORE_TOKEN || "").trim();
  if (!projectId) usage("Missing <projectId>.");
  if (!token) usage("Missing FIRESTORE_TOKEN (an OAuth access token, e.g. from `gcloud auth print-access-token`).");

  const flagged = [];
  const byStatus = {};
  let total = 0;
  for await (const doc of listUsers(projectId, token)) {
    total += 1;
    const id = doc.name.split("/").pop();
    const f = doc.fields || {};
    const row = Object.fromEntries(FIELDS.map((k) => [k, plain(f[k])]));
    byStatus[row.status || "(missing)"] = (byStatus[row.status || "(missing)"] || 0) + 1;
    const problems = [];
    if (!row.status) problems.push("missing status");
    if (!row.role) problems.push("missing role");
    else if (!ACCEPTED_ROLES.has(row.role)) problems.push(`unknown role "${row.role}"`);
    if (id.startsWith("chat_")) problems.push("chat visitor uid");
    if (problems.length) flagged.push({ id, ...row, problems });
  }

  // Who actually loses access: before, a missing status counted as "active".
  const losesAccess = flagged.filter((r) => (r.status === "" || r.status === "active"));
  if (asJson) {
    console.log(JSON.stringify({ projectId, total, byStatus, flagged, losesAccessCount: losesAccess.length }, null, 2));
  } else {
    console.log(`Project ${projectId}: ${total} Users profiles scanned.`);
    console.log("By status:", Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(", ") || "(none)");
    if (!flagged.length) {
      console.log("No profile is missing status or role. Nothing to fix before deploying.");
    } else {
      console.log(`\n${flagged.length} profile(s) missing status / role (${losesAccess.length} would lose access after the deploy):`);
      for (const r of flagged) {
        const lose = r.status === "" || r.status === "active" ? "LOSES ACCESS" : "already blocked";
        console.log(`- ${r.id}  email=${r.email || "-"}  role=${r.role || "-"}  status=${r.status || "-"}  agency=${r.agency_id || "-"}  [${r.problems.join("; ")}]  ${lose}`);
      }
    }
  }
  process.exit(losesAccess.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(2);
});
