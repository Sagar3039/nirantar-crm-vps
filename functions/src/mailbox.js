/**
 * Per-user mailbox synchronization (Gmail + Outlook / Microsoft 365).
 *
 * A Nirantar user's login email is NOT necessarily the mailbox they send
 * from. Each user can connect one Gmail account (Google OAuth 2.0 + Gmail
 * API) and/or one Outlook / Microsoft 365 account (Microsoft identity
 * platform OAuth 2.0 + Microsoft Graph). Once connected, user-composed
 * emails are sent THROUGH that provider's API, so the recipient sees the
 * synchronized mailbox as the From address.
 *
 * Security model:
 *   - Authorization-code flow with PKCE, executed entirely server-side. The
 *     browser only ever receives the provider's consent URL.
 *   - Client secrets live in Cloud Functions secrets (never in frontend code).
 *   - Refresh + access tokens are AES-256-GCM encrypted (tokenCrypto.js)
 *     and stored in OAuthConnections, which Firestore rules deny to every
 *     client. Callables only ever return non-secret metadata.
 *   - Access tokens are refreshed on the backend just before use.
 *   - Disconnect revokes the Google grant and deletes stored credentials
 *     (Microsoft has no per-app refresh-token revocation endpoint; the
 *     stored tokens are deleted and the user can remove app consent from
 *     their Microsoft account page).
 *   - No passwords are ever requested or stored.
 *
 * SendGrid (email.js) is untouched and still used for system / transactional
 * mail and for users who have not synchronized a mailbox.
 */
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const crypto = require("crypto");
const { db } = require("./lib/admin");
const { requireActiveUser } = require("./lib/guard");
const { oauthRedirectUri } = require("./lib/functionUrl");
const { hostingOrigins, configuredAppOrigins } = require("./lib/appUrls");
const { encryptToken, decryptToken, randomUrlSafe, pkceChallenge } = require("./lib/tokenCrypto");

// ---- Secrets (set with `firebase functions:secrets:set <NAME>`) ----------
const GOOGLE_OAUTH_CLIENT_SECRET = defineSecret("GOOGLE_OAUTH_CLIENT_SECRET");
const GOOGLE_OAUTH_CLIENT_ID = defineSecret("GOOGLE_OAUTH_CLIENT_ID");
const MICROSOFT_OAUTH_CLIENT_SECRET = defineSecret("MICROSOFT_OAUTH_CLIENT_SECRET");
const MICROSOFT_OAUTH_CLIENT_ID = defineSecret("MICROSOFT_OAUTH_CLIENT_ID");
const MAILBOX_TOKEN_ENCRYPTION_KEY = defineSecret("MAILBOX_TOKEN_ENCRYPTION_KEY");
/** Every function that refreshes tokens / sends mail must bind these.
 * Note: MICROSOFT_OAUTH_CLIENT_ID is supplied as a standard env var,
 * so we exclude it here to avoid Cloud Run "Secret env overlaps non-secret env" errors.
 */
const MAILBOX_SECRETS = [
  GOOGLE_OAUTH_CLIENT_SECRET,
  GOOGLE_OAUTH_CLIENT_ID,
  MICROSOFT_OAUTH_CLIENT_SECRET,
  MAILBOX_TOKEN_ENCRYPTION_KEY,
];

const CONNECTIONS = "OAuthConnections";
const STATES = "OAuthStates";
const STATE_TTL_MS = 10 * 60 * 1000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Local dev servers. allowedOrigins() adds the project's hosting origins and APP_ORIGIN / APP_BASE_URL (lib/appUrls.js). */
const LOCAL_DEV_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5000",
  "http://127.0.0.1:5000",
];

function microsoftTenant() {
  return (process.env.MICROSOFT_OAUTH_TENANT || "common").trim();
}

const PROVIDERS = {
  google: {
    id: "google",
    label: "Gmail",
    clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID",
    clientId: () => {
      try {
        if (typeof GOOGLE_OAUTH_CLIENT_ID?.value === "function") {
          const val = GOOGLE_OAUTH_CLIENT_ID.value();
          if (val) return String(val).trim();
        }
      } catch (_) {}
      return (process.env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
    },
    clientSecret: () => {
      try {
        if (typeof GOOGLE_OAUTH_CLIENT_SECRET?.value === "function") {
          const val = GOOGLE_OAUTH_CLIENT_SECRET.value();
          if (val) return String(val).trim();
        }
      } catch (_) {}
      return (process.env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
    },
    authUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: () => "https://oauth2.googleapis.com/token",
    // gmail.readonly lets the inbox poll (wave/conversations.js pollMailboxInbound) pull contacts' replies into
    // Conversations. Connections made before it was added keep sending; the poll skips them until reconnected.
    scopes: ["openid", "email", "profile", "https://www.googleapis.com/auth/gmail.send", "https://www.googleapis.com/auth/gmail.readonly"],
    // select_account: the mailbox can differ from whatever Google account the
    // browser is signed into. consent + offline: always get a refresh token.
    authParams: { access_type: "offline", prompt: "select_account consent", include_granted_scopes: "true" },
    hasSendScope: (scope) => /(^|\s)https:\/\/www\.googleapis\.com\/auth\/gmail\.send(\s|$)/.test(scope || ""),
    sendScopeHint: 'Please tick "Send email on your behalf" on the Google consent screen.',
    hasReadScope: (scope) => /(^|\s)https:\/\/www\.googleapis\.com\/auth\/gmail\.(readonly|modify)(\s|$)/.test(scope || ""),
  },
  microsoft: {
    id: "microsoft",
    label: "Outlook",
    clientIdEnv: "MICROSOFT_OAUTH_CLIENT_ID",
    clientId: () => {
      try {
        if (typeof MICROSOFT_OAUTH_CLIENT_ID?.value === "function") {
          const val = MICROSOFT_OAUTH_CLIENT_ID.value();
          if (val) return String(val).trim();
        }
      } catch (_) {}
      return (
        process.env.MICROSOFT_OAUTH_CLIENT_ID ||
        process.env.MICROSOFT_CLIENT_ID ||
        process.env.AZURE_CLIENT_ID ||
        ""
      ).trim();
    },
    clientSecret: () => {
      try {
        if (typeof MICROSOFT_OAUTH_CLIENT_SECRET?.value === "function") {
          const val = MICROSOFT_OAUTH_CLIENT_SECRET.value();
          if (val) return String(val).trim();
        }
      } catch (_) {}
      return (process.env.MICROSOFT_OAUTH_CLIENT_SECRET || "").trim();
    },
    authUrl: () => `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/authorize`,
    tokenUrl: () => `https://login.microsoftonline.com/${microsoftTenant()}/oauth2/v2.0/token`,
    scopes: [
      "openid",
      "email",
      "profile",
      "offline_access",
      "https://graph.microsoft.com/User.Read",
      "https://graph.microsoft.com/Mail.Send",
      "https://graph.microsoft.com/Mail.Read",
    ],
    authParams: { response_mode: "query", prompt: "select_account" },
    hasSendScope: (scope) => /mail\.send/i.test(scope || ""),
    sendScopeHint: "Please accept the Mail.Send permission on the Microsoft consent screen.",
    hasReadScope: (scope) => /mail\.read(\s|$|write)/i.test(scope || ""),
  },
};

function requireProvider(value) {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!PROVIDERS[id]) {
    throw new HttpsError("invalid-argument", 'provider must be "google" or "microsoft".');
  }
  return id;
}

function connectionDocId(uid, provider) {
  return `${uid}_${provider}`;
}

/** Registered with Google and Microsoft: MAILBOX_OAUTH_REDIRECT_URI, else the mailboxOAuthCallback URL. */
function getRedirectUri() {
  return oauthRedirectUri("mailbox");
}

/** Where the OAuth callback may send the browser back: our own web origins, local dev, APP_ALLOWED_ORIGINS. */
function allowedOrigins() {
  const extra = (process.env.APP_ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
  return new Set([...hostingOrigins(), ...configuredAppOrigins(), ...LOCAL_DEV_ORIGINS, ...extra]);
}

/**
 * Only redirect back to our own app after OAuth (no open redirect). The
 * return URL must be on an allow-listed origin, or on the exact origin the
 * authenticated callable request came from.
 */
function validateReturnUrl(returnUrl) {
  let parsed;
  try {
    parsed = new URL(String(returnUrl || ""));
  } catch {
    throw new HttpsError("invalid-argument", "returnUrl must be an absolute URL.");
  }
  if (!["https:", "http:"].includes(parsed.protocol)) {
    throw new HttpsError("invalid-argument", "returnUrl must be http(s).");
  }
  const origins = allowedOrigins();
  if (!origins.has(parsed.origin)) {
    throw new HttpsError(
      "invalid-argument",
      `returnUrl origin ${parsed.origin} is not allowed. Add it to APP_ALLOWED_ORIGINS.`
    );
  }
  parsed.hash = "";
  return parsed.toString();
}

// ---- HTTP helpers -------------------------------------------------------

async function postForm(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const text = await res.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { ok: res.ok, status: res.status, body };
}

async function getJson(url, accessToken) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = body?.error?.message || body?.error_description || body?.error || `HTTP ${res.status}`;
    throw new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
  }
  return body;
}

function providerErrorMessage(body, fallback) {
  if (!body) return fallback;
  if (typeof body.error_description === "string") return body.error_description.split("\r\n")[0];
  if (typeof body.error === "string") return body.error;
  if (body.error?.message) return body.error.message;
  return fallback;
}

// ---- Identity -----------------------------------------------------------

async function fetchIdentity(provider, accessToken) {
  if (provider === "google") {
    const info = await getJson("https://openidconnect.googleapis.com/v1/userinfo", accessToken);
    if (!info.email) throw new Error("Google did not return the account's email address.");
    return { email: String(info.email).toLowerCase(), displayName: info.name || "" };
  }
  const me = await getJson(
    "https://graph.microsoft.com/v1.0/me?$select=displayName,mail,userPrincipalName,otherMails",
    accessToken
  );
  let email = me.mail;
  if (!email || !EMAIL_REGEX.test(email)) {
    if (me.userPrincipalName && EMAIL_REGEX.test(me.userPrincipalName)) {
      email = me.userPrincipalName;
    } else if (Array.isArray(me.otherMails) && me.otherMails.length > 0) {
      email = me.otherMails.find((m) => EMAIL_REGEX.test(m));
    }
  }
  if (!email || !EMAIL_REGEX.test(email)) {
    throw new Error("Microsoft did not return a mailbox address for this account.");
  }
  return { email: String(email).toLowerCase(), displayName: me.displayName || "" };
}

// ---- Token storage / refresh -------------------------------------------

function encKey() {
  try {
    if (typeof MAILBOX_TOKEN_ENCRYPTION_KEY?.value === "function") {
      const val = MAILBOX_TOKEN_ENCRYPTION_KEY.value();
      if (val) return String(val).trim();
    }
  } catch (_) {}
  return (process.env.MAILBOX_TOKEN_ENCRYPTION_KEY || "").trim();
}

async function loadConnection(uid, provider) {
  const snap = await db.collection(CONNECTIONS).doc(connectionDocId(uid, provider)).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function listConnectionsForUser(uid) {
  const snap = await db.collection(CONNECTIONS).where("uid", "==", uid).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => PROVIDERS[c.provider]);
}

/** Non-secret view of a connection - the only shape ever sent to the browser. */
function publicView(conn) {
  return {
    provider: conn.provider,
    label: PROVIDERS[conn.provider]?.label || conn.provider,
    email: conn.email || "",
    display_name: conn.display_name || "",
    status: conn.status || "connected",
    is_default: conn.is_default === true,
    connected_at: conn.connected_at || null,
    last_error: conn.status === "needs_reauth" ? conn.last_error || null : null,
  };
}

async function revokeGoogleToken(token) {
  if (!token) return;
  try {
    await postForm("https://oauth2.googleapis.com/revoke", { token });
  } catch (err) {
    console.warn("[mailbox] Google token revoke failed (continuing):", err.message);
  }
}

async function markNeedsReauth(conn, message) {
  await require("./lib/connectionLost").connectionLost(conn, { kind: "mailbox", label: PROVIDERS[conn.provider]?.label || "email" });
  await db
    .collection(CONNECTIONS)
    .doc(conn.id)
    .set({ status: "needs_reauth", last_error: message, updated_at: new Date().toISOString() }, { merge: true });
}

/** Returns a valid access token for the connection, refreshing it server-side if needed. */
async function getValidAccessToken(conn) {
  const key = encKey();
  if (conn.access_token_enc && Number(conn.access_token_expires_at || 0) > Date.now() + 60 * 1000) {
    return decryptToken(conn.access_token_enc, key);
  }

  const cfg = PROVIDERS[conn.provider];
  const refreshToken = decryptToken(conn.refresh_token_enc, key);
  if (!refreshToken) {
    await markNeedsReauth(conn, "No refresh token stored.");
    throw new HttpsError("failed-precondition", `${cfg.label} needs to be reconnected from My Profile → Email Synchronization.`);
  }

  const params = {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: cfg.clientId(),
    client_secret: cfg.clientSecret(),
  };
  if (conn.provider === "microsoft") params.scope = cfg.scopes.join(" ");

  const { ok, body } = await postForm(cfg.tokenUrl(), params);
  if (!ok || !body.access_token) {
    const msg = providerErrorMessage(body, "Token refresh failed");
    if (body?.error === "invalid_grant" || body?.error === "unauthorized_client" || body?.error === "interaction_required") {
      await markNeedsReauth(conn, msg);
      throw new HttpsError(
        "failed-precondition",
        `Your ${cfg.label} connection (${conn.email}) has expired or was revoked. Reconnect it from My Profile → Email Synchronization.`
      );
    }
    throw new HttpsError("unavailable", `${cfg.label}: could not refresh access token (${msg}).`);
  }

  const patch = {
    access_token_enc: encryptToken(body.access_token, key),
    access_token_expires_at: Date.now() + Math.max(60, Number(body.expires_in || 3600) - 60) * 1000,
    status: "connected",
    last_error: null,
    updated_at: new Date().toISOString(),
  };
  // Microsoft rotates refresh tokens; Google may occasionally return one too.
  if (body.refresh_token) patch.refresh_token_enc = encryptToken(body.refresh_token, key);
  await db.collection(CONNECTIONS).doc(conn.id).set(patch, { merge: true });
  return body.access_token;
}

// ---- MIME / sending -----------------------------------------------------

const PRINTABLE_ASCII = /^[\x20-\x7E]*$/;

function stripCrlf(value) {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

function encodeHeaderValue(value) {
  const v = stripCrlf(value);
  return PRINTABLE_ASCII.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, "utf8").toString("base64")}?=`;
}

function formatAddress(email, name) {
  const addr = stripCrlf(email);
  const display = stripCrlf(name).replace(/["\\]/g, "");
  if (!display) return addr;
  return PRINTABLE_ASCII.test(display) ? `"${display}" <${addr}>` : `${encodeHeaderValue(display)} <${addr}>`;
}

function base64Wrapped(str) {
  return (Buffer.from(String(str || ""), "utf8").toString("base64").match(/.{1,76}/g) || [""]).join("\r\n");
}

function htmlToText(html) {
  return String(html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function textToHtml(text) {
  const escaped = String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\n/g, "<br/>");
  return `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${escaped}</div>`;
}

function base64Buffer(buf) {
  return (Buffer.from(buf).toString("base64").match(/.{1,76}/g) || [""]).join("\r\n");
}

/**
 * RFC 5322 message. Without attachments: multipart/alternative (text + html). With attachments
 * ([{ filename, content_type, data: Buffer }]): multipart/mixed wrapping the alternative part and each file.
 */
/** Extra headers (e.g. List-Unsubscribe) as MIME header lines: safe names only, no CR / LF in values, no core headers. */
const RESERVED_MIME_HEADER = /^(from|to|cc|bcc|subject|reply-to|sender|date|message-id|mime-version|content-.*|return-path|received|dkim-signature)$/i;
function extraHeaderLines(headers) {
  if (!headers || typeof headers !== "object") return [];
  const lines = [];
  for (const [k, v] of Object.entries(headers).slice(0, 20)) {
    const key = String(k || "").trim();
    if (!/^[A-Za-z0-9-]{1,76}$/.test(key) || RESERVED_MIME_HEADER.test(key)) continue;
    const value = stripCrlf(String(v ?? "")).trim().slice(0, 2000);
    if (value) lines.push(`${key}: ${value}`);
  }
  return lines;
}

function buildMimeMessage({ fromEmail, fromName, to, replyTo, subject, text, html, attachments, headers }) {
  const extra = extraHeaderLines(headers);
  if (Array.isArray(attachments) && attachments.length) {
    const mixed = `nirantar_mixed_${crypto.randomBytes(12).toString("hex")}`;
    const alt = `nirantar_${crypto.randomBytes(12).toString("hex")}`;
    const lines = [
      `From: ${formatAddress(fromEmail, fromName)}`,
      `To: ${to.map(stripCrlf).join(", ")}`,
      ...(replyTo ? [`Reply-To: ${stripCrlf(replyTo)}`] : []),
      `Subject: ${encodeHeaderValue(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      ...extra,
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${mixed}"`,
      "",
      `--${mixed}`,
      `Content-Type: multipart/alternative; boundary="${alt}"`,
      "",
      `--${alt}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Wrapped(text),
      `--${alt}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      base64Wrapped(html),
      `--${alt}--`,
    ];
    for (const a of attachments) {
      const name = encodeHeaderValue(String(a.filename || "file").replace(/["\\]/g, ""));
      lines.push(
        `--${mixed}`,
        `Content-Type: ${stripCrlf(a.content_type || "application/octet-stream")}; name="${name}"`,
        `Content-Disposition: attachment; filename="${name}"`,
        "Content-Transfer-Encoding: base64",
        "",
        base64Buffer(a.data)
      );
    }
    lines.push(`--${mixed}--`, "");
    return lines.join("\r\n");
  }
  const boundary = `nirantar_${crypto.randomBytes(12).toString("hex")}`;
  const lines = [
    `From: ${formatAddress(fromEmail, fromName)}`,
    `To: ${to.map(stripCrlf).join(", ")}`,
    ...(replyTo ? [`Reply-To: ${stripCrlf(replyTo)}`] : []),
    `Subject: ${encodeHeaderValue(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    ...extra,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Wrapped(text),
    `--${boundary}`,
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    base64Wrapped(html),
    `--${boundary}--`,
    "",
  ];
  return lines.join("\r\n");
}

async function sendViaGmail(conn, accessToken, msg) {
  const mime = buildMimeMessage({ ...msg, fromEmail: conn.email });
  // Messages with attachments go through the media-upload endpoint (the JSON endpoint caps the request at ~5 MB).
  const res = msg.attachments?.length
    ? await fetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "message/rfc822" },
        body: mime,
      })
    : await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ raw: Buffer.from(mime, "utf8").toString("base64url") }),
      });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const m = body?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) await markNeedsReauth(conn, m);
    if (res.status === 401 || res.status === 403) {
      throw new HttpsError("failed-precondition", `Gmail rejected the send (${m}). Reconnect Gmail from My Profile.`);
    }
    throw new HttpsError("unavailable", `Gmail API: ${m}`);
  }
  return { id: body.id || null, threadId: body.threadId || null };
}

// Microsoft Graph's sendMail takes attachments inline only up to a ~4 MB request.
const GRAPH_INLINE_ATTACHMENT_LIMIT = 3 * 1024 * 1024;

async function sendViaGraph(conn, accessToken, msg) {
  const attachBytes = (msg.attachments || []).reduce((n, a) => n + (a.data?.length || 0), 0);
  if (attachBytes > GRAPH_INLINE_ATTACHMENT_LIMIT) {
    throw new HttpsError("invalid-argument", "Outlook accepts up to 3 MB of attachments per message. Remove a file or share it as a link.");
  }
  const payload = {
    message: {
      subject: stripCrlf(msg.subject),
      body: { contentType: "HTML", content: msg.html },
      toRecipients: msg.to.map((address) => ({ emailAddress: { address } })),
      ...(msg.replyTo ? { replyTo: [{ emailAddress: { address: msg.replyTo } }] } : {}),
      // Microsoft Graph only accepts custom "x-" headers (List-Unsubscribe is not one of them).
      ...(() => {
        const xs = extraHeaderLines(msg.headers).map((l) => l.split(/:\s(.*)/s)).filter(([name]) => /^x-/i.test(name)).slice(0, 5);
        return xs.length ? { internetMessageHeaders: xs.map(([name, value]) => ({ name, value })) } : {};
      })(),
      ...(msg.attachments?.length
        ? {
            attachments: msg.attachments.map((a) => ({
              "@odata.type": "#microsoft.graph.fileAttachment",
              name: a.filename,
              contentType: a.content_type || "application/octet-stream",
              contentBytes: Buffer.from(a.data).toString("base64"),
            })),
          }
        : {}),
    },
    saveToSentItems: true,
  };
  const res = await fetch("https://graph.microsoft.com/v1.0/me/sendMail", {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (res.status !== 202 && !res.ok) {
    const body = await res.json().catch(() => ({}));
    const m = body?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) await markNeedsReauth(conn, m);
    if (res.status === 401 || res.status === 403) {
      throw new HttpsError("failed-precondition", `Outlook rejected the send (${m}). Reconnect Outlook from My Profile.`);
    }
    throw new HttpsError("unavailable", `Microsoft Graph: ${m}`);
  }
  return { id: res.headers.get("request-id") || null };
}

/**
 * Picks which synchronized mailbox to send from.
 *   - requestedProvider given  -> that mailbox, which must be connected.
 *   - otherwise                -> the user's default connected mailbox,
 *                                 else any connected mailbox, else null
 *                                 (caller falls back to SendGrid).
 */
async function resolveSendingMailbox(uid, requestedProvider) {
  if (requestedProvider) {
    const provider = requireProvider(requestedProvider);
    const conn = await loadConnection(uid, provider);
    if (!conn) {
      throw new HttpsError(
        "failed-precondition",
        `${PROVIDERS[provider].label} is not synchronized for your user. Connect it from My Profile → Email Synchronization.`
      );
    }
    return conn;
  }
  const all = await listConnectionsForUser(uid);
  if (!all.length) return null;
  return all.find((c) => c.is_default) || all[0];
}

/**
 * Sends an email through the user's synchronized mailbox. From = the mailbox address. `headers`: extra headers such
 * as List-Unsubscribe (Gmail: all safe ones; Outlook / Graph: only x- headers).
 */
async function sendFromMailbox(conn, { to, subject, text, html, replyTo, fromName, attachments, headers }) {
  const recipients = Array.isArray(to) ? to : [to];
  const finalHtml = html || textToHtml(text);
  const finalText = text || htmlToText(html);
  const msg = { to: recipients, subject: String(subject).trim(), text: finalText, html: finalHtml, replyTo, fromName, attachments: attachments || [], headers: headers || null };

  const accessToken = await getValidAccessToken(conn);
  const result = conn.provider === "google" ? await sendViaGmail(conn, accessToken, msg) : await sendViaGraph(conn, accessToken, msg);

  return {
    success: true,
    id: result.id || null,
    from: conn.email,
    to: recipients,
    provider: conn.provider,
  };
}

// ---- Callables ----------------------------------------------------------

/** Returns the consent URL for the chosen provider. Tokens never touch the browser. */
const startMailboxOAuth = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const { uid } = await requireActiveUser(request);
  const provider = requireProvider(request.data?.provider);
  const cfg = PROVIDERS[provider];
  const clientId = cfg.clientId();
  if (!clientId) {
    throw new HttpsError(
      "failed-precondition",
      `${cfg.label} synchronization is not configured on the server yet (missing ${cfg.clientIdEnv}).`
    );
  }

  const returnUrl = validateReturnUrl(request.data?.returnUrl);
  const state = randomUrlSafe(32);
  const codeVerifier = randomUrlSafe(48);
  const redirectUri = getRedirectUri();

  await db.collection(STATES).doc(state).set({
    uid,
    provider,
    return_url: returnUrl,
    code_verifier: codeVerifier,
    redirect_uri: redirectUri,
    created_at: new Date().toISOString(),
    expires_at: Date.now() + STATE_TTL_MS,
  });

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: cfg.scopes.join(" "),
    state,
    code_challenge: pkceChallenge(codeVerifier),
    code_challenge_method: "S256",
    ...cfg.authParams,
  });

  return { url: `${cfg.authUrl()}?${params.toString()}` };
});

/** Connected mailboxes for the signed-in user (metadata only - never tokens). */
const listMailboxConnections = onCall({ secrets: MAILBOX_SECRETS }, async (request) => {
  const { uid } = await requireActiveUser(request);
  const conns = await listConnectionsForUser(uid);
  return {
    connections: conns.map(publicView),
    configured: {
      google: Boolean(PROVIDERS.google.clientId()),
      microsoft: Boolean(PROVIDERS.microsoft.clientId()),
    },
  };
});

/** Chooses which synchronized mailbox is preselected as the sending account. */
const setDefaultMailbox = onCall(async (request) => {
  const { uid } = await requireActiveUser(request);
  const provider = requireProvider(request.data?.provider);
  const conns = await listConnectionsForUser(uid);
  if (!conns.some((c) => c.provider === provider)) {
    throw new HttpsError("failed-precondition", `${PROVIDERS[provider].label} is not connected.`);
  }
  const batch = db.batch();
  for (const c of conns) {
    batch.set(db.collection(CONNECTIONS).doc(c.id), { is_default: c.provider === provider }, { merge: true });
  }
  await batch.commit();
  return { success: true, provider };
});

/** Revokes (Google) and deletes the stored credentials for one provider. */
const disconnectMailbox = onCall({ secrets: [MAILBOX_TOKEN_ENCRYPTION_KEY] }, async (request) => {
  const { uid } = await requireActiveUser(request);
  const provider = requireProvider(request.data?.provider);
  const conn = await loadConnection(uid, provider);
  if (!conn) return { success: true, provider, alreadyDisconnected: true };

  let revoked = false;
  if (provider === "google") {
    try {
      const refreshToken = decryptToken(conn.refresh_token_enc, encKey());
      await revokeGoogleToken(refreshToken);
      revoked = true;
    } catch (err) {
      console.warn("[mailbox] Could not decrypt/revoke Google token, deleting anyway:", err.message);
    }
  }

  await db.collection(CONNECTIONS).doc(conn.id).delete();

  if (conn.is_default) {
    const remaining = await listConnectionsForUser(uid);
    if (remaining.length) {
      await db.collection(CONNECTIONS).doc(remaining[0].id).set({ is_default: true }, { merge: true });
    }
  }

  return { success: true, provider, revoked };
});

// ---- OAuth redirect endpoint -------------------------------------------

function redirectBack(res, returnUrl, params) {
  const url = new URL(returnUrl);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  res.set("Cache-Control", "no-store");
  res.redirect(302, url.toString());
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/**
 * Google / Microsoft redirect here after consent (GET ?code=&state=).
 * Register this exact URL as the redirect URI in both consoles - see
 * EMAIL_SYNC.md.
 */
const mailboxOAuthCallback = onRequest({ secrets: MAILBOX_SECRETS }, async (req, res) => {
  const { code, state, error, error_description: errorDescription } = req.query || {};
  let returnUrl = null;
  let provider = null;

  try {
    if (!state || typeof state !== "string") throw new Error("Missing OAuth state.");
    const stateRef = db.collection(STATES).doc(state);
    const stateSnap = await stateRef.get();
    if (!stateSnap.exists) throw new Error("This connection link has expired or was already used. Please try again.");
    const st = stateSnap.data();
    await stateRef.delete(); // single use

    returnUrl = st.return_url;
    provider = st.provider;
    const cfg = PROVIDERS[provider];
    if (!cfg) throw new Error("Unknown provider.");
    if (Date.now() > Number(st.expires_at || 0)) throw new Error("The connection request expired. Please try again.");
    if (error) {
      throw new Error(error === "access_denied" ? "Permission was not granted." : String(errorDescription || error));
    }
    if (!code || typeof code !== "string") throw new Error("Missing authorization code.");

    // Exchange the code (with PKCE verifier + client secret) for tokens.
    const { ok, body: tokens } = await postForm(cfg.tokenUrl(), {
      grant_type: "authorization_code",
      code,
      redirect_uri: st.redirect_uri,
      client_id: cfg.clientId(),
      client_secret: cfg.clientSecret(),
      code_verifier: st.code_verifier,
      ...(provider === "microsoft" ? { scope: cfg.scopes.join(" ") } : {}),
    });
    if (!ok || !tokens.access_token) {
      throw new Error(`${cfg.label} token exchange failed: ${providerErrorMessage(tokens, "unknown error")}`);
    }
    if (tokens.scope && !cfg.hasSendScope(tokens.scope)) {
      if (provider === "google") await revokeGoogleToken(tokens.refresh_token || tokens.access_token);
      throw new Error(`Send permission was not granted. ${cfg.sendScopeHint}`);
    }

    const identity = await fetchIdentity(provider, tokens.access_token);
    const key = encKey();
    const docRef = db.collection(CONNECTIONS).doc(connectionDocId(st.uid, provider));
    const existing = (await docRef.get()).data() || null;

    const refreshToken = tokens.refresh_token || (existing && existing.email === identity.email ? decryptToken(existing.refresh_token_enc, key) : null);
    if (!refreshToken) {
      throw new Error(`${cfg.label} did not return a refresh token. Remove Nirantar from your account's connected apps and try again.`);
    }

    // Reconnecting the same provider with a DIFFERENT account: revoke the old grant.
    if (existing && existing.email !== identity.email && provider === "google") {
      try {
        await revokeGoogleToken(decryptToken(existing.refresh_token_enc, key));
      } catch (e) {
        console.warn("[mailbox] Could not revoke previous Google grant:", e.message);
      }
    }

    const others = (await listConnectionsForUser(st.uid)).filter((c) => c.provider !== provider);
    const isDefault = existing?.is_default === true || !others.some((c) => c.is_default);
    const now = new Date().toISOString();

    await docRef.set({
      uid: st.uid,
      provider,
      email: identity.email,
      display_name: identity.displayName,
      status: "connected",
      last_error: null,
      scopes: tokens.scope || cfg.scopes.join(" "),
      refresh_token_enc: encryptToken(refreshToken, key),
      access_token_enc: encryptToken(tokens.access_token, key),
      access_token_expires_at: Date.now() + Math.max(60, Number(tokens.expires_in || 3600) - 60) * 1000,
      is_default: isDefault,
      connected_at: existing?.email === identity.email ? existing.connected_at || now : now,
      updated_at: now,
    });

    redirectBack(res, returnUrl, { mailbox_connected: provider, mailbox_email: identity.email });
  } catch (err) {
    console.error("[mailbox] OAuth callback failed:", err.message);
    if (returnUrl) {
      redirectBack(res, returnUrl, { mailbox_error: err.message || "Connection failed", mailbox_provider: provider });
      return;
    }
    res
      .status(400)
      .set("Cache-Control", "no-store")
      .send(
        `<!doctype html><meta charset="utf-8"><title>Mailbox connection failed</title>` +
          `<body style="font-family:sans-serif;padding:40px"><h2>Mailbox connection failed</h2>` +
          `<p>${escapeHtml(err.message)}</p><p>Close this tab and try again from Nirantar.</p></body>`
      );
  }
});

module.exports = {
  MAILBOX_SECRETS,
  PROVIDERS,
  CONNECTIONS,
  getValidAccessToken,
  htmlToText,
  resolveSendingMailbox,
  sendFromMailbox,
  // exported for unit tests
  buildMimeMessage,
  validateReturnUrl,
  allowedOrigins,
  getRedirectUri,
  encKey,
  postForm,
  providerErrorMessage,
  getJson,
  revokeGoogleToken,
  // Cloud Functions
  startMailboxOAuth,
  listMailboxConnections,
  setDefaultMailbox,
  disconnectMailbox,
  mailboxOAuthCallback,
};
