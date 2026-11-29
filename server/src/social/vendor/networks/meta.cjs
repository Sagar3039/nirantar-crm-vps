/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/meta.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Facebook Pages + Instagram Business publishing through the platform's Meta app (the same app as Messenger /
 * Instagram DMs, PlatformSecret/meta). One Facebook Login, two kinds of targets:
 *   facebook   a Page the person manages (CREATE_CONTENT task)      token: the Page access token (never expires)
 *   instagram  the Instagram professional account linked to a Page  token: that Page's access token
 *
 * Permissions: pages_show_list, pages_read_engagement, pages_manage_posts (Facebook); instagram_basic,
 * instagram_content_publish (Instagram); business_management (Pages owned through a Business Manager).
 *
 * Instagram publishing is two-step (a media container, then media_publish); videos and carousels with videos are
 * processed by Instagram first, so the engine polls the container (state.step) until it is FINISHED.
 */
const crypto = require("node:crypto");
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const GRAPH = "https://graph.facebook.com";
const DEFAULT_VERSION = "v21.0";

const SCOPES = {
  facebook: ["pages_show_list", "pages_read_engagement", "pages_manage_posts", "business_management"],
  instagram: ["pages_show_list", "pages_read_engagement", "instagram_basic", "instagram_content_publish", "business_management"],
};

function proof(token, secret) {
  return crypto.createHmac("sha256", String(secret)).update(String(token)).digest("hex");
}

/** Meta Graph error -> SocialError in plain words. */
function mapError(label, res) {
  const e = res?.json?.error || {};
  const code = Number(e.code);
  const sub = Number(e.error_subcode);
  const msg = clip(e.error_user_msg || e.message || "", 220);
  const status = res?.status || 0;
  if (code === 190 || code === 102 || sub === 460 || sub === 463 || sub === 467) {
    return new SocialError(`${label} sign-in expired or was revoked. Reconnect the account.`, { reconnect: true, code: "meta_190", status });
  }
  if ([4, 17, 32, 613].includes(code) || (code >= 80001 && code <= 80014)) {
    return new SocialError(`${label} is limiting how fast posts can go out. It will be retried automatically.`, { retryable: true, code: `meta_${code}`, status });
  }
  if (code === 9007 || sub === 2207027) {
    return new SocialError("Instagram is still processing the media. It will be retried automatically.", { retryable: true, code: "ig_not_ready", status });
  }
  if (code === 1 || code === 2 || e.is_transient === true || status >= 500) {
    return new SocialError(`${label} had a temporary problem. It will be retried automatically.`, { retryable: true, code: `meta_${code || status}`, status });
  }
  if (code === 10 || (code >= 200 && code <= 299)) {
    return new SocialError(`${label} didn't allow this app to publish${msg ? ` (${msg})` : ""}. Reconnect the account and allow every permission.`, { code: `meta_${code}`, status });
  }
  if (code === 368) return new SocialError(`${label} temporarily blocked posting from this account for its policies${msg ? `: ${msg}` : "."}`, { code: "meta_368", status });
  if (code === 506) return new SocialError(`${label} rejected this as a duplicate of a recent post.`, { code: "meta_506", status });
  if (sub === 2207052 || code === 9004) return new SocialError(`${label} couldn't download the media. The file must be publicly reachable (Media Storage files are).`, { code: "ig_fetch", status });
  if (code === 36003 || sub === 2207009) return new SocialError(`${label} doesn't accept this image's aspect ratio. Use between 4:5 (portrait) and 1.91:1 (landscape).`, { code: "ig_aspect", status });
  if (sub === 2207026) return new SocialError(`${label} doesn't accept this video's format. Use an MP4 (H.264, AAC audio) under 15 minutes.`, { code: "ig_video_format", status });
  if (sub === 2207042) return new SocialError(`${label}'s daily limit of 50 API posts for this account was reached. Try again tomorrow.`, { code: "ig_daily_limit", status });
  return new SocialError(`${label} rejected the post${msg ? `: ${msg}` : "."}`, { code: `meta_${code || status}`, status });
}

async function graph(app, label, { method = "GET", path, token, query = {}, json }) {
  const v = /^v\d{1,2}\.\d{1,2}$/.test(String(app?.graph_version || "")) ? app.graph_version : DEFAULT_VERSION;
  const url = new URL(`${GRAPH}/${v}/${String(path).replace(/^\/+/, "")}`);
  for (const [k, val] of Object.entries(query)) if (val !== undefined && val !== null && val !== "") url.searchParams.set(k, String(val));
  if (token && app?.client_secret) url.searchParams.set("appsecret_proof", proof(token, app.client_secret));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: token ? { Authorization: `Bearer ${token}` } : {}, json });
  } catch (err) {
    throw fromTransport(label, err);
  }
  if (!res.ok || res.json?.error) throw mapError(label, res);
  return res.json || {};
}

// ---- OAuth (shared by both) ---------------------------------------------------------------------

function oauthFor(network) {
  return {
    pkce: false,
    authorizeUrl(app, { redirectUri, state }) {
      const v = app.graph_version || DEFAULT_VERSION;
      const url = new URL(`https://www.facebook.com/${v}/dialog/oauth`);
      url.searchParams.set("client_id", app.client_id);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", SCOPES[network].join(","));
      url.searchParams.set("auth_type", "rerequest");
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri }) {
      const label = network === "instagram" ? "Instagram" : "Facebook";
      const short = await graph(app, label, { path: "oauth/access_token", query: { client_id: app.client_id, client_secret: app.client_secret, redirect_uri: redirectUri, code } });
      if (!short.access_token) throw new SocialError(`${label} didn't return an access token.`);
      const long = await graph(app, label, { path: "oauth/access_token", query: { grant_type: "fb_exchange_token", client_id: app.client_id, client_secret: app.client_secret, fb_exchange_token: short.access_token } });
      if (!long.access_token) throw new SocialError(`${label} didn't return a long-lived access token.`);
      return { access_token: long.access_token, expires_in: Number(long.expires_in) || null };
    },
    refresh: null, // Page tokens from a long-lived user token don't expire; a revoked one means Reconnect
  };
}

/** Pages (and their Instagram accounts) the person shared, with each Page's token. */
async function listPages(app, label, userToken) {
  const pages = [];
  let after = null;
  for (let i = 0; i < 5; i++) {
    const res = await graph(app, label, {
      path: "me/accounts",
      token: userToken,
      query: { fields: "id,name,access_token,tasks,picture{url},link,instagram_business_account{id,username,name,profile_picture_url}", limit: 100, after },
    });
    for (const p of Array.isArray(res.data) ? res.data : []) if (p?.id && p?.access_token) pages.push(p);
    after = res?.paging?.next ? res?.paging?.cursors?.after : null;
    if (!after) break;
  }
  return pages;
}

const CAN_POST = ["CREATE_CONTENT", "MANAGE"];

async function grantedScopes(app, label, userToken) {
  try {
    const res = await graph(app, label, { path: "me/permissions", token: userToken });
    return new Set((res.data || []).filter((p) => p?.status === "granted").map((p) => p.permission));
  } catch {
    return null;
  }
}

// ---- Facebook -----------------------------------------------------------------------------------

function captionWithLink(text, link) {
  if (!link || String(text || "").includes(link)) return text;
  return `${text || ""}${text ? "\n\n" : ""}${link}`.trim();
}

const facebook = {
  id: "facebook",
  label: "Facebook",
  connect: "oauth",
  oauth: oauthFor("facebook"),
  async listTargets(app, grant) {
    const granted = await grantedScopes(app, "Facebook", grant.access_token);
    if (granted && !granted.has("pages_manage_posts")) {
      throw new SocialError("Facebook didn't grant permission to publish to Pages. Connect again and allow every permission.");
    }
    const pages = await listPages(app, "Facebook", grant.access_token);
    const targets = pages
      .filter((p) => !Array.isArray(p.tasks) || p.tasks.some((t) => CAN_POST.includes(t)))
      .map((p) => ({
        external_id: String(p.id),
        kind: "page",
        name: String(p.name || "Facebook Page").slice(0, 200),
        username: null,
        avatar_url: p.picture?.data?.url || null,
        profile_url: p.link || `https://www.facebook.com/${p.id}`,
        token: p.access_token,
        meta: {},
      }));
    return { providerUserId: null, targets };
  },
  async publish({ app, account, token, post }) {
    const page = account.external_id;
    const text = model.textFor(post, "facebook");
    const link = model.linkFor(post, "facebook");
    const media = post.media || [];
    const images = media.filter((m) => model.mediaKind(m) === "image");
    const video = media.find((m) => model.mediaKind(m) === "video");
    let postId;
    if (video) {
      const res = await graph(app, "Facebook", { method: "POST", path: `${page}/videos`, token, json: { file_url: video.url, description: captionWithLink(text, link) } });
      return { status: "published", external_id: String(res.id), permalink: `https://www.facebook.com/${page}/videos/${res.id}` };
    }
    if (images.length === 1) {
      const res = await graph(app, "Facebook", { method: "POST", path: `${page}/photos`, token, json: { url: images[0].url, caption: captionWithLink(text, link), alt_text_custom: images[0].alt || undefined } });
      postId = String(res.post_id || res.id);
    } else if (images.length > 1) {
      const ids = [];
      for (const img of images) {
        const res = await graph(app, "Facebook", { method: "POST", path: `${page}/photos`, token, json: { url: img.url, published: false } });
        ids.push({ media_fbid: String(res.id) });
      }
      const res = await graph(app, "Facebook", { method: "POST", path: `${page}/feed`, token, json: { message: captionWithLink(text, link), attached_media: ids } });
      postId = String(res.id);
    } else {
      const res = await graph(app, "Facebook", { method: "POST", path: `${page}/feed`, token, json: { message: text, ...(link ? { link } : {}) } });
      postId = String(res.id);
    }
    let permalink = `https://www.facebook.com/${postId}`;
    try {
      const p = await graph(app, "Facebook", { path: postId, token, query: { fields: "permalink_url" } });
      if (p.permalink_url) permalink = p.permalink_url;
    } catch { /* the post is up; a permalink lookup failure doesn't matter */ }
    return { status: "published", external_id: postId, permalink };
  },
  async comment({ app, token }, externalId, message) {
    const res = await graph(app, "Facebook", { method: "POST", path: `${externalId}/comments`, token, json: { message } });
    return { id: String(res.id || "") };
  },
  mapError,
};

// ---- Instagram ----------------------------------------------------------------------------------

const POLL_MS = 30 * 1000;

async function containerStatus(app, token, id) {
  const res = await graph(app, "Instagram", { path: id, token, query: { fields: "status_code,status" } });
  return { code: String(res.status_code || ""), detail: String(res.status || "") };
}

async function publishContainer(app, token, igId, creationId) {
  const res = await graph(app, "Instagram", { method: "POST", path: `${igId}/media_publish`, token, json: { creation_id: creationId } });
  const mediaId = String(res.id);
  let permalink = null;
  try {
    const m = await graph(app, "Instagram", { path: mediaId, token, query: { fields: "permalink" } });
    permalink = m.permalink || null;
  } catch { /* published; permalink is optional */ }
  return { status: "published", external_id: mediaId, permalink };
}

/** FINISHED -> true, IN_PROGRESS -> false, ERROR / EXPIRED -> throws. */
async function ready(app, token, ids) {
  for (const id of ids) {
    const st = await containerStatus(app, token, id);
    if (st.code === "FINISHED" || st.code === "PUBLISHED") continue;
    if (st.code === "ERROR" || st.code === "EXPIRED") {
      throw new SocialError(`Instagram couldn't process the media${st.detail ? `: ${clip(st.detail, 200)}` : "."} Check the video format (MP4, H.264, under 15 minutes).`, { code: "ig_processing_failed" });
    }
    return false;
  }
  return true;
}

const instagram = {
  id: "instagram",
  label: "Instagram",
  connect: "oauth",
  oauth: oauthFor("instagram"),
  async listTargets(app, grant) {
    const granted = await grantedScopes(app, "Instagram", grant.access_token);
    if (granted && !granted.has("instagram_content_publish")) {
      throw new SocialError("Facebook didn't grant permission to publish to Instagram. Connect again and allow every permission.");
    }
    const pages = await listPages(app, "Instagram", grant.access_token);
    const targets = pages
      .filter((p) => p.instagram_business_account?.id)
      .map((p) => {
        const ig = p.instagram_business_account;
        return {
          external_id: String(ig.id),
          kind: "business",
          name: String(ig.name || ig.username || p.name || "Instagram").slice(0, 200),
          username: ig.username ? String(ig.username) : null,
          avatar_url: ig.profile_picture_url || null,
          profile_url: ig.username ? `https://www.instagram.com/${ig.username}/` : null,
          token: p.access_token,
          meta: { page_id: String(p.id), page_name: String(p.name || "") },
        };
      });
    if (!targets.length && pages.length) {
      throw new SocialError("None of the shared Facebook Pages has an Instagram professional account linked. Link one in Instagram (Settings → Account type) and connect again.");
    }
    return { providerUserId: null, targets };
  },
  /** Creates the container(s); images publish straight away, anything with video waits for processing. */
  async publish({ app, account, token, post }) {
    const ig = account.external_id;
    const caption = model.textFor(post, "instagram");
    const media = post.media || [];
    if (!media.length) throw new SocialError("Instagram needs at least one image or video.", { code: "ig_no_media" });
    if (media.length === 1) {
      const m = media[0];
      const isVideo = model.mediaKind(m) === "video";
      const body = isVideo ? { media_type: "REELS", video_url: m.url, caption, share_to_feed: true } : { image_url: m.url, caption, alt_text: m.alt || undefined };
      const res = await graph(app, "Instagram", { method: "POST", path: `${ig}/media`, token, json: body });
      const id = String(res.id);
      if (isVideo) return { status: "processing", state: { step: "container", container_id: id }, poll_after_ms: POLL_MS };
      try {
        return await publishContainer(app, token, ig, id);
      } catch (err) {
        if (err.code === "ig_not_ready") return { status: "processing", state: { step: "container", container_id: id }, poll_after_ms: 15000 };
        throw err;
      }
    }
    const children = [];
    for (const m of media) {
      const isVideo = model.mediaKind(m) === "video";
      const body = isVideo ? { media_type: "VIDEO", video_url: m.url, is_carousel_item: true } : { image_url: m.url, is_carousel_item: true };
      const res = await graph(app, "Instagram", { method: "POST", path: `${ig}/media`, token, json: body });
      children.push(String(res.id));
    }
    const hasVideo = media.some((m) => model.mediaKind(m) === "video");
    if (hasVideo) return { status: "processing", state: { step: "children", children, caption }, poll_after_ms: POLL_MS };
    return this.poll({ app, account, token, post, state: { step: "children", children, caption } });
  },
  async poll({ app, account, token, post, state }) {
    const ig = account.external_id;
    if (state?.step === "children") {
      if (!(await ready(app, token, state.children || []))) return { status: "processing", state, poll_after_ms: POLL_MS };
      const res = await graph(app, "Instagram", { method: "POST", path: `${ig}/media`, token, json: { media_type: "CAROUSEL", children: state.children.join(","), caption: state.caption ?? model.textFor(post, "instagram") } });
      const next = { step: "container", container_id: String(res.id) };
      if (!(await ready(app, token, [next.container_id]))) return { status: "processing", state: next, poll_after_ms: 15000 };
      return publishContainer(app, token, ig, next.container_id);
    }
    if (state?.step === "container") {
      if (!(await ready(app, token, [state.container_id]))) return { status: "processing", state, poll_after_ms: POLL_MS };
      return publishContainer(app, token, ig, state.container_id);
    }
    throw new SocialError("Instagram publishing lost track of the upload. Retry the post.", { code: "ig_state" });
  },
  async comment({ app, token }, externalId, message) {
    const res = await graph(app, "Instagram", { method: "POST", path: `${externalId}/comments`, token, json: { message } });
    return { id: String(res.id || "") };
  },
  mapError,
};

module.exports = { facebook, instagram, mapError, graph, SCOPES };
