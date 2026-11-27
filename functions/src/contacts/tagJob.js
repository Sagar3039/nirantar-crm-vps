/**
 * Settings > Tags: renaming or deleting a tag changes every contact that carries it. That used to be a browser loop
 * (TagsManager.updateContactsTag), so closing the tab left the tag on half the contacts. Now it is a server job that
 * bulkJobs.js processJob runs (lease, time budget, resume, cancel), with the usual BulkAction record, progress in the
 * header indicator and a bell entry when it finishes. The tag list itself (SubAccount.tags_meta) is still saved by the
 * page: one document.
 *
 *   bulkJobs({ action: "tag_job", accountId, op: "rename", tag, to })     every contact with `tag` gets `to` instead
 *   bulkJobs({ action: "tag_job", accountId, op: "delete", tags: [...] }) those tags are taken off every contact
 *     -> { actionId, total, title }; actionId is null when no contact carries the tag(s). Needs My Staff > Contacts
 *     "edit" (what writing the contacts needed before).
 *
 * The contacts are never read all at once (FranNest has ~79k): the one chunk is a sweep { part, after } that reads
 * SWEEP_SIZE contacts carrying tags[part] (array-contains-any of its usual spellings, like the Contacts tag filter), in
 * document order after `after`, changes them and writes the next sweep chunk in the same batch that saves them and
 * marks the chunk done - so a crash never changes a contact twice or loses a count. Tags are compared ignoring case.
 * Changed contacts get a version-history snapshot first, as other bulk tag edits do.
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { FieldPath } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");

const SWEEP_SIZE = 200;
const MAX_TAGS = 50;
const OPS = {
  rename: { job: "tag_rename", type: "tags_rename" },
  delete: { job: "tag_delete", type: "tags_delete" },
};
const JOB_OPS = new Set(Object.values(OPS).map((o) => o.job));
const isTagJob = (job) => JOB_OPS.has(job?.params?.op);

const lower = (t) => String(t ?? "").trim().toLowerCase();
const capitalise = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/** The spellings a tag is stored under (src/lib/contactListQuery.js tagForms, the Contacts tag filter). */
function tagForms(tag) {
  const t = String(tag || "").trim();
  if (!t) return [];
  const title = t.toLowerCase().replace(/(^|[\s_-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
  return [...new Set([t, t.toLowerCase(), t.toUpperCase(), capitalise(t.toLowerCase()), title])];
}

/**
 * The contact's tags after taking off `remove` (lower-case names) and, for a rename, putting `to` in the first one's
 * place. null when nothing changes. A contact that already has `to` keeps one copy.
 */
function retag(tags, remove, to = null) {
  const list = Array.isArray(tags) ? tags : [];
  if (!list.some((t) => remove.has(lower(t)))) return null;
  const out = [];
  for (const t of list) {
    const v = remove.has(lower(t)) ? to : t;
    if (v && !out.some((x) => lower(x) === lower(v))) out.push(v);
  }
  return out.length === list.length && out.every((t, i) => t === list[i]) ? null : out;
}

const cleanTag = (v, what) => {
  const s = String(v ?? "").trim().slice(0, 100);
  if (!s) throw new HttpsError("invalid-argument", `Enter ${what}.`);
  return s;
};

async function countTagged(accountId, tag) {
  try {
    const q = db.collection("Contact").where("sub_account_id", "==", accountId).where("tags", "array-contains-any", tagForms(tag));
    return Number((await q.count().get()).data().count) || 0;
  } catch {
    return null;
  }
}

/** deps: { guard, rateLimit, launchJob }. */
async function startTagJob(request, data = {}, { guard, rateLimit, launchJob }) {
  const def = OPS[String(data.op || "")];
  if (!def) throw new HttpsError("invalid-argument", `op must be one of: ${Object.keys(OPS).join(", ")}.`);
  const accountId = await guard.requireAccountAccess(request, data.accountId);
  if (guard.isAgencyDefaultKey && guard.isAgencyDefaultKey(accountId)) throw new HttpsError("invalid-argument", "Choose a sub-account.");
  const caller = await guard.requirePermission(request, accountId, "contacts", "edit");
  await rateLimit("bulk_jobs", caller.uid || request.auth?.uid || "anon", 30);
  let tags;
  let to = null;
  let title;
  if (data.op === "rename") {
    tags = [cleanTag(data.tag, "the tag to rename")];
    to = cleanTag(data.to, "the new tag name");
    if (to === tags[0]) throw new HttpsError("invalid-argument", "The new name is the same as the old one.");
    title = `Rename tag "${tags[0]}" to "${to}" on contacts`;
  } else {
    tags = [];
    for (const t of Array.isArray(data.tags) ? data.tags : []) {
      const s = String(t ?? "").trim().slice(0, 100);
      if (s && !tags.some((x) => lower(x) === lower(s))) tags.push(s);
    }
    if (!tags.length) throw new HttpsError("invalid-argument", "Pick at least one tag.");
    if (tags.length > MAX_TAGS) throw new HttpsError("invalid-argument", `At most ${MAX_TAGS} tags at a time.`);
    title = tags.length === 1 ? `Remove tag "${tags[0]}" from contacts` : `Remove ${tags.length} tags from contacts: ${tags.join(", ").slice(0, 100)}`;
  }
  // How many contacts it covers: one count per tag (a contact with two of the tags counts twice until the job ends,
  // when the total becomes what it really did).
  const counts = await Promise.all(tags.map((t) => countTagged(accountId, t)));
  const known = counts.every((n) => n !== null);
  const total = known ? counts.reduce((a, b) => a + b, 0) : 0;
  if (known && total === 0) return { success: true, actionId: null, total: 0 };
  const sub = await guard.loadSubAccount(accountId);
  return launchJob({
    accountId, sub, caller, tokenEmail: request.auth?.token?.email || "", type: def.type, title, total,
    params: { op: def.job, tags, ...(to ? { to } : {}) }, sweep: { part: 0, after: null },
  });
}

/**
 * One sweep chunk. kit (bulkJobs.js): { nameOf, stampOf, addSnapshots(batch, contacts), finishChunk(batch, outcomes,
 * { next }) }.
 */
async function runTagChunk(job, chunkSnap, ctx, kit) {
  const chunk = chunkSnap.data();
  const p = job.params || {};
  const tags = Array.isArray(p.tags) ? p.tags : [];
  const part = Number(chunk.sweep?.part) || 0;
  const after = chunk.sweep?.after || null;
  const tag = tags[part];
  if (!tag) throw new Error(`Tag job ${job.id}: no tag number ${part}`);
  let q = db.collection("Contact").where("sub_account_id", "==", job.sub_account_id).where("tags", "array-contains-any", tagForms(tag)).orderBy(FieldPath.documentId());
  if (after) q = q.startAfter(after);
  const snap = await q.limit(SWEEP_SIZE).get();
  const remove = new Set(tags.map(lower));
  const changing = [];
  const outcomes = [];
  for (const d of snap.docs) {
    const c = { id: d.id, ...d.data() };
    if (c.sub_account_id !== job.sub_account_id) continue;
    const next = retag(c.tags, remove, p.to || null);
    if (!next) continue; // carries it already under the new name only (a rename that changes the case)
    changing.push({ c, tags: next });
    outcomes.push({ id: c.id, label: kit.nameOf(c), outcome: "succeeded" });
  }
  const batch = db.batch();
  if (changing.length) kit.addSnapshots(batch, changing.map(({ c }) => c));
  const now = new Date().toISOString();
  const stamp = kit.stampOf(job);
  for (const { c, tags: next } of changing) batch.update(db.collection("Contact").doc(c.id), { tags: next, updated_at: now, ...stamp });
  let next = null;
  if (snap.docs.length === SWEEP_SIZE) next = { part, after: snap.docs[snap.docs.length - 1].id };
  else if (part + 1 < tags.length) next = { part: part + 1, after: null };
  const result = kit.finishChunk(batch, outcomes, { next });
  await batch.commit();
  return result;
}

module.exports = { startTagJob, runTagChunk, isTagJob, retag, tagForms, OPS, JOB_OPS, SWEEP_SIZE };
