#!/usr/bin/env node
/**
 * One-off, idempotent backfill for the call-recording hardening (November 2026). NOT a deployed function: it talks
 * to the Firestore REST API with an OAuth access token, so it needs no service-account file.
 *
 *   cd functions
 *   FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node scripts/recordingsBackfill.js --project=nirantarcrm           # dry run
 *   FIRESTORE_TOKEN="$(gcloud auth print-access-token)" node scripts/recordingsBackfill.js --project=nirantarcrm --apply   # write
 *
 * What it does
 *  (a) Activity docs that are voicemails (type "voicemail", or a call Activity with status "voicemail") whose
 *      description contains a Twilio media URL: the URL is removed - the description becomes "Voicemail (14s)"
 *      (or "Voicemail" when no duration is in the text) - and, when the URL names the recording, the Activity gets
 *      last_recording_sid / has_recording / recording_kind:"voicemail" if it doesn't have them yet.
 *      --scan-all-activities also checks every other Activity description for a Twilio recording URL (slower).
 *  (b) CallRecording docs: phone_keys (last 10 digits of from_number / to_number) when missing.
 *      Only with --stamp-account-sid (opt-in) also twilio_account_sid when missing and derivable: the sub-account's
 *      own TwilioCredentials doc, else its agency's default ("agency_default:<agencyId>"), else the legacy platform
 *      default - the same order the functions use.
 *      Why it is off by default: the script can only stamp the account the sub-account uses NOW. A sub-account that
 *      switched Twilio accounts would get the wrong account on its older recordings, and the functions trust that
 *      field: playback and deletion would ask the wrong Twilio account, and its 404 would count as "verified gone",
 *      so deleting (by hand, by the retention sweep or by the sub-account purge) would remove the record while the
 *      audio stays in the old Twilio account. Left empty, those docs use the current credentials and a 404 is
 *      reported as "unverified". Use --stamp-account-sid only when no sub-account ever changed its Twilio account.
 *      (--skip-account-sid is still accepted and is now the default.)
 *
 * Options: --project=<id> (default: GCLOUD_PROJECT), --database=<id> (default "(default)"), --limit=<n> docs per pass,
 * --stamp-account-sid (see (b)), --scan-all-activities (see (a)), --apply (write; without it: dry run).
 * Every write uses the document's updateTime as a precondition, so a doc changed meanwhile is skipped (re-run).
 * Safe to run more than once: docs that are already right are left alone.
 */
const args = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...v] = a.replace(/^--/, "").split("=");
  return [k, v.length ? v.join("=") : true];
}));

const TOKEN = process.env.FIRESTORE_TOKEN;
const PROJECT = args.project || process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
const DATABASE = args.database || "(default)";
const APPLY = Boolean(args.apply);
const LIMIT = Number(args.limit) > 0 ? Number(args.limit) : Infinity;
const PAGE = 300;
const ROOT = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/${DATABASE}/documents`;

const TWILIO_URL_RE = /https?:\/\/[a-z0-9.-]*twilio\.com\//i;
// Outside voicemail Activities only a Twilio *recording* URL counts (never e.g. an MMS media link).
const TWILIO_RECORDING_URL_RE = /https?:\/\/[a-z0-9.-]*twilio\.com\/\S*\/Recordings\/RE[0-9a-fA-F]{32}/i;
const RECORDING_SID_RE = /\b(RE[0-9a-fA-F]{32})\b/;

// ---- REST helpers -------------------------------------------------------------------------------------------

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(`${method} ${url.split("?")[0]} -> ${res.status} ${json?.error?.status || ""} ${json?.error?.message || text.slice(0, 200)}`);
    err.status = res.status;
    err.reason = json?.error?.status;
    throw err;
  }
  return json;
}

function decode(v) {
  if (!v || typeof v !== "object") return undefined;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("booleanValue" in v) return v.booleanValue;
  if ("nullValue" in v) return null;
  if ("timestampValue" in v) return v.timestampValue;
  if ("referenceValue" in v) return v.referenceValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decode);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return undefined;
}
const decodeFields = (fields) => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, decode(v)]));

function encode(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) } };
}

const docId = (name) => name.split("/").pop();

/** All docs of a collection, page by page. */
async function* listDocs(collection) {
  let pageToken = "";
  let n = 0;
  do {
    const url = `${ROOT}/${collection}?pageSize=${PAGE}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    const page = await api("GET", url);
    for (const d of page?.documents || []) {
      if (n++ >= LIMIT) return;
      yield d;
    }
    pageToken = page?.nextPageToken || "";
  } while (pageToken);
}

/** Docs of `collection` where field == value, ordered by name, page by page. */
async function* queryEq(collection, field, value) {
  let last = null;
  let n = 0;
  for (;;) {
    const structuredQuery = {
      from: [{ collectionId: collection }],
      where: { fieldFilter: { field: { fieldPath: field }, op: "EQUAL", value: encode(value) } },
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      limit: PAGE,
    };
    if (last) structuredQuery.startAt = { values: [{ referenceValue: last }], before: false };
    const rows = await api("POST", `${ROOT}:runQuery`, { structuredQuery });
    const docs = (rows || []).map((r) => r.document).filter(Boolean);
    for (const d of docs) {
      if (n++ >= LIMIT) return;
      yield d;
    }
    if (docs.length < PAGE) return;
    last = docs[docs.length - 1].name;
  }
}

async function getDoc(path) {
  try {
    return await api("GET", `${ROOT}/${path}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

/** Merge-writes `patch` (top-level fields) if the doc hasn't changed since we read it. */
async function patchDoc(doc, patch) {
  const mask = Object.keys(patch).map((f) => `updateMask.fieldPaths=${encodeURIComponent(f)}`).join("&");
  const url = `https://firestore.googleapis.com/v1/${doc.name}?${mask}&currentDocument.updateTime=${encodeURIComponent(doc.updateTime)}`;
  await api("PATCH", url, { fields: Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, encode(v)])) });
}

// ---- (a) voicemail Activity descriptions ----------------------------------------------------------------------

function cleanVoicemailDescription(description, { recordingUrlOnly = false } = {}) {
  if (typeof description !== "string") return null;
  if (!(recordingUrlOnly ? TWILIO_RECORDING_URL_RE : TWILIO_URL_RE).test(description)) return null;
  const secs = /\((\d+)s\)/.exec(description);
  return secs ? `Voicemail (${secs[1]}s)` : "Voicemail";
}

function activityPatch(data) {
  const isVoicemail = data.type === "voicemail" || data.status === "voicemail";
  const description = cleanVoicemailDescription(data.description, { recordingUrlOnly: !isVoicemail });
  if (!description) return null;
  const patch = { description };
  const sid = RECORDING_SID_RE.exec(data.description || "");
  if (sid && !data.last_recording_sid) {
    patch.last_recording_sid = sid[1];
    patch.has_recording = true;
    if (!data.recording_kind) patch.recording_kind = "voicemail";
  }
  return patch;
}

// ---- (b) CallRecording phone_keys / twilio_account_sid ------------------------------------------------------

// Same as phoneKey() in src/lib/callRecording.js.
function phoneKey(value) {
  const s = String(value || "").trim();
  if (!s || /^(client|sip):/i.test(s)) return null;
  const digits = s.replace(/\D/g, "");
  return digits.length >= 7 ? digits.slice(-10) : null;
}
const phoneKeys = (...n) => Array.from(new Set(n.map(phoneKey).filter(Boolean)));

async function loadAccountSidResolver() {
  const bySub = new Map(); // sub_account_id -> [account_sid]
  const credMeta = new Map(); // sub_account_id -> cred data (agency defaults)
  for await (const d of listDocs("TwilioCredentials")) {
    const c = decodeFields(d.fields);
    if (!c.sub_account_id || !c.account_sid) continue;
    if (!bySub.has(c.sub_account_id)) bySub.set(c.sub_account_id, []);
    bySub.get(c.sub_account_id).push(String(c.account_sid).trim());
    credMeta.set(c.sub_account_id, c);
  }
  const agencyOf = new Map();
  const unique = (list) => (list && new Set(list).size === 1 ? list[0] : null);
  return async function accountSidFor(subAccountId) {
    if (!subAccountId) return null;
    if (bySub.has(subAccountId)) return unique(bySub.get(subAccountId));
    if (!agencyOf.has(subAccountId)) {
      const sub = await getDoc(`SubAccount/${encodeURIComponent(subAccountId)}`);
      agencyOf.set(subAccountId, sub ? decodeFields(sub.fields).agency_id || null : null);
    }
    const agencyId = agencyOf.get(subAccountId);
    if (agencyId && bySub.has(`agency_default:${agencyId}`)) return unique(bySub.get(`agency_default:${agencyId}`));
    const legacy = credMeta.get("agency_default");
    if (legacy && (!legacy.agency_id || legacy.agency_id === agencyId)) return unique(bySub.get("agency_default"));
    return null;
  };
}

// ---- main -----------------------------------------------------------------------------------------------------

async function main() {
  if (!TOKEN || !PROJECT) {
    console.error("Set FIRESTORE_TOKEN (e.g. $(gcloud auth print-access-token)) and pass --project=<id>.");
    process.exit(2);
  }
  const report = {
    mode: APPLY ? "apply" : "dry-run",
    project: PROJECT,
    activities: { scanned: 0, to_fix: 0, fixed: 0, skipped_changed: 0, errors: 0, samples: [] },
    recordings: { scanned: 0, to_fix: 0, fixed: 0, phone_keys_added: 0, account_sid_added: 0, account_sid_unknown: 0, skipped_changed: 0, errors: 0, samples: [] },
  };

  async function apply(section, doc, patch) {
    section.to_fix += 1;
    if (section.samples.length < 20) section.samples.push({ id: docId(doc.name), patch });
    if (!APPLY) return true;
    try {
      await patchDoc(doc, patch);
      section.fixed += 1;
      return true;
    } catch (err) {
      if (err.reason === "FAILED_PRECONDITION") section.skipped_changed += 1;
      else {
        section.errors += 1;
        console.error(`  ${docId(doc.name)}: ${err.message}`);
      }
      return false;
    }
  }

  // (a)
  const seen = new Set();
  const activitySources = [queryEq("Activity", "type", "voicemail"), queryEq("Activity", "status", "voicemail")];
  if (args["scan-all-activities"]) activitySources.push(listDocs("Activity"));
  for (const source of activitySources) {
    for await (const doc of source) {
      if (seen.has(doc.name)) continue;
      seen.add(doc.name);
      report.activities.scanned += 1;
      const data = decodeFields(doc.fields);
      const patch = activityPatch(data);
      if (patch) await apply(report.activities, doc, patch);
    }
  }

  // (b) twilio_account_sid only on request (see the header: stamping the CURRENT account can be wrong).
  const stampAccountSid = Boolean(args["stamp-account-sid"]) && !args["skip-account-sid"];
  report.recordings.account_sid = stampAccountSid ? "stamped when missing" : "not touched (pass --stamp-account-sid)";
  const accountSidFor = stampAccountSid ? await loadAccountSidResolver() : null;
  for await (const doc of listDocs("CallRecording")) {
    report.recordings.scanned += 1;
    const data = decodeFields(doc.fields);
    const patch = {};
    if (!Array.isArray(data.phone_keys)) {
      patch.phone_keys = phoneKeys(data.from_number, data.to_number);
    }
    if (accountSidFor && !data.twilio_account_sid) {
      const sid = await accountSidFor(data.sub_account_id);
      if (sid) patch.twilio_account_sid = sid;
      else report.recordings.account_sid_unknown += 1;
    }
    if (!Object.keys(patch).length) continue;
    if (await apply(report.recordings, doc, patch)) {
      if (patch.phone_keys) report.recordings.phone_keys_added += 1;
      if (patch.twilio_account_sid) report.recordings.account_sid_added += 1;
    }
  }

  console.log(JSON.stringify(report, null, 2));
  if (!APPLY) console.log("\nDry run: nothing was written. Re-run with --apply to make these changes.");
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Backfill failed:", err.message);
    process.exit(1);
  });
}

module.exports = { cleanVoicemailDescription, activityPatch, phoneKeys, decodeFields, encode };
