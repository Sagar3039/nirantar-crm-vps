/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/store.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Social Planner collections (schema). Browsers READ the first four through firestore.rules (sub-account members
 * whose Marketing module is on); every write goes through the socialPlanner / socialInvite callables, the OAuth
 * callback and the sweeps. The rest are server-only.
 *
 *   SocialAccount/{subId}_{network}_{hash}   a connected publishing target (Page, profile, company page, channel,
 *     location, board). No secrets.
 *     { sub_account_id, agency_id, network, kind, external_id, name, username, avatar_url, profile_url, meta,
 *       credential_id, status: "connected" | "needs_reconnect", last_error, connected_at, connected_by,
 *       connected_by_name, connected_via: "app" | "invite", updated_at }
 *   SocialPost/{id}           one post to one or more accounts (schema: posts.js)
 *   SocialCategory/{id}       Evergreen queue category { name, color, account_ids, slots, recycle, active,
 *                             timezone, next_slot_ms, last_run_at, last_error, queued_count }
 *   SocialRssFeed/{id}        RSS feed { name, url, account_ids, mode, template, include_image, delay_minutes,
 *                             max_per_poll, active, next_poll_ms, last_polled_at, last_error, items_created }
 *
 *   SocialCredential/{id}     server-only: the encrypted sign-in behind one or more accounts
 *     { sub_account_id, agency_id, network, provider_user_id, access_token_enc, refresh_token_enc, secret_enc,
 *       expires_ms, refresh_expires_ms, scope, extra, status, last_error, refresh_lock_until, updated_at }
 *   SocialOAuthState/{nonce}  server-only: one sign-in attempt (15 minutes, used once)
 *   SocialPending/{nonce}     server-only: targets offered after sign-in until someone picks them (30 minutes);
 *                             the grant and per-target tokens are encrypted
 *   SocialInvite/{sha256(token)}  server-only: "Send social connect invite" links (invite.js)
 *   SocialRssItem/{feedId}_{hash(guid)}  server-only: RSS items already turned into posts (dedupe)
 */
const crypto = require("node:crypto");

const C = Object.freeze({
  ACCOUNTS: "SocialAccount",
  CREDENTIALS: "SocialCredential",
  POSTS: "SocialPost",
  STATES: "SocialOAuthState",
  PENDING: "SocialPending",
  INVITES: "SocialInvite",
  CATEGORIES: "SocialCategory",
  FEEDS: "SocialRssFeed",
  FEED_ITEMS: "SocialRssItem",
});

const sha = (v, n = 16) => crypto.createHash("sha256").update(String(v)).digest("hex").slice(0, n);
const safeId = (v) => /^[A-Za-z0-9_-]{1,200}$/.test(String(v || ""));

function accountDocId(subId, network, externalId) {
  return `${subId}_${network}_${sha(externalId)}`;
}

function credentialDocId(subId, network, key) {
  return `${subId}_${network}_c${sha(key)}`;
}

/** What a browser may see about an account (also what the SocialAccount doc holds). */
function publicAccount(a) {
  return {
    id: a.id,
    network: a.network,
    kind: a.kind || null,
    name: a.name || "",
    username: a.username || null,
    avatar_url: a.avatar_url || null,
    profile_url: a.profile_url || null,
    status: a.status || "connected",
    last_error: a.last_error || null,
    connected_at: a.connected_at || null,
    connected_by_name: a.connected_by_name || null,
    connected_via: a.connected_via || "app",
  };
}

module.exports = { C, sha, safeId, accountDocId, credentialDocId, publicAccount };
