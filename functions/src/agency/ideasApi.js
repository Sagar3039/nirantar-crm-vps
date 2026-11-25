/**
 * The `ideas` callable (suggestions board): who may do what, rate limits, and the action -> service table.
 *
 * Everyone with an active profile who belongs to an agency or a sub-account (admins, staff, viewers), agency owners and
 * platform admins:
 *   list { search, status, category, tag, sort, scope: "mine"|"voted", cursor, limit }  ->  { items, nextCursor }
 *   similar { title, tags, exceptId }      popular_tags {}        get { ideaId }
 *   create { title, body, category, tags, path, version, screenshots: [{ data }] }
 *   update { ideaId, title, body, category, tags, screenshots }   delete { ideaId }        (own post, while New / Under review)
 *   vote | unvote { ideaId }               follow | unfollow { ideaId }
 *   comments { ideaId, cursor }            comment { ideaId, body }                        delete_comment { commentId }
 * Platform admins only (the development team's console):
 *   admin_list, admin_get, admin_counts, admin_people, admin_update { ideaId, changes, note }, admin_reply, admin_note,
 *   admin_delete_note, admin_merge { ideaId, intoId }, admin_delete, admin_restore, admin_export
 *   (set_status { ideaId, status } is kept for the previous site build)
 */
const { HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const rateLimit = require("../lib/rateLimit");
const { writeAudit } = require("../lib/audit");
const M = require("./suggestionModel");
const { createIdeasService, IdeaError } = require("./ideas");
const { createIdeasTeam } = require("./ideasTeam");

/** Screenshots in Cloud Storage: a random name under the post's id, opened through its own unguessable link. */
function screenshotFiles(getBucket) {
  return {
    async save({ ideaId, buffer, type, ext }) {
      const crypto = require("node:crypto");
      const bucket = getBucket();
      const token = crypto.randomUUID();
      const path = `suggestions/${ideaId}/${crypto.randomUUID()}.${ext}`;
      await bucket.file(path).save(buffer, {
        resumable: false,
        contentType: type,
        metadata: { contentType: type, cacheControl: "private, max-age=86400", metadata: { firebaseStorageDownloadTokens: token } },
      });
      const size = require("../media/model").imageSize(buffer) || {};
      return {
        path, url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`,
        size: buffer.length, width: size.width || null, height: size.height || null,
      };
    },
    async remove(path) {
      await getBucket().file(path).delete({ ignoreNotFound: true });
    },
  };
}

let _services = null;
function services() {
  if (!_services) {
    const board = createIdeasService({ db, notifier: require("../lib/notify"), files: screenshotFiles(() => admin.storage().bucket()) });
    _services = { board, team: createIdeasTeam({ db, board, audit: writeAudit }) };
  }
  return _services;
}

/** Per person and minute. Reads are generous (the board searches while somebody types), writes are not. */
const PER_MINUTE = {
  list: 90, similar: 60, popular_tags: 30, get: 90, comments: 60,
  create: 3, update: 10, delete: 10, vote: 60, unvote: 60, follow: 30, unfollow: 30, comment: 6, delete_comment: 20,
};
const PER_DAY = { create: 10, comment: 60, screenshots: 12 };
const BUCKET = { unvote: "vote", unfollow: "follow", popular_tags: "list", comments: "get" };

/**
 * Anyone who works in the CRM. People whose access to every sub-account was disabled are treated as suspended.
 * `what` starts the sentence somebody else reads (the support callable uses this check too).
 */
function assertMember(profile, what = "Suggestions are") {
  if (guard.isPlatformAdmin(profile) || guard.isAgencyOwner(profile)) return;
  const access = profile.subaccount_access && typeof profile.subaccount_access === "object" ? profile.subaccount_access : {};
  const accounts = [...new Set([...(Array.isArray(profile.assigned_subaccounts) ? profile.assigned_subaccounts : []), ...Object.keys(access)])];
  if (!profile.agency_id && !accounts.length) {
    throw new HttpsError("permission-denied", `${what} for people who belong to an agency or a sub-account.`);
  }
  if (accounts.length && accounts.every((id) => access[id]?.status === "suspended")) {
    throw new HttpsError("permission-denied", "Your access has been disabled.");
  }
}

async function limitRate(action, uid) {
  const perMinute = PER_MINUTE[action];
  if (!perMinute) return;
  try {
    await rateLimit.enforceRateLimit(`ideas_${BUCKET[action] || action}`, uid, PER_MINUTE[BUCKET[action]] || perMinute);
  } catch (err) {
    if (err?.code === "resource-exhausted") throw new HttpsError("resource-exhausted", "That was a lot in a short time. Wait a minute, then try again.");
    throw err;
  }
}

const USER_ACTIONS = {
  list: ({ board, viewer, data }) => board.list({ viewer, data }),
  similar: ({ board, viewer, data }) => board.similar({ viewer, data }),
  popular_tags: ({ board }) => board.popularTags(),
  get: ({ board, viewer, data }) => board.get({ viewer, ideaId: data.ideaId }),
  async create({ board, viewer, profile, data }) {
    const shots = M.decodeScreenshots(data.screenshots);
    // Nothing that will be refused anyway is counted against the day.
    M.checkText(data.title, "Title", { min: M.LIMITS.titleMin, max: M.LIMITS.titleMax });
    await rateLimit.enforceDailyLimit("ideas_create", viewer.uid, PER_DAY.create, { message: `You can post ${PER_DAY.create} suggestions a day. Try again tomorrow.` });
    if (shots.length) {
      await rateLimit.enforceDailyLimit("ideas_shots", viewer.uid, PER_DAY.screenshots, { cost: shots.length, message: `You can add ${PER_DAY.screenshots} screenshots a day. Post without them, or try again tomorrow.` });
    }
    return board.create({ viewer, profile, data, shots });
  },
  update: ({ board, viewer, data }) => board.update({ viewer, ideaId: data.ideaId, data }),
  delete: ({ board, viewer, data }) => board.remove({ viewer, ideaId: data.ideaId }),
  vote: ({ board, viewer, data }) => board.vote({ viewer, ideaId: data.ideaId, up: true }),
  unvote: ({ board, viewer, data }) => board.vote({ viewer, ideaId: data.ideaId, up: false }),
  follow: ({ board, viewer, data }) => board.follow({ viewer, ideaId: data.ideaId, on: true }),
  unfollow: ({ board, viewer, data }) => board.follow({ viewer, ideaId: data.ideaId, on: false }),
  comments: ({ board, viewer, data }) => board.listComments({ viewer, ideaId: data.ideaId, cursor: data.cursor }),
  async comment({ board, viewer, profile, data }) {
    await rateLimit.enforceDailyLimit("ideas_comment", viewer.uid, PER_DAY.comment, { message: `You can write ${PER_DAY.comment} comments a day. Try again tomorrow.` });
    return board.comment({ viewer, profile, ideaId: data.ideaId, body: data.body });
  },
  delete_comment: ({ board, team, viewer, caller, data }) => (viewer.isAdmin
    ? team.removeComment({ viewer, caller, commentId: data.commentId })
    : board.removeComment({ viewer, commentId: data.commentId })),
};

const TEAM_ACTIONS = {
  admin_list: ({ team, viewer, data }) => team.list({ viewer, data }),
  admin_get: ({ team, viewer, data }) => team.get({ viewer, ideaId: data.ideaId }),
  admin_counts: ({ team }) => team.counts(),
  admin_people: ({ team }) => team.people(),
  admin_update: ({ team, viewer, caller, data }) => team.update({ viewer, caller, ideaId: data.ideaId, changes: data.changes, note: data.note }),
  set_status: ({ team, viewer, caller, data }) => team.update({ viewer, caller, ideaId: data.ideaId, changes: { status: M.LEGACY_STATUS[data.status] || data.status } }),
  admin_reply: ({ team, viewer, caller, data }) => team.reply({ viewer, caller, ideaId: data.ideaId, body: data.body }),
  admin_note: ({ team, viewer, caller, profile, data }) => team.note({ viewer, caller, profile, ideaId: data.ideaId, body: data.body }),
  admin_delete_note: ({ team, caller, data }) => team.removeNote({ caller, noteId: data.noteId }),
  admin_merge: ({ team, viewer, caller, data }) => team.merge({ viewer, caller, ideaId: data.ideaId, intoId: data.intoId }),
  admin_delete: ({ team, viewer, caller, data }) => team.remove({ viewer, caller, ideaId: data.ideaId }),
  admin_restore: ({ team, caller, data }) => team.restore({ caller, ideaId: data.ideaId }),
  admin_export: ({ team, viewer, caller, data }) => team.exportRows({ viewer, caller, data }),
};

async function handleIdeas(request) {
  const caller = await guard.requireActiveUser(request);
  assertMember(caller.profile);
  const data = request.data && typeof request.data === "object" ? request.data : {};
  const action = String(data.action || "list");
  const isAdmin = guard.isPlatformAdmin(caller.profile);
  const viewer = { uid: caller.uid, isAdmin };
  const run = Object.hasOwn(USER_ACTIONS, action) ? USER_ACTIONS[action] : Object.hasOwn(TEAM_ACTIONS, action) ? TEAM_ACTIONS[action] : null;
  if (!run) throw new HttpsError("invalid-argument", `Unknown ideas action "${action.slice(0, 40)}".`);
  if (Object.hasOwn(TEAM_ACTIONS, action) && !isAdmin) throw new HttpsError("permission-denied", "Only platform admins can manage suggestions.");
  await limitRate(action, caller.uid);
  try {
    return await run({ ...services(), viewer, caller, profile: caller.profile, data });
  } catch (err) {
    if (err instanceof IdeaError || err?.name === "IdeaError") throw new HttpsError(err.code, err.message, err.details);
    throw err;
  }
}

module.exports = { handleIdeas, screenshotFiles, assertMember };
