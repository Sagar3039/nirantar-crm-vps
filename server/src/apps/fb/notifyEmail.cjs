/* Vendored unchanged (except require paths, marked VPS:) from the Firebase version functions/src/lib/notifyEmail.js.
 * Same logic on both sides; update with `python server/src/apps/vendor.py <functions/src>`, do not edit here. */
/**
 * Notification emails: what lands in the bell (lib/notify.js writeNotification, the one hook) is also emailed to the
 * person, when their switches say so. Nothing is sent while the event is being handled: writeNotification only adds a
 * NotificationEmail document, and the sender (flush, run every minute by automationResumeWaiting) sends it. So a slow or
 * broken email service never holds up or breaks the action, and a burst becomes one email.
 *
 * Users/{uid}.notifications (missing = the default):
 *   email            master switch
 *   <switch>         one per kind of event, EMAIL_SWITCHES below. A type that is in no list is never emailed.
 * src/components/notifications/notificationUtils.js has the same switches and defaults for the settings screens
 * (tests/notification-emails.test.js compares them).
 *
 * NotificationEmail/{id}   one event for one person. id = the event's own id, so a redelivered trigger adds nothing.
 *   { user_id, switch, type, title, text, rows, link, sub_account_id (null = from the platform), agency_id,
 *     state: "waiting" | "sent" | "skipped" | "failed", due_at (only while waiting), attempts, reason, created_at, expires_at }
 *   title, text and rows are removed once the email is out.
 * NotificationEmail/w_{hash}   when this person was last emailed about this kind of event in this workspace.
 * Server only (firestore.rules); deleted with the login, with the workspace, and by TTL after EXPIRES_DAYS.
 *
 * Bursts: the first event goes out within a minute. Whatever arrives in the next WINDOW_MS is collected and sent as one
 * email that names the first DIGEST_MAX and says how many more there are.
 */
const crypto = require("node:crypto");
const { renderEmail, brandOf, platformBrand, subjectLine } = require("../../calendars/vendor/emailLayout.cjs") /* VPS: was ./emailLayout */;
const { scrubAddresses } = require("./transactionalEmail.cjs") /* VPS: was ./transactionalEmail */;

const COLL = "NotificationEmail";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WINDOW_MS = 10 * 60 * 1000;
const DIGEST_MAX = 15;
const BATCH = 500;
const AT_ONCE = 5;
const EXPIRES_DAYS = 14;
const LOCK_MS = 4 * 60 * 1000;
/** Waits before the next try of an email that could not be sent; after the last one it is given up. */
const RETRY_MS = [5, 20, 60].map((m) => m * 60 * 1000);

/** Bell types per email switch. */
const EMAIL_SWITCHES = Object.freeze({
  new_lead: ["new_lead", "contact_assigned"],
  new_deal: ["new_deal", "deal_assigned"],
  appointment_booked: ["appointment_booked", "appointment_cancelled"],
  email_tasks: ["task_assigned"],
  email_messages: ["client_reply", "missed_call"],
  email_forms: ["form_submitted"],
  email_payments: ["payment_received", "payment_failed", "estimate_answered"],
  email_suggestions: ["suggestion_update", "suggestion_answer"],
  email_other: ["document", "email_paused", "social_post_failed", "connection_lost", "access_request", "access_request_resolved", "subaccount_created", "support_reply", "support_status"],
});
/** Off until the person switches them on: busy kinds, or kinds that are already emailed another way. */
const OFF_BY_DEFAULT = Object.freeze(["email_messages", "email_forms", "email_suggestions"]);
const SWITCH_OF_TYPE = new Map(Object.entries(EMAIL_SWITCHES).flatMap(([key, types]) => types.map((t) => [t, key])));

const NOUNS = {
  new_lead: ["contact for you", "contacts for you"],
  new_deal: ["opportunity for you", "opportunities for you"],
  appointment_booked: ["appointment update", "appointment updates"],
  email_tasks: ["task for you", "tasks for you"],
  email_messages: ["new message", "new messages"],
  email_forms: ["form submission", "form submissions"],
  email_payments: ["payment update", "payment updates"],
  email_suggestions: ["suggestion update", "suggestion updates"],
};
const BUTTONS = {
  new_lead: "View Contact", contact_assigned: "View Contact", new_deal: "View Opportunity", deal_assigned: "View Opportunity", appointment_booked: "Open Calendar",
  appointment_cancelled: "Open Calendar", task_assigned: "View Task", client_reply: "Reply", missed_call: "View Contact", form_submitted: "View Submission",
  payment_received: "View Payments", payment_failed: "View Payments", estimate_answered: "View Estimate", document: "Open Document",
  email_paused: "Open Marketing", social_post_failed: "Open Social Planner", connection_lost: "Reconnect", access_request: "Answer Request", support_reply: "Read and Reply", support_status: "Open Request",
};

const switchOf = (type) => SWITCH_OF_TYPE.get(String(type || "")) || null;
const isActive = (u) => Boolean(u) && (u.status || "active") === "active";
const addressOf = (u) => {
  const e = String(u?.email || "").trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : "";
};

/** Is this email switch on for these preferences? */
function emailSwitchOn(prefs, key) {
  const v = prefs?.[key];
  return OFF_BY_DEFAULT.includes(key) ? v === true : v !== false;
}

/** Does this person get an email about this type of event? */
function wantsEmail(user, type) {
  const key = switchOf(type);
  if (!key || !isActive(user) || !addressOf(user)) return false;
  const prefs = user.notifications && typeof user.notifications === "object" ? user.notifications : {};
  return prefs.email !== false && emailSwitchOn(prefs, key);
}

const docId = (s) => String(s || "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 300);
const clip = (s, n) => String(s ?? "").trim().slice(0, n);
/** Billing said no (locked or paused workspace, empty wallet): trying again in a few minutes changes nothing. */
const refused = (err) => ["failed-precondition", "resource-exhausted", "permission-denied"].includes(err?.code);
const alreadyExists = (err) => err?.code === 6 || /already.?exists/i.test(String(err?.message || ""));

/**
 * Adds one event to the emails waiting to go out. `mail` (writeNotification's opts.email):
 *   id        the event's own id, when the bell entry's id is reused for later events (a second answer on a request)
 *   text      the email's text, when it should say more than the bell entry (at most 5,000 characters)
 *   rows      [[label, value]] shown under it
 *   platform  comes from the platform, even when the entry names a workspace (support, a new sub-account)
 * Returns true when added. Never throws.
 */
async function queueNotificationEmail(db, user, entry, dedupeId, mail = {}, now = Date.now()) {
  try {
    if (!entry || !wantsEmail(user, entry.type)) return false;
    const id = mail.id ? `${mail.id}_${user.uid || user.id}` : dedupeId;
    const ref = id ? db.collection(COLL).doc(docId(id)) : db.collection(COLL).doc();
    await ref.create({
      user_id: user.uid || user.id,
      switch: switchOf(entry.type),
      type: String(entry.type),
      title: clip(entry.title, 200),
      text: clip(mail.text ?? entry.body, 5000),
      rows: (mail.rows || []).filter((r) => Array.isArray(r) && clip(r[1], 300)).slice(0, 10).map(([k, v]) => ({ k: clip(k, 60), v: clip(v, 300) })),
      link: clip(entry.link, 500),
      sub_account_id: mail.platform ? null : entry.sub_account_id || null,
      agency_id: entry.agency_id || null,
      state: "waiting",
      due_at: new Date(now).toISOString(),
      attempts: 0,
      reason: null,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + EXPIRES_DAYS * 86400000),
    });
    return true;
  } catch (err) {
    if (!alreadyExists(err)) require("./logger.cjs") /* VPS: was firebase-functions/logger */.warn(`[notifyEmail] ${entry?.type || "notification"} email not queued: ${err?.message}`);
    return false;
  }
}

/** May this person still see this workspace? (access can end between the event and the email) */
function canSeeWorkspace(user, accountId, sub) {
  if (["platform_admin", "platformAdmin"].includes(user.role)) return true;
  const scoped = user.subaccount_access?.[accountId];
  if (scoped?.status === "suspended") return false;
  if (sub.owner_uid && sub.owner_uid === user.uid) return true;
  if (Array.isArray(user.assigned_subaccounts) && user.assigned_subaccounts.includes(accountId)) return true;
  if (scoped?.role) return true;
  return ["agency_owner", "agency_admin", "admin", "owner"].includes(user.role) && Boolean(sub.agency_id) && user.agency_id === sub.agency_id;
}

/** One email for the given events of one person, kind and workspace. */
function compose(items, { sub, origin }) {
  const name = sub ? brandOf(sub).name : "";
  const brand = sub ? brandOf(sub) : platformBrand();
  const pageOf = (link) => (/^\/(?![/\\])/.test(String(link || "")) ? `${origin}${link}` : `${origin}/dashboard`);
  const first = items[0];
  const settings = { label: "Change your email notifications", url: `${origin}${first.sub_account_id ? `/account/${first.sub_account_id}` : ""}/notifications#preferences` };
  const footer = ["You get this email because of your notification settings.", settings];
  if (items.length === 1) {
    const { html, text } = renderEmail({
      title: first.title,
      intro: first.text ? first.text.split(/\n{2,}/) : "",
      blocks: [{ type: "rows", rows: (first.rows || []).map((r) => [r.k, r.v]) }],
      button: { label: BUTTONS[first.type] || "Open", url: pageOf(first.link) },
      footer,
      brand,
    });
    return { subject: subjectLine(first.title), html, text };
  }
  const nouns = NOUNS[first.switch] || ["notification", "notifications"];
  const subject = subjectLine(`${items.length} ${nouns[1]}${name ? ` in ${name}` : ""}`);
  const more = items.length - DIGEST_MAX;
  const { html, text } = renderEmail({
    title: subject,
    blocks: [{
      type: "list",
      items: items.slice(0, DIGEST_MAX).map((i) => ({ title: i.title, text: clip(i.text, 200), url: pageOf(i.link) })),
      more: more > 0 ? `and ${more} more` : "",
    }],
    button: { label: "Open All Notifications", url: `${origin}${first.sub_account_id ? `/account/${first.sub_account_id}` : ""}/notifications` },
    footer,
    brand,
  });
  return { subject, html, text };
}

function createNotificationMailer({
  db,
  send = (message) => require("./unavailable.cjs") /* VPS: was ../email */.sendEmailInternal(message),
  appOrigin = () => require("./unavailable.cjs") /* VPS: was ./appUrls */.appOrigin(),
  now = () => Date.now(),
  logger = require("./logger.cjs") /* VPS: was firebase-functions/logger */,
}) {
  const getDb = typeof db === "function" ? db : () => db;
  const col = () => getDb().collection(COLL);
  const iso = (ms = now()) => new Date(ms).toISOString();

  /** One sender at a time: two runs of the minute job can overlap. */
  async function lock() {
    const ref = col().doc("_sender");
    const t = now();
    return getDb().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      if (s.exists && (s.data().until || 0) > t) return false;
      tx.set(ref, { until: t + LOCK_MS });
      return true;
    });
  }

  async function loadDoc(cache, coll, id) {
    const key = `${coll}/${id}`;
    if (!cache.has(key)) {
      cache.set(key, getDb().collection(coll).doc(String(id)).get().then((s) => (s.exists ? { ...s.data(), id: String(id) } : null)));
    }
    return cache.get(key);
  }

  const settle = (docs, patch) => Promise.all(docs.map((d) => d.ref.update(patch).catch((err) => logger.warn(`[notifyEmail] state of ${d.id} not saved: ${err?.message}`))));
  const CLEARED = { due_at: null, title: "", text: "", rows: [] };

  async function sendGroup(key, docs, cache, out) {
    const first = docs[0].data();
    const items = docs.map((d) => d.data());
    const stateRef = col().doc(`w_${crypto.createHash("sha256").update(key).digest("hex").slice(0, 40)}`);
    const state = await stateRef.get();
    const nextAt = (state.exists ? Number(state.data().sent_at) || 0 : 0) + WINDOW_MS;
    if (nextAt > now()) {
      // Emailed a moment ago: these wait and go out together.
      await settle(docs, { due_at: iso(nextAt) });
      out.waiting += docs.length;
      return;
    }
    const user = await loadDoc(cache, "Users", first.user_id);
    const sub = first.sub_account_id ? await loadDoc(cache, "SubAccount", first.sub_account_id) : null;
    const person = user ? { ...user, uid: first.user_id } : null;
    const reason = !person || !wantsEmail(person, first.type) ? "switched_off"
      : first.sub_account_id && (!sub || sub.status === "deleted" || sub.deleted === true || !canSeeWorkspace(person, first.sub_account_id, sub)) ? "no_access" : null;
    if (reason) {
      await settle(docs, { state: "skipped", reason, ...CLEARED });
      out.skipped += docs.length;
      return;
    }
    try {
      const msg = compose(items, { sub, origin: appOrigin() });
      await send({
        to: addressOf(person), ...msg, category: "notification", disableTracking: true,
        ...(sub ? { subAccountId: first.sub_account_id, senderName: brandOf(sub).name || undefined } : { platformSender: true }),
      });
    } catch (err) {
      if (refused(err)) {
        await settle(docs, { state: "skipped", reason: "not_allowed", ...CLEARED });
        out.skipped += docs.length;
        return;
      }
      const attempts = Math.max(...items.map((i) => Number(i.attempts) || 0)) + 1;
      const wait = RETRY_MS[attempts - 1];
      await settle(docs, wait ? { attempts, due_at: iso(now() + wait) } : { attempts, state: "failed", reason: scrubAddresses(err?.message), ...CLEARED });
      out.failed += docs.length;
      if (!wait) out.gave_up += docs.length;
      out.error = scrubAddresses(err?.message || "send failed");
      return;
    }
    out.emails += 1;
    out.items += docs.length;
    await stateRef.set({ user_id: first.user_id, sent_at: now(), expires_at: new Date(now() + EXPIRES_DAYS * 86400000) }).catch(() => null);
    await settle(docs, { state: "sent", ...CLEARED });
  }

  /** Sends what is waiting. Never throws. Returns { emails, items, waiting, skipped, failed, gave_up }. */
  async function flush({ deadline = Infinity } = {}) {
    const out = { emails: 0, items: 0, waiting: 0, skipped: 0, failed: 0, gave_up: 0 };
    try {
      const due = () => col().where("due_at", "<=", iso()).orderBy("due_at");
      if ((await due().limit(1).get()).empty || !(await lock())) return out;
      try {
        const snap = await due().limit(BATCH).get();
        const groups = new Map();
        for (const d of snap.docs) {
          const i = d.data();
          if (i.state !== "waiting") continue;
          const key = `${i.user_id}|${i.switch}|${i.sub_account_id || ""}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(d);
        }
        const cache = new Map();
        const list = [...groups];
        for (let i = 0; i < list.length && now() < deadline; i += AT_ONCE) {
          await Promise.all(list.slice(i, i + AT_ONCE).map(([key, docs]) => sendGroup(key, docs, cache, out)
            .catch((err) => { out.failed += docs.length; out.error = err?.message; })));
        }
      } finally {
        await col().doc("_sender").set({ until: 0 }).catch(() => null);
      }
      if (out.failed) logger[out.gave_up ? "error" : "warn"](`[notifyEmail] ${out.failed} notification(s) not emailed${out.gave_up ? `, ${out.gave_up} given up` : ", will try again"}: ${out.error || "unknown error"}`);
    } catch (err) {
      logger.error(`[notifyEmail] sender stopped: ${err?.message}`);
    }
    return out;
  }

  return { flush };
}

let mailer = null;
/** The sender bound to the real database (the minute job). */
function flushNotificationEmails(opts) {
  if (!mailer) mailer = createNotificationMailer({ db: () => require("./admin.cjs") /* VPS: was ./admin */.db });
  return mailer.flush(opts);
}

module.exports = {
  EMAIL_SWITCHES, OFF_BY_DEFAULT, COLL, WINDOW_MS, DIGEST_MAX,
  switchOf, emailSwitchOn, wantsEmail, canSeeWorkspace, queueNotificationEmail, createNotificationMailer, flushNotificationEmails,
};
