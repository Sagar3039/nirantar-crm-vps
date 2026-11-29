/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/store.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Server-only Firestore collections for Facebook / Instagram (no client rules = denied to browsers):
 *
 *   MetaConnection/{pageId}     one connected Facebook Page (and its linked Instagram professional account)
 *     { sub_account_id, agency_id, page_id, page_name, page_token, ig_account_id, ig_username, ig_picture_url,
 *       connected_by, connected_by_name, connected_at, updated_at, status: "connected" | "needs_reconnect" | "error",
 *       last_error }
 *     A Page belongs to one sub-account only. Instagram lookups: where("ig_account_id", "==", id).
 *   MetaPendingConnect/{nonce}  pages offered after Facebook Login, until the admin picks them (15 minutes)
 *     { sub_account_id, uid, pages: [{ id, name, access_token, tasks, ig: { id, username, picture } | null }],
 *       expires_ms, expires_at (Date, for a Firestore TTL policy) }
 *   MetaSeen/{sha256(mid)}      processed webhook message ids (dedupe), expires_at (Date, TTL) after 7 days
 *   MetaThread/{fb|ig}_{ownerId}_{userId}   per-conversation state for Meta's 24-hour rule
 *     { channel, sub_account_id, agency_id, page_id, ig_account_id, user_id, contact_id, last_inbound_at,
 *       last_inbound_ms, updated_at }
 */
const crypto = require("node:crypto");
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;

const CONNECTIONS = "MetaConnection";
const PENDING = "MetaPendingConnect";
const SEEN = "MetaSeen";
const THREADS = "MetaThread";

const safeId = (v) => /^[A-Za-z0-9_-]{1,128}$/.test(String(v || ""));

async function loadConnectionByPage(pageId) {
  if (!safeId(pageId)) return null;
  const snap = await db.collection(CONNECTIONS).doc(String(pageId)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function loadConnectionByIg(igAccountId) {
  if (!safeId(igAccountId)) return null;
  const snap = await db.collection(CONNECTIONS).where("ig_account_id", "==", String(igAccountId)).limit(1).get();
  return snap.empty ? null : { id: snap.docs[0].id, ...snap.docs[0].data() };
}

async function listConnectionsForAccount(accountId) {
  const snap = await db.collection(CONNECTIONS).where("sub_account_id", "==", accountId).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.page_name || "").localeCompare(String(b.page_name || "")));
}

/** What a browser may see about a connection: names and status, never the token. */
function publicConnection(c) {
  return {
    page_id: c.page_id || c.id,
    page_name: c.page_name || "",
    ig_account_id: c.ig_account_id || null,
    ig_username: c.ig_username || null,
    ig_picture_url: c.ig_picture_url || null,
    status: c.status || "connected",
    last_error: c.last_error || null,
    connected_at: c.connected_at || null,
    connected_by_name: c.connected_by_name || null,
  };
}

async function markConnectionStatus(pageId, status, lastError = null) {
  if (!safeId(pageId)) return;
  if (status === "needs_reconnect") await require("../../../apps/fb/connectionLost.cjs") /* VPS: was ../../lib/connectionLost */.pageLost(pageId);
  await db.collection(CONNECTIONS).doc(String(pageId)).set(
    { status, last_error: lastError, updated_at: new Date().toISOString() },
    { merge: true }
  );
}

function threadDocId(channel, ownerId, userId) {
  return `${channel === "instagram" ? "ig" : "fb"}_${ownerId}_${userId}`;
}

function threadRef(channel, ownerId, userId) {
  return db.collection(THREADS).doc(threadDocId(channel, ownerId, userId));
}

function midKey(mid) {
  return crypto.createHash("sha256").update(String(mid)).digest("hex").slice(0, 40);
}

module.exports = {
  CONNECTIONS,
  PENDING,
  SEEN,
  THREADS,
  safeId,
  loadConnectionByPage,
  loadConnectionByIg,
  listConnectionsForAccount,
  publicConnection,
  markConnectionStatus,
  threadDocId,
  threadRef,
  midKey,
};
