/**
 * Social Planner on the VPS (docs/vps/META.md). functions/src/social/* (posts, scheduling, Evergreen queue, Recurring
 * posts, RSS feeds, connect invites, publishing to Facebook, Instagram, Threads, LinkedIn, YouTube, Google Business
 * Profile, Pinterest, TikTok and Bluesky) is vendored unchanged in ./vendor and runs on the apps document store
 * (961_meta.sql); the Firebase dependencies are answered by src/apps/fb (configureMeta in src/meta/index.js).
 *
 *   POST /v1/callables/socialPlanner { op, accountId, ... }   the Firebase callable (Marketing permission per op)
 *   POST /v1/public/social/invite { op, token, ... }          the client's invite link (no sign-in, token-scoped)
 *   GET  /hooks/social/oauth                                   every network's OAuth redirect URI
 *   GET  /v1/accounts/:a/social/:kind                          the lists the browser read from Firestore
 *        kind = accounts | posts | categories | feeds          (firestore.rules: members whose Marketing module is on)
 * Worker: every minute Recurring + Evergreen posts that are coming up, then everything due (publishDue); every 15
 * minutes RSS feeds. Both are off with AUTOMATED_SENDS=off (staging never posts to real social accounts).
 */
import { createRequire } from "node:module";
import { registerCollections } from "../apps/store.js";
import { automatedSendsOff } from "../workflows/services.js";
import { configureMeta } from "../meta/index.js";
import { callableRequest, httpError, runExpress } from "../meta/http.js";

const require = createRequire(import.meta.url);
const api = require("./vendor/api.cjs");
const http = require("./vendor/http.cjs");
const connections = require("./vendor/connections.cjs");
const features = require("./vendor/features.cjs");
const publisher = require("./vendor/publisher.cjs");

registerCollections({
  SocialAccount: "app_social_accounts",
  SocialCredential: "app_social_credentials",
  SocialPost: "app_social_posts",
  SocialOAuthState: "app_social_oauth_states",
  SocialPending: "app_social_pending",
  SocialInvite: "app_social_invites",
  SocialCategory: "app_social_categories",
  SocialRssFeed: "app_social_feeds",
  SocialRssItem: "app_social_feed_items",
});

const LISTS = Object.freeze({ accounts: "app_social_accounts", posts: "app_social_posts", categories: "app_social_categories", feeds: "app_social_feeds" });
/** Fields of a SocialPost the browser never reads (lease bookkeeping). */
const POST_PRIVATE = ["lease_owner", "lease_until_ms"];

function configure(pool, config) {
  configureMeta(pool, config);
  http.setTransport(config.socialFetch || null); // tests: a fake network, never a real social account
}

export function socialRoutes(apiScope, { pool, guard, HttpError, config = {} }) {
  apiScope.post("/callables/socialPlanner", async (req) => {
    configure(pool, config);
    try {
      return await api.socialPlanner(callableRequest(req, { pool, guard }));
    } catch (err) {
      throw httpError(HttpError, err);
    }
  });
  apiScope.get("/accounts/:accountId/social/:kind", async (req) => {
    const table = LISTS[req.params.kind];
    if (!table) throw new HttpError(404, "not-found", "Unknown list.");
    const ctx = await guard(req, req.params.accountId, { module: "marketing", action: "view", extra: ["view"] });
    const { rows } = await pool.query(`SELECT id, doc FROM ${table} WHERE parent_id = '' AND sub_account_id = $1 ORDER BY created_at DESC LIMIT 2000`, [ctx.accountId]);
    return {
      items: rows.map((r) => {
        const doc = { id: r.id, ...r.doc };
        if (req.params.kind === "posts") for (const k of POST_PRIVATE) delete doc[k];
        return doc;
      }),
    };
  });
}

export function socialPublicRoutes(app, { pool, config = {} }) {
  app.post("/v1/public/social/invite", async (req, reply) => {
    configure(pool, config);
    try {
      return await api.socialInvite({ auth: null, data: req.body && typeof req.body === "object" ? req.body : {}, rawRequest: { headers: req.headers || {}, ip: req.ip }, vps: null });
    } catch (err) {
      const code = typeof err?.code === "string" ? err.code : "internal";
      const status = { "invalid-argument": 400, "failed-precondition": 412, "not-found": 404, "resource-exhausted": 429, "permission-denied": 403 }[code] || 500;
      return reply.code(status).send({ error: { code, message: status === 500 ? "Something went wrong. Try again." : err.message } });
    }
  });
  app.get("/hooks/social/oauth", async (req, reply) => {
    configure(pool, config);
    return runExpress((r, res) => connections.handleCallback(r, res), req, reply);
  });
}

/** One publishing pass (socialPublishSweep). -> what publishDue returned */
export async function socialPublishPass(pool, config = {}, { now = Date.now(), env = process.env } = {}) {
  configure(pool, config);
  if (automatedSendsOff(env)) return { skipped: "AUTOMATED_SENDS=off" };
  try { await features.runRecurring({ now }); } catch (err) { console.error("[social] recurring sweep failed:", err?.message || err); }
  try { await features.runEvergreen({ now }); } catch (err) { console.error("[social] evergreen sweep failed:", err?.message || err); }
  return publisher.publishDue({ now: Date.now() });
}

export async function socialFeedPass(pool, config = {}, { now = Date.now(), env = process.env } = {}) {
  configure(pool, config);
  if (automatedSendsOff(env)) return { skipped: "AUTOMATED_SENDS=off" };
  return features.runFeeds({ now });
}

export function startSocialWorker(pool, { config = {}, log = () => {}, env = process.env } = {}) {
  let busy = false;
  let feedBusy = false;
  const publish = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await socialPublishPass(pool, config, { env }); } catch (err) { log(`[social] publish sweep: ${err.message}`); } finally { busy = false; }
  }, 60 * 1000);
  const feeds = setInterval(async () => {
    if (feedBusy) return;
    feedBusy = true;
    try { await socialFeedPass(pool, config, { env }); } catch (err) { log(`[social] feed sweep: ${err.message}`); } finally { feedBusy = false; }
  }, 15 * 60 * 1000);
  publish.unref?.();
  feeds.unref?.();
  return { stop() { clearInterval(publish); clearInterval(feeds); } };
}
