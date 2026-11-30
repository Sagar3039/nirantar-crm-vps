/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/agency/ideas.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Suggestions board: product ideas from everyone who uses the CRM, seen and voted on across the whole platform. Only the
 * `ideas` callable (ideasApi.js) reads and writes these collections; firestore.rules refuses every browser access.
 *
 *   Idea/{id}              the post. Fields people may see: title, body, category, status, tags, votes, comment_count,
 *                          created_by_name, created_at, updated_at, pinned, official_reply, release, screenshots,
 *                          status_history. Team only: priority, assignee, page_path, app_version, hidden_reason.
 *                          Server only: created_by (uid), board, keywords, title_key, trend.
 *   IdeaVote/{id}_{uid}    one person's vote and "tell me" switch for one post: { idea_id, uid, vote, follow, voted_at }
 *   IdeaComment/{id}       { idea_id, body, created_by, created_by_name, team, created_at, deleted_at }
 *   IdeaNote/{id}          internal notes of the team (ideasTeam.js), never sent to users
 *   IdeaTag/{tag}          how many posts on the board carry a keyword (the popular keywords list)
 *
 * Privacy: people from every company read the board, so nobody's e-mail, agency, sub-account or uid ever leaves this
 * file. An author is their display name or "A user"; e-mail addresses and phone numbers typed into a post are removed
 * (suggestionModel.maskPersonal).
 *
 * Documents written before the board grew (voter_uids array, statuses open / done / declined, no `schema`) are upgraded
 * the first time the board is opened (ensureReady) and whenever one is touched (loadIdea).
 */
const M = require("./suggestionModel.cjs") /* VPS: was ./suggestionModel */;

const { IdeaError, bad, LIMITS } = M;

const SCAN_BATCH = 40;
const MAX_SCAN = 400;
const SEARCH_CANDIDATES = 200;
const SIMILAR_CANDIDATES = 80;
const COMMENT_PAGE = 30;
/** People told about one status change or team reply, at most. */
const MAX_NOTIFIED = 500;
const READY_FOR_MS = 10 * 60 * 1000;

const idOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const notFound = () => new IdeaError("not-found", "This suggestion no longer exists.");
const uniq = (list) => [...new Set(list)];

function createIdeasService({ db, now = () => Date.now(), notifier = null, files = null }) {
  const col = (n) => db.collection(n);
  const ideas = () => col("Idea");
  const iso = (ms = now()) => new Date(ms).toISOString();
  const voteRef = (ideaId, uid) => col("IdeaVote").doc(`${ideaId}_${uid}`);
  const tagRef = (tag) => col("IdeaTag").doc(tag);
  const readAll = async (refs) => (!refs.length ? [] : typeof db.getAll === "function" ? db.getAll(...refs) : Promise.all(refs.map((r) => r.get())));

  // ------------------------------------------------------------ older documents ----

  const isLegacy = (d) => d?.schema !== M.SCHEMA;

  /** The current shape of a document of any age. Pure: nothing is written. */
  function normalizeIdea(d) {
    if (!isLegacy(d)) return d;
    const { voter_uids: voters, created_by_agency_id: _agency, ...rest } = d;
    const created = typeof d.created_at === "string" ? d.created_at : iso(0);
    const updated = typeof d.updated_at === "string" ? d.updated_at : created;
    const status = M.normalizeStatus(d.status);
    const votes = Math.max(0, Math.floor(Number(d.votes) || 0), Array.isArray(voters) ? uniq(voters).length : 0);
    const tags = Array.isArray(d.tags) ? d.tags.map(M.normalizeTag).filter(Boolean).slice(0, LIMITS.tags) : [];
    const title = M.plainText(d.title).slice(0, LIMITS.titleMax) || "Untitled";
    const body = M.plainText(d.body, { multiline: true }).slice(0, LIMITS.bodyMax);
    return {
      ...rest,
      schema: M.SCHEMA,
      board: M.BOARDS.includes(d.board) ? d.board : "live",
      title, body, tags,
      title_key: M.titleKey(title),
      keywords: M.keywordsFor({ title, tags, body }),
      category: M.normalizeCategory(d.category),
      status,
      status_history: Array.isArray(d.status_history) && d.status_history.length
        ? d.status_history
        : [{ status: "new", at: created, note: "" }, ...(status === "new" ? [] : [{ status, at: updated, note: "" }])],
      votes,
      trend: M.addHeat(null, Date.parse(created) || now(), Math.max(votes, 1)),
      comment_count: Math.max(0, Math.floor(Number(d.comment_count) || 0)),
      pinned: d.pinned === true,
      created_by: d.created_by || null,
      created_by_name: M.publicName(d.created_by_name) || null,
      created_at: created,
      updated_at: updated,
    };
  }

  /** Writes the current shape of one older document: the vote list becomes one IdeaVote document per person. */
  async function upgradeIdea(id) {
    return db.runTransaction(async (tx) => {
      const ref = ideas().doc(id);
      const snap = await tx.get(ref);
      if (!snap.exists || !isLegacy(snap.data())) return false;
      const d = snap.data();
      const next = normalizeIdea(d);
      const people = uniq([...(Array.isArray(d.voter_uids) ? d.voter_uids : []), ...(d.created_by ? [d.created_by] : [])].filter(idOk)).slice(0, 400);
      const voted = new Set(Array.isArray(d.voter_uids) ? d.voter_uids : []);
      const tagSnaps = next.board === "live" ? await Promise.all(next.tags.map((t) => tx.get(tagRef(t)))) : [];
      for (const uid of people) {
        tx.set(voteRef(id, uid), { idea_id: id, uid, vote: voted.has(uid), follow: true, voted_at: voted.has(uid) ? next.created_at : null });
      }
      writeTagCounts(tx, tagSnaps, 1);
      tx.set(ref, next);
      return true;
    });
  }

  /** Upgrades every older document (functions/scripts and the first visit to the board). Returns how many. */
  async function upgradeAll({ max = 2000, pageSize = 200 } = {}) {
    let upgraded = 0;
    let after = null;
    for (let seen = 0; seen < max;) {
      let q = ideas().orderBy("__name__").limit(pageSize);
      if (after) q = q.startAfter(after);
      const snap = await q.get();
      for (const d of snap.docs) if (isLegacy(d.data()) && await upgradeIdea(d.id)) upgraded += 1;
      seen += snap.docs.length;
      if (snap.docs.length < pageSize) return { upgraded, complete: true };
      after = snap.docs[snap.docs.length - 1].id;
    }
    return { upgraded, complete: false };
  }

  let readyUntil = 0;
  /**
   * Before a list is read: upgrade what is left of the old shape. The whole collection is gone through once (a marker in
   * SystemSettings/suggestions_board remembers it); after that only posts in the old "open" status are looked for, in
   * case a function instance from before the release wrote one. Checked at most every ten minutes per instance.
   */
  async function ensureReady() {
    if (now() < readyUntil) return;
    const marker = col("SystemSettings").doc("suggestions_board");
    const snap = await marker.get();
    if (!snap.exists || Number(snap.data().schema) < M.SCHEMA) {
      const r = await upgradeAll();
      if (r.complete) await marker.set({ schema: M.SCHEMA, upgraded_at: iso(), upgraded: r.upgraded });
    } else {
      const late = await ideas().where("status", "==", "open").limit(50).get();
      for (const d of late.docs) await upgradeIdea(d.id);
    }
    readyUntil = now() + READY_FOR_MS;
  }

  async function loadIdea(ideaId) {
    if (!idOk(ideaId)) throw bad("Choose a suggestion.");
    const ref = ideas().doc(ideaId);
    let snap = await ref.get();
    if (!snap.exists) throw notFound();
    if (isLegacy(snap.data()) && await upgradeIdea(ideaId)) snap = await ref.get();
    return { id: ideaId, ref, ...normalizeIdea(snap.data()) };
  }

  // ------------------------------------------------------------------ keywords list ----

  /** Adds `delta` to the counters read in this transaction (tagSnaps: IdeaTag snapshots). */
  function writeTagCounts(tx, tagSnaps, delta) {
    for (const s of tagSnaps) {
      const count = Math.max(0, (s.exists ? Number(s.data().count) || 0 : 0) + delta);
      tx.set(tagRef(s.id), { tag: s.id, count, updated_at: iso() });
    }
  }
  /** Counters for a change of a post's tags and / or of it being on the board. Reads now, returns the write. */
  async function tagChange(tx, before, after) {
    const had = before && before.board === "live" ? before.tags || [] : [];
    const has = after && after.board === "live" ? after.tags || [] : [];
    const added = has.filter((t) => !had.includes(t));
    const removed = had.filter((t) => !has.includes(t));
    const addSnaps = await Promise.all(added.map((t) => tx.get(tagRef(t))));
    const removeSnaps = await Promise.all(removed.map((t) => tx.get(tagRef(t))));
    return () => { writeTagCounts(tx, addSnaps, 1); writeTagCounts(tx, removeSnaps, -1); };
  }

  async function popularTags({ limit = 30 } = {}) {
    await ensureReady();
    const snap = await col("IdeaTag").orderBy("count", "desc").limit(Math.max(1, Math.min(60, limit))).get();
    const tags = snap.docs.map((d) => ({ tag: d.data().tag || d.id, count: Number(d.data().count) || 0 })).filter((t) => t.count > 0);
    return { tags: tags.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)) };
  }

  // ------------------------------------------------------------------ what people see ----

  const authorOf = (d) => M.publicName(d.created_by_name) || M.ANONYMOUS;
  const canEdit = (d, viewer) => Boolean(d.created_by) && d.created_by === viewer.uid && d.board === "live" && M.EDITABLE_STATUSES.includes(d.status);

  /** One row of the board. `mark`: the viewer's IdeaVote data (or null). Never a uid, e-mail, agency or account. */
  function present(d, viewer, mark = null, { full = false } = {}) {
    const body = d.body || "";
    return {
      id: d.id,
      title: d.title,
      body: full || body.length <= 280 ? body : `${body.slice(0, 280).trimEnd()}…`,
      category: d.category,
      status: d.status,
      tags: d.tags || [],
      votes: Number(d.votes) || 0,
      voted: mark?.vote === true,
      following: mark?.follow === true,
      mine: Boolean(d.created_by) && d.created_by === viewer.uid,
      can_edit: canEdit(d, viewer),
      author: authorOf(d),
      comment_count: Number(d.comment_count) || 0,
      pinned: d.pinned === true,
      answered: Boolean(d.official_reply?.body),
      screenshot_count: (d.screenshots || []).length,
      hidden: d.board === "hidden",
      merged: d.board === "merged",
      created_at: d.created_at,
      updated_at: d.updated_at,
    };
  }

  function presentFull(d, viewer, mark) {
    return {
      ...present(d, viewer, mark, { full: true }),
      status_history: (d.status_history || []).map((h) => ({ status: M.normalizeStatus(h.status), at: h.at, note: h.note || "" })),
      official_reply: d.official_reply?.body ? { body: d.official_reply.body, at: d.official_reply.at } : null,
      release: d.release && (d.release.version || d.release.url) ? { version: d.release.version || "", url: d.release.url || "" } : null,
      screenshots: (d.screenshots || []).map((s) => ({ url: s.url, width: s.width || null, height: s.height || null })),
    };
  }

  async function presentList(docs, viewer) {
    const marks = new Map((await readAll(docs.map((d) => voteRef(d.id, viewer.uid)))).filter((s) => s.exists).map((s) => [s.data().idea_id, s.data()]));
    return docs.map((d) => present(d, viewer, marks.get(d.id) || null));
  }

  // ------------------------------------------------------------------ lists ----

  const docOf = (s) => ({ id: s.id, ...normalizeIdea(s.data()) });

  /** Filters the query itself did not apply. */
  function passes(d, p, words = null) {
    if (p.status === "open" ? !M.OPEN_STATUSES.includes(d.status) : p.status && d.status !== p.status) return false;
    if (p.category && d.category !== p.category) return false;
    if (p.tag && !(d.tags || []).includes(p.tag)) return false;
    if (p.priority && (d.priority || "none") !== p.priority) return false;
    if (p.assignee && d.assignee !== p.assignee) return false;
    if (words && words.length && M.matchIdea(d, words).coverage < 1) return false;
    return true;
  }

  /**
   * Pages through a query, highest / newest first, until `limit` posts are found, reading at most MAX_SCAN documents.
   * `resolve(snapshots)` turns one batch into posts (null = left out). The cursor is the last document looked at, so the
   * next page carries on right after it.
   */
  async function scan(base, field, cursor, limit, resolve) {
    const out = [];
    let after = cursor;
    let scanned = 0;
    for (;;) {
      let q = base.orderBy(field, "desc").orderBy("__name__", "desc");
      if (after) q = q.startAfter(after[0], after[1]);
      const snap = await q.limit(SCAN_BATCH).get();
      const found = await resolve(snap.docs);
      for (let i = 0; i < snap.docs.length; i++) {
        after = [snap.docs[i].data()[field] ?? 0, snap.docs[i].id];
        if (found[i]) out.push(found[i]);
        if (out.length >= limit) return { docs: out, next: M.encodeCursor(after) };
      }
      scanned += snap.docs.length;
      if (snap.docs.length < SCAN_BATCH) return { docs: out, next: null };
      if (scanned >= MAX_SCAN) return { docs: out, next: M.encodeCursor(after) };
    }
  }

  /** Posts whose keywords contain any of the search words (the `limit` with the most votes). */
  async function searchDocs(text, board, limit = SEARCH_CANDIDATES) {
    const list = M.searchWords(text);
    if (!list.length) return [];
    const snap = await ideas().where("board", "==", board).where("keywords", "array-contains-any", M.searchTokens(list))
      .orderBy("votes", "desc").limit(limit).get();
    return snap.docs.map(docOf);
  }

  /** The documents of one page: { docs, next }. p: suggestionModel.listParams. Shared by the board and the team console. */
  async function findDocs(p, viewer) {
    const words = p.search ? M.searchWords(p.search) : null;
    const field = M.SORTS[p.sort] || "trend";
    const filtered = (keep) => (snaps) => snaps.map((s) => { const d = docOf(s); return keep(d) ? d : null; });
    if (p.scope === "mine") {
      return scan(ideas().where("created_by", "==", viewer.uid), "created_at", p.cursor, p.limit, filtered((d) => d.board !== "deleted" && passes(d, p, words)));
    }
    if (p.scope === "voted") {
      return scan(col("IdeaVote").where("uid", "==", viewer.uid).where("vote", "==", true), "voted_at", p.cursor, p.limit, async (snaps) => {
        const docs = await readAll(snaps.map((s) => ideas().doc(s.data().idea_id)));
        return docs.map((s) => { const d = s.exists ? docOf(s) : null; return d && d.board === "live" && passes(d, p, words) ? d : null; });
      });
    }
    if (p.search) {
      if (!words.length) return { docs: [], next: null };
      const ranked = M.rankIdeas((await searchDocs(p.search, p.board)).filter((d) => passes(d, p)), words, { phrase: p.search }).map((x) => x.d);
      if (p.sort) ranked.sort((a, b) => (a[field] === b[field] ? 0 : a[field] < b[field] ? 1 : -1));
      const from = p.cursor && p.cursor[0] === "s" ? Math.max(0, Math.floor(Number(p.cursor[1])) || 0) : 0;
      return { docs: ranked.slice(from, from + p.limit), next: from + p.limit < ranked.length ? M.encodeCursor(["s", from + p.limit]) : null };
    }
    // One extra filter goes into the query (each has its index), the others are checked while reading.
    let base = ideas().where("board", "==", p.board);
    if (p.tag) base = base.where("tags", "array-contains", p.tag);
    else if (p.status && p.status !== "open") base = base.where("status", "==", p.status);
    else if (p.category) base = base.where("category", "==", p.category);
    return scan(base, field, p.cursor, p.limit, filtered((d) => passes(d, p)));
  }

  async function list({ viewer, data = {} }) {
    await ensureReady();
    const p = M.listParams(data);
    const { docs, next } = await findDocs(p, viewer);
    // Pinned posts head the plain board (no search, filter or other order) and are not repeated below.
    const plain = !p.search && !p.scope && !p.status && !p.category && !p.tag && (!p.sort || p.sort === "trending");
    let shown = docs;
    if (plain) {
      const pins = (await ideas().where("board", "==", "live").where("pinned", "==", true).limit(LIMITS.pinned).get()).docs.map(docOf);
      const pinIds = new Set(pins.map((d) => d.id));
      shown = [...(p.cursor ? [] : pins), ...docs.filter((d) => !pinIds.has(d.id))];
    }
    return { items: await presentList(shown, viewer), nextCursor: next, statuses: M.STATUSES, categories: M.CATEGORIES };
  }

  /** "Already suggested?" while somebody types a title and keywords. */
  async function similar({ viewer, data = {} }) {
    await ensureReady();
    const tags = Array.isArray(data.tags) ? data.tags.slice(0, 10).map(M.normalizeTag) : [];
    const text = [M.plainText(data.title).slice(0, 160), ...tags].filter(Boolean).join(" ");
    const list = M.meaningfulWords(M.searchWords(text));
    if (!list.length) return { items: [] };
    const docs = (await searchDocs(list.map((w) => w.raw).join(" "), "live", SIMILAR_CANDIDATES)).filter((d) => d.id !== data.exceptId);
    return { items: await presentList(M.similarIdeas(docs, text), viewer) };
  }

  // ------------------------------------------------------------------ one post ----

  /** The post, when this person may open it: on the board, merged (to point at the other one), or their own hidden one. */
  function assertVisible(d, viewer) {
    if (d.board === "live" || d.board === "merged") return;
    if (d.board === "hidden" && (viewer.isAdmin || (d.created_by && d.created_by === viewer.uid))) return;
    throw notFound();
  }
  function assertOpen(d) {
    if (d.board === "merged") throw new IdeaError("failed-precondition", "This suggestion was merged into another one. Open that one instead.");
    if (d.board !== "live") throw notFound();
  }

  async function brief(id) {
    if (!idOk(id)) return null;
    const s = await ideas().doc(id).get();
    if (!s.exists) return null;
    const d = docOf(s);
    return { id: d.id, title: d.title, status: d.status, votes: Number(d.votes) || 0, board: d.board };
  }

  async function mergedInto(id) {
    const snap = await ideas().where("merged_into", "==", id).limit(20).get();
    return snap.docs.map((s) => ({ id: s.id, title: s.data().title, votes: Number(s.data().votes) || 0 }));
  }

  async function get({ viewer, ideaId }) {
    const d = await loadIdea(ideaId);
    assertVisible(d, viewer);
    const [mark, comments, target, duplicates] = await Promise.all([
      voteRef(d.id, viewer.uid).get(),
      listComments({ viewer, ideaId: d.id, idea: d }),
      d.board === "merged" ? brief(d.merged_into) : null,
      d.merged_count ? mergedInto(d.id) : [],
    ]);
    return {
      idea: {
        ...presentFull(d, viewer, mark.exists ? mark.data() : null),
        merged_into: target && target.board === "live" ? { id: target.id, title: target.title, status: target.status, votes: target.votes } : null,
        duplicates: duplicates.map(({ id, title }) => ({ id, title })),
      },
      comments,
    };
  }

  // ------------------------------------------------------------------ posting ----

  function cleanPost(data) {
    const title = M.checkText(data.title, "Title", { min: LIMITS.titleMin, max: LIMITS.titleMax });
    const body = M.checkText(data.body ?? "", "Description", { max: LIMITS.bodyMax, multiline: true });
    M.assertNotSpam({ title, body });
    const tags = M.cleanTags(data.tags);
    const category = M.normalizeCategory(data.category);
    return { title, body, tags, category, title_key: M.titleKey(title), keywords: M.keywordsFor({ title, tags, body }) };
  }

  async function saveScreenshots(ideaId, shots) {
    if (!shots.length) return [];
    if (!files) throw new IdeaError("unavailable", "Screenshots cannot be saved right now. Post without them, or try again later.");
    const saved = [];
    try {
      for (const s of shots) saved.push(await files.save({ ideaId, buffer: s.buffer, type: s.type, ext: s.ext }));
    } catch (err) {
      console.error("[ideas] screenshot not saved:", err?.message);
      await removeScreenshots(saved);
      throw new IdeaError("unavailable", "Your screenshot could not be saved. Try again, or post without it.");
    }
    return saved;
  }
  async function removeScreenshots(list) {
    for (const s of list || []) {
      if (!s?.path || !files) continue;
      await files.remove(s.path).catch((err) => console.warn("[ideas] screenshot not deleted:", err?.message));
    }
  }

  /** The same title posted before by the same person (not deleted), read inside the transaction. */
  async function sameTitle(tx, uid, key, exceptId = null) {
    const snap = await tx.get(ideas().where("created_by", "==", uid).where("title_key", "==", key).limit(10));
    const dup = snap.docs.find((s) => s.id !== exceptId && s.data().board !== "deleted");
    if (dup) throw new IdeaError("already-exists", "You already posted this suggestion.", { ideaId: dup.id });
  }

  /** shots: decoded images (suggestionModel.decodeScreenshots); the callable counts them against the person's quota. */
  async function create({ viewer, profile = null, data = {}, shots = [] }) {
    const post = cleanPost(data);
    const t = iso();
    const ref = ideas().doc();
    const screenshots = await saveScreenshots(ref.id, shots);
    const doc = {
      schema: M.SCHEMA, board: "live", ...post, status: "new", status_history: [{ status: "new", at: t, note: "" }],
      votes: 1, comment_count: 0, trend: M.addHeat(null, now()), pinned: false, priority: null, assignee: null,
      screenshots, page_path: M.stripPath(data.path) || null, app_version: M.cleanVersion(data.version) || null,
      created_by: viewer.uid, created_by_name: M.profileName(profile) || null, created_at: t, updated_at: t,
    };
    try {
      await db.runTransaction(async (tx) => {
        await sameTitle(tx, viewer.uid, doc.title_key);
        const writeTags = await tagChange(tx, null, doc);
        tx.set(ref, doc);
        tx.set(voteRef(ref.id, viewer.uid), { idea_id: ref.id, uid: viewer.uid, vote: true, follow: true, voted_at: t });
        writeTags();
      });
    } catch (err) {
      await removeScreenshots(screenshots);
      throw err;
    }
    await announceNew({ id: ref.id, ...doc }, viewer);
    return { idea: presentFull({ id: ref.id, ...doc }, viewer, { vote: true, follow: true }) };
  }

  async function update({ viewer, ideaId, data = {} }) {
    const post = cleanPost(data);
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    let dropped = [];
    const next = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      if (!d.created_by || d.created_by !== viewer.uid) throw new IdeaError("permission-denied", "You can only edit your own suggestions.");
      assertOpen(d);
      if (!canEdit(d, viewer)) throw new IdeaError("failed-precondition", "The team is already working on this suggestion, so it can no longer be edited. Add a comment instead.");
      await sameTitle(tx, viewer.uid, post.title_key, ideaId);
      // Screenshots can be taken off while editing (by their url), never added.
      const keep = Array.isArray(data.screenshots) ? (d.screenshots || []).filter((s) => data.screenshots.includes(s.url)) : d.screenshots || [];
      dropped = (d.screenshots || []).filter((s) => !keep.includes(s));
      const out = { ...d, ...post, screenshots: keep, updated_at: iso() };
      const writeTags = await tagChange(tx, d, out);
      tx.set(ref, out);
      writeTags();
      return out;
    });
    await removeScreenshots(dropped);
    const mark = await voteRef(ideaId, viewer.uid).get();
    return { idea: presentFull({ id: ideaId, ...next }, viewer, mark.exists ? mark.data() : null) };
  }

  /**
   * Soft delete: the post leaves the board, its screenshots are deleted, the document stays (as "deleted").
   * `by`: "author" (own post, only while New / Under review) or "team".
   */
  async function remove({ viewer, ideaId, by = "author" }) {
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    const before = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      if (by !== "team") {
        if (!d.created_by || d.created_by !== viewer.uid) throw new IdeaError("permission-denied", "You can only delete your own suggestions.");
        if (d.board !== "live") throw notFound();
        if (!canEdit(d, viewer)) throw new IdeaError("failed-precondition", "The team is already working on this suggestion, so it can no longer be deleted.");
      }
      if (d.board === "deleted") return d;
      const out = { ...d, board: "deleted", pinned: false, screenshots: [], deleted_at: iso(), deleted_by: by, updated_at: iso() };
      const writeTags = await tagChange(tx, d, out);
      tx.set(ref, out);
      writeTags();
      return d;
    });
    await removeScreenshots(before.screenshots);
    return { ok: true, id: ideaId, title: before.title };
  }

  // ------------------------------------------------------------------ votes and follows ----

  /** One vote per person (one document each), counted in the same transaction. Voting also follows the post. */
  async function vote({ viewer, ideaId, up }) {
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    const vRef = voteRef(ideaId, viewer.uid);
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      assertOpen(d);
      const v = await tx.get(vRef);
      const cur = v.exists ? v.data() : null;
      const has = cur?.vote === true;
      if (has === Boolean(up)) return { idea: present({ id: ideaId, ...d }, viewer, cur) };
      const own = Boolean(d.created_by) && d.created_by === viewer.uid;
      const mark = { idea_id: ideaId, uid: viewer.uid, vote: Boolean(up), follow: up ? true : own && cur?.follow === true, voted_at: up ? iso() : null };
      const next = {
        ...d,
        votes: Math.max(0, (Number(d.votes) || 0) + (up ? 1 : -1)),
        trend: up ? M.addHeat(d.trend, now()) : M.removeHeat(d.trend, Date.parse(cur?.voted_at || d.created_at), Date.parse(d.created_at)),
      };
      tx.set(vRef, mark);
      tx.set(ref, next);
      return { idea: present({ id: ideaId, ...next }, viewer, mark) };
    });
  }

  async function follow({ viewer, ideaId, on }) {
    const d = await loadIdea(ideaId);
    assertOpen(d);
    const vRef = voteRef(ideaId, viewer.uid);
    const mark = await db.runTransaction(async (tx) => {
      const v = await tx.get(vRef);
      const cur = v.exists ? v.data() : { idea_id: ideaId, uid: viewer.uid, vote: false, voted_at: null };
      const next = { ...cur, follow: Boolean(on) };
      tx.set(vRef, next);
      return next;
    });
    return { idea: present(d, viewer, mark) };
  }

  // ------------------------------------------------------------------ comments ----

  function presentComment(c, viewer) {
    const mine = Boolean(c.created_by) && c.created_by === viewer.uid;
    return {
      id: c.id,
      body: c.body,
      author: M.publicName(c.created_by_name) || (c.team ? M.TEAM_NAME : M.ANONYMOUS),
      team: c.team === true,
      mine,
      can_delete: mine || viewer.isAdmin === true,
      created_at: c.created_at,
    };
  }

  async function listComments({ viewer, ideaId, cursor = null, idea = null }) {
    const d = idea || await loadIdea(ideaId);
    if (!viewer.isAdmin) assertVisible(d, viewer);
    const items = [];
    let after = M.decodeCursor(cursor);
    for (let round = 0; round < 5; round++) {
      let q = col("IdeaComment").where("idea_id", "==", d.id).orderBy("created_at", "asc").orderBy("__name__", "asc");
      if (after) q = q.startAfter(after[0], after[1]);
      const snap = await q.limit(COMMENT_PAGE).get();
      for (const s of snap.docs) {
        after = [s.data().created_at, s.id];
        if (!s.data().deleted_at) items.push(presentComment({ id: s.id, ...s.data() }, viewer));
      }
      if (snap.docs.length < COMMENT_PAGE) return { items, nextCursor: null };
      if (items.length) break; // a page of nothing but deleted comments is skipped
    }
    return { items, nextCursor: M.encodeCursor(after) };
  }

  async function comment({ viewer, profile = null, ideaId, body }) {
    const text = M.checkText(body, "Comment", { min: LIMITS.commentMin, max: LIMITS.commentMax, multiline: true });
    M.assertNotSpam({ body: text });
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    const cRef = col("IdeaComment").doc();
    const t = iso();
    const team = viewer.isAdmin === true;
    const doc = { idea_id: ideaId, body: text, created_by: viewer.uid, created_by_name: M.profileName(profile) || null, team, created_at: t, deleted_at: null };
    const idea = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      assertOpen(d);
      const mine = await tx.get(col("IdeaComment").where("idea_id", "==", ideaId).where("created_by", "==", viewer.uid).limit(50));
      if (mine.docs.some((s) => !s.data().deleted_at && s.data().body === text)) throw new IdeaError("already-exists", "You already posted this comment.");
      const v = await tx.get(voteRef(ideaId, viewer.uid));
      tx.set(cRef, doc);
      tx.set(ref, { ...d, comment_count: (Number(d.comment_count) || 0) + 1, updated_at: t, ...(team ? {} : { trend: M.addHeat(d.trend, now(), 0.5) }) });
      // Joining the conversation follows it, once; somebody who switched updates off stays off.
      if (!v.exists) tx.set(voteRef(ideaId, viewer.uid), { idea_id: ideaId, uid: viewer.uid, vote: false, follow: true, voted_at: null });
      return { id: ideaId, ...d };
    });
    if (team) {
      await tellFollowers(idea, {
        type: "suggestion_answer",
        title: `The ${M.TEAM_NAME} replied: ${idea.title}`,
        body: text.replace(/\s+/g, " ").slice(0, 200),
      }, { except: viewer.uid });
    }
    return { comment: presentComment({ id: cRef.id, ...doc }, viewer), comment_count: (Number(idea.comment_count) || 0) + 1 };
  }

  async function removeComment({ viewer, commentId }) {
    if (!idOk(commentId)) throw bad("Choose a comment.");
    const cRef = col("IdeaComment").doc(commentId);
    return db.runTransaction(async (tx) => {
      const c = await tx.get(cRef);
      if (!c.exists || c.data().deleted_at) throw new IdeaError("not-found", "This comment no longer exists.");
      const d = c.data();
      const own = Boolean(d.created_by) && d.created_by === viewer.uid;
      if (!own && !viewer.isAdmin) throw new IdeaError("permission-denied", "You can only delete your own comments.");
      const ref = ideas().doc(d.idea_id);
      const snap = await tx.get(ref);
      tx.set(cRef, { ...d, deleted_at: iso(), deleted_by: own ? "author" : "team" });
      const count = snap.exists ? Math.max(0, (Number(snap.data().comment_count) || 0) - 1) : 0;
      if (snap.exists) tx.set(ref, { ...snap.data(), comment_count: count });
      return { ok: true, id: commentId, ideaId: d.idea_id, comment_count: count, own };
    });
  }

  // ------------------------------------------------------------------ telling people ----

  /** The neutral address: it opens the board of whoever follows it, so no account id is ever in a link. */
  const linkFor = (ideaId) => `/suggestions/${ideaId}`;

  /**
   * Everyone who follows the post: its author, voters and commenters (at most MAX_NOTIFIED). One bell entry per post,
   * kind and person: a second change replaces the first. `forAuthor` replaces the text for the author, `only` limits it
   * to one person (if they follow). The people who switched suggestion emails on get an email per change. Never throws.
   */
  async function tellFollowers(idea, entry, { except = null, forAuthor = null, only = null } = {}) {
    if (!notifier) return 0;
    const at = iso();
    try {
      const snap = await col("IdeaVote").where("idea_id", "==", idea.id).where("follow", "==", true).limit(MAX_NOTIFIED).get();
      const uids = uniq(snap.docs.map((s) => s.data().uid)).filter((u) => u && u !== except && (!only || u === only));
      let sent = 0;
      for (let i = 0; i < uids.length; i += 20) {
        const done = await Promise.all(uids.slice(i, i + 20).map((uid) => notifier.writeNotification(uid, {
          ...entry, ...(forAuthor && uid === idea.created_by ? forAuthor : {}), link: linkFor(idea.id), record_id: idea.id,
        }, `${entry.type}_${idea.id}_${uid}`, { email: { id: `${entry.type}_${idea.id}_${at}`, platform: true } })));
        sent += done.filter(Boolean).length;
      }
      return sent;
    } catch (err) {
      console.warn("[ideas] followers not told:", err?.message);
      return 0;
    }
  }

  /**
   * Platform admins hear about new suggestions as one bell entry per hour: the first post creates it (and may push),
   * later posts of that hour only raise its number. However many are posted, an admin gets at most 24 a day.
   */
  async function announceNew(idea, viewer) {
    if (!notifier) return;
    try {
      const hour = Math.floor(now() / 3600000);
      const admins = (await col("Users").where("role", "in", ["platform_admin", "platformAdmin"]).limit(20).get()).docs;
      const people = admins.filter((d) => d.id !== viewer.uid && (d.data().status || "active") === "active");
      if (!people.length) return;
      const count = (await ideas().where("created_at", ">=", iso(hour * 3600000)).count().get()).data().count || 1;
      for (const d of people) {
        const id = `suggestion_new_${hour}_${d.id}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
        const ref = col("Notification").doc(id);
        const cur = await ref.get();
        if (cur.exists && count > 1) {
          // created_at stays, so the bell entry is raised without another push.
          await ref.set({ ...cur.data(), title: `${count} new suggestions`, body: `Latest: ${idea.title}`.slice(0, 300), link: "/platform/suggestions", read: false });
        } else {
          await notifier.writeNotification(d.id, {
            type: "suggestion_new", title: `New suggestion: ${idea.title}`, body: M.plainText(idea.body).slice(0, 200), link: `/platform/suggestions?s=${idea.id}`, record_id: idea.id,
          }, id, { user: { ...d.data(), uid: d.id } });
        }
      }
    } catch (err) {
      console.warn("[ideas] team not told about a new suggestion:", err?.message);
    }
  }

  return {
    list, similar, get, create, update, remove, vote, follow, listComments, comment, removeComment, popularTags,
    ensureReady, upgradeAll,
    /** Shared with ideasTeam.js (the development team's side) only. */
    shared: {
      col, ideas, iso, normalizeIdea, loadIdea, findDocs, presentFull, presentComment, tagChange, removeScreenshots,
      tellFollowers, brief, mergedInto, notFound, idOk, authorOf,
    },
  };
}

module.exports = { createIdeasService, IdeaError, STATUSES: M.STATUSES, CATEGORIES: M.CATEGORIES };
