/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/agency/ideasErasure.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Data rights: a person whose login is deleted leaves the suggestions board. Their posts and comments stay, but nobody
 * wrote them any more ("A user"): uid and name are removed, and so are their screenshots (a picture can show anything).
 * Their vote / follow documents are deleted; the vote counts of the posts stay as they are (a count names nobody).
 *
 * Called by dataRights/deletion.js (one login) and billing/lifecycle.js (an agency purge). Safe to repeat: it finds
 * nothing the second time. removeFile(path) deletes one screenshot; when it fails, so does this, and the caller repeats it.
 */
const PAGE = 200;

async function eraseUserFromIdeas(db, uid, { removeFile = null } = {}) {
  const out = { posts: 0, comments: 0, votes: 0, notes: 0 };
  if (!uid || typeof uid !== "string") return out;
  const col = (n) => db.collection(n);

  /** Pages through `coll where field == uid` until none is left; change(data) must take the uid out of the document. */
  async function each(coll, field, op, change) {
    let n = 0;
    for (let round = 0; round < 500; round++) {
      const snap = await col(coll).where(field, op, uid).limit(PAGE).get();
      if (!snap.docs.length) break;
      for (const s of snap.docs) {
        await change(s);
        n += 1;
      }
      if (snap.docs.length < PAGE) break;
    }
    return n;
  }

  out.posts = await each("Idea", "created_by", "==", async (s) => {
    const d = s.data();
    for (const shot of d.screenshots || []) {
      if (removeFile && shot?.path) await removeFile(shot.path);
    }
    await col("Idea").doc(s.id).update({
      created_by: null, created_by_name: null, screenshots: [],
      ...(d.created_by_agency_id ? { created_by_agency_id: null } : {}), // older documents named the agency
    });
  });
  // Documents from before the board grew list their voters by uid.
  await each("Idea", "voter_uids", "array-contains", async (s) => {
    await col("Idea").doc(s.id).update({ voter_uids: s.data().voter_uids.filter((u) => u !== uid) });
  });
  out.comments = await each("IdeaComment", "created_by", "==", (s) => col("IdeaComment").doc(s.id).update({ created_by: null, created_by_name: null }));
  out.notes = await each("IdeaNote", "created_by", "==", (s) => col("IdeaNote").doc(s.id).update({ created_by: null, created_by_name: null }));
  out.votes = await each("IdeaVote", "uid", "==", (s) => col("IdeaVote").doc(s.id).delete());
  return out;
}

module.exports = { eraseUserFromIdeas };
