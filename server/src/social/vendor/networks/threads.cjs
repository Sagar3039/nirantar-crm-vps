/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/threads.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Threads (Meta Threads API, graph.threads.net). Its own app id / secret (Meta app > Use cases > Threads API).
 * Scopes: threads_basic, threads_content_publish. Tokens: short-lived -> long-lived (60 days), refreshed with
 * th_refresh_token before they expire (a long-lived token is its own refresh token).
 * Publishing is two-step like Instagram: a container, then threads_publish; media containers are polled until FINISHED.
 * First comment = a reply to the published thread.
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, fromStatus, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const API = "https://graph.threads.net";
const VERSION = "v1.0";
const SCOPES = ["threads_basic", "threads_content_publish"];
const POLL_MS = 30 * 1000;

function mapError(res) {
  const e = res?.json?.error || {};
  const code = Number(e.code);
  const msg = clip(e.error_user_msg || e.message || "", 220);
  if (code === 190 || res?.status === 401) return new SocialError("Threads sign-in expired or was revoked. Reconnect the account.", { reconnect: true, code: "threads_190", status: res?.status });
  if ([4, 17, 32, 613].includes(code)) return new SocialError("Threads is limiting how fast posts can go out. It will be retried automatically.", { retryable: true, code: `threads_${code}`, status: res?.status });
  if (code === 1 || code === 2 || e.is_transient === true || res?.status >= 500) return new SocialError("Threads had a temporary problem. It will be retried automatically.", { retryable: true, code: `threads_${code || res?.status}`, status: res?.status });
  if (code === 10 || (code >= 200 && code <= 299)) return new SocialError(`Threads didn't allow this app to publish${msg ? ` (${msg})` : ""}. Reconnect and allow every permission.`, { code: `threads_${code}`, status: res?.status });
  if (msg) return new SocialError(`Threads rejected the post: ${msg}`, { code: `threads_${code || res?.status}`, status: res?.status });
  return fromStatus("Threads", res?.status || 0, "", "threads_error");
}

async function call({ method = "GET", path, token, query = {}, form }) {
  const url = new URL(`${API}/${path.startsWith("oauth") || path.startsWith("access_token") || path.startsWith("refresh_access_token") ? "" : `${VERSION}/`}${path}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: token ? { Authorization: `Bearer ${token}` } : {}, form });
  } catch (err) {
    throw fromTransport("Threads", err);
  }
  if (!res.ok || res.json?.error) throw mapError(res);
  return res.json || {};
}

async function status(token, id) {
  const r = await call({ path: id, token, query: { fields: "status,error_message" } });
  return { code: String(r.status || ""), detail: String(r.error_message || "") };
}

async function readyAll(token, ids) {
  for (const id of ids) {
    const st = await status(token, id);
    if (st.code === "FINISHED" || st.code === "PUBLISHED") continue;
    if (st.code === "ERROR" || st.code === "EXPIRED") throw new SocialError(`Threads couldn't process the media${st.detail ? `: ${clip(st.detail, 200)}` : "."}`, { code: "threads_processing_failed" });
    return false;
  }
  return true;
}

async function publishContainer(token, userId, creationId) {
  const r = await call({ method: "POST", path: `${userId}/threads_publish`, token, form: { creation_id: creationId } });
  const id = String(r.id);
  let permalink = null;
  try {
    permalink = (await call({ path: id, token, query: { fields: "permalink" } })).permalink || null;
  } catch { /* optional */ }
  return { status: "published", external_id: id, permalink };
}

function containerBody(m, extra = {}) {
  return model.mediaKind(m) === "video" ? { media_type: "VIDEO", video_url: m.url, ...extra } : { media_type: "IMAGE", image_url: m.url, ...extra };
}

const threads = {
  id: "threads",
  label: "Threads",
  connect: "oauth",
  oauth: {
    pkce: false,
    authorizeUrl(app, { redirectUri, state }) {
      const url = new URL("https://threads.net/oauth/authorize");
      url.searchParams.set("client_id", app.client_id);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("scope", SCOPES.join(","));
      url.searchParams.set("response_type", "code");
      url.searchParams.set("state", state);
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri }) {
      const short = await call({ method: "POST", path: "oauth/access_token", form: { client_id: app.client_id, client_secret: app.client_secret, grant_type: "authorization_code", redirect_uri: redirectUri, code } });
      if (!short.access_token) throw new SocialError("Threads didn't return an access token.");
      const long = await call({ path: "access_token", query: { grant_type: "th_exchange_token", client_secret: app.client_secret, access_token: short.access_token } });
      if (!long.access_token) throw new SocialError("Threads didn't return a long-lived access token.");
      return { access_token: long.access_token, refresh_token: long.access_token, expires_in: Number(long.expires_in) || 5184000, provider_user_id: short.user_id ? String(short.user_id) : null };
    },
    async refresh(app, cred) {
      const r = await call({ path: "refresh_access_token", query: { grant_type: "th_refresh_token", access_token: cred.refresh_token || cred.access_token } });
      if (!r.access_token) throw new SocialError("Threads didn't renew the sign-in. Reconnect the account.", { reconnect: true });
      return { access_token: r.access_token, refresh_token: r.access_token, expires_in: Number(r.expires_in) || 5184000 };
    },
  },
  async listTargets(app, grant) {
    const me = await call({ path: "me", token: grant.access_token, query: { fields: "id,username,name,threads_profile_picture_url" } });
    if (!me.id) throw new SocialError("Threads didn't return the profile.");
    return {
      providerUserId: String(me.id),
      targets: [{
        external_id: String(me.id),
        kind: "profile",
        name: String(me.name || me.username || "Threads").slice(0, 200),
        username: me.username ? String(me.username) : null,
        avatar_url: me.threads_profile_picture_url || null,
        profile_url: me.username ? `https://www.threads.net/@${me.username}` : null,
        meta: {},
      }],
    };
  },
  async publish({ account, token, post }) {
    const uid = account.external_id;
    const text = model.textFor(post, "threads");
    const link = model.linkFor(post, "threads");
    const media = post.media || [];
    if (!media.length) {
      const r = await call({ method: "POST", path: `${uid}/threads`, token, form: { media_type: "TEXT", text, ...(link && !text.includes(link) ? { link_attachment: link } : {}) } });
      return publishContainer(token, uid, String(r.id));
    }
    if (media.length === 1) {
      const r = await call({ method: "POST", path: `${uid}/threads`, token, form: containerBody(media[0], { text }) });
      return { status: "processing", state: { step: "container", container_id: String(r.id) }, poll_after_ms: model.mediaKind(media[0]) === "video" ? POLL_MS : 10000 };
    }
    const children = [];
    for (const m of media) {
      const r = await call({ method: "POST", path: `${uid}/threads`, token, form: containerBody(m, { is_carousel_item: "true" }) });
      children.push(String(r.id));
    }
    return { status: "processing", state: { step: "children", children, text }, poll_after_ms: 10000 };
  },
  async poll({ account, token, post, state }) {
    const uid = account.external_id;
    if (state?.step === "children") {
      if (!(await readyAll(token, state.children || []))) return { status: "processing", state, poll_after_ms: POLL_MS };
      const r = await call({ method: "POST", path: `${uid}/threads`, token, form: { media_type: "CAROUSEL", children: state.children.join(","), text: state.text ?? model.textFor(post, "threads") } });
      return { status: "processing", state: { step: "container", container_id: String(r.id) }, poll_after_ms: 10000 };
    }
    if (state?.step === "container") {
      if (!(await readyAll(token, [state.container_id]))) return { status: "processing", state, poll_after_ms: POLL_MS };
      return publishContainer(token, uid, state.container_id);
    }
    throw new SocialError("Threads publishing lost track of the upload. Retry the post.", { code: "threads_state" });
  },
  async comment({ account, token }, externalId, message) {
    const r = await call({ method: "POST", path: `${account.external_id}/threads`, token, form: { media_type: "TEXT", text: message, reply_to_id: externalId } });
    const out = await publishContainer(token, account.external_id, String(r.id));
    return { id: out.external_id };
  },
  mapError,
};

module.exports = { threads, SCOPES };
