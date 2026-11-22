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
const { facebook, instagram } = require("./meta");
const { threads } = require("./threads");
const { linkedin } = require("./linkedin");
const { youtube, gbp } = require("./google");
const { pinterest } = require("./pinterest");
const { tiktok } = require("./tiktok");
const { bluesky } = require("./bluesky");

const ADAPTERS = { facebook, instagram, threads, linkedin, youtube, gbp, pinterest, tiktok, bluesky };

function adapterFor(network) {
  return ADAPTERS[network] || null;
}

module.exports = { ADAPTERS, adapterFor };
