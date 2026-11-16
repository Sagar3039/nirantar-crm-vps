/**
 * Memberships: courses -> modules -> lessons, offers, member access and the member portal.
 *
 * Staff build content in Firestore directly (Course / CourseModule / Lesson / Offer are tenant docs).
 * Everything member-facing goes through these functions, so members never read Firestore themselves:
 *
 *   memberGrantAccess       staff   give a person (by email) access to an offer (creates Member + Auth user)
 *   memberRevokeAccess      staff   revoke one offer, or the whole membership
 *   memberPortalInfo        public  account name + free offers shown on the portal sign-in screen
 *   memberClaimFreeOffer    public  join a free offer by email (rate limited)
 *   memberPortalSession     member  the signed-in member's courses, lessons and progress
 *   memberMarkLessonComplete member mark / unmark a lesson complete
 *   membershipsOnPayment    trigger PayTransaction succeeded for an offer's payment link -> grant access
 *
 * Members are Firebase Auth users carrying the custom claim `member_of: [accountId, ...]`. Granting access
 * only ever MERGES that one claim into the user's existing claims: staff claims are never touched and the
 * Users (staff profile) collection is never written here.
 */
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { admin, db } = require("../lib/admin");
const { requireAccountAccess, requirePermission, requireString, loadSubAccount } = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_MEMBER_OF = 40; // custom claims are capped at 1000 bytes
const DAY_MS = 86400000;

// ---- Pure helpers (unit tested) ---------------------------------------------

function normalizeEmail(v) {
  return String(v || "").trim().toLowerCase();
}

/** Course ids a member may open: union of their non-revoked access grants. */
function accessibleCourseIds(accessDocs) {
  const ids = new Set();
  for (const a of Array.isArray(accessDocs) ? accessDocs : []) {
    if (!a || a.revoked_at) continue;
    for (const id of Array.isArray(a.course_ids) ? a.course_ids : []) if (id) ids.add(String(id));
  }
  return ids;
}

/** Earliest grant time covering a course (drip schedules count from here). */
function courseGrantedAt(accessDocs, courseId) {
  let best = null;
  for (const a of accessDocs || []) {
    if (!a || a.revoked_at || !(a.course_ids || []).includes(courseId)) continue;
    const t = Date.parse(a.created_at || "");
    if (Number.isFinite(t) && (best === null || t < best)) best = t;
  }
  return best;
}

/** Is a lesson open yet? drip_days counts from when the member got the course. */
function lessonUnlocked(lesson, grantedAtMs, now = Date.now()) {
  const days = Number(lesson?.drip_days);
  if (!Number.isFinite(days) || days <= 0) return true;
  if (!Number.isFinite(grantedAtMs)) return false;
  return now >= grantedAtMs + days * DAY_MS;
}

/** Whole-number percent of lessons completed. */
function progressPercent(lessonIds, completedIds) {
  const all = Array.from(new Set(lessonIds || []));
  if (!all.length) return 0;
  const done = new Set(completedIds || []);
  return Math.round((all.filter((id) => done.has(id)).length / all.length) * 100);
}

/** Add / remove one account in the member_of claim, keeping every other claim as it is. */
function mergeMemberClaims(existing, accountId, add) {
  const claims = { ...(existing && typeof existing === "object" ? existing : {}) };
  const list = Array.isArray(claims.member_of) ? claims.member_of.filter((x) => typeof x === "string" && x) : [];
  const next = add ? Array.from(new Set([...list, accountId])) : list.filter((x) => x !== accountId);
  if (next.length > MAX_MEMBER_OF) throw new HttpsError("failed-precondition", "This person is a member of too many accounts.");
  if (next.length) claims.member_of = next;
  else delete claims.member_of;
  return claims;
}

/** Does a successful payment pay for this offer? */
function offerMatchesTransaction(offer, tx) {
  return Boolean(
    offer && tx &&
    offer.price_type === "paid" &&
    offer.status !== "archived" &&
    offer.pay_link_id &&
    tx.source === "link" &&
    tx.source_id === offer.pay_link_id &&
    tx.account_id === offer.sub_account_id
  );
}

const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title || "").localeCompare(String(b.title || ""));

// ---- Firestore + Auth -------------------------------------------------------

const authApi = () => admin.auth();

async function loadDoc(coll, id) {
  if (!id || typeof id !== "string") return null;
  const snap = await db.collection(coll).doc(id).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function ensureAuthUser(email, name) {
  const auth = authApi();
  try {
    return await auth.getUserByEmail(email);
  } catch (err) {
    if (err?.code !== "auth/user-not-found") throw err;
    return auth.createUser({ email, emailVerified: false, ...(name ? { displayName: name.slice(0, 100) } : {}) });
  }
}

async function setMemberClaim(uid, accountId, add) {
  const auth = authApi();
  const user = await auth.getUser(uid);
  const next = mergeMemberClaims(user.customClaims || {}, accountId, add);
  await auth.setCustomUserClaims(uid, next);
}

async function findContactId(accountId, email) {
  if (!email) return null;
  const q = await db.collection("Contact").where("sub_account_id", "==", accountId).where("email", "==", email).limit(1).get();
  return q.empty ? null : q.docs[0].id;
}

// ---- Welcome email ------------------------------------------------------------

const DEFAULT_WELCOME_SUBJECT = "Your access to {{membership.offer_name}}";
const DEFAULT_WELCOME_BODY = [
  "Hi {{contact.first_name}},",
  "",
  "You now have access to {{membership.offer_name}} from {{location.name}}.",
  "",
  "Open your courses here (this link signs you in, no password needed):",
  "{{membership.login_link}}",
  "",
  "If the link has expired, go to {{membership.portal_link}} and enter this email address to get a new one.",
].join("\n");

const escHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function portalBaseUrl() {
  const configured = String(process.env.APP_BASE_URL || "").split(",").map((s) => s.trim().replace(/\/+$/, "")).find(Boolean);
  return configured || `https://${process.env.GCLOUD_PROJECT || "nirantarcrm"}.web.app`;
}

/** Overridable in tests. */
const welcomeDeps = {
  /** One-time sign-in link for the member portal (falls back to the plain portal URL). */
  async loginLink(email, portalUrl) {
    try {
      return await authApi().generateSignInWithEmailLink(email, { url: portalUrl, handleCodeInApp: true });
    } catch (err) {
      console.warn("[memberships] sign-in link not generated, sending the portal URL instead:", err?.message);
      return portalUrl;
    }
  },
  /** Platform sender: the sub-account's email settings, then the agency default (see email.resolveDefaultSender). */
  async send(message) {
    return require("../email").sendEmailInternal(message);
  },
};

/**
 * Welcome email for a new grant: the offer's own welcome_subject / welcome_body (merge tags allowed) or the
 * default text, with the login link. Never throws - the grant itself already succeeded. Returns the outcome.
 */
async function sendWelcomeEmail({ subAccount, offer, email, name = "", contactId = null }) {
  if (offer?.welcome_email_enabled === false) return { status: "disabled" };
  try {
    const { loadMergeContext, renderTemplate } = require("../lib/templateRender");
    const portalUrl = `${portalBaseUrl()}/portal/${subAccount.id}`;
    const loginLink = await welcomeDeps.loginLink(email, portalUrl);
    let contact = contactId ? await loadDoc("Contact", contactId) : null;
    if (contact && contact.sub_account_id !== subAccount.id) contact = null;
    if (!contact) {
      const [first, ...rest] = String(name || "").trim().split(/\s+/).filter(Boolean);
      contact = { first_name: first || "", last_name: rest.join(" "), email };
    }
    const subjectTpl = String(offer.welcome_subject || "").trim() || DEFAULT_WELCOME_SUBJECT;
    const bodyTpl = String(offer.welcome_body || "").trim() || DEFAULT_WELCOME_BODY;
    const ctx = await loadMergeContext({
      subAccountId: subAccount.id, subAccount, contact, texts: [subjectTpl, bodyTpl],
      extra: { "membership.login_link": loginLink, "membership.portal_link": portalUrl, "membership.offer_name": offer.name || "your membership" },
    });
    const subject = renderTemplate(subjectTpl, ctx).replace(/\s+/g, " ").trim() || "Your membership access";
    const text = renderTemplate(bodyTpl, ctx);
    const linked = renderTemplate(bodyTpl, ctx, { escape: escHtml })
      .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1">$1</a>');
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${linked}</div>`;
    await welcomeDeps.send({ to: email, subject, text, html, subAccountId: subAccount.id });
    return { status: "sent", at: new Date().toISOString() };
  } catch (err) {
    console.warn(`[memberships] welcome email to ${email} not sent:`, err?.message);
    return { status: "failed", error: String(err?.message || "Email failed").slice(0, 300), at: new Date().toISOString() };
  }
}

/**
 * Give `email` access to `offer` in `subAccount`. Idempotent: one Member per (account, email) and one
 * MemberAccess per (member, offer). A new (or re-granted) access sends the welcome email with the login link
 * unless sendWelcome is false. Returns { memberId, created, welcome_email }.
 */
async function grantAccess({ subAccount, offer, email: rawEmail, name = "", source = "manual", grantedBy = null, sendWelcome = true }) {
  const email = normalizeEmail(rawEmail);
  if (!EMAIL_REGEX.test(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  if (!offer || offer.sub_account_id !== subAccount.id) throw new HttpsError("not-found", "Offer not found in this account.");
  const now = new Date().toISOString();
  const cleanName = String(name || "").trim().slice(0, 120);

  const user = await ensureAuthUser(email, cleanName);
  await setMemberClaim(user.uid, subAccount.id, true);

  const existing = await db.collection("Member").where("sub_account_id", "==", subAccount.id).where("email", "==", email).limit(1).get();
  let memberId;
  let created = false;
  if (existing.empty) {
    const ref = await db.collection("Member").add({
      sub_account_id: subAccount.id,
      agency_id: subAccount.agency_id || null,
      email,
      name: cleanName,
      uid: user.uid,
      contact_id: await findContactId(subAccount.id, email),
      status: "active",
      created_at: now,
      updated_at: now,
    });
    memberId = ref.id;
    created = true;
  } else {
    const doc = existing.docs[0];
    memberId = doc.id;
    const cur = doc.data();
    await doc.ref.update({
      uid: user.uid,
      status: "active",
      ...(cleanName && !cur.name ? { name: cleanName } : {}),
      updated_at: now,
    });
  }

  const accessRef = db.collection("MemberAccess").doc(`${memberId}_${offer.id}`);
  const prior = await accessRef.get();
  await accessRef.set({
    sub_account_id: subAccount.id,
    agency_id: subAccount.agency_id || null,
    member_id: memberId,
    member_email: email,
    offer_id: offer.id,
    offer_name: offer.name || "",
    course_ids: Array.isArray(offer.course_ids) ? offer.course_ids.map(String) : [],
    source,
    granted_by: grantedBy,
    created_at: prior.exists && !prior.data().revoked_at ? prior.data().created_at : now,
    revoked_at: null,
    ...(prior.exists && prior.data().welcome_email ? { welcome_email: prior.data().welcome_email } : {}),
  });

  // Welcome email only for a new (or re-activated) grant, so re-granting / a duplicate payment event sends nothing.
  const newGrant = !prior.exists || Boolean(prior.data().revoked_at);
  let welcome = null;
  if (newGrant && sendWelcome) {
    const memberDoc = await loadDoc("Member", memberId);
    welcome = await sendWelcomeEmail({ subAccount, offer, email, name: cleanName || memberDoc?.name || "", contactId: memberDoc?.contact_id || null });
    await accessRef.update({ welcome_email: welcome }).catch(() => null);
  }
  // Workflow trigger "Membership access granted" (queued runs; never throws).
  if (newGrant) {
    const memberDoc = await loadDoc("Member", memberId).catch(() => null);
    await require("../automation/emit").emitMembership("granted", { subAccountId: subAccount.id, member: { id: memberId, email, contact_id: memberDoc?.contact_id || null }, offer, source });
  }
  return { memberId, created, welcome_email: welcome };
}

/** Revoke one offer, or (no offerId) the whole membership including the portal claim. */
async function revokeAccess({ accountId, memberId, offerId = null }) {
  const member = await loadDoc("Member", memberId);
  if (!member || member.sub_account_id !== accountId) throw new HttpsError("not-found", "Member not found.");
  const now = new Date().toISOString();
  const grants = await db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("member_id", "==", memberId).get();
  let revoked = 0;
  const emit = require("../automation/emit");
  for (const d of grants.docs) {
    if (offerId && d.data().offer_id !== offerId) continue;
    if (d.data().revoked_at) continue;
    await d.ref.update({ revoked_at: now });
    revoked++;
    // Workflow trigger "Membership access revoked" (queued runs; never throws).
    await emit.emitMembership("revoked", { subAccountId: accountId, member, offer: { id: d.data().offer_id, name: d.data().offer_name || "" } });
  }
  if (!offerId) {
    await db.collection("Member").doc(memberId).update({ status: "revoked", updated_at: now });
    if (member.uid) await setMemberClaim(member.uid, accountId, false).catch((err) => console.warn("[memberships] claim removal failed:", err?.message));
  }
  return { revoked };
}

async function activeMemberFor(accountId, auth) {
  if (!auth) throw new HttpsError("unauthenticated", "Sign in to open your courses.");
  const q = await db.collection("Member").where("sub_account_id", "==", accountId).where("uid", "==", auth.uid).limit(1).get();
  const member = q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() };
  if (!member || member.status !== "active") throw new HttpsError("permission-denied", "No membership found for this email.");
  const claims = Array.isArray(auth.token?.member_of) ? auth.token.member_of : [];
  if (!claims.includes(accountId)) throw new HttpsError("failed-precondition", "refresh_token: your access was just granted. Reload the page.");
  return member;
}

async function buildPortalSession(accountId, member, now = Date.now()) {
  const grantsSnap = await db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get();
  const grants = grantsSnap.docs.map((d) => d.data());
  const courseIds = Array.from(accessibleCourseIds(grants));
  const progressSnap = await db.collection("LessonProgress").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get();
  const completed = new Set(progressSnap.docs.map((d) => d.data().lesson_id));

  const courses = [];
  for (const courseId of courseIds) {
    const course = await loadDoc("Course", courseId);
    if (!course || course.sub_account_id !== accountId || course.status !== "published") continue;
    const grantedAt = courseGrantedAt(grants, courseId);
    const mods = (await db.collection("CourseModule").where("sub_account_id", "==", accountId).where("course_id", "==", courseId).get()).docs
      .map((d) => ({ id: d.id, ...d.data() })).sort(byOrder);
    const lessons = (await db.collection("Lesson").where("sub_account_id", "==", accountId).where("course_id", "==", courseId).get()).docs
      .map((d) => ({ id: d.id, ...d.data() })).sort(byOrder);
    const lessonView = (l) => {
      const unlocked = lessonUnlocked(l, grantedAt, now);
      const base = { id: l.id, title: l.title || "Untitled lesson", type: l.type || "text", completed: completed.has(l.id), unlocked };
      if (!unlocked) return { ...base, unlocks_at: new Date(grantedAt + Number(l.drip_days) * DAY_MS).toISOString() };
      return { ...base, video_url: l.video_url || "", body: l.body || "", files: Array.isArray(l.files) ? l.files.filter((f) => f && f.url).map((f) => ({ name: f.name || "File", url: f.url })) : [] };
    };
    const modules = mods.map((m) => ({ id: m.id, title: m.title || "Module", lessons: lessons.filter((l) => l.module_id === m.id).map(lessonView) }));
    const loose = lessons.filter((l) => !mods.some((m) => m.id === l.module_id));
    if (loose.length) modules.push({ id: "_other", title: "More lessons", lessons: loose.map(lessonView) });
    courses.push({
      id: course.id,
      title: course.title || "Course",
      description: course.description || "",
      cover_url: course.cover_url || "",
      progress: progressPercent(lessons.map((l) => l.id), [...completed]),
      modules,
    });
  }
  return { member: { id: member.id, name: member.name || "", email: member.email }, courses };
}

// ---- Callables --------------------------------------------------------------

/** Memberships are an Unlimited / Agency Pro module: refuse when this account's plan doesn't include it. */
const assertMemberships = (accountId) => require("../billing/hooks").checkModule(accountId, "memberships", "Memberships");

async function staffContext(request, action) {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "general", action);
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  await assertMemberships(accountId);
  return { accountId, caller, subAccount };
}

const memberGrantAccess = onCall(async (request) => {
  const { subAccount, caller } = await staffContext(request, "edit");
  const offer = await loadDoc("Offer", requireString(request.data?.offerId, "offerId"));
  if (!offer || offer.sub_account_id !== subAccount.id) throw new HttpsError("not-found", "Offer not found in this account.");
  await enforceRateLimit("member_grant", subAccount.id, 60);
  const result = await grantAccess({ subAccount, offer, email: request.data?.email, name: request.data?.name, source: "manual", grantedBy: caller.uid, sendWelcome: request.data?.sendWelcomeEmail !== false });
  return { success: true, ...result };
});

const memberRevokeAccess = onCall(async (request) => {
  const { accountId } = await staffContext(request, "edit");
  const memberId = requireString(request.data?.memberId, "memberId");
  const offerId = request.data?.offerId ? String(request.data.offerId) : null;
  return { success: true, ...(await revokeAccess({ accountId, memberId, offerId })) };
});

const memberPortalInfo = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await enforceRateLimit("member_portal_info", accountId, 300);
  const sub = await loadSubAccount(accountId);
  if (!sub) throw new HttpsError("not-found", "This member portal does not exist.");
  await assertMemberships(accountId);
  const offers = await db.collection("Offer").where("sub_account_id", "==", accountId).where("status", "==", "active").get();
  return {
    name: sub.business_name || sub.name || "Member portal",
    free_offers: offers.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => o.price_type === "free").map((o) => ({ id: o.id, name: o.name || "Free access", description: o.description || "" })),
  };
});

const memberClaimFreeOffer = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await enforceRateLimit("member_claim", accountId, 20);
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "This member portal does not exist.");
  await assertMemberships(accountId);
  const offer = await loadDoc("Offer", requireString(request.data?.offerId, "offerId"));
  if (!offer || offer.sub_account_id !== accountId || offer.status !== "active" || offer.price_type !== "free") {
    throw new HttpsError("not-found", "This free offer is not available.");
  }
  await grantAccess({ subAccount, offer, email: request.data?.email, name: request.data?.name, source: "free" });
  return { success: true }; // no member id: callers are anonymous
});

const memberPortalSession = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await assertMemberships(accountId);
  const member = await activeMemberFor(accountId, request.auth);
  return buildPortalSession(accountId, member);
});

const memberMarkLessonComplete = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  const member = await activeMemberFor(accountId, request.auth);
  const lesson = await loadDoc("Lesson", requireString(request.data?.lessonId, "lessonId"));
  if (!lesson || lesson.sub_account_id !== accountId) throw new HttpsError("not-found", "Lesson not found.");
  const grants = (await db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get()).docs.map((d) => d.data());
  if (!accessibleCourseIds(grants).has(lesson.course_id)) throw new HttpsError("permission-denied", "You do not have access to this course.");
  if (!lessonUnlocked(lesson, courseGrantedAt(grants, lesson.course_id))) throw new HttpsError("failed-precondition", "This lesson is not unlocked yet.");
  const ref = db.collection("LessonProgress").doc(`${member.id}_${lesson.id}`);
  if (request.data?.completed === false) {
    await ref.delete();
  } else {
    await ref.set({ sub_account_id: accountId, agency_id: member.agency_id || null, member_id: member.id, course_id: lesson.course_id, lesson_id: lesson.id, completed_at: new Date().toISOString() });
  }
  return { success: true };
});

// ---- Purchases --------------------------------------------------------------

async function handlePaymentWrite(before, after) {
  if (!after || after.status !== "succeeded" || before?.status === "succeeded") return 0;
  if (after.source !== "link" || !after.account_id || !after.source_id) return 0;
  const email = normalizeEmail(after.customer_email);
  if (!EMAIL_REGEX.test(email)) return 0;
  const offers = await db.collection("Offer").where("sub_account_id", "==", after.account_id).where("pay_link_id", "==", after.source_id).get();
  const matching = offers.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => o.status === "active" && offerMatchesTransaction(o, after));
  if (!matching.length) return 0;
  const subAccount = await loadSubAccount(after.account_id);
  if (!subAccount) return 0;
  for (const offer of matching) {
    await grantAccess({ subAccount, offer, email, name: after.customer_name || "", source: "purchase" });
  }
  return matching.length;
}

const membershipsOnPayment = onDocumentWritten({ document: "PayTransaction/{docId}", retry: false }, async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  try {
    await handlePaymentWrite(before, after);
  } catch (err) {
    console.error(`[memberships] payment ${event.params.docId} grant failed:`, err);
  }
});

module.exports = {
  cloudFunctions: {
    memberGrantAccess,
    memberRevokeAccess,
    memberPortalInfo,
    memberClaimFreeOffer,
    memberPortalSession,
    memberMarkLessonComplete,
    membershipsOnPayment,
  },
  normalizeEmail,
  accessibleCourseIds,
  courseGrantedAt,
  lessonUnlocked,
  progressPercent,
  mergeMemberClaims,
  offerMatchesTransaction,
  grantAccess,
  sendWelcomeEmail,
  welcomeDeps,
  revokeAccess,
  activeMemberFor,
  buildPortalSession,
  handlePaymentWrite,
};
