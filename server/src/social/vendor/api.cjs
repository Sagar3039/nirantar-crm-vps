/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/social/api.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Social Planner Cloud Functions (one callable per audience, so the feature adds few Cloud Run services):
 *
 *   socialPlanner        callable, team members of the sub-account (Marketing permission; platform admin for app setup)
 *     op                 permission            what
 *     status             marketing view        networks (set up or not, and why), accounts, AI available, time zone
 *     connect_url        marketing edit        { network } -> provider sign-in URL
 *     pending_targets    marketing edit        { nonce } -> pages / profiles / boards / locations offered after sign-in
 *     select_targets     marketing edit        { nonce, ids } -> connected accounts
 *     connect_bluesky    marketing edit        { handle, appPassword }
 *     disconnect         marketing edit        { socialAccountId }
 *     save_post          marketing create/edit { id?, post, account_ids, mode, date, time, category_id, recurrence }
 *                                              mode "now" publishes straight away
 *     delete_post        marketing delete      { id }
 *     retry_post         marketing edit        { id, accountIds? }
 *     bulk_import        marketing create      { table, accountIds, mode, importValid, defaults } (CSV)
 *     save_category / delete_category          Evergreen queue categories
 *     save_feed / delete_feed / poll_feed      RSS feeds
 *     create_invite / list_invites / revoke_invite   "Send social connect invite"
 *     ai_caption         marketing create      { action, prompt, text, network, tone } (only with an AI key)
 *     app_status / save_app      platform admin   Platform Settings > Social Planner apps
 *   socialInvite         callable, PUBLIC: the client's invite link (token-scoped to one sub-account)
 *     info / connect_url / pending_targets / select_targets / connect_bluesky / disconnect
 *   socialOAuthCallback  HTTPS: every network's OAuth redirect URI
 *   socialPublishSweep   every minute: Recurring + Evergreen posts that are coming up, then everything due
 *   socialFeedSweep      every 15 minutes: RSS feeds
 * Nothing here charges the wallet (the customer's own social accounts); only AI captions are metered like other AI.
 */
const { onCall, onRequest, HttpsError } = require("../../apps/fb/https.cjs") /* VPS: was firebase-functions/v2/https */;
const { onSchedule } = require("../../apps/fb/scheduler.cjs") /* VPS: was firebase-functions/v2/scheduler */;
const { db } = require("../../apps/fb/admin.cjs") /* VPS: was ../lib/admin */;
const guard = require("../../apps/fb/guard.cjs") /* VPS: was ../lib/guard */;
const { writeAudit } = require("../../apps/fb/audit.cjs") /* VPS: was ../lib/audit */;
const { enforceRateLimit } = require("../../apps/fb/rateLimit.cjs") /* VPS: was ../lib/rateLimit */;
const { SECRETS } = require("../../meta/vendor/whatsapp/secrets.cjs") /* VPS: was ../conversations/whatsapp/secrets */;
const model = require("./model.cjs") /* VPS: was ./model */;
const config = require("./config.cjs") /* VPS: was ./config */;
const connections = require("./connections.cjs") /* VPS: was ./connections */;
const posts = require("./posts.cjs") /* VPS: was ./posts */;
const features = require("./features.cjs") /* VPS: was ./features */;
const publisher = require("./publisher.cjs") /* VPS: was ./publisher */;
const invite = require("./invite.cjs") /* VPS: was ./invite */;
const ai = require("./ai.cjs") /* VPS: was ./ai */;
const { SocialError } = require("./errors.cjs") /* VPS: was ./errors */;
const { C } = require("./store.cjs") /* VPS: was ./store */;

const KNOWN = [connections.ConnectError, posts.PostError, invite.InviteError, ai.AiError, SocialError];

/** Our own errors become a readable HttpsError; anything else is logged and hidden. */
function toHttps(err) {
  if (err instanceof HttpsError) return err;
  if (KNOWN.some((K) => err instanceof K) || err?.notConfigured) {
    return new HttpsError("failed-precondition", err.message, err.details || undefined);
  }
  console.error("[social] unexpected error:", err);
  return new HttpsError("internal", "Something went wrong in the Social Planner. Please try again.");
}

const byNameOf = (caller) => caller.profile?.display_name || caller.profile?.full_name || [caller.profile?.first_name, caller.profile?.last_name].filter(Boolean).join(" ") || caller.profile?.email || null;

function originOf(request) {
  const o = String(request?.rawRequest?.headers?.origin || "").replace(/\/+$/, "");
  return connections.isAllowedOrigin(o) ? o : "";
}

/** Permission check + who / where. */
async function context(request, action) {
  const accountId = request.data?.accountId;
  const caller = await guard.requirePermission(request, accountId, "marketing", action);
  const sub = await guard.loadSubAccount(caller.accountId);
  if (!sub) throw new HttpsError("not-found", "Sub-account not found.");
  return {
    who: { subAccountId: caller.accountId, agencyId: sub.agency_id || null, uid: caller.uid, name: byNameOf(caller), actor: request.auth },
    tz: model.resolveTimeZone(sub.timezone, sub.settings?.timezone),
    sub,
  };
}

async function canDo(request, action) {
  try {
    await guard.requirePermission(request, request.data?.accountId, "marketing", action);
    return true;
  } catch {
    return false;
  }
}

function networkCards(statuses) {
  return model.NETWORKS.map((n) => ({
    id: n,
    label: model.RULES[n].label,
    short_label: model.RULES[n].short_label || model.RULES[n].label,
    account_label: model.RULES[n].account_label,
    connect: n === "bluesky" ? "app_password" : "oauth",
    major: model.MAJOR.includes(n),
    configured: statuses[n].configured,
    reason: statuses[n].reason,
  }));
}

const audit = (who, action, summary, extra = {}) => writeAudit({ agencyId: who.agencyId, subAccountId: who.subAccountId, actor: who.actor, action, summary, ...extra });

async function afterConnect(who, result) {
  for (const a of result.connected || []) {
    await audit(who, "social.account_connected", `Connected ${model.RULES[a.network]?.label || a.network} account "${a.name}"${who.inviteId ? " through an invite link" : ""}`, { targetType: "social_account", targetId: a.id, metadata: { network: a.network, invite_id: who.inviteId || null } });
  }
}

const OPS = {
  async status(request) {
    const { who, tz } = await context(request, "view");
    const statuses = await config.networkStatuses(model.NETWORKS);
    return {
      networks: networkCards(statuses),
      accounts: await connections.listAccounts(who.subAccountId),
      timezone: tz,
      ai: ai.available(),
      can_edit: await canDo(request, "edit"),
      can_create: await canDo(request, "create"),
      can_delete: await canDo(request, "delete"),
      csv_max_rows: model.CSV_MAX_ROWS,
    };
  },
  async connect_url(request) {
    const { who } = await context(request, "edit");
    return { url: await connections.connectUrl(String(request.data?.network || ""), who, { origin: originOf(request) }) };
  },
  async pending_targets(request) {
    const { who } = await context(request, "edit");
    return connections.pendingTargets(request.data?.nonce, who);
  },
  async select_targets(request) {
    const { who } = await context(request, "edit");
    const result = await connections.selectTargets(request.data?.nonce, request.data?.ids, who);
    await afterConnect(who, result);
    return result;
  },
  async connect_bluesky(request) {
    const { who } = await context(request, "edit");
    await enforceRateLimit("social_bluesky", who.subAccountId, 10);
    const result = await connections.connectBluesky(request.data?.handle, request.data?.appPassword, who);
    await afterConnect(who, result);
    return result;
  },
  async disconnect(request) {
    const { who } = await context(request, "edit");
    const r = await connections.disconnect(request.data?.socialAccountId, who);
    await audit(who, "social.account_disconnected", `Disconnected ${model.RULES[r.network]?.label || r.network} account "${r.name}"`, { targetType: "social_account", targetId: r.id, metadata: { network: r.network } });
    return r;
  },
  async save_post(request) {
    const { who, tz } = await context(request, request.data?.id ? "edit" : "create");
    const saved = await posts.savePost(who, request.data || {}, { tz });
    if (request.data?.mode === "now") {
      try {
        const r = await publisher.processPost(saved.id);
        if (r.claimed) saved.status = r.status;
      } catch (err) {
        console.error("[social] post now failed, the sweep will pick it up:", err?.message || err);
      }
    }
    return saved;
  },
  async delete_post(request) {
    const { who } = await context(request, "delete");
    return posts.deletePost(who, request.data?.id);
  },
  async retry_post(request) {
    const { who } = await context(request, "edit");
    const r = await posts.retryPost(who, request.data?.id, request.data?.accountIds);
    try {
      const p = await publisher.processPost(r.id);
      if (p.claimed) r.status = p.status;
    } catch (err) {
      console.error("[social] retry failed, the sweep will pick it up:", err?.message || err);
    }
    return r;
  },
  async bulk_import(request) {
    const { who, tz } = await context(request, "create");
    await enforceRateLimit("social_csv", who.subAccountId, 10);
    const d = request.data || {};
    const r = await posts.bulkImport(who, { table: d.table, accountIds: d.accountIds, mode: d.mode, importValid: d.importValid === true, defaults: d.defaults || {} }, { tz });
    if (r.created) await audit(who, "social.csv_import", `Scheduled ${r.created} social post${r.created === 1 ? "" : "s"} from a CSV file`, { metadata: { created: r.created, errors: r.errors.length } });
    return r;
  },
  async save_category(request) {
    const { who, tz } = await context(request, "edit");
    return features.saveCategory(who, request.data?.category || {}, { tz });
  },
  async delete_category(request) {
    const { who } = await context(request, "delete");
    return features.deleteCategory(who, request.data?.id);
  },
  async save_feed(request) {
    const { who, tz } = await context(request, "edit");
    return features.saveFeed(who, request.data?.feed || {}, { tz });
  },
  async delete_feed(request) {
    const { who } = await context(request, "delete");
    return features.deleteFeed(who, request.data?.id);
  },
  async poll_feed(request) {
    const { who } = await context(request, "edit");
    await enforceRateLimit("social_feed", who.subAccountId, 6);
    const feed = await features.loadOwnFeed(who.subAccountId, request.data?.id);
    return features.pollFeed(feed);
  },
  async create_invite(request) {
    const { who } = await context(request, "edit");
    await enforceRateLimit("social_invite_create", who.subAccountId, 10);
    return invite.createInvite(who, request.data || {}, { origin: originOf(request) });
  },
  async list_invites(request) {
    const { who } = await context(request, "edit");
    return { invites: await invite.listInvites(who.subAccountId) };
  },
  async revoke_invite(request) {
    const { who } = await context(request, "edit");
    return invite.revokeInvite(who, request.data?.id);
  },
  async ai_caption(request) {
    const { who } = await context(request, "create");
    return ai.caption(who, request.data || {});
  },
  async app_status(request) {
    await guard.requirePlatformAdmin(request);
    const { social, meta } = await config.loadAll({ fresh: true });
    return { ...config.adminView(social, meta), redirect_uri: connections.redirectUri() };
  },
  async save_app(request) {
    const caller = await guard.requirePlatformAdmin(request);
    try {
      const view = await config.saveAppConfig(request.data || {}, caller.uid);
      await writeAudit({ agencyId: "platform", actor: request.auth, action: "platform.social_app_saved", summary: `Saved the Social Planner ${String(request.data?.app || "")} app settings` });
      return { ...view, redirect_uri: connections.redirectUri() };
    } catch (err) {
      throw new HttpsError("invalid-argument", err.message);
    }
  },
};

const socialPlanner = onCall({ secrets: SECRETS, timeoutSeconds: 300, memory: "1GiB" }, async (request) => {
  const op = String(request.data?.op || "");
  const fn = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
  if (!fn) throw new HttpsError("invalid-argument", "Unknown Social Planner operation.");
  try {
    return await fn(request);
  } catch (err) {
    throw toHttps(err);
  }
});

// ---- the client's invite link ----------------------------------------------------------------------

const INVITE_OPS = {
  async info(inv) {
    const sub = await guard.loadSubAccount(inv.sub_account_id);
    const statuses = await config.networkStatuses(model.NETWORKS);
    return {
      business_name: sub?.name || sub?.business_name || "your business",
      expires_ms: inv.expires_ms,
      networks: networkCards(statuses).filter((n) => n.configured),
      accounts: await connections.listAccounts(inv.sub_account_id),
    };
  },
  async connect_url(inv, data, request, token) {
    return { url: await connections.connectUrl(String(data?.network || ""), invite.inviteWho(inv), { origin: originOf(request), inviteToken: token }) };
  },
  async pending_targets(inv, data) {
    return connections.pendingTargets(data?.nonce, invite.inviteWho(inv));
  },
  async select_targets(inv, data) {
    const who = invite.inviteWho(inv);
    const result = await connections.selectTargets(data?.nonce, data?.ids, who);
    await afterConnect(who, result);
    await invite.recordUse(inv, { connected: result.connected.length });
    return result;
  },
  async connect_bluesky(inv, data) {
    const who = invite.inviteWho(inv);
    const result = await connections.connectBluesky(data?.handle, data?.appPassword, who);
    await afterConnect(who, result);
    await invite.recordUse(inv, { connected: result.connected.length });
    return result;
  },
  async disconnect(inv, data) {
    const who = invite.inviteWho(inv);
    const r = await connections.disconnect(data?.socialAccountId, who);
    await invite.auditInvite(inv, "social.account_disconnected", `Disconnected ${model.RULES[r.network]?.label || r.network} account "${r.name}" through an invite link`, { network: r.network });
    await invite.recordUse(inv);
    return r;
  },
};

const socialInvite = onCall({ secrets: SECRETS, timeoutSeconds: 120 }, async (request) => {
  const op = String(request.data?.op || "");
  const fn = Object.prototype.hasOwnProperty.call(INVITE_OPS, op) ? INVITE_OPS[op] : null;
  if (!fn) throw new HttpsError("invalid-argument", "Unknown operation.");
  try {
    const token = String(request.data?.token || "");
    const inv = await invite.resolveInvite(token);
    await enforceRateLimit("social_invite", inv.id.slice(0, 32), 30);
    return await fn(inv, request.data || {}, request, token);
  } catch (err) {
    throw toHttps(err);
  }
});

const socialOAuthCallback = onRequest({ secrets: SECRETS, timeoutSeconds: 120, memory: "512MiB" }, (req, res) => connections.handleCallback(req, res));

const socialPublishSweep = onSchedule({ schedule: "every 1 minutes", timeZone: "Asia/Kolkata", secrets: SECRETS, timeoutSeconds: 540, memory: "1GiB" }, async () => {
  const now = Date.now();
  try {
    await features.runRecurring({ now });
  } catch (err) {
    console.error("[social] recurring sweep failed:", err?.message || err);
  }
  try {
    await features.runEvergreen({ now });
  } catch (err) {
    console.error("[social] evergreen sweep failed:", err?.message || err);
  }
  await publisher.publishDue({ now: Date.now() });
});

const socialFeedSweep = onSchedule({ schedule: "every 15 minutes", timeZone: "Asia/Kolkata", secrets: SECRETS, timeoutSeconds: 300 }, async () => {
  await features.runFeeds({ now: Date.now() });
});

// Top-level exports: scripts/lib/deploy-plan.cjs (deploy --only-changed) finds a function's module by these.
module.exports = {
  socialPlanner,
  socialInvite,
  socialOAuthCallback,
  socialPublishSweep,
  socialFeedSweep,
  OPS,
  INVITE_OPS,
  toHttps,
  collections: C,
  db,
};
