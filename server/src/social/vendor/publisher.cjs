/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/publisher.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * The publishing engine. A SocialPost with `due_ms <= now` needs work: the first publish of a scheduled post, a
 * retry after a retryable failure, or a poll of an upload the network is still processing (YouTube / TikTok /
 * Instagram / Threads / LinkedIn / Pinterest video).
 *
 * Exactly-once rules:
 *   - claim(): a transaction takes a lease on the post (lease_until_ms, lease_owner). A second sweep, or the "Post now"
 *     callable racing a sweep, finds the lease and leaves the post alone.
 *   - Each account (target) is written "publishing" before the network is called. A target still "publishing" when the
 *     next run gets the post means a run died mid-call: it MAY have gone out, so it is failed with "check before
 *     retrying" instead of being posted twice.
 *   - Retries only happen for failures where the network said it did not post (rate limits, its own 5xx, a connection
 *     that could not be made), with backoff 1 min, 5 min, 15 min, 1 h (model.retryDelayMs), then the target fails.
 *     A request that timed out while publishing may have gone through, so it fails with "check before retrying"
 *     instead of being retried blindly. (Polls of a processing upload are safe to retry.)
 *   - A published target is never touched again.
 * Customers' own accounts: nothing here is metered or charged to the wallet.
 */
const crypto = require("node:crypto");
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const config = require("./config.cjs") /* VPS: was ./config */;
const credentials = require("./credentials.cjs") /* VPS: was ./credentials */;
const model = require("./model.cjs") /* VPS: was ./model */;
const { C } = require("./store.cjs") /* VPS: was ./store */;
const { adapterFor } = require("./networks/index.cjs") /* VPS: was ./networks */;
const { SocialError, fromTransport } = require("./errors.cjs") /* VPS: was ./errors */;

const LEASE_MS = 10 * 60 * 1000; // longer than the sweep's timeout
const MAX_PROCESSING_MS = 3 * 60 * 60 * 1000;
const MIN_POLL_MS = 15 * 1000;

const deps = {
  now: () => Date.now(),
};

/** Takes the lease on a due post. Returns the post or null (not due, leased by someone else, not publishable). */
async function claim(postId, { now, owner }) {
  const ref = db.collection(C.POSTS).doc(postId);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const p = snap.data();
    if (!["scheduled", "publishing"].includes(p.status)) return null;
    if (!Number.isFinite(p.due_ms) || p.due_ms > now) return null;
    if (Number(p.lease_until_ms) > now) return null;
    const patch = { lease_until_ms: now + LEASE_MS, lease_owner: owner, status: "publishing", updated_at: new Date(now).toISOString() };
    if (p.status === "scheduled") patch.publishing_started_at = new Date(now).toISOString();
    tx.update(ref, patch);
    return { id: snap.id, ...p, ...patch };
  });
}

function contentOf(post) {
  return { text: post.text || "", media: post.media || [], link: post.link || "", overrides: post.overrides || {} };
}

/** Works on one target. Returns the new target object. */
async function runTarget(post, tid, t0, now, writeTarget) {
  const network = t0.network;
  const rules = model.RULES[network];
  const label = rules?.label || network;
  const adapter = adapterFor(network);
  let t = { ...t0 };
  const fail = (message, extra = {}) => ({ ...t, status: "failed", error: message, failed_at: new Date(now).toISOString(), next_ms: null, ...extra });

  if (!adapter || !rules) return fail("This network isn't supported.");
  const accSnap = await db.collection(C.ACCOUNTS).doc(tid).get();
  if (!accSnap.exists || accSnap.data().sub_account_id !== post.sub_account_id) return fail(`The ${label} account was disconnected before this post went out.`, { error_code: "disconnected" });
  const account = { id: accSnap.id, ...accSnap.data() };
  if (account.status === "needs_reconnect") return fail(account.last_error || `Reconnect the ${label} account, then retry.`, { error_code: "needs_reconnect", reconnect: true });

  let app;
  try {
    app = await config.requireApp(network);
  } catch (err) {
    return fail(err.message, { error_code: "not_configured" });
  }
  const content = contentOf(post);
  const polling = t.status === "processing";
  if (!polling) {
    const errors = model.validateForNetwork(content, network).filter((i) => i.level === "error");
    if (errors.length) return fail(errors.map((i) => i.message).join(" "), { error_code: "invalid" });
    t = { ...t, status: "publishing", attempt_started_at: new Date(now).toISOString() };
    await writeTarget(t);
  }

  try {
    let { token, cred } = await credentials.accessTokenFor(account, { app, adapter, now });
    const ctx = { app, account, token, cred, post: content, state: t.state || null, now };
    const call = () => (polling ? adapter.poll(ctx) : adapter.publish(ctx));
    let result;
    try {
      result = await call();
    } catch (err) {
      if (err?.code !== "bsky_expired") throw err;
      ({ token, cred } = await credentials.accessTokenFor(account, { app, adapter, now, force: true }));
      ctx.token = token;
      ctx.cred = cred;
      result = await call();
    }

    if (result.status === "processing") {
      const started = Number(t.processing_started_ms) || now;
      if (now - started > MAX_PROCESSING_MS) return fail(`${label} took more than 3 hours to process the media, so the post was stopped. Check ${label} and try a smaller file.`, { error_code: "processing_timeout", state: null });
      return { ...t, status: "processing", state: result.state || null, polls: (Number(t.polls) || 0) + 1, processing_started_ms: started, next_ms: now + Math.max(MIN_POLL_MS, Number(result.poll_after_ms) || 30000), error: null };
    }

    const out = {
      ...t,
      status: "published",
      external_id: result.external_id || null,
      permalink: result.permalink || null,
      note: result.note || null,
      published_at: new Date(now).toISOString(),
      error: null,
      error_code: null,
      state: null,
      next_ms: null,
    };
    const fc = model.firstCommentFor(content, network);
    if (fc && rules.first_comment && typeof adapter.comment === "function" && out.external_id) {
      try {
        await adapter.comment(ctx, out.external_id, fc, result);
        out.comment_status = "posted";
      } catch (err) {
        out.comment_status = "failed";
        out.comment_error = (err instanceof SocialError ? err : fromTransport(label, err)).message;
      }
    }
    return out;
  } catch (err) {
    const e = err instanceof SocialError ? err : fromTransport(label, err);
    if (e.reconnect) {
      if (account.credential_id) await credentials.markNeedsReconnect(account.credential_id, e.message, now).catch(() => {});
      return fail(e.message, { error_code: e.code || "reconnect", reconnect: true });
    }
    if (e.code === "timeout" && !polling) {
      return fail(`${label} took too long to answer, so the post may or may not have gone out. Check ${label} before retrying.`, { error_code: "uncertain" });
    }
    if (e.retryable) {
      const attempts = (Number(t.attempts) || 0) + 1;
      const delay = model.retryDelayMs(attempts);
      if (delay === null) return fail(`${e.message.replace(/ It will be retried automatically\.$/, "")} Gave up after ${attempts} tries.`, { error_code: e.code || "retries_exhausted", attempts });
      return { ...t, status: polling ? "processing" : "retrying", attempts, next_ms: now + delay, error: e.message, error_code: e.code || null };
    }
    return fail(e.message, { error_code: e.code || "rejected" });
  }
}

/** The person who made the post hears that it did not go out everywhere (bell and email). Never throws. */
async function tellAuthor(post, targets, sum, at) {
  if (!post.created_by) return;
  const failed = Object.values(targets).filter((t) => t.status === "failed");
  const names = [...new Set(failed.map((t) => model.RULES[t.network]?.label || t.network))].join(", ");
  const sub = await db.collection("SubAccount").doc(String(post.sub_account_id)).get().catch(() => null);
  await require("../../apps/fb/notify.cjs") /* VPS: was ../lib/notify */.writeNotification(post.created_by, {
    type: "social_post_failed",
    title: `Your post ${sum.published ? "did not go out everywhere" : "did not go out"}: ${names}`,
    body: [String(post.text || "").replace(/\s+/g, " ").trim().slice(0, 80), failed[0]?.error || ""].filter(Boolean).join(" · ").slice(0, 300),
    link: `/account/${post.sub_account_id}/marketing?tab=social`,
    sub_account_id: post.sub_account_id || null, sub_account_name: sub?.exists ? sub.data().name || "" : "", agency_id: post.agency_id || null,
    record_id: post.id,
  }, `social_post_failed_${post.id}_${at}_${post.created_by}`);
}

/**
 * Publishes / polls everything due on one post. Safe to call from several places at once (only the lease holder
 * works). Returns { claimed, status }.
 */
async function processPost(postId, { now = deps.now(), owner = crypto.randomBytes(8).toString("hex") } = {}) {
  const post = await claim(postId, { now, owner });
  if (!post) return { claimed: false };
  const ref = db.collection(C.POSTS).doc(postId);
  const targets = { ...(post.targets || {}) };
  for (const [tid, t0] of Object.entries(targets)) {
    if (model.TARGET_FINAL.has(t0.status)) continue;
    if (t0.status === "publishing") {
      const label = model.RULES[t0.network]?.label || t0.network;
      targets[tid] = { ...t0, status: "failed", error: `Publishing to ${label} was interrupted, so it may or may not have gone out. Check ${label} before retrying.`, error_code: "interrupted", next_ms: null, failed_at: new Date(now).toISOString() };
      await ref.update({ [`targets.${tid}`]: targets[tid] });
      continue;
    }
    if (Number(t0.next_ms) > now) continue;
    const writeTarget = (t) => ref.update({ [`targets.${tid}`]: t });
    let t;
    try {
      t = await runTarget(post, tid, t0, now, writeTarget);
    } catch (err) {
      // Never leave a target "publishing" because of our own bug: record it as failed.
      t = { ...t0, status: "failed", error: `Publishing failed unexpectedly: ${String(err?.message || err).slice(0, 160)}`, error_code: "internal", next_ms: null };
    }
    targets[tid] = t;
    await writeTarget(t);
  }
  const sum = model.summarizeTargets(targets);
  const iso = new Date(now).toISOString();
  const patch = {
    status: sum.status,
    due_ms: sum.active ? Math.max(Number(sum.nextMs) || now, now + 5000) : null,
    lease_until_ms: 0,
    lease_owner: null,
    published_count: sum.published,
    failed_count: sum.failed,
    updated_at: iso,
  };
  if (sum.published && !post.first_published_at) patch.first_published_at = iso;
  if (!sum.active) patch.completed_at = iso;
  await ref.update(patch);
  if (!sum.active && sum.failed) await tellAuthor(post, targets, sum, iso);
  return { claimed: true, status: sum.status, published: sum.published, failed: sum.failed };
}

/** Sweep: every post that is due, oldest first, within a time budget. */
async function publishDue({ now = deps.now(), limit = 25, budgetMs = 7 * 60 * 1000 } = {}) {
  const started = Date.now();
  const snap = await db.collection(C.POSTS).where("due_ms", "<=", now).orderBy("due_ms").limit(limit).get();
  const results = [];
  for (const d of snap.docs) {
    if (Date.now() - started > budgetMs) break;
    try {
      results.push({ id: d.id, ...(await processPost(d.id, { now })) });
    } catch (err) {
      console.error(`[social] post ${d.id} failed to process:`, err?.message || err);
    }
  }
  return results;
}

module.exports = { claim, processPost, publishDue, runTarget, LEASE_MS, MAX_PROCESSING_MS, deps };
