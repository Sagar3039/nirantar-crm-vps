/**
 * Connected Gmail / Outlook mailboxes on the VPS: DESIGN + SKELETON, off by default (MAILBOX_SYNC_ENABLED=true and
 * the OAuth client ids / secrets in /etc/nirantar/api.env switch it on). Port target: functions/src/mailbox.js.
 *
 * Design
 *   connect     POST /v1/mailboxes/:provider/connect  -> { url }: OAuth 2.0 authorization code + PKCE (S256); the state
 *               row (email_oauth_states, 10 min) remembers who, which provider and the PKCE verifier.
 *   callback    GET /hooks/mailbox/:provider/callback  (public; redirect URI = PUBLIC_API_URL + that path, registered
 *               in Google Cloud / Entra): code -> tokens, the address from the provider's profile endpoint, the
 *               refresh token sealed with CREDENTIALS_KEY (src/lib/secretBox.js) into email_mailboxes.
 *   send        Gmail users.messages.send (raw MIME, transport.buildMime) / Graph /me/sendMail; campaigns and the
 *               conversation composer pick it like the Firebase version (resolveSendingMailbox: the chosen provider,
 *               else the person's default mailbox, else the workspace's SES sender).
 *   sync        worker loop, one mailbox at a time (FOR UPDATE SKIP LOCKED on email_mailboxes, lease by updated_at):
 *               Gmail users.history.list from sync_cursor (historyId) / Graph messages delta link; new messages ->
 *               the conversations module's inbound email (Activity type email, direction inbound, matched to the
 *               contact by address), our own sent ones -> outbound; cursor saved in the same transaction.
 *   tokens      refreshed 5 minutes before expiry; invalid_grant -> status 'error' with a "reconnect" message.
 * Settings: MAILBOX_SYNC_ENABLED, GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET, MICROSOFT_OAUTH_CLIENT_ID /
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
    idEnv: "GOOGLE_OAUTH_CLIENT_ID",
    secretEnv: "GOOGLE_OAUTH_CLIENT_SECRET",
  },
  microsoft: {
    authUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    profileUrl: "https://graph.microsoft.com/v1.0/me",
    scopes: ["offline_access", "openid", "email", "Mail.ReadWrite", "Mail.Send"],
    idEnv: "MICROSOFT_OAUTH_CLIENT_ID",
    secretEnv: "MICROSOFT_OAUTH_CLIENT_SECRET",
  },
};

export function mailboxConfig(env = process.env) {
  const enabled = env.MAILBOX_SYNC_ENABLED === "true";
  const tenant = env.MICROSOFT_OAUTH_TENANT || "common";
  const apiUrl = String(env.PUBLIC_API_URL || "").replace(/\/+$/, "");
  const providers = {};
  for (const [name, p] of Object.entries(PROVIDERS)) {
    const clientId = env[p.idEnv] || "";
    const clientSecret = env[p.secretEnv] || "";
    providers[name] = {
      configured: Boolean(enabled && clientId && clientSecret && apiUrl),
      clientId, clientSecret,
      authUrl: typeof p.authUrl === "function" ? p.authUrl(tenant) : p.authUrl,
      tokenUrl: typeof p.tokenUrl === "function" ? p.tokenUrl(tenant) : p.tokenUrl,
      profileUrl: p.profileUrl,
      scopes: p.scopes,
      redirectUri: `${apiUrl}/hooks/mailbox/${name}/callback`,
    };
  }
  return { enabled, providers, credentialsKey: env.CREDENTIALS_KEY || "", apiUrl };
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");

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

/** OAuth callback: code -> tokens -> email_mailboxes (refresh token sealed). -> { mailbox, returnUrl } */
export async function finishConnect(pool, cfg, { provider, code, state, fetchImpl = fetch }) {
  const p = cfg.providers[provider];
  if (!p?.configured) throw new Error("Mailbox sync is not enabled on this server.");
  const { rows } = await pool.query("DELETE FROM email_oauth_states WHERE state = $1 AND provider = $2 AND expires_at > now() RETURNING *", [String(state || ""), provider]);
  const st = rows[0];
  if (!st) throw new Error("This sign-in link has expired. Connect the mailbox again.");
  const res = await fetchImpl(p.tokenUrl, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: p.clientId, client_secret: p.clientSecret, code: String(code || ""), redirect_uri: p.redirectUri, grant_type: "authorization_code", code_verifier: st.verifier }),
    signal: AbortSignal.timeout(15000),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) throw new Error(`The provider refused the sign-in (${tok.error || res.status}).`);
  const prof = await (await fetchImpl(p.profileUrl, { headers: { authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(15000) })).json().catch(() => ({}));
  const address = String(prof.emailAddress || prof.mail || prof.userPrincipalName || "").trim().toLowerCase();
  if (!address) throw new Error("The provider did not say which address this is.");
  const box = createSecretBox(cfg.credentialsKey);
  const sealed = box.seal(JSON.stringify({ refresh_token: tok.refresh_token || null, access_token: tok.access_token, expires_at: Date.now() + (Number(tok.expires_in) || 3600) * 1000 }));
  const { rows: m } = await pool.query(
    `INSERT INTO email_mailboxes (id, user_id, provider, email, status, token_enc, scopes, is_default)
     VALUES ($1, $2, $3, $4, 'connected', $5, $6, NOT EXISTS (SELECT 1 FROM email_mailboxes WHERE user_id = $2 AND status = 'connected'))
     ON CONFLICT (user_id, provider, email) DO UPDATE SET status = 'connected', token_enc = EXCLUDED.token_enc, scopes = EXCLUDED.scopes, last_error = NULL, updated_at = now()
     RETURNING id, user_id, provider, email, status, is_default`,
    [`mb_${newId()}`, st.user_id, provider, address, sealed, String(tok.scope || p.scopes.join(" ")).split(/\s+/)],
  );
  return { mailbox: m[0], returnUrl: st.return_url };
}

export const mailboxDoc = (r) => ({ id: r.id, provider: r.provider, email: r.email, status: r.status, is_default: r.is_default, last_synced_at: r.last_synced_at || null, last_error: r.last_error || null });

/** Signed-in routes: list / connect / disconnect the caller's own mailboxes. */
export function mailboxRoutes(api, { pool, HttpError, cfg = mailboxConfig() }) {
  api.get("/mailboxes", async (req) => {
    const { rows } = await pool.query("SELECT * FROM email_mailboxes WHERE user_id = $1 AND status <> 'disconnected' ORDER BY created_at", [req.uid]);
    return { enabled: cfg.enabled, providers: Object.fromEntries(Object.entries(cfg.providers).map(([k, p]) => [k, { configured: p.configured }])), mailboxes: rows.map(mailboxDoc) };
  });
  api.post("/mailboxes/:provider/connect", async (req) => {
    if (!PROVIDERS[req.params.provider]) throw new HttpError(404, "not-found", "Unknown mailbox provider.");
    const url = await startConnect(pool, cfg, { uid: req.uid, provider: req.params.provider, returnUrl: typeof req.body?.returnUrl === "string" ? req.body.returnUrl.slice(0, 500) : null });
    if (!url) throw new HttpError(501, "unimplemented", "Connecting Gmail / Outlook is not switched on for the VPS yet (MAILBOX_SYNC_ENABLED and the OAuth client).");
    return { url };
  });
  api.delete("/mailboxes/:id", async (req) => {
    const { rowCount } = await pool.query("UPDATE email_mailboxes SET status = 'disconnected', token_enc = NULL, updated_at = now() WHERE id = $1 AND user_id = $2", [req.params.id, req.uid]);
    if (!rowCount) throw new HttpError(404, "not-found", "Mailbox not found.");
    return { ok: true };
  });
}

/** Public OAuth callback. */
export function mailboxCallbackRoutes(app, { pool, cfg = mailboxConfig(), fetchImpl = fetch }) {
  app.get("/hooks/mailbox/:provider/callback", async (req, reply) => {
    try {
      const { returnUrl } = await finishConnect(pool, cfg, { provider: req.params.provider, code: req.query?.code, state: req.query?.state, fetchImpl });
      const back = returnUrl && /^https:\/\//.test(returnUrl) ? returnUrl : "/";
      return reply.code(302).header("location", back).send();
    } catch (err) {
      return reply.code(400).header("content-type", "text/plain; charset=utf-8").send(err.message);
    }
  });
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
