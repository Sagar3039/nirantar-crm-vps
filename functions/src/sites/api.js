/**
 * Sites: public endpoints (no sign-in) and the publish callables.
 *
 *  sitesPublic   HTTP  GET  /form?accountId&formId          public form definition (no staff emails/tags)
 *                      GET  /page?accountId&site&page        published funnel/website page
 *                      GET  /page?host&page                  same, resolved from a VERIFIED custom domain; may answer
 *                                                            { redirect } (Settings > URL Redirects) and carries the
 *                                                            sub-account's tracking code (Settings > External Tracking)
 *                      POST /track {accountId,siteId,pageId,sessionId,event:"view"|"conversion"}
 *                      GET  /s/:accountId/:site[/:page]      (Hosting rewrite /s/**) the page as HTML: the app shell with
 *                                                            its title, description, canonical, share tags, JSON-LD,
 *                                                            a <noscript> text copy and the page data (see seo.js)
 *                      GET  /s/:accountId/:site/sitemap.xml  the site's sitemap
 *                      GET  /sitemap.xml?host                sitemap of the site on a VERIFIED custom domain (host
 *                                                            defaults to the request's own, as Hosting forwards it)
 *  submitForm    HTTP  POST {accountId, formId, answers, utm, page, sessionId, _hp, _t}
 *  publishSite   callable {accountId, siteId} -> { url, pages }
 *  unpublishSite callable {accountId, siteId}
 *  sitesOnSiteWrite  Firestore trigger on Site/{id} (./triggers.js, which calls onSiteWritten here): releases the
 *                    site's custom-domain claim when its domain is removed / changed, and takes a deleted site offline.
 *
 * Collections written here (all client-locked): FormSubmission, SitePage, SiteSlug, SiteDomain, SiteVisit.
 * Contact + Activity + Form.submission_count are also written by submitForm.
 */
const crypto = require("node:crypto");
const { onRequest, onCall, HttpsError } = require("firebase-functions/v2/https");
const { FieldValue } = require("firebase-admin/firestore");
const { db } = require("../lib/admin");
const { requirePermission, normalizePhoneNumber } = require("../lib/guard");
const { enforceRateLimit } = require("../lib/rateLimit");
const F = require("./forms");
const { lastActivityPatch } = require("../lib/lastActivity");
const B = require("./blocks");
const S = require("./seo");
const { logNotSent } = require("../lib/transactionalEmail");

/** The app's public origin (canonical links of /s/ pages; lib/appUrls.js) and the SPA shell the page HTML is built on. */
const APP_ORIGIN = require("../lib/appUrls").appOrigin();
const SHELL_URL = process.env.SITES_SHELL_URL || `${APP_ORIGIN}/app`;

const LIMITS = {
  submitPerIpPerMinute: 6,
  submitPerFormPerMinute: 120,
  trackPerIpPerMinute: 60,
  bodyBytes: 64 * 1024,
};

const nowIso = () => new Date().toISOString();
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

function clientIp(req) {
  const fwd = String(req.get?.("x-forwarded-for") || req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.ip || req.socket?.remoteAddress || "unknown";
}

function ipHash(ip) {
  return sha(`${process.env.SITES_IP_SALT || "nirantar-sites"}|${ip}`).slice(0, 32);
}

function parseBody(req) {
  let b = req.body;
  if (Buffer.isBuffer(b)) b = b.toString("utf8");
  if (typeof b === "string") {
    if (b.length > LIMITS.bodyBytes) return null;
    try { b = JSON.parse(b); } catch { return null; }
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  if (JSON.stringify(b).length > LIMITS.bodyBytes) return null;
  return b;
}

/** Rate limit that reports instead of throwing, so HTTP handlers can answer 429. */
async function limited(bucket, key, perMinute) {
  try {
    await enforceRateLimit(bucket, key, perMinute);
    return false;
  } catch (err) {
    if (err instanceof HttpsError || err?.code === "resource-exhausted") return true;
    console.warn(`[sites] rate limit ${bucket} notice:`, err.message);
    return false;
  }
}

// ---------------------------------------------------------------------------------------------- forms

async function getPublicForm({ accountId, formId }) {
  if (!F.isId(accountId) || !F.isId(formId)) return { status: 400, body: { error: "accountId and formId are required." } };
  const snap = await db.collection("Form").doc(formId).get();
  const form = snap.exists ? snap.data() : null;
  if (!form || form.sub_account_id !== accountId) return { status: 404, body: { error: "This form does not exist." } };
  if (form.status === "draft" || form.archived) return { status: 404, body: { error: "This form is not accepting submissions." } };
  return { status: 200, body: { form: F.publicFormView(form, formId) }, cache: "public, max-age=30, s-maxage=60" };
}

/** The existing contact for a submission: email as typed, then lower-case, then phone as typed, then normalised. */
async function findContact(accountId, email, phone) {
  const lookups = [];
  if (email) for (const candidate of new Set([email, email.toLowerCase()])) lookups.push(["email", candidate]);
  if (phone) for (const candidate of new Set([phone.trim(), normalizePhoneNumber(phone)].filter(Boolean))) lookups.push(["phone", candidate]);
  // All lookups at once (the visitor waits for them); the first hit in the order above wins, as before.
  const snaps = await Promise.all(lookups.map(([field, value]) => db.collection("Contact").where("sub_account_id", "==", accountId).where(field, "==", value).limit(1).get()));
  const hit = snaps.find((s) => !s.empty);
  return hit ? { id: hit.docs[0].id, ...hit.docs[0].data() } : null;
}

async function customFieldIds(accountId, form) {
  const wanted = [...new Set(F.allFields(form).map((f) => String(f.map_to || "")).filter((m) => m.startsWith("cf:")).map((m) => m.slice(3)).filter(F.isId))];
  const snaps = await Promise.all(wanted.map((id) => db.collection("CustomField").doc(id).get()));
  const ids = new Set();
  wanted.forEach((id, i) => {
    const cf = snaps[i].exists ? snaps[i].data() : null;
    if (cf && (!cf.sub_account_id || cf.sub_account_id === accountId)) ids.add(id);
  });
  return ids;
}

/** Dedupes one event per page + browser session; bumps the published page's counter the first time. */
async function recordSiteEvent(accountId, siteId, pageId, sessionId, event) {
  if (!F.isId(siteId) || !F.isId(pageId) || !F.isId(sessionId) || !["view", "conversion"].includes(event)) return false;
  const pageRef = db.collection("SitePage").doc(`${siteId}_${pageId}`);
  const pageSnap = await pageRef.get();
  const page = pageSnap.exists ? pageSnap.data() : null;
  if (!page || page.sub_account_id !== accountId || page.published !== true) return false;
  const visitId = sha(`${siteId}|${pageId}|${sessionId}|${event}`).slice(0, 40);
  try {
    await db.collection("SiteVisit").doc(visitId).create({
      sub_account_id: accountId,
      site_id: siteId,
      page_id: pageId,
      event,
      created_at: nowIso(),
      // Lets a Firestore TTL policy on SiteVisit.expires_at clean these up (see integration-proposals/sites.md).
      expires_at: new Date(Date.now() + 30 * 86400000),
    });
  } catch {
    return false; // already counted for this session
  }
  const field = event === "view" ? "views" : "conversions";
  const day = nowIso().slice(0, 10);
  await pageRef.update({ [field]: FieldValue.increment(1), [`daily.${day}.${field}`]: FieldValue.increment(1), [`last_${event}_at`]: nowIso() }).catch(() => {});
  return true;
}

async function submitFormHandler(rawBody, { ip } = {}) {
  const body = rawBody || {};
  const accountId = String(body.accountId || "");
  const formId = String(body.formId || "");
  if (!F.isId(accountId) || !F.isId(formId)) return { status: 400, body: { error: "accountId and formId are required." } };

  const ipKey = ipHash(ip || "unknown");
  // The visitor waits for this whole function, so independent reads run together: the per-network limit with the
  // form, then the per-form limit with the sub-account, the custom fields and the existing-contact lookup.
  const [ipLimited, snap] = await Promise.all([
    limited("form_ip", ipKey, LIMITS.submitPerIpPerMinute),
    db.collection("Form").doc(formId).get(),
  ]);
  if (ipLimited) {
    return { status: 429, body: { error: "Too many submissions from your network. Wait a minute and try again." } };
  }

  const form = snap.exists ? snap.data() : null;
  if (!form || form.sub_account_id !== accountId) return { status: 404, body: { error: "This form does not exist." } };
  if (form.status === "draft" || form.archived) return { status: 403, body: { error: "This form is not accepting submissions." } };

  const onSubmit = F.onSubmitAction(form);
  // Honeypot filled, or submitted faster than a person can type: accept quietly, store nothing.
  const elapsed = Number(body._t);
  if ((body._hp !== undefined && String(body._hp).trim() !== "") || (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 800)) {
    return { status: 200, body: { ok: true, on_submit: onSubmit } };
  }

  const { ok, errors, answers } = F.validateSubmission(form, body.answers);
  const identity = ok ? F.contactPatch(form, answers) : { email: "", phone: "" }; // email / phone only
  const [formLimited, subSnap, cfIds, existing] = await Promise.all([
    limited("form_submit", formId, LIMITS.submitPerFormPerMinute),
    ok ? db.collection("SubAccount").doc(accountId).get() : null,
    ok ? customFieldIds(accountId, form) : null,
    ok && (identity.email || identity.phone) ? findContact(accountId, identity.email, identity.phone) : null,
  ]);
  if (formLimited) {
    return { status: 429, body: { error: "This form is receiving a lot of submissions. Try again in a minute." } };
  }
  if (!ok) return { status: 400, body: { error: "Some answers need attention.", errors } };

  const sub = subSnap.exists ? subSnap.data() : null;
  if (!sub) return { status: 404, body: { error: "This form does not exist." } };
  const agencyId = sub.agency_id || null;

  const now = nowIso();
  const utm = form.settings?.capture_utm === false ? {} : F.sanitizeUtm(body.utm);
  const page = F.sanitizePage(body.page);
  const rows = F.labelledAnswers(form, answers);
  const patch = F.contactPatch(form, answers, cfIds);
  const tags = F.formTags(form);
  const formName = F.cleanStr(form.name, 200) || "Form";

  // ---- upsert the contact (only when the visitor gave an email or phone)
  let contactId = null;
  let contactName = "";
  let created = false;
  if (patch.email || patch.phone) {
    if (existing) {
      contactId = existing.id;
      const upd = { updated_date: now, last_activity: now, ...lastActivityPatch(existing, now, "form"), tags: F.mergeTags(existing.tags, tags) };
      for (const [k, v] of Object.entries(patch.fields)) {
        if (v === "") continue;
        if ((k === "email" || k === "phone") && existing[k]) continue; // identity fields are never overwritten
        upd[k] = v;
      }
      for (const [k, v] of Object.entries(patch.custom)) upd[`custom_fields.${k}`] = v;
      if (Object.keys(utm).length && !existing.attribution) upd.attribution = { ...utm, form_id: formId, captured_at: now };
      await db.collection("Contact").doc(contactId).update(upd);
      contactName = [upd.first_name ?? existing.first_name, upd.last_name ?? existing.last_name].filter(Boolean).join(" ");
    } else {
      const phone = patch.phone ? normalizePhoneNumber(patch.phone) || patch.phone : "";
      const doc = {
        first_name: patch.fields.first_name || (patch.email ? patch.email.split("@")[0] : ""),
        last_name: patch.fields.last_name || "",
        ...patch.fields,
        email: patch.email || "",
        phone,
        custom_fields: patch.custom,
        tags,
        status: "lead",
        source: `Form: ${formName}`,
        created_source: "form",
        sub_account_id: accountId,
        ...(agencyId ? { agency_id: agencyId } : {}),
        ...(Object.keys(utm).length ? { attribution: { ...utm, form_id: formId, captured_at: now } } : {}),
        created_date: now,
        updated_date: now,
        last_activity: now,
        ...lastActivityPatch(null, now, "form"),
      };
      const ref = await db.collection("Contact").add(doc);
      contactId = ref.id;
      created = true;
      contactName = [doc.first_name, doc.last_name].filter(Boolean).join(" ");
    }
  }

  // ---- the submission itself. Its creation is what fires the growth agent's `form_submitted` trigger.
  const submission = {
    sub_account_id: accountId,
    ...(agencyId ? { agency_id: agencyId } : {}),
    form_id: formId,
    form_name: formName,
    // Surveys (multi-step forms) also fire the "Survey submitted" workflow trigger (automation/engine.js).
    form_kind: form.kind === "survey" || (Array.isArray(form.steps) && form.steps.length > 1) ? "survey" : "form",
    contact_id: contactId,
    contact_created: created,
    answers,
    answers_labelled: rows.map((r) => ({ field_id: r.field_id, label: r.label, value: r.value })),
    contact_fields: patch.fields,
    email: patch.email || "",
    phone: patch.phone || "",
    tags_applied: tags,
    utm,
    page,
    ip_hash: ipKey,
    user_agent: F.cleanStr(body.userAgent, 300),
    created_at: now,
  };
  const subRef = await db.collection("FormSubmission").add(submission);

  // Everything after the submission is independent (counter, timeline entry, page conversion, staff email): together.
  const jobs = [db.collection("Form").doc(formId).update({ submission_count: FieldValue.increment(1), last_submission_at: now }).catch(() => {})];

  if (contactId) {
    jobs.push(db.collection("Activity").add({
      type: "form_submission",
      title: `Submitted ${formName}`,
      description: rows.map((r) => `${r.label}: ${F.formatValue(r.value)}`).join("\n").slice(0, 4000),
      contact_id: contactId,
      contact_name: contactName,
      sub_account_id: accountId,
      form_id: formId,
      submission_id: subRef.id,
      direction: "inbound",
      created_date: now,
      created_at: now,
    }).catch((e) => console.warn("[submitForm] activity notice:", e.message)));
  }

  if (page.site_id && page.page_id && F.isId(body.sessionId)) {
    jobs.push(recordSiteEvent(accountId, page.site_id, page.page_id, body.sessionId, "conversion").catch(() => {}));
  }

  // ---- staff notification (never blocks or fails the visitor's submission). The submission records what really
  // happened: "sent" only when the email service accepted it, else "failed" with the reason in plain words.
  const to = F.notifyEmails(form);
  if (to.length) {
    jobs.push((async () => {
      let notification = "sent";
      let reason = null;
      try {
        const { sendEmailInternal } = require("../email");
        const { brandOf } = require("../lib/emailLayout");
        const sub = await db.collection("SubAccount").doc(accountId).get().then((s) => (s.exists ? s.data() : null)).catch(() => null);
        const msg = F.notificationEmail(form, rows, {
          contactName, page, brand: brandOf(sub),
          url: require("../lib/appUrls").appUrl(contactId ? `/account/${accountId}/contacts/${contactId}` : `/account/${accountId}/sites?tab=forms`),
        });
        // One email per person (nobody sees the others), and a reply goes to the visitor who filled the form in.
        const reply = F.EMAIL_RE.test(String(patch.email || "")) ? { replyTo: String(patch.email).toLowerCase() } : {};
        const results = await Promise.allSettled(to.map((address) => sendEmailInternal({
          to: address, ...msg, subAccountId: accountId, senderName: brandOf(sub).name || undefined, category: "form", disableTracking: true, ...reply,
        })));
        const failed = results.find((r) => r.status === "rejected");
        if (failed) {
          logNotSent("form submission", failed.reason);
          if (results.every((r) => r.status === "rejected")) throw failed.reason;
        }
      } catch (err) {
        notification = "failed";
        reason = require("../lib/deliveryReason").emailFailureReason(err);
      }
      await db.collection("FormSubmission").doc(subRef.id).update({ notification, notification_error: reason, notification_at: nowIso() }).catch(() => {});
    })());
  }
  await Promise.all(jobs);

  return { status: 200, body: { ok: true, submission_id: subRef.id, on_submit: onSubmit } };
}

// ---------------------------------------------------------------------------------------------- pages

/**
 * Settings > URL Redirects for a custom-domain request: an active UrlRedirect of the sub-account whose path is the
 * requested path and whose domain is this domain or empty (= every domain).
 */
async function findRedirect(acc, domain, page) {
  const path = `/${String(page || "").trim().replace(/^\/+|\/+$/g, "")}`;
  const snap = await db.collection("UrlRedirect").where("sub_account_id", "==", acc).where("path", "==", path).get();
  const hits = snap.docs.map((d) => d.data()).filter((r) => r.active !== false && /^https?:\/\//i.test(String(r.target_url || "")));
  const r = hits.find((x) => x.domain === domain) || hits.find((x) => !x.domain);
  return r ? { url: r.target_url, code: r.code === 302 ? 302 : 301 } : null;
}

/** Tracking code from Settings > External Tracking. Only served on the customer's own domains (see ExternalTracking.jsx). */
async function trackingFor(acc) {
  const snap = await db.collection("SubAccount").doc(acc).get();
  const t = snap.exists ? snap.data().external_tracking || null : null;
  const head = String(t?.head_html || "").slice(0, 20000);
  const body = String(t?.body_html || "").slice(0, 20000);
  return head || body ? { head_html: head, body_html: body } : null;
}

/** The verified custom domain a site is served on, if any. */
async function verifiedDomainOf(accountId, siteId) {
  const snap = await db.collection("SiteDomain").where("site_id", "==", siteId).get();
  const hit = snap.docs.map((d) => d.data()).find((d) => d.verified === true && d.sub_account_id === accountId && B.normalizeDomain(d.domain));
  return hit ? B.normalizeDomain(hit.domain) : "";
}

/** A published site from a verified custom domain, or from account + slug: { acc, idx, siteSlug, domain } or null. */
async function resolveSite({ accountId, site, host }) {
  let acc = String(accountId || "");
  let siteSlug = B.slugify(site, "");
  let domain = "";
  if (host) {
    domain = B.normalizeDomain(host);
    if (!domain) return null;
    const d = await db.collection("SiteDomain").doc(domain).get();
    const rec = d.exists ? d.data() : null;
    if (!rec || rec.verified !== true) return null;
    acc = rec.sub_account_id;
    siteSlug = rec.site_slug;
  }
  if (!F.isId(acc) || !siteSlug) return null;
  const slugSnap = await db.collection("SiteSlug").doc(`${acc}__${siteSlug}`).get();
  const idx = slugSnap.exists ? slugSnap.data() : null;
  if (!idx || idx.sub_account_id !== acc) return null;
  return { acc, idx, siteSlug, domain: domain || (await verifiedDomainOf(acc, idx.site_id)) };
}

async function getPublicPage({ accountId, site, page, host }) {
  let acc = String(accountId || "");
  let siteSlug = B.slugify(site, "");
  let domain = "";
  if (host) {
    domain = B.normalizeDomain(host);
    if (!domain) return { status: 400, body: { error: "Unknown domain." } };
    const d = await db.collection("SiteDomain").doc(domain).get();
    const rec = d.exists ? d.data() : null;
    if (!rec || rec.verified !== true) return { status: 404, body: { error: "This domain is not connected to a site." } };
    acc = rec.sub_account_id;
    siteSlug = rec.site_slug;
  }
  if (!F.isId(acc) || !siteSlug) return { status: 400, body: { error: "accountId and site are required." } };
  if (domain) {
    const redirect = await findRedirect(acc, domain, page);
    if (redirect) return { status: 200, cache: "public, max-age=30, s-maxage=60", body: { redirect } };
  }
  const slugSnap = await db.collection("SiteSlug").doc(`${acc}__${siteSlug}`).get();
  const idx = slugSnap.exists ? slugSnap.data() : null;
  if (!idx || idx.sub_account_id !== acc) return { status: 404, body: { error: "This page does not exist." } };
  const pageSlug = B.slugify(page, "") || idx.first_page_slug;
  const pageId = idx.pages?.[pageSlug];
  if (!pageId) return { status: 404, body: { error: "This page does not exist." } };
  const snap = await db.collection("SitePage").doc(`${idx.site_id}_${pageId}`).get();
  const p = snap.exists ? snap.data() : null;
  if (!p || p.published !== true || p.sub_account_id !== acc) return { status: 404, body: { error: "This page does not exist." } };
  // The page's one address for search engines: its verified custom domain when the site has one.
  const canonicalDomain = domain || (await verifiedDomainOf(acc, idx.site_id));
  return {
    status: 200,
    cache: "public, max-age=30, s-maxage=120",
    body: {
      account_id: acc,
      site: { id: idx.site_id, name: p.site_name, slug: siteSlug, type: p.site_type, theme: p.theme, nav: idx.nav || [], domain: canonicalDomain || "" },
      page: {
        id: pageId,
        name: p.name,
        slug: p.slug,
        seo: p.seo,
        sections: p.sections,
        next_page_slug: p.next_page_slug || "",
        is_home: pageSlug === idx.first_page_slug,
        published_at: p.published_at,
      },
      ...(domain ? { tracking: await trackingFor(acc) } : {}),
    },
  };
}

// ------------------------------------------------------------------------------------- page HTML and sitemaps

/** The SPA shell (dist/app.html), revalidated with its ETag on every use so a new deploy is picked up at once. */
let shellCache = { etag: "", html: "" };
async function loadShell(fetchImpl = globalThis.fetch) {
  try {
    const headers = shellCache.html && shellCache.etag ? { "If-None-Match": shellCache.etag } : {};
    const r = await fetchImpl(SHELL_URL, { headers, signal: AbortSignal.timeout(4000) });
    if (r.status === 304 && shellCache.html) return shellCache.html;
    if (r.ok) {
      const html = await r.text();
      if (html.includes('<div id="root"></div>')) {
        shellCache = { etag: r.headers.get("etag") || "", html };
        return html;
      }
    }
  } catch (err) {
    console.warn("[sitesPublic] shell fetch failed", err?.message);
  }
  return shellCache.html || null;
}

const pageLink = (d, slug, isHome) => S.pageUrl({ origin: APP_ORIGIN, accountId: d.account_id, siteSlug: d.site.slug, pageSlug: slug, isHome, domain: d.site.domain });

/** GET /s/:accountId/:site[/:page]: the published page as HTML, with its search and share markup. */
async function sitePageHtml({ accountId, site, page }, { fetchImpl } = {}) {
  const [out, shell] = await Promise.all([getPublicPage({ accountId, site, page }), loadShell(fetchImpl)]);
  if (!shell) return { status: 503, type: "text/plain; charset=utf-8", cache: "no-store", body: "This page is temporarily unavailable. Try again in a moment." };
  if (out.status !== 200) {
    const html = S.renderSiteHtml(shell, { notFound: true });
    return { status: out.status === 400 ? 404 : out.status, type: "text/html; charset=utf-8", cache: "public, max-age=30, s-maxage=60", body: html || shell };
  }
  const d = out.body;
  const url = pageLink(d, d.page.slug, d.page.is_home);
  const homeUrl = pageLink(d, "", true);
  const nav = d.site.type === "website" ? d.site.nav || [] : [];
  const links = nav.length > 1 ? nav.map((n, i) => ({ name: n.name, href: pageLink(d, n.slug, i === 0) })) : [];
  const html = S.renderSiteHtml(shell, { data: d, url, homeUrl, links });
  return { status: 200, type: "text/html; charset=utf-8", cache: out.cache, body: html || shell };
}

/** GET .../sitemap.xml: every indexable page of a published site, at its canonical address. */
async function siteSitemap({ accountId, site, host }) {
  const found = await resolveSite({ accountId, site, host });
  if (!found) return { status: 404, type: "text/plain; charset=utf-8", cache: "public, max-age=60, s-maxage=300", body: "No published site here." };
  const { acc, idx, siteSlug, domain } = found;
  const nav = idx.nav?.length ? idx.nav : Object.keys(idx.pages || {}).map((slug) => ({ slug }));
  const entries = [];
  for (const n of nav) {
    const pageId = idx.pages?.[n.slug];
    if (!pageId) continue;
    const snap = await db.collection("SitePage").doc(`${idx.site_id}_${pageId}`).get();
    const p = snap.exists ? snap.data() : null;
    if (!p || p.published !== true || p.sub_account_id !== acc || p.seo?.noindex === true) continue;
    entries.push({ loc: S.pageUrl({ origin: APP_ORIGIN, accountId: acc, siteSlug, pageSlug: n.slug, isHome: n.slug === idx.first_page_slug, domain }), lastmod: p.published_at || idx.updated_at });
  }
  return { status: 200, type: "application/xml; charset=utf-8", cache: "public, max-age=600, s-maxage=3600", body: S.sitemapXml(entries) };
}

function sendText(res, out) {
  res.set("Cache-Control", out.cache || "no-store");
  res.set("Content-Type", out.type);
  res.status(out.status).send(out.body);
}

/** The visitor's host as Firebase Hosting forwards it (custom domains reach this function through Hosting). */
function requestHost(req) {
  const h = (req.get && req.get("x-forwarded-host")) || req.headers?.["x-forwarded-host"] || req.hostname || "";
  return String(h).split(",")[0].trim();
}

async function trackHandler(body, { ip } = {}) {
  const accountId = String(body?.accountId || "");
  if (!F.isId(accountId)) return { status: 400, body: { error: "accountId is required." } };
  if (await limited("site_track", ipHash(ip || "unknown"), LIMITS.trackPerIpPerMinute)) return { status: 429, body: { ok: false } };
  const counted = await recordSiteEvent(accountId, body.siteId, body.pageId, body.sessionId, body.event);
  return { status: 200, body: { ok: true, counted } };
}

function send(res, out) {
  if (out.cache) res.set("Cache-Control", out.cache);
  else res.set("Cache-Control", "no-store");
  res.status(out.status).json(out.body);
}

async function sitesPublicHandler(req, res) {
  // Direct calls arrive as /form; through the Hosting rewrite (/api/sitesPublic/**) as /api/sitesPublic/form.
  const path = String(req.path || "/").replace(/^\/api\/sitesPublic(?=\/|$)/, "").replace(/\/+$/, "") || "/";
  try {
    if (req.method === "GET" && path === "/form") return send(res, await getPublicForm({ accountId: req.query.accountId, formId: req.query.formId }));
    if (req.method === "GET" && path === "/page") {
      return send(res, await getPublicPage({ accountId: req.query.accountId, site: req.query.site, page: req.query.page, host: req.query.host }));
    }
    if (req.method === "GET" || req.method === "HEAD") {
      const siteMap = path.match(/^\/s\/([^/]+)\/([^/]+)\/sitemap\.xml$/);
      if (siteMap) return sendText(res, await siteSitemap({ accountId: decodeURIComponent(siteMap[1]), site: decodeURIComponent(siteMap[2]) }));
      const sitePage = path.match(/^\/s\/([^/]+)\/([^/]+)(?:\/([^/]+))?$/);
      if (sitePage) {
        const [, acc, site, page] = sitePage;
        return sendText(res, await sitePageHtml({ accountId: decodeURIComponent(acc), site: decodeURIComponent(site), page: page ? decodeURIComponent(page) : "" }));
      }
      if (path === "/sitemap.xml") return sendText(res, await siteSitemap({ host: String(req.query.host || "") || requestHost(req) }));
    }
    if (req.method === "POST" && path === "/track") {
      const body = parseBody(req);
      if (!body) return send(res, { status: 400, body: { error: "Invalid request." } });
      return send(res, await trackHandler(body, { ip: clientIp(req) }));
    }
    return send(res, { status: 404, body: { error: "Not found." } });
  } catch (err) {
    console.error("[sitesPublic]", err);
    return send(res, { status: 500, body: { error: "Something went wrong. Try again." } });
  }
}

async function submitFormHttp(req, res) {
  // GET ?warmup=1: the form page asks for this when it opens, so this function is already running when the visitor
  // presses Submit (a cold start here took seconds). Reads and writes nothing.
  if (req.method === "GET" && String(req.query?.warmup || "") === "1") {
    res.set("Cache-Control", "no-store");
    return res.status(204).send("");
  }
  if (req.method !== "POST") return send(res, { status: 405, body: { error: "Use POST." } });
  const body = parseBody(req);
  if (!body) return send(res, { status: 400, body: { error: "Invalid request." } });
  try {
    return send(res, await submitFormHandler(body, { ip: clientIp(req) }));
  } catch (err) {
    console.error("[submitForm]", err);
    return send(res, { status: 500, body: { error: "We could not save your submission. Try again." } });
  }
}

// ---------------------------------------------------------------------------------------------- publish

async function loadOwnedSite(accountId, siteId) {
  if (!F.isId(siteId)) throw new HttpsError("invalid-argument", "siteId is required.");
  const ref = db.collection("Site").doc(siteId);
  const snap = await ref.get();
  const site = snap.exists ? snap.data() : null;
  if (!site || site.sub_account_id !== accountId) throw new HttpsError("not-found", "Site not found.");
  if (!["funnel", "website"].includes(site.type)) throw new HttpsError("failed-precondition", "External links cannot be published.");
  return { ref, site };
}

async function publishSiteHandler(request) {
  const caller = await requirePermission(request, request.data?.accountId, "sites", "edit");
  const accountId = caller.accountId;
  const { ref, site } = await loadOwnedSite(accountId, request.data?.siteId);
  const siteId = ref.id;
  const slug = B.slugify(site.slug || site.name, "");
  if (!slug) throw new HttpsError("invalid-argument", "Give the site a URL slug before publishing.");
  const { pages, errors } = B.buildPublishedPages(site);
  if (errors.length) throw new HttpsError("failed-precondition", errors[0]);

  const subSnap = await db.collection("SubAccount").doc(accountId).get();
  const agencyId = subSnap.exists ? subSnap.data().agency_id || null : null;

  // Reserve the slug for this site (unique per sub-account).
  const slugRef = db.collection("SiteSlug").doc(`${accountId}__${slug}`);
  const nav = pages.map((p) => ({ name: p.name, slug: p.slug }));
  const index = {
    sub_account_id: accountId,
    ...(agencyId ? { agency_id: agencyId } : {}),
    site_id: siteId,
    slug,
    first_page_slug: pages[0].slug,
    pages: Object.fromEntries(pages.map((p) => [p.slug, p.page_id])),
    nav,
    updated_at: nowIso(),
  };
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(slugRef);
    if (cur.exists && cur.data().site_id !== siteId) {
      throw new HttpsError("already-exists", `Another site already uses the URL "${slug}". Choose a different slug.`);
    }
    tx.set(slugRef, index);
  });
  if (site.published_slug && site.published_slug !== slug) {
    const old = db.collection("SiteSlug").doc(`${accountId}__${site.published_slug}`);
    const o = await old.get();
    if (o.exists && o.data().site_id === siteId) await old.delete();
  }

  const now = nowIso();
  const theme = B.sanitizeTheme(site.theme);
  const keep = new Set();
  for (const p of pages) {
    keep.add(p.page_id);
    await db.collection("SitePage").doc(`${siteId}_${p.page_id}`).set(
      {
        sub_account_id: accountId,
        ...(agencyId ? { agency_id: agencyId } : {}),
        site_id: siteId,
        site_slug: slug,
        site_name: F.cleanStr(site.name, 120),
        site_type: site.type,
        theme,
        page_id: p.page_id,
        name: p.name,
        slug: p.slug,
        order: p.order,
        seo: p.seo,
        sections: p.sections,
        next_page_slug: p.next_page_slug,
        published: true,
        published_at: now,
        published_by: caller.uid,
      },
      { merge: true }
    );
  }
  // Pages removed from the site stop being served (their stats stay).
  const existing = await db.collection("SitePage").where("sub_account_id", "==", accountId).where("site_id", "==", siteId).get();
  for (const d of existing.docs) {
    if (!keep.has(d.data().page_id)) await d.ref.update({ published: false, unpublished_at: now });
  }

  // Custom domain: reserve the hostname for this site. It is served only once the lead marks it verified
  // after connecting it in Firebase Hosting (see integration-proposals/sites.md) - never faked here.
  let domainWarning = null;
  const domain = B.normalizeDomain(site.domain?.name);
  let claimed = null;
  if (domain) {
    const dRef = db.collection("SiteDomain").doc(domain);
    const d = await dRef.get();
    const mine = d.exists && d.data().site_id === siteId;
    if (d.exists && !mine && !(await isStaleDomainClaim(d.data(), domain))) {
      domainWarning = `${domain} is already claimed by another site.`;
    } else {
      // A stale claim (its site was deleted or moved to another domain) is taken over, but never keeps its
      // verification: the new owner's site must be verified again.
      await dRef.set({
        sub_account_id: accountId,
        ...(agencyId ? { agency_id: agencyId } : {}),
        site_id: siteId,
        site_slug: slug,
        domain,
        verified: mine ? d.data().verified === true : false,
        requested_at: mine ? d.data().requested_at : now,
        updated_at: now,
      });
      claimed = domain;
    }
  }
  // Hostnames this site claimed before (domain removed or changed) are released for others.
  await releaseSiteDomains(siteId, claimed);

  await ref.update({ status: "published", published_at: now, published_slug: slug, published_pages: pages.length, updated_at: now });
  return { ok: true, slug, pages: nav, path: `/s/${accountId}/${slug}`, domain_warning: domainWarning };
}

/** Stops serving a site: its pages are unpublished (stats kept) and its slug is freed. */
async function takeSiteOffline(accountId, siteId, publishedSlug, now = nowIso()) {
  const existing = await db.collection("SitePage").where("sub_account_id", "==", accountId).where("site_id", "==", siteId).get();
  for (const d of existing.docs) await d.ref.update({ published: false, unpublished_at: now });
  if (publishedSlug) {
    const s = db.collection("SiteSlug").doc(`${accountId}__${publishedSlug}`);
    const snap = await s.get();
    if (snap.exists && snap.data().site_id === siteId) await s.delete();
  }
}

async function unpublishSiteHandler(request) {
  const caller = await requirePermission(request, request.data?.accountId, "sites", "edit");
  const accountId = caller.accountId;
  const { ref, site } = await loadOwnedSite(accountId, request.data?.siteId);
  const now = nowIso();
  await takeSiteOffline(accountId, ref.id, site.published_slug, now);
  await ref.update({ status: "draft", unpublished_at: now, updated_at: now });
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------- custom domains

/** Deletes every SiteDomain claim held by `siteId`, except `keepDomain` (null = release all). */
async function releaseSiteDomains(siteId, keepDomain = null) {
  const snap = await db.collection("SiteDomain").where("site_id", "==", siteId).get();
  let released = 0;
  for (const d of snap.docs) {
    if (keepDomain && d.id === keepDomain) continue;
    await d.ref.delete();
    released++;
  }
  return released;
}

/** A claim whose site no longer exists, or no longer uses this hostname (claims made before releases existed). */
async function isStaleDomainClaim(claim, domain) {
  if (!claim?.site_id) return true;
  const snap = await db.collection("Site").doc(claim.site_id).get();
  if (!snap.exists) return true;
  const site = snap.data();
  return site.sub_account_id !== claim.sub_account_id || B.normalizeDomain(site.domain?.name) !== domain;
}

/**
 * Site/{siteId} written. Deleted: take it offline and release its domain claim. Domain removed / changed:
 * release the old claim at once (the new hostname is claimed on the next publish).
 */
async function onSiteWritten(siteId, before, after) {
  if (!before) return "created";
  if (!after) {
    if (before.sub_account_id) await takeSiteOffline(before.sub_account_id, siteId, before.published_slug);
    await releaseSiteDomains(siteId, null);
    return "deleted";
  }
  const prev = B.normalizeDomain(before.domain?.name);
  const next = B.normalizeDomain(after.domain?.name);
  if (prev === next) return "unchanged";
  await releaseSiteDomains(siteId, next || null);
  return "domain_changed";
}

const sitesPublic = onRequest({ cors: true, timeoutSeconds: 30 }, sitesPublicHandler);
const submitForm = onRequest({ cors: true, timeoutSeconds: 60 }, submitFormHttp);
const publishSite = onCall({ timeoutSeconds: 120 }, publishSiteHandler);
const unpublishSite = onCall({ timeoutSeconds: 60 }, unpublishSiteHandler);
// sitesOnSiteWrite lives in ./triggers.js: the Firestore-trigger SDK it needs is not loaded by the public endpoints.

module.exports = {
  sitesPublic,
  submitForm,
  publishSite,
  unpublishSite,
  // exported for tests
  _internal: {
    getPublicForm, submitFormHandler, getPublicPage, trackHandler, recordSiteEvent, publishSiteHandler, unpublishSiteHandler, parseBody, ipHash,
    onSiteWritten, releaseSiteDomains, sitePageHtml, siteSitemap, sitesPublicHandler,
    resetShellCache: () => { shellCache = { etag: "", html: "" }; },
  },
};
