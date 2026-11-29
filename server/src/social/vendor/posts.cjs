/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/posts.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Social posts: create / edit / schedule / delete / retry, and Bulk Scheduling with CSV.
 *
 * SocialPost/{id}
 *   { sub_account_id, agency_id, text, media: [{ url, type, mime, name, size, width, height, duration_s,
 *     media_file_id, alt }], link, overrides: { <network>: { text, first_comment, title, link, privacy, cta, ... } },
 *     account_ids, networks,
 *     status: "draft" | "scheduled" | "publishing" | "published" | "partial" | "failed"
 *             | "queued" (Evergreen library item) | "used" (non-recycling item already sent)
 *             | "recurring" | "ended" (Recurring Post series),
 *     scheduled_ms, scheduled_at, timezone, due_ms (engine: work is due; null otherwise),
 *     targets: { <SocialAccount id>: { network, account_name, avatar_url, username, status: "pending" | "publishing"
 *                | "processing" | "retrying" | "published" | "failed", attempts, next_ms, external_id, permalink,
 *                error, error_code, reconnect, state, published_at, comment_status, comment_error, note } },
 *     lease_until_ms, lease_owner, published_count, failed_count, first_published_at, completed_at,
 *     source: "composer" | "csv" | "evergreen" | "recurring" | "rss", source_ref,
 *     category_id, last_queued_ms, publish_count            (Evergreen)
 *     recurrence, recurrence_next_ms, occurrences_created, series_id   (Recurring)
 *     draft_note, created_by, created_by_name, created_at, updated_at, updated_by }
 */
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const model = require("./model.cjs") /* VPS: was ./model */;
const { C } = require("./store.cjs") /* VPS: was ./store */;

class PostError extends Error {
  constructor(message, details = null) {
    super(message);
    this.details = details;
  }
}

const EDITABLE = new Set(["draft", "scheduled", "failed", "queued", "recurring", "used"]);
const MODES = new Set(["draft", "schedule", "now", "queue", "recurring"]);

/** The SocialAccount docs for ids, all of this sub-account. connectedOnly: refuse ones needing a reconnect. */
async function loadAccounts(subId, ids, { connectedOnly = true } = {}) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, model.MAX_ACCOUNTS_PER_POST);
  const out = [];
  for (const id of unique) {
    const snap = /^[A-Za-z0-9_-]{1,200}$/.test(id) ? await db.collection(C.ACCOUNTS).doc(id).get() : null;
    if (!snap || !snap.exists || snap.data().sub_account_id !== subId) throw new PostError("One of the chosen accounts isn't connected to this sub-account any more. Refresh and choose again.");
    const a = { id: snap.id, ...snap.data() };
    if (connectedOnly && a.status === "needs_reconnect") throw new PostError(`${a.name} (${model.RULES[a.network]?.label || a.network}) needs to be reconnected before posting to it.`);
    out.push(a);
  }
  return out;
}

function targetsFor(accounts, nextMs) {
  const out = {};
  for (const a of accounts) {
    out[a.id] = { network: a.network, account_name: a.name || "", avatar_url: a.avatar_url || null, username: a.username || null, status: "pending", attempts: 0, next_ms: nextMs };
  }
  return out;
}

function scheduledFrom(input, tz, now) {
  if (Number.isFinite(Number(input?.scheduled_ms)) && Number(input.scheduled_ms) > 0) return Number(input.scheduled_ms);
  return model.localToUtcMs(input?.date, input?.time, tz);
}

/** Creates or updates a post from the composer. Returns { id, status, scheduled_ms, validation }. */
async function savePost(who, input, { tz, now = Date.now() } = {}) {
  const mode = MODES.has(input?.mode) ? input.mode : "draft";
  const content = model.cleanPostInput(input?.post);
  const ref = input?.id ? db.collection(C.POSTS).doc(String(input.id)) : db.collection(C.POSTS).doc();
  let existing = null;
  if (input?.id) {
    const snap = /^[A-Za-z0-9_-]{1,200}$/.test(String(input.id)) ? await ref.get() : null;
    if (!snap || !snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new PostError("That post wasn't found.");
    existing = snap.data();
    if (!EDITABLE.has(existing.status)) throw new PostError(existing.status === "publishing" ? "This post is being published right now and can't be changed." : "Published posts can't be edited here. Duplicate it to post again.");
    if (Number(existing.lease_until_ms) > now) throw new PostError("This post is being published right now and can't be changed.");
  }

  let accounts = [];
  let category = null;
  if (mode === "queue") {
    const cid = String(input?.category_id || "");
    const cs = /^[A-Za-z0-9_-]{1,200}$/.test(cid) ? await db.collection(C.CATEGORIES).doc(cid).get() : null;
    if (!cs || !cs.exists || cs.data().sub_account_id !== who.subAccountId) throw new PostError("Choose an Evergreen category for this post.");
    category = { id: cs.id, ...cs.data() };
    accounts = await loadAccounts(who.subAccountId, category.account_ids, { connectedOnly: false });
  } else {
    accounts = await loadAccounts(who.subAccountId, input?.account_ids, { connectedOnly: mode !== "draft" });
    if (!accounts.length && mode !== "draft") throw new PostError("Choose at least one account to post to.");
  }
  const networks = [...new Set(accounts.map((a) => a.network))];
  const validation = model.validatePost(content, networks);
  if (mode !== "draft" && validation.blocking) {
    const first = Object.entries(validation.byNetwork).flatMap(([n, list]) => list.filter((i) => i.level === "error").map((i) => `${model.RULES[n].label}: ${i.message}`));
    throw new PostError(first.slice(0, 3).join(" "), { validation: validation.byNetwork });
  }
  if (mode === "draft" && !content.text.trim() && !content.media.length && !content.link) throw new PostError("Write something or add media before saving a draft.");

  const iso = new Date(now).toISOString();
  const doc = {
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    ...content,
    account_ids: accounts.map((a) => a.id),
    networks,
    timezone: tz,
    updated_at: iso,
    updated_by: who.uid || null,
    lease_until_ms: 0,
    lease_owner: null,
    due_ms: null,
    targets: {},
    scheduled_ms: null,
    scheduled_at: null,
    category_id: null,
    recurrence: null,
    recurrence_next_ms: null,
    draft_note: null,
  };
  if (!existing) {
    Object.assign(doc, { source: "composer", created_by: who.uid || null, created_by_name: who.name || null, created_at: iso, published_count: 0, failed_count: 0 });
  }

  if (mode === "draft") {
    doc.status = "draft";
    const when = scheduledFrom(input, tz, now);
    if (when) {
      doc.scheduled_ms = when; // a planned date shown on the calendar; drafts never publish
      doc.scheduled_at = new Date(when).toISOString();
    }
  } else if (mode === "schedule" || mode === "now") {
    let when = mode === "now" ? now : scheduledFrom(input, tz, now);
    if (!when) throw new PostError("Choose the date and time to publish.");
    if (mode === "schedule" && when < now - 60 * 1000) throw new PostError("That time has already passed. Choose a time in the future, or Post now.");
    if (when < now) when = now;
    doc.status = "scheduled";
    doc.scheduled_ms = when;
    doc.scheduled_at = new Date(when).toISOString();
    doc.due_ms = when;
    doc.targets = targetsFor(accounts, when);
  } else if (mode === "queue") {
    doc.status = "queued";
    doc.category_id = category.id;
    doc.account_ids = [];
    if (!existing || existing.category_id !== category.id) {
      doc.last_queued_ms = 0;
      doc.publish_count = existing?.publish_count || 0;
    }
  } else if (mode === "recurring") {
    let rule;
    try {
      rule = model.normalizeRecurrence(input?.recurrence);
    } catch (err) {
      throw new PostError(err.message);
    }
    const first = model.nextOccurrence(rule, now, tz);
    if (!first) throw new PostError("This repeat rule has no dates in the future. Check the start and end dates.");
    doc.status = "recurring";
    doc.recurrence = rule;
    doc.recurrence_next_ms = first;
    doc.scheduled_ms = first;
    doc.scheduled_at = new Date(first).toISOString();
    if (!existing) doc.occurrences_created = 0;
  }
  // A full write (not a merge: a merge would keep accounts removed from `targets`), keeping what the post was born with.
  const kept = {};
  if (existing) {
    for (const k of ["created_by", "created_by_name", "created_at", "source", "source_ref", "published_count", "failed_count", "publish_count", "last_queued_ms", "occurrences_created", "series_id"]) {
      if (existing[k] !== undefined && doc[k] === undefined) kept[k] = existing[k];
    }
  }
  await ref.set({ ...kept, ...doc });
  if (existing && existing.status === "recurring") await removeFutureOccurrences(who.subAccountId, ref.id);
  return { id: ref.id, status: doc.status, scheduled_ms: doc.scheduled_ms, validation: validation.byNetwork };
}

/** Deletes the not-yet-published children of a recurring series (after it is edited or deleted). */
async function removeFutureOccurrences(subId, seriesId) {
  const snap = await db.collection(C.POSTS).where("series_id", "==", seriesId).get();
  for (const d of snap.docs) {
    const p = d.data();
    if (p.sub_account_id === subId && p.status === "scheduled" && !(Number(p.lease_until_ms) > Date.now())) await d.ref.delete();
  }
}

async function loadOwnPost(subId, id) {
  const sid = String(id || "");
  const snap = /^[A-Za-z0-9_-]{1,200}$/.test(sid) ? await db.collection(C.POSTS).doc(sid).get() : null;
  if (!snap || !snap.exists || snap.data().sub_account_id !== subId) throw new PostError("That post wasn't found.");
  return { ref: snap.ref || db.collection(C.POSTS).doc(sid), post: { id: snap.id, ...snap.data() } };
}

/** Deletes a post from the planner (a published post stays on the network). */
async function deletePost(who, id, { now = Date.now() } = {}) {
  const { ref, post } = await loadOwnPost(who.subAccountId, id);
  if (post.status === "publishing" || Number(post.lease_until_ms) > now) throw new PostError("This post is being published right now. Try again in a minute.");
  if (post.status === "recurring" || post.status === "ended") await removeFutureOccurrences(who.subAccountId, post.id);
  await ref.delete();
  return { ok: true, id: post.id, published: Number(post.published_count) > 0 };
}

/** Sends the failed accounts of a post again (all of them, or `accountIds`). */
async function retryPost(who, id, accountIds, { now = Date.now() } = {}) {
  const { ref, post } = await loadOwnPost(who.subAccountId, id);
  if (!["failed", "partial"].includes(post.status)) throw new PostError("Only failed posts can be retried.");
  const only = Array.isArray(accountIds) && accountIds.length ? new Set(accountIds.map(String)) : null;
  const patch = {};
  let n = 0;
  for (const [tid, t] of Object.entries(post.targets || {})) {
    if (t.status !== "failed" || (only && !only.has(tid))) continue;
    patch[`targets.${tid}`] = { network: t.network, account_name: t.account_name, avatar_url: t.avatar_url || null, username: t.username || null, status: "pending", attempts: 0, next_ms: now, retried_at: new Date(now).toISOString() };
    n++;
  }
  if (!n) throw new PostError("Nothing to retry.");
  await ref.update({ ...patch, status: "scheduled", due_ms: now, completed_at: null, updated_at: new Date(now).toISOString(), updated_by: who.uid || null });
  return { ok: true, id: post.id, retried: n };
}

/**
 * Bulk Scheduling with CSV. `table` = parsed CSV (header first). Everything is validated again here; with
 * importValid the valid rows are created and invalid ones reported, otherwise only the report is returned.
 */
async function bulkImport(who, { table, accountIds, mode = "schedule", importValid = false, defaults = {} }, { tz, now = Date.now() } = {}) {
  if (!Array.isArray(table) || table.length > model.CSV_MAX_ROWS + 1 + 5) throw new PostError(`Import up to ${model.CSV_MAX_ROWS} rows at a time.`);
  const accounts = await loadAccounts(who.subAccountId, accountIds, { connectedOnly: mode !== "draft" });
  if (!accounts.length) throw new PostError("Choose at least one account to post to.");
  const networks = [...new Set(accounts.map((a) => a.network))];
  const report = model.validateCsvRows(table.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? "").slice(0, 10000)) : [])), { tz, now, networks, defaults });
  if (!importValid) return { ...report, created: 0, rows: report.rows.length };
  const iso = new Date(now).toISOString();
  let created = 0;
  for (const row of report.rows) {
    const rowAccounts = accounts.filter((a) => row.networks.includes(a.network));
    const ref = db.collection(C.POSTS).doc();
    const draft = mode === "draft";
    await ref.set({
      sub_account_id: who.subAccountId,
      agency_id: who.agencyId || null,
      ...model.cleanPostInput(row.post),
      account_ids: rowAccounts.map((a) => a.id),
      networks: [...new Set(rowAccounts.map((a) => a.network))],
      status: draft ? "draft" : "scheduled",
      scheduled_ms: row.scheduled_ms,
      scheduled_at: new Date(row.scheduled_ms).toISOString(),
      timezone: tz,
      due_ms: draft ? null : row.scheduled_ms,
      targets: draft ? {} : targetsFor(rowAccounts, row.scheduled_ms),
      lease_until_ms: 0,
      lease_owner: null,
      source: "csv",
      source_ref: { line: row.line },
      published_count: 0,
      failed_count: 0,
      created_by: who.uid || null,
      created_by_name: who.name || null,
      created_at: iso,
      updated_at: iso,
    });
    created++;
  }
  return { errors: report.errors, warnings: report.warnings, total: report.total, rows: report.rows.length, created };
}

module.exports = { PostError, savePost, deletePost, retryPost, bulkImport, loadAccounts, targetsFor, removeFutureOccurrences, EDITABLE };
