/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/conversations/meta/connect.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Facebook & Instagram: platform app setup + per-sub-account connect flow.
 *
 *   metaSaveAppConfig   callable (platform admin)     save App ID / App Secret / verify token / Graph version
 *   metaAppStatus       callable (platform admin)     configured?, webhook URL, verify token, OAuth redirect URI
 *   metaConnectUrl      callable (sub-account admin)  Facebook Login URL with a signed, expiring state
 *   metaOAuthCallback   HTTPS                         code -> long-lived user token -> Pages; parks them in
 *                                                     MetaPendingConnect/{nonce} and sends the browser back to
 *                                                     /account/<id>/settings-account?tab=integrations&meta=<nonce>
 *   metaPendingPages    callable (sub-account admin)  the parked Pages (names / Instagram usernames, no tokens)
 *   metaConnectPages    callable (sub-account admin)  save the chosen Pages + subscribe the app to their messages
 *   metaConnections     callable (anyone in the sub-account) names / status only, plus canManage
 *   metaDisconnect      callable (sub-account admin)  unsubscribe + delete the connection
 */
const { onCall, onRequest, HttpsError } = require("../../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { db } = require("../../../apps/fb/admin.cjs") /* VPS: was ../../lib/admin */;
const { requirePlatformAdmin, requireSubAccountAdmin, requireAccountAccess } = require("../../../apps/fb/guard.cjs") /* VPS: was ../../lib/guard */;
const graph = require("./graph.cjs") /* VPS: was ./graph */;
const config = require("./config.cjs") /* VPS: was ./config */;
const store = require("./store.cjs") /* VPS: was ./store */;
const leadAdsMeta = require("../leadAdsMeta.cjs") /* VPS: was ../../leadAds/meta */;

const PENDING_TTL_MS = 15 * 60 * 1000;
const MESSAGING_TASKS = ["MODERATE", "MESSAGING", "MANAGE"];

const str = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// ---- platform app config ------------------------------------------------------------------------

function appStatusView(cfg) {
  return {
    configured: config.isConfigured(cfg),
    app_id: cfg?.app_id || "",
    has_secret: Boolean(cfg?.app_secret),
    verify_token: cfg?.verify_token || "",
    graph_version: cfg?.graph_version || config.DEFAULT_GRAPH_VERSION,
    webhook_url: config.webhookUrl(),
    oauth_redirect_uri: config.oauthRedirectUri(),
    scopes: config.scopesFor(cfg),
    updated_at: cfg?.updated_at || null,
  };
}

async function saveAppConfig(input, uid) {
  const existing = await config.loadAppConfig({ fresh: true });
  const appId = str(input?.app_id, 40);
  if (!/^\d{5,25}$/.test(appId)) {
    throw new HttpsError("invalid-argument", "Enter the App ID: the number shown at the top of your Meta app's dashboard.");
  }
  const secretIn = str(input?.app_secret, 200);
  const appSecret = secretIn || existing?.app_secret || "";
  if (!appSecret) throw new HttpsError("invalid-argument", "Enter the App Secret (Meta app > App settings > Basic).");
  if (!/^[A-Za-z0-9]{16,64}$/.test(appSecret)) {
    throw new HttpsError("invalid-argument", "That App Secret doesn't look right. Copy it again from App settings > Basic.");
  }
  let verifyToken = str(input?.verify_token, 200);
  if (input?.regenerate_verify_token === true || (!verifyToken && !existing?.verify_token)) verifyToken = config.randomToken();
  else if (!verifyToken) verifyToken = existing.verify_token;
  if (!/^[\x21-\x7e]{8,128}$/.test(verifyToken)) {
    throw new HttpsError("invalid-argument", "The verify token must be 8 to 128 characters with no spaces. Leave it blank to generate one.");
  }
  const graphVersion = str(input?.graph_version, 10) || config.DEFAULT_GRAPH_VERSION;
  if (!/^v\d{1,2}\.\d{1,2}$/.test(graphVersion)) {
    throw new HttpsError("invalid-argument", 'The Graph API version looks like "v21.0".');
  }

  // Check the App ID / Secret pair with Meta before saving. Network trouble doesn't block the save.
  let warning = null;
  try {
    await graph.graphRequest({
      version: graphVersion,
      path: "oauth/access_token",
      query: { client_id: appId, client_secret: appSecret, grant_type: "client_credentials" },
    });
  } catch (err) {
    if (err.timeout || err.network || err.status >= 500) {
      warning = "Saved, but Meta couldn't be reached to check the App ID and Secret. They'll be checked on the first connection.";
    } else {
      throw new HttpsError("invalid-argument", `Meta didn't accept this App ID and App Secret: ${err.message}`);
    }
  }

  await config.writeAppConfig({
    app_id: appId,
    app_secret: appSecret,
    verify_token: verifyToken,
    graph_version: graphVersion,
    updated_at: new Date().toISOString(),
    updated_by: uid || null,
  });
  const cfg = await config.loadAppConfig({ fresh: true });
  return { ...appStatusView(cfg), warning };
}

const metaSaveAppConfig = onCall(async (request) => {
  const caller = await requirePlatformAdmin(request);
  return saveAppConfig(request.data || {}, caller.uid);
});

const metaAppStatus = onCall(async (request) => {
  await requirePlatformAdmin(request);
  return appStatusView(await config.loadAppConfig({ fresh: true }));
});

// ---- connect flow -------------------------------------------------------------------------------

async function requireConfiguredApp() {
  const cfg = await config.loadAppConfig();
  if (!config.isConfigured(cfg)) {
    throw new HttpsError("failed-precondition", "Facebook and Instagram aren't available yet: the platform admin needs to set up the Meta app first.");
  }
  return cfg;
}

async function buildConnectUrl({ accountId, uid, origin }) {
  const cfg = await requireConfiguredApp();
  const nonce = config.randomToken(18);
  const state = config.signState({ accountId, uid, nonce, origin }, cfg.app_secret);
  return {
    url: graph.loginDialogUrl({ version: cfg.graph_version, appId: cfg.app_id, redirectUri: config.oauthRedirectUri(), state, scopes: config.scopesFor(cfg) }),
    nonce,
  };
}

const metaConnectUrl = onCall(async (request) => {
  const caller = await requireSubAccountAdmin(request, request.data?.accountId);
  const { url } = await buildConnectUrl({ accountId: caller.accountId, uid: caller.uid, origin: config.appOrigin(request) });
  return { url };
});

function connectErrorMessage(err) {
  if (err?.code === 190) return "Facebook sign-in expired. Click Connect again.";
  if (err?.timeout || err?.network) return "Facebook didn't respond. Please try again.";
  const msg = String(err?.message || "").slice(0, 200);
  return msg ? `Facebook connection failed: ${msg}` : "Facebook connection failed. Please try again.";
}

/** /me/accounts, following `after` cursors (up to 500 Pages). */
async function listUserPages(cfg, userToken) {
  const pages = [];
  let after = null;
  for (let i = 0; i < 5; i++) {
    const res = await graph.graphRequest({
      version: cfg.graph_version,
      path: "me/accounts",
      token: userToken,
      appSecret: cfg.app_secret,
      query: { fields: "id,name,access_token,tasks,instagram_business_account{id,username,profile_picture_url}", limit: 100, after },
    });
    for (const p of Array.isArray(res?.data) ? res.data : []) {
      if (!p?.id || !p?.access_token || !store.safeId(p.id)) continue;
      const ig = p.instagram_business_account;
      pages.push({
        id: String(p.id),
        name: String(p.name || "Facebook Page").slice(0, 200),
        access_token: String(p.access_token),
        tasks: Array.isArray(p.tasks) ? p.tasks.map(String) : null,
        ig: ig?.id && store.safeId(ig.id)
          ? { id: String(ig.id), username: ig.username ? String(ig.username).slice(0, 100) : null, picture: ig.profile_picture_url || null }
          : null,
      });
    }
    after = res?.paging?.next ? res?.paging?.cursors?.after : null;
    if (!after) break;
  }
  return pages;
}

/** Which permissions the person granted (null when Meta wouldn't say). */
async function grantedPermissions(cfg, userToken) {
  try {
    const res = await graph.graphRequest({ version: cfg.graph_version, path: "me/permissions", token: userToken, appSecret: cfg.app_secret });
    return new Set((res?.data || []).filter((p) => p?.status === "granted").map((p) => p.permission));
  } catch {
    return null;
  }
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function sendErrorPage(res, status, message) {
  res.set("Cache-Control", "no-store");
  res.status(status).type("text/html").send(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Facebook connection</title></head>` +
      `<body style="font-family:system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#222"><h1 style="font-size:20px">Facebook connection</h1>` +
      `<p>${escapeHtml(message)}</p><p>Close this tab and try again from Settings &rarr; Integrations.</p></body></html>`
  );
}

/** Express-style handler (exported for tests). */
async function handleOAuthCallback(req, res) {
  const q = req.query || {};
  let cfg;
  try {
    cfg = await config.loadAppConfig({ fresh: true });
  } catch {
    cfg = null;
  }
  if (!config.isConfigured(cfg)) return sendErrorPage(res, 503, "Facebook isn't set up on this platform yet.");

  let st;
  try {
    st = config.verifyState(q.state, cfg.app_secret);
  } catch (err) {
    return sendErrorPage(res, 400, err.message);
  }
  const origin = config.isAllowedOrigin(st.origin) ? st.origin.replace(/\/+$/, "") : config.appOrigin(null);
  const back = (params) => {
    const url = new URL(`${origin}/account/${encodeURIComponent(st.accountId)}/settings-account`);
    url.searchParams.set("tab", "integrations");
    for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, String(v));
    res.set("Cache-Control", "no-store");
    res.redirect(302, url.toString());
  };

  if (q.error) {
    const cancelled = q.error_reason === "user_denied" || q.error === "access_denied";
    return back({ meta_error: cancelled ? "Facebook connection was cancelled." : connectErrorMessage({ message: q.error_description || q.error }) });
  }
  if (!q.code || typeof q.code !== "string") return back({ meta_error: "Facebook didn't finish signing in. Please try again." });

  try {
    const pendingRef = db.collection(store.PENDING).doc(st.nonce);
    if ((await pendingRef.get()).exists) return back({ meta: st.nonce }); // refresh / replay of the same link

    const short = await graph.graphRequest({
      version: cfg.graph_version,
      path: "oauth/access_token",
      query: { client_id: cfg.app_id, client_secret: cfg.app_secret, redirect_uri: config.oauthRedirectUri(), code: q.code },
    });
    if (!short?.access_token) throw new Error("Facebook didn't return an access token.");
    const long = await graph.graphRequest({
      version: cfg.graph_version,
      path: "oauth/access_token",
      query: { grant_type: "fb_exchange_token", client_id: cfg.app_id, client_secret: cfg.app_secret, fb_exchange_token: short.access_token },
    });
    const userToken = long?.access_token;
    if (!userToken) throw new Error("Facebook didn't return a long-lived access token.");

    const granted = await grantedPermissions(cfg, userToken);
    if (granted && !granted.has("pages_messaging")) {
      return back({ meta_error: "Facebook didn't grant permission to manage Page messages. Click Connect again and allow every permission." });
    }
    const pages = await listUserPages(cfg, userToken);
    if (!pages.length) {
      return back({ meta_error: "No Facebook Pages were shared. You need to manage at least one Page, and tick it in the Facebook window." });
    }
    const now = Date.now();
    await pendingRef.set({
      sub_account_id: st.accountId,
      uid: st.uid,
      pages,
      instagram_permission: granted ? granted.has("instagram_manage_messages") : null,
      // Lead Ads (functions/src/leadAds): did the person allow reading leads? (null = Meta didn't say)
      leads_permission: leadAdsMeta.leadAdsEnabled(cfg) ? leadAdsMeta.hasLeadPermissions(granted) : null,
      created_at: new Date(now).toISOString(),
      expires_ms: now + PENDING_TTL_MS,
      expires_at: new Date(now + PENDING_TTL_MS),
    });
    return back({ meta: st.nonce });
  } catch (err) {
    console.warn("[meta] OAuth callback failed:", err?.code || "", String(err?.message || "").slice(0, 200));
    return back({ meta_error: connectErrorMessage(err) });
  }
}

const metaOAuthCallback = onRequest({ timeoutSeconds: 60 }, handleOAuthCallback);

async function loadPending(nonce, caller) {
  const id = str(nonce, 100);
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(id)) throw new HttpsError("invalid-argument", "This Page list is not valid. Click Connect again.");
  const snap = await db.collection(store.PENDING).doc(id).get();
  const p = snap.exists ? snap.data() : null;
  if (!p || p.sub_account_id !== caller.accountId || p.uid !== caller.uid) {
    throw new HttpsError("not-found", "This Page list was not found. Click Connect again.");
  }
  if (!(Number(p.expires_ms) > Date.now())) throw new HttpsError("failed-precondition", "This Page list expired. Click Connect again.");
  return { ref: snap.ref || db.collection(store.PENDING).doc(id), data: p };
}

const canMessage = (page) => !Array.isArray(page.tasks) || page.tasks.some((t) => MESSAGING_TASKS.includes(t));

/** For each pending Page: connected here / elsewhere (never says which sub-account). */
async function annotatePages(accountId, pages) {
  const out = [];
  for (const page of pages) {
    const existing = await store.loadConnectionByPage(page.id);
    let elsewhere = Boolean(existing && existing.sub_account_id !== accountId);
    if (!elsewhere && page.ig?.id) {
      const igConn = await store.loadConnectionByIg(page.ig.id);
      elsewhere = Boolean(igConn && igConn.sub_account_id !== accountId && igConn.page_id !== page.id);
    }
    out.push({
      id: page.id,
      name: page.name,
      ig_account_id: page.ig?.id || null,
      ig_username: page.ig?.username || null,
      ig_picture_url: page.ig?.picture || null,
      can_message: canMessage(page),
      connected_here: Boolean(existing && existing.sub_account_id === accountId),
      connected_elsewhere: elsewhere,
    });
  }
  return out;
}

const metaPendingPages = onCall(async (request) => {
  const caller = await requireSubAccountAdmin(request, request.data?.accountId);
  const { data } = await loadPending(request.data?.nonce, caller);
  return {
    pages: await annotatePages(caller.accountId, data.pages || []),
    instagram_permission: data.instagram_permission !== false,
  };
});

function subscribeErrorMessage(err) {
  if (err?.code === 190) return "Facebook sign-in for this Page expired. Click Reconnect.";
  return `Couldn't turn on message notifications for this Page: ${String(err?.message || "unknown error").slice(0, 200)}`;
}

/** Saves the chosen pending Pages for `caller.accountId` and subscribes the app to their messages. */
async function connectPages(caller, nonce, pageIds) {
  const cfg = await requireConfiguredApp();
  const { ref: pendingRef, data } = await loadPending(nonce, caller);
  const ids = Array.isArray(pageIds) ? [...new Set(pageIds.map((x) => String(x || "")).filter(Boolean))].slice(0, 50) : [];
  if (!ids.length) throw new HttpsError("invalid-argument", "Pick at least one Page to connect.");
  const byId = new Map((data.pages || []).map((p) => [p.id, p]));
  const chosen = ids.map((id) => byId.get(id));
  if (chosen.some((p) => !p)) throw new HttpsError("invalid-argument", "One of those Pages wasn't in the list from Facebook. Click Connect again.");

  // A Page (and its Instagram account) belongs to one sub-account only. Refuse the whole request up front.
  const annotated = await annotatePages(caller.accountId, chosen);
  const taken = annotated.filter((p) => p.connected_elsewhere);
  if (taken.length) {
    const names = taken.map((p) => `"${p.name}"`).join(", ");
    throw new HttpsError("already-exists", `${names} ${taken.length === 1 ? "is" : "are"} already connected to another sub-account. Disconnect ${taken.length === 1 ? "it" : "them"} there first, or pick a different Page.`);
  }

  const now = new Date().toISOString();
  const agencyId = caller.subAccount?.agency_id || null;
  const byName = caller.profile?.display_name || [caller.profile?.first_name, caller.profile?.last_name].filter(Boolean).join(" ") || caller.profile?.email || null;
  const connected = [];
  const failed = [];
  for (const page of chosen) {
    const ref = db.collection(store.CONNECTIONS).doc(page.id);
    try {
      await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (cur.exists && cur.data()?.sub_account_id && cur.data().sub_account_id !== caller.accountId) {
          throw new HttpsError("already-exists", `"${page.name}" is already connected to another sub-account.`);
        }
        tx.set(ref, {
          sub_account_id: caller.accountId,
          agency_id: agencyId,
          page_id: page.id,
          page_name: page.name,
          page_token: page.access_token,
          ig_account_id: page.ig?.id || null,
          ig_username: page.ig?.username || null,
          ig_picture_url: page.ig?.picture || null,
          connected_by: caller.uid,
          connected_by_name: byName,
          connected_at: cur.exists && cur.data()?.connected_at ? cur.data().connected_at : now,
          updated_at: now,
          status: "connected",
          last_error: null,
          // Lead Ads status (functions/src/leadAds): set again below by the webhook subscription
          leads_permission: data.leads_permission ?? null,
          can_advertise: leadAdsMeta.canAdvertise(page.tasks),
          leads_subscribed: false,
          leads_error: null,
          leads_last_at: cur.exists ? cur.data()?.leads_last_at || null : null,
        });
      });
    } catch (err) {
      failed.push({ page_id: page.id, page_name: page.name, error: err.message || "Could not save this Page." });
      continue;
    }
    try {
      // Messages, plus `leadgen` when Lead Ads are on and lead access was allowed (refused: messages only).
      const wantLeads = leadAdsMeta.leadAdsEnabled(cfg) && data.leads_permission !== false;
      const sub = await leadAdsMeta.subscribePage({ cfg, pageId: page.id, token: page.access_token, leads: wantLeads });
      if (wantLeads) await db.collection(store.CONNECTIONS).doc(page.id).set({ leads_subscribed: sub.leadsSubscribed, leads_error: sub.leadsError }, { merge: true });
      connected.push(store.publicConnection({ id: page.id, page_id: page.id, page_name: page.name, ig_account_id: page.ig?.id, ig_username: page.ig?.username, status: "connected", connected_at: now, connected_by_name: byName }));
    } catch (err) {
      const message = subscribeErrorMessage(err);
      await store.markConnectionStatus(page.id, err?.code === 190 ? "needs_reconnect" : "error", message);
      failed.push({ page_id: page.id, page_name: page.name, error: message });
    }
  }
  if (connected.length) await pendingRef.delete().catch(() => {});
  return { connected, failed };
}

const metaConnectPages = onCall(async (request) => {
  const caller = await requireSubAccountAdmin(request, request.data?.accountId);
  return connectPages(caller, request.data?.nonce, request.data?.pageIds);
});

const metaConnections = onCall(async (request) => {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  let canManage = false;
  try {
    await requireSubAccountAdmin(request, accountId);
    canManage = true;
  } catch {
    canManage = false;
  }
  const cfg = await config.loadAppConfig();
  const list = await store.listConnectionsForAccount(accountId);
  return { appConfigured: config.isConfigured(cfg), canManage, connections: list.map(store.publicConnection) };
});

async function disconnectPage(accountId, pageId) {
  const conn = await store.loadConnectionByPage(str(pageId, 100));
  if (!conn || conn.sub_account_id !== accountId) throw new HttpsError("not-found", "That Page isn't connected to this sub-account.");
  const cfg = await config.loadAppConfig();
  if (conn.page_token && config.isConfigured(cfg)) {
    try {
      await graph.graphRequest({ method: "DELETE", version: cfg.graph_version, path: `${conn.page_id || conn.id}/subscribed_apps`, token: conn.page_token, appSecret: cfg.app_secret });
    } catch (err) {
      // Already removed on Facebook's side, or the token expired: deleting our copy is what matters.
      console.warn("[meta] unsubscribe failed while disconnecting:", err?.code || "", String(err?.message || "").slice(0, 120));
    }
  }
  await db.collection(store.CONNECTIONS).doc(conn.id).delete();
  return { ok: true, page_id: conn.id };
}

const metaDisconnect = onCall(async (request) => {
  const caller = await requireSubAccountAdmin(request, request.data?.accountId);
  return disconnectPage(caller.accountId, request.data?.pageId);
});

module.exports = {
  saveAppConfig,
  appStatusView,
  buildConnectUrl,
  handleOAuthCallback,
  connectPages,
  annotatePages,
  disconnectPage,
  cloudFunctions: {
    metaSaveAppConfig,
    metaAppStatus,
    metaConnectUrl,
    metaOAuthCallback,
    metaPendingPages,
    metaConnectPages,
    metaConnections,
    metaDisconnect,
  },
};
