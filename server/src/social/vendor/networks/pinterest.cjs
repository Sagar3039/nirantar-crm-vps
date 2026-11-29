/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/pinterest.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Pinterest (API v5). Each board is a publishing target ("choose boards" after sign-in).
 * Scopes: boards:read, pins:read, pins:write, user_accounts:read. Access tokens last 30 days and are refreshed with
 * the refresh token (valid a year). Image pins and carousels (2-5 images) by URL; video pins through the media upload
 * flow (register -> upload to the URL Pinterest gives -> poll until the media is processed -> create the pin).
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, fromStatus, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const API = "https://api.pinterest.com/v5";
const SCOPES = ["boards:read", "pins:read", "pins:write", "user_accounts:read"];
const POLL_MS = 20 * 1000;

function mapError(res) {
  const b = res?.json || {};
  const msg = clip(b.message || b.error_description || "", 220);
  const status = res?.status || 0;
  if (status === 401) return new SocialError("Pinterest sign-in expired or was revoked. Reconnect the account.", { reconnect: true, code: "pin_401", status });
  if (status === 403) return new SocialError(`Pinterest didn't allow this${msg ? ` (${msg})` : ""}. The board may be archived or you may no longer be able to pin to it.`, { code: "pin_403", status });
  return fromStatus("Pinterest", status, msg, `pin_${b.code || status}`);
}

function basic(app) {
  return `Basic ${Buffer.from(`${app.client_id}:${app.client_secret}`).toString("base64")}`;
}

async function api({ method = "GET", path, token, json, query = {} }) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: { Authorization: `Bearer ${token}` }, json });
  } catch (err) {
    throw fromTransport("Pinterest", err);
  }
  if (!res.ok) throw mapError(res);
  return res.json || {};
}

async function tokenCall(app, form) {
  let res;
  try {
    res = await http.request({ method: "POST", url: `${API}/oauth/token`, headers: { Authorization: basic(app) }, form });
  } catch (err) {
    throw fromTransport("Pinterest", err);
  }
  return res;
}

function pinBody(account, post) {
  const o = post.overrides?.pinterest || {};
  const link = model.linkFor(post, "pinterest");
  return {
    board_id: account.external_id,
    title: String(o.title || "").slice(0, model.RULES.pinterest.title_max) || undefined,
    description: model.textFor(post, "pinterest").slice(0, model.RULES.pinterest.text_max),
    link: link || undefined,
  };
}

const done = (pin) => ({ status: "published", external_id: String(pin.id), permalink: `https://www.pinterest.com/pin/${pin.id}/` });

const pinterest = {
  id: "pinterest",
  label: "Pinterest",
  connect: "oauth",
  oauth: {
    pkce: false,
    authorizeUrl(app, { redirectUri, state }) {
      const url = new URL("https://www.pinterest.com/oauth/");
      url.searchParams.set("client_id", app.client_id);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", SCOPES.join(","));
      url.searchParams.set("state", state);
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri }) {
      const res = await tokenCall(app, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
      if (!res.ok || !res.json?.access_token) throw new SocialError(`Pinterest sign-in failed${res.json?.message ? `: ${clip(res.json.message, 200)}` : "."}`, { code: "pin_token" });
      const b = res.json;
      return { access_token: b.access_token, refresh_token: b.refresh_token || null, expires_in: Number(b.expires_in) || null, refresh_expires_in: Number(b.refresh_token_expires_in) || null, scope: b.scope || "" };
    },
    async refresh(app, cred) {
      if (!cred.refresh_token) throw new SocialError("Pinterest sign-in expired. Reconnect the account.", { reconnect: true });
      const res = await tokenCall(app, { grant_type: "refresh_token", refresh_token: cred.refresh_token });
      if (!res.ok || !res.json?.access_token) {
        const invalid = res.status === 400 || res.status === 401;
        throw new SocialError("Pinterest sign-in was revoked or expired. Reconnect the account.", { reconnect: invalid, retryable: !invalid, code: "pin_refresh" });
      }
      const b = res.json;
      return { access_token: b.access_token, refresh_token: b.refresh_token || cred.refresh_token, expires_in: Number(b.expires_in) || null, refresh_expires_in: Number(b.refresh_token_expires_in) || null };
    },
  },
  async listTargets(app, grant) {
    const token = grant.access_token;
    const me = await api({ path: "/user_account", token });
    const boards = [];
    let bookmark = null;
    for (let i = 0; i < 10; i++) {
      const res = await api({ path: "/boards", token, query: { page_size: 100, bookmark } });
      for (const b of res.items || []) if (b?.id) boards.push(b);
      bookmark = res.bookmark || null;
      if (!bookmark) break;
    }
    if (!boards.length) throw new SocialError("This Pinterest account has no boards. Create a board on Pinterest, then connect again.");
    const username = me.username ? String(me.username) : null;
    return {
      providerUserId: username,
      targets: boards.map((b) => ({
        external_id: String(b.id),
        kind: "board",
        name: String(b.name || "Board").slice(0, 200),
        username,
        avatar_url: me.profile_image || null,
        profile_url: username ? `https://www.pinterest.com/${username}/` : null,
        meta: { board_privacy: b.privacy || null },
      })),
    };
  },
  async publish({ account, token, post }) {
    const media = post.media || [];
    const images = media.filter((m) => model.mediaKind(m) === "image");
    const video = media.find((m) => model.mediaKind(m) === "video");
    if (video) {
      const reg = await api({ method: "POST", path: "/media", token, json: { media_type: "video" } });
      if (!reg.media_id || !reg.upload_url) throw new SocialError("Pinterest didn't accept the video upload.", { retryable: true, code: "pin_media_init" });
      let file;
      try {
        file = await http.fetchBytes(video.url, { maxBytes: model.RULES.pinterest.video_max_bytes });
      } catch (err) {
        throw fromTransport("Pinterest", err);
      }
      const form = new FormData();
      for (const [k, v] of Object.entries(reg.upload_parameters || {})) form.append(k, String(v));
      form.append("file", new Blob([file.buffer], { type: file.contentType || video.mime || "video/mp4" }), video.name || "video.mp4");
      let up;
      try {
        up = await http.request({ method: "POST", url: reg.upload_url, headers: { Accept: "*/*" }, body: form, timeoutMs: 10 * 60 * 1000 });
      } catch (err) {
        throw fromTransport("Pinterest", err);
      }
      if (!up.ok) throw new SocialError(`Pinterest's upload server refused the video (HTTP ${up.status}).`, { retryable: up.status >= 500, code: "pin_upload" });
      return { status: "processing", state: { step: "video", media_id: String(reg.media_id), cover: images[0]?.url || null }, poll_after_ms: POLL_MS };
    }
    if (!images.length) throw new SocialError("Pinterest needs an image or a video.", { code: "pin_no_media" });
    const body = pinBody(account, post);
    body.media_source = images.length === 1
      ? { source_type: "image_url", url: images[0].url }
      : { source_type: "multiple_image_urls", items: images.map((m) => ({ url: m.url, ...(m.alt ? { description: m.alt.slice(0, 500) } : {}) })) };
    if (images.length === 1 && images[0].alt) body.alt_text = images[0].alt.slice(0, 500);
    return done(await api({ method: "POST", path: "/pins", token, json: body }));
  },
  async poll({ account, token, post, state }) {
    if (state?.step !== "video" || !state.media_id) throw new SocialError("Pinterest publishing lost track of the video. Retry the post.", { code: "pin_state" });
    const m = await api({ path: `/media/${encodeURIComponent(state.media_id)}`, token });
    const st = String(m.status || "");
    if (st === "failed") throw new SocialError("Pinterest couldn't process the video. Use an MP4 or MOV between 4 seconds and 15 minutes.", { code: "pin_video_failed" });
    if (st !== "succeeded") return { status: "processing", state, poll_after_ms: POLL_MS };
    const body = pinBody(account, post);
    body.media_source = { source_type: "video_id", media_id: state.media_id, ...(state.cover ? { cover_image_url: state.cover } : { cover_image_key_frame_time: 1 }) };
    return done(await api({ method: "POST", path: "/pins", token, json: body }));
  },
  mapError,
};

module.exports = { pinterest, SCOPES };
