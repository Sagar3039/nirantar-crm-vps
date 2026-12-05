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
 * E-mails (./mail.js), as on Firebase: a new request goes to the support address and a copy to the requester (the
 * service's `mailer`); answers, status changes and suggestion updates are queued per person as NotificationEmail
 * documents (app_notification_emails) by the notifier, with the person's e-mail switches, and sent by the worker every
 * minute (startSupportMailWorker) with the Firebase template and digest window. Bell entries: staff_notifications.
 *
 * Differences on the VPS: screenshots are files on the VPS disk (platform-only paths support/** and suggestions/**,
 * served by /v1/files with a signature). Suggestion screenshots of posts from before the cutover carry an unsigned
 * /api/v1/files/suggestions/... link (the importer rewrote the Firebase token link): every `ideas` answer re-signs
 * such links (signShots), so they show from the storage mirror (migration/importer/files-to-vps.sh copies support/
 * and suggestions/ with the rest of the bucket). Data from before the cutover is loaded by the importer step `support`.
 *
 * Data rights (src/billing/accountDeletion.js): eraseLoginFromSupport(pool, uid) = support/erasure.js +
 * agency/ideasErasure.js (vendored) for a deleted login; a purged sub-account's requests, messages and queued e-mails
 * go with its other rows (sub_account_id), its screenshots with the support/<accountId>/ folder.
 */
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { hit } from "../lib/rateLimit.js";
import { getSubAccountDoc, getAgencyDoc, getUserDoc, getPlatformSetting, upsertPlatformSetting } from "../repo/tenancy.js";
import { checkActiveUser } from "../auth/permissions.js";
import { filesConfig, writeBuffer, readBuffer, removeObject, signPath, imageSize } from "../files/store.js";
import { writeAudit } from "../admin/audit.js";
import { createMarketingContext } from "../email/register.js";
import { supportMailer, notificationSender } from "./mail.js";
import { afterSupportAction, beforeSupportAction, deskCallables, getDesk } from "./deskApi.js";
import { DeskError } from "./desk/model.js";
import { getKb, kbCallables } from "./kbApi.js";
import { KbError } from "./kb/model.js";

const require = createRequire(import.meta.url);
const { createStore } = require("../apps/docStore.cjs");
const { createNotifier } = require("../apps/fb/notify.cjs");
const SM = require("./vendor/suggestionModel.cjs");
const M = require("./vendor/model.cjs");
const { createSupportService } = require("./vendor/service.cjs");
const { createIdeasService, IdeaError } = require("./vendor/ideas.cjs");
const { createIdeasTeam } = require("./vendor/ideasTeam.cjs");
const { eraseUserFromSupport } = require("./vendor/erasure.cjs");
const { eraseUserFromIdeas } = require("./vendor/ideasErasure.cjs");
const { createNotificationMailer } = require("../apps/fb/notifyEmail.cjs");
const { appOrigin } = require("../apps/fb/appUrls.cjs");

export const SUPPORT_COLLECTIONS = Object.freeze({
  SupportRequest: "app_support_requests", SupportMessage: "app_support_messages",
  Idea: "app_ideas", IdeaVote: "app_idea_votes", IdeaTag: "app_idea_tags", IdeaComment: "app_idea_comments", IdeaNote: "app_idea_notes",
  NotificationEmail: "app_notification_emails", // lib/notifyEmail.js queue (999s_support_mail_deletion.sql)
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
    // Bell entries (staff_notifications): the hourly "N new ..." entries are read and raised in place; erasure.js
    // deletes the entries of a request (record_id). New entries are written through the notifier.
    Notification: notificationVirtual(),
  };
}

const NOTIFICATION_FIELDS = ["title", "body", "link", "record_id", "sub_account_id", "read"];
const asNotification = (r) => (r ? {
  id: r.id, user_id: r.user_id, sub_account_id: r.sub_account_id, sub_account_name: r.sub_account_name, agency_id: r.agency_id, type: r.type, title: r.title,
  body: r.body, link: r.link, record_id: r.record_id, contact_id: r.contact_id, read: r.read, created_at: r.created_at?.toISOString?.() || r.created_at,
} : null);
/** Firestore `Notification` over staff_notifications, for the support / board entries only (types support_* / suggestion_*). */
function notificationVirtual() {
  const OURS = "(type LIKE 'support%' OR type LIKE 'suggestion%')";
  return {
    async get(id, db) {
      const { rows } = await db.query(`SELECT * FROM staff_notifications WHERE id = $1 AND ${OURS}`, [String(id)]);
      return asNotification(rows[0]);
    },
    async query(filters, limit, db) {
      const eq = (f) => filters.find((x) => x.field === f && x.op === "==")?.value;
      const rec = eq("record_id");
      if (rec === undefined || filters.some((x) => !["record_id", "user_id"].includes(x.field) || x.op !== "==")) return [];
      const uid = eq("user_id");
      const { rows } = await db.query(
        `SELECT * FROM staff_notifications WHERE record_id = $1 AND ($2::text IS NULL OR user_id = $2) AND ${OURS} ORDER BY created_at LIMIT $3`,
        [String(rec), uid === undefined ? null : String(uid), Math.min(Number(limit) || 200, 1000)],
      );
      return rows.map(asNotification);
    },
    async write(op, db) {
      if (op.type === "delete") {
        await db.query(`DELETE FROM staff_notifications WHERE id = $1 AND ${OURS}`, [String(op.id)]);
        return null;
      }
      const data = op.data || {};
      const keys = NOTIFICATION_FIELDS.filter((k) => Object.hasOwn(data, k));
      if (!keys.length) return null;
      const sets = keys.map((k, i) => `${k} = $${i + 2}`);
      await db.query(`UPDATE staff_notifications SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND ${OURS}`,
        [String(op.id), ...keys.map((k) => (k === "read" ? data[k] === true : data[k] ?? null))]);
      return null;
    },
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

/**
 * Suggestion screenshots stored before the cutover: the importer turned their Firebase token links into unsigned
 * /api/v1/files/suggestions/... links, which /v1/files serves to platform admins only. In every `ideas` answer such a
 * screenshot ({ path: "suggestions/...", url without a signature }) gets a long-lived signed link, as new ones have.
 */
export function signShots(value, cfg, depth = 0) {
  if (!cfg?.secret || depth > 8 || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (const x of value) signShots(x, cfg, depth + 1);
    return value;
  }
  if (typeof value.url === "string" && !/[?&]sig=/.test(value.url)) {
    // The answers show { url } only; the stored documents also carry { path }.
    let p = typeof value.path === "string" ? value.path : null;
    const m = !p && /^(?:https?:\/\/[^/]+)?(?:\/api)?\/v1\/files\/(suggestions\/[^?#]+)$/.exec(value.url);
    if (m) { try { p = m[1].split("/").map(decodeURIComponent).join("/"); } catch { p = null; } }
    if (p && p.startsWith("suggestions/") && !p.split("/").includes("..")) value.url = signPath(cfg, p, { ttlS: 10 * 365 * 86400, absolute: false }).url;
  }
  for (const x of Object.values(value)) if (x && typeof x === "object") signShots(x, cfg, depth + 1);
  return value;
}

/** The e-mail service of the support callables: config.supportEmail (tests), else the VPS send path (null without SES). */
export function emailOf(pool, config, env) {
  if (config.supportEmail !== undefined) return config.supportEmail;
  try {
    return createMarketingContext({ pool, config, env }).email;
  } catch {
    return null;
  }
}

/* ---- the two callables ------------------------------------------------------------------------------------------ */

const SUPPORT_PER_MINUTE = { config: 30, list: 60, get: 90, messages: 60, file: 120, create: 4, reply: 10, solve: 20 };
const SUPPORT_PER_DAY = { create: 5, reply: 60, screenshots: 12 };
// The desk actions (deskApi.js): reads share one bucket, writes another; CSAT and entitlement have their own.
// Help center (kbApi.js): reading shares "kb", the assistant "bot", the hand-off to a case "bot_handoff".
const deskBucket = (a) => (a === "csat" || a === "entitlement" ? a
  : /^desk_(counts|queue|case|reports|settings|entitlements|agents|macros|kb_list|kb_get|kb_taxonomy|kb_reports)$/.test(a) ? "desk_read"
  : a.startsWith("desk_") ? "desk_write"
  : a.startsWith("kb_") ? "kb"
  : a === "bot_ask" || a === "bot_feedback" ? "bot"
  : a === "bot_handoff" ? "bot_handoff" : undefined);
const DESK_BUCKET = new Proxy({}, { get: (_, a) => (typeof a === "string" ? deskBucket(a) : undefined) });
Object.assign(SUPPORT_PER_MINUTE, { desk_read: 180, desk_write: 90, csat: 10, entitlement: 30, kb: 120, bot: 12, bot_handoff: 4 });
const IDEAS_PER_MINUTE = {
  list: 90, similar: 60, popular_tags: 30, get: 90, comments: 60,
  create: 3, update: 10, delete: 10, vote: 60, unvote: 60, follow: 30, unfollow: 30, comment: 6, delete_comment: 20,
};
const IDEAS_PER_DAY = { create: 10, comment: 60, screenshots: 12 };
const IDEAS_BUCKET = { unvote: "vote", unfollow: "follow", popular_tags: "list", comments: "get" };

export function createSupportCallables({ pool, config = {}, env = process.env }) {
  const store = supportStore(pool);
  const notifier = createNotifier(() => store, { queueEmails: true });
  const cfg = config.files || filesConfig(env, config);
  const audit = (entry) => writeAudit(pool, entry).catch(() => null);
  const mailer = supportMailer({ email: emailOf(pool, config, env), env });
  // The support desk acknowledges a new case itself, quoting the SLA (desk/events.js): the vendored copy to the
  // requester ("We got your request") is left out; the copy to the support address stays.
  const vendorMailer = mailer ? (m) => (m?.title === "We got your request" ? Promise.resolve() : mailer(m)) : null;
  const support = createSupportService({ db: store, notifier, files: supportFiles(cfg), mailer: vendorMailer, audit });
  const desk = getDesk(pool, { config, env });
  const DESK = deskCallables({ desk, support });
  const { kb, bot } = getKb(pool, { config, env });
  const KB = kbCallables({ kb, bot, desk, pool, day: (bucket, key, limit, opts) => dailyLimit(pool, bucket, key, limit, opts) });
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
    const [USER, TEAM, PM, BUCKET] = kind === "support"
      ? [{ ...SUPPORT_USER, ...DESK.USER, ...KB.USER }, { ...SUPPORT_TEAM, ...DESK.TEAM, ...KB.TEAM }, SUPPORT_PER_MINUTE, DESK_BUCKET]
      : [IDEAS_USER, IDEAS_TEAM, IDEAS_PER_MINUTE, IDEAS_BUCKET];
    const fn = Object.hasOwn(USER, action) ? USER[action] : Object.hasOwn(TEAM, action) ? TEAM[action] : null;
    if (!fn) throw new CallError("invalid-argument", `Unknown ${kind} action "${action.slice(0, 40)}".`);
    if (Object.hasOwn(TEAM, action) && !isAdmin) throw new CallError("permission-denied", kind === "support" ? "Only platform admins can open the support inbox." : "Only platform admins can manage suggestions.");
    const limit = PM[BUCKET[action] || action] || PM[action];
    if (limit) await perMinute(pool, `${kind}_${BUCKET[action] || action}`, uid, limit);
    const caller = { uid, token: token || {}, profile };
    try {
      if (kind === "support") await beforeSupportAction(desk, action, { uid, profile, data, isAdmin });
      const out = await fn({ viewer: { uid, isAdmin }, caller, profile, data, userAgent });
      if (kind === "ideas") return signShots(out, cfg);
      const extra = await afterSupportAction(desk, action, { uid, profile, data, out });
      // The support form showed help articles and was sent anyway: that visit counts as a case, not a deflection.
      if (action === "create" && data.kbSession && out?.request?.id) await kb.markCase(String(data.kbSession), uid, out.request.id).catch(() => null);
      return extra ? { ...out, ...extra } : out;
    } catch (err) {
      if (err instanceof DeskError || err instanceof KbError) throw new CallError(err.code, err.message, err.details);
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

/* ---- e-mails waiting in the queue (the minute job of functions/src/lib/notifyEmail.js) ---------------------------- */

/** Sends what is waiting in app_notification_emails once. -> notifyEmail flush() counts. */
export function flushSupportEmails(pool, { email, env = process.env, now } = {}) {
  const mailer = createNotificationMailer({
    db: supportStore(pool), send: notificationSender({ email }), appOrigin: () => appOrigin(env), ...(now ? { now } : {}),
    logger: { warn: (m) => console.warn(m), error: (m) => console.error(m), info: () => {} },
  });
  return mailer.flush();
}

/** Worker: queued support / suggestion e-mails every minute; sent or expired documents removed after 14 days (Firestore TTL). */
export function startSupportMailWorker(pool, { config = {}, env = process.env, log = () => {} } = {}) {
  const email = emailOf(pool, config, env);
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const out = await flushSupportEmails(pool, { email, env });
      if (out.emails || out.failed) log(`[support] notification e-mails ${JSON.stringify(out)}`);
    } catch (err) {
      log(`[support] notification e-mails failed: ${err.message}`);
    } finally {
      busy = false;
    }
  };
  const tidy = () => pool.query("DELETE FROM app_notification_emails WHERE doc ? 'expires_at' AND (doc->>'expires_at')::timestamptz < now()").catch((e) => log(`[support] tidy: ${e.message}`));
  const t1 = setInterval(tick, 60000);
  const t2 = setInterval(tidy, 60 * 60000);
  t1.unref?.();
  t2.unref?.();
  return { tick, stop() { clearInterval(t1); clearInterval(t2); } };
}

/* ---- data rights: a deleted login leaves support and the suggestions board ---------------------------------------- */

/**
 * support/erasure.js + agency/ideasErasure.js on the VPS rows, plus the person's queued notification e-mails. Safe to
 * repeat (finds nothing the second time). A screenshot that cannot be removed fails the call (the caller repeats it).
 */
export async function eraseLoginFromSupport(pool, uid, { files = null, env = process.env } = {}) {
  if (!uid || typeof uid !== "string") return { ideas: null, support: null, notification_emails: 0 };
  const store = supportStore(pool);
  const cfg = files || filesConfig(env);
  const removeFile = cfg?.dir ? (path) => removeObject(cfg, path) : null;
  const ideas = await eraseUserFromIdeas(store, uid, { removeFile });
  const support = await eraseUserFromSupport(store, uid, { removeFile });
  const mails = await pool.query("DELETE FROM app_notification_emails WHERE doc->>'user_id' = $1", [uid]);
  // Their cases go with their requests (timeline, SLA clocks and e-mail ids by ON DELETE CASCADE).
  const cases = await pool.query("DELETE FROM support_cases WHERE requester_uid = $1", [uid]);
  // Help center: their votes, support-form visits and assistant conversations; their searches lose the uid.
  const help = await getKb(pool, { env }).kb.eraseLogin(uid);
  return { ideas, support, notification_emails: mails.rowCount, cases: cases.rowCount, help };
}
