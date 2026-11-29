/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/automation/actions/contact.js (checkFieldValue / writableField / fieldLabel are used; run* need Firestore and are not called) on 2026-11-29.
 * Pure logic shared with the Firebase engine, so both decide triggers / conditions / waits identically.
 * Update by copying the file again; do not edit the logic here. */
/**
 * Contact actions: Update contact field (every standard field + custom fields, merge tags in the value), Assign to
 * user (one member, or round-robin across several with a cursor per step), Copy contact to another sub-account of the
 * agency, Update custom value, End workflow.
 * Every contact write carries the workflow stamp (H.workflowStamp) so other workflows react to it and loops stop.
 */
const { CONTACT_WRITABLE_FIELDS, CONTACT_STATUSES } = require("./types.cjs") /* VPS: was ./types */;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CUSTOM_FIELD_PATH = /^custom_fields\.[A-Za-z0-9_-]{1,128}$/;
const FIELD_LABELS = {
  first_name: "first name", last_name: "last name", email: "email", phone: "phone", date_of_birth: "date of birth",
  address: "address", city: "city", state: "state", postal_code: "postal code", country: "country", website: "website",
  timezone: "time zone", source: "lead source", status: "status", company: "company", job_title: "job title",
};

const fieldLabel = (field) => (String(field).startsWith("custom_fields.") ? `custom field ${String(field).slice(14)}` : FIELD_LABELS[field] || field);

function validTimeZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return Boolean(tz); } catch { return false; }
}

/** May a workflow write `field`? (standard whitelist or custom_fields.<id>) */
const writableField = (field) => CUSTOM_FIELD_PATH.test(String(field || "")) || CONTACT_WRITABLE_FIELDS.includes(String(field || ""));

/**
 * Check / normalise a value for a contact field: { value } or { error }. An empty value clears the field (except the
 * status, which must always be one of the statuses).
 */
function checkFieldValue(field, raw) {
  const value = String(raw ?? "").trim();
  if (field === "status") return CONTACT_STATUSES.includes(value) ? { value } : { error: `"${value}" is not a valid contact status.` };
  if (!value) return { value: "" };
  switch (field) {
    case "email": {
      const v = value.toLowerCase();
      return EMAIL_RE.test(v) ? { value: v } : { error: `"${value}" is not a valid email address.` };
    }
    case "phone":
      return /^\+?[\d\s().-]{7,25}$/.test(value) && value.replace(/\D/g, "").length >= 7 ? { value } : { error: `"${value}" is not a valid phone number.` };
    case "date_of_birth": {
      if (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))) return { value };
      const t = Date.parse(value);
      return Number.isFinite(t) ? { value: new Date(t).toISOString().slice(0, 10) } : { error: `"${value}" is not a date (use YYYY-MM-DD).` };
    }
    case "timezone":
      return validTimeZone(value) ? { value } : { error: `"${value}" is not a time zone (e.g. America/New_York).` };
    case "website":
      return /\s/.test(value) ? { error: `"${value}" is not a web address.` } : { value };
    default:
      return { value: value.slice(0, 2000) };
  }
}

function currentValue(contact, field) {
  return field.startsWith("custom_fields.") ? contact.custom_fields?.[field.slice(14)] : contact[field];
}

/** Write one field on the run's contact (stamped) and keep the in-memory copy in sync. */
async function writeContactField(run, H, field, value) {
  await H.db.collection("Contact").doc(run.contact.id).update({ [field]: value, ...H.workflowStamp(run) });
  setLocal(run.contact, field, value);
}

function setLocal(contact, field, value) {
  if (field.startsWith("custom_fields.")) contact.custom_fields = { ...(contact.custom_fields || {}), [field.slice(14)]: value };
  else contact[field] = value;
}

async function fieldUpdate(cfg, run, H) {
  const field = String(cfg.field || "");
  if (!writableField(field)) return { error: `Field "${field}" cannot be updated by a workflow.` };
  const raw = cfg.value === undefined || cfg.value === null ? "" : String(cfg.value);
  const rendered = raw.includes("{{") ? await H.renderFor(run, raw) : raw;
  const checked = checkFieldValue(field, rendered);
  if (checked.error) return checked;
  return { field, value: checked.value };
}

async function runUpdateField(cfg, run, H) {
  const out = await fieldUpdate(cfg, run, H);
  if (out.error) H.failStep(out.error);
  const { field, value } = out;
  if (String(currentValue(run.contact, field) ?? "") === value) return `"${field}" already set to "${value}".`;
  await writeContactField(run, H, field, value);
  return value ? `"${field}" set to "${value}".` : `"${field}" cleared.`;
}

async function previewUpdateField(cfg, run, H) {
  const out = await fieldUpdate(cfg, run, H);
  if (out.error) return { outcome: "would_fail", detail: out.error };
  if (String(currentValue(run.contact, out.field) ?? "") === out.value) return { outcome: "no_change", detail: `"${out.field}" is already "${out.value}".` };
  setLocal(run.contact, out.field, out.value);
  return { outcome: "would_run", detail: out.value ? `Would set "${out.field}" to "${out.value}".` : `Would clear "${out.field}".` };
}

// ---- Assign to user (one member or round-robin) --------------------------------------------

/** Round-robin cursor of one step: AutomationState/{automationId}_{stepId}.rr_next. */
const stateRef = (H, run, stepId) => H.db.collection("AutomationState").doc(`${run.automation.id}_${stepId}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 400));

/** The configured team members (uids) who are still active on the team, in the configured order (nulls for the rest). */
async function rotation(cfg, run, H) {
  const ids = Array.from(new Set((Array.isArray(cfg.users) ? cfg.users : []).map((u) => String(u || "").trim()).filter(Boolean)));
  const members = [];
  for (const id of ids) members.push(await H.activeTeamMember(id, run));
  return { ids, members };
}

/** Pick the next active member from the cursor. Returns { member, next }. */
function pickNext(members, cursor) {
  const n = members.length;
  const start = Number.isInteger(cursor) && cursor >= 0 ? cursor % n : 0;
  for (let k = 0; k < n; k++) {
    const i = (start + k) % n;
    if (members[i]) return { member: members[i], index: i, next: (i + 1) % n };
  }
  return { member: null, index: -1, next: start };
}

async function chooseAssignee(cfg, run, H, action, { readOnly = false } = {}) {
  if (cfg.mode !== "round_robin") {
    const value = String(cfg.user || "").trim();
    if (!value) return { error: "No team member selected." };
    const member = await H.activeTeamMember(value, run);
    return member ? { member } : { error: `"${value}" is not an active member of this sub-account's team - choose another team member.` };
  }
  const { ids, members } = await rotation(cfg, run, H);
  if (!ids.length) return { error: "Choose the team members to rotate between." };
  if (!members.some(Boolean)) return { error: "None of the team members in the rotation are active on this sub-account's team any more." };
  const ref = stateRef(H, run, action?.id || "assign");
  if (readOnly) {
    const snap = await ref.get();
    return { member: pickNext(members, snap.exists ? snap.data()?.rr_next : 0).member, rotation: true };
  }
  const picked = await H.db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() || {} : null;
    const out = pickNext(members, cur?.rr_next);
    const doc = { automation_id: run.automation.id, sub_account_id: run.automation.sub_account_id || null, step_id: action?.id || "assign", kind: "round_robin", rr_next: out.next, rr_size: members.length, updated_at: new Date().toISOString() };
    if (snap.exists) tx.update(ref, doc);
    else tx.set(ref, doc);
    return out;
  });
  return { member: picked.member, rotation: true };
}

async function runAssignUser(cfg, run, H, ctx, action) {
  if (cfg.only_unassigned && String(run.contact.assigned_to || "").trim()) {
    return "The contact already has an assigned user - left as is.";
  }
  const pick = await chooseAssignee(cfg, run, H, action);
  if (pick.error) H.failStep(pick.error);
  const { member } = pick;
  const name = H.memberName(member);
  if (String(run.contact.assigned_to || "") === member.id) return `Already assigned to ${name}.${pick.rotation ? " (round robin)" : ""}`;
  await H.db.collection("Contact").doc(run.contact.id).update({ assigned_to: member.id, ...H.workflowStamp(run) });
  run.contact.assigned_to = member.id;
  run.assignedAliases = H.assigneeAliases(member.id, member);
  return `Assigned to ${name}${pick.rotation ? " (round robin)" : ""}.`;
}

async function previewAssignUser(cfg, run, H, ctx, action) {
  if (cfg.only_unassigned && String(run.contact.assigned_to || "").trim()) return { outcome: "no_change", detail: "The contact already has an assigned user - it would be left as is." };
  const pick = await chooseAssignee(cfg, run, H, action, { readOnly: true });
  if (pick.error) return { outcome: "would_fail", detail: pick.error };
  run.contact.assigned_to = pick.member.id;
  run.assignedAliases = H.assigneeAliases(pick.member.id, pick.member);
  return { outcome: "would_run", detail: `Would assign the contact to ${H.memberName(pick.member)}${pick.rotation ? " (next in the round robin)" : ""}.` };
}

// ---- Copy contact to another sub-account -------------------------------------------------

const COPY_FIELDS = ["first_name", "last_name", "email", "phone", "company", "job_title", "address", "city", "state", "postal_code", "country", "website", "timezone", "date_of_birth", "source"];

/** Only workflows owned by the agency owner (or a platform admin) may write into another sub-account of the agency. */
async function copyTarget(cfg, run, H) {
  const { automation, subAccount } = run;
  const targetId = String(cfg.sub_account_id || "").trim();
  if (!targetId) return { error: "Choose the sub-account to copy the contact to." };
  if (targetId === automation.sub_account_id) return { error: "Choose another sub-account - the contact is already in this one." };
  const agencyId = subAccount?.agency_id || null;
  const owner = automation.owner_uid ? await H.loadDoc("Users", automation.owner_uid) : null;
  // Explicit "active" only: this writes into another sub-account, so the owner must be an approved member.
  const ownerOk = owner && owner.status === "active" && (H.isPlatformAdmin(owner) || (H.isAgencyOwner(owner) && agencyId && owner.agency_id === agencyId));
  if (!ownerOk) return { error: "Only workflows owned by the agency owner can copy contacts to another sub-account. Transfer the workflow to the agency owner (workflow settings → Owner)." };
  const target = await H.loadDoc("SubAccount", targetId);
  if (!target || !agencyId || target.agency_id !== agencyId) return { error: "The chosen sub-account is not part of this agency (it may have been deleted)." };
  return { target };
}

/** The target sub-account's contact with the same email (then phone), or null. */
async function findTwin(H, targetId, contact) {
  const email = String(contact.email || "").trim().toLowerCase();
  if (email) {
    const q = await H.db.collection("Contact").where("sub_account_id", "==", targetId).where("email", "==", email).limit(1).get();
    if (!q.empty) return { id: q.docs[0].id, ...q.docs[0].data() };
  }
  const phone = String(contact.phone || "").trim();
  if (phone) {
    const q = await H.db.collection("Contact").where("sub_account_id", "==", targetId).where("phone", "==", phone).limit(1).get();
    if (!q.empty) return { id: q.docs[0].id, ...q.docs[0].data() };
  }
  return null;
}

/** Custom field values re-keyed to the target sub-account's custom fields with the same name. */
async function mappedCustomFields(H, fromSub, toSub, values) {
  const entries = Object.entries(values || {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
  if (!entries.length) return {};
  const load = async (sub) => (await H.db.collection("CustomField").where("sub_account_id", "==", sub).get()).docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((f) => !f.object_type || String(f.object_type).toLowerCase() === "contact");
  const [from, to] = await Promise.all([load(fromSub), load(toSub)]);
  const nameOf = (f) => String(f.field_name || f.name || "").trim().toLowerCase();
  const out = {};
  for (const [id, v] of entries) {
    const src = from.find((f) => f.id === id);
    const dst = src && nameOf(src) ? to.find((f) => nameOf(f) === nameOf(src)) : null;
    if (dst) out[dst.id] = v;
  }
  return out;
}

async function runCopyContact(cfg, run, H) {
  const { automation, contact } = run;
  const t = await copyTarget(cfg, run, H);
  if (t.error) H.failStep(t.error);
  const { target } = t;
  const extraTags = String(cfg.add_tags || "").split(",").map((x) => x.trim()).filter(Boolean);
  const tags = H.engine.normalizeTags([...(cfg.copy_tags === false ? [] : contact.tags || []), ...extraTags]);
  const custom = cfg.copy_custom_fields === false ? {} : await mappedCustomFields(H, automation.sub_account_id, target.id, contact.custom_fields);
  const twin = await findTwin(H, target.id, contact);
  const stamp = H.workflowStamp(run, { copied_from_sub_account_id: automation.sub_account_id });
  const targetName = target.name || "the other sub-account";
  if (twin) {
    if (cfg.if_exists === "skip") return `"${targetName}" already has this contact - left as is.`;
    const patch = {};
    for (const k of COPY_FIELDS) if (contact[k] && !twin[k]) patch[k] = contact[k]; // fill blanks, never overwrite
    const merged = H.engine.normalizeTags([...(twin.tags || []), ...tags]);
    if (merged.length !== H.engine.normalizeTags(twin.tags).length) patch.tags = merged;
    for (const [id, v] of Object.entries(custom)) if (twin.custom_fields?.[id] === undefined || twin.custom_fields?.[id] === "") patch[`custom_fields.${id}`] = v;
    if (!Object.keys(patch).length) return `"${targetName}" already has this contact - nothing new to copy.`;
    await H.db.collection("Contact").doc(twin.id).update({ ...patch, ...stamp });
    return `Updated the matching contact in "${targetName}" (${Object.keys(patch).length} field${Object.keys(patch).length === 1 ? "" : "s"}).`;
  }
  const doc = {};
  for (const k of COPY_FIELDS) if (contact[k] !== undefined && contact[k] !== null && contact[k] !== "") doc[k] = contact[k];
  if (!doc.email && !doc.phone && !doc.first_name && !doc.last_name) H.failStep("The contact has no name, email or phone to copy.");
  const ref = await H.db.collection("Contact").add({
    ...doc, tags, custom_fields: custom, status: contact.status || "lead", source: contact.source || "Copied by workflow",
    sub_account_id: target.id, agency_id: target.agency_id || null, created_source: "workflow_copy",
    copied_from: { sub_account_id: automation.sub_account_id, contact_id: contact.id, automation_id: automation.id },
    created_date: new Date().toISOString(), ...stamp,
  });
  return `Copied to "${targetName}" (new contact ${ref.id}).`;
}

async function previewCopyContact(cfg, run, H) {
  const t = await copyTarget(cfg, run, H);
  if (t.error) return { outcome: "would_fail", detail: t.error };
  const twin = await findTwin(H, t.target.id, run.contact);
  const name = t.target.name || "the other sub-account";
  if (twin) return cfg.if_exists === "skip" ? { outcome: "no_change", detail: `"${name}" already has this contact - it would be left as is.` } : { outcome: "would_run", detail: `Would fill in the matching contact in "${name}".` };
  return { outcome: "would_run", detail: `Would copy the contact to "${name}".` };
}

// ---- Update custom value -----------------------------------------------------------------

async function customValueUpdate(cfg, run, H) {
  const cv = await H.loadDoc("CustomValue", cfg.custom_value_id);
  if (!cv || cv.sub_account_id !== run.automation.sub_account_id) return { error: "Custom value not found in this sub-account (it may have been deleted)." };
  const value = String(await H.renderFor(run, cfg.value ?? "")).slice(0, 5000);
  return { cv, value, name: cv.name || cv.key || cv.id };
}

async function runUpdateCustomValue(cfg, run, H) {
  const out = await customValueUpdate(cfg, run, H);
  if (out.error) H.failStep(out.error);
  if (String(out.cv.value ?? "") === out.value) return `Custom value "${out.name}" already "${out.value}".`;
  await H.db.collection("CustomValue").doc(out.cv.id).update({ value: out.value, updated_at: new Date().toISOString(), updated_by_automation_id: run.automation.id });
  if (run.mergeAccount) run.mergeAccount.customValues = undefined; // later steps see the new value
  return `Custom value "${out.name}" set to "${out.value}".`;
}

async function previewUpdateCustomValue(cfg, run, H) {
  const out = await customValueUpdate(cfg, run, H);
  if (out.error) return { outcome: "would_fail", detail: out.error };
  if (String(out.cv.value ?? "") === out.value) return { outcome: "no_change", detail: `Custom value "${out.name}" is already "${out.value}".` };
  return { outcome: "would_run", detail: `Would set custom value "${out.name}" to "${out.value}".` };
}

// ---- End workflow ----------------------------------------------------------------------

function runEndWorkflow(cfg, run) {
  run.endWorkflow = true;
  return "Workflow ended for this contact.";
}

const previewEndWorkflow = () => ({ outcome: "would_end", detail: "The workflow would end here for this contact." });

// ---- Create contact ---------------------------------------------------------------------

async function runCreateContact(cfg, run, H) {
  const accountId = run.automation.sub_account_id;
  const firstName = String(await H.renderFor(run, cfg.first_name ?? "")).trim();
  const lastName = String(await H.renderFor(run, cfg.last_name ?? "")).trim();
  const email = String(await H.renderFor(run, cfg.email ?? "")).trim().toLowerCase();
  const phone = String(await H.renderFor(run, cfg.phone ?? "")).trim();

  if (!firstName && !lastName && !email && !phone) {
    H.failStep("Provide at least a name, email or phone to create a contact.");
  }

  const tags = H.engine.normalizeTags(cfg.tags || []);
  const stamp = H.workflowStamp(run.automation.id);
  const ref = await H.db.collection("Contact").add({
    first_name: firstName,
    last_name: lastName,
    email: email || "",
    phone: phone || "",
    status: cfg.status || "lead",
    source: cfg.source || "Workflow Created",
    tags,
    sub_account_id: accountId,
    created_date: new Date().toISOString(),
    created_source: "workflow",
    ...stamp,
  });

  return `Created contact ${firstName || email || phone} (${ref.id}).`;
}

function previewCreateContact() {
  return { outcome: "would_run", detail: "Would create a new contact record." };
}

// ---- Find contact -----------------------------------------------------------------------

async function runFindContact(cfg, run, H) {
  const accountId = run.automation.sub_account_id;
  const email = String(await H.renderFor(run, cfg.email ?? "")).trim().toLowerCase();
  const phone = String(await H.renderFor(run, cfg.phone ?? "")).trim();

  if (!email && !phone) {
    H.failStep("Provide an email or phone to search for.");
  }

  let snap;
  if (email) {
    snap = await H.db.collection("Contact").where("sub_account_id", "==", accountId).where("email", "==", email).limit(1).get();
  } else {
    snap = await H.db.collection("Contact").where("sub_account_id", "==", accountId).where("phone", "==", phone).limit(1).get();
  }

  if (snap.empty) {
    return `No contact found for ${email || phone}.`;
  }
  const found = { id: snap.docs[0].id, ...snap.docs[0].data() };
  run.found_contact_id = found.id;
  return `Found contact ${found.first_name || ""} ${found.last_name || ""} (${found.id}).`;
}

function previewFindContact() {
  return { outcome: "would_run", detail: "Would lookup matching contact." };
}

// ---- Delete contact ---------------------------------------------------------------------

async function runDeleteContact(cfg, run, H) {
  const contact = run.contact;
  if (!contact?.id) H.failStep("No contact to delete.");
  await H.db.collection("Contact").doc(contact.id).delete();
  run.endWorkflow = true;
  return `Permanently deleted contact (${contact.id}).`;
}

function previewDeleteContact() {
  return { outcome: "would_end", detail: "Would permanently delete this contact and end workflow." };
}

module.exports = {
  writableField, checkFieldValue, fieldLabel, pickNext, setLocal, writeContactField,
  runUpdateField, previewUpdateField, runAssignUser, previewAssignUser, runCopyContact, previewCopyContact,
  runUpdateCustomValue, previewUpdateCustomValue, runEndWorkflow, previewEndWorkflow,
  runCreateContact, previewCreateContact, runFindContact, previewFindContact, runDeleteContact, previewDeleteContact,
};
