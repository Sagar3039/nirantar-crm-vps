/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/support/erasure.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Data rights: a person whose login is deleted leaves customer support. Their requests are deleted with every message,
 * internal note and screenshot in them (what they wrote and what was written about them), and so are the bell entries
 * that point at them. For a deleted platform admin: their answers and notes in other people's requests stay, without
 * their name, and requests assigned to them become unassigned.
 *
 * Called by dataRights/deletion.js (one login) and billing/lifecycle.js (an agency purge; a purged sub-account's
 * requests go with its other documents, by sub_account_id). Safe to repeat: it finds nothing the second time.
 * removeFile(path) deletes one screenshot; when it fails, so does this, and the caller repeats it.
 */
const PAGE = 200;

async function eraseUserFromSupport(db, uid, { removeFile = null } = {}) {
  const out = { requests: 0, messages: 0, made_anonymous: 0 };
  if (!uid || typeof uid !== "string") return out;
  const col = (n) => db.collection(n);

  /** Pages through `coll where field == value` until none is left; change(snapshot) must take it out of the query. */
  async function each(coll, field, value, change) {
    let n = 0;
    for (let round = 0; round < 500; round++) {
      const snap = await col(coll).where(field, "==", value).limit(PAGE).get();
      for (const s of snap.docs) {
        await change(s);
        n += 1;
      }
      if (snap.docs.length < PAGE) break;
    }
    return n;
  }

  out.requests = await each("SupportRequest", "created_by", uid, async (r) => {
    out.messages += await each("SupportMessage", "request_id", r.id, async (m) => {
      for (const f of m.data().files || []) if (removeFile && f?.path) await removeFile(f.path);
      await col("SupportMessage").doc(m.id).delete();
    });
    await each("Notification", "record_id", r.id, (n) => col("Notification").doc(n.id).delete());
    await col("SupportRequest").doc(r.id).delete(); // last: an interrupted run starts again from the request
  });
  out.made_anonymous = await each("SupportMessage", "created_by", uid, (m) => col("SupportMessage").doc(m.id).update({ created_by: null, created_by_name: null }));
  await each("SupportRequest", "assignee", uid, (r) => col("SupportRequest").doc(r.id).update({ assignee: null, assignee_name: null }));
  return out;
}

module.exports = { eraseUserFromSupport };
