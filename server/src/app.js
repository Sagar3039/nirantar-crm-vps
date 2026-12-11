/**
 * The HTTP API (Fastify). buildApp({ pool, identity, hub, config }) -> fastify instance (not listening).
 *   identity: { verifyToken(idToken), loadAccess(uid, accountId) }   src/auth/firebase.js (Google public keys + PostgreSQL tenancy)
 *   hub:      src/events/hub.js (live updates)
 * Routes: see docs/vps/DESIGN.md "API surface". Every /v1 route needs `Authorization: Bearer <Firebase ID token>`,
 * except the SSE stream, which takes a short-lived signed ticket (EventSource cannot send headers).
 */
import Fastify from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { authorize, checkAccountAccess, checkActiveUser, isAdminOf, seesOnlyAssigned } from "./auth/permissions.js";
import { withTx, RLS_ACCOUNT } from "./db/tx.js";
import { InputError, parseContactInput, parseCompanyInput, contactDoc, companyDoc } from "./lib/contactModel.js";
import { isId, newId } from "./lib/ids.js";
import * as contacts from "./repo/contacts.js";
import { createContactCountCache } from "./repo/contactCountCache.js";
import { createOrMatchContact } from "./repo/contactMatch.js";
import { assertContactRoom } from "./billing/contactLimit.js";
import { MATCH_MESSAGES, groupDuplicates } from "./lib/contactMatch.js";
import * as companies from "./repo/companies.js";
import { parseConditions, resolveFilters, specFilters } from "./repo/contactQuery.js";
import { tenancyRoutes } from "./routes/tenancy.js";
import { workflowRoutes, workflowHookRoutes } from "./workflows/routes.js";
import * as jobs from "./repo/jobs.js";
import { ROW_STATUS, importObject, readRowResults, saveRowResults } from "./jobs/importResults.js";
import { mergeContacts } from "./repo/merge.js";
import { SET_FIELDS } from "./jobs/handlers.js";
import { cleanTags, tagKey } from "./lib/tags.js";
import { cleanRow } from "./lib/importModel.js";
import { createConversationsContext } from "./conversations/context.js";
import { conversationsRoutes } from "./conversations/routes.js";
import { inboxRoutes } from "./conversations/inbox.js";
import { teamChatRoutes } from "./conversations/teamChat.js";
import { dashboardRoutes } from "./dashboards/routes.js";
import { powerDialerRoutes } from "./conversations/powerDialer.js";
import { groupSmsRoutes } from "./conversations/groupSms.js";
import { registerMessagingApi, registerMessagingPublic } from "./conversations/messagingRegister.js";
import { webhookRoutes } from "./conversations/webhooks.js";
import { phoneWebhookRoutes } from "./phone/voiceWebhooks.js";
import { callTrackingPublic, callTrackingRoutes } from "./phone/callTracking.js";
import { phoneRoutes } from "./phone/routes.js";
import { agencyPhoneRoutes } from "./phone/agencyRoutes.js";
import { createWorkflowSmsService } from "./conversations/workflowSms.js";
import { workflowServices } from "./workflows/services.js";
import { activityDoc } from "./conversations/model.js";
import { opportunityRoutes } from "./routes/opportunities.js";
import { apiKeyRoutes } from "./routes/apiKeys.js";
import { registerIntake, PUBLIC_CORS_PATHS } from "./routes/intake.js";
import { createCalendars, calendarRoutes, calendarPublicRoutes } from "./calendars/index.js";
import { createMarketingContext, marketingApiRoutes, marketingPublicRoutes, registerWorkflowEmail } from "./email/register.js";
import { registerBillingApi, registerBillingPublic } from "./billing/register.js";
import { sitesRoutes } from "./sites/routes.js";
import { sitesPublicRoutes } from "./sites/public.js";
import { membershipsRoutes, membershipsPublicRoutes } from "./memberships/routes.js";
import { createFilesUrlResolver, registerFileUrlResolver } from "./lib/fileUrls.js";
import * as filesStore from "./files/store.js";
import { sitesConfig } from "./sites/config.js";
import { sessionGuardFor } from "./auth/sessions.js";
import { registerAdminApi, registerAdminPublic, adminProfileLinker } from "./admin/register.js";
import { registerPlatformEventsApi, registerPlatformEventsPublic } from "./platformEvents/routes.js";
import { registerAppsApi, registerAppsPublic } from "./apps/register.js";
import { genReqId, installHttpSecurity, logSerializers } from "./lib/httpSecurity.js";
import { createBackendConfig } from "./ops/status.js";
import { opsAdminRoutes, opsPublicRoutes } from "./ops/routes.js";
import { cspAdminRoutes, cspPublicRoutes } from "./ops/csp.js";
import { recordRoutes, recordDoc } from "./records/routes.js";
import { supportRoutes } from "./support/index.js";
import { supportPublicRoutes } from "./support/deskApi.js";
import { kbPublicRoutes } from "./support/kbApi.js";
import { opportunityHistoryRoutes } from "./records/opportunityHistory.js";
import { activityRoutes } from "./records/activities.js";
import { taskRoutes } from "./records/tasks.js";
import { assigneeRoutes } from "./records/assignees.js";
import { quickNoteRoutes } from "./records/quickNotes.js";
import { conversationStatsRoutes } from "./records/conversationStats.js";
import { conversationEmailRoutes } from "./records/conversationEmail.js";
import { createPushService, pushRoutes } from "./push/index.js";
import { platformHealthRoutes } from "./ops/platformHealth.js";
import { countdownTimerPublicRoutes } from "./records/countdownTimer.js";
import { clientHealthRoutes } from "./ops/clientHealth.js";
import { createHttpStats, registerHttpStats } from "./ops/httpStats.js";
import { errorTracker } from "./ops/errorTracking.js";
import { storageUsageRoutes } from "./files/usage.js";
import { marketingExtrasRoutes } from "./records/marketingExtras.js";
import { contactExtraRoutes } from "./records/contactExtras.js";
import { contactParityRoutes } from "./records/contactParity.js";
import { contactConsentRoutes } from "./records/contactConsent.js";
import { smsHygieneRoutes } from "./conversations/smsHygiene.js";
import { contactCustomFields, exportHeader } from "./jobs/contactParityHandlers.js";
import { TAG_FIELDS, MAX_DISTINCT_TAGS, cleanTagFieldParams, previewTagsFromField, tagFieldTitle } from "./jobs/tagFieldHandlers.js";
import { automationDoc } from "./workflows/model.js";
import { scoringRoutes } from "./scoring/index.js";
import { leadAdsApiRoutes } from "./leadAds/api.js";
import { hubspotRoutes } from "./hubspot/routes.js";
import { errorKey } from "./lib/errorKeys.js";

export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const MAX_IDS = 10000;
/** A bulk action may name this many contacts (select all of a large sub-account); its routes take a bigger body. */
const MAX_JOB_IDS = 100000;
const JOB_BODY_LIMIT = 4 * 1024 * 1024;
const IMPORT_MODES = ["create", "create_update", "update", "create_all"];
const TICKET_TTL_S = 60;

/** An activities row as the contact page reads it (the Activity document + body / created_by as before). */
/** Audit actions shown on a contact's Activity timeline (QA bug B8). */
const CONTACT_TIMELINE_ACTIONS = ["contact.created", "contact.imported", "contact.tag_added", "contact.tag_removed"];
const TIMELINE_TITLES = { "contact.created": "Contact created", "contact.imported": "Contact imported" };
/** An audit_entries row as a read-only timeline item (type "contact"); its id never collides with an activity id. */
export function auditTimelineItem(r) {
  const at = r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || "");
  const tags = Array.isArray(r.metadata?.tags) ? r.metadata.tags : [];
  const isTag = r.action === "contact.tag_added" || r.action === "contact.tag_removed";
  return {
    id: `audit_${r.id}`, type: "contact", read_only: true, audit_action: r.action,
    title: TIMELINE_TITLES[r.action] || (isTag ? `${r.action === "contact.tag_added" ? "Tag added" : "Tag removed"}: ${tags.join(", ")}` : r.summary || ""),
    description: "", owner_name: r.actor?.name || r.actor?.email || "", created_date: at,
  };
}
const noteOut = (r) => ({ ...activityDoc(r), body: r.body, created_by: r.sender_id ?? r.data?.created_by ?? null });

const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);
const flag = (v) => v === "1" || v === "true" || v === true;

function idList(v, what = "ids", max = MAX_IDS) {
  if (!Array.isArray(v) || !v.length) throw new InputError(`${what} must be a non-empty list.`);
  if (v.length > max) throw new InputError(`At most ${max.toLocaleString("en-US")} ${what} per request.`);
  const out = [...new Set(v.map(String))];
  if (!out.every(isId)) throw new InputError(`${what} contains an invalid id.`);
  return out;
}

/** Query string -> repo filters (the same names the browser adapter sends, see src/lib/contactsApi.js). */
export function filtersFromQuery(q = {}) {
  return {
    q: q.q ? String(q.q).slice(0, 200) : "",
    status: q.status || null,
    source: q.source || null,
    tags: arr(q.tag),
    tagsAll: arr(q.tags_all),
    assignedTo: q.assigned_to || null,
    companyId: q.company_id || null,
    importList: q.import_list || null,
    hasEmail: flag(q.has_email),
    hasPhone: flag(q.has_phone),
    createdAfter: q.created_after || null,
    createdBefore: q.created_before || null,
    deleteActionId: q.bulk_action_id || null,
    conditions: parseConditions(q.conditions),
    listConditions: parseConditions(q.list_conditions),
  };
}

function bodyFilters(f = {}) {
  if (!f || typeof f !== "object") throw new InputError("filters must be an object.");
  return filtersFromQuery(f);
}

export function signTicket(secret, { uid, accountId, exp }) {
  const payload = Buffer.from(JSON.stringify({ uid, accountId, exp })).toString("base64url");
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

export function readTicket(secret, ticket, now = Date.now()) {
  const [payload, sig] = String(ticket || "").split(".");
  if (!payload || !sig) return null;
  const want = createHmac("sha256", secret).update(payload).digest();
  let got;
  try { got = Buffer.from(sig, "base64url"); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return t.exp * 1000 > now ? t : null;
  } catch {
    return null;
  }
}

export function buildApp({ pool, identity, hub, config, leadAdsGraph = null }) {
  // Exact contact totals: 30 s per (sub-account, filters), a miss after any write in the sub-account (src/repo/contactCountCache.js).
  const contactCounts = createContactCountCache({ ttlMs: config.contactCountCacheMs ?? Number(process.env.CONTACT_COUNT_CACHE_MS ?? 30_000) });
  // JSON logs (pino) with the request id of Caddy's X-Request-Id on every line; secrets in URLs redacted (lib/httpSecurity.js).
  const app = Fastify({
    logger: config.logger ?? { level: config.logLevel || "info", redact: ["req.headers.authorization", "req.headers.cookie"], serializers: logSerializers },
    genReqId,
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: true,
  });
  installHttpSecurity(app, { publicLimitPerMinute: config.publicIpLimitPerMinute ?? 300 });
  const origins = new Set(config.corsOrigins || []);
  // Every registered route (method + url), for the route-authorization test (server/test/routes-authz.test.js).
  const routeList = [];
  app.addHook("onRoute", (r) => { for (const m of [].concat(r.method)) if (m !== "HEAD") routeList.push({ method: m, url: r.url }); });
  app.decorate("routeList", routeList);

  // CORS for the Vite app's origins only.
  // Requests per day and status class for the 7-day error rate (src/ops/httpStats.js, ops_http_daily); config.httpStats
  // false turns it off, an object replaces it (tests).
  if (config.httpStats !== false) registerHttpStats(app, config.httpStats || createHttpStats({ pool, log: (m) => app.log.warn(m) }));

  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origins.has(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-headers", "authorization, content-type, if-match, last-event-id");
      reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
      reply.header("access-control-max-age", "600");
    } else if (PUBLIC_CORS_PATHS.test(req.url)) {
      reply.header("access-control-allow-origin", "*");
      reply.header("access-control-allow-headers", "authorization, content-type, x-sub-account-id");
      reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
      reply.header("access-control-max-age", "600");
    }
    if (req.method === "OPTIONS") return reply.code(204).send();
  });

  // `key` (+ `params`): a stable id of the message the web app translates (server/src/lib/errorKeys.js); `message` stays English.
  const errorBody = (code, message, extra = {}) => {
    const k = errorKey(message);
    return { error: { code, message, ...(k ? { key: k.key, ...(k.params ? { params: k.params } : {}) } : {}), ...extra } };
  };
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError || err instanceof InputError) return reply.code(err.statusCode).send(errorBody(err.code, err.message, err.details != null ? { details: err.details } : {}));
    if (err.validation) return reply.code(400).send(errorBody("invalid-argument", err.message));
    if (err.code === "23503") return reply.code(400).send(errorBody("invalid-argument", "That company is not in this sub-account."));
    if (err.code === "23505") return reply.code(409).send(errorBody("already-exists", "That record already exists."));
    if (err.code === "22P02" || err.code === "22007" || err.code === "22008") return reply.code(400).send(errorBody("invalid-argument", "A value has the wrong format."));
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send(errorBody("bad-request", err.message));
    req.log.error(err);
    req.serverError = err.message;
    // GlitchTip (src/ops/errorTracking.js; a no-op without SENTRY_DSN). The route pattern, never the query string.
    (config.errorTracker || errorTracker()).captureException(err, { request: { method: req.method, url: req.routeOptions?.url || req.url }, tags: { route: req.routeOptions?.url } });
    return reply.code(500).send(errorBody("internal", "Something went wrong on the server."));
  });

  /* ---- auth ---------------------------------------------------------------------------------------------------- */

  const sessionGuard = sessionGuardFor(pool, { ttlMs: config.sessionGuardTtlMs ?? 30000 });
  async function authenticate(req) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
    if (!m) throw new HttpError(401, "unauthenticated", "You must be signed in.");
    try {
      req.token = await identity.verifyToken(m[1]);
    } catch {
      throw new HttpError(401, "unauthenticated", "Your sign-in has expired. Sign in again.");
    }
    req.uid = req.token.uid;
    // Sessions revoked on the VPS (sign out everywhere, suspension, deleted login): src/auth/sessions.js
    const revoked = await sessionGuard.check(req.token);
    if (revoked) throw new HttpError(revoked.status, revoked.code, revoked.message);
  }

  /** Loads the caller's profile + the sub-account and checks `need` exactly like the Firebase version. -> ctx */
  async function guard(req, accountId, need, uid = req.uid, token = req.token) {
    if (!isId(accountId)) throw new HttpError(400, "invalid-argument", "accountId is required.");
    const { profile, subAccount, locks, maintenance } = await identity.loadAccess(uid, accountId);
    const ctx = { uid, token, profile, accountId, subAccount, locks, maintenance };
    const r = authorize(ctx, need);
    if (!r.ok) throw new HttpError(r.status, r.code, r.message);
    if (need.admin && !isAdminOf(profile, uid, accountId, subAccount)) throw new HttpError(403, "permission-denied", "This action requires a sub-account admin.");
    ctx.onlyAssignedUid = config.restrictAssignedContacts && seesOnlyAssigned(ctx) ? uid : null;
    ctx.actor = { type: "user", id: uid, name: profile?.full_name || profile?.name || token?.email || null, source: "web", [RLS_ACCOUNT]: accountId }; // RLS: src/db/tx.js
    return ctx;
  }

  const VIEW = { module: "contacts", action: "view" };
  /** bulkActionModel.RUNNING_STATUSES (src/lib): a browser-run BulkAction record still going. */
  const BULK_RUNNING = ["queued", "preparing", "scheduled", "in_progress", "paused"];
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const expected = (req) => (req.headers["if-match"] ? Number(String(req.headers["if-match"]).replace(/\W/g, "")) : null);

  /* ---- health / metrics (no auth; Caddy keeps /metrics internal) ------------------------------------------------ */

  app.get("/healthz", async () => {
    await pool.query("SELECT 1");
    return { ok: true };
  });

  app.get("/metrics", async (req, reply) => {
    if (config.metricsToken && req.headers.authorization !== `Bearer ${config.metricsToken}`) throw new HttpError(401, "unauthenticated", "metrics token required");
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE processed_at IS NULL)::int AS pending,
              count(*) FILTER (WHERE processed_at IS NOT NULL AND last_error IS NOT NULL)::int AS dead,
              coalesce(extract(epoch FROM now() - min(created_at) FILTER (WHERE processed_at IS NULL)), 0)::float AS oldest_s
         FROM outbox`,
    );
    const h = hub?.stats?.() || { streams: 0, accounts: 0, listening: false };
    reply.type("text/plain; version=0.0.4");
    return [
      `crm_outbox_pending ${rows[0].pending}`,
      `crm_outbox_dead ${rows[0].dead}`,
      `crm_outbox_oldest_pending_seconds ${rows[0].oldest_s}`,
      `crm_sse_streams ${h.streams}`,
      `crm_sse_listening ${h.listening ? 1 : 0}`,
      `crm_pg_pool_total ${pool.totalCount ?? 0}`,
      `crm_pg_pool_waiting ${pool.waitingCount ?? 0}`,
      "",
    ].join("\n");
  });

  // Runtime backend switch (which sub-accounts run on PostgreSQL / are frozen for a cutover): src/ops/status.js.
  const backendConfig = config.backendConfig || createBackendConfig(pool);
  opsPublicRoutes(app, { backendConfig });
  cspPublicRoutes(app, { pool, log: (m) => app.log.warn(m) });
  workflowHookRoutes(app, { pool }); // public inbound workflow webhooks (secret in the URL)
  /* ---- public Twilio webhooks (signature-checked, no sign-in): src/conversations/webhooks.js ------------------- */
  const conversationsCx = createConversationsContext({ pool, config });
  webhookRoutes(app, { cx: conversationsCx, identity, log: (m) => app.log.warn(m) });
  callTrackingPublic(app, { pool, publicBase: conversationsCx.publicBase }); // website snippet of call tracking
  phoneWebhookRoutes(app, { cx: conversationsCx, log: (m) => app.log.warn(m) }); // call routing: ring steps, phone menu, whisper
  const calendars = createCalendars({ pool, config, log: (m) => app.log.warn(m) });
  calendarPublicRoutes(app, { calendars }); // booking pages + /appointment/:token links (src/calendars/routes.js)
  /* ---- files, media, email (src/files, src/email): public file links, tracking, unsubscribe, SES events ---------- */
  const marketingCx = createMarketingContext({ pool, config });
  if (!config.workflowServices) registerWorkflowEmail(pool, marketingCx);
  registerFileUrlResolver(createFilesUrlResolver(marketingCx.files, filesStore, { origin: (config.sites || sitesConfig()).origin })); // member portal file links
  marketingPublicRoutes(app, { pool, identity, guard, HttpError, cx: marketingCx });
  registerBillingPublic(app, { pool, config, HttpError }); // public pay page + Razorpay webhook (src/billing/register.js)
  registerAdminPublic(app, { pool, config, HttpError, identity }); // invite preview + platform status (src/admin/register.js)
  registerPlatformEventsPublic(app, { pool, config }); // maintenance notices, platform unsubscribe, open pixel (src/platformEvents)
  registerAppsPublic(app, { pool, config }); // documents signing page, ... (src/apps/register.js, docs/vps/APPS.md)
  registerMessagingPublic(app, { pool, cx: conversationsCx, config }); // recording audio links, MSG91 reports, trigger links
  countdownTimerPublicRoutes(app, { pool, log: (m) => app.log.warn(m) }); // countdown timer embed (src/records/countdownTimer.js)
  supportPublicRoutes(app, { pool, config }); // support desk: public web form + satisfaction survey (src/support/deskApi.js)
  kbPublicRoutes(app, { pool, config }); // help center: articles, search, votes, the assistant, sitemap (src/support/kbApi.js)
  clientHealthRoutes(app, { pool, log: (m) => app.log.warn(m), tracker: config.errorTracker || errorTracker() }); // /status page check + browser error reports (src/ops/clientHealth.js)

  /* ---- authenticated API ---------------------------------------------------------------------------------------- */

  app.register(async (api) => {
    api.addHook("onRequest", async (req) => {
      if (req.method === "OPTIONS") return;
      if (/^\/v1\/accounts\/[^/]+\/stream(\?|$)/.test(req.url)) return; // ticket instead
      await authenticate(req);
    });
    // Defence in depth: every /v1/accounts/:accountId/... route first checks that the caller is an active member of that
    // sub-account, before the route reads its input (a stranger learns nothing from validation messages). The route's
    // own guard() then checks the module permission. GET /v1/accounts/:accountId keeps its wider read rule
    // (canReadSubAccount: verified owner e-mail). Cached by identity.loadAccess (30 s).
    api.addHook("preHandler", async (req) => {
      const accountId = req.params?.accountId;
      const route = req.routeOptions?.url || "";
      // GET /v1/accounts/:accountId keeps its wider read rule; /v1/portal/* is the member portal (members, not staff).
      if (!req.uid || accountId === undefined || route === "/v1/accounts/:accountId" || route.startsWith("/v1/portal/")) return;
      const { profile, subAccount } = await identity.loadAccess(req.uid, String(accountId));
      for (const r of [checkActiveUser(req.token, profile), checkAccountAccess({ uid: req.uid, profile, accountId: String(accountId), subAccount })]) {
        if (!r.ok) throw new HttpError(r.status, r.code, r.message);
      }
      // Cutover write freeze (docs/vps/CUTOVER.md): reads keep working, changes wait until the move is finished.
      if (req.method !== "GET" && req.method !== "HEAD" && (await backendConfig.isFrozen(accountId))) {
        throw new HttpError(423, "locked", "This sub-account is being moved to the new servers; changes are paused for a few minutes.");
      }
    });

    /* operations: GET /v1/admin/status (platform admins; src/ops/routes.js) */
    opsAdminRoutes(api, { pool, identity, HttpError, hub, backendConfig, errorLog: app.errorLog });
    cspAdminRoutes(api, { pool, identity, HttpError });

    /* tenancy reads: /me, /agencies/:id, /accounts/:id (src/routes/tenancy.js) */
    tenancyRoutes(api, { pool, HttpError, linkProfile: adminProfileLinker(pool, config, identity) });
    // Workflow steps text through the conversations send path (sender rules, idempotency keys); tests pass fakes.
    workflowRoutes(api, { pool, guard, HttpError, services: config.workflowServices || workflowServices({ sms: createWorkflowSmsService(conversationsCx) }), publicApiUrl: config.publicApiUrl });

    /* conversations, SMS, voice (src/conversations/routes.js) */
    conversationsRoutes(api, { pool, HttpError, guard, cx: conversationsCx });
    inboxRoutes(api, { pool, HttpError, guard }); // SLA, saved inbox views, response analytics, thread activities
    teamChatRoutes(api, { pool, HttpError, guard, files: conversationsCx.files }); // Team Chat: teammates message each other
    dashboardRoutes(api, { pool, HttpError, guard }); // custom dashboards: saved widgets and their numbers (src/dashboards)
    powerDialerRoutes(api, { pool, HttpError, guard, ...(config.dialerNow ? { now: config.dialerNow } : {}) }); // Power dialer: call a list of contacts one after another
    groupSmsRoutes(api, { pool, HttpError, guard, cx: conversationsCx }); // group texts with customers (off by default)
    // recordings page, SMS provider, bulk SMS / WhatsApp, trigger links, text recovery, email identities
    registerMessagingApi(api, { pool, HttpError, guard, cx: conversationsCx, email: marketingCx.email, config });
    callTrackingRoutes(api, { pool, HttpError, guard, publicBase: conversationsCx.publicBase });
    phoneRoutes(api, { pool, HttpError, guard, cx: conversationsCx }); // Phone System: Twilio connection, numbers, call handling
    agencyPhoneRoutes(api, { pool, HttpError, cx: conversationsCx }); // agency default Twilio + listTwilioStatuses (src/phone/agencyRoutes.js)
    quickNoteRoutes(api, { pool, HttpError }); // the caller's own Quick Notes (src/records/quickNotes.js)
    opportunityRoutes(api, { pool, guard, HttpError });
    apiKeyRoutes(api, { pool, identity, HttpError });
    calendarRoutes(api, { calendars, guard, HttpError });
    marketingApiRoutes(api, { pool, guard, HttpError, cx: marketingCx });
    registerBillingApi(api, { pool, guard, HttpError, identity, config }); // platform billing + sub-account payments
    sitesRoutes(api, { pool, guard, HttpError, ...(config.sites ? { config: config.sites } : {}), ...(config.dnsResolver ? { resolver: config.dnsResolver } : {}) });
    membershipsRoutes(api, { pool, guard, HttpError, ...(config.sites ? { config: config.sites } : {}), ...(config.membershipEmail !== undefined ? { email: config.membershipEmail } : {}) });
    registerAdminApi(api, { pool, HttpError, identity, config, backendConfig }); // tenancy writes, audit log, bell, reports (src/admin)
    registerPlatformEventsApi(api, { pool, HttpError, config }); // system workflows, broadcasts, delivery log, pop-ups / highlights (src/platformEvents)
    supportRoutes(api, { pool, HttpError, config }); // customer support + suggestions board callables (src/support)
    registerAppsApi(api, { pool, guard, HttpError, config }); // documents & contracts, ... (src/apps/register.js)
    conversationStatsRoutes(api, { pool, guard }); // Conversations analytics totals + message info extras (src/records/conversationStats.js)
    conversationEmailRoutes(api, { pool, guard, HttpError, email: marketingCx.email, files: marketingCx.files, mailbox: marketingCx.mailboxMail, inbound: marketingCx.inbound }); // composer e-mail (workspace sender or the person's Gmail / Outlook) + settings test e-mail
    pushRoutes(api, { pool, HttpError, service: createPushService({ pool, env: { ...process.env, ...(config.pushEnv || {}) }, fetchImpl: config.pushFetch || fetch, log: (m) => app.log.warn(m) }) }); // browser push (Web Push / VAPID: src/push)
    platformHealthRoutes(api, { pool, HttpError, transport: marketingCx.transport || null, env: { ...process.env, ...(config.healthEnv || {}) } }); // platformHealth + agencyAffiliate (src/ops/platformHealth.js)
    storageUsageRoutes(api, { pool, guard, HttpError }); // storage usage numbers (src/files/usage.js)
    marketingExtrasRoutes(api, { pool, guard, HttpError }); // affiliates: referral counts (src/records/marketingExtras.js)
    activityRoutes(api, { pool, guard, HttpError }); // tasks / notes / timeline entries the browser writes (src/records/activities.js)
    assigneeRoutes(api, { pool, guard }); // who can own / follow records (crmListAssignees on the VPS)
    taskRoutes(api, { pool, guard, HttpError }); // the Tasks tab: server filters / paging, bulk complete / delete (src/records/tasks.js)
    contactExtraRoutes(api, { pool, guard, HttpError }); // contact Payments tab, activity feed, contact lookup by keys (src/records/contactExtras.js)
    contactParityRoutes(api, { pool, guard, HttpError, filtersFromQuery }); // neighbours, email verification, contact audit log, export download (src/records/contactParity.js)
    contactConsentRoutes(api, { pool, guard, HttpError }); // SMS / WhatsApp consent history (STOP / START) on the contact (src/records/contactConsent.js)
    smsHygieneRoutes(api, { pool, guard, HttpError, withTx }); // SMS list hygiene settings, auto-DND undo (src/conversations/smsHygiene.js)
    opportunityHistoryRoutes(api, { pool, guard, HttpError }); // Forecast tab stage history (src/records/opportunityHistory.js)
    scoringRoutes(api, { pool, guard, HttpError }); // "Recompute scores" job (src/scoring/index.js)
    leadAdsApiRoutes(api, { pool, guard, HttpError, config }); // leadAds callable: lead form settings / mapping, import, retry (src/leadAds/api.js)
    hubspotRoutes(api, { pool, guard, HttpError, config }); // Import from HubSpot: connect, overview, start (src/hubspot)
    recordRoutes(api, { pool, guard, HttpError }); // smart lists, SMS templates, snippets, workflow folders, tasks, ... (src/records)

    /* contacts */
    /** Filters of a request body (bulk actions): the GET names + conditions, list_id (a saved smart list), tz. */
    const resolvedBodyFilters = (ctx, f) => resolveFilters(pool, ctx.accountId, bodyFilters(f), { listId: f?.list_id || null, tz: f?.tz });
    api.get("/accounts/:accountId/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const r = await contacts.listContacts(pool, ctx.accountId, {
        filters: await resolveFilters(pool, ctx.accountId, filtersFromQuery(q), { listId: q.list_id || null, tz: q.tz }),
        sort: q.sort || "created_date",
        direction: q.direction || "desc",
        limit: q.limit,
        cursor: q.cursor || null,
        withTotal: flag(q.total), counter: contactCounts.count,
        onlyAssignedUid: ctx.onlyAssignedUid,
      });
      return { contacts: r.rows.map(contactDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.get("/accounts/:accountId/contacts/count", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const f = await resolveFilters(pool, ctx.accountId, filtersFromQuery(q), { listId: q.list_id || null, tz: q.tz });
      return { total: await contactCounts.count(pool, ctx.accountId, f, { onlyAssignedUid: ctx.onlyAssignedUid }) };
    });

    /**
     * The list with filters too large for a query string: body { filters (the GET names + conditions, list_id, tz),
     * sort, direction, limit, cursor, total }. Same answer as GET /contacts.
     */
    api.post("/accounts/:accountId/contacts/list", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const b = req.body || {};
      const raw = b.filters && typeof b.filters === "object" ? b.filters : {};
      const filters = await resolveFilters(pool, ctx.accountId, filtersFromQuery(raw), { listId: raw.list_id || null, tz: raw.tz });
      const r = await contacts.listContacts(pool, ctx.accountId, {
        filters, sort: b.sort || "created_date", direction: b.direction || "desc", limit: b.limit, cursor: b.cursor || null, withTotal: b.total === true, counter: contactCounts.count, onlyAssignedUid: ctx.onlyAssignedUid,
      });
      return { contacts: r.rows.map(contactDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    /**
     * contactsQuery on the VPS (functions/src/contacts/query.js actions, src/lib/contactsServer.js), answered with SQL:
     *   ids    { spec }                       -> { total, ids }            (select all; at most 300,000)
     *   rows   { spec, offset, limit } | ids  -> { total, rows, next }     (compact contacts, 10,000 a call)
     *   full   { spec, offset, limit } | ids  -> { total, contacts, next } (export, 1,000 a call)
     *   page   { spec, page, pageSize }       -> { total, page, contacts }
     *   counts { lists: [id], specs: [spec] } -> { total, lists, specs }
     *   facets                                -> { total, tags, sources }
 *   duplicates { limit, by: any | email | phone | name }                  -> { total, groups: [{ key, reason, size, contacts }] }
     *   warm                                  -> { ready, total }
     */
    const COMPACT = ["first_name", "last_name", "name", "full_name", "email", "phone", "company", "business_name", "job_title", "status", "source", "tags", "dnd", "dnd_settings", "assigned_to", "website", "city", "state", "country", "created_date", "sub_account_id"];
    const compact = (doc) => {
      const out = { id: doc.id };
      for (const f of COMPACT) if (doc[f] !== undefined && doc[f] !== null && doc[f] !== "" && !(Array.isArray(doc[f]) && !doc[f].length)) out[f] = doc[f];
      return out;
    };
    const intIn = (v, min, max, def) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
    api.post("/accounts/:accountId/contacts/query", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const d = req.body || {};
      const only = ctx.onlyAssignedUid;
      const resolved = async (spec) => {
        const s = specFilters(spec);
        if (s.none) return null;
        return { ...s, filters: await resolveFilters(pool, ctx.accountId, s.filters, { listId: s.listId, tz: s.tz ?? d.tz }) };
      };
      const count = async (r) => (r ? contactCounts.count(pool, ctx.accountId, r.filters, { onlyAssignedUid: only }) : 0);
      const read = (r, opts) => (r ? contacts.queryContacts(pool, ctx.accountId, { filters: r.filters, sort: r.sort, direction: r.direction, onlyAssignedUid: only, ...opts }) : []);
      if (d.action === "warm") return { ready: true, total: await contactCounts.count(pool, ctx.accountId, {}, { onlyAssignedUid: only }) };
      if ((d.action === "rows" || d.action === "full") && Array.isArray(d.ids)) {
        const ids = idList(d.ids, "ids", d.action === "full" ? 1000 : 10000);
        const rows = await contacts.queryContacts(pool, ctx.accountId, { filters: { ids }, limit: ids.length, onlyAssignedUid: only });
        const byId = new Map(rows.map((r) => [r.id, contactDoc(r)]));
        const docs = ids.map((id) => byId.get(id)).filter(Boolean);
        return d.action === "full" ? { total: docs.length, contacts: docs, next: null } : { total: docs.length, rows: docs.map(compact), next: null };
      }
      switch (d.action) {
        case "ids": {
          const r = await resolved(d.spec);
          const rows = await read(r, { idsOnly: true, limit: 300000 });
          return { total: r ? (rows.length < 300000 ? rows.length : await count(r)) : 0, ids: rows.map((x) => x.id) };
        }
        case "rows": case "full": {
          const r = await resolved(d.spec);
          const max = d.action === "full" ? 1000 : 10000;
          const offset = intIn(d.offset, 0, 10_000_000, 0);
          const limit = intIn(d.limit, 1, max, max);
          const [total, rows] = await Promise.all([count(r), read(r, { offset, limit })]);
          const next = offset + rows.length < total && rows.length ? offset + rows.length : null;
          const docs = rows.map(contactDoc);
          return d.action === "full" ? { total, contacts: docs, next } : { total, rows: docs.map(compact), next };
        }
        case "page": {
          const r = await resolved(d.spec);
          const size = intIn(d.pageSize, 1, 100, 20);
          const total = await count(r);
          const page = intIn(d.page, 1, Math.max(1, Math.ceil(total / size)), 1);
          return { total, page, contacts: (await read(r, { offset: (page - 1) * size, limit: size })).map(contactDoc) };
        }
        case "counts": {
          const lists = {};
          for (const id of (Array.isArray(d.lists) ? d.lists : []).slice(0, 100).map(String)) {
            try {
              lists[id] = await count(await resolved({ listId: id }));
            } catch (err) {
              if (err?.code !== "not-found") throw err;
            }
          }
          const specs = [];
          for (const s of (Array.isArray(d.specs) ? d.specs : []).slice(0, 20)) specs.push(await count(await resolved(s)));
          return { total: await contactCounts.count(pool, ctx.accountId, {}, { onlyAssignedUid: only }), lists, specs };
        }
        case "duplicates": {
          // The duplicate rule (lib/contactMatch.js groupDuplicates): oldest first, each contact joins the group of the
          // first older contact with its email, else (no email match) the first older one with its phone. Only
          // contacts sharing an email or a phone (last 10 digits) with another can be in a group: only those are read.
          const onlySql = only ? " AND assigned_to = $2" : "";
          const args = only ? [ctx.accountId, only] : [ctx.accountId];
          const live = `sub_account_id = $1 AND deleted_at IS NULL${onlySql}`;
          const by = ["email", "phone", "name"].includes(d.by) ? d.by : "any";
          const nameSql = "lower(regexp_replace(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), '\\s+', ' ', 'g'))";
          const { rows: keyed } = await pool.query(by === "name"
            ? `WITH n AS (SELECT ${nameSql} AS name_key FROM contacts WHERE ${live} GROUP BY 1 HAVING count(*) > 1)
               SELECT id, email_key, phone_tail, created_at, ${nameSql} AS name_key FROM contacts
                WHERE ${live} AND ${nameSql} <> '' AND ${nameSql} IN (SELECT name_key FROM n)
                ORDER BY created_at, id LIMIT 200000`
            :
            `WITH e AS (SELECT email_key FROM contacts WHERE ${live} AND coalesce(email_key, '') <> '' GROUP BY email_key HAVING count(*) > 1),
                  p AS (SELECT phone_tail FROM contacts WHERE ${live} AND length(coalesce(phone_tail, '')) >= 7 GROUP BY phone_tail HAVING count(*) > 1)
             SELECT id, email_key, phone_tail, created_at FROM contacts
              WHERE ${live} AND (email_key IN (SELECT email_key FROM e) OR phone_tail IN (SELECT phone_tail FROM p))
              ORDER BY created_at, id LIMIT 200000`,
            args,
          );
          const all = groupDuplicates(keyed.map((r) => ({ id: r.id, email: r.email_key, phone: r.phone_tail, name: r.name_key, created: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at || "") })), by);
          const shown = all.slice(0, intIn(d.limit, 1, 200, 100));
          const wanted = shown.flatMap((g) => g.ids.slice(0, 20));
          const docs = new Map((wanted.length ? await contacts.queryContacts(pool, ctx.accountId, { filters: { ids: wanted }, sort: "created_date", direction: "asc", limit: wanted.length, onlyAssignedUid: only }) : []).map((r) => [r.id, contactDoc(r)]));
          return {
            total: all.length,
            groups: shown.map((g) => {
              const list = g.ids.map((id) => docs.get(id)).filter(Boolean).sort((x, y) => String(x.created_date || "").localeCompare(String(y.created_date || "")));
              return { key: g.key, reason: g.reason, size: g.ids.length, contacts: list };
            }).filter((g) => g.contacts.length > 1),
          };
        }
        case "facets": {
          const [total, f] = await Promise.all([contactCounts.count(pool, ctx.accountId, {}, { onlyAssignedUid: only }), contacts.contactFacets(pool, ctx.accountId, { onlyAssignedUid: only })]);
          return { total, ...f };
        }
        default:
          throw new InputError("Unknown action.");
      }
    });

    api.get("/accounts/:accountId/contacts/search", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const rows = await contacts.searchContacts(pool, ctx.accountId, req.query?.q, { limit: req.query?.limit, onlyAssignedUid: ctx.onlyAssignedUid });
      return { contacts: rows.map(contactDoc) };
    });

    api.post("/accounts/:accountId/contacts/lookup", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const ids = idList(req.body?.ids).slice(0, 1000);
      const r = await contacts.listContacts(pool, ctx.accountId, { filters: { ids }, limit: 200, onlyAssignedUid: ctx.onlyAssignedUid });
      let rows = r.rows;
      let cursor = r.nextCursor;
      while (cursor) {
        const more = await contacts.listContacts(pool, ctx.accountId, { filters: { ids }, limit: 200, cursor, onlyAssignedUid: ctx.onlyAssignedUid });
        rows = rows.concat(more.rows);
        cursor = more.nextCursor;
      }
      return { contacts: rows.map(contactDoc) };
    });

    api.get("/accounts/:accountId/contacts/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const row = await contacts.getContact(pool, ctx.accountId, req.params.id);
      if (!row || (ctx.onlyAssignedUid && row.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
      return { contact: contactDoc(row) };
    });

    api.post("/accounts/:accountId/contacts", async (req, reply) => {
      const input = parseContactInput(req.body);
      const importing = input.columns.created_source === "import";
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "create", extra: importing ? ["import"] : [] });
      if (ctx.onlyAssignedUid && !input.columns.assigned_to) input.columns.assigned_to = ctx.uid;
      // The duplicate rule (lib/contactMatch.js): same email -> that contact is updated (a new phone replaces the old,
      // which is kept in additional_phones); else same phone -> that contact, left unchanged; else a new contact.
      // A sub-account that allows duplicates (Settings > deduplication) always gets a new contact.
      const allowDuplicates = ctx.subAccount?.deduplication_settings?.allow_duplicates === true;
      const checkMatch = (row) => {
        if (ctx.onlyAssignedUid && row.assigned_to !== ctx.onlyAssignedUid) throw new HttpError(409, "already-exists", "A contact with this email or phone already exists and is assigned to someone else.");
      };
      const out = await tx(ctx, (db) => createOrMatchContact(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, doc: req.body, input, allowDuplicates, checkMatch,
        beforeInsert: (d) => assertContactRoom(d, ctx.accountId, ctx.subAccount?.agency_id), // the plan's contacts per sub-account
      }));
      return reply.code(out.created ? 201 : 200).send({ contact: contactDoc(out.row), matched: out.matchedBy, message: out.matchedBy ? MATCH_MESSAGES[out.matchedBy] : null });
    });

    api.patch("/accounts/:accountId/contacts/:id", async (req) => {
      const input = parseContactInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        const cur = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!cur || (ctx.onlyAssignedUid && cur.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        const out = await contacts.updateContact(db, { accountId: ctx.accountId, id: req.params.id, actorUid: ctx.uid, input, expectedVersion: expected(req) });
        if (!out) throw new HttpError(409, "conflict", "Someone else changed this contact. Reload it and try again.");
        return out;
      });
      return { contact: contactDoc(row) };
    });

    api.delete("/accounts/:accountId/contacts/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ids = await tx(ctx, async (db) => {
        const cur = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!cur || (ctx.onlyAssignedUid && cur.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        return contacts.softDeleteContacts(db, ctx.accountId, [req.params.id], { actorUid: ctx.uid });
      });
      return { deleted: ids };
    });

    api.post("/accounts/:accountId/contacts/bulk/tags", async (req) => {
      const b = req.body || {};
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      const selection = b.ids ? { ids: idList(b.ids) } : { filters: await resolvedBodyFilters(ctx, b.filters) };
      const actor = { ...ctx.actor, source: "bulk" };
      const r = await contacts.bulkTags((fn) => withTx(pool, actor, fn), pool, ctx.accountId, { op: b.op, tags: b.tags, selection, onlyAssignedUid: ctx.onlyAssignedUid, actorUid: ctx.uid });
      return r;
    });

    api.post("/accounts/:accountId/contacts/bulk/delete", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      const ids = idList(req.body?.ids);
      const actionId = newId();
      const deleted = await tx({ ...ctx, actor: { ...ctx.actor, source: "bulk" } }, async (db) => {
        let allowed = ids;
        if (ctx.onlyAssignedUid) {
          const { rows } = await db.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND assigned_to = $3", [ctx.accountId, ids, ctx.uid]);
          allowed = rows.map((r) => r.id);
        }
        return contacts.softDeleteContacts(db, ctx.accountId, allowed, { actorUid: ctx.uid, via: "bulk", actionId });
      });
      return { deleted: deleted.length, actionId };
    });

    /* recycle bin */
    api.get("/accounts/:accountId/recycle-bin/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const q = req.query || {};
      const r = await contacts.listContacts(pool, ctx.accountId, { filters: { ...filtersFromQuery(q), deleted: true }, sort: "deleted_at", direction: "desc", limit: q.limit, cursor: q.cursor || null, withTotal: flag(q.total), counter: contactCounts.count });
      // "Deleted by" shows the person's name, not their uid (deleted_by holds the uid, or a workflow name for workflow deletes).
      const uids = [...new Set(r.rows.filter((c) => c.deleted_by && c.deleted_via !== "workflow").map((c) => String(c.deleted_by)))];
      const names = new Map();
      if (uids.length) {
        const { rows: people } = await pool.query(
          `SELECT id, coalesce(nullif(btrim(full_name), ''), nullif(btrim(display_name), ''), nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), email::text) AS name
             FROM users WHERE id = ANY($1::text[])`, [uids]);
        for (const p of people) if (p.name) names.set(p.id, p.name);
      }
      const docs = r.rows.map((c) => {
        const doc = contactDoc(c);
        const name = c.deleted_by ? names.get(String(c.deleted_by)) : null;
        return name ? { ...doc, deleted_by_name: name } : doc;
      });
      return { contacts: docs, nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.post("/accounts/:accountId/recycle-bin/contacts/restore", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ids = idList(req.body?.ids);
      return { restored: await tx(ctx, (db) => contacts.restoreContacts(db, ctx.accountId, ids)) };
    });

    api.post("/accounts/:accountId/recycle-bin/contacts/purge", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete", admin: true });
      const ids = idList(req.body?.ids);
      return { purged: await tx(ctx, (db) => contacts.purgeContacts(db, ctx.accountId, ids)) };
    });

    /* notes / activities */
    api.get("/accounts/:accountId/contacts/:id/activities", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const c = await contacts.getContact(pool, ctx.accountId, req.params.id);
      if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
      const limit = Math.max(1, Math.min(Number(req.query?.limit) || 200, 1000));
      // activities is the one Activity table (migration 102): notes, tasks, messages, calls, form / lead-ad entries.
      const { rows } = await pool.query(
        "SELECT * FROM activities WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC, id DESC LIMIT $3",
        [ctx.accountId, req.params.id, limit], // ?limit= (contact timeline: 1000)
      );
      // "Contact created" / "Tag added" entries as GoHighLevel shows them: read from the audit log the outbox worker
      // already writes (no extra activities rows, which would fire conversation / workflow triggers on big imports).
      const { rows: audit } = await pool.query(
        `SELECT id, action, summary, metadata, actor, created_at FROM audit_entries
          WHERE sub_account_id = $1 AND document_id = $2 AND action = ANY($3) ORDER BY created_at DESC LIMIT $4`,
        [ctx.accountId, req.params.id, CONTACT_TIMELINE_ACTIONS, Math.min(limit, 200)],
      );
      // Contacts from the Firebase era may already carry a "Contact created" activity (type "contact"): one is enough.
      const hasCreated = rows.some((r) => r.type === "contact");
      const fromAudit = audit.filter((r) => !(hasCreated && (r.action === "contact.created" || r.action === "contact.imported")));
      const merged = [...rows.map(noteOut), ...fromAudit.map(auditTimelineItem)]
        .sort((a, b) => String(b.created_date || "").localeCompare(String(a.created_date || "")))
        .slice(0, limit);
      return { activities: merged };
    });

    api.post("/accounts/:accountId/contacts/:id/notes", async (req, reply) => {
      const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
      if (!body || body.length > 20000) throw new InputError("A note needs text (at most 20,000 characters).");
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        const c = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        const { rows } = await db.query(
          `INSERT INTO activities (id, sub_account_id, agency_id, contact_id, type, direction, status, body, sender_id, data)
           VALUES ($1, $2, $3, $4, 'note', 'internal', 'completed', $5, $6, $7) RETURNING *`,
          [newId(), ctx.accountId, c.agency_id || null, c.id, body, ctx.uid, { owner_email: ctx.token?.email || "", sender_name: String(ctx.actor?.name || "") }],
        );
        return rows[0];
      });
      return reply.code(201).send({ activity: noteOut(row) });
    });

    api.get("/accounts/:accountId/tags", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const { rows } = await pool.query("SELECT name, color FROM account_tags WHERE sub_account_id = $1 ORDER BY tag_key LIMIT 5000", [ctx.accountId]);
      return { tags: rows };
    });

    /* companies (the Contacts permissions, like firestore.rules match /Company) */
    api.get("/accounts/:accountId/companies", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const r = await companies.listCompanies(pool, ctx.accountId, { q: q.q, sort: q.sort || "name", direction: q.direction || "asc", limit: q.limit, cursor: q.cursor || null, withTotal: flag(q.total) });
      return { companies: r.rows.map(companyDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.get("/accounts/:accountId/companies/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const row = await companies.getCompany(pool, ctx.accountId, req.params.id);
      if (!row) throw new HttpError(404, "not-found", "Company not found.");
      return { company: companyDoc(row) };
    });

    api.post("/accounts/:accountId/companies", async (req, reply) => {
      const input = parseCompanyInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "create" });
      const row = await tx(ctx, (db) => companies.insertCompany(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, input }));
      return reply.code(201).send({ company: companyDoc(row) });
    });

    api.patch("/accounts/:accountId/companies/:id", async (req) => {
      const input = parseCompanyInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        if (!(await companies.getCompany(db, ctx.accountId, req.params.id))) throw new HttpError(404, "not-found", "Company not found.");
        const out = await companies.updateCompany(db, { accountId: ctx.accountId, id: req.params.id, actorUid: ctx.uid, input, expectedVersion: expected(req) });
        if (!out) throw new HttpError(409, "conflict", "Someone else changed this company. Reload it and try again.");
        return out;
      });
      return { company: companyDoc(row) };
    });

    api.delete("/accounts/:accountId/companies/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ok = await tx(ctx, (db) => companies.deleteCompany(db, ctx.accountId, req.params.id, ctx.uid));
      if (!ok) throw new HttpError(404, "not-found", "Company not found.");
      return { deleted: true };
    });

    api.post("/accounts/:accountId/companies/:id/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const ids = idList(req.body?.contactIds, "contactIds");
      const linked = await tx(ctx, async (db) => {
        const co = await companies.getCompany(db, ctx.accountId, req.params.id);
        if (!co) throw new HttpError(404, "not-found", "Company not found.");
        return companies.linkContacts(db, ctx.accountId, co, ids, ctx.uid);
      });
      return { linked };
    });

    api.post("/accounts/:accountId/companies/:id/contacts/unlink", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const ids = idList(req.body?.contactIds, "contactIds");
      return { unlinked: await tx(ctx, (db) => companies.unlinkContacts(db, ctx.accountId, req.params.id, ids, ctx.uid)) };
    });

    /* ---- writes the Firebase version does with callables or Firestore FieldValues ------------------------------ */

    /** Tags on one contact: add / remove only these (like arrayUnion / arrayRemove), so tags added elsewhere stay. */
    api.post("/accounts/:accountId/contacts/:id/tags", async (req) => {
      const add = cleanTags(req.body?.add);
      const removeKeys = cleanTags(req.body?.remove).map(tagKey).filter((k) => !add.some((a) => tagKey(a) === k));
      if (!add.length && !removeKeys.length) throw new InputError("Name at least one tag to add or remove.");
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        const cur = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!cur || (ctx.onlyAssignedUid && cur.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        const { rows } = await db.query(
          `UPDATE contacts c SET tags = ARRAY(SELECT t FROM unnest(c.tags) WITH ORDINALITY AS u(t, n) WHERE NOT (crm_tag_key(t) = ANY ($3::text[])) ORDER BY n)
                  || ARRAY(SELECT t FROM unnest($4::text[]) AS t WHERE NOT (crm_tag_key(t) = ANY (c.tag_keys))),
                  updated_at = now(), version = version + 1, updated_by = $5, updated_by_source = 'web'
            WHERE c.sub_account_id = $1 AND c.id = $2 RETURNING *`,
          [ctx.accountId, cur.id, removeKeys, add, ctx.uid],
        );
        if (add.length) await contacts.rememberTags(db, ctx.accountId, add);
        return rows[0];
      });
      return { contact: contactDoc(row) };
    });

    api.post("/accounts/:accountId/contacts/merge", async (req) => {
      const b = req.body || {};
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      // Merging removes the duplicates: the delete permission too.
      const del = authorize(ctx, { module: "contacts", action: "delete" });
      if (!del.ok) throw new HttpError(del.status, del.code, del.message);
      if (!isId(b.primaryId)) throw new InputError("primaryId is required.");
      const dupIds = idList(b.duplicateIds, "duplicateIds");
      const fieldChoices = b.fieldChoices && typeof b.fieldChoices === "object" && !Array.isArray(b.fieldChoices) ? b.fieldChoices : {};
      return tx({ ...ctx, actor: { ...ctx.actor, source: "merge" } }, (db) => mergeContacts(db, {
        accountId: ctx.accountId, primaryId: b.primaryId, duplicateIds: dupIds, fieldChoices, actorUid: ctx.uid, onlyAssignedUid: ctx.onlyAssignedUid,
      }));
    });

    /** Notes: edit / delete (create is POST .../notes above). Only notes, never other activity. */
    const noteGuard = async (req, action) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action });
      if (!isId(req.params.noteId)) throw new InputError("noteId is invalid.");
      return ctx;
    };
    api.patch("/accounts/:accountId/contacts/:id/notes/:noteId", async (req) => {
      const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
      if (!body || body.length > 20000) throw new InputError("A note needs text (at most 20,000 characters).");
      const ctx = await noteGuard(req, "edit");
      const only = ctx.onlyAssignedUid;
      const row = await tx(ctx, async (db) => {
        const { rows } = await db.query(
          `UPDATE activities a SET body = $4, data = a.data || jsonb_build_object('edited_at', now(), 'edited_by', $5::text), updated_at = now()
            FROM contacts c
            WHERE a.sub_account_id = $1 AND a.contact_id = $2 AND a.id = $3 AND a.type = 'note'
              AND c.id = a.contact_id AND c.deleted_at IS NULL${only ? " AND c.assigned_to = $6" : ""}
            RETURNING a.*`,
          [ctx.accountId, req.params.id, req.params.noteId, body, ctx.uid, ...(only ? [only] : [])],
        );
        return rows[0];
      });
      if (!row) throw new HttpError(404, "not-found", "Note not found.");
      return { activity: noteOut(row) };
    });
    api.delete("/accounts/:accountId/contacts/:id/notes/:noteId", async (req) => {
      const ctx = await noteGuard(req, "edit");
      const only = ctx.onlyAssignedUid;
      const n = await tx(ctx, async (db) => (await db.query(
        `DELETE FROM activities a USING contacts c
          WHERE a.sub_account_id = $1 AND a.contact_id = $2 AND a.id = $3 AND a.type = 'note' AND c.id = a.contact_id${only ? " AND c.assigned_to = $4" : ""}`,
        [ctx.accountId, req.params.id, req.params.noteId, ...(only ? [only] : [])],
      )).rowCount);
      if (!n) throw new HttpError(404, "not-found", "Note not found.");
      return { deleted: true };
    });

    /* ---- server jobs (src/jobs): bulk actions, Recycle Bin jobs, tag jobs, imports ------------------------------- */

    const creator = (ctx) => ({ uid: ctx.uid, name: String(ctx.actor.name || "Team member").slice(0, 120), email: String(ctx.token?.email || "").slice(0, 200) });
    const jobTx = (ctx, fn) => tx({ ...ctx, actor: { ...ctx.actor, source: "bulk" } }, fn);
    const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
    /** A schedule from the bulk dialogs: "now", or "scheduled" with start_at. Drip mode is not available here yet. */
    const runAfterOf = (schedule) => {
      if (!schedule || schedule.mode === "now") return null;
      if (schedule.mode === "scheduled" && !Number.isNaN(Date.parse(schedule.start_at))) return new Date(schedule.start_at).toISOString();
      throw new InputError("Sending in batches (drip) is not available for this sub-account yet. Run it now or at one time.");
    };
    /**
     * The contacts a bulk action works on: `ids`, `filters` (the GET names + conditions, list_id, tz) or `spec` (the
     * list spec of POST /contacts/query: "Select all" on a filtered list or smart list - every match, worked out on
     * the server, so 166,000 contacts never travel as ids).
     */
    const selectionFilters = async (ctx, b) => {
      if (b.ids) return { ids: idList(b.ids, "ids", MAX_JOB_IDS) };
      if (b.spec && typeof b.spec === "object") {
        const s = specFilters(b.spec);
        if (s.none) return { ids: [] };
        return resolveFilters(pool, ctx.accountId, s.filters, { listId: s.listId, tz: s.tz });
      }
      return resolvedBodyFilters(ctx, b.filters);
    };
    const selectionWhere = async (ctx, b) => {
      const { sql, p } = contacts.whereFor(ctx.accountId, await selectionFilters(ctx, b), undefined, { onlyAssignedUid: ctx.onlyAssignedUid });
      return { where: sql, values: p.values };
    };
    const selectionItems = async (ctx, b) => {
      if (b.ids) return { ids: idList(b.ids, "ids", MAX_JOB_IDS) };
      const { where, values } = await selectionWhere(ctx, b);
      return { sql: `SELECT c.id FROM contacts c WHERE ${where}`, values };
    };
    const created = (reply, job) => reply.code(201).send({ actionId: job.id, total: job.total, title: job.title, status: job.status, job: jobs.jobDoc(job) });

    /** "Tag by field value": the field's name (a custom field's own name). */
    const tagFieldLabel = async (ctx, tp) => {
      if (!tp.customId) return TAG_FIELDS[tp.field].label;
      const f = (await contactCustomFields(pool, ctx.accountId)).find((x) => x.id === tp.customId);
      if (!f) throw new HttpError(404, "not-found", "That custom field no longer exists.");
      return f.label;
    };

    /**
     * "Tag by field value" dry run: body { field, prefix, split, ids | filters | spec } -> { total (contacts in the
     * selection), with_value, distinct, too_many, tags: [{ name, count, existing }] (most first, at most 200) }.
     * Nothing is written.
     */
    api.post("/accounts/:accountId/contacts/tag-from-field/preview", { bodyLimit: JOB_BODY_LIMIT }, async (req) => {
      const b = req.body || {};
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      if (!b.ids && !b.filters && !b.spec) throw new InputError("Give ids, filters or spec.");
      const tp = cleanTagFieldParams(b);
      const label = await tagFieldLabel(ctx, tp);
      const sel = await selectionWhere(ctx, b);
      const [preview, total] = await Promise.all([
        previewTagsFromField(pool, ctx.accountId, sel, tp),
        pool.query(`SELECT count(*)::int AS n FROM contacts c WHERE ${sel.where}`, sel.values).then((r) => r.rows[0].n),
      ]);
      return { label, total, with_value: preview.with_value, distinct: preview.distinct, too_many: preview.too_many, tags: preview.tags.slice(0, 200) };
    });

    /** Contacts > bulk actions (bulkJobs "start"): op delete | add_tags | remove_tags | set_field, ids or filters. */
    api.post("/accounts/:accountId/jobs/contacts", { bodyLimit: JOB_BODY_LIMIT }, async (req, reply) => {
      const b = req.body || {};
      const OPS = {
        delete: ["contacts_delete", "delete"], add_tags: ["contacts_add_tags", "edit"], remove_tags: ["contacts_remove_tags", "edit"], set_field: ["contacts_update_field", "edit"],
        // "Tag by field value": each contact gets its own State / City / custom field value as a tag (src/jobs/tagFieldHandlers.js)
        tag_from_field: ["contacts_tag_from_field", "edit"],
        // HighLevel parity (src/jobs/contactParityHandlers.js): Export, Trigger automation, Remove from workflow, Verify emails
        export: ["contacts_export", "view"], add_to_workflow: ["contacts_add_to_workflow", "edit"], remove_from_workflow: ["contacts_remove_from_workflow", "edit"], verify_email: ["contacts_verify_email", "edit"],
      };
      const def = OPS[b.op];
      if (!def) throw new InputError(`op must be one of: ${Object.keys(OPS).join(", ")}.`);
      if (!b.ids && !b.filters && !b.spec) throw new InputError("Give ids, filters or spec.");
      const boxes = b.op === "export" ? [["contacts", "export_contacts", "export contacts"]]
        : b.op === "add_to_workflow" || b.op === "remove_from_workflow" ? [["contacts", "bulk_actions", "run bulk actions"], ["automation", "edit_workflows", "add contacts to workflows"]]
          : [["contacts", "bulk_actions", "run bulk actions"]];
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: def[1], boxes });
      const runAfter = runAfterOf(b.schedule);
      let params = {};
      let title;
      const count = Array.isArray(b.ids) ? new Set(b.ids).size : null;
      const who = count === null ? "contacts" : plural(count, "contact", "contacts");
      let header = null;
      if (b.op === "delete") title = `Delete ${who}`;
      else if (b.op === "export") {
        const fields = await contactCustomFields(pool, ctx.accountId);
        params = { fields, file_name: `contacts-${new Date().toISOString().slice(0, 10)}.csv` };
        header = exportHeader(fields);
        title = `Export ${who} to CSV`;
      } else if (b.op === "add_to_workflow" || b.op === "remove_from_workflow") {
        const wfId = String(b.params?.automationId || b.params?.automation_id || "");
        const all = b.op === "remove_from_workflow" && wfId === "all";
        if (!all && !isId(wfId)) throw new InputError("Pick a workflow.");
        let name = "all workflows";
        if (!all) {
          const wf = automationDoc((await pool.query("SELECT * FROM automations WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, wfId])).rows[0]);
          if (!wf) throw new HttpError(404, "not-found", "Workflow not found.");
          if (b.op === "add_to_workflow" && (wf.deleted_at || wf.status !== "active")) throw new HttpError(400, "failed-precondition", "Publish the workflow before adding contacts to it.");
          name = `"${String(wf.name || wf.title || "workflow").slice(0, 80)}"`;
        }
        params = { automation_id: wfId, source: ["contacts", "pipeline", "import", "conversations"].includes(b.params?.source) ? b.params.source : "contacts" };
        title = `${b.op === "add_to_workflow" ? "Add to" : "Remove from"} ${name} (${who})`;
      } else if (b.op === "verify_email") title = `Verify email addresses (${who})`;
      else if (b.op === "add_tags" || b.op === "remove_tags") {
        const tags = cleanTags(b.params?.tags);
        if (!tags.length) throw new InputError("Pick at least one tag.");
        if (tags.length > 50) throw new InputError("At most 50 tags at a time.");
        params = { tags };
        title = `${b.op === "add_tags" ? "Add" : "Remove"} tags: ${tags.join(", ").slice(0, 120)} (${who})`;
      } else if (b.op === "tag_from_field") {
        const tp = cleanTagFieldParams(b.params || {});
        const label = await tagFieldLabel(ctx, tp);
        const preview = await previewTagsFromField(pool, ctx.accountId, await selectionWhere(ctx, b), tp);
        if (preview.too_many) throw new InputError(`${label} has more than ${MAX_DISTINCT_TAGS.toLocaleString("en-US")} different values: too many to make tags from.`);
        params = { field: tp.field, prefix: tp.prefix, split: tp.split, label, names: preview.names };
        title = `${tagFieldTitle(label, tp.prefix, preview.tags)} (${who})`;
      } else {
        const f = SET_FIELDS[b.params?.field];
        if (!f) throw new InputError(`field must be one of: ${Object.keys(SET_FIELDS).join(", ")}.`);
        const value = f.normalize(b.params.value);
        const valueLabel = b.params.value_label ? String(b.params.value_label).slice(0, 120) : null;
        params = { field: b.params.field, value, ...(valueLabel ? { value_label: valueLabel } : {}) };
        title = `${f.title(value, params)} (${who})`;
      }
      if (ctx.onlyAssignedUid) params.only_assigned_uid = ctx.onlyAssignedUid;
      params.op = b.op;
      if (b.origin) params.origin = String(b.origin).slice(0, 40);
      const items = await selectionItems(ctx, b);
      const job = await jobTx(ctx, async (db) => {
        const j = await jobs.createJob(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: def[0], title, params, createdBy: creator(ctx), items, runAfter });
        if (header !== null) await db.query("INSERT INTO job_export_parts (job_id, seq, body) VALUES ($1, 0, $2)", [j.id, header]);
        return runAfter && j.status === "queued" ? (await db.query("UPDATE jobs SET status = 'scheduled' WHERE id = $1 RETURNING *", [j.id])).rows[0] : j;
      });
      return created(reply, job);
    });

    /** Recycle Bin jobs (bulkJobs "recycle_bin_job"): restore | purge (ids) | restore_bulk_action (bulkActionId) | empty. */
    api.post("/accounts/:accountId/jobs/recycle-bin", { bodyLimit: JOB_BODY_LIMIT }, async (req, reply) => {
      const b = req.body || {};
      const purge = b.op === "purge" || b.op === "empty";
      if (!["restore", "purge", "restore_bulk_action", "empty"].includes(b.op)) throw new InputError("op must be restore, purge, restore_bulk_action or empty.");
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete", admin: purge });
      let items;
      if (b.op === "restore" || b.op === "purge") items = { ids: idList(b.ids, "ids", MAX_JOB_IDS) };
      else if (b.op === "restore_bulk_action") {
        if (!isId(b.bulkActionId)) throw new InputError("bulkActionId is required.");
        items = { sql: "SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NOT NULL AND c.delete_action_id = $2", values: [ctx.accountId, b.bulkActionId] };
      } else items = { sql: "SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NOT NULL AND c.deleted_via IS DISTINCT FROM 'merge'", values: [ctx.accountId] };
      const type = b.op === "empty" ? "contacts_bin_empty" : purge ? "contacts_purge" : "contacts_restore";
      const title = b.op === "empty" ? "Empty Recycle Bin" : b.op === "restore_bulk_action" ? "Restore a bulk delete" : `${purge ? "Delete forever" : "Restore"} ${plural(items.ids.length, "contact", "contacts")}`;
      const job = await jobTx(ctx, (db) => jobs.createJob(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type, title, params: { op: b.op, ...(b.bulkActionId ? { bulk_action_id: b.bulkActionId } : {}) }, createdBy: creator(ctx), items }));
      return created(reply, job);
    });

    /** Settings > Tags (bulkJobs "tag_job"): rename one tag on every contact, or take tags off every contact. */
    api.post("/accounts/:accountId/jobs/tags", async (req, reply) => {
      const b = req.body || {};
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      let keys;
      let params;
      let title;
      if (b.op === "rename") {
        const [from] = cleanTags([b.tag]);
        const [to] = cleanTags([b.to]);
        if (!from || !to) throw new InputError("Name the tag and its new name.");
        if (from === to) throw new InputError("The new name is the same as the old one.");
        keys = [tagKey(from)];
        params = { op: "rename", tag: from, to };
        title = `Rename tag "${from}" to "${to}"`;
      } else if (b.op === "delete") {
        const tags = cleanTags(b.tags);
        if (!tags.length) throw new InputError("Pick at least one tag.");
        keys = tags.map(tagKey);
        params = { op: "delete", tags };
        title = `Remove tag${tags.length === 1 ? "" : "s"} ${tags.join(", ").slice(0, 120)}`;
      } else throw new InputError('op must be "rename" or "delete".');
      const items = { sql: "SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL AND c.tag_keys && $2::text[]", values: [ctx.accountId, keys] };
      const job = await jobTx(ctx, async (db) => {
        const j = await jobs.createJob(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: b.op === "rename" ? "tags_rename" : "tags_delete", title, params, createdBy: creator(ctx), items });
        // No contact has it: the tag list still changes, and there is no job to follow.
        if (j.total === 0) {
          if (b.op === "rename") {
            await db.query("DELETE FROM account_tags WHERE sub_account_id = $1 AND tag_key = $2", [ctx.accountId, keys[0]]);
            await contacts.rememberTags(db, ctx.accountId, [params.to]);
          } else await db.query("DELETE FROM account_tags WHERE sub_account_id = $1 AND tag_key = ANY ($2::text[])", [ctx.accountId, keys]);
        }
        return j;
      });
      return reply.code(201).send({ actionId: job.total ? job.id : null, total: job.total, title: job.title, status: job.status, job: jobs.jobDoc(job) });
    });

    /**
     * File imports (bulkJobs import_start / company_import_start): kind "contacts" | "companies". The job waits in
     * "preparing" for its rows (POST .../rows, parts of 1,000) and starts on POST .../commit.
     */
    api.post("/accounts/:accountId/jobs/imports", async (req, reply) => {
      const b = req.body || {};
      const p = b.params || {};
      const fileName = String(b.fileName || "import.csv").slice(0, 200);
      let type;
      let params;
      let need;
      if (b.kind === "contacts") {
        const mode = IMPORT_MODES.includes(p.mode) ? p.mode : "create";
        need = { module: "contacts", action: "create", extra: ["import", ...(mode === "create_update" || mode === "update" ? ["edit"] : [])] };
        type = "contacts_import";
        params = {
          op: "import", mode, tags: cleanTags(p.tags).slice(0, 20), smart_list: String(p.smart_list || "").trim().slice(0, 120) || null,
          workflow_id: p.workflow_id ? String(p.workflow_id).slice(0, 128) : null, allow_duplicates: p.allow_duplicates === true,
          objects: (Array.isArray(p.objects) ? p.objects : ["contacts"]).map(String).slice(0, 5), file_name: fileName,
        };
      } else if (b.kind === "companies") {
        const strategy = ["skip", "update", "create_all"].includes(p.duplicate_strategy) ? p.duplicate_strategy : "skip";
        need = { module: "contacts", action: "create", extra: strategy === "update" ? ["edit"] : [] };
        type = "companies_import";
        params = { op: "company_import", duplicate_strategy: strategy, file_name: fileName };
      } else throw new InputError('kind must be "contacts" or "companies".');
      const ctx = await guard(req, req.params.accountId, need);
      const invalid = (Array.isArray(b.invalid) ? b.invalid : []).slice(0, 100);
      const invalidCount = Math.max(Number(b.invalidCount) || 0, invalid.length);
      const skipped = Math.max(0, Number(b.decided?.skipped) || 0);
      const extraStats = b.kind === "contacts" ? { created: 0, updated: 0, duplicates: 0, no_match: 0, warnings: 0 } : { created: 0, updated: 0, duplicates: skipped };
      const job = await jobTx(ctx, async (db) => {
       const j = await jobs.createJob(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type, title: `${b.kind === "contacts" ? "Import contacts" : "Import companies"}: ${fileName}`,
        params, createdBy: creator(ctx), fileName, items: null, totalExtra: invalidCount + skipped,
        stats: { processed: invalidCount + skipped, failed: invalidCount, skipped, ...extraStats },
        errors: invalid.map((e) => ({ ...e, outcome: "failed" })), errorCount: invalidCount,
       });
       await saveRowResults(db, j, importObject(type), invalid.map(jobs.cleanProblem).map((e) => ({ line: e.row, outcome: "failed", label: e.label, reason: e.reason })));
       return j;
      });
      return created(reply, job);
    });

    const jobCtx = async (req, need = VIEW) => {
      const ctx = await guard(req, req.params.accountId, need);
      if (!isId(req.params.jobId)) throw new HttpError(404, "not-found", "Bulk action not found.");
      return ctx;
    };

    api.post("/accounts/:accountId/jobs/:jobId/rows", { bodyLimit: JOB_BODY_LIMIT }, async (req) => {
      const ctx = await jobCtx(req);
      return jobTx(ctx, async (db) => {
        const job = await jobs.getJob(db, ctx.accountId, req.params.jobId, { forUpdate: true });
        if (!job || job.created_by_uid !== ctx.uid) throw new HttpError(404, "not-found", "Import not found.");
        let rows = req.body?.rows;
        if (Array.isArray(rows)) {
          rows = rows.map((r) => {
            if (job.type === "contacts_import") return cleanRow(r, ctx.accountId);
            if (!r || typeof r !== "object" || Array.isArray(r)) return null;
            const { id: _id, sub_account_id: _s, agency_id: _a, ...rest } = r;
            return rest;
          });
          if (rows.some((r) => r === null)) throw new InputError("Every row must be an object.");
          if (job.type === "contacts_import") rows.forEach((r) => { delete r.sub_account_id; });
        }
        return { added: await jobs.addRows(db, job, req.body?.part, rows) };
      });
    });

    api.post("/accounts/:accountId/jobs/:jobId/commit", async (req) => {
      const ctx = await jobCtx(req);
      const job = await jobTx(ctx, async (db) => {
        const j = await jobs.getJob(db, ctx.accountId, req.params.jobId, { forUpdate: true });
        if (!j || j.created_by_uid !== ctx.uid) throw new HttpError(404, "not-found", "Import not found.");
        return jobs.commitImport(db, j, req.body?.parts);
      });
      return { actionId: job.id, total: job.total, status: job.status };
    });

    api.post("/accounts/:accountId/jobs/:jobId/cancel", async (req) => {
      const ctx = await jobCtx(req);
      const job = await jobTx(ctx, async (db) => {
        const j = await jobs.getJob(db, ctx.accountId, req.params.jobId, { forUpdate: true });
        if (!j) throw new HttpError(404, "not-found", "Bulk action not found.");
        if (j.created_by_uid !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "Only the person who started it or a sub-account admin can cancel it.");
        return jobs.cancelJob(db, j);
      });
      return { ok: true, status: job.status, job: jobs.jobDoc(job) };
    });

    api.get("/accounts/:accountId/jobs", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const types = String(q.types || "").split(",").map((x) => x.trim()).filter((x) => /^[a-z_]{1,60}$/.test(x)).slice(0, 10);
      const before = q.before && !Number.isNaN(Date.parse(String(q.before))) ? new Date(String(q.before)).toISOString() : null;
      const rows = await jobs.listJobs(pool, ctx.accountId, { limit: q.limit, running: flag(q.running), createdBy: flag(q.mine) ? ctx.uid : null, types, before });
      return { jobs: rows.map(jobs.jobDoc) };
    });

    api.get("/accounts/:accountId/jobs/:jobId", async (req) => {
      const ctx = await jobCtx(req);
      const job = await jobs.getJob(pool, ctx.accountId, req.params.jobId);
      if (!job) throw new HttpError(404, "not-found", "Bulk action not found.");
      return { job: jobs.jobDoc(job) };
    });

    /** Bulk Actions > Statistics of a file import: what each row became, up to 5,000 a page (after = the last id). */
    api.get("/accounts/:accountId/jobs/:jobId/rows", async (req) => {
      const ctx = await jobCtx(req);
      const job = await jobs.getJob(pool, ctx.accountId, req.params.jobId);
      if (!job || !importObject(job.type)) throw new HttpError(404, "not-found", "Import not found.");
      if (ctx.onlyAssignedUid && job.created_by_uid !== ctx.uid) throw new HttpError(403, "permission-denied", "Only the person who started it or a sub-account admin can see its rows.");
      if (importObject(job.type) === "opportunity") await guard(req, ctx.accountId, { module: "opportunities", action: "view" });
      const status = String(req.query?.status || "");
      if (status && !ROW_STATUS[status]) throw new InputError(`status must be one of: ${Object.keys(ROW_STATUS).join(", ")}.`);
      return readRowResults(pool, job, {
        status, after: Math.max(Math.floor(Number(req.query?.after)) || 0, 0), limit: Math.min(Math.max(Math.floor(Number(req.query?.limit)) || 500, 1), 5000),
      });
    });

    /**
     * "Revert" a contact import: the contacts it created go to the Recycle Bin (30 days), as a bulk delete of its own.
     * Contacts it only updated keep their new values. -> the delete job
     */
    api.post("/accounts/:accountId/jobs/:jobId/revert", async (req, reply) => {
      const ctx = await jobCtx(req, { module: "contacts", action: "delete", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      const job = await jobTx(ctx, async (db) => {
        const j = await jobs.getJob(db, ctx.accountId, req.params.jobId, { forUpdate: true });
        if (!j || j.type !== "contacts_import") throw new HttpError(404, "not-found", "Import not found.");
        if (j.created_by_uid !== ctx.uid && !isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "Only the person who started it or a sub-account admin can revert it.");
        if (!jobs.FINAL.includes(j.status)) throw new HttpError(400, "failed-precondition", "Wait for the import to finish, or cancel it first.");
        const before = j.params?.reverted_by_job ? await jobs.getJob(db, ctx.accountId, j.params.reverted_by_job) : null;
        if (before && !jobs.FINAL.includes(before.status)) throw new HttpError(409, "failed-precondition", "This import is already being reverted.");
        const values = [ctx.accountId, j.id];
        const only = ctx.onlyAssignedUid ? ` AND c.assigned_to = $${values.push(ctx.onlyAssignedUid)}` : "";
        const made = await jobs.createJob(db, {
          accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "contacts_delete", title: `Revert import: ${j.file_name || j.title}`, createdBy: creator(ctx),
          params: { op: "delete", reverts_job: j.id, ...(ctx.onlyAssignedUid ? { only_assigned_uid: ctx.onlyAssignedUid } : {}) },
          items: { sql: `SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.deleted_at IS NULL AND c.extra ->> 'created_bulk_action_id' = $2${only}`, values },
        });
        if (!made.total) throw new HttpError(400, "failed-precondition", "There is nothing left to revert: none of the contacts this import created are still in your list.");
        await db.query("UPDATE jobs SET params = params || jsonb_build_object('reverted_by_job', $2::text), updated_at = now() WHERE id = $1", [j.id, made.id]);
        return made;
      });
      return created(reply, job);
    });

    /** A job by id alone (the tray follows ids): its sub-account is looked up, then access is checked on it. */
    api.get("/jobs/:jobId", async (req) => {
      if (!isId(req.params.jobId)) throw new HttpError(404, "not-found", "Bulk action not found.");
      const accountId = await jobs.findJobAccount(pool, req.params.jobId);
      if (!accountId) throw new HttpError(404, "not-found", "Bulk action not found.");
      const ctx = await guard(req, accountId, VIEW);
      return { job: jobs.jobDoc(await jobs.getJob(pool, ctx.accountId, req.params.jobId)) };
    });

    /**
     * The caller's own bulk actions still running, in EVERY sub-account on PostgreSQL (the header indicator): server
     * jobs (jobs table) and browser-run trackers (account records `BulkAction`), newest first, at most 30. Only
     * sub-accounts the caller can still open count (same check as every /v1/accounts route).
     */
    api.get("/me/running-bulk-actions", async (req) => {
      const [jobRows, recordRows] = await Promise.all([
        pool.query(`SELECT * FROM jobs WHERE created_by_uid = $1 AND status = ANY ($2::text[]) ORDER BY created_at DESC LIMIT 30`, [req.uid, jobs.RUNNING]),
        pool.query(`SELECT * FROM account_records WHERE collection = 'BulkAction' AND doc->>'created_by_uid' = $1 AND doc->>'status' = ANY ($2::text[]) ORDER BY created_at DESC LIMIT 30`, [req.uid, BULK_RUNNING]),
      ]);
      const allowed = new Map();
      const mayOpen = async (accountId) => {
        if (!allowed.has(accountId)) {
          allowed.set(accountId, (async () => {
            const { profile, subAccount } = await identity.loadAccess(req.uid, String(accountId));
            return checkActiveUser(req.token, profile).ok && checkAccountAccess({ uid: req.uid, profile, accountId: String(accountId), subAccount }).ok;
          })().catch(() => false));
        }
        return allowed.get(accountId);
      };
      const docs = [...jobRows.rows.map(jobs.jobDoc), ...recordRows.rows.map(recordDoc)];
      const ok = await Promise.all(docs.map((d) => mayOpen(d.sub_account_id)));
      const actions = docs.filter((_, i) => ok[i]).sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))).slice(0, 30);
      return { actions };
    });

    /* live updates */
    api.post("/stream-tickets", async (req) => {
      const ctx = await guard(req, req.body?.accountId, VIEW);
      const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_S;
      return { ticket: signTicket(config.streamSecret, { uid: ctx.uid, accountId: ctx.accountId, exp }), expiresIn: TICKET_TTL_S };
    });

    api.get("/accounts/:accountId/stream", async (req, reply) => {
      const t = readTicket(config.streamSecret, req.query?.ticket);
      if (!t || t.accountId !== req.params.accountId) throw new HttpError(401, "unauthenticated", "The stream ticket is missing or expired.");
      // Access is checked again now (a ticket outlives a removed role by at most TICKET_TTL_S).
      await guard(req, t.accountId, VIEW, t.uid, { uid: t.uid });
      reply.hijack();
      const res = reply.raw;
      const head = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" };
      const origin = req.headers.origin;
      if (origin && origins.has(origin)) Object.assign(head, { "access-control-allow-origin": origin, vary: "Origin" });
      res.writeHead(200, head);
      res.write("retry: 3000\n\n");
      const send = (ev) => {
        if (ev.type === "change") res.write(`id: ${ev.id}\nevent: change\ndata: ${JSON.stringify(ev)}\n\n`);
        else res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      };
      // EventSource sends Last-Event-ID on its own reconnects; the browser adapter, which reconnects with a new
      // ticket, passes it as ?last_event_id=.
      const since = req.headers["last-event-id"] || req.query?.last_event_id || null;
      const unsubscribe = await hub.subscribe(t.accountId, send, { sinceId: since });
      send({ type: "ready", accountId: t.accountId });
      const ping = setInterval(() => res.write(": ping\n\n"), config.pingMs || 25000);
      const close = () => { clearInterval(ping); unsubscribe(); };
      req.raw.on("close", close);
      res.on("error", close);
    });
  }, { prefix: "/v1" });

  registerIntake(app, { pool, config, leadAdsGraph });
  app.register(async (s) => sitesPublicRoutes(s, { pool, ...(config.sites ? { config: config.sites } : {}), ...(config.siteShell ? { shell: config.siteShell } : {}), log: (m) => app.log.warn(m) }));
  app.register(async (s) => membershipsPublicRoutes(s, { pool, ...(config.sites ? { config: config.sites } : {}), ...(config.membershipEmail !== undefined ? { email: config.membershipEmail } : {}), ...(config.authAdmin !== undefined ? { authAdmin: config.authAdmin } : {}) }));

  return app;
}
