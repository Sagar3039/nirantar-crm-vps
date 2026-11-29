/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/connections.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Connecting social accounts to a sub-account: OAuth for every network but Bluesky (app password).
 *
 *   connectUrl()      signed, one-time `state` (SocialOAuthState/{nonce}, 15 minutes; PKCE verifier kept server side)
 *   handleCallback()  socialOAuthCallback: code -> tokens -> the network's pages / profiles / boards / locations,
 *                     parked encrypted in SocialPending/{nonce}; the browser goes back to the planner (or to the
 *                     client's invite page) with ?social_pending=<nonce>
 *   pendingTargets()  what was offered (names only) + whether each is already connected here
 *   selectTargets()   saves the chosen targets (SocialAccount) and their encrypted sign-in (SocialCredential)
 *   connectBluesky()  handle + app password -> session -> account
 *   disconnect()      removes an account (and its sign-in when nothing else uses it)
 * `who` = { subAccountId, agencyId, uid, name, inviteId } - uid for team members, inviteId for a client's invite link.
 */
const crypto = require("node:crypto");
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const { oauthRedirectUri } = require("../../apps/fb/functionUrl.cjs") /* VPS: was ../lib/functionUrl */;
const appUrls = require("../../apps/fb/appUrls.cjs") /* VPS: was ../lib/appUrls */;
const { randomUrlSafe, pkceChallenge } = require("../../apps/fb/tokenCrypto.cjs") /* VPS: was ../lib/tokenCrypto */;
const config = require("./config.cjs") /* VPS: was ./config */;
const credentials = require("./credentials.cjs") /* VPS: was ./credentials */;
const { C, accountDocId, credentialDocId, publicAccount } = require("./store.cjs") /* VPS: was ./store */;
const { adapterFor } = require("./networks/index.cjs") /* VPS: was ./networks */;
const { SocialError } = require("./errors.cjs") /* VPS: was ./errors */;
const model = require("./model.cjs") /* VPS: was ./model */;

const STATE_TTL_MS = 15 * 60 * 1000;
const PENDING_TTL_MS = 30 * 60 * 1000;
const PER_TARGET_TOKEN = new Set(["facebook", "instagram"]);

class ConnectError extends Error {}

function redirectUri() {
  return oauthRedirectUri("social");
}

function hmac(value) {
  return crypto.createHmac("sha256", config.tokenKey()).update(String(value)).digest("base64url");
}

function signState(nonce, network) {
  return `${nonce}.${hmac(`${nonce}:${network}`)}`;
}

function isAllowedOrigin(origin) {
  const o = String(origin || "").replace(/\/+$/, "");
  if (!o) return false;
  return appUrls.ownWebOrigins().includes(o) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
}

function requireAdapter(network) {
  const a = adapterFor(network);
  if (!a) throw new ConnectError("That network isn't supported.");
  return a;
}

/** The provider sign-in URL for one network. */
async function connectUrl(network, who, { origin = "", inviteToken = null, now = Date.now() } = {}) {
  const adapter = requireAdapter(network);
  if (adapter.connect !== "oauth") throw new ConnectError(`${adapter.label} connects with an app password, not a sign-in page.`);
  let app;
  try {
    app = await config.requireApp(network);
  } catch (err) {
    throw new ConnectError(err.message);
  }
  const nonce = randomUrlSafe(18);
  const verifier = adapter.oauth.pkce ? randomUrlSafe(48) : null;
  await db.collection(C.STATES).doc(nonce).set({
    network,
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    uid: who.uid || null,
    by_name: who.name || null,
    invite_id: who.inviteId || null,
    invite_token_enc: inviteToken ? config.encrypt(inviteToken) : null,
    origin: isAllowedOrigin(origin) ? String(origin).replace(/\/+$/, "") : appUrls.appOrigin(),
    verifier_enc: verifier ? config.encrypt(verifier) : null,
    expires_ms: now + STATE_TTL_MS,
    expires_at: new Date(now + STATE_TTL_MS),
  });
  return adapter.oauth.authorizeUrl(app, { redirectUri: redirectUri(), state: signState(nonce, network), codeChallenge: verifier ? pkceChallenge(verifier) : null });
}

/** Claims the state of a callback exactly once. Returns the state document or throws ConnectError. */
async function claimState(stateParam, now) {
  const [nonce, sig] = String(stateParam || "").split(".");
  if (!nonce || !sig || !/^[A-Za-z0-9_-]{10,80}$/.test(nonce)) throw new ConnectError("This connection link is not valid. Go back and click Connect again.");
  const ref = db.collection(C.STATES).doc(nonce);
  const st = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    tx.delete(ref);
    return snap.data();
  });
  if (!st) throw new ConnectError("This connection link was already used or has expired. Go back and click Connect again.");
  const expected = Buffer.from(hmac(`${nonce}:${st.network}`));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) throw new ConnectError("This connection link is not valid. Go back and click Connect again.");
  if (!(Number(st.expires_ms) > now)) throw new ConnectError("This connection link expired. Go back and click Connect again.");
  return { nonce, ...st };
}

function backUrl(st, params) {
  const origin = isAllowedOrigin(st.origin) ? st.origin : appUrls.appOrigin();
  let url;
  if (st.invite_id && st.invite_token_enc) {
    let token = "";
    try {
      token = config.decrypt(st.invite_token_enc);
    } catch { /* falls back to the app */ }
    url = new URL(`${origin}/social-connect/${encodeURIComponent(token)}`);
  } else {
    url = new URL(`${origin}/account/${encodeURIComponent(st.sub_account_id)}/marketing`);
    url.searchParams.set("tab", "social");
  }
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v).slice(0, 400));
  return url.toString();
}

function errorPage(res, status, message) {
  const esc = String(message).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  res.set("Cache-Control", "no-store");
  res.status(status).type("text/html").send(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Social account connection</title></head>` +
      `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#222"><h1 style="font-size:20px">Social account connection</h1>` +
      `<p>${esc}</p><p>Close this tab and click Connect again.</p></body></html>`
  );
}

/** socialOAuthCallback (exported for tests). */
async function handleCallback(req, res, { now = Date.now() } = {}) {
  const q = req.query || {};
  let st;
  try {
    st = await claimState(q.state, now);
  } catch (err) {
    return errorPage(res, 400, err.message);
  }
  const adapter = adapterFor(st.network);
  const back = (params) => {
    res.set("Cache-Control", "no-store");
    res.redirect(302, backUrl(st, { network: st.network, ...params }));
  };
  if (!adapter) return back({ social_error: "That network isn't supported." });
  if (q.error) {
    const cancelled = /denied|cancel/i.test(`${q.error} ${q.error_reason || ""}`);
    return back({ social_error: cancelled ? `${adapter.label} connection was cancelled.` : `${adapter.label} sign-in failed: ${String(q.error_description || q.error).slice(0, 200)}` });
  }
  if (!q.code || typeof q.code !== "string") return back({ social_error: `${adapter.label} didn't finish signing in. Please try again.` });
  try {
    const app = await config.requireApp(st.network);
    const verifier = st.verifier_enc ? config.decrypt(st.verifier_enc) : null;
    const grant = await adapter.oauth.exchangeCode(app, { code: q.code, redirectUri: redirectUri(), codeVerifier: verifier });
    const { providerUserId, targets } = await adapter.listTargets(app, grant);
    if (!targets.length) return back({ social_error: `No ${model.RULES[st.network].account_label}s were found for this ${adapter.label} sign-in.` });
    await db.collection(C.PENDING).doc(st.nonce).set({
      network: st.network,
      sub_account_id: st.sub_account_id,
      agency_id: st.agency_id || null,
      uid: st.uid || null,
      by_name: st.by_name || null,
      invite_id: st.invite_id || null,
      provider_user_id: providerUserId || grant.provider_user_id || null,
      grant_enc: config.encrypt(JSON.stringify(grant)),
      targets: targets.slice(0, 200).map((t) => ({
        external_id: String(t.external_id),
        kind: t.kind || null,
        name: t.name || "",
        username: t.username || null,
        avatar_url: t.avatar_url || null,
        profile_url: t.profile_url || null,
        meta: t.meta || {},
        token_enc: t.token ? config.encrypt(t.token) : null,
      })),
      created_at: new Date(now).toISOString(),
      expires_ms: now + PENDING_TTL_MS,
      expires_at: new Date(now + PENDING_TTL_MS),
    });
    return back({ social_pending: st.nonce });
  } catch (err) {
    console.warn(`[social] ${st.network} OAuth callback failed:`, err?.code || "", String(err?.message || "").slice(0, 200));
    return back({ social_error: err instanceof SocialError || err instanceof ConnectError || err?.notConfigured ? err.message : `${adapter.label} connection failed. Please try again.` });
  }
}

async function loadPending(nonce, who, now = Date.now()) {
  const id = String(nonce || "");
  if (!/^[A-Za-z0-9_-]{10,80}$/.test(id)) throw new ConnectError("This list of accounts is not valid. Click Connect again.");
  const snap = await db.collection(C.PENDING).doc(id).get();
  const p = snap.exists ? snap.data() : null;
  const mine = p && p.sub_account_id === who.subAccountId && (who.inviteId ? p.invite_id === who.inviteId : p.uid === who.uid);
  if (!mine) throw new ConnectError("This list of accounts was not found. Click Connect again.");
  if (!(Number(p.expires_ms) > now)) throw new ConnectError("This list of accounts expired. Click Connect again.");
  return { ref: db.collection(C.PENDING).doc(id), data: p };
}

async function pendingTargets(nonce, who) {
  const { data } = await loadPending(nonce, who);
  const out = [];
  for (const t of data.targets || []) {
    const existing = await db.collection(C.ACCOUNTS).doc(accountDocId(who.subAccountId, data.network, t.external_id)).get();
    out.push({ external_id: t.external_id, kind: t.kind, name: t.name, username: t.username, avatar_url: t.avatar_url, connected_here: existing.exists });
  }
  return { network: data.network, label: model.RULES[data.network]?.label || data.network, targets: out };
}

async function saveAccount({ who, network, target, credentialId, now }) {
  const id = accountDocId(who.subAccountId, network, target.external_id);
  const ref = db.collection(C.ACCOUNTS).doc(id);
  const cur = await ref.get();
  const iso = new Date(now).toISOString();
  const doc = {
    sub_account_id: who.subAccountId,
    agency_id: who.agencyId || null,
    network,
    kind: target.kind || null,
    external_id: String(target.external_id),
    name: String(target.name || "").slice(0, 200),
    username: target.username || null,
    avatar_url: target.avatar_url || null,
    profile_url: target.profile_url || null,
    meta: target.meta || {},
    credential_id: credentialId,
    status: "connected",
    last_error: null,
    connected_at: cur.exists && cur.data()?.connected_at ? cur.data().connected_at : iso,
    connected_by: who.uid || null,
    connected_by_name: who.name || null,
    connected_via: who.inviteId ? "invite" : "app",
    updated_at: iso,
  };
  await ref.set(doc);
  return publicAccount({ id, ...doc });
}

/** Saves the chosen targets of a pending sign-in. Returns { connected: [account] }. */
async function selectTargets(nonce, externalIds, who, { now = Date.now() } = {}) {
  const { ref, data } = await loadPending(nonce, who, now);
  const ids = [...new Set((Array.isArray(externalIds) ? externalIds : []).map(String))].slice(0, 100);
  if (!ids.length) throw new ConnectError("Pick at least one account to connect.");
  const byId = new Map((data.targets || []).map((t) => [t.external_id, t]));
  if (ids.some((id) => !byId.has(id))) throw new ConnectError("One of those accounts wasn't in the list. Click Connect again.");
  const grant = JSON.parse(config.decrypt(data.grant_enc));
  const network = data.network;
  const connected = [];
  let sharedId = null;
  for (const id of ids) {
    const t = byId.get(id);
    let credentialId;
    if (PER_TARGET_TOKEN.has(network)) {
      credentialId = accountDocId(who.subAccountId, network, t.external_id);
      const token = t.token_enc ? config.decrypt(t.token_enc) : grant.access_token;
      await credentials.saveCredential(credentialId, { subAccountId: who.subAccountId, agencyId: who.agencyId, network, providerUserId: t.external_id, grant: { access_token: token, expires_in: null }, now });
    } else {
      if (!sharedId) {
        sharedId = credentialDocId(who.subAccountId, network, data.provider_user_id || t.external_id);
        await credentials.saveCredential(sharedId, { subAccountId: who.subAccountId, agencyId: who.agencyId, network, providerUserId: data.provider_user_id, grant, now });
      }
      credentialId = sharedId;
    }
    connected.push(await saveAccount({ who, network, target: t, credentialId, now }));
  }
  await ref.delete().catch(() => {});
  return { network, connected };
}

async function connectBluesky(handle, appPassword, who, { now = Date.now() } = {}) {
  if (!config.hasTokenKey()) throw new ConnectError("Bluesky can't be connected yet: the platform's token encryption key (MAILBOX_TOKEN_ENCRYPTION_KEY) isn't set up.");
  const adapter = requireAdapter("bluesky");
  const { grant, targets } = await adapter.login(handle, appPassword);
  const credentialId = credentialDocId(who.subAccountId, "bluesky", grant.provider_user_id);
  await credentials.saveCredential(credentialId, { subAccountId: who.subAccountId, agencyId: who.agencyId, network: "bluesky", providerUserId: grant.provider_user_id, grant, now });
  const account = await saveAccount({ who, network: "bluesky", target: { ...targets[0], meta: { pds: grant.extra.pds } }, credentialId, now });
  return { network: "bluesky", connected: [account] };
}

/** Removes an account of this sub-account. Its sign-in goes too when no other account uses it. */
async function disconnect(accountId, who) {
  const ref = db.collection(C.ACCOUNTS).doc(String(accountId || ""));
  const snap = accountId ? await ref.get() : null;
  if (!snap || !snap.exists || snap.data().sub_account_id !== who.subAccountId) throw new ConnectError("That account isn't connected to this sub-account.");
  const acc = snap.data();
  await ref.delete();
  if (acc.credential_id) {
    const others = await db.collection(C.ACCOUNTS).where("credential_id", "==", acc.credential_id).limit(1).get();
    if (others.empty) await db.collection(C.CREDENTIALS).doc(acc.credential_id).delete().catch(() => {});
  }
  return { ok: true, id: snap.id, network: acc.network, name: acc.name };
}

async function listAccounts(subAccountId) {
  const snap = await db.collection(C.ACCOUNTS).where("sub_account_id", "==", subAccountId).get();
  return snap.docs.map((d) => publicAccount({ id: d.id, ...d.data() })).sort((a, b) => a.network.localeCompare(b.network) || a.name.localeCompare(b.name));
}

module.exports = {
  ConnectError,
  redirectUri,
  signState,
  isAllowedOrigin,
  connectUrl,
  claimState,
  handleCallback,
  pendingTargets,
  selectTargets,
  connectBluesky,
  disconnect,
  listAccounts,
  STATE_TTL_MS,
  PENDING_TTL_MS,
};
