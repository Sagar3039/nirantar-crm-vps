/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/networks/index.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Network adapters of the Social Planner. Each one:
 *   id, label, connect: "oauth" | "app_password"
 *   oauth: { pkce, authorizeUrl(app, { redirectUri, state, codeChallenge }), exchangeCode(app, { code, redirectUri,
 *            codeVerifier }) -> grant, refresh(app, cred) -> grant | null }
 *   listTargets(app, grant) -> { providerUserId, targets: [{ external_id, kind, name, username, avatar_url,
 *            profile_url, meta, token? }] }      token: a per-target token (Facebook / Instagram Page tokens)
 *   publish(ctx) / poll(ctx) -> { status: "published", external_id, permalink, note? }
 *                              | { status: "processing", state, poll_after_ms }
 *   comment?(ctx, externalId, text, published) -> { id }     first comment, where the network supports it
 *   ctx = { app, account, token, cred, post, state, now }
 * Every failure is a SocialError (../errors.js) with plain words and retryable / reconnect flags.
 */
const { facebook, instagram } = require("./meta.cjs") /* VPS: was ./meta */;
const { threads } = require("./threads.cjs") /* VPS: was ./threads */;
const { linkedin } = require("./linkedin.cjs") /* VPS: was ./linkedin */;
const { youtube, gbp } = require("./google.cjs") /* VPS: was ./google */;
const { pinterest } = require("./pinterest.cjs") /* VPS: was ./pinterest */;
const { tiktok } = require("./tiktok.cjs") /* VPS: was ./tiktok */;
const { bluesky } = require("./bluesky.cjs") /* VPS: was ./bluesky */;

const ADAPTERS = { facebook, instagram, threads, linkedin, youtube, gbp, pinterest, tiktok, bluesky };

function adapterFor(network) {
  return ADAPTERS[network] || null;
}

module.exports = { ADAPTERS, adapterFor };
