/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/linkedin.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * LinkedIn: the member's own profile (w_member_social, "Share on LinkedIn" product, self-serve) and the company
 * pages they administer (w_organization_social + r_organization_admin, "Community Management API" product, needs
 * LinkedIn's approval - turned on in Platform Settings once approved). Sign-in identity via OpenID Connect
 * (openid profile). Posts API (/rest/posts) with images (/rest/images) and video (/rest/videos, multi-part upload,
 * polled until AVAILABLE before the post is created). Commentary is LinkedIn "little text": reserved characters are
 * escaped and #hashtags become hashtag entities, otherwise LinkedIn silently cuts the text at the first "(".
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, fromStatus, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const API = "https://api.linkedin.com";
const VERSION = () => (/^\d{6}$/.test(String(process.env.LINKEDIN_API_VERSION || "")) ? process.env.LINKEDIN_API_VERSION : "202609");
const MEMBER_SCOPES = ["openid", "profile", "w_member_social"];
const ORG_SCOPES = ["w_organization_social", "r_organization_admin"];
const POLL_MS = 30 * 1000;
const POSTER_ROLES = new Set(["ADMINISTRATOR", "CONTENT_ADMINISTRATOR", "DIRECT_SPONSORED_CONTENT_POSTER"]);

function mapError(res) {
  const b = res?.json || {};
  const msg = clip(b.message || b.error_description || b.error || "", 220);
  const status = res?.status || 0;
  if (status === 422 && /duplicate/i.test(msg)) return new SocialError("LinkedIn rejected this as a duplicate of a recent post.", { code: "li_duplicate", status });
  if (status === 401 || b.serviceErrorCode === 65600 || b.code === "REVOKED_ACCESS_TOKEN" || b.code === "EXPIRED_ACCESS_TOKEN") {
    return new SocialError("LinkedIn sign-in expired or was revoked. Reconnect the account.", { reconnect: true, code: "li_401", status });
  }
  if (status === 403) return new SocialError(`LinkedIn didn't allow this app to post as this ${msg && /organization/i.test(msg) ? "page" : "account"}${msg ? ` (${msg})` : ""}. Reconnect and allow every permission.`, { code: "li_403", status });
  return fromStatus("LinkedIn", status, msg, `li_${status}`);
}

function headers(token, extra = {}) {
  return { Authorization: `Bearer ${token}`, "LinkedIn-Version": VERSION(), "X-Restli-Protocol-Version": "2.0.0", ...extra };
}

async function rest({ method = "GET", path, token, json, query = {} }) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: headers(token), json });
  } catch (err) {
    throw fromTransport("LinkedIn", err);
  }
  if (!res.ok) throw mapError(res);
  return res;
}

const RESERVED = /[\\|{}@[\]()<>#*_~]/g;
const esc = (s) => String(s).replace(RESERVED, (c) => `\\${c}`);

/** Plain text -> LinkedIn little text (escaped, #tags as hashtag entities). */
function littleText(text) {
  const s = String(text || "");
  const re = /(?<![\p{L}\p{N}_&])#([\p{L}\p{N}_]{1,100})/gu;
  let out = "";
  let last = 0;
  for (const m of s.matchAll(re)) {
    out += esc(s.slice(last, m.index));
    out += `{hashtag|\\#|${esc(m[1])}}`;
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

async function uploadImage(token, owner, m) {
  const init = await rest({ method: "POST", path: "/rest/images", query: { action: "initializeUpload" }, token, json: { initializeUploadRequest: { owner } } });
  const v = init.json?.value || {};
  if (!v.uploadUrl || !v.image) throw new SocialError("LinkedIn didn't accept the image upload.", { retryable: true, code: "li_image_init" });
  let file;
  try {
    file = await http.fetchBytes(m.url, { maxBytes: model.RULES.linkedin.image_max_bytes });
  } catch (err) {
    throw fromTransport("LinkedIn", err);
  }
  let put;
  try {
    put = await http.request({ method: "PUT", url: v.uploadUrl, headers: { Authorization: `Bearer ${token}`, "Content-Type": file.contentType || m.mime || "application/octet-stream" }, body: file.buffer });
  } catch (err) {
    throw fromTransport("LinkedIn", err);
  }
  if (!put.ok) throw mapError(put);
  return v.image;
}

async function startVideo(token, owner, m) {
  let file;
  try {
    file = await http.fetchBytes(m.url, { maxBytes: model.RULES.linkedin.video_max_bytes });
  } catch (err) {
    throw fromTransport("LinkedIn", err);
  }
  const init = await rest({ method: "POST", path: "/rest/videos", query: { action: "initializeUpload" }, token, json: { initializeUploadRequest: { owner, fileSizeBytes: file.size, uploadCaptions: false, uploadThumbnail: false } } });
  const v = init.json?.value || {};
  const parts = Array.isArray(v.uploadInstructions) ? v.uploadInstructions : [];
  if (!v.video || !parts.length) throw new SocialError("LinkedIn didn't accept the video upload.", { retryable: true, code: "li_video_init" });
  const etags = [];
  for (const p of parts) {
    const chunk = file.buffer.subarray(Number(p.firstByte), Number(p.lastByte) + 1);
    let put;
    try {
      put = await http.request({ method: "PUT", url: p.uploadUrl, headers: { "Content-Type": "application/octet-stream" }, body: chunk, timeoutMs: 120000 });
    } catch (err) {
      throw fromTransport("LinkedIn", err);
    }
    if (!put.ok) throw mapError(put);
    etags.push(String(put.headers("etag") || "").replace(/"/g, ""));
  }
  await rest({ method: "POST", path: "/rest/videos", query: { action: "finalizeUpload" }, token, json: { finalizeUploadRequest: { video: v.video, uploadToken: v.uploadToken || "", uploadedPartIds: etags } } });
  return v.video;
}

async function createPost(token, author, post, content) {
  const body = {
    author,
    commentary: littleText(model.textFor(post, "linkedin")),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
    ...(content ? { content } : {}),
  };
  const res = await rest({ method: "POST", path: "/rest/posts", token, json: body });
  const urn = String(res.headers("x-restli-id") || res.headers("x-linkedin-id") || res.json?.id || "");
  if (!urn) throw new SocialError("LinkedIn accepted the post but didn't return its id.", { code: "li_no_id" });
  return { status: "published", external_id: urn, permalink: `https://www.linkedin.com/feed/update/${urn}/` };
}

const linkedin = {
  id: "linkedin",
  label: "LinkedIn",
  connect: "oauth",
  oauth: {
    pkce: false,
    authorizeUrl(app, { redirectUri, state }) {
      const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
      url.searchParams.set("response_type", "code");
      url.searchParams.set("client_id", app.client_id);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("state", state);
      url.searchParams.set("scope", [...MEMBER_SCOPES, ...(app.organizations ? ORG_SCOPES : [])].join(" "));
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri }) {
      let res;
      try {
        res = await http.request({ method: "POST", url: "https://www.linkedin.com/oauth/v2/accessToken", form: { grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: app.client_id, client_secret: app.client_secret } });
      } catch (err) {
        throw fromTransport("LinkedIn", err);
      }
      if (!res.ok || !res.json?.access_token) throw new SocialError(`LinkedIn sign-in failed${res.json?.error_description ? `: ${clip(res.json.error_description, 200)}` : "."}`, { code: "li_token" });
      const b = res.json;
      return { access_token: b.access_token, refresh_token: b.refresh_token || null, expires_in: Number(b.expires_in) || null, refresh_expires_in: Number(b.refresh_token_expires_in) || null, scope: b.scope || "" };
    },
    async refresh(app, cred) {
      if (!cred.refresh_token) return null; // members without programmatic refresh tokens reconnect every 60 days
      let res;
      try {
        res = await http.request({ method: "POST", url: "https://www.linkedin.com/oauth/v2/accessToken", form: { grant_type: "refresh_token", refresh_token: cred.refresh_token, client_id: app.client_id, client_secret: app.client_secret } });
      } catch (err) {
        throw fromTransport("LinkedIn", err);
      }
      if (!res.ok || !res.json?.access_token) throw new SocialError("LinkedIn didn't renew the sign-in. Reconnect the account.", { reconnect: true, code: "li_refresh" });
      const b = res.json;
      return { access_token: b.access_token, refresh_token: b.refresh_token || cred.refresh_token, expires_in: Number(b.expires_in) || null, refresh_expires_in: Number(b.refresh_token_expires_in) || null };
    },
  },
  async listTargets(app, grant) {
    const me = (await rest({ path: "/v2/userinfo", token: grant.access_token })).json || {};
    if (!me.sub) throw new SocialError("LinkedIn didn't return the member profile.");
    const targets = [{
      external_id: `urn:li:person:${me.sub}`,
      kind: "profile",
      name: String(me.name || [me.given_name, me.family_name].filter(Boolean).join(" ") || "LinkedIn member").slice(0, 200),
      username: null,
      avatar_url: me.picture || null,
      profile_url: null,
      meta: { author_urn: `urn:li:person:${me.sub}` },
    }];
    if (app.organizations && /w_organization_social/.test(grant.scope || "w_organization_social")) {
      try {
        const acls = (await rest({ path: "/rest/organizationAcls", token: grant.access_token, query: { q: "roleAssignee", state: "APPROVED", count: 50 } })).json?.elements || [];
        const seen = new Set();
        for (const a of acls) {
          const urn = String(a.organization || a.organizationTarget || "");
          const id = /urn:li:organization:(\d+)/.exec(urn)?.[1];
          if (!id || seen.has(id) || !POSTER_ROLES.has(String(a.role))) continue;
          seen.add(id);
          let org = {};
          try {
            org = (await rest({ path: `/rest/organizations/${id}`, token: grant.access_token })).json || {};
          } catch { /* name lookup is best effort */ }
          targets.push({
            external_id: `urn:li:organization:${id}`,
            kind: "organization",
            name: String(org.localizedName || `Company page ${id}`).slice(0, 200),
            username: org.vanityName || null,
            avatar_url: null,
            profile_url: org.vanityName ? `https://www.linkedin.com/company/${org.vanityName}/` : `https://www.linkedin.com/company/${id}/`,
            meta: { author_urn: `urn:li:organization:${id}` },
          });
        }
      } catch (err) {
        if (err.reconnect) throw err; // a bad token is a real problem; anything else just means "no pages"
      }
    }
    return { providerUserId: String(me.sub), targets };
  },
  async publish({ account, token, post }) {
    const author = account.meta?.author_urn || account.external_id;
    const media = post.media || [];
    const images = media.filter((m) => model.mediaKind(m) === "image");
    const video = media.find((m) => model.mediaKind(m) === "video");
    if (video) {
      const urn = await startVideo(token, author, video);
      return { status: "processing", state: { step: "video", video_urn: urn }, poll_after_ms: POLL_MS };
    }
    if (images.length) {
      const ids = [];
      for (const img of images) ids.push({ id: await uploadImage(token, author, img), altText: img.alt || undefined });
      const content = ids.length === 1 ? { media: ids[0] } : { multiImage: { images: ids } };
      return createPost(token, author, post, content);
    }
    const link = model.linkFor(post, "linkedin");
    if (link) {
      let host = link;
      try {
        host = new URL(link).hostname;
      } catch { /* validated earlier */ }
      const title = post.overrides?.linkedin?.title || host;
      return createPost(token, author, post, { article: { source: link, title: String(title).slice(0, 400) } });
    }
    return createPost(token, author, post, null);
  },
  async poll({ account, token, post, state }) {
    if (state?.step !== "video" || !state.video_urn) throw new SocialError("LinkedIn publishing lost track of the video. Retry the post.", { code: "li_state" });
    const v = (await rest({ path: `/rest/videos/${encodeURIComponent(state.video_urn)}`, token })).json || {};
    const st = String(v.status || "");
    if (st === "PROCESSING_FAILED") throw new SocialError(`LinkedIn couldn't process the video${v.processingFailureReason ? `: ${clip(v.processingFailureReason, 160)}` : "."} Use an MP4 between 3 seconds and 30 minutes.`, { code: "li_video_failed" });
    if (st !== "AVAILABLE") return { status: "processing", state, poll_after_ms: POLL_MS };
    const author = account.meta?.author_urn || account.external_id;
    return createPost(token, author, post, { media: { id: state.video_urn, title: String(post.overrides?.linkedin?.title || "").slice(0, 400) || undefined } });
  },
  async comment({ account, token }, externalId, message) {
    const actor = account.meta?.author_urn || account.external_id;
    const res = await rest({ method: "POST", path: `/rest/socialActions/${encodeURIComponent(externalId)}/comments`, token, json: { actor, object: externalId, message: { text: message } } });
    return { id: String(res.headers("x-restli-id") || "") };
  },
  mapError,
};

module.exports = { linkedin, littleText, MEMBER_SCOPES, ORG_SCOPES };
