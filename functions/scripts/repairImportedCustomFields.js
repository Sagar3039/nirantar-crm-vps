#!/usr/bin/env node
/**
 * Repairs contact custom field values written by CSV imports before the 2026-11-23 fix. NOT a deployed function.
 * Dry run by default: it lists what it would change (contact ids and field names only, never values).
 *
 *   cd functions
 *   gcloud auth application-default login
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairImportedCustomFields.js --account=<subAccountId>          # dry run
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairImportedCustomFields.js --account=<subAccountId> --apply  # write
 *   GOOGLE_CLOUD_PROJECT=nirantarcrm node scripts/repairImportedCustomFields.js                                    # every sub-account (dry run)
 *   options: --apply, --verbose (one line per contact), --date-order=mdy (short dates stored as typed are day first
 *            by default), --remove-moved (delete the old top-level key once its value is in the custom field),
 *            --remove-stray (delete Opportunity / Business keys the old import put on contacts)
 *
 * What the old imports did (src/components/contacts/ImportWizard.jsx before the fix, src/utils/csvHelper.js):
 *   - the wizard offered a fixed list of slugs and wrote them as TOP-LEVEL contact keys: contact custom fields like
 *     Industry, Notes, Experience, Company Size went to contact.industry / notes / experience / company_size, which the
 *     contact page doesn't show (it reads custom_fields[<CustomField id>]); Opportunity / Business fields (deal_value,
 *     close_date, business_website, ...) landed on contacts;
 *   - "Upload CSV Directly" kept unknown columns under their header (custom_fields["Lead Budget"]);
 *   - values kept as typed (dates "15/08/1988", "₹1,50,000", "Yes"), which date / number / checkbox inputs, smart-list
 *     filters and merge tags don't read.
 * Per contact (top-level keys only on contacts an import created or updated), this:
 *   1. types values already under a field id (date -> YYYY-MM-DD, number, Yes/No -> boolean, dropdown -> its option);
 *   2. moves values saved under a field's name / merge-tag key to its id (removing the name key; a different value
 *      already under the id is left alone and reported);
 *   3. copies old top-level keys into the matching Contact custom field when that field is empty (--remove-moved
 *      deletes the top-level key);
 *   4. writes date_of_birth as YYYY-MM-DD;
 *   5. reports (and with --remove-stray deletes) Opportunity / Business keys no contact screen reads.
 * Values that don't fit their field are reported and left as they are. Every write is stamped as a system write in
 * automation_meta (no automation_id), so no workflow's "Contact changed" trigger fires for it
 * (functions/src/automation/engine.js recordWriteSource). Safe to re-run: a repaired contact plans no changes.
 */
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const REPAIR_ID = "repair-import-custom-fields";

/** Non-standard keys the old wizard offered (its CONTACT_FIELDS list), written as top-level contact keys. */
const OLD_WIZARD_KEYS = [
  "business_website", "contact_type", "socials", "campaign", "lost_reason", "currency", "opportunity_notes",
  "company_linkedin_url", "industry", "other_url", "designation", "probability", "business_industry", "notes",
  "business_description", "business_postal_code", "stage", "employee_count", "deal_value", "annual_revenue",
  "business_country", "company_size", "created_by", "close_date", "experience",
];
/** Of those, keys some contact screen still reads (contacts table columns, conversation panel): never deleted. */
const READ_BY_APP = new Set(["contact_type", "industry", "annual_revenue", "company_size", "notes", "designation"]);

/** The browser helpers (pure ES modules in src/lib), shared with the import itself. */
async function loadHelpers() {
  const base = path.join(__dirname, "..", "..", "src", "lib");
  const V = await import(pathToFileURL(path.join(base, "customFieldValues.js")).href);
  const CI = await import(pathToFileURL(path.join(base, "contactImportModel.js")).href);
  return { V, CI };
}

const blank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const fromImport = (c) => c?.created_source === "import" || Boolean(c?.import_file) || Boolean(c?.last_import_file);

/**
 * The sub-account's contact custom fields an import can fill (contactImportModel: Contact object, not a copy of a
 * standard field), by id and by name (normalised name and merge-tag key; a name two fields share is left out).
 */
function buildFieldIndex(docs, H) {
  const fields = H.CI.contactImportCustomFields(docs || []);
  const byName = new Map();
  const clash = new Set();
  for (const cf of fields) {
    for (const n of new Set([H.V.normalizeFieldName(H.V.customFieldLabel(cf)), H.V.customFieldKeyName(cf)])) {
      if (!n) continue;
      if (byName.has(n) && byName.get(n).id !== cf.id) clash.add(n);
      else byName.set(n, cf);
    }
  }
  for (const n of clash) byName.delete(n);
  return { fields, byId: new Map(fields.map((f) => [f.id, f])), byName, allIds: new Set((docs || []).map((d) => d.id)) };
}

/**
 * What to change on one contact: { changes: [{ op: "set" | "delete", path: [segments], value?, why }], notes: [text] }.
 * Notes name fields and keys, never values.
 */
function planContactRepair(contact, index, H, { dateOrder = "dmy", removeMoved = false, removeStray = false } = {}) {
  const N = H.V.normalizeFieldName;
  const label = (f) => `"${H.V.customFieldLabel(f)}"`;
  const cf = contact?.custom_fields && typeof contact.custom_fields === "object" ? contact.custom_fields : {};
  const changes = [];
  const notes = [];
  const pending = {};
  const current = (id) => (id in pending ? pending[id] : cf[id]);
  const setCustom = (id, value, why) => { changes.push({ op: "set", path: ["custom_fields", id], value, why }); pending[id] = value; };
  const coerce = (field, v) => (typeof v === "string" ? H.V.coerceCustomFieldValue(field, v, { dateOrder }) : { value: v });

  // 1. Values under a field id, kept as typed.
  for (const [id, field] of index.byId) {
    const v = cf[id];
    if (blank(v) || typeof v !== "string") continue;
    const kind = H.V.customFieldKind(field);
    if (kind === "text" || kind === "textarea") continue;
    const res = coerce(field, v);
    if (res.error) notes.push(`${label(field)}: the value doesn't fit a ${kind} field - left as is`);
    else if (!res.empty && !same(res.value, v)) setCustom(id, res.value, `${label(field)} stored as a ${kind}`);
  }

  // 2. Values under a field's name / key instead of its id.
  for (const [key, v] of Object.entries(cf)) {
    if (index.byId.has(key) || index.allIds.has(key) || blank(v)) continue;
    const field = index.byName.get(N(key));
    if (!field) {
      notes.push(`custom_fields["${key}"] matches no contact custom field - left as is`);
      continue;
    }
    const res = coerce(field, v);
    if (res.error) {
      notes.push(`custom_fields["${key}"] -> ${label(field)}: the value doesn't fit its type - left as is`);
      continue;
    }
    const target = current(field.id);
    if (blank(target)) {
      setCustom(field.id, res.value, `${label(field)} moved from custom_fields["${key}"]`);
      changes.push({ op: "delete", path: ["custom_fields", key], why: `moved to ${label(field)}` });
    } else if (same(target, res.value)) {
      changes.push({ op: "delete", path: ["custom_fields", key], why: `same value as ${label(field)}` });
    } else {
      notes.push(`custom_fields["${key}"] and ${label(field)} hold different values - left as is`);
    }
  }

  if (fromImport(contact)) {
    // 3. Old wizard top-level keys -> the matching contact custom field.
    for (const key of OLD_WIZARD_KEYS) {
      if (!(key in (contact || {}))) continue;
      const v = contact[key];
      const field = index.byName.get(N(key));
      if (field) {
        if (blank(v)) {
          if (removeMoved && !READ_BY_APP.has(key)) changes.push({ op: "delete", path: [key], why: "empty key from the old import" });
          continue;
        }
        const res = coerce(field, String(v));
        if (res.error) {
          notes.push(`top-level "${key}" -> ${label(field)}: the value doesn't fit its type - left as is`);
          continue;
        }
        const target = current(field.id);
        if (blank(target)) setCustom(field.id, res.value, `${label(field)} copied from top-level "${key}"`);
        else if (!same(target, res.value)) {
          notes.push(`top-level "${key}" and ${label(field)} hold different values - the custom field is kept`);
          continue;
        }
        if (removeMoved && !READ_BY_APP.has(key)) changes.push({ op: "delete", path: [key], why: `now in ${label(field)}` });
      } else if (!READ_BY_APP.has(key)) {
        if (removeStray) changes.push({ op: "delete", path: [key], why: "Opportunity / Business field the old import put on the contact" });
        else notes.push(`stray top-level "${key}" (Opportunity / Business field) - --remove-stray deletes it`);
      } else if (!blank(v)) {
        notes.push(`top-level "${key}" has a value but there is no "${key}" contact custom field - left as is`);
      }
    }

    // 4. Date of birth as typed in the file.
    const dob = contact?.date_of_birth;
    if (typeof dob === "string" && dob.trim() && !/^\d{4}-\d{2}-\d{2}$/.test(dob.trim())) {
      const d = H.V.parseImportDate(dob, dateOrder);
      if (d.value) changes.push({ op: "set", path: ["date_of_birth"], value: d.value, why: "date of birth as YYYY-MM-DD" });
      else notes.push("date_of_birth isn't a date we can read - left as is");
    }
  }
  return { changes, notes };
}

/** One update per contact (field paths, so other custom values are never touched), stamped as a system write. */
async function applyContactRepair(ref, changes, { FieldPath, FieldValue }, now = new Date().toISOString()) {
  if (!changes.length) return false;
  const args = [];
  for (const c of changes) args.push(new FieldPath(...c.path), c.op === "delete" ? FieldValue.delete() : c.value);
  args.push("automation_meta", { last_run_id: `${REPAIR_ID}-${now}`, write_id: `${REPAIR_ID}-${ref.id}`, updated_at: now, source: REPAIR_ID });
  await ref.update(...args);
  return true;
}

async function contactsOf(db, accountId, pageSize = 500) {
  const { FieldPath } = require("firebase-admin/firestore");
  const out = [];
  let last = null;
  for (;;) {
    let q = db.collection("Contact").where("sub_account_id", "==", accountId).orderBy(FieldPath.documentId()).limit(pageSize);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    for (const d of snap.docs) out.push({ ref: d.ref, contact: { id: d.id, ...d.data() } });
    if (snap.docs.length < pageSize) return out;
    last = snap.docs[snap.docs.length - 1];
  }
}

async function main() {
  const args = Object.fromEntries(process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, "").split("=");
    return [k, v.length ? v.join("=") : true];
  }));
  const { db } = require("../src/lib/admin");
  const { FieldPath, FieldValue } = require("firebase-admin/firestore");
  const H = await loadHelpers();
  const apply = Boolean(args.apply);
  const opts = { dateOrder: args["date-order"] === "mdy" ? "mdy" : "dmy", removeMoved: Boolean(args["remove-moved"]), removeStray: Boolean(args["remove-stray"]) };
  const accounts = args.account ? [String(args.account)] : (await db.collection("SubAccount").select().get()).docs.map((d) => d.id);

  const total = { contacts: 0, changed: 0, writes: 0, notes: 0 };
  for (const accountId of accounts) {
    const docs = (await db.collection("CustomField").where("sub_account_id", "==", accountId).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
    const index = buildFieldIndex(docs, H);
    const rows = await contactsOf(db, accountId);
    let changed = 0;
    let notes = 0;
    for (const { ref, contact } of rows) {
      const plan = planContactRepair(contact, index, H, opts);
      notes += plan.notes.length;
      if (args.verbose && (plan.changes.length || plan.notes.length)) {
        console.log(`Contact/${contact.id}`);
        for (const c of plan.changes) console.log(`  ${c.op === "set" ? "set   " : "delete"} ${c.path.join(".")}  (${c.why})`);
        for (const n of plan.notes) console.log(`  note   ${n}`);
      }
      if (!plan.changes.length) continue;
      changed += 1;
      if (apply) {
        await applyContactRepair(ref, plan.changes, { FieldPath, FieldValue });
        total.writes += 1;
      }
    }
    total.contacts += rows.length;
    total.changed += changed;
    total.notes += notes;
    if (rows.length) console.log(`${accountId}: ${rows.length} contacts, ${index.fields.length} contact custom fields; ${changed} to repair${notes ? `, ${notes} notes` : ""}.`);
  }
  console.log(`\n${total.contacts} contacts checked; ${total.changed} need a repair${total.notes ? `; ${total.notes} notes (--verbose lists them)` : ""}.`);
  console.log(apply ? `Repaired ${total.writes}.` : "Dry run: nothing was written. Re-run with --apply to make these changes.");
}

if (require.main === module) {
  main().then(() => process.exit(0), (err) => {
    console.error("Repair failed:", err);
    process.exit(1);
  });
}

module.exports = { OLD_WIZARD_KEYS, READ_BY_APP, REPAIR_ID, loadHelpers, buildFieldIndex, planContactRepair, applyContactRepair };
