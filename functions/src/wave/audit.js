/**
 * Wave module "audit": GoHighLevel-style audit logs (who did what to which record). Every export here is re-exported
 * from functions/index.js (the wave block at the bottom). Schema and rules: functions/src/audit/model.js.
 *
 * Callable
 *   auditLogs({ op, scope: "sub_account" | "agency", accountId?, agencyId?, ... })
 *     op "list"      { filters: { module, action, actors[], documentId, from, to, subAccountId? }, pageSize, cursor }
 *                    -> { items, nextCursor }
 *     op "actors"    -> { actors: [{ key, name, email, type, label }] }  choices for "Select users"
 *     op "subaccounts" (agency scope) -> { subAccounts: [{ id, name }] }
 *     op "export"    { filters, timeZone } -> { export }   queues a CSV of the filtered entries (audited)
 *     op "exports"   -> { exports: [...] }                   the Exports tab
 *     op "download"  { exportId } -> { url, expires_at, file_name, size_bytes }   short-lived link (audited)
 *   Who: sub-account scope - admins of that sub-account, its agency owner, platform admins (guard.requireSubAccountAdmin);
 *   agency scope - the agency owner, platform admins (any agency, and the "platform" log). Staff and viewers never.
 *
 * Triggers (one per audited collection, audit/records.js COLLECTIONS) -> AuditLog
 *   auditContactWrite, auditDealWrite, auditAppointmentWrite, auditWorkflowWrite, auditCampaignWrite, auditFormWrite,
 *   auditInvoiceWrite, auditDocumentWrite, auditCustomFieldWrite, auditCustomValueWrite, auditPipelineWrite,
 *   auditCalendarWrite, auditTagWrite, auditMediaWrite
 *   auditExportWorker   AuditExport/{id} created -> builds the CSV
 *
 * Cost: every write to an audited collection runs its trigger once (auth context + before/after are in the event,
 * nothing is read for bookkeeping-only writes); a write that changed something real costs one AuditLog write per entry
 * (usually one) plus, the first time in an instance's 5 minutes, one Users / SubAccount / Automation read.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWrittenWithAuthContext, onDocumentCreated } = require("firebase-functions/v2/firestore");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const { writeAudit } = require("../lib/audit");
const model = require("../audit/model");
const records = require("../audit/records");
const { createAttribution } = require("../audit/attribution");
const { createAuditLogQuery, normalizeFilters } = require("../audit/query");
const { createAuditExports } = require("../audit/exports");
const auditContext = require("../audit/context");

const attribution = createAttribution({ db });
const query = createAuditLogQuery({ db });
let _exports = null;
const exportsService = () => {
  if (!_exports) _exports = createAuditExports({ db, bucket: admin.storage().bucket(), query, moduleLabel: (m) => model.MODULE_LABEL[m] || m });
  return _exports;
};

// ------------------------------------------------------------------------------------------- record triggers --

const safeId = (s) => String(s).replace(/[/\s]+/g, "_").slice(0, 300);

/**
 * Turns one write into its audit entries and writes them (exported for tests). Returns the ids written.
 * Entry ids are derived from the event id, so a redelivered event never writes twice; "edited" entries
 * (dedupe) share one id per record, actor and DEDUPE_WINDOW_MS.
 */
async function handleRecordWrite({ collection, id, before, after, authType = null, authId = null, eventId, now = Date.now(), dbx = db, attrib = attribution }) {
  const cfg = records.COLLECTIONS[collection];
  if (!cfg) return [];
  const doc = after || before;
  const subAccountId = records.tenantOf(collection, doc);
  if (!subAccountId) return []; // orphans and agency-level templates are not sub-account activity
  const entries = cfg.build(id, before, after);
  if (!entries.length) return [];
  const agencyId = doc.agency_id || (await attrib.agencyOf(subAccountId)) || null;
  const who = await attrib.resolve({ authType, authId, before, after, tenantAgencyId: agencyId, browserStamps: cfg.browserStamps !== false });
  if (!who) return [];
  const written = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const entryId = e.dedupe
      ? safeId(`${collection}_${id}_${e.action}_${model.actorKey(who.actor)}_${Math.floor(now / records.DEDUPE_WINDOW_MS)}`)
      : safeId(`${eventId || `${collection}_${id}_${now}`}_${i}`);
    const out = await writeAudit({
      agencyId, subAccountId, actor: who.actor, action: e.action, module: cfg.module,
      targetType: collection, documentId: id, documentName: e.documentName, summary: e.summary,
      changes: e.changes, links: { ...(who.links || {}), ...(e.links || {}) }, metadata: e.metadata || null,
    }, { db: dbx, id: entryId, now });
    if (out) written.push(out);
  }
  return written;
}

const dataOf = (s) => (s && s.exists ? s.data() : null);

/**
 * `onDeleted({ id, before, authType, authId })`: also run for a deleted document, on its own (a failing audit entry
 * never stops it, and the other way round).
 */
function recordTrigger(collection, { onDeleted = null, onWritten = null } = {}) {
  return onDocumentWrittenWithAuthContext({ document: `${collection}/{docId}`, retry: false }, async (event) => {
    const before = dataOf(event.data?.before);
    const after = dataOf(event.data?.after);
    try {
      await handleRecordWrite({
        collection, id: event.params.docId, before, after,
        authType: event.authType || null, authId: event.authId || null, eventId: event.id,
        now: Date.parse(event.time) || Date.now(),
      });
    } catch (err) {
      console.error(`[audit] ${collection}/${event.params?.docId} failed:`, err?.message || err);
    }
    if (onDeleted && before && !after) {
      try {
        await onDeleted({ id: event.params.docId, before, authType: event.authType || null, authId: event.authId || null });
      } catch (err) {
        console.error(`[audit] ${collection}/${event.params?.docId} on-delete step failed:`, err?.message || err);
      }
    }
    if (onWritten && after) {
      try {
        await onWritten({ id: event.params.docId, before, after });
      } catch (err) {
        console.error(`[audit] ${collection}/${event.params?.docId} on-write step failed:`, err?.message || err);
      }
    }
  });
}

/**
 * A deleted contact goes to the Recycle Bin (recycleBin/service.js capture), named after whoever deleted it. It rides
 * on this trigger because it already gets every Contact delete with its auth context (no new Cloud Function).
 */
async function keepDeletedContact({ id, before, authType, authId, service = null, attrib = attribution }) {
  const bin = service || require("../recycleBin/service").defaultService();
  return bin.capture({
    contactId: id,
    data: before,
    resolveActor: async () => (await attrib.resolve({ authType, authId, before, after: null }))?.actor || null,
  });
}

/**
 * A tag put on a contact (from any source: forms, bulk jobs, imports, workflows, the API, lead ads...) joins the
 * sub-account's tag list straight away, so the tag boxes suggest it (contacts/accountTagList.js). Writes that add no
 * tag read nothing.
 */
function addNewTagsToAccountList({ before, after, list = null }) {
  return (list || require("../contacts/accountTagList").defaultAccountTagList()).onContactWrite(before, after);
}

const auditContactWrite = recordTrigger("Contact", { onDeleted: keepDeletedContact, onWritten: addNewTagsToAccountList });
const auditDealWrite = recordTrigger("Deal");
const auditAppointmentWrite = recordTrigger("Appointment");
const auditWorkflowWrite = recordTrigger("Automation");
const auditCampaignWrite = recordTrigger("Campaign");
const auditFormWrite = recordTrigger("Form");
const auditInvoiceWrite = recordTrigger("PayInvoice");
const auditDocumentWrite = recordTrigger("Document");
const auditCustomFieldWrite = recordTrigger("CustomField");
const auditCustomValueWrite = recordTrigger("CustomValue");
const auditPipelineWrite = recordTrigger("Pipeline");
const auditCalendarWrite = recordTrigger("BookingCalendar");
const auditTagWrite = recordTrigger("Tag");
const auditMediaWrite = recordTrigger("MediaFile");

// --------------------------------------------------------------------------------------------------- callable --

/**
 * Who may read which log: { scope: { field, value }, caller, agencyId, subAccountId }. Throws HttpsError.
 * Exported for tests (pass `g` = a guard double).
 */
async function resolveScope(request, data, g = guard, dbx = db) {
  const scope = data.scope === "agency" ? "agency" : "sub_account";
  if (scope === "sub_account") {
    const accountId = g.requireString(data.accountId, "accountId");
    if (g.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
    const caller = await g.requireSubAccountAdmin(request, accountId);
    return { scope: { field: "sub_account_id", value: caller.accountId || accountId }, caller, agencyId: caller.subAccount?.agency_id || null, subAccountId: caller.accountId || accountId };
  }
  const caller = await g.requireActiveUser(request);
  const isPlatform = g.isPlatformAdmin(caller.profile);
  let agencyId;
  if (data.agencyId === "platform") {
    if (!isPlatform) throw new HttpsError("permission-denied", "Platform admins only.");
    agencyId = "platform";
  } else if (isPlatform) {
    agencyId = String(data.agencyId || caller.profile.agency_id || "").trim();
    if (!agencyId) throw new HttpsError("invalid-argument", "agencyId is required.");
  } else {
    agencyId = caller.profile.agency_id;
    if (!agencyId) throw new HttpsError("failed-precondition", "Your account is not linked to an agency.");
    if (data.agencyId && data.agencyId !== agencyId) throw new HttpsError("permission-denied", "You do not have access to this agency.");
    await g.requireAgencyOwner(request, agencyId);
  }
  // Agency page, one sub-account picked: that sub-account's log (it must belong to this agency).
  const sub = data.filters && typeof data.filters.subAccountId === "string" ? data.filters.subAccountId.trim() : "";
  if (sub && agencyId !== "platform") {
    const snap = await dbx.collection("SubAccount").doc(sub).get();
    if (!snap.exists || (snap.data().agency_id || null) !== agencyId) throw new HttpsError("permission-denied", "That sub-account is not in this agency.");
    return { scope: { field: "sub_account_id", value: sub }, listScope: { field: "agency_id", value: agencyId }, caller, agencyId, subAccountId: sub };
  }
  return { scope: { field: "agency_id", value: agencyId }, caller, agencyId, subAccountId: null };
}

const nameOf = (p, fallback) => model.nameOfProfile(p || {}, fallback);

/** Choices for "Select users": the team, the sub-account's workflows, and the non-person actors. */
async function listActors({ scope, agencyId, subAccountId }, dbx = db) {
  const people = new Map();
  const addUser = (id, p) => {
    if (!id || people.has(id)) return;
    const a = model.userActor(id, p, {});
    people.set(id, { key: `user:${id}`, name: a.name, email: a.email, type: "user", label: a.type === "platform_admin" ? "Platform Admin" : "Team member" });
  };
  if (subAccountId) {
    const snap = await dbx.collection("Users").where("assigned_subaccounts", "array-contains", subAccountId).limit(500).get();
    snap.docs.forEach((d) => addUser(d.id, d.data()));
  }
  if (agencyId && agencyId !== "platform") {
    const snap = await dbx.collection("Users").where("agency_id", "==", agencyId).limit(500).get();
    snap.docs.forEach((d) => {
      const p = d.data();
      if (!subAccountId || guard.isAgencyOwner(p)) addUser(d.id, p);
    });
  }
  const workflows = [];
  if (scope.field === "sub_account_id") {
    const snap = await dbx.collection("Automation").where("sub_account_id", "==", scope.value).limit(500).get();
    snap.docs.forEach((d) => {
      const w = d.data();
      if (w.deleted_at) return;
      workflows.push({ key: `workflow:${d.id}`, name: w.name || "Untitled workflow", email: null, type: "workflow", label: "Workflow" });
    });
  }
  const sortByName = (a, b) => a.name.localeCompare(b.name);
  return [
    ...Array.from(people.values()).sort(sortByName),
    ...workflows.sort(sortByName),
    { key: "system:system", name: "System", email: null, type: "system", label: "System" },
    { key: "public:public", name: "Public visitor", email: null, type: "public", label: "Forms, booking pages, chat" },
  ];
}

const bad = (err) => {
  if (err instanceof HttpsError) return err;
  if (err && typeof err.code === "string" && ["not-found", "failed-precondition", "invalid-argument", "permission-denied"].includes(err.code)) return new HttpsError(err.code, err.message);
  return null;
};

const auditLogs = onCall({ timeoutSeconds: 60, memory: "512MiB" }, async (request) => {
  const data = request.data || {};
  const op = String(data.op || "list");
  const ctx = await resolveScope(request, data);
  const { scope, caller } = ctx;
  let filters;
  try {
    filters = normalizeFilters(data.filters || {});
  } catch (err) {
    throw new HttpsError("invalid-argument", err.message);
  }
  const actor = auditContext.callerActor(caller, { tenantAgencyId: ctx.agencyId });
  const audit = (action, summary, extra = {}) => writeAudit({
    agencyId: ctx.agencyId === "platform" ? "platform" : ctx.agencyId, subAccountId: ctx.subAccountId, actor, action,
    targetType: "audit_export", summary, request, ...extra,
  });
  try {
    switch (op) {
      case "list": {
        const out = await query.list({ scope, filters, pageSize: data.pageSize, cursor: typeof data.cursor === "string" ? data.cursor : null });
        return { items: out.items, nextCursor: out.nextCursor };
      }
      case "actors":
        return { actors: await listActors(ctx) };
      case "subaccounts": {
        if (scope.field !== "agency_id" || ctx.agencyId === "platform") return { subAccounts: [] };
        const snap = await db.collection("SubAccount").where("agency_id", "==", ctx.agencyId).limit(1000).get();
        return { subAccounts: snap.docs.map((d) => ({ id: d.id, name: d.data().name || d.data().business_name || d.id })).sort((a, b) => a.name.localeCompare(b.name)) };
      }
      case "export": {
        await enforceRateLimit("audit_export", caller.uid, 5);
        const createdBy = { uid: caller.uid, name: nameOf(caller.profile, caller.token?.email), email: caller.profile?.email || caller.token?.email || null };
        const job = await exportsService().create({ scope, listScope: ctx.listScope || scope, filters, timeZone: data.timeZone, createdBy, agencyId: ctx.agencyId, subAccountId: ctx.subAccountId });
        await audit("audit_log.exported", `Exported the audit log to CSV${filters.from ? ` (${filters.from.slice(0, 10)} to ${(filters.to || "").slice(0, 10) || "now"})` : ""}`, {
          documentId: job.id, documentName: "Audit log export", metadata: { filters },
        });
        return { export: job };
      }
      case "exports":
        return { exports: await exportsService().list(ctx.listScope || scope) };
      case "download": {
        const out = await exportsService().download(ctx.listScope || scope, data.exportId);
        await audit("audit_log.export_downloaded", `Downloaded audit log export ${out.file_name} (${out.row_count} rows)`, { documentId: String(data.exportId), documentName: out.file_name });
        return { url: out.url, expires_at: out.expires_at, file_name: out.file_name, size_bytes: out.size_bytes };
      }
      default:
        throw new HttpsError("invalid-argument", `Unknown op "${op}".`);
    }
  } catch (err) {
    const known = bad(err);
    if (known) throw known;
    console.error("auditLogs failed", op, err);
    throw new HttpsError("internal", "Could not load the audit log. Try again.");
  }
});

const auditExportWorker = onDocumentCreated({ document: "AuditExport/{docId}", retry: false, timeoutSeconds: 540, memory: "1GiB" }, async (event) => {
  try {
    await exportsService().process(event.params.docId);
  } catch (err) {
    console.error("[audit export] worker failed", event.params?.docId, err);
  }
});

module.exports = {
  auditLogs,
  auditExportWorker,
  auditContactWrite,
  auditDealWrite,
  auditAppointmentWrite,
  auditWorkflowWrite,
  auditCampaignWrite,
  auditFormWrite,
  auditInvoiceWrite,
  auditDocumentWrite,
  auditCustomFieldWrite,
  auditCustomValueWrite,
  auditPipelineWrite,
  auditCalendarWrite,
  auditTagWrite,
  auditMediaWrite,
  // helpers (not Cloud Functions: no __endpoint) for tests
  handleRecordWrite,
  keepDeletedContact,
  addNewTagsToAccountList,
  resolveScope,
  listActors,
};
