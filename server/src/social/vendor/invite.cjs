/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/invite.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * "Send social connect invite": a secure, expiring link the agency sends its client, so the client connects the
 * business's social accounts without a CRM login.
 *
 *   SocialInvite/{sha256(token)}   server-only; the token itself is never stored (only shown once, in the link)
 *     { sub_account_id, agency_id, email, note, created_by, created_by_name, created_at, expires_ms, revoked,
 *       revoked_at, uses, last_used_at, connections }
 * What the link can do, and nothing else: see the sub-account's name and its social accounts (names / pictures),
 * connect accounts (OAuth or Bluesky app password) and disconnect them. Every connect / disconnect through a link is
 * written to the audit log with the invite id. Links last 7 days by default (1 to 30).
 */
const crypto = require("node:crypto");
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const appUrls = require("../../apps/fb/appUrls.cjs") /* VPS: was ../lib/appUrls */;
const { randomUrlSafe } = require("../../apps/fb/tokenCrypto.cjs") /* VPS: was ../lib/tokenCrypto */;
const { writeAudit } = require("../../apps/fb/audit.cjs") /* VPS: was ../lib/audit */;
const { C } = require("./store.cjs") /* VPS: was ./store */;

const DAY = 86400000;
const TOKEN_RE = /^[A-Za-z0-9_-]{30,80}$/;

class InviteError extends Error {}

const inviteIdOf = (token) => crypto.createHash("sha256").update(String(token)).digest("hex").slice(0, 48);

async function createInvite(who, { email = "", note = "", days = 7 } = {}, { now = Date.now(), origin = "" } = {}) {
  const d = Math.round(Number(days));
  const ttlDays = Number.isFinite(d) && d >= 1 && d <= 30 ? d : 7;
  const mail = String(email || "").trim().toLowerCase().slice(0, 200);
  if (mail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) throw new InviteError("That email address doesn't look right.");
  const token = randomUrlSafe(32);
  const id = inviteIdOf(token);
  const iso = new Date(now).toISOString();
  await db.collection(C.INVITES).doc(id).set({
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    email: mail || null,
    note: String(note || "").trim().slice(0, 300) || null,
    created_by: who.uid || null,
    created_by_name: who.name || null,
    created_at: iso,
    expires_ms: now + ttlDays * DAY,
    expires_at: new Date(now + ttlDays * DAY),
    revoked: false,
    uses: 0,
    connections: 0,
    last_used_at: null,
  });
  await writeAudit({ agencyId: who.agencyId, subAccountId: who.subAccountId, actor: who.actor, action: "social.invite_created", targetType: "social_invite", targetId: id, summary: `Created a social connect invite${mail ? ` for ${mail}` : ""} (valid ${ttlDays} days)`, metadata: { email: mail || null, days: ttlDays } });
  const base = String(origin || "").replace(/\/+$/, "") || appUrls.appOrigin();
  return { id, url: `${base}/social-connect/${token}`, expires_ms: now + ttlDays * DAY };
}

async function listInvites(subId, now = Date.now()) {
  const snap = await db.collection(C.INVITES).where("sub_account_id", "==", subId).get();
  return snap.docs
    .map((d) => {
      const v = d.data();
      return { id: d.id, email: v.email || null, note: v.note || null, created_by_name: v.created_by_name || null, created_at: v.created_at || null, expires_ms: v.expires_ms || null, revoked: v.revoked === true, active: v.revoked !== true && Number(v.expires_ms) > now, uses: v.uses || 0, connections: v.connections || 0, last_used_at: v.last_used_at || null };
    })
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
}

async function revokeInvite(who, id, now = Date.now()) {
  const ref = db.collection(C.INVITES).doc(String(id || ""));
  const snap = id ? await ref.get() : null;
  if (!snap || !snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new InviteError("That invite wasn't found.");
  await ref.update({ revoked: true, revoked_at: new Date(now).toISOString(), revoked_by: who.uid || null });
  await writeAudit({ agencyId: snap.data().agency_id, subAccountId: who.subAccountId, actor: who.actor, action: "social.invite_revoked", targetType: "social_invite", targetId: snap.id, summary: "Revoked a social connect invite" });
  return { ok: true };
}

/** The invite behind a token, or throws InviteError. Scope = the invite's sub-account only. */
async function resolveInvite(token, now = Date.now()) {
  if (!TOKEN_RE.test(String(token || ""))) throw new InviteError("This invite link isn't valid. Ask for a new one.");
  const id = inviteIdOf(token);
  const snap = await db.collection(C.INVITES).doc(id).get();
  const v = snap.exists ? snap.data() : null;
  if (!v) throw new InviteError("This invite link isn't valid. Ask for a new one.");
  if (v.revoked === true) throw new InviteError("This invite link was cancelled. Ask for a new one.");
  if (!(Number(v.expires_ms) > now)) throw new InviteError("This invite link has expired. Ask for a new one.");
  return { id, ...v };
}

/** `who` for connections.js when acting through an invite. */
function inviteWho(invite) {
  return {
    subAccountId: invite.sub_account_id,
    agencyId: invite.agency_id || null,
    uid: null,
    name: invite.email ? `${invite.email} (invite link)` : "Client (invite link)",
    inviteId: invite.id,
    actor: { uid: null, email: invite.email ? `${invite.email} (invite)` : `invite:${invite.id.slice(0, 8)}` },
  };
}

async function recordUse(invite, { connected = 0, now = Date.now() } = {}) {
  const ref = db.collection(C.INVITES).doc(invite.id);
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() || {};
    tx.set(ref, { uses: (Number(cur.uses) || 0) + 1, connections: (Number(cur.connections) || 0) + connected, last_used_at: new Date(now).toISOString() }, { merge: true });
  });
}

async function auditInvite(invite, action, summary, metadata = null) {
  const who = inviteWho(invite);
  await writeAudit({ agencyId: invite.agency_id, subAccountId: invite.sub_account_id, actor: who.actor, action, targetType: "social_invite", targetId: invite.id, summary, metadata });
}

module.exports = { InviteError, inviteIdOf, createInvite, listInvites, revokeInvite, resolveInvite, inviteWho, recordUse, auditInvite, TOKEN_RE };
