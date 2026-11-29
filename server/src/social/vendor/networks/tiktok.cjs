/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/tiktok.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * TikTok Content Posting API (Direct Post). Scopes: user.info.basic, user.info.profile (username for links),
 * video.publish. Access tokens last 24 hours and are refreshed with the refresh token (a year).
 *
 * Video only, uploaded from Media Storage with FILE_UPLOAD (PULL_FROM_URL would need the storage domain verified with
 * TikTok, which Firebase Storage can't be). Steps: creator_info (privacy options, max length) -> video/init ->
 * PUT the chunks -> poll status/fetch until PUBLISH_COMPLETE. The person must pick the privacy level themselves
 * (TikTok's rules); until the platform's TikTok app passes TikTok's audit only "Only me" (SELF_ONLY) works.
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, fromStatus, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const API = "https://open.tiktokapis.com/v2";
const SCOPES = ["user.info.basic", "user.info.profile", "video.publish"];
const POLL_MS = 20 * 1000;
const CHUNK = 10000000; // 10 MB (TikTok: 5-64 MB per chunk, the last one up to 128 MB)
const SINGLE_MAX = 64000000;

const CODES = {
  access_token_invalid: ["TikTok sign-in expired or was revoked. Reconnect the account.", { reconnect: true }],
  scope_not_authorized: ["TikTok wasn't given permission to post. Reconnect and allow every permission.", { reconnect: true }],
  scope_permission_missed: ["TikTok wasn't given permission to post. Reconnect and allow every permission.", { reconnect: true }],
  rate_limit_exceeded: ["TikTok is limiting how fast posts can go out. It will be retried automatically.", { retryable: true }],
  spam_risk_too_many_posts: ["This TikTok account reached TikTok's daily posting limit. Try again tomorrow.", {}],
  spam_risk_too_many_pending_share: ["This TikTok account has too many posts waiting. Try again later.", {}],
  spam_risk_user_banned_from_posting: ["TikTok has blocked this account from posting.", {}],
  reached_active_user_cap: ["The platform's TikTok app reached its daily user limit. Try again tomorrow.", { retryable: true }],
  unaudited_client_can_only_post_to_private_accounts: ["TikTok only allows private (\"Only me\") posts until the platform's TikTok app passes TikTok's audit. Choose \"Only me\" or ask the platform admin.", {}],
  privacy_level_option_mismatch: ["That privacy choice isn't available for this TikTok account. Open the post and pick one of the account's options.", {}],
  url_ownership_unverified: ["TikTok can't download media from this address.", {}],
  file_format_check_failed: ["TikTok doesn't accept this video's format. Use an MP4 (H.264).", {}],
  duration_check_failed: ["The video is longer than this TikTok account may post.", {}],
  frame_rate_check_failed: ["TikTok doesn't accept this video's frame rate (23-60 fps).", {}],
  picture_size_check_failed: ["TikTok doesn't accept this video's dimensions (at least 360 px).", {}],
  internal_error: ["TikTok had a temporary problem. It will be retried automatically.", { retryable: true }],
};

function mapError(res) {
  const e = res?.json?.error || {};
  const code = String(e.code || res?.json?.error || "");
  if (CODES[code]) return new SocialError(CODES[code][0], { ...CODES[code][1], code: `tt_${code}`, status: res?.status });
  return fromStatus("TikTok", res?.status || 0, clip(e.message || res?.json?.error_description || "", 200), `tt_${code || res?.status}`);
}

async function api({ method = "POST", path, token, json, query = {} }) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" }, json });
  } catch (err) {
    throw fromTransport("TikTok", err);
  }
  const code = res.json?.error?.code;
  if (!res.ok || (code && code !== "ok")) throw mapError(res);
  return res.json?.data || {};
}

async function tokenCall(form) {
  let res;
  try {
    res = await http.request({ method: "POST", url: `${API}/oauth/token/`, form });
  } catch (err) {
    throw fromTransport("TikTok", err);
  }
  return res;
}

/** Chunk plan for FILE_UPLOAD: one chunk up to 64 MB, else 10 MB chunks with the remainder in the last. */
function chunkPlan(size) {
  if (size <= SINGLE_MAX) return { chunk_size: size, total_chunk_count: 1 };
  return { chunk_size: CHUNK, total_chunk_count: Math.floor(size / CHUNK) };
}

const tiktok = {
  id: "tiktok",
  label: "TikTok",
  connect: "oauth",
  oauth: {
    pkce: false,
    authorizeUrl(app, { redirectUri, state }) {
      const url = new URL("https://www.tiktok.com/v2/auth/authorize/");
      url.searchParams.set("client_key", app.client_id);
      url.searchParams.set("scope", SCOPES.join(","));
      url.searchParams.set("response_type", "code");
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri }) {
      const res = await tokenCall({ client_key: app.client_id, client_secret: app.client_secret, code, grant_type: "authorization_code", redirect_uri: redirectUri });
      const b = res.json || {};
      if (!res.ok || !b.access_token) throw new SocialError(`TikTok sign-in failed${b.error_description ? `: ${clip(b.error_description, 200)}` : "."}`, { code: "tt_token" });
      if (b.scope && !String(b.scope).includes("video.publish")) throw new SocialError("TikTok wasn't given permission to post videos. Connect again and allow every permission.", { code: "tt_scope" });
      return { access_token: b.access_token, refresh_token: b.refresh_token || null, expires_in: Number(b.expires_in) || 86400, refresh_expires_in: Number(b.refresh_expires_in) || null, scope: b.scope || "", provider_user_id: b.open_id ? String(b.open_id) : null };
    },
    async refresh(app, cred) {
      if (!cred.refresh_token) throw new SocialError("TikTok sign-in expired. Reconnect the account.", { reconnect: true });
      const res = await tokenCall({ client_key: app.client_id, client_secret: app.client_secret, grant_type: "refresh_token", refresh_token: cred.refresh_token });
      const b = res.json || {};
      if (!res.ok || !b.access_token) {
        const invalid = b.error === "invalid_grant" || res.status === 400 || res.status === 401;
        throw new SocialError("TikTok sign-in was revoked or expired. Reconnect the account.", { reconnect: invalid, retryable: !invalid, code: "tt_refresh" });
      }
      return { access_token: b.access_token, refresh_token: b.refresh_token || cred.refresh_token, expires_in: Number(b.expires_in) || 86400, refresh_expires_in: Number(b.refresh_expires_in) || null };
    },
  },
  async listTargets(app, grant) {
    const data = await api({ method: "GET", path: "/user/info/", token: grant.access_token, query: { fields: "open_id,avatar_url,display_name,username,profile_deep_link" } });
    const u = data.user || {};
    if (!u.open_id) throw new SocialError("TikTok didn't return the account.");
    return {
      providerUserId: String(u.open_id),
      targets: [{
        external_id: String(u.open_id),
        kind: "profile",
        name: String(u.display_name || u.username || "TikTok account").slice(0, 200),
        username: u.username ? String(u.username) : null,
        avatar_url: u.avatar_url || null,
        profile_url: u.username ? `https://www.tiktok.com/@${u.username}` : u.profile_deep_link || null,
        meta: {},
      }],
    };
  },
  /** Creator info: the privacy options and the longest video this account may post right now. */
  async creatorInfo(token) {
    return api({ path: "/post/publish/creator_info/query/", token, json: {} });
  },
  async publish({ token, post }) {
    const video = (post.media || []).find((m) => model.mediaKind(m) === "video");
    if (!video) throw new SocialError("TikTok needs a video.", { code: "tt_no_video" });
    const o = post.overrides?.tiktok || {};
    const info = await this.creatorInfo(token);
    const options = Array.isArray(info.privacy_level_options) ? info.privacy_level_options : [];
    if (!o.privacy) throw new SocialError("Choose who can see the TikTok video (TikTok requires you to pick).", { code: "tt_no_privacy" });
    if (options.length && !options.includes(o.privacy)) throw new SocialError(CODES.privacy_level_option_mismatch[0], { code: "tt_privacy_level_option_mismatch" });
    if (video.duration_s && info.max_video_post_duration_sec && video.duration_s > Number(info.max_video_post_duration_sec)) {
      throw new SocialError(`This TikTok account can post videos up to ${info.max_video_post_duration_sec} seconds; this one is ${Math.round(video.duration_s)} seconds.`, { code: "tt_too_long" });
    }
    let file;
    try {
      file = await http.fetchBytes(video.url, { maxBytes: model.RULES.tiktok.video_max_bytes });
    } catch (err) {
      throw fromTransport("TikTok", err);
    }
    const plan = chunkPlan(file.size);
    const init = await api({
      path: "/post/publish/video/init/",
      token,
      json: {
        post_info: {
          title: model.textFor(post, "tiktok").slice(0, model.RULES.tiktok.text_max),
          privacy_level: o.privacy,
          disable_comment: o.disable_comment === true || info.comment_disabled === true,
          disable_duet: o.disable_duet === true || info.duet_disabled === true,
          disable_stitch: o.disable_stitch === true || info.stitch_disabled === true,
          video_cover_timestamp_ms: 1000,
          brand_content_toggle: o.brand_content === true,
          brand_organic_toggle: o.brand_organic === true,
        },
        source_info: { source: "FILE_UPLOAD", video_size: file.size, ...plan },
      },
    });
    if (!init.publish_id || !init.upload_url) throw new SocialError("TikTok didn't start the upload. It will be retried automatically.", { retryable: true, code: "tt_init" });
    for (let i = 0; i < plan.total_chunk_count; i++) {
      const first = i * plan.chunk_size;
      const last = i === plan.total_chunk_count - 1 ? file.size - 1 : first + plan.chunk_size - 1;
      let put;
      try {
        put = await http.request({
          method: "PUT",
          url: init.upload_url,
          headers: { "Content-Type": file.contentType && file.contentType.startsWith("video/") ? file.contentType : "video/mp4", "Content-Length": String(last - first + 1), "Content-Range": `bytes ${first}-${last}/${file.size}` },
          body: file.buffer.subarray(first, last + 1),
          timeoutMs: 120000,
        });
      } catch (err) {
        throw fromTransport("TikTok", err);
      }
      if (!put.ok && put.status !== 206) throw new SocialError(`TikTok's upload server refused part ${i + 1} of the video (HTTP ${put.status}).`, { retryable: put.status >= 500, code: "tt_upload" });
    }
    return { status: "processing", state: { step: "status", publish_id: String(init.publish_id) }, poll_after_ms: POLL_MS };
  },
  async poll({ account, token, state }) {
    if (!state?.publish_id) throw new SocialError("TikTok publishing lost track of the upload. Retry the post.", { code: "tt_state" });
    const d = await api({ path: "/post/publish/status/fetch/", token, json: { publish_id: state.publish_id } });
    const st = String(d.status || "");
    if (st === "FAILED") {
      const reason = String(d.fail_reason || "");
      throw new SocialError(CODES[reason]?.[0] || `TikTok couldn't publish the video${reason ? ` (${reason.replace(/_/g, " ")})` : "."}`, { code: `tt_${reason || "failed"}` });
    }
    if (st !== "PUBLISH_COMPLETE") return { status: "processing", state, poll_after_ms: POLL_MS };
    const ids = d.publicaly_available_post_id || d.publicly_available_post_id || [];
    const postId = ids.length ? String(ids[0]) : null;
    const username = account.username;
    return {
      status: "published",
      external_id: postId || state.publish_id,
      permalink: postId && username ? `https://www.tiktok.com/@${username}/video/${postId}` : account.profile_url || null,
      ...(postId ? {} : { note: "TikTok finished the upload; private videos have no public link." }),
    };
  },
  mapError,
};

module.exports = { tiktok, chunkPlan, SCOPES };
