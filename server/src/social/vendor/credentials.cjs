/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/credentials.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Encrypted sign-ins (SocialCredential) and fresh access tokens for publishing.
 *
 *   saveCredential(id, {...})            encrypts and stores a grant from a network
 *   accessTokenFor(account, opts)        the account's access token, refreshed first when it expires within the
 *                                        network's window (5 minutes; Threads / LinkedIn: 7 days, they are long
 *                                        lived). One instance refreshes at a time (refresh_lock_until); a refresh
 *                                        the network refuses marks the credential and every account using it
 *                                        "needs reconnect".
 */
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const config = require("./config.cjs") /* VPS: was ./config */;
const { C } = require("./store.cjs") /* VPS: was ./store */;
const { SocialError } = require("./errors.cjs") /* VPS: was ./errors */;

const DAY = 86400000;
const REFRESH_WINDOW_MS = { threads: 7 * DAY, linkedin: 7 * DAY, pinterest: 3 * DAY };
const DEFAULT_WINDOW_MS = 5 * 60 * 1000;
const LOCK_MS = 60 * 1000;

function expiryMs(grant, now) {
  if (Number.isFinite(grant?.expires_ms)) return grant.expires_ms;
  const s = Number(grant?.expires_in);
  return Number.isFinite(s) && s > 0 ? now + s * 1000 : null;
}

function refreshExpiryMs(grant, now) {
  if (Number.isFinite(grant?.refresh_expires_ms)) return grant.refresh_expires_ms;
  const s = Number(grant?.refresh_expires_in);
  return Number.isFinite(s) && s > 0 ? now + s * 1000 : null;
}

/** Fields of a credential document for a grant (encrypted). */
function grantFields(grant, now) {
  return {
    access_token_enc: config.encrypt(grant.access_token),
    refresh_token_enc: grant.refresh_token ? config.encrypt(grant.refresh_token) : null,
    ...(grant.secret ? { secret_enc: config.encrypt(grant.secret) } : {}),
    expires_ms: expiryMs(grant, now),
    refresh_expires_ms: refreshExpiryMs(grant, now),
    ...(grant.scope !== undefined ? { scope: String(grant.scope || "").slice(0, 1000) } : {}),
    ...(grant.extra ? { extra: grant.extra } : {}),
  };
}

async function saveCredential(id, { subAccountId, agencyId, network, providerUserId, grant, now = Date.now() }) {
  await db.collection(C.CREDENTIALS).doc(id).set({
    sub_account_id: subAccountId,
    agency_id: agencyId || null,
    network,
    provider_user_id: providerUserId || null,
    ...grantFields(grant, now),
    status: "ok",
    last_error: null,
    refresh_lock_until: 0,
    updated_at: new Date(now).toISOString(),
  });
}

/** The decrypted credential (tokens in clear, only in memory). */
function open(doc) {
  const dec = (v) => {
    try {
      return config.decrypt(v);
    } catch {
      throw new SocialError("The saved sign-in can't be read (the platform's encryption key changed). Reconnect the account.", { reconnect: true, code: "decrypt" });
    }
  };
  return {
    id: doc.id,
    network: doc.network,
    access_token: dec(doc.access_token_enc),
    refresh_token: doc.refresh_token_enc ? dec(doc.refresh_token_enc) : null,
    secret: doc.secret_enc ? dec(doc.secret_enc) : null,
    expires_ms: Number.isFinite(doc.expires_ms) ? doc.expires_ms : null,
    refresh_expires_ms: Number.isFinite(doc.refresh_expires_ms) ? doc.refresh_expires_ms : null,
    extra: doc.extra || {},
  };
}

/** Marks a credential and every account signed in through it as needing a reconnect. */
async function markNeedsReconnect(credentialId, message, now = Date.now()) {
  const iso = new Date(now).toISOString();
  await db.collection(C.CREDENTIALS).doc(credentialId).set({ status: "needs_reconnect", last_error: message, updated_at: iso, refresh_lock_until: 0 }, { merge: true });
  const snap = await db.collection(C.ACCOUNTS).where("credential_id", "==", credentialId).get();
  for (const d of snap.docs) await d.ref.set({ status: "needs_reconnect", last_error: message, updated_at: iso }, { merge: true });
}

/**
 * { token, cred } for publishing as `account`. `app` = the network's platform app credentials, `adapter` its
 * adapter. force: refresh even when not near expiry (the network said the token expired).
 */
async function accessTokenFor(account, { app, adapter, now = Date.now(), force = false } = {}) {
  const ref = db.collection(C.CREDENTIALS).doc(String(account.credential_id || ""));
  const snap = account.credential_id ? await ref.get() : null;
  if (!snap || !snap.exists) throw new SocialError("This account's sign-in is missing. Reconnect the account.", { reconnect: true, code: "no_credential" });
  const doc = { id: snap.id, ...snap.data() };
  if (doc.status === "needs_reconnect") throw new SocialError(doc.last_error || "This account needs to be reconnected.", { reconnect: true, code: "needs_reconnect" });
  let cred = open(doc);
  const window = REFRESH_WINDOW_MS[account.network] ?? DEFAULT_WINDOW_MS;
  const due = force || (cred.expires_ms !== null && cred.expires_ms - now < window);
  const refresh = adapter?.oauth?.refresh;
  if (!due || typeof refresh !== "function") {
    if (cred.expires_ms !== null && cred.expires_ms <= now) throw new SocialError("This account's sign-in expired. Reconnect the account.", { reconnect: true, code: "expired" });
    return { token: cred.access_token, cred };
  }

  // One refresh at a time per credential: a refresh token used twice may be revoked by some networks.
  const locked = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const d = cur.data() || {};
    if (!force && Number.isFinite(d.expires_ms) && d.expires_ms - now >= window) return { fresh: { id: cur.id, ...d } };
    if (Number(d.refresh_lock_until) > now) return { busy: true };
    tx.set(ref, { refresh_lock_until: now + LOCK_MS }, { merge: true });
    return { mine: true };
  });
  if (locked.fresh) return { token: open(locked.fresh).access_token, cred: open(locked.fresh) };
  if (locked.busy) {
    if (cred.expires_ms === null || cred.expires_ms > now + 30000) return { token: cred.access_token, cred };
    throw new SocialError("The account's sign-in is being renewed. It will be retried automatically.", { retryable: true, code: "refresh_busy" });
  }

  let grant;
  try {
    grant = await refresh(app, cred);
  } catch (err) {
    if (err instanceof SocialError && err.reconnect) {
      await markNeedsReconnect(ref.id, err.message, now);
      throw err;
    }
    await ref.set({ refresh_lock_until: 0 }, { merge: true });
    throw err instanceof SocialError ? err : new SocialError(`Renewing the sign-in failed: ${String(err?.message || err).slice(0, 160)}`, { retryable: true, code: "refresh_failed" });
  }
  if (!grant) {
    // The network gives no refresh token (e.g. LinkedIn members without programmatic refresh): use it until it expires.
    await ref.set({ refresh_lock_until: 0 }, { merge: true });
    if (cred.expires_ms !== null && cred.expires_ms <= now) {
      const msg = "This account's sign-in expired. Reconnect the account.";
      await markNeedsReconnect(ref.id, msg, now);
      throw new SocialError(msg, { reconnect: true, code: "expired" });
    }
    return { token: cred.access_token, cred };
  }
  const merged = { ...grant, refresh_token: grant.refresh_token || cred.refresh_token, secret: grant.secret || cred.secret, extra: grant.extra || cred.extra };
  await ref.set({ ...grantFields(merged, now), status: "ok", last_error: null, refresh_lock_until: 0, refreshed_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }, { merge: true });
  cred = { ...cred, access_token: merged.access_token, refresh_token: merged.refresh_token, expires_ms: expiryMs(merged, now), extra: merged.extra || {} };
  return { token: cred.access_token, cred };
}

module.exports = { saveCredential, accessTokenFor, markNeedsReconnect, open, grantFields, REFRESH_WINDOW_MS };
