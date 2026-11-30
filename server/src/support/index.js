/**
 * Customer support and the suggestions board on the VPS: ports of the `support` callable (functions/src/support/api.js)
 * and the `ideas` callable (functions/src/agency/ideasApi.js). The services are vendored unchanged
 * (vendor/service.cjs, vendor/ideas.cjs, vendor/ideasTeam.cjs, vendor/model.cjs, vendor/suggestionModel.cjs; re-copy
 * with `python server/src/apps/vendor.py <functions/src>`) and run on the apps document store (999_support_ideas.sql).
 *
 *   POST /v1/callables/support  { action, ... }   same actions, answers and error codes as the callable
 *   POST /v1/callables/ideas    { action, ... }
 * Who may call: an active profile that belongs to an agency or a sub-account (assertMember), each person their own
 * requests / posts; the admin_* actions are platform admins only. Per-minute limits in rate_limits, daily limits in
 * support_daily_limits (Firebase: RateLimits documents).
 *
 * Differences on the VPS: screenshots are files on the VPS disk (platform-only paths support/** and suggestions/**,
 * served by /v1/files with a signature); the support e-mails to the agency / platform team are not sent (bell entries
 * are); data from before the cutover is loaded by the importer step `support`.
 */
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { hit } from "../lib/rateLimit.js";
import { getSubAccountDoc, getAgencyDoc, getUserDoc, getPlatformSetting, upsertPlatformSetting } from "../repo/tenancy.js";
import { checkActiveUser } from "../auth/permissions.js";
import { filesConfig, writeBuffer, readBuffer, removeObject, signPath, imageSize } from "../files/store.js";
import { writeAudit } from "../admin/audit.js";

const require = createRequire(import.meta.url);
const { createStore } = require("../apps/docStore.cjs");
const { createNotifier } = require("../apps/fb/notify.cjs");
const SM = require("./vendor/suggestionModel.cjs");
const M = require("./vendor/model.cjs");
const { createSupportService } = require("./vendor/service.cjs");
const { createIdeasService, IdeaError } = require("./vendor/ideas.cjs");
const { createIdeasTeam } = require("./vendor/ideasTeam.cjs");

export const SUPPORT_COLLECTIONS = Object.freeze({
  SupportRequest: "app_support_requests", SupportMessage: "app_support_messages",
  Idea: "app_ideas", IdeaVote: "app_idea_votes", IdeaTag: "app_idea_tags", IdeaComment: "app_idea_comments", IdeaNote: "app_idea_notes",
});

const isPlatformAdmin = (p) => p?.role === "platform_admin" || p?.role === "platformAdmin";
const isAgencyOwner = (p) => ["agency_owner", "agency_admin", "admin", "owner"].includes(p?.role);

class CallError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}

/** The read-only tenancy views the services read (+ the SystemSettings documents they keep). */
function virtuals() {
  const byEq = (filters, field) => filters.find((f) => f.field === field && f.op === "==")?.value;
  const byIn = (filters, field) => filters.find((f) => f.field === field && f.op === "in")?.value;
  return {
    SubAccount: { get: (id, db) => getSubAccountDoc(db, id), query: async () => [] },
    Agency: { get: (id, db) => getAgencyDoc(db, id), query: async () => [] },
    Users: {
      get: (id, db) => getUserDoc(db, id),
      // where("role", "in", [...]) / where("role", "==", r): the platform admins the services tell about new posts
      async query(filters, limit, db) {
        const roles = byIn(filters, "role") || (byEq(filters, "role") ? [byEq(filters, "role")] : null);
        if (!roles) return [];
        const { rows } = await db.query("SELECT id FROM users WHERE role = ANY($1::text[]) ORDER BY id LIMIT $2", [roles.map(String), Math.min(Number(limit) || 50, 200)]);
        const out = [];
        for (const r of rows) { const d = await getUserDoc(db, r.id); if (d) out.push({ ...d, id: r.id }); }
        return out;
      },
    },
    // platform_config (support contact details) and the board's schema marker live in platform_settings
    SystemSettings: {
      get: (id, db) => getPlatformSetting(db, id),
      query: async () => [],
      async write(op, db) {
        if (op.type === "delete") return null;
        const cur = op.merge || op.type === "update" ? (await getPlatformSetting(db, op.id)) || {} : {};
        const { id: _i, updated_at: _u, updated_by: _b, ...rest } = cur; // eslint-disable-line no-unused-vars
        await upsertPlatformSetting(db, op.id, { ...rest, ...(op.data || {}) });
        return null;
      },
    },
    // The hourly "N new ..." bell entries: written through the notifier (staff_notifications, deduplicated by id).
    Notification: { get: async () => null, query: async () => [] },
  };
}

const stores = new WeakMap();
export function supportStore(pool) {
  if (!stores.has(pool)) stores.set(pool, createStore(pool, { collections: SUPPORT_COLLECTIONS, virtual: virtuals(), actor: { type: "system", source: "support" } }));
  return stores.get(pool);
}

/** Daily limit (functions/src/lib/rateLimit.js enforceDailyLimit): refused calls are not counted. */
async function dailyLimit(pool, bucket, key, limit, { cost = 1, message = null } = {}) {
  const { rows } = await pool.query(
    `INSERT INTO support_daily_limits AS l (bucket, key, day, count) VALUES ($1, $2, current_date, $3)
     ON CONFLICT (bucket, key, day) DO UPDATE SET count = l.count + $3 WHERE l.count + $3 <= $4 RETURNING count`,
    [bucket, String(key), cost, limit],
  );
  if (!rows[0] || rows[0].count > limit) {
    if (rows[0]) await pool.query("UPDATE support_daily_limits SET count = count - $3 WHERE bucket = $1 AND key = $2 AND day = current_date", [bucket, String(key), cost]);
    throw new CallError("resource-exhausted", message || `The daily limit of ${limit} is reached. Try again tomorrow.`);
  }
  if (Math.random() < 0.01) pool.query("DELETE FROM support_daily_limits WHERE day < current_date - 2").catch(() => {});
}

async function perMinute(pool, bucket, uid, limit) {
  const r = await hit(pool, bucket, uid, limit);
  if (!r.ok) throw new CallError("resource-exhausted", "That was a lot in a short time. Wait a minute, then try again.");
}

/** functions/src/agency/ideasApi.js assertMember. */
export function assertMember(profile, what = "Suggestions are") {
  if (isPlatformAdmin(profile) || isAgencyOwner(profile)) return;
  const access = profile?.subaccount_access && typeof profile.subaccount_access === "object" ? profile.subaccount_access : {};
  const accounts = [...new Set([...(Array.isArray(profile?.assigned_subaccounts) ? profile.assigned_subaccounts : []), ...Object.keys(access)])];
  if (!profile?.agency_id && !accounts.length) throw new CallError("permission-denied", `${what} for people who belong to an agency or a sub-account.`);
  if (accounts.length && accounts.every((id) => access[id]?.status === "suspended")) throw new CallError("permission-denied", "Your access has been disabled.");
}

/* ---- files: private on the VPS disk ---------------------------------------------------------------------------- */

function supportFiles(cfg) {
  return {
    async save({ path, buffer }) {
      await writeBuffer(cfg, path, buffer, { maxBytes: 8 * 1024 * 1024 });
      return imageSize(buffer) || {};
    },
    read: (path) => readBuffer(cfg, path, { maxBytes: 8 * 1024 * 1024 }),
    remove: (path) => removeObject(cfg, path).catch(() => {}),
  };
}
/** Suggestion screenshots: shown on the board to everyone, as Firebase's token links were: a long-lived signed link. */
function ideaFiles(cfg) {
  return {
    async save({ ideaId, buffer, type, ext }) {
      const path = `suggestions/${ideaId}/${randomUUID()}.${ext}`;
      await writeBuffer(cfg, path, buffer, { maxBytes: 8 * 1024 * 1024 });
      const size = imageSize(buffer) || {};
      const url = cfg.secret ? signPath(cfg, path, { ttlS: 10 * 365 * 86400, absolute: false }).url : null;
      return { path, url, size: buffer.length, width: size.width || null, height: size.height || null, type };
    },
    remove: (path) => removeObject(cfg, path).catch(() => {}),
  };
}

/* ---- the two callables ------------------------------------------------------------------------------------------ */

const SUPPORT_PER_MINUTE = { config: 30, list: 60, get: 90, messages: 60, file: 120, create: 4, reply: 10, solve: 20 };
const SUPPORT_PER_DAY = { create: 5, reply: 60, screenshots: 12 };
const IDEAS_PER_MINUTE = {
  list: 90, similar: 60, popular_tags: 30, get: 90, comments: 60,
  create: 3, update: 10, delete: 10, vote: 60, unvote: 60, follow: 30, unfollow: 30, comment: 6, delete_comment: 20,
};
const IDEAS_PER_DAY = { create: 10, comment: 60, screenshots: 12 };
const IDEAS_BUCKET = { unvote: "vote", unfollow: "follow", popular_tags: "list", comments: "get" };

export function createSupportCallables({ pool, config = {}, env = process.env }) {
  const store = supportStore(pool);
  const notifier = createNotifier(() => store);
  const cfg = config.files || filesConfig(env, config);
  const audit = (entry) => writeAudit(pool, entry).catch(() => null);
  const support = createSupportService({ db: store, notifier, files: supportFiles(cfg), mailer: null, audit });
  const board = createIdeasService({ db: store, notifier, files: ideaFiles(cfg) });
  const team = createIdeasTeam({ db: store, board, audit });
  const day = (bucket, key, limit, opts) => dailyLimit(pool, bucket, key, limit, opts);
  const shotsLimit = (bucket, uid, shots, message) => (shots.length ? day(bucket, uid, SUPPORT_PER_DAY.screenshots, { cost: shots.length, message }) : null);

  const SUPPORT_USER = {
    config: ({ viewer, profile, data }) => support.config({ viewer, profile, data }),
    list: ({ viewer, data }) => support.list({ viewer, data }),
    get: ({ viewer, data }) => support.get({ viewer, requestId: data.requestId }),
    messages: ({ viewer, data }) => support.olderMessages({ viewer, requestId: data.requestId, cursor: data.cursor }),
    async create({ viewer, caller, profile, data, userAgent }) {
      M.cleanRequest(data);
      const shots = SM.decodeScreenshots(data.screenshots);
      await day("support_create", viewer.uid, SUPPORT_PER_DAY.create, { message: `You can send ${SUPPORT_PER_DAY.create} new requests a day. Reply in one of your open requests, or try again tomorrow.` });
      await shotsLimit("support_shots", viewer.uid, shots, `You can add ${SUPPORT_PER_DAY.screenshots} screenshots a day. Send your message without them, or try again tomorrow.`);
      return support.create({ viewer, profile, email: caller.token?.email, userAgent, data, shots });
    },
    async reply({ viewer, profile, data }) {
      M.checkMessage(data.message);
      const shots = SM.decodeScreenshots(data.screenshots);
      await day("support_reply", viewer.uid, SUPPORT_PER_DAY.reply, { message: `You can send ${SUPPORT_PER_DAY.reply} replies a day. Try again tomorrow.` });
      await shotsLimit("support_shots", viewer.uid, shots, `You can add ${SUPPORT_PER_DAY.screenshots} screenshots a day. Send your message without them, or try again tomorrow.`);
      return support.reply({ viewer, profile, requestId: data.requestId, data, shots });
    },
    solve: ({ viewer, data }) => support.solve({ viewer, requestId: data.requestId }),
    file: ({ viewer, data }) => support.file({ viewer, requestId: data.requestId, messageId: data.messageId, fileId: data.fileId }),
  };
  const SUPPORT_TEAM = {
    admin_list: ({ data }) => support.adminList({ data }),
    admin_counts: () => support.adminCounts(),
    admin_people: () => support.adminPeople(),
    admin_get: ({ viewer, data }) => support.adminGet({ viewer, requestId: data.requestId }),
    admin_messages: ({ viewer, data }) => support.adminMessages({ viewer, requestId: data.requestId, cursor: data.cursor }),
    admin_reply: ({ viewer, caller, profile, data }) => support.adminReply({ viewer, caller, profile, requestId: data.requestId, data }),
    admin_note: ({ viewer, caller, profile, data }) => support.adminNote({ viewer, caller, profile, requestId: data.requestId, data }),
    admin_delete_note: ({ caller, data }) => support.adminDeleteNote({ caller, data }),
    admin_update: ({ viewer, caller, data }) => support.adminUpdate({ viewer, caller, requestId: data.requestId, data }),
    admin_export: ({ caller, data }) => support.adminExport({ caller, data }),
  };

  const IDEAS_USER = {
    list: ({ viewer, data }) => board.list({ viewer, data }),
    similar: ({ viewer, data }) => board.similar({ viewer, data }),
    popular_tags: () => board.popularTags(),
    get: ({ viewer, data }) => board.get({ viewer, ideaId: data.ideaId }),
    async create({ viewer, profile, data }) {
      const shots = SM.decodeScreenshots(data.screenshots);
      SM.checkText(data.title, "Title", { min: SM.LIMITS.titleMin, max: SM.LIMITS.titleMax });
      await day("ideas_create", viewer.uid, IDEAS_PER_DAY.create, { message: `You can post ${IDEAS_PER_DAY.create} suggestions a day. Try again tomorrow.` });
      if (shots.length) await day("ideas_shots", viewer.uid, IDEAS_PER_DAY.screenshots, { cost: shots.length, message: `You can add ${IDEAS_PER_DAY.screenshots} screenshots a day. Post without them, or try again tomorrow.` });
      return board.create({ viewer, profile, data, shots });
    },
    update: ({ viewer, data }) => board.update({ viewer, ideaId: data.ideaId, data }),
    delete: ({ viewer, data }) => board.remove({ viewer, ideaId: data.ideaId }),
    vote: ({ viewer, data }) => board.vote({ viewer, ideaId: data.ideaId, up: true }),
    unvote: ({ viewer, data }) => board.vote({ viewer, ideaId: data.ideaId, up: false }),
    follow: ({ viewer, data }) => board.follow({ viewer, ideaId: data.ideaId, on: true }),
    unfollow: ({ viewer, data }) => board.follow({ viewer, ideaId: data.ideaId, on: false }),
    comments: ({ viewer, data }) => board.listComments({ viewer, ideaId: data.ideaId, cursor: data.cursor }),
    async comment({ viewer, profile, data }) {
      await day("ideas_comment", viewer.uid, IDEAS_PER_DAY.comment, { message: `You can write ${IDEAS_PER_DAY.comment} comments a day. Try again tomorrow.` });
      return board.comment({ viewer, profile, ideaId: data.ideaId, body: data.body });
    },
    delete_comment: ({ viewer, caller, data }) => (viewer.isAdmin ? team.removeComment({ viewer, caller, commentId: data.commentId }) : board.removeComment({ viewer, commentId: data.commentId })),
  };
  const IDEAS_TEAM = {
    admin_list: ({ viewer, data }) => team.list({ viewer, data }),
    admin_get: ({ viewer, data }) => team.get({ viewer, ideaId: data.ideaId }),
    admin_counts: () => team.counts(),
    admin_people: () => team.people(),
    admin_update: ({ viewer, caller, data }) => team.update({ viewer, caller, ideaId: data.ideaId, changes: data.changes, note: data.note }),
    set_status: ({ viewer, caller, data }) => team.update({ viewer, caller, ideaId: data.ideaId, changes: { status: SM.LEGACY_STATUS[data.status] || data.status } }),
    admin_reply: ({ viewer, caller, data }) => team.reply({ viewer, caller, ideaId: data.ideaId, body: data.body }),
    admin_note: ({ viewer, caller, profile, data }) => team.note({ viewer, caller, profile, ideaId: data.ideaId, body: data.body }),
    admin_delete_note: ({ caller, data }) => team.removeNote({ caller, noteId: data.noteId }),
    admin_merge: ({ viewer, caller, data }) => team.merge({ viewer, caller, ideaId: data.ideaId, intoId: data.intoId }),
    admin_delete: ({ viewer, caller, data }) => team.remove({ viewer, caller, ideaId: data.ideaId }),
    admin_restore: ({ caller, data }) => team.restore({ caller, ideaId: data.ideaId }),
    admin_export: ({ viewer, caller, data }) => team.exportRows({ viewer, caller, data }),
  };

  async function run(kind, { uid, token, data: raw, userAgent = "" }) {
    const profile = uid ? await getUserDoc(pool, uid) : null;
    const ok = checkActiveUser({ ...(token || {}), uid }, profile);
    if (!ok.ok) throw new CallError(ok.code, ok.message);
    assertMember(profile, kind === "support" ? "Customer support is" : "Suggestions are");
    const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const action = String(data.action || "list");
    const isAdmin = isPlatformAdmin(profile);
    const [USER, TEAM, PM, BUCKET] = kind === "support" ? [SUPPORT_USER, SUPPORT_TEAM, SUPPORT_PER_MINUTE, {}] : [IDEAS_USER, IDEAS_TEAM, IDEAS_PER_MINUTE, IDEAS_BUCKET];
    const fn = Object.hasOwn(USER, action) ? USER[action] : Object.hasOwn(TEAM, action) ? TEAM[action] : null;
    if (!fn) throw new CallError("invalid-argument", `Unknown ${kind} action "${action.slice(0, 40)}".`);
    if (Object.hasOwn(TEAM, action) && !isAdmin) throw new CallError("permission-denied", kind === "support" ? "Only platform admins can open the support inbox." : "Only platform admins can manage suggestions.");
    const limit = PM[BUCKET[action] || action] || PM[action];
    if (limit) await perMinute(pool, `${kind}_${BUCKET[action] || action}`, uid, limit);
    const caller = { uid, token: token || {}, profile };
    try {
      return await fn({ viewer: { uid, isAdmin }, caller, profile, data, userAgent });
    } catch (err) {
      if (err instanceof M.SupportError || err instanceof IdeaError || err?.name === "IdeaError" || err?.name === "SupportError") throw new CallError(err.code, err.message, err.details);
      throw err;
    }
  }
  return { run, store };
}

/** POST /v1/callables/support, /v1/callables/ideas (inside the signed-in /v1 scope). */
export function supportRoutes(api, { pool, HttpError, config = {} }) {
  let calls = null;
  const callables = () => (calls ||= createSupportCallables({ pool, config }));
  const STATUS = { "invalid-argument": 400, "failed-precondition": 412, unauthenticated: 401, "permission-denied": 403, "not-found": 404, "already-exists": 409, "resource-exhausted": 429, aborted: 409, internal: 500 };
  for (const kind of ["support", "ideas"]) {
    api.post(`/callables/${kind}`, { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
      if (!req.uid || req.token?.chat_session) throw new HttpError(401, "unauthenticated", "You must be signed in.");
      try {
        return await callables().run(kind, { uid: req.uid, token: req.token, data: req.body, userAgent: String(req.headers?.["user-agent"] || "") });
      } catch (err) {
        if (err instanceof CallError) {
          return reply.code(STATUS[err.code] || 400).send({ error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) } });
        }
        throw err;
      }
    });
  }
}
