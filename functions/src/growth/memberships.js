/**
 * Memberships: courses -> modules -> lessons, offers, member access and the member portal.
 *
 * Staff build content in Firestore directly (Course / CourseModule / Lesson are tenant docs; an Offer's welcome-email
 * fields are server-owned and saved through membershipsStaff.saveOffer). Everything member-facing goes through these
 * functions, so members never read Firestore themselves:
 *
 *   memberGrantAccess        staff   give a person (by email) access to an offer (creates Member + Contact + Auth user)
 *   memberRevokeAccess       staff   revoke one offer, or the whole membership
 *   membershipsStaff         staff   one multiplexed callable: saveOffer, deleteContent, resendLogin, importMembers,
 *                                    memberDetail, stats
 *   memberPortalInfo         public  account name + free offers shown on the portal sign-in screen
 *   memberClaimFreeOffer     public  join a free offer by email (rate limited per account, email and IP)
 *   memberPortalSession      member  the signed-in member's courses, lessons and progress
 *   memberMarkLessonComplete member  mark / unmark a lesson complete
 *   membershipsOnPayment     trigger PayTransaction: succeeded link payment -> grant; refunded / disputed -> revoke
 *
 * Members are Firebase Auth users carrying the custom claim `member_of: [accountId, ...]`; Auth users created here
 * also carry `portal_login: true`, which is never removed (auth.ensureUserProfile never lets such a login claim a staff
 * profile, invite or sub-account). Granting access only ever MERGES those claims into the user's existing claims
 * (serialized through the server-only MemberClaim/{uid} mirror): staff claims are never touched and the Users (staff
 * profile) collection is never written here. An existing Auth user is only bound when its holder proved the address.
 *
 * Sign-in links. A one-time Firebase sign-in link is minted only for a plain member account (see signInLinkAllowed /
 * mayMintSignInLink: no staff profile, no other identity for the address, no other claims, no other portal, never
 * signed in) and it is never a merge tag: the server appends it as a fixed block after the tenant's text. An email
 * carrying one goes out through the PLATFORM's sender (never the tenant's own email account, whose owner could read
 * it) with click / open tracking off; without a platform sender Firebase Auth emails its own sign-in link and the
 * tenant's welcome follows without one (lib/credentialMail). Everyone else gets the portal URL and asks for a link
 * there (emailPortalLink: to their own mailbox, the same way). Plain welcome / login emails use the tenant's email
 * settings.
 */
const crypto = require("node:crypto");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");
const { admin, db } = require("../lib/admin");
const { requireAccountAccess, requirePermission, requireString, loadSubAccount } = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const { renderSpec: renderEmail } = require("../lib/emailLayout");

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID_REGEX = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_MEMBER_OF = 40; // custom claims are capped at 1000 bytes
const DAY_MS = 86400000;
const HOUR_MS = 3600000;
const LOGIN_TOUCH_MS = 15 * 60 * 1000; // Member.last_login_at is written at most every 15 minutes
const BATCH_LIMIT = 450;
const IMPORT_MAX_ROWS = 200;
const HISTORY_MAX = 20;
const LIMITS = {
  claimPerAccountPerMinute: 20,
  claimPerEmailPerHour: 3,
  claimPerIpPerHour: 10,
  resendPerMemberPerHour: 3,
  linkPerEmailPerHour: 6,
  linkPerIpPerHour: 30,
  importRowsPerMinute: 400,
};

// ---- Pure helpers (unit tested) ---------------------------------------------

function normalizeEmail(v) {
  return String(v || "").trim().toLowerCase();
}

const validEmail = (email) => email.length <= 254 && EMAIL_REGEX.test(email);

/** A grant that still gives access (legacy grants only carry revoked_at). */
const isActiveGrant = (g) => Boolean(g) && !g.revoked_at && g.status !== "revoked";

/** Grant sources that are a staff decision (they override a purchase: see grantAccess manual_override). */
const STAFF_GRANT_SOURCES = ["manual", "import"];

/** The payments a grant stands on: transaction_ids, or (legacy grants written before that list) transaction_id. */
function paidByTransactions(grant) {
  if (Array.isArray(grant?.transaction_ids)) return grant.transaction_ids.filter(Boolean);
  return grant?.transaction_id ? [grant.transaction_id] : [];
}

/**
 * Course ids one grant opens: the LIVE offer's course_ids when the offer still exists and isn't archived (so editing
 * an offer reaches everyone who has it), else the copy stored on the grant.
 */
function grantCourseIds(grant, offersById = null) {
  const live = offersById ? offersById[grant?.offer_id] : null;
  const ids = live && live.status !== "archived" && Array.isArray(live.course_ids) ? live.course_ids : grant?.course_ids;
  return Array.isArray(ids) ? ids.filter(Boolean).map(String) : [];
}

/** Course ids a member may open: union of their active grants (live offers when given). */
function effectiveCourseIds(accessDocs, offersById = null) {
  const ids = new Set();
  for (const a of Array.isArray(accessDocs) ? accessDocs : []) {
    if (!isActiveGrant(a)) continue;
    for (const id of grantCourseIds(a, offersById)) ids.add(id);
  }
  return ids;
}

/** Same, from the copies stored on the grants only. */
const accessibleCourseIds = (accessDocs) => effectiveCourseIds(accessDocs, null);

/** Earliest grant time covering a course (drip schedules count from here). */
function courseGrantedAt(accessDocs, courseId, offersById = null) {
  let best = null;
  for (const a of accessDocs || []) {
    if (!isActiveGrant(a) || !grantCourseIds(a, offersById).includes(courseId)) continue;
    const t = Date.parse(a.created_at || "");
    if (Number.isFinite(t) && (best === null || t < best)) best = t;
  }
  return best;
}

/** The offer of the earliest active grant covering a course (null when none). */
function offerForCourse(accessDocs, courseId, offersById = null) {
  let best = null;
  for (const a of accessDocs || []) {
    if (!isActiveGrant(a) || !grantCourseIds(a, offersById).includes(courseId)) continue;
    if (!best || String(a.created_at || "") < String(best.created_at || "")) best = a;
  }
  return best?.offer_id || null;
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
  return courseProgress(lessonIds, completedIds).pct;
}

/** { done, total, pct } of one course. */
function courseProgress(lessonIds, completedIds) {
  const all = Array.from(new Set(lessonIds || []));
  const done = new Set(completedIds || []);
  const n = all.filter((id) => done.has(id)).length;
  return { done: n, total: all.length, pct: all.length ? Math.round((n / all.length) * 100) : 0 };
}

/**
 * Custom claims this module owns. `member_of` lists the portals; `portal_login: true` marks an Auth user this module
 * CREATED (or an untouched shell it adopted). portal_login is never removed - revoking every membership keeps it - so
 * auth.ensureUserProfile can always tell a customer login (whose first sign-in link may have been readable by a
 * tenant) from a staff login and never lets it claim a staff profile, an invite or a sub-account by e-mail.
 */
const MEMBER_CLAIM_KEYS = ["member_of", "portal_login"];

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

/**
 * The Auth claims for a MemberClaim mirror state ({ member_of, portal_login }): every other claim kept as it is,
 * member_of replaced by the mirror's list, portal_login only ever added.
 */
function claimsFromMirror(existing, mirror) {
  const claims = { ...(existing && typeof existing === "object" ? existing : {}) };
  const list = Array.isArray(mirror?.member_of) ? mirror.member_of.filter((x) => typeof x === "string" && x) : [];
  if (list.length) claims.member_of = list;
  else delete claims.member_of;
  if (mirror?.portal_login === true || claims.portal_login === true) claims.portal_login = true;
  return claims;
}

/**
 * May the server mint a one-time sign-in link for this Auth user? Only a plain member account: no staff profile
 * (Users/{uid}), no other identity for the address (`otherIdentity`: a Users profile under another uid, a legacy User
 * invite or an unclaimed SubAccount owner_email - see emailHasOtherIdentity), no custom claim besides the member
 * ones, no portal of another account, not disabled, never signed in and no sign-in method yet (providerData empty:
 * Firebase lists an email-link sign-in as "password", so any sign-in at all counts). Everyone else gets the portal URL
 * and asks Firebase for a link there.
 */
function signInLinkAllowed(user, accountId, { staffProfile = false, otherIdentity = false } = {}) {
  if (!user || staffProfile || otherIdentity || user.disabled) return false;
  const claims = user.customClaims && typeof user.customClaims === "object" ? user.customClaims : {};
  if (Object.keys(claims).some((k) => !MEMBER_CLAIM_KEYS.includes(k))) return false;
  const portals = Array.isArray(claims.member_of) ? claims.member_of : [];
  if (portals.some((x) => x !== accountId)) return false;
  if (Array.isArray(user.providerData) && user.providerData.length) return false;
  if (user.phoneNumber) return false;
  if (user.metadata?.lastSignInTime) return false;
  return true;
}

/** Providers whose sign-in proves the address they report (Microsoft does not: tenant admins set any address). */
const EMAIL_PROVING_PROVIDERS = ["google.com", "apple.com"];

/** Has the holder of this EXISTING Auth user proven they own `email`? */
function emailProvenBy(user, email) {
  const want = normalizeEmail(email);
  if (!user || !want) return false;
  if (user.emailVerified === true && normalizeEmail(user.email) === want) return true;
  const providers = Array.isArray(user.providerData) ? user.providerData : [];
  return providers.some((p) => EMAIL_PROVING_PROVIDERS.includes(p?.providerId) && normalizeEmail(p.email) === want);
}

/**
 * An Auth user nobody holds a way into: created by the Admin SDK with no sign-in method (memberships creates exactly
 * these), no phone, never signed in, no claims besides the member ones and no staff profile. Whoever opens it later
 * has to prove the address (email-link sign-in or a password reset), so binding a membership to it is safe.
 */
function untouchedShell(user, { staffProfile = false } = {}) {
  if (!user || staffProfile) return false;
  const claims = user.customClaims && typeof user.customClaims === "object" ? user.customClaims : {};
  if (Object.keys(claims).some((k) => !MEMBER_CLAIM_KEYS.includes(k))) return false;
  if (Array.isArray(user.providerData) && user.providerData.length) return false;
  return !user.phoneNumber && !user.metadata?.lastSignInTime;
}

/** Does a successful payment pay for this offer? (Inactive offers still count: the buyer paid.) */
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

/** An http(s) URL as given (trimmed), or "" - lesson videos, files and covers never pass javascript:/data: through. */
function safeUrl(v) {
  const s = String(v ?? "").trim();
  if (!s || s.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(s)) return "";
  try {
    const u = new URL(s);
    return u.protocol === "https:" || u.protocol === "http:" ? s : "";
  } catch {
    return "";
  }
}

// Anything a mail client may turn into a link: scheme://..., www...., pseudo-schemes, bare domains with a path.
const URL_LIKE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"']*|\bwww\.[^\s<>"']+|\b(?:javascript|vbscript|data|file|blob):(?=\S)[^\s<>"']*|\b(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"']*/gi;

/** Text with every URL-looking token removed (subjects, names, offer names in emails). */
function stripUrls(v) {
  return String(v ?? "").replace(URL_LIKE, "").replace(/\s{2,}/g, " ").trim();
}

/** A name / label safe to put in an email: one line, no URLs, capped. */
function plainText(v, max = 80) {
  return stripUrls(String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ")).slice(0, max).trim();
}

/** Merge tags a welcome email may use. Nothing URL-bearing: the sign-in / portal link is appended by the server. */
const SAFE_TAGS = new Set([
  "contact.first_name", "contact.last_name", "contact.name", "contact.full_name", "contact.email",
  "location.name", "location.phone", "location.email", "membership.offer_name", "membership.greeting",
]);
const TAG_RE = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Drops every merge tag outside SAFE_TAGS ({{membership.login_link}}, {{trigger_link.x}}, {{custom_values.x}}...). */
function filterTemplateTags(tpl) {
  return String(tpl ?? "").replace(TAG_RE, (m, key) => (SAFE_TAGS.has(String(key).trim().toLowerCase()) ? `{{${String(key).trim()}}}` : ""));
}

const unknownTags = (tpl) => [...String(tpl ?? "").matchAll(TAG_RE)].map((m) => String(m[1]).trim()).filter((k) => !SAFE_TAGS.has(k.toLowerCase()));

const OFFER_STATUSES = ["active", "inactive", "archived"];
const PRICE_TYPES = ["free", "paid"];

/**
 * Validates staff input for an Offer (membershipsStaff.saveOffer). Returns the clean fields or throws invalid-argument.
 * welcome_subject: one line, no links; welcome_body: at most one https:// link (no javascript:/data:/http: links),
 * merge tags from SAFE_TAGS only (the sign-in link is always added below the text by the server).
 */
function validateOfferInput(input) {
  const o = input && typeof input === "object" ? input : {};
  const bad = (m) => { throw new HttpsError("invalid-argument", m); };
  const name = String(o.name ?? "").trim();
  if (!name) bad("Give the offer a name.");
  if (name.length > 120) bad("The offer name can be at most 120 characters.");
  const description = String(o.description ?? "").trim();
  if (description.length > 2000) bad("The description can be at most 2,000 characters.");
  const courseIds = Array.isArray(o.course_ids) ? Array.from(new Set(o.course_ids.map((x) => String(x || "").trim()).filter(Boolean))) : [];
  if (courseIds.length > 100) bad("An offer can include at most 100 courses.");
  if (courseIds.some((id) => !ID_REGEX.test(id))) bad("Invalid course id.");
  const priceType = o.price_type === undefined || o.price_type === null || o.price_type === "" ? "free" : String(o.price_type);
  if (!PRICE_TYPES.includes(priceType)) bad("Price type must be free or paid.");
  const payLinkId = priceType === "paid" ? String(o.pay_link_id ?? "").trim() : "";
  if (priceType === "paid" && !ID_REGEX.test(payLinkId)) bad("Choose the payment link buyers pay through.");
  const status = o.status === undefined || o.status === null || o.status === "" ? "active" : String(o.status);
  if (!OFFER_STATUSES.includes(status)) bad("Status must be active, inactive or archived.");

  const subject = String(o.welcome_subject ?? "").trim();
  if (subject.length > 150) bad("The welcome email subject can be at most 150 characters.");
  if (/[\r\n]/.test(subject)) bad("The welcome email subject must be one line.");
  if (subject.match(URL_LIKE)) bad("The welcome email subject cannot contain links.");
  const body = String(o.welcome_body ?? "").replace(/\r\n?/g, "\n").trim();
  if (body.length > 5000) bad("The welcome email text can be at most 5,000 characters.");
  const links = body.match(URL_LIKE) || [];
  for (const l of links) {
    let ok = false;
    try { ok = /^https:\/\//i.test(l) && new URL(l).protocol === "https:"; } catch { ok = false; }
    if (!ok) bad("Links in the welcome email must start with https:// (javascript:, data: and http: links are not allowed).");
  }
  if (links.length > 1) bad("The welcome email can contain at most one link. The sign-in link is added automatically below your text.");
  const tags = [...unknownTags(subject), ...unknownTags(body)];
  if (tags.length) bad(`Unknown merge tag {{${tags[0]}}}. The sign-in link is added automatically below your text; available tags: ${[...SAFE_TAGS].map((t) => `{{${t}}}`).join(", ")}.`);

  return {
    name,
    description,
    course_ids: courseIds,
    price_type: priceType,
    pay_link_id: priceType === "paid" ? payLinkId : null,
    status,
    welcome_email_enabled: o.welcome_email_enabled !== false,
    welcome_subject: subject,
    welcome_body: body,
    grant_on_test_payments: o.grant_on_test_payments === true,
  };
}

const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title || "").localeCompare(String(b.title || ""));
const hashKey = (s) => crypto.createHash("sha256").update(String(s)).digest("hex").slice(0, 32);
/** One Member per (account, email): new members get a deterministic id, so two concurrent grants make one doc. */
const memberDocId = (accountId, email) => `m_${hashKey(`${accountId}|${normalizeEmail(email)}`)}`;
const appendHistory = (history, entry) => [...(Array.isArray(history) ? history : []), entry].slice(-HISTORY_MAX);
const iso = (ms = Date.now()) => new Date(ms).toISOString();

// ---- Firestore + Auth -------------------------------------------------------

const authApi = () => admin.auth();

/** Overridable in tests. */
const deps = {
  /** Memberships are an Unlimited / Agency Pro module (billing/hooks: BillingError -> HttpsError, other failures pass). */
  checkPlan: (accountId) => require("../billing/hooks").checkModule(accountId, "memberships", "Memberships"),
};

async function loadDoc(coll, id) {
  if (!id || typeof id !== "string" || !ID_REGEX.test(id)) return null;
  const snap = await db.collection(coll).doc(id).get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function hasStaffProfile(uid) {
  if (!uid) return false;
  const snap = await db.collection("Users").doc(uid).get();
  return snap.exists;
}

/**
 * Does the address already stand for someone in the staff side of the app, apart from its Auth user? A Users profile
 * (under ANY uid: invite placeholders, phone-only accounts whose profile e-mail was filled in, phone_* uids), a legacy
 * `User` invite, or a SubAccount whose agency-assigned owner_email it is and that has no owner yet.
 * auth.ensureUserProfile can hand any of those to a verified sign-in with the address, so the server never mints a
 * sign-in link for it on somebody else's say-so (the member asks for one on the portal: emailPortalLink).
 * Fails closed: a lookup error counts as "yes".
 */
async function emailHasOtherIdentity(email) {
  const e = normalizeEmail(email);
  if (!e) return false;
  try {
    const [profiles, legacy, owned] = await Promise.all([
      db.collection("Users").where("email", "==", e).limit(1).get(),
      db.collection("User").where("email", "==", e).limit(1).get(),
      db.collection("SubAccount").where("owner_email", "==", e).limit(20).get(),
    ]);
    return !profiles.empty || !legacy.empty || owned.docs.some((d) => !d.data().owner_uid);
  } catch (err) {
    console.warn("[memberships] identity lookup failed, no sign-in link:", err?.message);
    return true;
  }
}

/**
 * The Auth user for `email`, created when missing (and then marked portal_login). An EXISTING account is only bound
 * when its holder has proven the address (verified e-mail, or Google / Apple sign-in with it) or nobody holds a way
 * into it yet (untouchedShell): anyone can register an address they don't own through the public Auth API, and a
 * membership must never be attached to that registration - staff profile or not. Refuses with failed-precondition
 * ("This email is already registered; contact support."). Returns { user, created, staffProfile }.
 */
async function ensureAuthUser(email, name) {
  const auth = authApi();
  let user;
  let created = false;
  try {
    user = await auth.getUserByEmail(email);
  } catch (err) {
    if (err?.code !== "auth/user-not-found") throw err;
    try {
      user = await auth.createUser({ email, emailVerified: false, ...(name ? { displayName: name.slice(0, 100) } : {}) });
      created = true;
    } catch (e) {
      if (e?.code !== "auth/email-already-exists") throw e;
      user = await auth.getUserByEmail(email); // created concurrently
    }
  }
  const staffProfile = await hasStaffProfile(user.uid);
  const shell = !created && untouchedShell(user, { staffProfile });
  if (!created && !shell && !emailProvenBy(user, email)) {
    console.warn(`[memberships] ${email} is registered without proof of the address - not bound to a membership (uid ${user.uid}).`);
    throw new HttpsError("failed-precondition", "This email is already registered; contact support.", { reason: "unverified_account" });
  }
  // Mark it right away (before any link exists), so a grant that fails later still leaves a marked login behind.
  if (created || shell) await updateMemberClaims(user.uid, { portalLogin: true });
  return { user, created, staffProfile };
}

/** How many times updateMemberClaims re-applies the mirror when a concurrent update landed in between. */
const CLAIM_SYNC_ROUNDS = 5;

/**
 * Change one Auth user's member claims without losing a concurrent change: the state lives in MemberClaim/{uid}
 * (server-only mirror, updated in a transaction: { member_of, portal_login, version }), and the Auth claims are always
 * set FROM the mirror's merged state. After writing, the mirror is read again; when another update committed in the
 * meantime its state is applied too, so the last write to Auth is never an older one.
 *   accountId + add   add / remove one portal (omit accountId to change nothing but portalLogin)
 *   portalLogin       true: set portal_login (never removed)
 * The first update of a user seeds the mirror from the claims already on the Auth user.
 */
async function updateMemberClaims(uid, { accountId = null, add = true, portalLogin = false } = {}) {
  const auth = authApi();
  const ref = db.collection("MemberClaim").doc(uid);
  let target = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const cur = snap.exists ? snap.data() : null;
    let list;
    let portal;
    if (cur && Array.isArray(cur.member_of)) {
      list = cur.member_of;
      portal = cur.portal_login === true;
    } else {
      const claims = (await auth.getUser(uid))?.customClaims || {};
      list = Array.isArray(claims.member_of) ? claims.member_of : [];
      portal = claims.portal_login === true;
    }
    const nextList = accountId ? mergeMemberClaims({ member_of: list }, accountId, add).member_of || [] : list;
    const next = { uid, member_of: nextList, portal_login: portal || portalLogin === true, version: (Number(cur?.version) || 0) + 1, updated_at: iso() };
    tx.set(ref, next);
    return next;
  });
  for (let round = 0; round < CLAIM_SYNC_ROUNDS; round++) {
    const user = await auth.getUser(uid);
    await auth.setCustomUserClaims(uid, claimsFromMirror(user?.customClaims, target));
    const latest = await ref.get();
    const now = latest.exists ? latest.data() : null;
    if (!now || Number(now.version) <= Number(target.version)) return;
    target = now;
  }
  console.warn(`[memberships] member claims of ${uid} still changing after ${CLAIM_SYNC_ROUNDS} rounds; the last writer applies them.`);
}

const setMemberClaim = (uid, accountId, add) => updateMemberClaims(uid, { accountId, add });

/**
 * The contact with this email in the sub-account (matched on the address as typed AND lower-cased: contacts saved by
 * staff keep their casing), created like the payments payer contact when missing. Looked up and created in one
 * transaction, so two grants for the same person at once make one contact.
 */
async function ensureContact(subAccount, email, name, source, typedEmail = null) {
  const variants = Array.from(new Set([email, String(typedEmail || "").trim()].filter(Boolean)));
  try {
    return await db.runTransaction(async (tx) => {
      for (const v of variants) {
        const q = await tx.get(db.collection("Contact").where("sub_account_id", "==", subAccount.id).where("email", "==", v).limit(1));
        if (!q.empty) return q.docs[0].id;
      }
      const [first, ...rest] = plainText(name, 120).split(/\s+/).filter(Boolean);
      const now = iso();
      const ref = db.collection("Contact").doc();
      tx.set(ref, {
        first_name: first || email.split("@")[0], last_name: rest.join(" "), email,
        status: source === "purchase" ? "customer" : "lead", source: "Membership",
        sub_account_id: subAccount.id, ...(subAccount.agency_id ? { agency_id: subAccount.agency_id } : {}),
        created_date: now, updated_date: now,
      });
      return ref.id;
    });
  } catch (err) {
    console.warn("[memberships] contact not created:", err?.message);
    return null;
  }
}

/**
 * Hour-window counter in RateLimits (key hashed: emails / IPs never become doc ids). Returns true when this call
 * goes over `limit`.
 */
async function overHourlyLimit(bucket, key, limit, cost = 1) {
  const hour = Math.floor(Date.now() / HOUR_MS);
  const ref = db.collection("RateLimits").doc(`${bucket}_${hashKey(key)}_${hour}`);
  const count = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const next = (snap.exists ? Number(snap.data().count) || 0 : 0) + cost;
    tx.set(ref, { count: next, bucket, window: "hour", updated_at: iso(), expires_at: iso((hour + 2) * HOUR_MS) });
    return next;
  });
  return count > limit;
}

// ---- Welcome / login email ------------------------------------------------------

const DEFAULT_WELCOME_SUBJECT = "Your access to {{membership.offer_name}}";
const DEFAULT_WELCOME_BODY = [
  "{{membership.greeting}}",
  "",
  "You now have access to {{membership.offer_name}} from {{location.name}}.",
].join("\n");
const LOGIN_SUBJECT = "Sign in to your courses";
const LOGIN_BODY = ["{{membership.greeting}}", "", "Here is how to open your courses from {{location.name}}."].join("\n");


function portalBaseUrl() {
  return require("../lib/appUrls").appOrigin();
}

const portalName = (subAccount) => plainText(subAccount.name || subAccount.business_name, 80) || "Member Portal";

/** Overridable in tests. */
const welcomeDeps = {
  /** One-time sign-in link for the member portal. Throws when Firebase can't make one (the portal URL is sent then). */
  async loginLink(email, portalUrl) {
    return authApi().generateSignInWithEmailLink(email, { url: portalUrl, handleCodeInApp: true });
  },
  /**
   * email.sendEmailInternal. Plain welcome / login emails use the sub-account's email settings (then the agency
   * default); a message carrying a sign-in link has platformSender: true (the platform's own email service).
   */
  async send(message) {
    return require("../email").sendEmailInternal(message);
  },
  /** The platform's own sender, or null (then Firebase Auth emails the sign-in link itself: lib/credentialMail). */
  async platformSettings() {
    return require("../email").platformEmailSettings();
  },
};

/**
 * The fixed part after the tenant's text (emailLayout spec): the sign-in link (plain members only), a pointer to the
 * separate sign-in email Firebase Auth sent (`separateEmail`), or the portal URL.
 */
function loginBlock({ signInLink, portalUrl, email, separateEmail = false }) {
  const expired = `If the link has expired, go to ${portalUrl} and enter this email address (${email}) to get a new one.`;
  if (signInLink) {
    return {
      paras: ["Open your courses with the button below. It signs you in, no password needed."],
      cta: { label: "Open your courses", url: signInLink },
      after: [expired],
    };
  }
  if (separateEmail) return { paras: ["We've sent you a separate email with a link that signs you in (no password needed)."], after: [expired] };
  return {
    paras: [`Sign in at ${portalUrl} with this email address (${email}) to open your courses.`],
    cta: { label: "Go to your courses", url: portalUrl },
  };
}

/**
 * Render subject + body (safe tags only) and append the login block. Pure apart from renderTemplate.
 * Returns { subject, text, html }.
 */
function composeMemberEmail({ subjectTpl, bodyTpl, ctx, block, brand }) {
  const { renderTemplate } = require("../lib/templateRender");
  const subject = plainText(renderTemplate(filterTemplateTags(subjectTpl), ctx), 200) || "Your membership access";
  const bodyText = renderTemplate(filterTemplateTags(bodyTpl), ctx).trim();
  // The layout escapes the text; only https:// addresses become links (the tenant's own HTML is never interpreted).
  return renderEmail({ subject, body: { text: bodyText }, ...block }, { brand });
}

/** May the server mint a sign-in link for this Auth user (signInLinkAllowed plus the profile / identity lookups)? */
async function mayMintSignInLink(user, accountId, { staffProfile } = {}) {
  if (!signInLinkAllowed(user, accountId)) return false; // cheap checks first
  const staff = staffProfile === undefined ? await hasStaffProfile(user.uid) : staffProfile;
  if (staff) return false;
  return !(await emailHasOtherIdentity(user.email));
}

/** May the server mint a sign-in link for the Auth user behind `email` (existing members: resend, re-claim)? */
async function linkAllowedForEmail(email, accountId) {
  try {
    const user = await authApi().getUserByEmail(email);
    return await mayMintSignInLink(user, accountId);
  } catch {
    return false;
  }
}

/**
 * Welcome (kind "welcome": the offer's own subject / body or the default) or login reminder (kind "login") email.
 * `linkAllowed` decides between a sign-in link and the portal URL (see signInLinkAllowed). A sign-in link is a
 * credential (lib/credentialMail): with a platform sender, our email carries it through the platform's email service
 * ("platform_email"); without one, Firebase Auth emails its own sign-in link and the tenant's welcome follows with no
 * link, pointing at that email ("firebase_auth"). Otherwise the welcome carries the portal URL ("tenant").
 * `trustedNames: false` (anonymous free claims) keeps every name out of the email: "Hi there,". Never throws - the
 * grant itself already succeeded. Returns the outcome stored on the grant: { status, at, link, delivery }.
 */
async function sendMemberEmail({ subAccount, offer = null, email, contactId = null, linkAllowed = false, trustedNames = true, kind = "welcome" }) {
  if (kind === "welcome" && offer?.welcome_email_enabled === false) return { status: "disabled" };
  try {
    const { loadMergeContext } = require("../lib/templateRender");
    const portalUrl = `${portalBaseUrl()}/portal/${subAccount.id}`;
    let contact = contactId ? await loadDoc("Contact", contactId) : null;
    if (contact && contact.sub_account_id !== subAccount.id) contact = null;
    const first = trustedNames ? plainText(contact?.first_name, 60) : "";
    const last = trustedNames ? plainText(contact?.last_name, 60) : "";
    const safeContact = { id: contact?.id || null, email, first_name: first, last_name: last, name: `${first} ${last}`.trim() };
    const welcome = kind === "welcome";
    const subjectTpl = (welcome && String(offer?.welcome_subject || "").trim()) || (welcome ? DEFAULT_WELCOME_SUBJECT : LOGIN_SUBJECT);
    const bodyTpl = (welcome && String(offer?.welcome_body || "").trim()) || (welcome ? DEFAULT_WELCOME_BODY : LOGIN_BODY);
    const ctx = await loadMergeContext({
      subAccountId: subAccount.id, subAccount, contact: safeContact, user: null, texts: [subjectTpl, bodyTpl],
      extra: { "membership.offer_name": plainText(offer?.name, 120) || "your membership", "membership.greeting": first ? `Hi ${first},` : "Hi there," },
    });
    const brand = portalName(subAccount);
    const compose = (signInLink, separateEmail = false) => composeMemberEmail({ subjectTpl, bodyTpl, ctx, brand, block: loginBlock({ signInLink, portalUrl, email, separateEmail }) });
    // Tracking off everywhere: links would otherwise be rewritten through a click-tracking domain.
    if (linkAllowed) {
      const { deliverCredentialEmail } = require("../lib/credentialMail");
      const res = await deliverCredentialEmail({
        to: email, kind: "sign_in", continueUrl: portalUrl, senderName: brand,
        makeLink: async () => safeUrl(await welcomeDeps.loginLink(email, portalUrl)) || null,
        linkMessage: (link) => ({ ...compose(link), subAccountId: subAccount.id }), // platformSender: the account id is ignored
        notice: () => ({ ...compose(null, true), disableTracking: true }),
        noticeSubAccountId: subAccount.id,
        send: (m) => welcomeDeps.send(m),
        platformSettings: () => welcomeDeps.platformSettings(),
      });
      if (res.sent) {
        return { status: "sent", at: iso(), link: "sign_in", delivery: res.delivery, ...(res.delivery === "firebase_auth" ? { welcome_notice: res.notice_sent ? "sent" : "not_sent" } : {}) };
      }
      console.warn(`[memberships] sign-in email to ${email} not sent (${res.error}); sending the portal URL instead.`);
    }
    await welcomeDeps.send({ to: email, ...compose(null), subAccountId: subAccount.id, disableTracking: true, category: "membership" });
    return { status: "sent", at: iso(), link: "portal", delivery: "tenant" };
  } catch (err) {
    console.warn(`[memberships] ${kind} email to ${email} not sent:`, err?.message);
    return { status: "failed", error: String(err?.message || "Email failed").slice(0, 300), at: iso() };
  }
}

/**
 * A member asking for a sign-in link on the portal's own sign-in screen (authEmail "member_link"; public). Only an
 * active member of this portal is emailed, to their own address and through the platform's sender, so nobody else can
 * read the link; every other address gets the same answer and no email. `url` is the portal page to come back to.
 */
async function emailPortalLink({ accountId, email: rawEmail, url, ip = "" }) {
  const startedAt = Date.now();
  const subAccount = await publicAccount(accountId);
  const email = normalizeEmail(rawEmail);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  await assertMemberships(subAccount.id);
  const { enforceSendLimits } = require("../lib/rateLimit");
  await enforceSendLimits({
    bucket: "member_link", key: hashKey(`${subAccount.id}|${email}`), cooldownMs: 30 * 1000, max: LIMITS.linkPerEmailPerHour, windowMs: HOUR_MS,
    ip, ipBucket: "member_link_ip", ipMax: LIMITS.linkPerIpPerHour, what: "sign-in link",
  });
  const { deliverCredentialEmail, accountMailDown, holdAnswer } = require("../lib/credentialMail");
  const member = await db.collection("Member").where("sub_account_id", "==", subAccount.id).where("email", "==", email).limit(1).get();
  let sent = !accountMailDown("link");
  if (!member.empty && member.docs[0].data().status !== "revoked") {
    const portalUrl = `${portalBaseUrl()}/portal/${subAccount.id}`;
    const back = require("../lib/appUrls").ownAppUrl(url);
    const continueUrl = back && new URL(back).pathname === `/portal/${subAccount.id}` ? back : portalUrl;
    const brand = portalName(subAccount);
    const res = await deliverCredentialEmail({
      to: email, kind: "sign_in", continueUrl, senderName: brand,
      makeLink: async () => safeUrl(await welcomeDeps.loginLink(email, continueUrl)) || null,
      linkMessage: (link) => renderEmail({
        subject: `Sign in to ${brand}`,
        heading: "Your sign-in link",
        intro: `Use the button below to sign in to ${brand}. It works once and expires soon.`,
        cta: { label: "Sign in", url: link },
        footer: "If you did not ask to sign in, ignore this email.",
      }, { brand }),
      send: (m) => welcomeDeps.send(m),
      platformSettings: () => welcomeDeps.platformSettings(),
    });
    sent = res.sent;
  }
  await holdAnswer(startedAt);
  return { ok: true, sent };
}

/** Back-compat wrapper (welcome email of a grant). */
const sendWelcomeEmail = (args) => sendMemberEmail({ ...args, kind: "welcome" });

// ---- Grant / revoke ---------------------------------------------------------------

/** Plan gate result: null when allowed, else the reason. */
async function planRefusal(accountId) {
  try {
    await deps.checkPlan(accountId);
    return null;
  } catch (err) {
    return String(err?.message || "Memberships are not included in this account's plan.");
  }
}

const revokedError = () => new HttpsError("permission-denied", "This membership was revoked. Contact the business to get access again.", { reason: "revoked" });

/** Find the Member for (account, email) or create it under its deterministic id (transaction: no duplicates). */
async function findOrCreateMember({ subAccount, email, fields, existing = null }) {
  const found = existing || await db.collection("Member").where("sub_account_id", "==", subAccount.id).where("email", "==", email).limit(1).get();
  if (!found.empty) return { id: found.docs[0].id, data: found.docs[0].data(), created: false };
  const ref = db.collection("Member").doc(memberDocId(subAccount.id, email));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (snap.exists) return { id: ref.id, data: snap.data(), created: false };
    tx.set(ref, fields);
    return { id: ref.id, data: fields, created: true };
  });
}

/**
 * Give `email` access to `offer` in `subAccount`. Idempotent: one Member per (account, email) and one MemberAccess
 * per (member, offer). A new (or re-activated) grant sends the welcome email unless sendWelcome is false.
 *   source            manual | purchase | workflow | free | import
 *   transactionId     the PayTransaction that paid (refund / dispute revokes); subscriptionId likewise
 *   planChecked       the caller already checked the memberships plan (callables)
 *   trustedNames      false: `name` came from an anonymous caller, keep it out of the email
 *   bulkAction        { id, chunk }: the members import job (and its chunk) granting it, stored on a new grant as
 *                     bulk_action_id / bulk_action_chunk (growth/memberImport.js: a re-run chunk counts it once)
 * Staff (manual / import) granting an offer the person already has through a purchase marks the grant
 * manual_override: payment refunds / chargebacks / cancellations no longer revoke it.
 * Returns { memberId, created, newGrant, welcome_email } or { skipped: "plan", reason } when the plan lacks it.
 * Throws for a bad email / offer, an existing login without proof of the address (see ensureAuthUser), or a revoked
 * member re-claiming a free offer.
 */
async function grantAccess({
  subAccount, offer, email: rawEmail, name = "", source = "manual", grantedBy = null, sendWelcome = true,
  transactionId = null, subscriptionId = null, planChecked = false, trustedNames = source !== "free", bulkAction = null,
}) {
  const email = normalizeEmail(rawEmail);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  if (!offer || offer.sub_account_id !== subAccount.id) throw new HttpsError("not-found", "Offer not found in this account.");
  if (!planChecked) {
    const refusal = await planRefusal(subAccount.id);
    if (refusal) {
      console.warn(`[memberships] ${source} grant of offer ${offer.id} to ${email} skipped: ${refusal}`);
      return { memberId: null, created: false, newGrant: false, welcome_email: null, skipped: "plan", reason: refusal };
    }
  }
  const now = iso();
  const cleanName = plainText(name, 120);
  const free = source === "free";

  // A revoked member never comes back through the public free-offer form.
  const prev = await db.collection("Member").where("sub_account_id", "==", subAccount.id).where("email", "==", email).limit(1).get();
  if (free && !prev.empty && prev.docs[0].data().status === "revoked") throw revokedError();

  const { user, staffProfile } = await ensureAuthUser(email, cleanName);
  // The member's own contact when it still exists here; else the one with this address (any casing), else a new one.
  const known = prev.empty ? null : prev.docs[0].data().contact_id;
  const knownContact = known ? await loadDoc("Contact", known).catch(() => null) : null;
  const contactId = knownContact && knownContact.sub_account_id === subAccount.id
    ? knownContact.id
    : await ensureContact(subAccount, email, cleanName, source, String(rawEmail ?? "").slice(0, 300));
  const member = await findOrCreateMember({
    subAccount, email, existing: prev.empty ? null : prev,
    fields: {
      sub_account_id: subAccount.id, agency_id: subAccount.agency_id || null, email, name: cleanName, uid: user.uid,
      contact_id: contactId, status: "active", source, progress: {}, last_login_at: null, created_at: now, updated_at: now,
    },
  });
  if (free && member.data.status === "revoked") throw revokedError();

  const accessRef = db.collection("MemberAccess").doc(`${member.id}_${offer.id}`);
  const priorSnap = await accessRef.get();
  const prior = priorSnap.exists ? priorSnap.data() : null;
  if (free && prior && !isActiveGrant(prior)) throw revokedError();

  await setMemberClaim(user.uid, subAccount.id, true);
  if (!member.created) {
    await db.collection("Member").doc(member.id).update({
      uid: user.uid,
      status: "active",
      ...(cleanName && !member.data.name ? { name: cleanName } : {}),
      ...(contactId && !member.data.contact_id ? { contact_id: contactId } : {}),
      updated_at: now,
    });
  }

  const stillActive = prior && isActiveGrant(prior);
  const newGrant = !stillActive;
  const txIds = stillActive ? paidByTransactions(prior) : [];
  // Staff granting an offer the person already has through a purchase: the grant no longer depends on that payment,
  // so a refund / chargeback / cancellation of it must not take the access away (revokeForTransactions skips it).
  const overrideNow = Boolean(stillActive && STAFF_GRANT_SOURCES.includes(source) && prior.source === "purchase" && prior.manual_override !== true);
  const manualOverride = Boolean(stillActive && prior.manual_override === true) || overrideNow;
  let history = newGrant ? appendHistory(prior?.history, { action: "granted", source, at: now, ...(transactionId ? { transaction_id: transactionId } : {}) }) : prior.history || [];
  if (overrideNow) history = appendHistory(history, { action: "manual_override", source, at: now, ...(grantedBy ? { by: grantedBy } : {}) });
  const record = {
    sub_account_id: subAccount.id,
    agency_id: subAccount.agency_id || null,
    member_id: member.id,
    member_email: email,
    offer_id: offer.id,
    offer_name: offer.name || "",
    course_ids: Array.isArray(offer.course_ids) ? offer.course_ids.map(String) : [],
    // an active grant keeps what it was given for (a later purchase doesn't turn a manual grant into a refundable one)
    source: stillActive ? prior.source || source : source,
    granted_by: stillActive ? prior.granted_by ?? grantedBy : grantedBy,
    created_at: stillActive ? prior.created_at || now : now,
    updated_at: now,
    status: "active",
    revoked_at: null,
    revoked_reason: null,
    transaction_id: transactionId || (stillActive ? prior.transaction_id || null : null),
    transaction_ids: transactionId ? Array.from(new Set([...txIds, transactionId])) : txIds,
    subscription_id: subscriptionId || (stillActive ? prior.subscription_id || null : null),
    history,
    ...(manualOverride ? { manual_override: true } : {}),
    ...(prior?.welcome_email ? { welcome_email: prior.welcome_email } : {}),
    // the members import job that granted it (growth/memberImport.js: a retried chunk counts it once, sends nothing)
    ...(newGrant && bulkAction?.id ? { bulk_action_id: String(bulkAction.id), bulk_action_chunk: String(bulkAction.chunk || "") } : {}),
  };
  await accessRef.set(record);

  // Welcome email only for a new (or re-activated) grant, so re-granting / a duplicate payment event sends nothing.
  let welcome = null;
  const memberRef = { id: member.id, email, contact_id: member.data.contact_id || contactId || null };
  if (newGrant && sendWelcome) {
    welcome = await sendMemberEmail({
      subAccount, offer, email, contactId: memberRef.contact_id, trustedNames,
      linkAllowed: await mayMintSignInLink(user, subAccount.id, { staffProfile }),
    });
    await accessRef.update({ welcome_email: welcome }).catch(() => null);
  }
  // Workflow trigger "Membership access granted" (queued runs; never throws).
  if (newGrant) {
    await require("../automation/emit").emitMembership("granted", { subAccountId: subAccount.id, member: memberRef, offer, source });
  }
  return { memberId: member.id, created: member.created, newGrant, welcome_email: welcome };
}

/** Mark one grant revoked (kept, with its history) and report it to workflows. */
async function revokeGrant(ref, grant, reason, extra = {}) {
  const now = iso();
  await ref.update({
    status: "revoked", revoked_at: now, revoked_reason: reason, updated_at: now,
    history: appendHistory(grant.history, { action: "revoked", reason, at: now }), ...extra,
  });
  const member = await loadDoc("Member", grant.member_id).catch(() => null);
  await require("../automation/emit").emitMembership("revoked", {
    subAccountId: grant.sub_account_id,
    member: { id: grant.member_id, email: member?.email || grant.member_email || "", contact_id: member?.contact_id || null },
    offer: { id: grant.offer_id, name: grant.offer_name || "" },
    source: reason,
  });
}

/** Revoke one offer, or (no offerId) the whole membership including the portal claim. */
async function revokeAccess({ accountId, memberId, offerId = null, reason = "manual" }) {
  const member = await loadDoc("Member", memberId);
  if (!member || member.sub_account_id !== accountId) throw new HttpsError("not-found", "Member not found.");
  const now = iso();
  const grants = await db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("member_id", "==", memberId).get();
  let revoked = 0;
  for (const d of grants.docs) {
    const g = d.data();
    if (offerId && g.offer_id !== offerId) continue;
    if (!isActiveGrant(g)) continue;
    await revokeGrant(d.ref, g, reason);
    revoked++;
  }
  if (!offerId) {
    await db.collection("Member").doc(memberId).update({ status: "revoked", revoked_at: now, updated_at: now });
    if (member.uid) await setMemberClaim(member.uid, accountId, false).catch((err) => console.warn("[memberships] claim removal failed:", err?.message));
  }
  return { revoked };
}

/**
 * A payment no longer pays (refund, chargeback, cancelled subscription): drop it from the grants it paid for, and
 * revoke a purchase grant nothing else pays for any more - unless staff granted that offer to the person by hand too
 * (manual_override). Legacy grants that only carry transaction_id are matched as well. Returns the number revoked.
 */
async function revokeForTransactions(accountId, txIds, reason) {
  const ids = Array.from(new Set((txIds || []).filter(Boolean)));
  if (!accountId || !ids.length) return 0;
  const seen = new Map();
  for (const id of ids) {
    const [byList, byLegacy] = await Promise.all([
      db.collection("MemberAccess").where("transaction_ids", "array-contains", id).get(),
      db.collection("MemberAccess").where("transaction_id", "==", id).get(),
    ]);
    for (const d of [...byList.docs, ...byLegacy.docs]) seen.set(d.id, d);
  }
  let revoked = 0;
  for (const d of seen.values()) {
    const g = d.data();
    if (g.sub_account_id !== accountId) continue;
    const paidBy = paidByTransactions(g);
    if (!paidBy.some((x) => ids.includes(x))) continue; // matched on transaction_id, but no longer paid by it
    const remaining = paidBy.filter((x) => !ids.includes(x));
    if (isActiveGrant(g) && g.source === "purchase" && g.manual_override !== true && !remaining.length) {
      await revokeGrant(d.ref, g, reason, { transaction_ids: remaining });
      revoked++;
    } else {
      await d.ref.update({ transaction_ids: remaining, updated_at: iso() });
    }
  }
  return revoked;
}

/** payments.js: a Stripe chargeback was opened on this transaction. */
async function onPaymentDisputed(txId, tx) {
  if (!txId || !tx?.account_id) return 0;
  return revokeForTransactions(tx.account_id, [txId], "disputed");
}

/** payments.js subscriptionWritten: a cancelled subscription ends the access its first payment bought. */
async function onSubscriptionWrite(id, before, after) {
  if (!id || !after || after.status !== "canceled" || before?.status === "canceled" || !after.account_id) return 0;
  // Grants carry the subscription's first payment in transaction_ids (subscription_id too, when it was known in time).
  const bySub = await db.collection("MemberAccess").where("subscription_id", "==", id).get();
  const txIds = [after.first_transaction_id, ...bySub.docs.filter((d) => d.data().sub_account_id === after.account_id).map((d) => d.data().transaction_id)];
  return revokeForTransactions(after.account_id, txIds, "subscription_canceled");
}

// ---- Portal ---------------------------------------------------------------------

async function activeMemberFor(accountId, auth) {
  if (!auth) throw new HttpsError("unauthenticated", "Sign in to open your courses.");
  if (auth.token?.email_verified !== true) {
    throw new HttpsError("permission-denied", "Confirm your email address: sign in with the link we email you.", { reason: "email_not_verified" });
  }
  const q = await db.collection("Member").where("sub_account_id", "==", accountId).where("uid", "==", auth.uid).limit(1).get();
  const member = q.empty ? null : { id: q.docs[0].id, ...q.docs[0].data() };
  if (!member || member.status !== "active") throw new HttpsError("permission-denied", "No membership found for this email.");
  if (normalizeEmail(auth.token?.email) !== normalizeEmail(member.email)) throw new HttpsError("permission-denied", "No membership found for this email.");
  const claims = Array.isArray(auth.token?.member_of) ? auth.token.member_of : [];
  if (!claims.includes(accountId)) throw new HttpsError("failed-precondition", "refresh_token: your access was just granted. Reload the page.");
  return member;
}

/** A member's grants plus the live offers behind them ({ [offerId]: offer }). */
async function loadGrantContext(accountId, memberId) {
  const snap = await db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("member_id", "==", memberId).get();
  const grants = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const offerIds = Array.from(new Set(grants.map((g) => g.offer_id).filter(Boolean)));
  const offers = await Promise.all(offerIds.map((id) => loadDoc("Offer", id).catch(() => null)));
  const offersById = {};
  for (const o of offers) if (o && o.sub_account_id === accountId) offersById[o.id] = o;
  return { grants, offersById };
}

const lessonsOf = async (accountId, courseId) => (await db.collection("Lesson").where("sub_account_id", "==", accountId).where("course_id", "==", courseId).get()).docs
  .map((d) => ({ id: d.id, ...d.data() }));

async function buildPortalSession(accountId, member, now = Date.now()) {
  const [{ grants, offersById }, progressSnap] = await Promise.all([
    loadGrantContext(accountId, member.id),
    db.collection("LessonProgress").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get(),
  ]);
  const completed = new Set(progressSnap.docs.map((d) => d.data().lesson_id));
  const courseIds = Array.from(effectiveCourseIds(grants, offersById));
  const courseDocs = (await Promise.all(courseIds.map((id) => loadDoc("Course", id))))
    .filter((c) => c && c.sub_account_id === accountId && c.status === "published")
    .sort(byOrder);

  const progressMap = {};
  const courses = await Promise.all(courseDocs.map(async (course) => {
    const [modsSnap, lessonsRaw] = await Promise.all([
      db.collection("CourseModule").where("sub_account_id", "==", accountId).where("course_id", "==", course.id).get(),
      lessonsOf(accountId, course.id),
    ]);
    const mods = modsSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byOrder);
    const lessons = lessonsRaw.sort(byOrder);
    const grantedAt = courseGrantedAt(grants, course.id, offersById);
    const lessonView = (l) => {
      const unlocked = lessonUnlocked(l, grantedAt, now);
      const base = { id: l.id, title: l.title || "Untitled lesson", type: l.type || "text", completed: completed.has(l.id), unlocked };
      if (!unlocked) return { ...base, unlocks_at: Number.isFinite(grantedAt) ? iso(grantedAt + Number(l.drip_days) * DAY_MS) : null };
      return {
        ...base,
        video_url: safeUrl(l.video_url),
        body: l.body || "",
        body_format: l.body_format === "markdown" ? "markdown" : "plain",
        files: Array.isArray(l.files) ? l.files.filter((f) => f && safeUrl(f.url)).map((f) => ({ name: String(f.name || "File").slice(0, 200), url: safeUrl(f.url) })) : [],
      };
    };
    const modules = mods.map((m) => ({ id: m.id, title: m.title || "Module", lessons: lessons.filter((l) => l.module_id === m.id).map(lessonView) }));
    const loose = lessons.filter((l) => !mods.some((m) => m.id === l.module_id));
    if (loose.length) modules.push({ id: "_other", title: "More lessons", lessons: loose.map(lessonView) });
    const p = courseProgress(lessons.map((l) => l.id), [...completed]);
    progressMap[course.id] = p;
    return {
      id: course.id,
      title: course.title || "Course",
      description: course.description || "",
      cover_url: safeUrl(course.cover_url),
      progress: p.pct,
      lessons_done: p.done,
      lessons_total: p.total,
      modules,
    };
  }));

  // Member.progress (staff lists) when it changed; last_login_at at most every 15 minutes.
  const patch = {};
  if (JSON.stringify(sortKeys(member.progress || {})) !== JSON.stringify(sortKeys(progressMap))) patch.progress = progressMap;
  const last = Date.parse(member.last_login_at || "");
  if (!Number.isFinite(last) || now - last >= LOGIN_TOUCH_MS) patch.last_login_at = iso(now);
  if (Object.keys(patch).length) {
    await db.collection("Member").doc(member.id).update(patch).catch((err) => console.warn("[memberships] member progress not saved:", err?.message));
  }
  return { member: { id: member.id, name: member.name || "", email: member.email }, courses };
}

function sortKeys(obj) {
  const out = {};
  for (const k of Object.keys(obj).sort()) out[k] = obj[k] && typeof obj[k] === "object" ? { done: obj[k].done, total: obj[k].total, pct: obj[k].pct } : obj[k];
  return out;
}

/**
 * Mark / unmark one lesson. Idempotent: marking a completed lesson again changes nothing and reports nothing.
 * Returns { completed, course_progress: { done, total, pct } }.
 */
async function markLessonComplete(accountId, member, lessonId, completedFlag = true) {
  const lesson = await loadDoc("Lesson", lessonId);
  if (!lesson || lesson.sub_account_id !== accountId) throw new HttpsError("not-found", "Lesson not found.");
  const course = await loadDoc("Course", lesson.course_id);
  if (!course || course.sub_account_id !== accountId || course.status !== "published") throw new HttpsError("not-found", "Lesson not found.");
  const { grants, offersById } = await loadGrantContext(accountId, member.id);
  if (!effectiveCourseIds(grants, offersById).has(course.id)) throw new HttpsError("permission-denied", "You do not have access to this course.");
  if (!lessonUnlocked(lesson, courseGrantedAt(grants, course.id, offersById))) throw new HttpsError("failed-precondition", "This lesson is not unlocked yet.");

  const ref = db.collection("LessonProgress").doc(`${member.id}_${lesson.id}`);
  const existing = await ref.get();
  let newlyCompleted = false;
  if (completedFlag === false) {
    if (existing.exists) await ref.delete();
  } else if (!existing.exists) {
    await ref.set({ sub_account_id: accountId, agency_id: member.agency_id || null, member_id: member.id, course_id: course.id, lesson_id: lesson.id, completed_at: iso() });
    newlyCompleted = true;
  }

  const [lessons, progressSnap] = await Promise.all([
    lessonsOf(accountId, course.id),
    db.collection("LessonProgress").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get(),
  ]);
  const done = progressSnap.docs.map((d) => d.data()).filter((p) => p.course_id === course.id).map((p) => p.lesson_id);
  const p = courseProgress(lessons.map((l) => l.id), done);
  const memberRef = db.collection("Member").doc(member.id);
  const update = ID_REGEX.test(course.id) && !course.id.includes(".")
    ? { [`progress.${course.id}`]: p, updated_at: iso() }
    : { progress: { ...(member.progress || {}), [course.id]: p }, updated_at: iso() };
  await memberRef.update(update).catch((err) => console.warn("[memberships] member progress not saved:", err?.message));

  if (newlyCompleted) {
    const emit = require("../automation/emit");
    const who = { id: member.id, contact_id: member.contact_id || null, email: member.email };
    const offerId = offerForCourse(grants, course.id, offersById);
    await emit.emitMembership("lesson_completed", {
      subAccountId: accountId, member: who, course_id: course.id, lesson_id: lesson.id, offer_id: offerId, progress_pct: p.pct,
      course_name: course.title || "", lesson_name: lesson.title || "",
      eventId: `membership_lesson_completed_${member.id}_${lesson.id}`,
    });
    if (p.total > 0 && p.done >= p.total) {
      await emit.emitMembership("course_completed", {
        subAccountId: accountId, member: who, course_id: course.id, offer_id: offerId, progress_pct: 100, course_name: course.title || "",
        eventId: `membership_course_completed_${member.id}_${course.id}`,
      });
    }
  }
  return { completed: completedFlag !== false, course_progress: p };
}

// ---- Staff actions (membershipsStaff) ----------------------------------------------

async function commitOps(ops) {
  let batches = 0;
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const op of ops.slice(i, i + BATCH_LIMIT)) {
      if (op.type === "delete") batch.delete(op.ref);
      else batch.update(op.ref, op.data);
    }
    await batch.commit();
    batches++;
  }
  return batches;
}

async function saveOffer(accountId, subAccount, caller, input) {
  const clean = validateOfferInput(input);
  const courses = await Promise.all(clean.course_ids.map((id) => loadDoc("Course", id)));
  if (courses.some((c) => !c || c.sub_account_id !== accountId)) throw new HttpsError("invalid-argument", "Choose courses of this account.");
  if (clean.price_type === "paid") {
    const link = await loadDoc("PayLink", clean.pay_link_id);
    if (!link || link.account_id !== accountId) throw new HttpsError("invalid-argument", "Choose a payment link of this account.");
  }
  const now = iso();
  const id = input?.id ? String(input.id) : null;
  if (id) {
    const cur = await loadDoc("Offer", id);
    if (!cur || cur.sub_account_id !== accountId) throw new HttpsError("not-found", "Offer not found in this account.");
    await db.collection("Offer").doc(id).update({ ...clean, updated_at: now, updated_by: caller.uid || null });
    return { id };
  }
  const ref = db.collection("Offer").doc();
  await ref.set({ ...clean, sub_account_id: accountId, agency_id: subAccount.agency_id || null, created_at: now, updated_at: now, created_by: caller.uid || null });
  return { id: ref.id };
}

async function deleteContent(accountId, kind, id) {
  const { FieldValue } = require("firebase-admin/firestore");
  const coll = { course: "Course", module: "CourseModule", lesson: "Lesson" }[kind];
  if (!coll) throw new HttpsError("invalid-argument", "kind must be course, module or lesson.");
  const doc = await loadDoc(coll, id);
  if (!doc || doc.sub_account_id !== accountId) throw new HttpsError("not-found", "Not found in this account.");
  const where = (c, f, v) => db.collection(c).where("sub_account_id", "==", accountId).where(f, "==", v).get();
  const ops = [];
  const counts = { courses: 0, modules: 0, lessons: 0, progress: 0, offers_updated: 0, grants_updated: 0 };
  const del = (snapDocs, key) => { for (const d of snapDocs) { ops.push({ type: "delete", ref: d.ref }); counts[key]++; } };
  const progressOfLessons = async (lessonIds) => (await Promise.all(lessonIds.map((lid) => where("LessonProgress", "lesson_id", lid)))).flatMap((s) => s.docs);

  if (kind === "course") {
    const [mods, lessons, progress, offers, grants] = await Promise.all([
      where("CourseModule", "course_id", id), where("Lesson", "course_id", id), where("LessonProgress", "course_id", id),
      db.collection("Offer").where("sub_account_id", "==", accountId).where("course_ids", "array-contains", id).get(),
      db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("course_ids", "array-contains", id).get(),
    ]);
    del(progress.docs, "progress");
    del(lessons.docs, "lessons");
    del(mods.docs, "modules");
    const now = iso();
    for (const o of offers.docs) { ops.push({ type: "update", ref: o.ref, data: { course_ids: FieldValue.arrayRemove(id), updated_at: now } }); counts.offers_updated++; }
    for (const g of grants.docs) { ops.push({ type: "update", ref: g.ref, data: { course_ids: FieldValue.arrayRemove(id), updated_at: now } }); counts.grants_updated++; }
  } else if (kind === "module") {
    const lessons = await where("Lesson", "module_id", id);
    del(await progressOfLessons(lessons.docs.map((d) => d.id)), "progress");
    del(lessons.docs, "lessons");
  } else {
    del(await progressOfLessons([id]), "progress");
  }
  ops.push({ type: "delete", ref: db.collection(coll).doc(id) });
  counts[{ course: "courses", module: "modules", lesson: "lessons" }[kind]]++;
  const batches = await commitOps(ops);
  return { ...counts, batches };
}

async function memberInAccount(accountId, memberId) {
  const member = await loadDoc("Member", String(memberId || ""));
  if (!member || member.sub_account_id !== accountId) throw new HttpsError("not-found", "Member not found.");
  return member;
}

async function resendLogin(accountId, subAccount, memberId) {
  const member = await memberInAccount(accountId, memberId);
  if (member.status !== "active") throw new HttpsError("failed-precondition", "This membership is revoked.");
  if (await overHourlyLimit("member_login_resend", `${accountId}|${member.id}`, LIMITS.resendPerMemberPerHour)) {
    throw new HttpsError("resource-exhausted", "A sign-in email was sent to this member several times in the last hour. Try again later.");
  }
  const result = await sendMemberEmail({
    subAccount, email: member.email, contactId: member.contact_id || null, kind: "login",
    linkAllowed: await linkAllowedForEmail(member.email, accountId),
  });
  return { ok: result.status === "sent", email: result };
}

async function importMembers(accountId, subAccount, caller, { offerId, rows, sendWelcome }) {
  const offer = await loadDoc("Offer", String(offerId || ""));
  if (!offer || offer.sub_account_id !== accountId) throw new HttpsError("not-found", "Offer not found in this account.");
  if (!Array.isArray(rows) || !rows.length) throw new HttpsError("invalid-argument", "Add at least one row.");
  if (rows.length > IMPORT_MAX_ROWS) throw new HttpsError("invalid-argument", `Import at most ${IMPORT_MAX_ROWS} rows at a time.`);
  await enforceRateLimit("member_import", accountId, LIMITS.importRowsPerMinute, rows.length);
  const skipped = [];
  const seen = new Set();
  const todo = [];
  for (const row of rows) {
    const raw = String(row?.email ?? "").slice(0, 300);
    const email = normalizeEmail(raw);
    if (!validEmail(email)) { skipped.push({ email: raw, reason: "invalid_email" }); continue; }
    if (seen.has(email)) { skipped.push({ email, reason: "duplicate" }); continue; }
    seen.add(email);
    todo.push({ email, name: String(row?.name ?? "") });
  }
  let granted = 0;
  const worker = async () => {
    while (todo.length) {
      const { email, name } = todo.shift();
      try {
        const res = await grantAccess({ subAccount, offer, email, name, source: "import", grantedBy: caller.uid || null, sendWelcome: sendWelcome === true, planChecked: true });
        if (res.skipped) skipped.push({ email, reason: res.reason || res.skipped });
        else if (!res.newGrant) skipped.push({ email, reason: "already_has_access" });
        else granted++;
      } catch (err) {
        skipped.push({ email, reason: String(err?.message || "failed").slice(0, 200) });
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return { granted, skipped };
}

async function memberDetail(accountId, memberId) {
  const member = await memberInAccount(accountId, memberId);
  const [{ grants, offersById }, progressSnap] = await Promise.all([
    loadGrantContext(accountId, member.id),
    db.collection("LessonProgress").where("sub_account_id", "==", accountId).where("member_id", "==", member.id).get(),
  ]);
  const progressDocs = progressSnap.docs.map((d) => d.data());
  const done = progressDocs.map((p) => p.lesson_id);
  const courseIds = Array.from(effectiveCourseIds(grants, offersById));
  const courses = (await Promise.all(courseIds.map((id) => loadDoc("Course", id)))).filter((c) => c && c.sub_account_id === accountId);
  const progress = {};
  await Promise.all(courses.map(async (c) => {
    const lessons = await lessonsOf(accountId, c.id);
    progress[c.id] = { title: c.title || "Course", ...courseProgress(lessons.map((l) => l.id), done) };
  }));
  const latest = progressDocs.reduce((best, p) => (!best || String(p.completed_at || "") > String(best.completed_at || "") ? p : best), null);
  let lastLesson = null;
  if (latest) {
    const l = await loadDoc("Lesson", latest.lesson_id).catch(() => null);
    lastLesson = { course_id: latest.course_id || null, lesson_id: latest.lesson_id, title: l?.title || "Lesson", completed_at: latest.completed_at || null };
  }
  return {
    member: {
      id: member.id, email: member.email, name: member.name || "", status: member.status || "active",
      created_at: member.created_at || null, last_login_at: member.last_login_at || null, contact_id: member.contact_id || null,
    },
    grants: grants.map((g) => ({
      offer_id: g.offer_id, offer_name: offersById[g.offer_id]?.name || g.offer_name || "", granted_at: g.created_at || null,
      source: g.source || "", status: isActiveGrant(g) ? "active" : "revoked",
    })),
    progress,
    last_lesson: lastLesson,
  };
}

async function stats(accountId) {
  const count = async (q) => Number((await q.count().get()).data().count) || 0;
  const members = db.collection("Member").where("sub_account_id", "==", accountId);
  const [total, active, completions, offersSnap] = await Promise.all([
    count(members),
    count(members.where("status", "==", "active")),
    count(db.collection("LessonProgress").where("sub_account_id", "==", accountId)),
    db.collection("Offer").where("sub_account_id", "==", accountId).limit(100).get(),
  ]);
  const byOffer = {};
  await Promise.all(offersSnap.docs.map(async (o) => {
    byOffer[o.id] = await count(db.collection("MemberAccess").where("sub_account_id", "==", accountId).where("offer_id", "==", o.id).where("revoked_at", "==", null));
  }));
  return { members: total, active_members: active, enrollments_by_offer: byOffer, completions };
}

// ---- Callables --------------------------------------------------------------

/** Refuse when this account's plan doesn't include Memberships (callables throw; grants skip, see grantAccess). */
const assertMemberships = (accountId) => deps.checkPlan(accountId);

async function staffContext(request, action) {
  const accountId = await requireAccountAccess(request, request.data?.accountId);
  const caller = await requirePermission(request, accountId, "general", action);
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "Sub-account not found.");
  await assertMemberships(accountId);
  return { accountId, caller, subAccount };
}

/** A public callable's sub-account: the id is checked and the account loaded before anything is written. */
async function publicAccount(raw) {
  const accountId = String(raw ?? "").trim();
  if (!ID_REGEX.test(accountId)) throw new HttpsError("invalid-argument", "accountId is required.");
  const subAccount = await loadSubAccount(accountId);
  if (!subAccount) throw new HttpsError("not-found", "This member portal does not exist.");
  return subAccount;
}

function clientIp(request) {
  const raw = request?.rawRequest;
  const fwd = String(raw?.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return String(raw?.ip || fwd || "").slice(0, 64);
}

const memberGrantAccess = onCall(async (request) => {
  const { subAccount, caller } = await staffContext(request, "edit");
  const offer = await loadDoc("Offer", requireString(request.data?.offerId, "offerId"));
  if (!offer || offer.sub_account_id !== subAccount.id) throw new HttpsError("not-found", "Offer not found in this account.");
  await enforceRateLimit("member_grant", subAccount.id, 60);
  const result = await grantAccess({ subAccount, offer, email: request.data?.email, name: request.data?.name, source: "manual", grantedBy: caller.uid, sendWelcome: request.data?.sendWelcomeEmail !== false, planChecked: true });
  return { success: true, ...result };
});

const memberRevokeAccess = onCall(async (request) => {
  const { accountId } = await staffContext(request, "edit");
  const memberId = requireString(request.data?.memberId, "memberId");
  const offerId = request.data?.offerId ? String(request.data.offerId) : null;
  return { success: true, ...(await revokeAccess({ accountId, memberId, offerId, reason: "manual" })) };
});

const STAFF_ACTIONS = ["saveOffer", "deleteContent", "resendLogin", "importMembers", "memberDetail", "stats"];

/** One callable for the staff memberships screens (saves Cloud Run quota). */
async function runStaffAction(request) {
  const action = String(request.data?.action || "");
  if (!STAFF_ACTIONS.includes(action)) throw new HttpsError("invalid-argument", `Unknown action "${action.slice(0, 40)}".`);
  const { accountId, subAccount, caller } = await staffContext(request, "edit");
  const d = request.data || {};
  switch (action) {
    case "saveOffer":
      await enforceRateLimit("member_offer_save", accountId, 60);
      return saveOffer(accountId, subAccount, caller, d.offer);
    case "deleteContent":
      await enforceRateLimit("member_content_delete", accountId, 30);
      return deleteContent(accountId, String(d.kind || ""), requireString(d.id, "id"));
    case "resendLogin":
      return resendLogin(accountId, subAccount, requireString(d.memberId, "memberId"));
    case "importMembers":
      return importMembers(accountId, subAccount, caller, { offerId: d.offerId, rows: d.rows, sendWelcome: d.sendWelcome });
    case "memberDetail":
      return memberDetail(accountId, requireString(d.memberId, "memberId"));
    default:
      return stats(accountId);
  }
}

const membershipsStaff = onCall({ timeoutSeconds: 300 }, runStaffAction);

const memberPortalInfo = onCall(async (request) => {
  const sub = await publicAccount(request.data?.accountId);
  await enforceRateLimit("member_portal_info", sub.id, 300);
  await assertMemberships(sub.id);
  const offers = (await db.collection("Offer").where("sub_account_id", "==", sub.id).where("status", "==", "active").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  return {
    name: sub.business_name || sub.name || "Member portal",
    free_offers: offers.filter((o) => o.price_type === "free").map((o) => ({ id: o.id, name: o.name || "Free access", description: o.description || "" })),
    paid_offers: await paidOffersForPortal(sub.id, offers),
  };
});

/**
 * Active paid offers whose payment link is active, for the portal's "buy" cards: { id, name, description,
 * pay_url ("/pay/link/<token>", a path on this site), price_label ("$49.00"), price (minor units, e.g. cents), currency }.
 */
async function paidOffersForPortal(accountId, offers) {
  const paid = offers.filter((o) => o.status === "active" && o.price_type === "paid" && o.pay_link_id).slice(0, 50);
  const links = await Promise.all(paid.map((o) => loadDoc("PayLink", o.pay_link_id).catch(() => null)));
  const { formatMoney } = require("../lib/notify");
  const out = [];
  paid.forEach((o, i) => {
    const link = links[i];
    if (!link || link.account_id !== accountId || link.is_active === false || !/^[A-Za-z0-9_-]{8,128}$/.test(String(link.public_token || ""))) return;
    const cents = Math.max(Math.round(Number(link.total_cents) || 0), 0);
    const currency = String(link.currency || "usd").toLowerCase();
    out.push({
      id: o.id, name: o.name || "Membership", description: o.description || "",
      pay_url: `/pay/link/${link.public_token}`, price_label: formatMoney(cents, currency), price: cents, currency,
    });
  });
  return out;
}

/**
 * Public: join a free offer. Limits: per account (per minute), per email and per IP (per hour). The caller's name is
 * stored on the Member / Contact but never put in the email. The answer is the same shape for every email
 * ({ ok, welcome_sent }); a member who already has the offer gets a sign-in reminder instead of a welcome.
 */
const memberClaimFreeOffer = onCall(async (request) => {
  const subAccount = await publicAccount(request.data?.accountId);
  const accountId = subAccount.id;
  const offerId = String(request.data?.offerId ?? "").trim();
  if (!ID_REGEX.test(offerId)) throw new HttpsError("invalid-argument", "offerId is required.");
  const email = normalizeEmail(request.data?.email);
  if (!validEmail(email)) throw new HttpsError("invalid-argument", "Enter a valid email address.");
  await assertMemberships(accountId);
  const offer = await loadDoc("Offer", offerId);
  if (!offer || offer.sub_account_id !== accountId || offer.status !== "active" || offer.price_type !== "free") {
    throw new HttpsError("not-found", "This free offer is not available.");
  }
  await enforceRateLimit("member_claim", accountId, LIMITS.claimPerAccountPerMinute);
  const ip = clientIp(request);
  if (ip && (await overHourlyLimit("member_claim_ip", ip, LIMITS.claimPerIpPerHour))) {
    throw new HttpsError("resource-exhausted", "Too many requests. Please try again later.");
  }
  if (await overHourlyLimit("member_claim_email", email, LIMITS.claimPerEmailPerHour)) {
    throw new HttpsError("resource-exhausted", "Too many requests for this email address. Please try again later.");
  }
  let welcomeSent = false;
  try {
    const res = await grantAccess({ subAccount, offer, email, name: request.data?.name, source: "free", planChecked: true, trustedNames: false });
    if (res.newGrant) {
      welcomeSent = res.welcome_email?.status === "sent";
    } else if (!res.skipped) {
      const member = await loadDoc("Member", res.memberId);
      const sent = await sendMemberEmail({ subAccount, email, contactId: member?.contact_id || null, kind: "login", trustedNames: false, linkAllowed: await linkAllowedForEmail(email, accountId) });
      welcomeSent = sent.status === "sent";
    }
  } catch (err) {
    if (!["permission-denied", "failed-precondition"].includes(err?.code)) throw err;
    console.warn(`[memberships] free claim of ${offer.id} by ${email} refused: ${err.message}`);
  }
  return { ok: true, success: true, welcome_sent: welcomeSent };
});

const memberPortalSession = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await assertMemberships(accountId);
  const member = await activeMemberFor(accountId, request.auth);
  return buildPortalSession(accountId, member);
});

const memberMarkLessonComplete = onCall(async (request) => {
  const accountId = requireString(request.data?.accountId, "accountId");
  await assertMemberships(accountId);
  const member = await activeMemberFor(accountId, request.auth);
  const out = await markLessonComplete(accountId, member, requireString(request.data?.lessonId, "lessonId"), request.data?.completed !== false);
  return { success: true, ...out };
});

// ---- Purchases --------------------------------------------------------------

/** Why a write ends what a payment paid for ("refunded" / "disputed"), or null. */
function paymentEnded(before, after) {
  if (!after) return null;
  if (after.status === "refunded" && before?.status !== "refunded") return "refunded";
  const disputed = (t) => Boolean(t) && (t.status === "disputed" || Boolean(t.disputed_at) || Boolean(t.dispute_status));
  if (disputed(after) && !disputed(before)) return "disputed";
  return null;
}

async function subscriptionForTransaction(accountId, txId) {
  try {
    const snap = await db.collection("PaySubscription").where("first_transaction_id", "==", txId).limit(1).get();
    const s = snap.empty ? null : snap.docs[0];
    return s && s.data().account_id === accountId ? s.id : null;
  } catch {
    return null;
  }
}

/** Paid link, matching offer, but no email to grant to: tell the sub-account admins instead of dropping it. */
async function notifyNoEmail(subAccount, offers, tx, txId) {
  try {
    const notify = require("../lib/notify");
    const admins = await notify.subAccountManagers(subAccount.id, subAccount);
    await notify.notifyMany(admins, {
      type: "payment_received",
      title: "Payment received but no email to grant membership",
      body: `${plainText(tx.customer_name, 80) || "A customer"} paid for ${offers.map((o) => plainText(o.name, 60) || "an offer").join(", ")}, but the payment has no email address. Grant access by hand in Memberships.`,
      link: `/account/${subAccount.id}/memberships`,
      sub_account_id: subAccount.id,
      sub_account_name: subAccount.name || subAccount.business_name || "",
      agency_id: subAccount.agency_id || null,
      record_id: txId || null,
      contact_id: tx.contact_id || null,
    }, `membership_noemail_${txId || Date.now()}`);
  } catch (err) {
    console.warn("[memberships] no-email notification not written:", err?.message);
  }
}

/**
 * A PayTransaction write. Succeeded link payment -> grant the offers tied to that link (test-mode payments only when
 * the offer allows it); refunded / disputed -> revoke what it paid for. Returns the number of grants made.
 */
async function handlePaymentWrite(before, after, txId = null) {
  if (!after) return 0;
  const ended = paymentEnded(before, after);
  if (ended) {
    if (txId) await revokeForTransactions(after.account_id, [txId], ended);
    return 0;
  }
  if (after.status !== "succeeded" || before?.status === "succeeded") return 0;
  if (after.source !== "link" || !after.account_id || !after.source_id) return 0;
  const offers = await db.collection("Offer").where("sub_account_id", "==", after.account_id).where("pay_link_id", "==", after.source_id).get();
  const matching = offers.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => offerMatchesTransaction(o, after));
  if (!matching.length) return 0;
  const eligible = after.mode === "test" ? matching.filter((o) => o.grant_on_test_payments === true) : matching;
  if (!eligible.length) {
    console.info(`[memberships] test-mode payment ${txId || ""} did not grant ${matching.map((o) => o.id).join(", ")} (offer does not grant on test payments).`);
    return 0;
  }
  const subAccount = await loadSubAccount(after.account_id);
  if (!subAccount) return 0;
  const email = normalizeEmail(after.customer_email);
  if (!validEmail(email)) {
    await notifyNoEmail(subAccount, eligible, after, txId);
    return 0;
  }
  const subscriptionId = txId ? await subscriptionForTransaction(after.account_id, txId) : null;
  let granted = 0;
  const failures = [];
  for (const offer of eligible) {
    try {
      const res = await grantAccess({ subAccount, offer, email, name: after.customer_name || "", source: "purchase", transactionId: txId, subscriptionId });
      if (res.skipped) failures.push({ offer, code: res.skipped, reason: res.reason || "Memberships are not included in this account's plan." });
      else granted++;
    } catch (err) {
      console.error(`[memberships] payment ${txId || ""}: offer ${offer.id} not granted to ${email}:`, err?.message || err);
      failures.push({ offer, code: err?.details?.reason || err?.code || "error", reason: err?.message || "The grant failed." });
    }
  }
  if (failures.length) await reportGrantFailure(subAccount, after, txId, email, failures);
  return granted;
}

/**
 * A buyer paid but did not get (some of) the offers: record why on the PayTransaction (membership_grant_error, a
 * server-only field) and tell the sub-account admins (agency owners when it has none), once per transaction.
 * Never throws.
 */
async function reportGrantFailure(subAccount, tx, txId, email, failures) {
  const at = iso();
  const reasons = failures.map((f) => ({ offer_id: f.offer.id, offer_name: plainText(f.offer.name, 120), code: String(f.code || "error").slice(0, 60), reason: plainText(f.reason, 300) }));
  if (txId) {
    await db.collection("PayTransaction").doc(txId).update({ membership_grant_error: { at, email, offers: reasons } })
      .catch((err) => console.warn("[memberships] membership_grant_error not recorded:", err?.message));
  }
  try {
    const notify = require("../lib/notify");
    const admins = await notify.subAccountManagers(subAccount.id, subAccount);
    const names = reasons.map((r) => r.offer_name || "an offer").join(", ");
    await notify.notifyMany(admins, {
      type: "payment_received",
      title: "Payment received but membership not granted",
      body: `${plainText(tx.customer_name, 60) || email} paid for ${names} but did not get access: ${reasons[0].reason || "the grant failed."}`.slice(0, 300),
      link: `/account/${subAccount.id}/memberships`,
      sub_account_id: subAccount.id,
      sub_account_name: subAccount.name || subAccount.business_name || "",
      agency_id: subAccount.agency_id || null,
      record_id: txId || null,
      contact_id: tx.contact_id || null,
    }, `membership_grant_error_${txId || hashKey(`${subAccount.id}|${email}|${at}`)}`);
  } catch (err) {
    console.warn("[memberships] grant-failure notification not written:", err?.message);
  }
}

const membershipsOnPayment = onDocumentWritten({ document: "PayTransaction/{docId}", retry: false }, async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  try {
    await handlePaymentWrite(before, after, event.params.docId);
  } catch (err) {
    // Grant failures are reported per offer inside handlePaymentWrite; this is anything else (lookups, revokes).
    console.error(`[memberships] payment ${event.params.docId} membership update failed:`, err);
  }
});

module.exports = {
  cloudFunctions: {
    memberGrantAccess,
    memberRevokeAccess,
    membershipsStaff,
    memberPortalInfo,
    memberClaimFreeOffer,
    memberPortalSession,
    memberMarkLessonComplete,
    membershipsOnPayment,
  },
  deps,
  normalizeEmail,
  accessibleCourseIds,
  effectiveCourseIds,
  grantCourseIds,
  courseGrantedAt,
  lessonUnlocked,
  progressPercent,
  courseProgress,
  mergeMemberClaims,
  claimsFromMirror,
  signInLinkAllowed,
  emailProvenBy,
  untouchedShell,
  emailHasOtherIdentity,
  updateMemberClaims,
  paidByTransactions,
  offerMatchesTransaction,
  safeUrl,
  stripUrls,
  filterTemplateTags,
  validateOfferInput,
  memberDocId,
  grantAccess,
  sendWelcomeEmail,
  sendMemberEmail,
  emailPortalLink,
  welcomeDeps,
  revokeAccess,
  revokeForTransactions,
  onPaymentDisputed,
  onSubscriptionWrite,
  activeMemberFor,
  buildPortalSession,
  markLessonComplete,
  runStaffAction,
  handlePaymentWrite,
  LIMITS,
};
