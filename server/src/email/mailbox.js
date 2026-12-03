/**
 * Connected Gmail / Outlook mailboxes on the VPS. Connecting, listing, the default mailbox and disconnecting are the
 * Firebase callables of functions/src/mailbox.js (startMailboxOAuth, listMailboxConnections, setDefaultMailbox,
 * disconnectMailbox + mailboxOAuthCallback), on when the OAuth client ids / secrets, CREDENTIALS_KEY and the redirect
 * URI are set in /etc/nirantar/api.env. The background sync loop is a SKELETON, off by default (MAILBOX_SYNC_ENABLED).
 *
 * Design
 *   connect     POST /v1/mailboxes/:provider/connect  -> { url }: OAuth 2.0 authorization code + PKCE (S256); the state
 *               row (email_oauth_states, 10 min) remembers who, which provider and the PKCE verifier.
 *   callback    GET /hooks/mailbox/callback  (public; redirect URI = MAILBOX_OAUTH_REDIRECT_URI, default PUBLIC_API_URL +
 *               that path, registered in Google Cloud / Entra): code -> tokens, the address from the provider's profile
 *               endpoint, the refresh token sealed with CREDENTIALS_KEY (src/lib/secretBox.js) into email_mailboxes, then
 *               back to the app with ?mailbox_connected= / ?mailbox_error= like the Firebase callback.
 *   send        Gmail users.messages.send (raw MIME, transport.buildMime) / Graph /me/sendMail; campaigns and the
 *               conversation composer pick it like the Firebase version (resolveSendingMailbox: the chosen provider,
 *               else the person's default mailbox, else the workspace's SES sender).
 *   sync        worker loop, one mailbox at a time (FOR UPDATE SKIP LOCKED on email_mailboxes, lease by updated_at):
 *               Gmail users.history.list from sync_cursor (historyId) / Graph messages delta link; new messages ->
 *               the conversations module's inbound email (Activity type email, direction inbound, matched to the
 *               contact by address), our own sent ones -> outbound; cursor saved in the same transaction.
 *   tokens      refreshed 5 minutes before expiry; invalid_grant -> status 'error' with a "reconnect" message.
 * Settings: MAILBOX_OAUTH_REDIRECT_URI, MAILBOX_SYNC_ENABLED, GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET, MICROSOFT_OAUTH_CLIENT_ID /
 *   MICROSOFT_OAUTH_CLIENT_SECRET / MICROSOFT_OAUTH_TENANT (default "common"), CREDENTIALS_KEY.
 * Not built yet (skeleton): the message mapping into conversations and sending through a mailbox.
 */
import { createHash, randomBytes } from "node:crypto";
import { createSecretBox } from "../lib/secretBox.js";
import { newId } from "../lib/ids.js";

export const PROVIDERS = {
  google: {
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    profileUrl: "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    scopes: ["openid", "email", "https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/gmail.send"],
    label: "Gmail",
    idEnv: "GOOGLE_OAUTH_CLIENT_ID",
    secretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
  },
  microsoft: {
    authUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    profileUrl: "https://graph.microsoft.com/v1.0/me",
    scopes: ["offline_access", "openid", "email", "Mail.ReadWrite", "Mail.Send"],
    label: "Outlook",
    idEnv: "MICROSOFT_OAUTH_CLIENT_ID",
    secretEnv: "MICROSOFT_OAUTH_CLIENT_SECRET",
  },
};

export function mailboxConfig(env = process.env) {
  const enabled = env.MAILBOX_SYNC_ENABLED === "true";
  const tenant = env.MICROSOFT_OAUTH_TENANT || "common";
  const apiUrl = String(env.PUBLIC_API_URL || "").replace(/\/+$/, "");
  // ONE redirect URI for both providers (the provider is in the state row), like the Firebase mailboxOAuthCallback:
  // register it in Google Cloud and Microsoft Entra (docs/vps/FIREBASE_ZERO.md). Default PUBLIC_API_URL + /hooks/mailbox/callback.
  const redirectUri = String(env.MAILBOX_OAUTH_REDIRECT_URI || (apiUrl ? `${apiUrl}/hooks/mailbox/callback` : "")).trim();
  // Where the callback may send the browser back (no open redirect): the app's own origins.
  const allowedOrigins = new Set([env.CORS_ORIGINS, env.APP_ALLOWED_ORIGINS, env.APP_ORIGIN].flatMap((v) => String(v || "").split(",")).map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean));
  const providers = {};
  for (const [name, p] of Object.entries(PROVIDERS)) {
    const clientId = env[p.idEnv] || "";
    const clientSecret = env[p.secretEnv] || "";
    providers[name] = {
      // Connecting (and sending through the mailbox) needs the OAuth client, the redirect and the key that seals the
      // tokens; MAILBOX_SYNC_ENABLED only switches the background sync loop on.
      configured: Boolean(clientId && clientSecret && redirectUri && env.CREDENTIALS_KEY),
      clientId, clientSecret,
      authUrl: typeof p.authUrl === "function" ? p.authUrl(tenant) : p.authUrl,
      tokenUrl: typeof p.tokenUrl === "function" ? p.tokenUrl(tenant) : p.tokenUrl,
      profileUrl: p.profileUrl,
      scopes: p.scopes,
      label: p.label,
      redirectUri,
    };
  }
  return { enabled, providers, credentialsKey: env.CREDENTIALS_KEY || "", apiUrl, redirectUri, allowedOrigins };
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

/** Only back to our own app after the consent screen (no open redirect). -> the URL without its #hash, or null. */
export function cleanReturnUrl(cfg, returnUrl) {
  let u;
  try { u = new URL(String(returnUrl || "")); } catch { return null; }
  if (!["https:", "http:"].includes(u.protocol)) return null;
  if (cfg.allowedOrigins?.size && !cfg.allowedOrigins.has(u.origin)) return null;
  if (u.protocol === "http:" && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return null;
  u.hash = "";
  return u.toString().slice(0, 1000);
}

/** The provider's consent page for this person (state + PKCE stored). */
export async function startConnect(pool, cfg, { uid, provider, returnUrl = null, now = Date.now() }) {
  const p = cfg.providers[provider];
  if (!p?.configured) return null;
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));
  await pool.query("INSERT INTO email_oauth_states (state, user_id, provider, return_url, verifier, expires_at) VALUES ($1, $2, $3, $4, $5, $6)", [state, uid, provider, returnUrl, verifier, new Date(now + 10 * 60000).toISOString()]);
  const q = new URLSearchParams({
    client_id: p.clientId, redirect_uri: p.redirectUri, response_type: "code", scope: p.scopes.join(" "), state,
    code_challenge: b64url(createHash("sha256").update(verifier).digest()), code_challenge_method: "S256",
    ...(provider === "google" ? { access_type: "offline", prompt: "consent", include_granted_scopes: "true" } : { prompt: "select_account" }),
  });
  return `${p.authUrl}?${q}`;
}

/** A sign-in error that still knows where to send the browser back. */
class ConnectError extends Error {
  constructor(message, { returnUrl = null, provider = null } = {}) {
    super(message);
    this.returnUrl = returnUrl;
    this.provider = provider;
  }
}

const hasSendScope = (provider, scope) => (provider === "google" ? /gmail\.(send|modify|compose)|mail\.google\.com/.test(scope) : /Mail\.Send/i.test(scope));

/**
 * OAuth callback: code -> tokens -> email_mailboxes (refresh token sealed). One connected mailbox per person and
 * provider, like the Firebase MailboxConnection (uid + provider): connecting another address of the same provider
 * replaces the previous one. `provider` null = read it from the state row (the shared redirect URI).
 * -> { mailbox, returnUrl, provider }; throws ConnectError (with the return URL when the state was found).
 */
export async function finishConnect(pool, cfg, { provider = null, code, state, error = null, errorDescription = null, fetchImpl = fetch }) {
  const { rows } = await pool.query("DELETE FROM email_oauth_states WHERE state = $1 RETURNING *, expires_at > now() AS fresh", [String(state || "")]);
  const st = rows[0];
  if (!st || (provider && st.provider !== provider)) throw new ConnectError("This connection link has expired or was already used. Please try again.");
  const ctx = { returnUrl: st.return_url, provider: st.provider };
  const p = cfg.providers[st.provider];
  if (!p?.configured) throw new ConnectError("Mailbox sync is not set up on this server.", ctx);
  if (!st.fresh) throw new ConnectError("The connection request expired. Please try again.", ctx);
  if (error) throw new ConnectError(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error).slice(0, 300), ctx);
  if (!code) throw new ConnectError("Missing authorization code.", ctx);
  const res = await fetchImpl(p.tokenUrl, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: p.clientId, client_secret: p.clientSecret, code: String(code), redirect_uri: p.redirectUri, grant_type: "authorization_code", code_verifier: st.verifier,
      ...(st.provider === "microsoft" ? { scope: p.scopes.join(" ") } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) throw new ConnectError(`${p.label} token exchange failed: ${tok.error_description || tok.error || res.status}.`, ctx);
  if (tok.scope && !hasSendScope(st.provider, tok.scope)) throw new ConnectError(`Send permission was not granted. Tick "Send email on your behalf" on the ${p.label} consent screen.`, ctx);
  const prof = await (await fetchImpl(p.profileUrl, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(15000) })).json().catch(() => ({}));
  const address = String(prof.emailAddress || prof.mail || prof.userPrincipalName || "").trim().toLowerCase();
  if (!address) throw new ConnectError(`${p.label} did not say which address this is.`, ctx);
  const box = createSecretBox(cfg.credentialsKey);
  const { rows: prevRows } = await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND provider = $2 AND status <> 'disconnected' ORDER BY updated_at DESC", [st.user_id, st.provider]);
  const same = prevRows.find((r) => r.email === address);
  let refreshToken = tok.refresh_token || null;
  if (!refreshToken && same?.token_enc) {
    try { refreshToken = JSON.parse(box.open(same.token_enc)).refresh_token || null; } catch { refreshToken = null; }
  }
  if (!refreshToken) throw new ConnectError(`${p.label} did not return a refresh token. Remove the CRM from your account's connected apps and try again.`, ctx);
  const sealed = box.seal(JSON.stringify({ refresh_token: refreshToken, access_token: tok.access_token, expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000 }));
  const { rows: others } = await pool.query("SELECT 1 FROM email_mailboxes WHERE user_id = $1 AND provider <> $2 AND status = 'connected' AND is_default LIMIT 1", [st.user_id, st.provider]);
  const isDefault = prevRows.some((r) => r.is_default) || !others.length;
  // one mailbox per provider: an older address of this provider is replaced
  await pool.query("UPDATE email_mailboxes SET status = 'disconnected', token_enc = NULL, is_default = false, updated_at = now() WHERE user_id = $1 AND provider = $2 AND email <> $3 AND status <> 'disconnected'", [st.user_id, st.provider, address]);
  const { rows: m } = await pool.query(
    `INSERT INTO email_mailboxes (id, user_id, provider, email, status, token_enc, scopes, is_default)
     VALUES ($1, $2, $3, $4, 'connected', $5, $6, $7)
     ON CONFLICT (user_id, provider, email) DO UPDATE SET status = 'connected', token_enc = EXCLUDED.token_enc, scopes = EXCLUDED.scopes, is_default = EXCLUDED.is_default, last_error = NULL, updated_at = now()
     RETURNING id, user_id, provider, email, status, is_default, created_at`,
    [`mb_${newId()}`, st.user_id, st.provider, address, sealed, String(tok.scope || p.scopes.join(" ")).split(/\s+/), isDefault],
  );
  return { mailbox: m[0], returnUrl: st.return_url, provider: st.provider };
}

export const mailboxDoc = (r) => ({ id: r.id, provider: r.provider, email: r.email, status: r.status, is_default: r.is_default, last_synced_at: r.last_synced_at || null, last_error: r.last_error || null });

/** listMailboxConnections' item (functions/src/mailbox.js publicView): metadata only, never tokens. */
export const connectionView = (r) => ({
  provider: r.provider,
  label: PROVIDERS[r.provider]?.label || r.provider,
  email: r.email || "",
  display_name: "",
  status: r.status === "error" ? "needs_reauth" : r.status || "connected",
  is_default: r.is_default === true,
  connected_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at || null,
  last_error: r.status === "error" ? r.last_error || null : null,
});

async function revokeGoogle(fetchImpl, box, row) {
  try {
    const t = JSON.parse(box.open(row.token_enc));
    const token = t.refresh_token || t.access_token;
    if (token) await fetchImpl("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000) });
    return true;
  } catch {
    return false; // removed here anyway
  }
}

/**
 * Signed-in routes: the caller's own mailboxes.
 *   REST: GET /v1/mailboxes, POST /v1/mailboxes/:provider/connect, DELETE /v1/mailboxes/:id
 *   the Firebase callables with their payloads and answers (src/lib/mailboxService.js):
 *     POST /v1/callables/listMailboxConnections {}                       -> { connections, configured: { google, microsoft } }
 *     POST /v1/callables/startMailboxOAuth      { provider, returnUrl }  -> { url }
 *     POST /v1/callables/setDefaultMailbox      { provider }             -> { success, provider }
 *     POST /v1/callables/disconnectMailbox      { provider }             -> { success, provider, revoked | alreadyDisconnected }
 */
export function mailboxRoutes(api, { pool, HttpError, cfg = mailboxConfig(), activeUser = null, fetchImpl = fetch }) {
  const active = async (req) => (activeUser ? activeUser(req) : null);
  const providerOf = (v) => {
    if (!PROVIDERS[v]) throw new HttpError(400, "invalid-argument", "provider must be \"google\" or \"microsoft\".");
    return v;
  };
  const connected = async (uid) => (await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND status IN ('connected', 'error') ORDER BY created_at", [uid])).rows;

  api.get("/mailboxes", async (req) => {
    const { rows } = await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND status <> 'disconnected' ORDER BY created_at", [req.uid]);
    return { enabled: cfg.enabled, providers: Object.fromEntries(Object.entries(cfg.providers).map(([k, p]) => [k, { configured: p.configured }])), mailboxes: rows.map(mailboxDoc) };
  });
  api.post("/mailboxes/:provider/connect", async (req) => {
    if (!PROVIDERS[req.params.provider]) throw new HttpError(404, "not-found", "Unknown mailbox provider.");
    const url = await startConnect(pool, cfg, { uid: req.uid, provider: req.params.provider, returnUrl: cleanReturnUrl(cfg, req.body?.returnUrl) });
    if (!url) throw new HttpError(412, "failed-precondition", "Connecting Gmail / Outlook is not set up on this server yet (the OAuth client and CREDENTIALS_KEY).");
    return { url };
  });
  api.delete("/mailboxes/:id", async (req) => {
    const { rowCount } = await pool.query("UPDATE email_mailboxes SET status = 'disconnected', token_enc = NULL, updated_at = now() WHERE id = $1 AND user_id = $2", [req.params.id, req.uid]);
    if (!rowCount) throw new HttpError(404, "not-found", "Mailbox not found.");
    return { ok: true };
  });

  api.post("/callables/listMailboxConnections", async (req) => {
    await active(req);
    return {
      connections: (await connected(req.uid)).map(connectionView),
      configured: Object.fromEntries(Object.entries(cfg.providers).map(([k, p]) => [k, p.configured])),
    };
  });
  api.post("/callables/startMailboxOAuth", async (req) => {
    await active(req);
    const provider = providerOf(req.body?.provider);
    if (!cfg.providers[provider]?.configured) throw new HttpError(412, "failed-precondition", `${PROVIDERS[provider].label} synchronization is not configured on the server yet (missing ${PROVIDERS[provider].idEnv}).`);
    const returnUrl = cleanReturnUrl(cfg, req.body?.returnUrl);
    if (!returnUrl) throw new HttpError(400, "invalid-argument", "returnUrl must be an absolute URL of this app.");
    return { url: await startConnect(pool, cfg, { uid: req.uid, provider, returnUrl }) };
  });
  api.post("/callables/setDefaultMailbox", async (req) => {
    await active(req);
    const provider = providerOf(req.body?.provider);
    const rows = await connected(req.uid);
    if (!rows.some((r) => r.provider === provider)) throw new HttpError(412, "failed-precondition", `${PROVIDERS[provider].label} is not connected.`);
    await pool.query("UPDATE email_mailboxes SET is_default = (provider = $2), updated_at = now() WHERE user_id = $1 AND status IN ('connected', 'error')", [req.uid, provider]);
    return { success: true, provider };
  });
  api.post("/callables/disconnectMailbox", async (req) => {
    await active(req);
    const provider = providerOf(req.body?.provider);
    const rows = (await connected(req.uid)).filter((r) => r.provider === provider);
    if (!rows.length) return { success: true, provider, alreadyDisconnected: true };
    let revoked = false;
    if (provider === "google" && cfg.credentialsKey) {
      const box = createSecretBox(cfg.credentialsKey);
      for (const r of rows) if (r.token_enc) revoked = (await revokeGoogle(fetchImpl, box, r)) || revoked;
    }
    await pool.query("UPDATE email_mailboxes SET status = 'disconnected', token_enc = NULL, is_default = false, updated_at = now() WHERE user_id = $1 AND provider = $2 AND status <> 'disconnected'", [req.uid, provider]);
    if (rows.some((r) => r.is_default)) {
      await pool.query(
        "UPDATE email_mailboxes SET is_default = true, updated_at = now() WHERE id = (SELECT id FROM email_mailboxes WHERE user_id = $1 AND status IN ('connected', 'error') ORDER BY created_at LIMIT 1)",
        [req.uid],
      );
    }
    return { success: true, provider, revoked };
  });
}

const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** Back to the app with ?mailbox_connected=<provider>&mailbox_email= or ?mailbox_error=&mailbox_provider= (as on Firebase). */
function backTo(reply, returnUrl, params) {
  const u = new URL(returnUrl);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return reply.code(302).header("cache-control", "no-store").header("location", u.toString()).send();
}

/**
 * Public OAuth callback. GET /hooks/mailbox/callback (the one redirect URI; the provider comes from the state row) and
 * the older per-provider GET /hooks/mailbox/:provider/callback. On crm.inasuitcase.com the Firebase path
 * /oauth/mailbox/callback reaches the first one (deploy/vps/caddy/Caddyfile).
 */
export function mailboxCallbackRoutes(app, { pool, cfg = mailboxConfig(), fetchImpl = fetch }) {
  const handle = (provider) => async (req, reply) => {
    const q = req.query || {};
    try {
      const r = await finishConnect(pool, cfg, { provider, code: q.code, state: q.state, error: q.error, errorDescription: q.error_description, fetchImpl });
      const back = cleanReturnUrl(cfg, r.returnUrl);
      if (back) return backTo(reply, back, { mailbox_connected: r.provider, mailbox_email: r.mailbox.email });
      return reply.code(302).header("cache-control", "no-store").header("location", "/").send();
    } catch (err) {
      const back = cleanReturnUrl(cfg, err.returnUrl);
      if (back) return backTo(reply, back, { mailbox_error: err.message || "Connection failed", mailbox_provider: err.provider });
      return reply.code(400).header("cache-control", "no-store").header("content-type", "text/html; charset=utf-8")
        .send(`<!doctype html><meta charset="utf-8"><title>Mailbox connection failed</title><body style="font-family:sans-serif;padding:40px"><h2>Mailbox connection failed</h2><p>${esc(err.message)}</p><p>Close this tab and try again from the CRM.</p></body>`);
    }
  };
  app.get("/hooks/mailbox/callback", handle(null));
  app.get("/hooks/mailbox/:provider/callback", (req, reply) => handle(PROVIDERS[req.params.provider] ? req.params.provider : "_unknown")(req, reply));
}

/**
 * The sync loop (skeleton). runOnce() takes one connected mailbox whose turn it is and would pull its changes; until
 * the conversations mapping exists it only records that sync is pending, so nothing is lost when it is switched on.
 */
export function createMailboxSync({ pool, cfg = mailboxConfig(), log = () => {} }) {
  return {
    enabled: cfg.enabled,
    async runOnce() {
      if (!cfg.enabled) return 0;
      const { rows } = await pool.query(
        `UPDATE email_mailboxes m SET updated_at = now() FROM (
           SELECT id FROM email_mailboxes WHERE status = 'connected' AND (last_synced_at IS NULL OR last_synced_at < now() - interval '2 minutes')
            ORDER BY last_synced_at NULLS FIRST LIMIT 1 FOR UPDATE SKIP LOCKED) x WHERE m.id = x.id RETURNING m.*`,
      );
      for (const m of rows) {
        log(`mailbox ${m.id} (${m.provider}): sync not implemented yet`);
        await pool.query("UPDATE email_mailboxes SET last_error = 'Sync is not implemented on the VPS yet.', updated_at = now() WHERE id = $1", [m.id]);
      }
      return rows.length;
    },
  };
}
