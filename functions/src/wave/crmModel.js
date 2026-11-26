/**
 * Pure / db-injected logic behind the "crm" wave callables (functions/src/wave/crm.js).
 * Kept separate so it can be unit-tested with an in-memory Firestore and so index.js does not
 * try to deploy the helpers (only crm.js is loaded by the wave loop).
 */

const dealModel = require("../lib/dealModel");

const VALID_STATUSES = ["open", "won", "lost", "abandoned"];

/** Collections whose `contact_id` is re-pointed to the surviving contact when contacts are merged. */
const MERGE_REPOINT_COLLECTIONS = ["Activity", "Deal", "Opportunity", "Appointment", "Task", "Document", "PayInvoice", "PayTransaction"];

/** Contact fields offered in the merge field picker (custom fields are handled separately). */
const MERGE_FIELDS = [
  "first_name", "last_name", "email", "phone", "company", "job_title", "status", "source",
  "address", "city", "state", "postal_code", "country", "website", "date_of_birth", "timezone", "assigned_to",
  // Channel identities: keep website chat / Facebook / Instagram reachable after a merge.
  "chat_session_id", "facebook_psid", "facebook_page_id", "instagram_igsid", "instagram_account_id", "instagram_username",
];

const MAX_MERGE_DUPLICATES = 10;
const BATCH_LIMIT = 400;

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

const isEmpty = (v) => v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);
const nowIso = () => new Date().toISOString();

/** A doc belongs to the sub-account when either tenant key matches (Pay* docs use account_id). */
function belongsTo(data, accountId) {
  return Boolean(data) && (data.sub_account_id === accountId || data.account_id === accountId);
}

// ---------------------------------------------------------------------------------------------
// Legacy Opportunity -> Deal
// ---------------------------------------------------------------------------------------------

/**
 * Maps a legacy `Opportunity` doc onto the `Deal` shape the board, dashboards and the automation
 * trigger use: name -> title, stage_name -> stage, pipeline_name -> pipeline_id, monetary_value -> value.
 * `currency` is the sub-account's (dealModel.currencyFor); a doc without its own currency gets it (it used to get
 * "USD", so migrated deals of Indian accounts showed "$"). No probability of its own stays null, meaning "the stage's"
 * (it used to become a flat 50% for open deals, which skewed the weighted forecast), and the stage id is linked.
 */
function legacyOpportunityToDeal(opp, { pipelines = [], agencyId = null, now = nowIso(), currency = null } = {}) {
  const o = opp || {};
  const byId = pipelines.find((p) => p.id && p.id === o.pipeline_id);
  const byName = !byId && o.pipeline_name
    ? pipelines.find((p) => String(p.name || "").trim().toLowerCase() === String(o.pipeline_name).trim().toLowerCase())
    : null;
  const fallback = pipelines.find((p) => p.is_default) || pipelines[0] || null;
  const pipeline = byId || byName || fallback;
  const stageNames = (pipeline?.stages || []).map((s) => (typeof s === "string" ? s : s?.name)).filter(Boolean);
  const rawStage = o.stage || o.stage_name || "";
  const stage = rawStage || stageNames[0] || "";
  const rawValue = o.value !== undefined && o.value !== null && o.value !== "" ? o.value : o.monetary_value;
  const value = Number(rawValue);
  const status = VALID_STATUSES.includes(String(o.status || "").toLowerCase()) ? String(o.status).toLowerCase() : "open";
  const stageDoc = dealModel.findStage({ stage_id: o.stage_id || null, stage }, (pipeline?.stages || []).filter((s) => s && typeof s === "object"));

  const deal = {
    title: String(o.title || o.name || "Untitled opportunity").slice(0, 300),
    stage: stageDoc?.name || stage,
    stage_id: stageDoc?.id || null,
    pipeline_id: pipeline?.id || o.pipeline_id || "",
    value: Number.isFinite(value) ? value : 0,
    currency: o.currency || currency || dealModel.currencyFor(null),
    status,
    probability: typeof o.probability === "number" && Number.isFinite(o.probability) ? o.probability : null,
    close_date: o.close_date || o.expected_close_date || null,
    source: o.source || null,
    tags: Array.isArray(o.tags) ? o.tags : [],
    notes: o.notes || "",
    contact_id: o.contact_id || null,
    contact_name: o.contact_name || null,
    contact_email: o.contact_email || null,
    contact_phone: o.contact_phone || null,
    contact_company: o.contact_company || o.business_name || null,
    owner_id: o.owner_id || null,
    owner_name: o.owner_name || null,
    follower_ids: Array.isArray(o.follower_ids) ? o.follower_ids : [],
    lost_reason: o.lost_reason || null,
    sub_account_id: o.sub_account_id,
    agency_id: o.agency_id || agencyId || null,
    created_at: o.created_at || o.created_date || now,
    updated_at: now,
    migrated_from: "Opportunity",
  };
  return deal;
}

/** Small write helper: real Firestore batches when available, sequential writes otherwise (tests). */
function makeWriter(db) {
  if (typeof db.batch === "function") {
    let batch = db.batch();
    let ops = 0;
    const flushIfFull = async () => {
      if (ops >= BATCH_LIMIT) { await batch.commit(); batch = db.batch(); ops = 0; }
    };
    return {
      async set(ref, data) { batch.set(ref, data); ops++; await flushIfFull(); },
      async update(ref, data) { batch.update(ref, data); ops++; await flushIfFull(); },
      async delete(ref) { batch.delete(ref); ops++; await flushIfFull(); },
      async commit() { if (ops) await batch.commit(); ops = 0; },
    };
  }
  return {
    set: (ref, data) => ref.set(data),
    update: (ref, data) => ref.update(data),
    delete: (ref) => ref.delete(),
    async commit() {},
  };
}

const docsOf = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

/**
 * Copies every legacy Opportunity of the sub-account into Deal (same document id, so links keep
 * working) and deletes the original. Opportunity docs that only mirror an existing Deal (same id)
 * are just deleted.
 */
async function runMigrateOpportunities(db, { accountId, agencyId = null, currency = null }) {
  const legacy = docsOf(await db.collection("Opportunity").where("sub_account_id", "==", accountId).get());
  if (!legacy.length) return { migrated: 0, mirrorsRemoved: 0, total: 0 };
  const pipelines = docsOf(await db.collection("Pipeline").where("sub_account_id", "==", accountId).get());
  const writer = makeWriter(db);
  let migrated = 0;
  let mirrorsRemoved = 0;
  const now = nowIso();
  for (const opp of legacy) {
    const dealRef = db.collection("Deal").doc(opp.id);
    const existing = await dealRef.get();
    if (existing.exists) {
      mirrorsRemoved++;
    } else {
      await writer.set(dealRef, legacyOpportunityToDeal(opp, { pipelines, agencyId, now, currency }));
      migrated++;
    }
    await writer.delete(db.collection("Opportunity").doc(opp.id));
  }
  await writer.commit();
  return { migrated, mirrorsRemoved, total: legacy.length };
}

// ---------------------------------------------------------------------------------------------
// Merge contacts
// ---------------------------------------------------------------------------------------------

function unionTags(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const t of Array.isArray(list) ? list : []) {
      const key = String(t || "").trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(String(t).trim());
    }
  }
  return out;
}

/**
 * Builds the surviving contact's fields. `fieldChoices` maps a field ("email") or a custom field
 * ("custom_fields.<id>") to the id of the contact whose value wins. Unchosen fields keep the
 * primary's value, falling back to the first non-empty duplicate value.
 */
function buildMergedContact(primary, duplicates, fieldChoices = {}) {
  const all = [primary, ...duplicates];
  const byId = new Map(all.map((c) => [c.id, c]));
  const pick = (getter, choiceKey) => {
    const chosen = fieldChoices && byId.get(fieldChoices[choiceKey]);
    if (chosen) return getter(chosen);
    const own = getter(primary);
    if (!isEmpty(own)) return own;
    for (const d of duplicates) {
      const v = getter(d);
      if (!isEmpty(v)) return v;
    }
    return own;
  };

  const merged = {};
  for (const f of MERGE_FIELDS) {
    const v = pick((c) => c[f], f);
    if (v !== undefined) merged[f] = v;
  }

  const cfKeys = new Set();
  all.forEach((c) => Object.keys(c.custom_fields || {}).forEach((k) => cfKeys.add(k)));
  const custom = {};
  for (const k of cfKeys) {
    const v = pick((c) => (c.custom_fields || {})[k], `custom_fields.${k}`);
    if (v !== undefined) custom[k] = v;
  }
  merged.custom_fields = custom;
  merged.tags = unionTags(all.map((c) => c.tags));

  const norm = (v) => String(v || "").trim().toLowerCase();
  const extraEmails = unionTags([primary.additional_emails, ...all.map((c) => [c.email]), ...duplicates.map((c) => c.additional_emails)])
    .filter((e) => norm(e) !== norm(merged.email));
  const digits = (v) => String(v || "").replace(/\D/g, "");
  const extraPhones = [];
  const seenPhones = new Set([digits(merged.phone)]);
  for (const p of [...(primary.additional_phones || []), ...all.map((c) => c.phone), ...duplicates.flatMap((c) => c.additional_phones || [])]) {
    const d = digits(p);
    if (!d || seenPhones.has(d)) continue;
    seenPhones.add(d);
    extraPhones.push(String(p).trim());
  }
  merged.additional_emails = extraEmails;
  merged.additional_phones = extraPhones;
  merged.merged_contact_ids = unionTags([primary.merged_contact_ids, duplicates.map((d) => d.id), ...duplicates.map((d) => d.merged_contact_ids)]);
  return merged;
}

/**
 * Merges duplicates into the primary: re-points related records, writes the merged fields and
 * deletes the duplicates. Every contact must belong to `accountId`.
 */
async function runMergeContacts(db, { accountId, primaryId, duplicateIds, fieldChoices = {}, actor = {}, stamp = null }) {
  const dupIds = Array.from(new Set((Array.isArray(duplicateIds) ? duplicateIds : []).map(String).filter(Boolean))).filter((id) => id !== primaryId);
  if (!primaryId) throw fail("invalid-argument", "primaryId is required.");
  if (!dupIds.length) throw fail("invalid-argument", "Pick at least one duplicate to merge.");
  if (dupIds.length > MAX_MERGE_DUPLICATES) throw fail("invalid-argument", `You can merge at most ${MAX_MERGE_DUPLICATES} duplicates at once.`);

  const load = async (id) => {
    const snap = await db.collection("Contact").doc(id).get();
    if (!snap.exists) throw fail("not-found", "One of the contacts no longer exists. Refresh and try again.");
    const data = { id: snap.id, ...snap.data() };
    if (data.sub_account_id !== accountId) throw fail("permission-denied", "All contacts must belong to this sub-account.");
    return data;
  };
  const primary = await load(primaryId);
  const duplicates = [];
  for (const id of dupIds) duplicates.push(await load(id));

  const merged = buildMergedContact(primary, duplicates, fieldChoices || {});
  const fullName = `${merged.first_name || ""} ${merged.last_name || ""}`.trim();
  const writer = makeWriter(db);
  const moved = {};
  let skipped = 0;

  for (const coll of MERGE_REPOINT_COLLECTIONS) {
    moved[coll] = 0;
    for (const dupId of dupIds) {
      const snap = await db.collection(coll).where("contact_id", "==", dupId).get();
      for (const d of snap.docs) {
        const data = d.data();
        if (!belongsTo(data, accountId)) { skipped++; continue; }
        const patch = { contact_id: primaryId };
        if ("contact_name" in data && fullName) patch.contact_name = fullName;
        await writer.update(db.collection(coll).doc(d.id), patch);
        moved[coll]++;
      }
    }
  }

  const now = nowIso();
  // `stamp` (audit/model.stampFields): the audit log names whoever merged, not "System".
  await writer.update(db.collection("Contact").doc(primaryId), { ...merged, updated_at: now, last_merged_at: now, ...(stamp || {}) });
  // The duplicates do not go to the Recycle Bin (their history now belongs to the contact kept): a marker written
  // before each delete tells the delete trigger so (recycleBin/model.js skipMarker; it expires by itself).
  const binModel = require("../recycleBin/model");
  for (const id of dupIds) await writer.set(db.collection(binModel.COLLECTION).doc(binModel.binId(id)), binModel.skipMarker("merged", { extra: { merged_into: primaryId } }));
  for (const id of dupIds) await writer.delete(db.collection("Contact").doc(id));
  await writer.commit();

  await db.collection("Activity").add({
    type: "note",
    title: `Merged ${dupIds.length} duplicate contact${dupIds.length === 1 ? "" : "s"}`,
    description: duplicates.map((d) => `${`${d.first_name || ""} ${d.last_name || ""}`.trim() || d.email || d.phone || d.id}`).join(", "),
    contact_id: primaryId,
    contact_name: fullName || null,
    sub_account_id: accountId,
    agency_id: primary.agency_id || null,
    owner_email: actor.email || null,
    owner_name: actor.name || null,
    status: "completed",
    created_date: now,
  });

  return {
    primaryId, mergedCount: dupIds.length, moved, skipped, contact: { id: primaryId, ...primary, ...merged },
    merged: duplicates.map((d) => ({ id: d.id, first_name: d.first_name || "", last_name: d.last_name || "", email: d.email || "", phone: d.phone || "" })),
  };
}

// ---------------------------------------------------------------------------------------------
// Contact payments (PayInvoice / PayTransaction are client-locked; read them here)
// ---------------------------------------------------------------------------------------------

async function runListContactPayments(db, { accountId, contactId }) {
  const contactSnap = await db.collection("Contact").doc(contactId).get();
  if (!contactSnap.exists || contactSnap.data().sub_account_id !== accountId) throw fail("not-found", "Contact not found.");
  const contact = contactSnap.data();
  const email = String(contact.email || "").trim().toLowerCase();

  const byTenant = async (coll) => {
    const out = new Map();
    for (const key of ["account_id", "sub_account_id"]) {
      const snap = await db.collection(coll).where(key, "==", accountId).get().catch(() => ({ docs: [] }));
      snap.docs.forEach((d) => out.set(d.id, { id: d.id, ...d.data() }));
    }
    return Array.from(out.values());
  };
  const mine = (doc) => doc.contact_id === contactId || (!doc.contact_id && email && String(doc.customer_email || "").trim().toLowerCase() === email);

  const invoices = (await byTenant("PayInvoice")).filter(mine);
  const invoiceIds = new Set(invoices.map((i) => i.id));
  const transactions = (await byTenant("PayTransaction")).filter((t) => mine(t) || (t.source === "invoice" && invoiceIds.has(t.source_id)));

  const pickInvoice = (i) => ({
    id: i.id, number: i.number || null, title: i.title || "Invoice", status: i.status || "draft",
    // currency: the contact page printed every amount as "$" because it was dropped here (billing/payments.js stores it).
    total_cents: Number(i.total_cents) || 0, currency: String(i.currency || "").toUpperCase() || null, due_date: i.due_date || null, created_at: i.created_at || null,
    paid_at: i.paid_at || null, public_token: i.status && i.status !== "draft" ? i.public_token || null : null,
  });
  const pickTx = (t) => ({
    id: t.id, description: t.description || "Payment", status: t.status || "succeeded", amount_cents: Number(t.amount_cents) || 0, currency: String(t.currency || "").toUpperCase() || null,
    method: t.method || null, source: t.source || null, source_id: t.source_id || null, created_at: t.created_at || null,
  });
  const byDate = (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""));
  return { invoices: invoices.map(pickInvoice).sort(byDate), transactions: transactions.map(pickTx).sort(byDate) };
}

// ---------------------------------------------------------------------------------------------
// Assignable users (Owner / Followers pickers)
// ---------------------------------------------------------------------------------------------

function toAssignee(id, data) {
  const name = data.display_name || data.full_name || data.name
    || (data.first_name ? `${data.first_name} ${data.last_name || ""}`.trim() : null)
    || (data.email ? String(data.email).split("@")[0] : "Team member");
  return { id, name, email: data.email || null, role: data.role || null };
}

async function runListAssignees(db, { accountId, subAccount }) {
  const users = new Map();
  const snap = await db.collection("Users").where("assigned_subaccounts", "array-contains", accountId).get().catch(() => ({ docs: [] }));
  snap.docs.forEach((d) => users.set(d.id, d.data() || {}));
  if (subAccount?.owner_uid && !users.has(subAccount.owner_uid)) {
    const o = await db.collection("Users").doc(subAccount.owner_uid).get().catch(() => null);
    if (o?.exists) users.set(o.id, o.data() || {});
  }
  if (subAccount?.agency_id) {
    const owners = await db.collection("Users").where("agency_id", "==", subAccount.agency_id).where("role", "==", "agency_owner").get().catch(() => ({ docs: [] }));
    owners.docs.forEach((d) => { if (!users.has(d.id)) users.set(d.id, d.data() || {}); });
  }
  return Array.from(users.entries())
    .filter(([, data]) => (data.status || "active") === "active")
    .map(([id, data]) => toAssignee(id, data))
    .sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = {
  VALID_STATUSES, MERGE_FIELDS, MERGE_REPOINT_COLLECTIONS, MAX_MERGE_DUPLICATES,
  fail, belongsTo, legacyOpportunityToDeal, buildMergedContact, unionTags, makeWriter,
  runMigrateOpportunities, runMergeContacts, runListContactPayments, runListAssignees, toAssignee,
};
