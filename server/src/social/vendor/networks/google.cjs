/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/google.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Google: YouTube (videos and Shorts) and Google Business Profile (posts to locations). One Google OAuth client in
 * Platform Settings serves both; each is switched on there once its API is enabled / approved:
 *   youtube  YouTube Data API v3; scopes youtube.upload + youtube.readonly. Until the Google project passes
 *            YouTube's API audit, YouTube keeps uploads private (we report that instead of claiming "public").
 *   gbp      Business Profile APIs (access must be requested from Google); scope business.manage.
 * Server-side authorization code flow with PKCE, offline access (refresh token), tokens refreshed before expiry.
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, fromStatus, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const SCOPES = {
  youtube: ["openid", "email", "profile", "https://www.googleapis.com/auth/youtube.upload", "https://www.googleapis.com/auth/youtube.readonly"],
  gbp: ["openid", "email", "profile", "https://www.googleapis.com/auth/business.manage"],
};

function apiError(label, res) {
  const e = res?.json?.error || {};
  const reason = String((Array.isArray(e.errors) && e.errors[0]?.reason) || e.status || "");
  const msg = clip(e.message || "", 220);
  const status = res?.status || 0;
  if (status === 401 || reason === "authError") return new SocialError(`${label} sign-in expired or was revoked. Reconnect the account.`, { reconnect: true, code: "google_401", status });
  if (reason === "insufficientPermissions" || reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT") return new SocialError(`${label} wasn't given permission to publish. Reconnect and tick every permission on Google's screen.`, { reconnect: true, code: "google_scope", status });
  if (reason === "quotaExceeded" || reason === "rateLimitExceeded" || reason === "userRateLimitExceeded" || reason === "RESOURCE_EXHAUSTED") {
    return new SocialError(`${label}'s API quota for the platform is used up for now. It will be retried automatically.`, { retryable: true, code: "google_quota", status });
  }
  if (reason === "uploadLimitExceeded") return new SocialError("This YouTube channel reached its daily upload limit. Try again tomorrow.", { code: "yt_upload_limit", status });
  if (reason === "youtubeSignupRequired") return new SocialError("This Google account has no YouTube channel. Create one on YouTube, then reconnect.", { reconnect: true, code: "yt_no_channel", status });
  if (status === 403 && label === "Google Business Profile") return new SocialError(`Google Business Profile refused${msg ? `: ${msg}` : "."} The platform's Google project needs Business Profile API access.`, { code: "gbp_403", status });
  return fromStatus(label, status, msg, `google_${status}`);
}

async function call(label, { method = "GET", url, token, json, headers = {}, body, duplex, timeoutMs }) {
  let res;
  try {
    res = await http.request({ method, url, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, json, body, duplex, timeoutMs });
  } catch (err) {
    throw fromTransport(label, err);
  }
  if (!res.ok) throw apiError(label, res);
  return res;
}

function oauthFor(network) {
  const label = network === "youtube" ? "YouTube" : "Google Business Profile";
  return {
    pkce: true,
    authorizeUrl(app, { redirectUri, state, codeChallenge }) {
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.searchParams.set("client_id", app.client_id);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", SCOPES[network].join(" "));
      url.searchParams.set("access_type", "offline");
      url.searchParams.set("prompt", "select_account consent");
      url.searchParams.set("include_granted_scopes", "true");
      url.searchParams.set("state", state);
      if (codeChallenge) {
        url.searchParams.set("code_challenge", codeChallenge);
        url.searchParams.set("code_challenge_method", "S256");
      }
      return url.toString();
    },
    async exchangeCode(app, { code, redirectUri, codeVerifier }) {
      let res;
      try {
        res = await http.request({ method: "POST", url: "https://oauth2.googleapis.com/token", form: { code, client_id: app.client_id, client_secret: app.client_secret, redirect_uri: redirectUri, grant_type: "authorization_code", code_verifier: codeVerifier || undefined } });
      } catch (err) {
        throw fromTransport(label, err);
      }
      if (!res.ok || !res.json?.access_token) throw new SocialError(`${label} sign-in failed${res.json?.error_description ? `: ${clip(res.json.error_description, 200)}` : "."}`, { code: "google_token" });
      const b = res.json;
      const need = network === "youtube" ? "youtube.upload" : "business.manage";
      if (b.scope && !String(b.scope).includes(need)) throw new SocialError(`${label} wasn't given permission to publish. Connect again and tick every permission on Google's screen.`, { code: "google_scope" });
      return { access_token: b.access_token, refresh_token: b.refresh_token || null, expires_in: Number(b.expires_in) || 3600, scope: b.scope || "" };
    },
    async refresh(app, cred) {
      if (!cred.refresh_token) throw new SocialError(`${label} sign-in expired. Reconnect the account.`, { reconnect: true, code: "google_no_refresh" });
      let res;
      try {
        res = await http.request({ method: "POST", url: "https://oauth2.googleapis.com/token", form: { client_id: app.client_id, client_secret: app.client_secret, refresh_token: cred.refresh_token, grant_type: "refresh_token" } });
      } catch (err) {
        throw fromTransport(label, err);
      }
      if (!res.ok || !res.json?.access_token) {
        const invalid = res.json?.error === "invalid_grant" || res.status === 400 || res.status === 401;
        throw new SocialError(`${label} sign-in was revoked or expired. Reconnect the account.`, { reconnect: invalid, retryable: !invalid, code: "google_refresh" });
      }
      return { access_token: res.json.access_token, refresh_token: res.json.refresh_token || cred.refresh_token, expires_in: Number(res.json.expires_in) || 3600 };
    },
  };
}

// ---- YouTube ------------------------------------------------------------------------------------

function isShort(m) {
  return Boolean(m && m.width && m.height && m.height >= m.width && m.duration_s && m.duration_s <= model.RULES.youtube.shorts_max_s);
}

const youtube = {
  id: "youtube",
  label: "YouTube",
  connect: "oauth",
  oauth: oauthFor("youtube"),
  async listTargets(app, grant) {
    const res = await call("YouTube", { url: "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true&maxResults=50", token: grant.access_token });
    const items = Array.isArray(res.json?.items) ? res.json.items : [];
    if (!items.length) throw new SocialError("This Google account has no YouTube channel. Create one on YouTube, then connect again.");
    return {
      providerUserId: String(items[0].id),
      targets: items.map((c) => ({
        external_id: String(c.id),
        kind: "channel",
        name: String(c.snippet?.title || "YouTube channel").slice(0, 200),
        username: c.snippet?.customUrl || null,
        avatar_url: c.snippet?.thumbnails?.default?.url || null,
        profile_url: c.snippet?.customUrl ? `https://www.youtube.com/${c.snippet.customUrl}` : `https://www.youtube.com/channel/${c.id}`,
        meta: {},
      })),
    };
  },
  async publish({ token, post }) {
    const video = (post.media || []).find((m) => model.mediaKind(m) === "video");
    if (!video) throw new SocialError("YouTube needs a video.", { code: "yt_no_video" });
    const o = post.overrides?.youtube || {};
    const title = String(o.title || "").trim().slice(0, model.RULES.youtube.title_max);
    if (!title) throw new SocialError("YouTube needs a video title.", { code: "yt_no_title" });
    const description = model.textFor(post, "youtube").replace(/[<>]/g, "").slice(0, model.RULES.youtube.text_max);
    const tags = [...new Set((description.match(/#([\p{L}\p{N}_]{1,50})/gu) || []).map((t) => t.slice(1)))].slice(0, 30);
    const privacy = ["public", "unlisted", "private"].includes(o.privacy) ? o.privacy : "public";

    let src;
    try {
      src = await http.openStream(video.url);
    } catch (err) {
      throw fromTransport("YouTube", err);
    }
    let body = src.body;
    let size = src.size;
    if (!size) {
      try { src.body?.cancel?.(); } catch { /* nothing to release */ }
      const file = await http.fetchBytes(video.url, { maxBytes: 200000000 }).catch((err) => { throw fromTransport("YouTube", err); });
      body = file.buffer;
      size = file.size;
    }
    const mime = src.contentType && src.contentType.startsWith("video/") ? src.contentType : video.mime || "video/mp4";
    const init = await call("YouTube", {
      method: "POST",
      url: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      token,
      headers: { "X-Upload-Content-Type": mime, "X-Upload-Content-Length": String(size) },
      json: { snippet: { title, description, tags, categoryId: "22" }, status: { privacyStatus: privacy, selfDeclaredMadeForKids: o.made_for_kids === true } },
    });
    const location = init.headers("location");
    if (!location) throw new SocialError("YouTube didn't start the upload. It will be retried automatically.", { retryable: true, code: "yt_no_location" });
    const up = await call("YouTube", { method: "PUT", url: location, token, headers: { "Content-Type": mime, "Content-Length": String(size) }, body, duplex: body && typeof body.getReader === "function" ? "half" : undefined, timeoutMs: 15 * 60 * 1000 });
    const v = up.json || {};
    if (!v.id) throw new SocialError("YouTube accepted the upload but didn't return the video id.", { code: "yt_no_id" });
    const short = isShort(video);
    const out = { status: "published", external_id: String(v.id), permalink: short ? `https://www.youtube.com/shorts/${v.id}` : `https://www.youtube.com/watch?v=${v.id}` };
    if (privacy !== "private" && v.status?.privacyStatus === "private") {
      out.note = "YouTube kept this video private: the platform's Google project hasn't passed YouTube's API audit yet. You can make it public in YouTube Studio.";
    }
    return out;
  },
  mapError: (res) => apiError("YouTube", res),
};

// ---- Google Business Profile --------------------------------------------------------------------

const gbp = {
  id: "gbp",
  label: "Google Business Profile",
  connect: "oauth",
  oauth: oauthFor("gbp"),
  async listTargets(app, grant) {
    const token = grant.access_token;
    const accounts = (await call("Google Business Profile", { url: "https://mybusinessaccountmanagement.googleapis.com/v1/accounts?pageSize=20", token })).json?.accounts || [];
    const targets = [];
    for (const a of accounts.slice(0, 20)) {
      let pageToken = "";
      for (let i = 0; i < 5; i++) {
        const url = new URL(`https://mybusinessbusinessinformation.googleapis.com/v1/${a.name}/locations`);
        url.searchParams.set("readMask", "name,title,storefrontAddress,metadata");
        url.searchParams.set("pageSize", "100");
        if (pageToken) url.searchParams.set("pageToken", pageToken);
        const res = (await call("Google Business Profile", { url: url.toString(), token })).json || {};
        for (const l of res.locations || []) {
          const locId = String(l.name || "").replace(/^locations\//, "");
          if (!locId) continue;
          const addr = l.storefrontAddress ? [l.storefrontAddress.locality, l.storefrontAddress.administrativeArea].filter(Boolean).join(", ") : "";
          targets.push({
            external_id: `${a.name}/locations/${locId}`,
            kind: "location",
            name: String(l.title || "Business location").slice(0, 200),
            username: addr || null,
            avatar_url: null,
            profile_url: l.metadata?.mapsUri || null,
            meta: { account_name: String(a.accountName || ""), address: addr },
          });
        }
        pageToken = res.nextPageToken || "";
        if (!pageToken) break;
      }
    }
    if (!targets.length) throw new SocialError("No Business Profile locations were found for this Google account.");
    return { providerUserId: null, targets };
  },
  async publish({ account, token, post }) {
    const o = post.overrides?.gbp || {};
    const link = model.linkFor(post, "gbp");
    const image = (post.media || []).find((m) => model.mediaKind(m) === "image");
    const body = {
      languageCode: "en",
      summary: model.textFor(post, "gbp").slice(0, model.RULES.gbp.text_max),
      topicType: "STANDARD",
    };
    const cta = o.cta || (link ? "LEARN_MORE" : null);
    if (cta === "CALL") body.callToAction = { actionType: "CALL" };
    else if (cta && link) body.callToAction = { actionType: cta, url: link };
    if (image) body.media = [{ mediaFormat: "PHOTO", sourceUrl: image.url }];
    const res = await call("Google Business Profile", { method: "POST", url: `https://mybusiness.googleapis.com/v4/${account.external_id}/localPosts`, token, json: body });
    const p = res.json || {};
    return { status: "published", external_id: String(p.name || ""), permalink: p.searchUrl || account.profile_url || null };
  },
  mapError: (res) => apiError("Google Business Profile", res),
};

module.exports = { youtube, gbp, SCOPES, isShort };
