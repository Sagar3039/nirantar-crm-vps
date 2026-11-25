/**
 * The `support` callable (us-west1): customer support requests. Who may do what, rate limits, action -> service table.
 *
 * Everyone with an active profile who belongs to an agency or a sub-account (admins, staff, viewers), agency owners and
 * platform admins, about their OWN requests only:
 *   config { accountId }  ->  { agency: { name, email } | null, nirantar: { email, phone, whatsapp, help_url, hours } | null, unread }
 *   list { cursor, limit }  ->  { items, nextCursor, unread }      get { requestId }      messages { requestId, cursor }
 *   create { topic, subject, message, accountId, path, version, screenshots: [{ data }] }
 *   reply { requestId, message, screenshots }      solve { requestId }
 *   file { requestId, messageId, fileId }  ->  { type, data }      (a screenshot; platform admins: of any request)
 * Platform admins only (the inbox at /platform/support):
 *   admin_list, admin_counts, admin_people, admin_get, admin_messages, admin_reply { requestId, message, solve },
 *   admin_note { requestId, body }, admin_delete_note { noteId }, admin_update { requestId, changes }, admin_export
 *
 * The page path (ids stripped), the app build and the browser are recorded with a new request.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { admin, db } = require("../lib/admin");
const guard = require("../lib/guard");
const rateLimit = require("../lib/rateLimit");
const { writeAudit } = require("../lib/audit");
const { assertMember } = require("../agency/ideasApi");
const { decodeScreenshots } = require("../agency/suggestionModel");
const M = require("./model");
const { createSupportService } = require("./service");

/** Screenshots: private objects, no download token, no public link. Read back only by this function. */
function privateFiles(getBucket) {
  return {
    async save({ path, buffer, type }) {
      await getBucket().file(path).save(buffer, { resumable: false, contentType: type, metadata: { contentType: type, cacheControl: "private, no-store" } });
      return require("../media/model").imageSize(buffer) || {};
    },
    async read(path) {
      const [buffer] = await getBucket().file(path).download();
      return buffer;
    },
    async remove(path) {
      await getBucket().file(path).delete({ ignoreNotFound: true });
    },
  };
}

/** From the platform's own sender, when there is one. The text is people's own: escaped, never markup. */
async function mailSupportAddress({ to, requestId, subject, lines, replyTo }) {
  const { platformEmailSettings, sendEmailInternal } = require("../email");
  if (!(await platformEmailSettings())) return;
  const { escapeHtml } = require("../lib/emailSafety");
  const url = require("../lib/appUrls").appUrl(`/platform/support?r=${requestId}`);
  await sendEmailInternal({
    to, subject, platformSender: true, disableTracking: true, ...(replyTo ? { replyTo } : {}),
    text: [...lines, "", `Answer it in the support inbox: ${url}`].join("\n"),
    html: `<div style="font-family: sans-serif; line-height: 1.6; color: #333;">${lines.map(escapeHtml).join("<br/>")}<br/><br/><a href="${escapeHtml(url)}">Answer it in the support inbox</a></div>`,
  });
}

let _service = null;
function service() {
  if (!_service) {
    _service = createSupportService({
      db, notifier: require("../lib/notify"), files: privateFiles(() => admin.storage().bucket()), mailer: mailSupportAddress, audit: writeAudit,
    });
  }
  return _service;
}

/** Per person and minute. */
const PER_MINUTE = { config: 30, list: 60, get: 90, messages: 60, file: 120, create: 4, reply: 10, solve: 20 };
const PER_DAY = { create: 5, reply: 60, screenshots: 12 };

async function limitRate(action, uid) {
  if (!PER_MINUTE[action]) return;
  try {
    await rateLimit.enforceRateLimit(`support_${action}`, uid, PER_MINUTE[action]);
  } catch (err) {
    if (err?.code === "resource-exhausted") throw new HttpsError("resource-exhausted", "That was a lot in a short time. Wait a minute, then try again.");
    throw err;
  }
}

async function countScreenshots(uid, shots) {
  if (!shots.length) return;
  await rateLimit.enforceDailyLimit("support_shots", uid, PER_DAY.screenshots, { cost: shots.length, message: `You can add ${PER_DAY.screenshots} screenshots a day. Send your message without them, or try again tomorrow.` });
}

const userAgentOf = (request) => String(request?.rawRequest?.headers?.["user-agent"] || "");

const USER_ACTIONS = {
  config: ({ s, viewer, profile, data }) => s.config({ viewer, profile, data }),
  list: ({ s, viewer, data }) => s.list({ viewer, data }),
  get: ({ s, viewer, data }) => s.get({ viewer, requestId: data.requestId }),
  messages: ({ s, viewer, data }) => s.olderMessages({ viewer, requestId: data.requestId, cursor: data.cursor }),
  async create({ s, viewer, caller, profile, data, request }) {
    // Nothing that will be refused anyway is counted against the day.
    M.cleanRequest(data);
    const shots = decodeScreenshots(data.screenshots);
    await rateLimit.enforceDailyLimit("support_create", viewer.uid, PER_DAY.create, { message: `You can send ${PER_DAY.create} new requests a day. Reply in one of your open requests, or try again tomorrow.` });
    await countScreenshots(viewer.uid, shots);
    return s.create({ viewer, profile, email: caller.token?.email, userAgent: userAgentOf(request), data, shots });
  },
  async reply({ s, viewer, profile, data }) {
    M.checkMessage(data.message);
    const shots = decodeScreenshots(data.screenshots);
    await rateLimit.enforceDailyLimit("support_reply", viewer.uid, PER_DAY.reply, { message: `You can send ${PER_DAY.reply} replies a day. Try again tomorrow.` });
    await countScreenshots(viewer.uid, shots);
    return s.reply({ viewer, profile, requestId: data.requestId, data, shots });
  },
  solve: ({ s, viewer, data }) => s.solve({ viewer, requestId: data.requestId }),
  file: ({ s, viewer, data }) => s.file({ viewer, requestId: data.requestId, messageId: data.messageId, fileId: data.fileId }),
};

const TEAM_ACTIONS = {
  admin_list: ({ s, data }) => s.adminList({ data }),
  admin_counts: ({ s }) => s.adminCounts(),
  admin_people: ({ s }) => s.adminPeople(),
  admin_get: ({ s, viewer, data }) => s.adminGet({ viewer, requestId: data.requestId }),
  admin_messages: ({ s, viewer, data }) => s.adminMessages({ viewer, requestId: data.requestId, cursor: data.cursor }),
  admin_reply: ({ s, viewer, caller, profile, data }) => s.adminReply({ viewer, caller, profile, requestId: data.requestId, data }),
  admin_note: ({ s, viewer, caller, profile, data }) => s.adminNote({ viewer, caller, profile, requestId: data.requestId, data }),
  admin_delete_note: ({ s, caller, data }) => s.adminDeleteNote({ caller, data }),
  admin_update: ({ s, viewer, caller, data }) => s.adminUpdate({ viewer, caller, requestId: data.requestId, data }),
  admin_export: ({ s, caller, data }) => s.adminExport({ caller, data }),
};

async function handleSupport(request) {
  const caller = await guard.requireActiveUser(request);
  assertMember(caller.profile, "Customer support is");
  const data = request.data && typeof request.data === "object" ? request.data : {};
  const action = String(data.action || "list");
  const isAdmin = guard.isPlatformAdmin(caller.profile);
  const run = Object.hasOwn(USER_ACTIONS, action) ? USER_ACTIONS[action] : Object.hasOwn(TEAM_ACTIONS, action) ? TEAM_ACTIONS[action] : null;
  if (!run) throw new HttpsError("invalid-argument", `Unknown support action "${action.slice(0, 40)}".`);
  if (Object.hasOwn(TEAM_ACTIONS, action) && !isAdmin) throw new HttpsError("permission-denied", "Only platform admins can open the support inbox.");
  await limitRate(action, caller.uid);
  try {
    return await run({ s: service(), viewer: { uid: caller.uid, isAdmin }, caller, profile: caller.profile, data, request });
  } catch (err) {
    if (err instanceof M.SupportError || err?.name === "IdeaError") throw new HttpsError(err.code, err.message, err.details);
    throw err;
  }
}

// A thread with screenshots opens with a few calls at once, each instance serves one: a little above the default of 2.
const support = onCall({ maxInstances: 3 }, handleSupport);

module.exports = { support, handleSupport, privateFiles, mailSupportAddress };
