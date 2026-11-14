/**
 * Reads AuditLog pages: newest first, cursor = id of the last document scanned.
 * Category / free-text filters run in memory over at most MAX_SCAN documents per call, so no extra
 * composite indexes are needed beyond (agency_id, created_at desc) and (sub_account_id, created_at desc).
 */
const MAX_SCAN = 500;
const BATCH = 100;

function matchesFilters(item, { category, search }) {
  if (category && category !== "all" && item.category !== category) return false;
  if (search) {
    const q = String(search).toLowerCase();
    const hay = [item.summary, item.action, item.actor_email, item.target_id].filter(Boolean).join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

function createAuditQuery({ db }) {
  async function list({ field, value, category = null, search = null, pageSize = 25, cursor = null }) {
    if (!["agency_id", "sub_account_id"].includes(field) || !value) throw new Error("Invalid audit scope.");
    const size = Math.max(1, Math.min(100, Number(pageSize) || 25));
    const searchText = search ? String(search).trim().slice(0, 100) : null;
    let startAfterSnap = null;
    if (cursor) {
      const snap = await db.collection("AuditLog").doc(String(cursor)).get();
      if (snap.exists && snap.data()[field] === value) startAfterSnap = snap;
    }
    const items = [];
    let scanned = 0;
    let lastScannedId = null;
    let exhausted = false;
    while (items.length < size && scanned < MAX_SCAN) {
      let q = db.collection("AuditLog").where(field, "==", value).orderBy("created_at", "desc");
      if (startAfterSnap) q = q.startAfter(startAfterSnap);
      const snap = await q.limit(BATCH).get();
      if (snap.empty) { exhausted = true; break; }
      for (const d of snap.docs) {
        scanned++;
        lastScannedId = d.id;
        startAfterSnap = d;
        const item = { id: d.id, ...d.data() };
        if (matchesFilters(item, { category, search: searchText })) {
          items.push(item);
          if (items.length >= size) break;
        }
      }
      if (snap.docs.length < BATCH && items.length < size) { exhausted = true; break; }
    }
    // When we stopped because the page is full we may have stopped mid-batch: the cursor is the last
    // document we actually looked at, so the next page resumes right after it.
    return { items, nextCursor: exhausted ? null : lastScannedId, scanned };
  }
  return { list };
}

module.exports = { createAuditQuery, matchesFilters, MAX_SCAN };
