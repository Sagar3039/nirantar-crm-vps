/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/features.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Evergreen Queue, Recurring Post and RSS feed to posts: the parts of the Social Planner that create posts on a
 * schedule. All three only CREATE SocialPost documents (status "scheduled" or "draft"); the publishing engine
 * (publisher.js) sends them like any other post. Each created post has a deterministic id, so a sweep that runs twice
 * (or two sweeps at once) can never create the same post twice:
 *   evg_<categoryId>_<slotMs>      one post per Evergreen category time slot
 *   rec_<seriesId>_<occurrenceMs>  one post per occurrence of a Recurring Post
 *   SocialRssItem/<feedId>_<hash(guid)>  claimed with create() before an RSS item becomes a post
 * Times are wall-clock times in the sub-account's time zone (IST unless the sub-account says otherwise).
 */
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const http = require("./http.cjs") /* VPS: was ./http */;
const model = require("./model.cjs") /* VPS: was ./model */;
const { C, sha } = require("./store.cjs") /* VPS: was ./store */;
const { loadAccounts, targetsFor, PostError } = require("./posts.cjs") /* VPS: was ./posts */;

const LOOKAHEAD_MS = 2 * 60 * 1000; // create the post a little before it is due, so the engine sends it on time
const FEED_INTERVAL_MS = 30 * 60 * 1000;
const FEED_RETRY_MS = 60 * 60 * 1000;
const FEED_MAX_BYTES = 3000000;

const deps = {
  assertPublicUrl: (url) => require("../../aiAgents/vendor/aiAgents.cjs") /* VPS: was ../growth/aiAgents */.assertPublicUrl(url),
};

const isAlreadyExists = (err) => err?.code === 6 || err?.code === "already-exists" || /ALREADY_EXISTS/i.test(String(err?.message || ""));

const contentOf = (p) => ({ text: p.text || "", media: p.media || [], link: p.link || "", overrides: p.overrides || {} });

function childDoc(base, { accounts, whenMs, source, sourceRef, tz, now, extra = {} }) {
  const iso = new Date(now).toISOString();
  return {
    sub_account_id: base.sub_account_id,
    agency_id: base.agency_id || null,
    ...contentOf(base),
    account_ids: accounts.map((a) => a.id),
    networks: [...new Set(accounts.map((a) => a.network))],
    status: "scheduled",
    scheduled_ms: whenMs,
    scheduled_at: new Date(whenMs).toISOString(),
    timezone: tz,
    due_ms: whenMs,
    targets: targetsFor(accounts, whenMs),
    lease_until_ms: 0,
    lease_owner: null,
    source,
    source_ref: sourceRef,
    published_count: 0,
    failed_count: 0,
    created_by: base.created_by || null,
    created_by_name: base.created_by_name || null,
    created_at: iso,
    updated_at: iso,
    ...extra,
  };
}

async function usableAccounts(subId, ids) {
  try {
    return (await loadAccounts(subId, ids, { connectedOnly: false })).filter((a) => a.status !== "needs_reconnect");
  } catch {
    // Some were disconnected since: keep the ones still here.
    const out = [];
    for (const id of ids || []) {
      try {
        out.push(...(await loadAccounts(subId, [id], { connectedOnly: true })));
      } catch { /* gone */ }
    }
    return out;
  }
}

// ---- Evergreen ----------------------------------------------------------------------------------

function cleanCategory(input) {
  const name = String(input?.name || "").trim().slice(0, 80);
  if (!name) throw new PostError("Give the category a name.");
  const slots = model.normalizeSlots(input?.slots);
  if (!slots.length) throw new PostError("Add at least one time slot (a weekday and a time).");
  const color = /^#[0-9a-f]{6}$/i.test(String(input?.color || "")) ? input.color : "#6366f1";
  return { name, color, slots, recycle: input?.recycle !== false, active: input?.active !== false, account_ids: Array.isArray(input?.account_ids) ? input.account_ids.map(String).slice(0, model.MAX_ACCOUNTS_PER_POST) : [] };
}

async function saveCategory(who, input, { tz, now = Date.now() } = {}) {
  const c = cleanCategory(input);
  const accounts = await loadAccounts(who.subAccountId, c.account_ids, { connectedOnly: false });
  if (!accounts.length) throw new PostError("Choose the accounts this category posts to.");
  const ref = input?.id ? db.collection(C.CATEGORIES).doc(String(input.id)) : db.collection(C.CATEGORIES).doc();
  let existing = null;
  if (input?.id) {
    const snap = await ref.get();
    if (!snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new PostError("That category wasn't found.");
    existing = snap.data();
  }
  const iso = new Date(now).toISOString();
  const doc = {
    ...(existing || { created_at: iso, created_by: who.uid || null, last_run_at: null }),
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    ...c,
    account_ids: accounts.map((a) => a.id),
    networks: [...new Set(accounts.map((a) => a.network))],
    timezone: tz,
    next_slot_ms: c.active ? model.nextSlotMs(c.slots, now, tz) : null,
    last_error: null,
    updated_at: iso,
  };
  await ref.set(doc);
  return { id: ref.id, next_slot_ms: doc.next_slot_ms };
}

/** Deleting a category moves its library posts to Drafts (nothing is lost). */
async function deleteCategory(who, id) {
  const ref = db.collection(C.CATEGORIES).doc(String(id || ""));
  const snap = id ? await ref.get() : null;
  if (!snap || !snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new PostError("That category wasn't found.");
  const posts = await db.collection(C.POSTS).where("category_id", "==", snap.id).get();
  let moved = 0;
  for (const d of posts.docs) {
    if (d.data().sub_account_id !== who.subAccountId) continue;
    if (["queued", "used"].includes(d.data().status)) {
      await d.ref.update({ status: "draft", category_id: null, draft_note: `Was in the Evergreen category "${snap.data().name}", which was deleted.` });
      moved++;
    }
  }
  await ref.delete();
  return { ok: true, moved };
}

/** Publishes the next library post of every category whose time slot has come. */
async function runEvergreen({ now = Date.now(), limit = 50 } = {}) {
  const snap = await db.collection(C.CATEGORIES).where("next_slot_ms", "<=", now + LOOKAHEAD_MS).limit(limit).get();
  const created = [];
  for (const d of snap.docs) {
    const cat = { id: d.id, ...d.data() };
    const slotMs = Number(cat.next_slot_ms);
    const tz = model.resolveTimeZone(cat.timezone);
    const next = model.nextSlotMs(cat.slots || [], slotMs, tz);
    const catRef = db.collection(C.CATEGORIES).doc(cat.id);
    const advance = (extra) => db.runTransaction(async (tx) => {
      const cur = await tx.get(catRef);
      if (!cur.exists || Number(cur.data().next_slot_ms) !== slotMs) return;
      tx.update(catRef, { next_slot_ms: cur.data().active === false ? null : next, last_run_at: new Date(now).toISOString(), ...extra });
    });
    if (cat.active === false) {
      await advance({});
      continue;
    }
    const pool = (await db.collection(C.POSTS).where("category_id", "==", cat.id).get()).docs
      .map((x) => ({ id: x.id, ...x.data() }))
      .filter((p) => p.sub_account_id === cat.sub_account_id);
    const pick = model.pickEvergreenPost(pool, { recycle: cat.recycle !== false });
    if (!pick) {
      await advance({ last_error: "The queue is empty: add posts to this category." });
      continue;
    }
    const accounts = await usableAccounts(cat.sub_account_id, cat.account_ids);
    if (!accounts.length) {
      await advance({ last_error: "None of this category's accounts is connected any more." });
      continue;
    }
    const childRef = db.collection(C.POSTS).doc(`evg_${cat.id}_${slotMs}`);
    const pickRef = db.collection(C.POSTS).doc(pick.id);
    const made = await db.runTransaction(async (tx) => {
      const cur = await tx.get(catRef);
      const item = await tx.get(pickRef);
      const already = await tx.get(childRef);
      if (!cur.exists || Number(cur.data().next_slot_ms) !== slotMs || already.exists || !item.exists || item.data().status !== "queued") return false;
      tx.create(childRef, childDoc(item.data(), { accounts, whenMs: slotMs, source: "evergreen", sourceRef: { category_id: cat.id, post_id: pick.id }, tz, now }));
      const count = (Number(item.data().publish_count) || 0) + 1;
      tx.update(pickRef, { last_queued_ms: now, publish_count: count, ...(cat.recycle === false ? { status: "used" } : {}) });
      tx.update(catRef, { next_slot_ms: next, last_run_at: new Date(now).toISOString(), last_error: null });
      return true;
    });
    if (made) created.push(childRef.id);
  }
  return created;
}

// ---- Recurring ----------------------------------------------------------------------------------

/** Creates the next occurrence of every Recurring Post that is coming up. */
async function runRecurring({ now = Date.now(), limit = 50 } = {}) {
  const snap = await db.collection(C.POSTS).where("recurrence_next_ms", "<=", now + LOOKAHEAD_MS).limit(limit).get();
  const created = [];
  for (const d of snap.docs) {
    const series = { id: d.id, ...d.data() };
    if (series.status !== "recurring" || !series.recurrence) continue;
    const occ = Number(series.recurrence_next_ms);
    const tz = model.resolveTimeZone(series.timezone);
    const rule = series.recurrence;
    const count = (Number(series.occurrences_created) || 0) + 1;
    const next = model.nextOccurrence(rule, occ, tz);
    const ended = (rule.count && count >= rule.count) || next === null;
    const accounts = await usableAccounts(series.sub_account_id, series.account_ids);
    const seriesRef = db.collection(C.POSTS).doc(series.id);
    const childRef = db.collection(C.POSTS).doc(`rec_${series.id}_${occ}`);
    const made = await db.runTransaction(async (tx) => {
      const cur = await tx.get(seriesRef);
      const already = await tx.get(childRef);
      if (!cur.exists || Number(cur.data().recurrence_next_ms) !== occ || cur.data().status !== "recurring") return false;
      if (!already.exists && accounts.length) {
        tx.create(childRef, childDoc(cur.data(), { accounts, whenMs: occ, source: "recurring", sourceRef: { series_id: series.id, occurrence: count }, tz, now, extra: { series_id: series.id } }));
      }
      tx.update(seriesRef, {
        occurrences_created: count,
        recurrence_next_ms: ended ? null : next,
        scheduled_ms: ended ? occ : next,
        scheduled_at: new Date(ended ? occ : next).toISOString(),
        status: ended ? "ended" : "recurring",
        last_error: accounts.length ? null : "None of this post's accounts is connected any more, so an occurrence was skipped.",
        updated_at: new Date(now).toISOString(),
      });
      return !already.exists && accounts.length > 0;
    });
    if (made) created.push(childRef.id);
  }
  return created;
}

// ---- RSS ----------------------------------------------------------------------------------------

function cleanFeed(input) {
  const url = String(input?.url || "").trim();
  if (!model.isHttpUrl(url)) throw new PostError("Enter the feed's address, starting with https://");
  const mode = input?.mode === "schedule" ? "schedule" : "draft";
  const delay = Math.round(Number(input?.delay_minutes));
  const maxPer = Math.round(Number(input?.max_per_poll));
  return {
    name: String(input?.name || "").trim().slice(0, 80) || new URL(url).hostname,
    url,
    mode,
    template: typeof input?.template === "string" && input.template.trim() ? input.template.slice(0, 2000) : model.DEFAULT_FEED_TEMPLATE,
    include_image: input?.include_image !== false,
    delay_minutes: Number.isFinite(delay) && delay >= 0 && delay <= 10080 ? delay : 15,
    max_per_poll: Number.isFinite(maxPer) && maxPer >= 1 && maxPer <= 10 ? maxPer : 3,
    active: input?.active !== false,
    account_ids: Array.isArray(input?.account_ids) ? input.account_ids.map(String).slice(0, model.MAX_ACCOUNTS_PER_POST) : [],
  };
}

async function saveFeed(who, input, { tz, now = Date.now() } = {}) {
  const f = cleanFeed(input);
  try {
    await deps.assertPublicUrl(f.url);
  } catch (err) {
    throw new PostError(err?.message || "That feed address can't be used.");
  }
  const accounts = await loadAccounts(who.subAccountId, f.account_ids, { connectedOnly: false });
  if (!accounts.length) throw new PostError("Choose the accounts the feed's posts go to.");
  const ref = input?.id ? db.collection(C.FEEDS).doc(String(input.id)) : db.collection(C.FEEDS).doc();
  let existing = null;
  if (input?.id) {
    const snap = await ref.get();
    if (!snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new PostError("That feed wasn't found.");
    existing = snap.data();
  }
  const iso = new Date(now).toISOString();
  const urlChanged = !existing || existing.url !== f.url;
  await ref.set({
    ...(existing || { created_at: iso, created_by: who.uid || null, items_created: 0, last_polled_at: null }),
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    ...f,
    account_ids: accounts.map((a) => a.id),
    networks: [...new Set(accounts.map((a) => a.network))],
    timezone: tz,
    seeded: urlChanged ? false : existing.seeded === true,
    next_poll_ms: f.active ? now : null,
    last_error: urlChanged ? null : existing?.last_error || null,
    updated_at: iso,
  });
  return { id: ref.id };
}

async function deleteFeed(who, id) {
  const ref = db.collection(C.FEEDS).doc(String(id || ""));
  const snap = id ? await ref.get() : null;
  if (!snap || !snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new PostError("That feed wasn't found.");
  await ref.delete();
  return { ok: true };
}

/** Fetches one feed and turns new items into posts. Returns { created: [postIds], seen }. */
async function pollFeed(feed, { now = Date.now() } = {}) {
  const ref = db.collection(C.FEEDS).doc(feed.id);
  const iso = new Date(now).toISOString();
  let items;
  try {
    await deps.assertPublicUrl(feed.url);
    const res = await http.request({ url: feed.url, headers: { Accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5", "User-Agent": "NirantarSocialPlanner/1.0 (+RSS)" }, timeoutMs: 15000 });
    if (!res.ok) throw new Error(`The feed answered HTTP ${res.status}.`);
    if (res.text.length > FEED_MAX_BYTES) throw new Error("The feed is too large (over 3 MB).");
    items = model.parseFeed(res.text);
    if (!items.length && !/<(rss|feed|rdf)/i.test(res.text.slice(0, 2000))) throw new Error("That address doesn't look like an RSS or Atom feed.");
  } catch (err) {
    await ref.update({ last_error: String(err?.message || "The feed couldn't be read.").slice(0, 300), last_polled_at: iso, next_poll_ms: now + FEED_RETRY_MS });
    return { created: [], error: err?.message || "failed" };
  }
  const tz = model.resolveTimeZone(feed.timezone);
  const first = feed.seeded !== true;
  // Oldest first among the new items, so posts go out in the order they were published.
  const fresh = [];
  for (const item of items) {
    const itemRef = db.collection(C.FEED_ITEMS).doc(`${feed.id}_${sha(item.guid, 32)}`);
    const seen = await itemRef.get();
    if (!seen.exists) fresh.push({ item, itemRef });
  }
  const take = first ? fresh.slice(0, 1) : fresh.slice(0, feed.max_per_poll || 3);
  if (first) {
    // On the first read the feed's back catalogue is remembered as seen; only its newest item becomes a post.
    for (const { item, itemRef } of fresh.slice(1)) await itemRef.set({ feed_id: feed.id, sub_account_id: feed.sub_account_id, guid: item.guid.slice(0, 500), post_id: null, skipped: "existing_on_first_read", created_at: iso });
  }
  const accounts = await usableAccounts(feed.sub_account_id, feed.account_ids);
  const created = [];
  for (const [i, { item, itemRef }] of take.reverse().entries()) {
    try {
      await itemRef.create({ feed_id: feed.id, sub_account_id: feed.sub_account_id, guid: item.guid.slice(0, 500), post_id: null, created_at: iso });
    } catch (err) {
      if (isAlreadyExists(err)) continue;
      throw err;
    }
    const content = {
      text: model.renderFeedTemplate(feed.template, item),
      media: feed.include_image && item.image ? model.cleanMedia([{ url: item.image, type: "image", name: "feed image" }]) : [],
      link: item.link || "",
      overrides: {},
    };
    const networks = [...new Set(accounts.map((a) => a.network))];
    const check = model.validatePost(content, networks);
    const problems = Object.entries(check.byNetwork).flatMap(([n, list]) => list.filter((x) => x.level === "error").map((x) => `${model.RULES[n].label}: ${x.message}`));
    const schedule = feed.mode === "schedule" && accounts.length && !problems.length;
    const whenMs = now + (Number(feed.delay_minutes) || 0) * 60000 + i * 5 * 60000;
    const postRef = db.collection(C.POSTS).doc(`rss_${feed.id}_${sha(item.guid, 20)}`);
    const base = { sub_account_id: feed.sub_account_id, agency_id: feed.agency_id || null, ...content, created_by: feed.created_by || null, created_by_name: "RSS feed" };
    const doc = schedule
      ? childDoc(base, { accounts, whenMs, source: "rss", sourceRef: { feed_id: feed.id, guid: item.guid.slice(0, 500), item_link: item.link || null }, tz, now })
      : {
        ...childDoc(base, { accounts, whenMs, source: "rss", sourceRef: { feed_id: feed.id, guid: item.guid.slice(0, 500), item_link: item.link || null }, tz, now }),
        status: "draft",
        due_ms: null,
        targets: {},
        draft_note: feed.mode === "schedule" ? `Not scheduled automatically: ${problems.join(" ") || "no connected accounts."}` : `New item from the feed "${feed.name}".`,
      };
    await postRef.set(doc);
    await itemRef.update({ post_id: postRef.id });
    created.push(postRef.id);
  }
  await ref.update({
    seeded: true,
    last_polled_at: iso,
    last_error: null,
    next_poll_ms: feed.active === false ? null : now + FEED_INTERVAL_MS,
    items_created: (Number(feed.items_created) || 0) + created.length,
  });
  return { created, seen: items.length };
}

async function runFeeds({ now = Date.now(), limit = 20 } = {}) {
  const snap = await db.collection(C.FEEDS).where("next_poll_ms", "<=", now).limit(limit).get();
  const out = [];
  for (const d of snap.docs) {
    try {
      out.push({ id: d.id, ...(await pollFeed({ id: d.id, ...d.data() }, { now })) });
    } catch (err) {
      console.error(`[social] feed ${d.id} failed:`, err?.message || err);
    }
  }
  return out;
}

async function loadOwnFeed(subId, id) {
  const snap = await db.collection(C.FEEDS).doc(String(id || "")).get();
  if (!snap.exists || snap.data().sub_account_id !== subId) throw new PostError("That feed wasn't found.");
  return { id: snap.id, ...snap.data() };
}

module.exports = {
  saveCategory,
  deleteCategory,
  runEvergreen,
  runRecurring,
  saveFeed,
  deleteFeed,
  pollFeed,
  runFeeds,
  loadOwnFeed,
  cleanCategory,
  cleanFeed,
  deps,
  LOOKAHEAD_MS,
};
