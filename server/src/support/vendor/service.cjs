/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/support/service.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Customer support: requests people send from "Customer Support" and the team's inbox (/platform/support). Only the
 * `support` callable (api.js) reads and writes these collections; firestore.rules refuses every browser access.
 *
 *   SupportRequest/{id}   one request. The requester sees: topic, subject, status, dates, how many messages, unread.
 *                         Team only: requester { name, email, role }, agency / sub-account, priority, assignee,
 *                         page_path, app_version, browser. Server only: created_by, keywords, dup_key.
 *   SupportMessage/{id}   the thread: { request_id, kind, internal, body, files, created_by, created_by_name, created_at }
 *                         kind "user" | "team" | "status" (a change of status, with `status` and `by`) | "note".
 *                         Notes are the team's own (internal: true): no query made for a requester can return one.
 *
 * A request is private to the person who sent it: not to their agency, not to their admins. To anybody else it does not
 * exist ("not-found"). Platform admins read all of them, through the team's actions only.
 *
 * Screenshots are private files in Cloud Storage (support/{sub-account or ~}/{request}/..., no download link): they are
 * read through the `file` action, which checks the same access each time.
 */
const crypto = require("node:crypto");
const guard = require("../guardShim.cjs") /* VPS: was ../lib/guard */;
const S = require("./suggestionModel.cjs") /* VPS: was ../agency/suggestionModel */;
const M = require("./model.cjs") /* VPS: was ./model */;

const { SupportError, bad, LIMITS } = M;

const PAGE = 50;
const LIST_PAGE = 20;
const SCAN_BATCH = 60;
const MAX_SCAN = 600;
const SEARCH_CANDIDATES = 200;
const EXPORT_MAX = 2000;
const DUPLICATE_MS = 10 * 60 * 1000;
const MAIL_TIMEOUT_MS = 8000;
const ADMIN_ROLES = ["platform_admin", "platformAdmin"];

const idOk = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const notFound = () => new SupportError("not-found", "This request no longer exists.");
/** Folder of a request's screenshots; a sub-account's folder is deleted with the sub-account (billing/lifecycle.js). */
const folderOf = (requestId, subAccountId) => `support/${idOk(subAccountId) ? subAccountId : "~"}/${requestId}`;

function withTimeout(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function createSupportService({ db, now = () => Date.now(), notifier = null, files = null, mailer = null, audit = async () => {} }) {
  const col = (n) => db.collection(n);
  const requests = () => col("SupportRequest");
  const messages = () => col("SupportMessage");
  const iso = (ms = now()) => new Date(ms).toISOString();

  // ------------------------------------------------------------------ what people see ----

  /** What the requester sees of their own request. Nothing the team keeps for itself. */
  const present = (d) => ({
    id: d.id, ref: M.refOf(d.id), topic: d.topic, subject: d.subject, status: d.status, unread: d.user_unread === true,
    message_count: Number(d.message_count) || 0, last_from: d.last_from || "user", created_at: d.created_at, updated_at: d.updated_at,
  });

  const presentFiles = (list) => (list || []).map((f) => ({ id: f.id, type: f.type, size: f.size || 0, width: f.width || null, height: f.height || null }));

  function presentMessage(m, viewer) {
    const team = m.kind === "team" || m.kind === "note";
    return {
      id: m.id, kind: m.kind, body: m.body || "", team, mine: Boolean(m.created_by) && m.created_by === viewer.uid,
      author: S.publicName(m.created_by_name) || (team ? M.TEAM_NAME : ""),
      ...(m.kind === "status" ? { status: m.status, by: m.by } : {}),
      files: presentFiles(m.files), created_at: m.created_at,
    };
  }

  /** A row of the team's inbox: also who sent it and from where, so the team can help. */
  const row = (d) => ({
    ...present(d), unread: d.team_unread === true, requester: { name: d.requester?.name || "", email: d.requester?.email || "", role: d.requester?.role || "" },
    agency_name: d.agency_name || "", sub_account_id: d.sub_account_id || null, sub_account_name: d.sub_account_name || "",
    priority: d.priority || null, assignee: d.assignee || null, assignee_name: d.assignee_name || "",
    page_path: d.page_path || "", app_version: d.app_version || "", browser: d.browser || "", solved_at: d.solved_at || null,
  });

  async function load(requestId) {
    if (!idOk(requestId)) throw bad("Choose a request.");
    const snap = await requests().doc(requestId).get();
    if (!snap.exists) throw notFound();
    return { id: requestId, ...snap.data() };
  }
  /** Somebody's own request. Anybody else's does not exist, whoever asks. */
  const assertOwn = (d, viewer) => { if (!d.created_by || d.created_by !== viewer.uid) throw notFound(); };
  async function loadOwn(requestId, viewer) {
    const d = await load(requestId);
    assertOwn(d, viewer);
    return d;
  }

  /** One page of a thread, newest page first, oldest message first inside it. Notes only with `internal`. */
  async function thread({ requestId, viewer, cursor = null, internal = false }) {
    let q = messages().where("request_id", "==", requestId);
    if (!internal) q = q.where("internal", "==", false);
    q = q.orderBy("created_at", "desc").orderBy("__name__", "desc");
    const after = S.decodeCursor(cursor);
    if (after) q = q.startAfter(after[0], after[1]);
    const snap = await q.limit(PAGE + 1).get();
    const docs = snap.docs.slice(0, PAGE);
    const last = docs[docs.length - 1];
    return {
      items: docs.map((s) => ({ id: s.id, ...s.data() })).filter((m) => internal || (m.internal === false && m.kind !== "note")).map((m) => presentMessage(m, viewer)).reverse(),
      nextCursor: snap.docs.length > PAGE ? S.encodeCursor([last.data().created_at, last.id]) : null,
    };
  }

  // ------------------------------------------------------------------ where somebody is ----

  /** The sub-account they write from (only one they may open) and its agency, else their own agency. */
  async function placeOf({ viewer, profile, accountId }) {
    let sub = null;
    if (idOk(accountId)) {
      const s = await col("SubAccount").doc(accountId).get();
      const found = s.exists ? { id: accountId, ...s.data() } : null;
      if (found && guard.canReachSubAccount(profile, found, viewer.uid)) sub = found;
    }
    const agencyId = sub?.agency_id || profile?.agency_id || null;
    const a = idOk(agencyId) ? await col("Agency").doc(agencyId).get() : null;
    return { sub, agencyId, agency: a?.exists ? a.data() : null };
  }

  const roleIn = (profile, sub) => String((!guard.isAgencyOwner(profile) && !guard.isPlatformAdmin(profile) && sub && profile?.subaccount_access?.[sub.id]?.role) || profile?.role || "");

  async function contactSettings() {
    const s = await col("SystemSettings").doc("platform_config").get();
    return M.cleanContact(s.exists ? s.data().support_contact : null);
  }
  const unreadOf = async (uid) => Number((await requests().where("created_by", "==", uid).where("user_unread", "==", true).count().get()).data().count) || 0;

  /** Who to contact (only what is set up) and how many answers are waiting. Agency owners are their agency's support. */
  async function config({ viewer, profile, data = {} }) {
    const own = guard.isAgencyOwner(profile) || guard.isPlatformAdmin(profile);
    const [nirantar, place, unread] = await Promise.all([
      contactSettings(), own ? null : placeOf({ viewer, profile, accountId: data.accountId }), unreadOf(viewer.uid),
    ]);
    return { agency: place ? M.agencyContact(place.agency) : null, nirantar, unread };
  }

  // ------------------------------------------------------------------ the requester ----

  async function list({ viewer, data = {} }) {
    const limit = Math.max(1, Math.min(50, Math.floor(Number(data.limit)) || LIST_PAGE));
    const after = S.decodeCursor(data.cursor);
    let q = requests().where("created_by", "==", viewer.uid).orderBy("updated_at", "desc").orderBy("__name__", "desc");
    if (after) q = q.startAfter(after[0], after[1]);
    const [snap, unread] = await Promise.all([q.limit(limit + 1).get(), after ? null : unreadOf(viewer.uid)]);
    const docs = snap.docs.slice(0, limit);
    const last = docs[docs.length - 1];
    return {
      items: docs.map((s) => present({ id: s.id, ...s.data() })),
      nextCursor: snap.docs.length > limit ? S.encodeCursor([last.data().updated_at, last.id]) : null,
      ...(after ? {} : { unread }),
    };
  }

  async function get({ viewer, requestId }) {
    const d = await loadOwn(requestId, viewer);
    // Marked before the thread is read: an answer that arrives in between stays unread.
    if (d.user_unread) await requests().doc(requestId).update({ user_unread: false });
    return { request: { ...present(d), unread: false }, messages: await thread({ requestId, viewer }) };
  }

  async function olderMessages({ viewer, requestId, cursor }) {
    await loadOwn(requestId, viewer);
    return thread({ requestId, viewer, cursor });
  }

  async function saveFiles(folder, shots) {
    if (!shots.length) return [];
    if (!files) throw new SupportError("unavailable", "Screenshots cannot be saved right now. Send your message without them, or try again later.");
    const saved = [];
    try {
      for (const s of shots) {
        const path = `${folder}/${crypto.randomUUID()}.${s.ext}`;
        const meta = await files.save({ path, buffer: s.buffer, type: s.type });
        saved.push({ id: crypto.randomUUID(), path, type: s.type, size: s.buffer.length, width: meta?.width || null, height: meta?.height || null });
      }
    } catch (err) {
      console.error("[support] screenshot not saved:", err?.message);
      await removeFiles(saved);
      throw new SupportError("unavailable", "Your screenshot could not be saved. Try again, or send your message without it.");
    }
    return saved;
  }
  async function removeFiles(list) {
    for (const f of list || []) {
      if (f?.path && files) await files.remove(f.path).catch((err) => console.warn("[support] screenshot not deleted:", err?.message));
    }
  }

  /** shots: decoded images (suggestionModel.decodeScreenshots); the callable counts them against the person's quota. */
  async function create({ viewer, profile, email = "", userAgent = "", data = {}, shots = [] }) {
    const clean = M.cleanRequest(data);
    const place = await placeOf({ viewer, profile, accountId: data.accountId });
    const t = iso();
    const ref = requests().doc();
    const mRef = messages().doc();
    const name = S.profileName(profile) || null;
    const doc = {
      schema: M.SCHEMA, topic: clean.topic, subject: clean.subject, status: "open", priority: null, assignee: null, assignee_name: null,
      created_by: viewer.uid,
      requester: { name: name || "", email: M.cleanEmail(email) || M.cleanEmail(profile?.email), role: roleIn(profile, place.sub) },
      agency_id: place.agencyId, agency_name: S.plainText(place.agency?.name).slice(0, 120),
      sub_account_id: place.sub?.id || null, sub_account_name: S.plainText(place.sub?.name).slice(0, 120),
      page_path: S.stripPath(data.path) || null, app_version: S.cleanVersion(data.version) || null, browser: M.describeBrowser(userAgent) || null,
      dup_key: M.dupKey(clean), user_unread: false, team_unread: true, message_count: 1, last_from: "user",
      created_at: t, updated_at: t, solved_at: null,
    };
    doc.keywords = M.keywordsFor({ id: ref.id, ...doc });
    const saved = await saveFiles(folderOf(ref.id, doc.sub_account_id), shots);
    try {
      await db.runTransaction(async (tx) => {
        const same = await tx.get(requests().where("created_by", "==", viewer.uid).where("dup_key", "==", doc.dup_key).limit(5));
        const dup = same.docs.find((s) => Date.parse(s.data().created_at) > now() - DUPLICATE_MS);
        if (dup) throw new SupportError("already-exists", "You already sent this message.", { requestId: dup.id });
        tx.set(ref, doc);
        tx.set(mRef, {
          request_id: ref.id, sub_account_id: doc.sub_account_id, kind: "user", internal: false, body: clean.message, files: saved,
          created_by: viewer.uid, created_by_name: name, created_at: t,
        });
      });
    } catch (err) {
      await removeFiles(saved);
      throw err;
    }
    const request = { id: ref.id, ...doc };
    await tellTeam(request, viewer, { reply: false });
    await mailNewRequest(request, clean.message, saved.length);
    return { request: present(request) };
  }

  async function reply({ viewer, profile, requestId, data = {}, shots = [] }) {
    const text = M.checkMessage(data.message);
    const before = await loadOwn(requestId, viewer);
    const saved = await saveFiles(folderOf(requestId, before.sub_account_id), shots);
    const mRef = messages().doc();
    const ref = requests().doc(requestId);
    let out;
    try {
      out = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) throw notFound();
        const d = { id: requestId, ...snap.data() };
        assertOwn(d, viewer);
        const reopened = d.status === "solved";
        const at = now();
        if (reopened) tx.set(messages().doc(), statusEvent(d, "open", "user", iso(at)));
        const message = {
          request_id: requestId, sub_account_id: d.sub_account_id || null, kind: "user", internal: false, body: text, files: saved,
          created_by: viewer.uid, created_by_name: S.profileName(profile) || null, created_at: iso(reopened ? at + 1 : at), // after "reopened"
        };
        const changes = {
          status: "open", solved_at: null, user_unread: false, team_unread: true, last_from: "user",
          message_count: (Number(d.message_count) || 0) + 1, updated_at: message.created_at,
        };
        tx.set(mRef, message);
        tx.update(ref, changes);
        return { request: { ...d, ...changes }, message };
      });
    } catch (err) {
      await removeFiles(saved);
      throw err;
    }
    await tellTeam(out.request, viewer, { reply: true });
    return { request: present(out.request), message: presentMessage({ id: mRef.id, ...out.message }, viewer) };
  }

  /** A line of the thread: "Marked as solved", "Reopened". */
  const statusEvent = (d, status, by, at) => ({
    request_id: d.id, sub_account_id: d.sub_account_id || null, kind: "status", internal: false, status, by, body: "", files: [], created_by: null, created_by_name: null, created_at: at,
  });

  /** The requester says it is solved. */
  async function solve({ viewer, requestId }) {
    if (!idOk(requestId)) throw bad("Choose a request.");
    const ref = requests().doc(requestId);
    const d = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const cur = { id: requestId, ...snap.data() };
      assertOwn(cur, viewer);
      if (cur.status === "solved") return cur;
      const t = iso();
      const changes = { status: "solved", solved_at: t, updated_at: t, user_unread: false };
      tx.set(messages().doc(), statusEvent(cur, "solved", "user", t));
      tx.update(ref, changes);
      return { ...cur, ...changes };
    });
    return { request: present(d) };
  }

  /** One screenshot: { type, data (base64) }. The requester's own, or any for the team; never by guessing a path. */
  async function file({ viewer, requestId, messageId, fileId }) {
    const d = await load(requestId);
    if (!viewer.isAdmin) assertOwn(d, viewer);
    if (!idOk(messageId) || !idOk(fileId)) throw bad("Choose a screenshot.");
    const snap = await messages().doc(messageId).get();
    const m = snap.exists ? snap.data() : null;
    const f = m && m.request_id === requestId && (viewer.isAdmin || m.internal === false) ? (m.files || []).find((x) => x.id === fileId) : null;
    if (!f || !files) throw new SupportError("not-found", "This screenshot no longer exists.");
    try {
      return { type: f.type, data: (await files.read(f.path)).toString("base64") };
    } catch (err) {
      console.error("[support] screenshot not read:", err?.message);
      throw new SupportError("unavailable", "The screenshot could not be opened. Try again.");
    }
  }

  // ------------------------------------------------------------------ telling people ----

  /** The neutral address: it opens the page of whoever follows it, so no account id is in a link. */
  const linkFor = (id) => `/support/${id}`;

  /**
   * The requester's bell and email. Bell: one entry per request and kind, a second answer replaces the first. Email: one
   * per answer (`event`), with the whole text. Never throws.
   */
  async function tellRequester(d, viewer, { type, title, body, text = null, event }) {
    if (!notifier || !d.created_by || d.created_by === viewer.uid) return 0;
    const ok = await notifier.writeNotification(d.created_by, {
      type, title, body, link: linkFor(d.id), record_id: d.id, sub_account_id: d.sub_account_id || null,
    }, `${type}_${d.id}_${d.created_by}`, { email: { id: `${type}_${event}`, text: text ?? body, rows: [["Request", M.refOf(d.id)]], platform: true } });
    return ok ? 1 : 0;
  }

  async function activeAdmins() {
    const snap = await col("Users").where("role", "in", ADMIN_ROLES).limit(50).get();
    return snap.docs.filter((d) => (d.data().status || "active") === "active").map((d) => ({ ...d.data(), uid: d.id }));
  }

  /**
   * Platform admins hear about new requests and replies as one bell entry per hour: the first message creates it (and
   * may push), later ones of that hour only raise its number, without anything from the request in it.
   */
  async function tellTeam(d, viewer, { reply: isReply }) {
    if (!notifier) return;
    try {
      const hour = Math.floor(now() / 3600000);
      const people = (await activeAdmins()).filter((u) => u.uid !== viewer.uid);
      if (!people.length) return;
      const count = Number((await messages().where("kind", "==", "user").where("created_at", ">=", iso(hour * 3600000)).count().get()).data().count) || 1;
      for (const u of people) {
        const id = `support_new_${hour}_${u.uid}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
        const ref = col("Notification").doc(id);
        const cur = await ref.get();
        if (cur.exists && count > 1) {
          // created_at stays, so the bell entry is raised without another push.
          await ref.set({ ...cur.data(), title: `${count} new support messages`, body: "Open the support inbox to answer them.", link: "/platform/support", record_id: null, sub_account_id: null, read: false });
        } else {
          await notifier.writeNotification(u.uid, {
            type: "support_new", title: isReply ? "Reply on a support request" : "New support request", body: `${M.TOPIC_LABELS[d.topic]}: ${d.subject}`,
            link: `/platform/support?r=${d.id}`, record_id: d.id, sub_account_id: d.sub_account_id || null,
          }, id, { user: u });
        }
      }
    } catch (err) {
      console.warn("[support] team not told:", err?.message);
    }
  }

  /**
   * A new request by e-mail: to the support address, when one is set (a reply goes straight to the person), and a copy
   * to the person who sent it. Only when the platform can send e-mail. Never throws, never holds the answer up for long.
   */
  async function mailNewRequest(d, text, screenshots) {
    if (!mailer) return;
    const contact = await contactSettings().catch(() => null);
    const ref = M.refOf(d.id);
    const shots = screenshots ? `${screenshots} screenshot${screenshots === 1 ? "" : "s"} in the request.` : "";
    const about = [{ type: "rows", rows: [["Topic", M.TOPIC_LABELS[d.topic]], ["Subject", d.subject]] }, { type: "note", text }];
    const mail = (message) => withTimeout(mailer(message), MAIL_TIMEOUT_MS).catch((err) => console.warn("[support] e-mail about a new request not sent:", err?.message));
    const jobs = [];
    if (contact?.email) {
      const who = [d.requester.name, d.requester.email].filter(Boolean).join(", ") || "A user";
      const from = [d.sub_account_name, d.agency_name].filter(Boolean).join(" / ");
      jobs.push(mail({
        to: contact.email, replyTo: d.requester.email || null, subject: `[Support ${ref}] ${d.subject}`,
        title: "New support request", intro: `${who}${from ? ` (${from})` : ""} sent a support request.`,
        blocks: [...about, shots], button: { label: "Answer in the Support Inbox", path: `/platform/support?r=${d.id}` },
      }));
    }
    if (d.requester.email) {
      jobs.push(mail({
        to: d.requester.email, replyTo: contact?.email || null, subject: `[Support ${ref}] We got your request: ${d.subject}`,
        title: "We got your request", intro: `Your request ${ref} is with our team. We answer on the Customer Support page, and you will hear it in the bell and by email.`,
        blocks: [...about, shots], button: { label: "Open Request", path: linkFor(d.id) },
      }));
    }
    await Promise.all(jobs);
  }

  // ------------------------------------------------------------------ the team's inbox ----

  /** Audited without the subject, the text or the person: those live in the request only. */
  const log = (caller, action, d, summary, extra = {}) => audit({
    agencyId: "platform", actor: caller, action, targetType: "support_request", targetId: d.id, documentName: `Request ${M.refOf(d.id)}`, summary, ...extra,
  });

  function passes(d, p) {
    if (p.status && d.status !== p.status) return false;
    if (p.topic && d.topic !== p.topic) return false;
    if (p.assignee && (p.assignee === "none" ? Boolean(d.assignee) : d.assignee !== p.assignee)) return false;
    return true;
  }

  /** The documents of one page, newest activity first: { docs, next }. One filter goes into the query, the rest are checked while reading. */
  async function findDocs(p) {
    if (p.search) {
      const words = S.searchWords(p.search);
      if (!words.length) return { docs: [], next: null };
      const snap = await requests().where("keywords", "array-contains-any", S.searchTokens(words)).orderBy("updated_at", "desc").limit(SEARCH_CANDIDATES).get();
      const found = snap.docs.map((s) => ({ id: s.id, ...s.data() })).filter((d) => passes(d, p) && M.matches(d, words));
      const from = p.cursor && p.cursor[0] === "s" ? Math.max(0, Math.floor(Number(p.cursor[1])) || 0) : 0;
      return { docs: found.slice(from, from + p.limit), next: from + p.limit < found.length ? S.encodeCursor(["s", from + p.limit]) : null };
    }
    let base = requests();
    if (p.assignee) base = base.where("assignee", "==", p.assignee === "none" ? null : p.assignee);
    else if (p.status) base = base.where("status", "==", p.status);
    else if (p.topic) base = base.where("topic", "==", p.topic);
    const out = [];
    let after = p.cursor;
    let scanned = 0;
    for (;;) {
      let q = base.orderBy("updated_at", "desc").orderBy("__name__", "desc");
      if (after) q = q.startAfter(after[0], after[1]);
      const snap = await q.limit(SCAN_BATCH).get();
      for (const s of snap.docs) {
        if (out.length >= p.limit) return { docs: out, next: S.encodeCursor(after) };
        after = [s.data().updated_at, s.id];
        const d = { id: s.id, ...s.data() };
        if (passes(d, p)) out.push(d);
      }
      scanned += snap.docs.length;
      if (snap.docs.length < SCAN_BATCH) return { docs: out, next: null };
      if (scanned >= MAX_SCAN) return { docs: out, next: S.encodeCursor(after) };
    }
  }

  async function adminList({ data = {} }) {
    const { docs, next } = await findDocs(M.adminListParams(data));
    return { items: docs.map(row), nextCursor: next };
  }

  async function adminCounts() {
    const count = async (q) => Number((await q.count().get()).data().count) || 0;
    const list_ = await Promise.all(M.STATUSES.map(async (s) => [s, await count(requests().where("status", "==", s))]));
    return { statuses: Object.fromEntries(list_), all: list_.reduce((n, [, c]) => n + c, 0) };
  }

  /** Who a request can be assigned to: active platform admins. */
  async function adminPeople() {
    const people = (await activeAdmins()).map((u) => ({ uid: u.uid, name: S.profileName(u) || "Platform admin" }));
    return { people: people.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async function adminGet({ viewer, requestId }) {
    const d = await load(requestId);
    if (d.team_unread) await requests().doc(requestId).update({ team_unread: false });
    const [user, sub, agency, messagesPage] = await Promise.all([
      idOk(d.created_by) ? col("Users").doc(d.created_by).get() : null,
      idOk(d.sub_account_id) ? col("SubAccount").doc(d.sub_account_id).get() : null,
      idOk(d.agency_id) ? col("Agency").doc(d.agency_id).get() : null,
      thread({ requestId, viewer, internal: true }),
    ]);
    const u = user?.exists ? user.data() : null;
    const shown = row(d);
    return {
      request: {
        ...shown, unread: false,
        requester: { ...shown.requester, name: (u && S.profileName(u)) || shown.requester.name, email: shown.requester.email || M.cleanEmail(u?.email), status: u ? u.status || "active" : "deleted" },
        sub_account_name: (sub?.exists && sub.data().name) || shown.sub_account_name,
        agency_name: (agency?.exists && agency.data().name) || shown.agency_name,
      },
      messages: messagesPage,
    };
  }

  async function adminMessages({ viewer, requestId, cursor }) {
    await load(requestId);
    return thread({ requestId, viewer, cursor, internal: true });
  }

  /** The team's answer. The request becomes Answered, or Solved with `solve`; the requester is told once. */
  async function adminReply({ viewer, caller, profile, requestId, data = {} }) {
    const text = M.checkMessage(data.message);
    if (!idOk(requestId)) throw bad("Choose a request.");
    const ref = requests().doc(requestId);
    const mRef = messages().doc();
    const solved = data.solve === true;
    const { d, message } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const cur = { id: requestId, ...snap.data() };
      const at = now();
      const msg = {
        request_id: requestId, sub_account_id: cur.sub_account_id || null, kind: "team", internal: false, body: text, files: [],
        created_by: viewer.uid, created_by_name: S.profileName(profile) || null, created_at: iso(at),
      };
      const t = iso(solved ? at + 1 : at);
      const changes = {
        status: solved ? "solved" : "answered", solved_at: solved ? t : null, user_unread: true, team_unread: false, last_from: "team",
        message_count: (Number(cur.message_count) || 0) + 1, updated_at: t,
      };
      tx.set(mRef, msg);
      if (solved && cur.status !== "solved") tx.set(messages().doc(), statusEvent(cur, "solved", "team", t));
      tx.update(ref, changes);
      return { d: { ...cur, ...changes }, message: msg };
    });
    await log(caller, "support.replied", d, `Replied to support request ${M.refOf(d.id)}${solved ? " and marked it solved" : ""}`);
    const notified = await tellRequester(d, viewer, {
      type: "support_reply", title: `${M.TEAM_NAME} replied: ${d.subject}`, body: text.replace(/\s+/g, " ").slice(0, 200), text, event: mRef.id,
    });
    return { request: row(d), message: presentMessage({ id: mRef.id, ...message }, viewer), notified };
  }

  async function adminNote({ viewer, caller, profile, requestId, data = {} }) {
    const text = M.checkText(data.body, "Note", { min: 1, max: LIMITS.noteMax, multiline: true });
    const d = await load(requestId);
    const ref = messages().doc();
    const doc = {
      request_id: d.id, sub_account_id: d.sub_account_id || null, kind: "note", internal: true, body: text, files: [],
      created_by: viewer.uid, created_by_name: S.profileName(profile) || null, created_at: iso(),
    };
    await ref.set(doc); // the request itself is not touched: nothing the requester sees changes
    await log(caller, "support.note_added", d, `Internal note on support request ${M.refOf(d.id)}`);
    return { note: presentMessage({ id: ref.id, ...doc }, viewer) };
  }

  async function adminDeleteNote({ caller, data = {} }) {
    if (!idOk(data.noteId)) throw bad("Choose a note.");
    const ref = messages().doc(data.noteId);
    const snap = await ref.get();
    if (!snap.exists || snap.data().kind !== "note") throw new SupportError("not-found", "This note no longer exists.");
    const requestId = snap.data().request_id;
    await ref.delete();
    await log(caller, "support.note_deleted", { id: requestId }, `An internal note on support request ${M.refOf(requestId)} was deleted`);
    return { ok: true, id: data.noteId };
  }

  async function cleanChanges(c = {}) {
    const out = {};
    if (c.status !== undefined) {
      if (!M.STATUSES.includes(c.status)) throw bad(`Status must be one of: ${M.STATUSES.map((s) => M.STATUS_LABELS[s]).join(", ")}.`);
      out.status = c.status;
    }
    if (c.priority !== undefined) {
      if (c.priority && !M.PRIORITIES.includes(c.priority)) throw bad(`Priority must be one of: ${M.PRIORITIES.join(", ")}.`);
      out.priority = c.priority || null;
    }
    if (c.assignee !== undefined) {
      const person = c.assignee ? (await adminPeople()).people.find((p) => p.uid === c.assignee) : null;
      if (c.assignee && !person) throw bad("Choose a platform admin from the list.");
      out.assignee = person?.uid || null;
      out.assignee_name = person?.name || null;
    }
    if (!Object.keys(out).length) throw bad("There is nothing to change.");
    return out;
  }

  /** Status, priority, assignee. Only a change of status is shown and told to the requester. */
  async function adminUpdate({ viewer, caller, requestId, data = {} }) {
    const c = await cleanChanges(data.changes && typeof data.changes === "object" ? data.changes : {});
    if (!idOk(requestId)) throw bad("Choose a request.");
    const ref = requests().doc(requestId);
    const { before, after } = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw notFound();
      const cur = { id: requestId, ...snap.data() };
      const changes = { ...c };
      if (c.status && c.status !== cur.status) {
        const t = iso();
        Object.assign(changes, { updated_at: t, solved_at: c.status === "solved" ? t : null, user_unread: cur.created_by !== viewer.uid, team_unread: false });
        tx.set(messages().doc(), statusEvent(cur, c.status, "team", t));
      }
      tx.update(ref, changes);
      return { before: cur, after: { ...cur, ...changes } };
    });
    const show = { status: (d) => M.STATUS_LABELS[d.status], priority: (d) => d.priority || "none", assignee: (d) => d.assignee_name || "none" };
    const changed = Object.keys(show).filter((f) => (before[f] || null) !== (after[f] || null)).map((f) => ({ field: f, before: show[f](before), after: show[f](after) }));
    const statusChanged = before.status !== after.status;
    const label = M.STATUS_LABELS[after.status];
    if (changed.length) {
      await log(caller, statusChanged ? "support.status_changed" : "support.updated", after, statusChanged
        ? `Support request ${M.refOf(requestId)} moved from ${M.STATUS_LABELS[before.status]} to ${label}`
        : `Support request ${M.refOf(requestId)} updated: ${changed.map((x) => x.field).join(", ")}`, { changes: changed });
    }
    const notified = statusChanged ? await tellRequester(after, viewer, { type: "support_status", title: `Your support request is now "${label}"`, body: after.subject, event: `${after.id}_${after.status}_${after.updated_at}` }) : 0;
    return { request: row(after), notified };
  }

  /** Flat rows for the CSV export (at most EXPORT_MAX), same filters as the list. No message text. */
  async function adminExport({ caller, data = {} }) {
    const items = [];
    let cursor = null;
    do {
      const { docs, next } = await findDocs({ ...M.adminListParams({ ...data, cursor: null }), limit: 50, cursor: cursor ? S.decodeCursor(cursor) : null });
      items.push(...docs.map(row));
      cursor = next;
    } while (cursor && items.length < EXPORT_MAX);
    const n = Math.min(items.length, EXPORT_MAX);
    await audit({ agencyId: "platform", actor: caller, action: "support.exported", targetType: "support_request", targetId: "export", summary: `Exported ${n} support request${n === 1 ? "" : "s"}` });
    return { items: items.slice(0, EXPORT_MAX), truncated: items.length > EXPORT_MAX || Boolean(cursor) };
  }

  return {
    config, list, get, olderMessages, create, reply, solve, file,
    adminList, adminCounts, adminPeople, adminGet, adminMessages, adminReply, adminNote, adminDeleteNote, adminUpdate, adminExport,
  };
}

module.exports = { createSupportService };
