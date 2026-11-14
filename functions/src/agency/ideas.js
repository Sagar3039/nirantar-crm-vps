/**
 * Ideas board (agency page /ideas). Platform-wide `Idea` docs, written only through the `ideas` callable:
 *   { title, body, category, status, votes, voter_uids[], created_by, created_by_name, created_by_agency_id, created_at, updated_at }
 * Any active user may list, create, vote and unvote (one vote per uid). The author may delete their own idea;
 * platform admins may delete any idea and set its status.
 */
const STATUSES = ["open", "planned", "in_progress", "done", "declined"];
const CATEGORIES = ["general", "contacts", "conversations", "calendars", "opportunities", "payments", "marketing", "automation", "sites", "reporting", "agency", "mobile"];

class IdeaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function cleanText(v, field, { min = 0, max }) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < min) throw new IdeaError("invalid-argument", `${field} must be at least ${min} characters.`);
  if (s.length > max) throw new IdeaError("invalid-argument", `${field} must be at most ${max} characters.`);
  return s;
}

/** What the browser sees: never the full voter list, just whether the caller voted. */
function present(id, d, uid) {
  return {
    id,
    title: d.title,
    body: d.body || "",
    category: d.category || "general",
    status: d.status || "open",
    votes: d.votes || 0,
    voted: Array.isArray(d.voter_uids) && d.voter_uids.includes(uid),
    mine: d.created_by === uid,
    created_by_name: d.created_by_name || null,
    created_at: d.created_at,
  };
}

function createIdeasService({ db, now = () => Date.now() }) {
  const col = () => db.collection("Idea");
  const iso = () => new Date(now()).toISOString();

  async function list({ uid, status = null, sort = "top" }) {
    let q = col();
    if (status && STATUSES.includes(status)) q = q.where("status", "==", status);
    const snap = await q.limit(500).get();
    const items = snap.docs.map((d) => present(d.id, d.data(), uid));
    items.sort((a, b) => (sort === "new"
      ? String(b.created_at).localeCompare(String(a.created_at))
      : b.votes - a.votes || String(b.created_at).localeCompare(String(a.created_at))));
    return { items, statuses: STATUSES, categories: CATEGORIES };
  }

  async function create({ uid, profile, data }) {
    const title = cleanText(data.title, "Title", { min: 4, max: 120 });
    const body = cleanText(data.body ?? "", "Description", { max: 2000 });
    const category = CATEGORIES.includes(data.category) ? data.category : "general";
    const t = iso();
    const doc = {
      title, body, category, status: "open", votes: 1, voter_uids: [uid],
      created_by: uid,
      created_by_name: profile?.display_name || profile?.email || null,
      created_by_agency_id: profile?.agency_id || null,
      created_at: t, updated_at: t,
    };
    const ref = await col().add(doc);
    return { idea: present(ref.id, doc, uid) };
  }

  async function vote({ uid, ideaId, up }) {
    if (!ideaId) throw new IdeaError("invalid-argument", "ideaId is required.");
    const ref = col().doc(String(ideaId));
    return db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new IdeaError("not-found", "Idea not found.");
      const d = snap.data();
      const voters = Array.isArray(d.voter_uids) ? d.voter_uids : [];
      const has = voters.includes(uid);
      if (up === has) return { idea: present(snap.id || ref.id, d, uid) };
      const next = {
        ...d,
        voter_uids: up ? [...voters, uid] : voters.filter((v) => v !== uid),
        votes: Math.max(0, (d.votes || 0) + (up ? 1 : -1)),
        updated_at: iso(),
      };
      tx.set(ref, next);
      return { idea: present(snap.id || ref.id, next, uid) };
    });
  }

  async function setStatus({ uid, isAdmin, ideaId, status }) {
    if (!isAdmin) throw new IdeaError("permission-denied", "Only platform admins can change the status of an idea.");
    if (!STATUSES.includes(status)) throw new IdeaError("invalid-argument", `status must be one of ${STATUSES.join(", ")}.`);
    const ref = col().doc(String(ideaId || ""));
    const snap = await ref.get();
    if (!snap.exists) throw new IdeaError("not-found", "Idea not found.");
    const next = { ...snap.data(), status, updated_at: iso() };
    await ref.set(next);
    return { idea: present(ref.id, next, uid) };
  }

  async function remove({ uid, isAdmin, ideaId }) {
    const ref = col().doc(String(ideaId || ""));
    const snap = await ref.get();
    if (!snap.exists) throw new IdeaError("not-found", "Idea not found.");
    if (!isAdmin && snap.data().created_by !== uid) throw new IdeaError("permission-denied", "You can only delete your own ideas.");
    await ref.delete();
    return { ok: true, id: ref.id };
  }

  return { list, create, vote, setStatus, remove };
}

module.exports = { createIdeasService, IdeaError, STATUSES, CATEGORIES };
