/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/agency/ideasTeam.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Suggestions board, the development team's side (platform admins; the callable checks that before any of this runs).
 * Everything here that changes something is written to the audit log (agency "platform", actions "suggestion.*").
 *
 *   list / get / counts / people / exportRows   the console at /platform/suggestions
 *   update      status (+ note people see), priority, assignee, pin, hide, category, keywords, release
 *   reply       the official answer shown on the post (people who follow it are told)
 *   note / removeNote   internal notes, never sent to users
 *   merge       a duplicate into another post: its votes and followers move over (nobody counts twice)
 *   remove / restore    soft delete and back
 */
const M = require("./suggestionModel.cjs") /* VPS: was ./suggestionModel */;

const { IdeaError, bad, LIMITS } = M;

const EXPORT_MAX = 2000;
const MERGE_BATCH = 100;

function createIdeasTeam({ db, board, audit = async () => {}, now = () => Date.now() }) {
  const S = board.shared;
  const { col, ideas, iso, normalizeIdea, loadIdea, notFound, idOk } = S;

  const log = (caller, action, idea, summary, extra = {}) => audit({
    agencyId: "platform", actor: caller, action, targetType: "suggestion", targetId: idea.id, documentName: idea.title,
    summary, ...extra,
  });

  /** A console row. Still no uid, e-mail or company: the team works on the idea, not on the person. */
  function row(d) {
    return {
      id: d.id, title: d.title, body: d.body || "", category: d.category, status: d.status, tags: d.tags || [],
      votes: Number(d.votes) || 0, comment_count: Number(d.comment_count) || 0, author: S.authorOf(d),
      board: d.board, pinned: d.pinned === true, priority: d.priority || null, assignee: d.assignee || "",
      page_path: d.page_path || "", app_version: d.app_version || "", answered: Boolean(d.official_reply?.body),
      release: d.release || null, merged_into: d.merged_into || null, merged_count: Number(d.merged_count) || 0,
      hidden_reason: d.hidden_reason || "", screenshot_count: (d.screenshots || []).length,
      created_at: d.created_at, updated_at: d.updated_at, deleted_at: d.deleted_at || null, deleted_by: d.deleted_by || null,
    };
  }

  async function list({ viewer, data = {} }) {
    await board.ensureReady();
    const p = M.listParams(data, { admin: true });
    const { docs, next } = await S.findDocs(p, viewer);
    return { items: docs.map(row), nextCursor: next };
  }

  async function counts() {
    await board.ensureReady();
    const count = async (q) => Number((await q.count().get()).data().count) || 0;
    const live = ideas().where("board", "==", "live");
    const [statuses, boards] = await Promise.all([
      Promise.all(M.STATUSES.map(async (s) => [s, await count(live.where("status", "==", s))])),
      Promise.all(M.BOARDS.map(async (b) => [b, await count(ideas().where("board", "==", b))])),
    ]);
    return { statuses: Object.fromEntries(statuses), boards: Object.fromEntries(boards) };
  }

  /** Display names for the assignee picker (any text may be typed as well). */
  async function people() {
    const snap = await col("Users").where("role", "in", ["platform_admin", "platformAdmin"]).limit(50).get();
    const names = snap.docs.filter((d) => (d.data().status || "active") === "active").map((d) => M.profileName(d.data())).filter(Boolean);
    return { people: [...new Set(names)].sort((a, b) => a.localeCompare(b)) };
  }

  async function notesOf(ideaId, viewer) {
    const snap = await col("IdeaNote").where("idea_id", "==", ideaId).limit(200).get();
    return snap.docs.map((s) => ({ id: s.id, ...s.data() }))
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map((n) => ({ id: n.id, body: n.body, author: M.publicName(n.created_by_name) || M.TEAM_NAME, mine: Boolean(n.created_by) && n.created_by === viewer.uid, created_at: n.created_at }));
  }

  async function get({ viewer, ideaId }) {
    const d = await loadIdea(ideaId);
    const [notes, comments, target, duplicates] = await Promise.all([
      notesOf(d.id, viewer),
      board.listComments({ viewer, ideaId: d.id, idea: d }),
      d.merged_into ? S.brief(d.merged_into) : null,
      d.merged_count ? S.mergedInto(d.id) : [],
    ]);
    return {
      idea: {
        ...row(d),
        status_history: (d.status_history || []).map((h) => ({ status: M.normalizeStatus(h.status), at: h.at, note: h.note || "" })),
        official_reply: d.official_reply?.body ? { body: d.official_reply.body, at: d.official_reply.at } : null,
        screenshots: (d.screenshots || []).map((s) => ({ url: s.url, width: s.width || null, height: s.height || null })),
        merged_target: target ? { id: target.id, title: target.title, status: target.status } : null,
        duplicates,
      },
      notes,
      comments,
    };
  }

  // ------------------------------------------------------------------ changes ----

  function cleanRelease(v) {
    if (v === null) return null;
    const version = M.plainText(v?.version).slice(0, LIMITS.versionMax);
    const rawUrl = M.plainText(v?.url);
    const url = M.cleanUrl(rawUrl);
    if (rawUrl && !url) throw bad("The release note link must start with https:// (or / for a page of the app).");
    return version || url ? { version, url } : null;
  }

  /** The fields of `changes` that are valid, as they will be stored. Unknown fields are ignored. */
  function cleanChanges(c = {}) {
    const out = {};
    if (c.status !== undefined) {
      if (!M.STATUSES.includes(c.status)) throw bad(`Status must be one of: ${M.STATUSES.map((s) => M.STATUS_LABELS[s]).join(", ")}.`);
      out.status = c.status;
    }
    if (c.priority !== undefined) {
      if (c.priority !== null && c.priority !== "" && !M.PRIORITIES.includes(c.priority)) throw bad(`Priority must be one of: ${M.PRIORITIES.join(", ")}.`);
      out.priority = c.priority || null;
    }
    if (c.assignee !== undefined) out.assignee = M.maskPersonal(M.plainText(c.assignee)).slice(0, LIMITS.assigneeMax) || null;
    if (c.pinned !== undefined) out.pinned = c.pinned === true;
    if (c.hidden !== undefined) out.hidden = c.hidden === true;
    if (c.hiddenReason !== undefined) out.hidden_reason = M.plainText(c.hiddenReason).slice(0, 200);
    if (c.category !== undefined) {
      if (!M.CATEGORIES.includes(c.category)) throw bad("Choose a category from the list.");
      out.category = c.category;
    }
    if (c.tags !== undefined) out.tags = M.cleanTags(c.tags);
    if (c.release !== undefined) out.release = cleanRelease(c.release);
    if (c.removeScreenshots === true) out.screenshots = [];
    return out;
  }

  const show = (v) => (v === null || v === undefined || v === "" ? "none" : Array.isArray(v) ? v.join(", ") || "none" : typeof v === "object" ? JSON.stringify(v) : String(v));

  async function update({ viewer, caller, ideaId, changes, note = "" }) {
    const c = cleanChanges(changes);
    const statusNote = M.checkText(note ?? "", "Status note", { max: LIMITS.statusNoteMax, multiline: true });
    if (!Object.keys(c).length && !statusNote) throw bad("There is nothing to change.");
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    const { before, after } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      const { hidden, ...fields } = c;
      const next = { ...d, ...fields };
      if (hidden !== undefined && (d.board === "live" || d.board === "hidden")) next.board = hidden ? "hidden" : "live";
      else if (hidden !== undefined) throw new IdeaError("failed-precondition", "Only suggestions on the board can be hidden or shown.");
      if (next.board === "live" && d.board === "hidden") next.hidden_reason = "";
      if (next.board !== "live") next.pinned = false;
      if (next.pinned && !d.pinned) {
        const pins = await tx.get(ideas().where("board", "==", "live").where("pinned", "==", true).limit(LIMITS.pinned + 1));
        if (pins.docs.filter((s) => s.id !== ideaId).length >= LIMITS.pinned) throw new IdeaError("failed-precondition", `At most ${LIMITS.pinned} suggestions can be pinned. Unpin one first.`);
      }
      const statusChanged = next.status !== d.status;
      if (statusChanged || statusNote) {
        next.status_history = [...(d.status_history || []), { status: next.status, at: iso(), note: statusNote }].slice(-LIMITS.history);
      }
      if (c.tags) next.keywords = M.keywordsFor({ title: d.title, tags: next.tags, body: d.body });
      // "Recently updated" follows what people can see, not priorities or assignees.
      if (statusChanged || statusNote || c.release !== undefined) next.updated_at = iso();
      const writeTags = await S.tagChange(tx, d, next);
      tx.set(ref, next);
      writeTags();
      return { before: { id: ideaId, ...d }, after: { id: ideaId, ...next } };
    });
    if (c.screenshots) await S.removeScreenshots(before.screenshots);

    const changed = ["status", "priority", "assignee", "pinned", "board", "category", "tags", "release"]
      .filter((f) => JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null))
      .map((f) => ({ field: f, before: show(before[f]), after: show(after[f]) }));
    if (c.screenshots && (before.screenshots || []).length) changed.push({ field: "screenshots", before: String(before.screenshots.length), after: "removed" });
    const statusChanged = before.status !== after.status;
    const label = M.STATUS_LABELS[after.status];
    if (changed.length || statusNote) {
      const action = statusChanged ? "suggestion.status_changed"
        : before.board !== after.board ? (after.board === "hidden" ? "suggestion.hidden" : "suggestion.shown")
        : "suggestion.updated";
      const summary = statusChanged ? `Suggestion "${after.title}" moved from ${M.STATUS_LABELS[before.status]} to ${label}`
        : `Suggestion "${after.title}" updated: ${changed.map((x) => x.field).join(", ") || "status note"}`;
      await log(caller, action, after, summary, { changes: changed });
    }
    let notified = 0;
    if ((statusChanged || statusNote) && after.board === "live") {
      const tail = after.status === "released" && after.release?.version ? ` (${after.release.version})` : "";
      notified = await S.tellFollowers(after, {
        type: "suggestion_update",
        title: statusChanged ? `${label}${tail}: ${after.title}` : `Update: ${after.title}`,
        body: statusNote.replace(/\s+/g, " ").slice(0, 200) || `A suggestion you follow is now "${label}".`,
      }, {
        except: viewer.uid,
        forAuthor: { title: statusChanged ? `Your suggestion is now "${label}"${tail}` : "An update on your suggestion", body: statusNote.replace(/\s+/g, " ").slice(0, 200) || after.title },
      });
    }
    return { idea: row(after), notified };
  }

  /** The official answer on the post. Empty text takes it off again. */
  async function reply({ viewer, caller, ideaId, body }) {
    const text = M.checkText(body ?? "", "Reply", { max: LIMITS.replyMax, multiline: true });
    await loadIdea(ideaId);
    const ref = ideas().doc(ideaId);
    const { before, after } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      const next = { ...d, official_reply: text ? { body: text, at: iso() } : null, ...(text ? { updated_at: iso() } : {}) };
      tx.set(ref, next);
      return { before: d, after: { id: ideaId, ...next } };
    });
    if ((before.official_reply?.body || "") === text) return { idea: row(after), notified: 0 };
    await log(caller, "suggestion.replied", after, text ? `Official reply on "${after.title}"` : `Official reply on "${after.title}" removed`);
    const notified = text && after.board === "live"
      ? await S.tellFollowers(after, { type: "suggestion_answer", title: `The ${M.TEAM_NAME} replied: ${after.title}`, body: text.replace(/\s+/g, " ").slice(0, 200) }, { except: viewer.uid })
      : 0;
    return { idea: row(after), notified };
  }

  async function note({ viewer, caller, profile = null, ideaId, body }) {
    const text = M.plainText(body, { multiline: true });
    if (!text) throw bad("Write a note first.");
    if (text.length > LIMITS.noteMax) throw bad(`A note can be at most ${LIMITS.noteMax} characters.`);
    const d = await loadIdea(ideaId);
    const ref = col("IdeaNote").doc();
    const doc = { idea_id: d.id, body: text, created_by: viewer.uid, created_by_name: M.profileName(profile) || null, created_at: iso() };
    await ref.set(doc);
    await log(caller, "suggestion.note_added", d, `Internal note on "${d.title}"`);
    return { note: { id: ref.id, body: text, author: doc.created_by_name || M.TEAM_NAME, mine: true, created_at: doc.created_at } };
  }

  async function removeNote({ caller, noteId }) {
    if (!idOk(noteId)) throw bad("Choose a note.");
    const ref = col("IdeaNote").doc(noteId);
    const snap = await ref.get();
    if (!snap.exists) throw new IdeaError("not-found", "This note no longer exists.");
    const ideaId = snap.data().idea_id;
    await ref.delete();
    await log(caller, "suggestion.note_deleted", { id: ideaId, title: null }, "An internal note on a suggestion was deleted");
    return { ok: true, id: noteId };
  }

  /**
   * Merges `ideaId` (the duplicate) into `intoId`. First the duplicate is taken off the board and points at the other
   * post, so nobody can vote on it any more; then its votes move in batches of MERGE_BATCH. A person who voted on both
   * counts once; followers follow the other post (unless they switched its updates off). Running it again after an
   * interruption carries on with the votes that are left. Comments stay on the duplicate.
   */
  async function merge({ viewer, caller, ideaId, intoId }) {
    if (!idOk(ideaId) || !idOk(intoId)) throw bad("Choose the suggestion to merge into.");
    if (ideaId === intoId) throw bad("A suggestion cannot be merged into itself.");
    await loadIdea(ideaId);
    await loadIdea(intoId);
    const from = ideas().doc(ideaId);
    const into = ideas().doc(intoId);
    const { source, target } = await db.runTransaction(async (tx) => {
      const [a, b] = [await tx.get(from), await tx.get(into)];
      if (!a.exists || !b.exists) throw notFound();
      const src = normalizeIdea(a.data());
      const dst = normalizeIdea(b.data());
      if (src.board === "deleted") throw notFound();
      if (src.board === "merged" && src.merged_into !== intoId) throw new IdeaError("failed-precondition", "This suggestion is already merged into another one.");
      if (dst.board !== "live") throw new IdeaError("failed-precondition", "Merge into a suggestion that is on the board.");
      if (src.board === "merged") return { source: src, target: dst }; // carrying on after an interruption
      const next = { ...src, board: "merged", merged_into: intoId, merged_at: iso(), pinned: false, updated_at: iso() };
      const writeTags = await S.tagChange(tx, src, next);
      tx.set(from, next);
      tx.set(into, { ...dst, merged_count: (Number(dst.merged_count) || 0) + 1 + (Number(src.merged_count) || 0) });
      writeTags();
      return { source: src, target: dst };
    });

    let moved = 0;
    let already = 0;
    for (let round = 0; round < 200; round++) {
      const page = await col("IdeaVote").where("idea_id", "==", ideaId).limit(MERGE_BATCH).get();
      if (!page.docs.length) break;
      const r = await db.runTransaction(async (tx) => {
        const bSnap = await tx.get(into);
        const b = normalizeIdea(bSnap.data());
        const marks = (await Promise.all(page.docs.map(async (s) => {
          const [mine, theirs] = await Promise.all([tx.get(col("IdeaVote").doc(s.id)), tx.get(col("IdeaVote").doc(`${intoId}_${s.data().uid}`))]);
          return mine.exists ? { id: s.id, a: mine.data(), b: theirs.exists ? theirs.data() : null } : null;
        }))).filter(Boolean);
        let added = 0;
        let both = 0;
        let trend = b.trend;
        for (const m of marks) {
          const gains = m.a.vote === true && m.b?.vote !== true;
          if (gains) { added += 1; trend = M.addHeat(trend, Date.parse(m.a.voted_at) || now()); } else if (m.a.vote === true) both += 1;
          tx.set(col("IdeaVote").doc(`${intoId}_${m.a.uid}`), {
            idea_id: intoId, uid: m.a.uid,
            vote: m.a.vote === true || m.b?.vote === true,
            follow: m.b ? m.b.follow === true : m.a.follow === true, // their own choice on the other post wins
            voted_at: m.b?.vote === true ? m.b.voted_at : m.a.vote === true ? m.a.voted_at : null,
          });
          tx.delete(col("IdeaVote").doc(m.id));
        }
        if (added) tx.set(into, { ...b, votes: (Number(b.votes) || 0) + added, trend });
        return { added, both };
      });
      moved += r.added;
      already += r.both;
    }

    // Anything merged into the duplicate earlier now points straight at the other post.
    const chained = await ideas().where("merged_into", "==", ideaId).limit(200).get();
    for (const s of chained.docs) await ideas().doc(s.id).set({ ...s.data(), merged_into: intoId });

    await log(caller, "suggestion.merged", { id: ideaId, title: source.title }, `Suggestion "${source.title}" merged into "${target.title}"`, {
      metadata: { into: intoId, votes_moved: moved, voted_on_both: already },
    });
    if (source.created_by && source.created_by !== target.created_by) {
      await S.tellFollowers({ ...target, id: intoId }, {
        type: "suggestion_update", title: "Your suggestion was merged", body: `It is now part of "${target.title}". Your vote moved along.`,
      }, { except: viewer.uid, only: source.created_by });
    }
    const fresh = await loadIdea(intoId);
    return { idea: row(fresh), moved, already };
  }

  async function remove({ viewer, caller, ideaId }) {
    const out = await board.remove({ viewer, ideaId, by: "team" });
    await log(caller, "suggestion.deleted", { id: ideaId, title: out.title }, `Suggestion "${out.title}" deleted`);
    return { ok: true, id: ideaId };
  }

  async function restore({ caller, ideaId }) {
    const ref = ideas().doc((await loadIdea(ideaId)).id);
    const after = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const d = normalizeIdea(snap.data());
      if (d.board !== "deleted" && d.board !== "hidden") throw new IdeaError("failed-precondition", "Only deleted or hidden suggestions can be put back.");
      const next = { ...d, board: "live", deleted_at: null, deleted_by: null, hidden_reason: "" };
      const writeTags = await S.tagChange(tx, d, next);
      tx.set(ref, next);
      writeTags();
      return { id: ideaId, ...next };
    });
    await log(caller, "suggestion.restored", after, `Suggestion "${after.title}" put back on the board`);
    return { idea: row(after) };
  }

  /** A comment deleted by the team is audited; somebody deleting their own is not. */
  async function removeComment({ viewer, caller, commentId }) {
    const out = await board.removeComment({ viewer, commentId });
    if (!out.own) await log(caller, "suggestion.comment_deleted", { id: out.ideaId, title: null }, "A comment on a suggestion was deleted");
    return out;
  }

  /** Flat rows for the CSV export (at most EXPORT_MAX), same filters as the list. */
  async function exportRows({ viewer, caller, data = {} }) {
    await board.ensureReady();
    const items = [];
    let cursor = null;
    do {
      const p = { ...M.listParams({ ...data, cursor: null }, { admin: true }), limit: 50, cursor: cursor ? M.decodeCursor(cursor) : null };
      const { docs, next } = await S.findDocs(p, viewer);
      items.push(...docs.map(row));
      cursor = next;
    } while (cursor && items.length < EXPORT_MAX);
    await audit({ agencyId: "platform", actor: caller, action: "suggestion.exported", targetType: "suggestion", targetId: "export", summary: `Exported ${Math.min(items.length, EXPORT_MAX)} suggestions` });
    return { items: items.slice(0, EXPORT_MAX), truncated: items.length > EXPORT_MAX || Boolean(cursor) };
  }

  return { list, get, counts, people, update, reply, note, removeNote, merge, remove, restore, removeComment, exportRows };
}

module.exports = { createIdeasTeam };
