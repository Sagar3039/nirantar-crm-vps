/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/bluesky.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Bluesky (AT Protocol). No platform app and no app review: each account connects with its handle and an app
 * password (Bluesky > Settings > Privacy and security > App passwords). The handle is resolved to its DID and
 * personal data server (PDS), and a session is created there.
 *
 *   access token  accessJwt (about 2 hours)   refreshed with refreshJwt (com.atproto.server.refreshSession)
 *   refresh token refreshJwt (about 2 months) when it has expired too, a new session is created with the stored
 *                                             (encrypted) app password; a revoked app password means Reconnect
 * Posts: app.bsky.feed.post records with rich-text facets (links, #tags, @mentions as UTF-8 byte ranges), up to 4
 * images (uploadBlob, 1 MB each) or a link card. First comment = a reply to the post.
 */
const http = require("../http.cjs") /* VPS: was ../http */;
const { SocialError, fromTransport, clip } = require("../errors.cjs") /* VPS: was ../errors */;
const model = require("../model.cjs") /* VPS: was ../model */;

const ENTRYWAY = "https://bsky.social";
const PUBLIC_API = "https://public.api.bsky.app";
const APP_PASSWORD_RE = /^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$/i;
const HANDLE_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]?$/i;

function mapError(res) {
  const b = res?.json || {};
  const err = String(b.error || "");
  const msg = clip(b.message || "", 200);
  const status = res?.status || 0;
  if (err === "ExpiredToken" || err === "InvalidToken") return new SocialError("Bluesky session expired.", { reconnect: false, retryable: true, code: "bsky_expired", status });
  if (err === "AuthenticationRequired" || err === "AccountTakedown" || err === "AccountDeactivated" || status === 401) {
    return new SocialError("Bluesky didn't accept the sign-in (the app password may have been revoked). Reconnect the account.", { reconnect: true, code: "bsky_auth", status });
  }
  if (err === "RateLimitExceeded" || status === 429) return new SocialError("Bluesky is limiting how fast posts can go out. It will be retried automatically.", { retryable: true, code: "bsky_rate", status });
  if (status >= 500) return new SocialError("Bluesky had a temporary problem. It will be retried automatically.", { retryable: true, code: "bsky_5xx", status });
  if (err === "BlobTooLarge") return new SocialError("Bluesky allows images up to 1 MB.", { code: "bsky_blob", status });
  return new SocialError(`Bluesky rejected the post${msg ? `: ${msg}` : err ? ` (${err})` : "."}`, { code: `bsky_${err || status}`, status });
}

async function xrpc(base, { method = "GET", nsid, token, json, query = {}, body, contentType }) {
  const url = new URL(`${String(base).replace(/\/+$/, "")}/xrpc/${nsid}`);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  let res;
  try {
    res = await http.request({ method, url: url.toString(), headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(contentType ? { "Content-Type": contentType } : {}) }, json, body });
  } catch (err) {
    throw fromTransport("Bluesky", err);
  }
  if (!res.ok) throw mapError(res);
  return res.json || {};
}

/** exp of a JWT in ms (no signature check: it's our own session token, used only to know when to refresh). */
function jwtExpiryMs(jwt) {
  try {
    const p = JSON.parse(Buffer.from(String(jwt).split(".")[1], "base64url").toString("utf8"));
    return Number.isFinite(p.exp) ? p.exp * 1000 : null;
  } catch {
    return null;
  }
}

function pdsFromDidDoc(doc) {
  const s = (Array.isArray(doc?.service) ? doc.service : []).find((x) => x && (x.id === "#atproto_pds" || String(x.id).endsWith("#atproto_pds")));
  const ep = s?.serviceEndpoint;
  return typeof ep === "string" && /^https:\/\//.test(ep) ? ep.replace(/\/+$/, "") : null;
}

/** handle / DID -> { did, pds } (null pds when it can't be resolved: the bsky.social entryway is tried). */
async function resolve(identifier) {
  let did = /^did:/.test(identifier) ? identifier : null;
  if (!did && HANDLE_RE.test(identifier)) {
    try {
      did = (await xrpc(PUBLIC_API, { nsid: "com.atproto.identity.resolveHandle", query: { handle: identifier } })).did || null;
    } catch { did = null; }
  }
  if (!did) return { did: null, pds: null };
  let docUrl = null;
  if (did.startsWith("did:plc:")) docUrl = `https://plc.directory/${did}`;
  else if (did.startsWith("did:web:")) docUrl = `https://${did.slice(8)}/.well-known/did.json`;
  if (!docUrl) return { did, pds: null };
  try {
    const res = await http.request({ url: docUrl });
    return { did, pds: res.ok ? pdsFromDidDoc(res.json) : null };
  } catch {
    return { did, pds: null };
  }
}

function sessionGrant(s, pds, identifier, password) {
  return {
    access_token: s.accessJwt,
    refresh_token: s.refreshJwt,
    expires_ms: jwtExpiryMs(s.accessJwt),
    refresh_expires_ms: jwtExpiryMs(s.refreshJwt),
    provider_user_id: s.did,
    extra: { pds: pdsFromDidDoc(s.didDoc) || pds, did: s.did, handle: s.handle, identifier },
    secret: password,
  };
}

/** Signs in with handle + app password. Returns the grant (tokens, the encrypted-at-rest app password) and profile. */
async function login(identifierIn, password) {
  const identifier = String(identifierIn || "").trim().replace(/^@/, "").toLowerCase();
  if (!identifier) throw new SocialError("Enter the Bluesky handle, e.g. yourname.bsky.social.");
  if (!APP_PASSWORD_RE.test(String(password || "").trim())) {
    throw new SocialError("Use a Bluesky app password (looks like abcd-efgh-ijkl-mnop), not your main password. Create one in Bluesky: Settings → Privacy and security → App passwords.", { code: "bsky_not_app_password" });
  }
  const { pds } = await resolve(identifier);
  let s;
  try {
    s = await xrpc(pds || ENTRYWAY, { method: "POST", nsid: "com.atproto.server.createSession", json: { identifier, password: String(password).trim() } });
  } catch (err) {
    if (err.code === "bsky_auth" || err.status === 400 || err.status === 401) throw new SocialError("Bluesky didn't accept that handle and app password. Check both and try again.", { code: "bsky_login" });
    throw err;
  }
  if (!s.accessJwt || !s.did) throw new SocialError("Bluesky didn't start a session.");
  const grant = sessionGrant(s, pds || ENTRYWAY, identifier, String(password).trim());
  let profile = {};
  try {
    profile = await xrpc(grant.extra.pds, { nsid: "app.bsky.actor.getProfile", token: s.accessJwt, query: { actor: s.did } });
  } catch { /* names only */ }
  return {
    grant,
    targets: [{
      external_id: s.did,
      kind: "profile",
      name: String(profile.displayName || s.handle || identifier).slice(0, 200),
      username: s.handle || identifier,
      avatar_url: profile.avatar || null,
      profile_url: `https://bsky.app/profile/${s.handle || s.did}`,
      meta: {},
    }],
  };
}

// ---- rich text ----------------------------------------------------------------------------------

const encoder = new TextEncoder();
const byteAt = (text, i) => encoder.encode(text.slice(0, i)).length;

/** Link, #tag and @mention facets with UTF-8 byte offsets. resolveHandle(handle) -> did | null. */
async function facetsFor(text, resolveHandle = async () => null) {
  const s = String(text || "");
  const facets = [];
  for (const m of s.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const uri = m[0].replace(/[.,;:!?)\]'"]+$/, "");
    facets.push({ index: { byteStart: byteAt(s, m.index), byteEnd: byteAt(s, m.index + uri.length) }, features: [{ $type: "app.bsky.richtext.facet#link", uri }] });
  }
  for (const m of s.matchAll(/(^|\s)#([^\s#]+)/gu)) {
    const tag = m[2].replace(/[.,;:!?)\]'"]+$/, "");
    if (!tag || /^\d+$/.test(tag) || model.graphemeLength(tag) > 64) continue;
    const start = m.index + m[1].length;
    facets.push({ index: { byteStart: byteAt(s, start), byteEnd: byteAt(s, start + 1 + tag.length) }, features: [{ $type: "app.bsky.richtext.facet#tag", tag }] });
  }
  for (const m of s.matchAll(/(^|\s)@(([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*)/gi)) {
    const handle = m[2].replace(/\.+$/, "");
    const did = await resolveHandle(handle);
    if (!did) continue;
    const start = m.index + m[1].length;
    facets.push({ index: { byteStart: byteAt(s, start), byteEnd: byteAt(s, start + 1 + handle.length) }, features: [{ $type: "app.bsky.richtext.facet#mention", did }] });
  }
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

const rkeyOf = (uri) => String(uri || "").split("/").pop();

function pdsOf(account, cred) {
  return cred?.extra?.pds || account?.meta?.pds || ENTRYWAY;
}

async function createPost({ account, token, cred }, record) {
  const pds = pdsOf(account, cred);
  const r = await xrpc(pds, { method: "POST", nsid: "com.atproto.repo.createRecord", token, json: { repo: account.external_id, collection: "app.bsky.feed.post", record } });
  return { uri: r.uri, cid: r.cid };
}

const bluesky = {
  id: "bluesky",
  label: "Bluesky",
  connect: "app_password",
  login,
  oauth: {
    pkce: false,
    authorizeUrl: null,
    exchangeCode: null,
    /** refreshJwt first; when that is gone too, a fresh session with the stored app password. */
    async refresh(app, cred) {
      const pds = cred.extra?.pds || ENTRYWAY;
      if (cred.refresh_token) {
        try {
          const s = await xrpc(pds, { method: "POST", nsid: "com.atproto.server.refreshSession", token: cred.refresh_token });
          if (s.accessJwt) return sessionGrant(s, pds, cred.extra?.identifier, cred.secret);
        } catch (err) {
          if (err.retryable && err.code !== "bsky_expired") throw err;
        }
      }
      if (!cred.secret) throw new SocialError("Bluesky session expired. Reconnect the account.", { reconnect: true, code: "bsky_no_password" });
      try {
        const s = await xrpc(pds, { method: "POST", nsid: "com.atproto.server.createSession", json: { identifier: cred.extra?.identifier || cred.extra?.did, password: cred.secret } });
        return sessionGrant(s, pds, cred.extra?.identifier, cred.secret);
      } catch (err) {
        if (err.retryable) throw err;
        throw new SocialError("Bluesky didn't accept the saved app password (it may have been revoked). Reconnect the account.", { reconnect: true, code: "bsky_auth" });
      }
    },
  },
  async publish(ctx) {
    const { account, token, post } = ctx;
    const pds = pdsOf(account, ctx.cred);
    const text = model.textFor(post, "bluesky");
    const images = (post.media || []).filter((m) => model.mediaKind(m) === "image").slice(0, 4);
    const record = {
      $type: "app.bsky.feed.post",
      text,
      createdAt: new Date(ctx.now || Date.now()).toISOString(),
      langs: ["en"],
    };
    const resolveHandle = async (handle) => {
      try {
        return (await xrpc(pds, { nsid: "com.atproto.identity.resolveHandle", token, query: { handle } })).did || null;
      } catch {
        return null;
      }
    };
    const facets = await facetsFor(text, resolveHandle);
    if (facets.length) record.facets = facets;
    if (images.length) {
      const out = [];
      for (const img of images) {
        let file;
        try {
          file = await http.fetchBytes(img.url, { maxBytes: model.RULES.bluesky.image_max_bytes });
        } catch (err) {
          if (err.status === 413) throw new SocialError(`${img.name || "An image"} is larger than Bluesky's 1 MB limit.`, { code: "bsky_too_big" });
          throw fromTransport("Bluesky", err);
        }
        const up = await xrpc(pds, { method: "POST", nsid: "com.atproto.repo.uploadBlob", token, body: file.buffer, contentType: file.contentType || img.mime || "image/jpeg" });
        out.push({ alt: String(img.alt || "").slice(0, 2000), image: up.blob, ...(img.width && img.height ? { aspectRatio: { width: Math.round(img.width), height: Math.round(img.height) } } : {}) });
      }
      record.embed = { $type: "app.bsky.embed.images", images: out };
    } else {
      const link = model.linkFor(post, "bluesky");
      if (link) {
        let host = link;
        try {
          host = new URL(link).hostname;
        } catch { /* validated */ }
        record.embed = { $type: "app.bsky.embed.external", external: { uri: link, title: String(post.overrides?.bluesky?.title || host).slice(0, 300), description: "" } };
      }
    }
    const r = await createPost(ctx, record);
    const handle = account.username || account.external_id;
    return { status: "published", external_id: r.uri, cid: r.cid, permalink: `https://bsky.app/profile/${handle}/post/${rkeyOf(r.uri)}` };
  },
  async comment(ctx, externalId, message, published) {
    const cid = published?.cid;
    if (!cid) return { id: null };
    const facets = await facetsFor(message);
    const record = {
      $type: "app.bsky.feed.post",
      text: message,
      createdAt: new Date(ctx.now || Date.now()).toISOString(),
      reply: { root: { uri: externalId, cid }, parent: { uri: externalId, cid } },
      ...(facets.length ? { facets } : {}),
    };
    const r = await createPost(ctx, record);
    return { id: r.uri };
  },
  mapError,
};

module.exports = { bluesky, facetsFor, jwtExpiryMs, resolve, login, APP_PASSWORD_RE };
