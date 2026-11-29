/**
 * Sites storage (migrations/701_sites.sql): the builder's drafts, versions, publishing, custom-domain claims, the
 * public read model and the view / conversion counters. Port of functions/src/sites/api.js (publishSite,
 * unpublishSite, onSiteWritten, getPublicPage, recordSiteEvent, siteSitemap) on PostgreSQL. Every function takes a
 * pg client / pool as `db`; callers that write use withTx (actor -> outbox).
 */
import { createHash } from "node:crypto";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { B } from "./vendor/index.js";
import { redirectPath, siteDoc, versionDoc } from "./model.js";

/** Save versions kept per site (publish versions are always kept). */
export const SITE_VERSIONS_KEEP = 50;
const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
const iso = (v) => (v ? new Date(v).toISOString() : null);
const tsOr = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());
const J = (v) => JSON.stringify(v ?? null);

export class SiteError extends Error {
  constructor(statusCode, code, message, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    Object.assign(this, extra);
  }
}

/* ---- loader (Firestore export -> rows) ------------------------------------------------------------------------- */

export async function upsertSiteDoc(db, id, doc) {
  const { sub_account_id, agency_id, type, name, slug, url, status, theme, pages, domain, published_at, published_slug, published_pages, unpublished_at,
    created_by, updated_by, created_at, updated_at, version: _v, ...rest } = doc;
  await db.query(
    `INSERT INTO sites (id, sub_account_id, agency_id, type, name, slug, url, status, theme, pages, domain, published_at, published_slug, published_pages, unpublished_at, data,
                        created_by, updated_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, type = EXCLUDED.type, name = EXCLUDED.name,
       slug = EXCLUDED.slug, url = EXCLUDED.url, status = EXCLUDED.status, theme = EXCLUDED.theme, pages = EXCLUDED.pages, domain = EXCLUDED.domain,
       published_at = EXCLUDED.published_at, published_slug = EXCLUDED.published_slug, published_pages = EXCLUDED.published_pages, unpublished_at = EXCLUDED.unpublished_at,
       data = EXCLUDED.data, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at, version = sites.version + 1
     WHERE (sites.type, sites.name, sites.slug, sites.url, sites.status, sites.theme, sites.pages, sites.domain, sites.published_slug, sites.data, sites.updated_at)
       IS DISTINCT FROM (EXCLUDED.type, EXCLUDED.name, EXCLUDED.slug, EXCLUDED.url, EXCLUDED.status, EXCLUDED.theme, EXCLUDED.pages, EXCLUDED.domain, EXCLUDED.published_slug, EXCLUDED.data, EXCLUDED.updated_at)`,
    [id, sub_account_id, agency_id || null, SITE_TYPES_OR_NULL(type), String(name || ""), slug || null, url || null, status === "published" ? "published" : "draft",
      J(theme || {}), J(Array.isArray(pages) ? pages : []), domain ? J(domain) : null, iso(published_at), published_slug || null,
      Number.isFinite(Number(published_pages)) ? Number(published_pages) : null, iso(unpublished_at), J(rest), created_by || null, updated_by || null, tsOr(created_at), tsOr(updated_at || created_at)],
  );
}
function SITE_TYPES_OR_NULL(t) {
  return t === "funnel" || t === "website" ? t : null;
}

export async function upsertSitePageDoc(db, id, doc) {
  const { sub_account_id, agency_id, site_id, page_id, site_slug, site_name, site_type, theme, name, slug, order, seo, sections, next_page_slug, published,
    published_at, published_by, unpublished_at, views, conversions, last_view_at, last_conversion_at, daily, ...rest } = doc;
  await db.query(
    `INSERT INTO site_pages (id, sub_account_id, agency_id, site_id, page_id, site_slug, site_name, site_type, theme, name, slug, ord, seo, sections, next_page_slug, published,
                             published_at, published_by, unpublished_at, views, conversions, last_view_at, last_conversion_at, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, site_slug = EXCLUDED.site_slug, site_name = EXCLUDED.site_name,
       site_type = EXCLUDED.site_type, theme = EXCLUDED.theme, name = EXCLUDED.name, slug = EXCLUDED.slug, ord = EXCLUDED.ord, seo = EXCLUDED.seo, sections = EXCLUDED.sections,
       next_page_slug = EXCLUDED.next_page_slug, published = EXCLUDED.published, published_at = EXCLUDED.published_at, published_by = EXCLUDED.published_by,
       unpublished_at = EXCLUDED.unpublished_at, views = GREATEST(site_pages.views, EXCLUDED.views), conversions = GREATEST(site_pages.conversions, EXCLUDED.conversions),
       last_view_at = EXCLUDED.last_view_at, last_conversion_at = EXCLUDED.last_conversion_at, data = EXCLUDED.data`,
    [id, sub_account_id, agency_id || null, site_id, page_id, site_slug || null, site_name || null, site_type || null, J(theme || {}), name || null, slug || null,
      Number(order) || 0, J(seo || {}), J(Array.isArray(sections) ? sections : []), next_page_slug || "", published === true, iso(published_at), published_by || null,
      iso(unpublished_at), Number(views) || 0, Number(conversions) || 0, iso(last_view_at), iso(last_conversion_at), J(rest)],
  );
  if (daily && typeof daily === "object") {
    for (const [day, c] of Object.entries(daily)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      await db.query(
        `INSERT INTO site_page_daily (page_row_id, sub_account_id, day, views, conversions) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (page_row_id, day) DO UPDATE SET views = GREATEST(site_page_daily.views, EXCLUDED.views), conversions = GREATEST(site_page_daily.conversions, EXCLUDED.conversions)`,
        [id, sub_account_id, day, Number(c?.views) || 0, Number(c?.conversions) || 0],
      );
    }
  }
}

/** SiteSlug/{account}__{slug} */
export async function upsertSiteSlugDoc(db, id, doc) {
  const slug = doc.slug || String(id).split("__").slice(1).join("__");
  await db.query(
    `INSERT INTO site_slugs (sub_account_id, slug, agency_id, site_id, first_page_slug, pages, nav, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (sub_account_id, slug) DO UPDATE SET agency_id = EXCLUDED.agency_id, site_id = EXCLUDED.site_id, first_page_slug = EXCLUDED.first_page_slug,
       pages = EXCLUDED.pages, nav = EXCLUDED.nav, updated_at = EXCLUDED.updated_at`,
    [doc.sub_account_id, slug, doc.agency_id || null, doc.site_id, doc.first_page_slug || "", J(doc.pages || {}), J(doc.nav || []), tsOr(doc.updated_at)],
  );
}

/** SiteDomain/{hostname}: the verification state is kept as Firebase had it. */
export async function upsertSiteDomainDoc(db, id, doc) {
  const domain = B.normalizeDomain(doc.domain || id);
  if (!domain) throw new Error("not a valid domain");
  await db.query(
    `INSERT INTO site_domains (domain, sub_account_id, agency_id, site_id, site_slug, verified, requested_at, verified_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (domain) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, site_id = EXCLUDED.site_id, site_slug = EXCLUDED.site_slug,
       verified = EXCLUDED.verified, requested_at = EXCLUDED.requested_at, verified_at = coalesce(site_domains.verified_at, EXCLUDED.verified_at), updated_at = EXCLUDED.updated_at`,
    [domain, doc.sub_account_id, doc.agency_id || null, doc.site_id, doc.site_slug || "", doc.verified === true, tsOr(doc.requested_at), doc.verified === true ? tsOr(doc.verified_at || doc.updated_at) : null, tsOr(doc.updated_at)],
  );
}

export async function upsertUrlRedirectDoc(db, id, doc) {
  const { sub_account_id, path, domain, target_url, code, active, created_at, updated_at, ...rest } = doc;
  await db.query(
    `INSERT INTO url_redirects (id, sub_account_id, path, domain, target_url, code, active, data, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (id) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, path = EXCLUDED.path, domain = EXCLUDED.domain, target_url = EXCLUDED.target_url,
       code = EXCLUDED.code, active = EXCLUDED.active, data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
    [id, sub_account_id, redirectPath(path), B.normalizeDomain(domain) || null, String(target_url || ""), Number(code) === 302 ? 302 : 301, active !== false, J(rest), tsOr(created_at), tsOr(updated_at)],
  );
}

/* ---- builder: drafts and versions ------------------------------------------------------------------------------ */

export async function listSites(db, accountId) {
  const { rows } = await db.query("SELECT * FROM sites WHERE sub_account_id = $1 ORDER BY updated_at DESC, id LIMIT 1000", [accountId]);
  return rows;
}

export async function getSite(db, accountId, id, { forUpdate = false } = {}) {
  if (!isId(id)) return null;
  const { rows } = await db.query(`SELECT * FROM sites WHERE id = $1 AND sub_account_id = $2${forUpdate ? " FOR UPDATE" : ""}`, [id, accountId]);
  return rows[0] || null;
}

async function addVersion(db, row, kind, uid) {
  await db.query("INSERT INTO site_versions (site_id, sub_account_id, version, kind, doc, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
    [row.id, row.sub_account_id, row.version, kind, J(versionDoc(row)), uid || null]);
  await db.query(
    `DELETE FROM site_versions WHERE site_id = $1 AND kind <> 'publish' AND id NOT IN
       (SELECT id FROM site_versions WHERE site_id = $1 AND kind <> 'publish' ORDER BY id DESC LIMIT ${SITE_VERSIONS_KEEP})`,
    [row.id],
  );
}

/** A slug free in this sub-account (other sites' draft slugs), counting up: "home", "home-2", ... */
async function freeSlug(db, accountId, wanted, exceptId = null) {
  const base = B.slugify(wanted, "site");
  const { rows } = await db.query("SELECT slug FROM sites WHERE sub_account_id = $1 AND slug IS NOT NULL AND id IS DISTINCT FROM $2", [accountId, exceptId]);
  const used = new Set(rows.map((r) => r.slug));
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export async function createSite(db, { accountId, agencyId, uid, cols, data }) {
  const id = newId();
  const slug = cols.type ? await freeSlug(db, accountId, cols.slug || cols.name) : null;
  const { rows } = await db.query(
    `INSERT INTO sites (id, sub_account_id, agency_id, type, name, slug, url, theme, pages, domain, data, created_by, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12) RETURNING *`,
    [id, accountId, agencyId || null, cols.type, cols.name, slug, cols.url || null, J(cols.theme || {}), J(cols.pages || []), J(cols.domain || { name: "" }), J(data || {}), uid || null],
  );
  if (rows[0].type) await addVersion(db, rows[0], "save", uid);
  return rows[0];
}

/** Hostnames this site claimed, except `keep` (null = all), are released (Firebase releaseSiteDomains). */
export async function releaseSiteDomains(db, siteId, keep = null) {
  const r = await db.query("DELETE FROM site_domains WHERE site_id = $1 AND domain IS DISTINCT FROM $2", [siteId, keep]);
  return r.rowCount;
}

/** Saves the builder's draft. `expected` = If-Match version (409 when someone saved in between). */
export async function updateSite(db, { accountId, id, uid, cols, data, expected = null }) {
  const cur = await getSite(db, accountId, id, { forUpdate: true });
  if (!cur) return null;
  if (expected !== null && Number.isFinite(expected) && expected !== cur.version) throw new SiteError(409, "conflict", "Someone else saved this site in the meantime. Reload it to see their changes.");
  if (cols.slug && cols.slug !== cur.slug) {
    const { rows } = await db.query("SELECT 1 FROM sites WHERE sub_account_id = $1 AND slug = $2 AND id <> $3 LIMIT 1", [accountId, cols.slug, id]);
    if (rows[0]) throw new SiteError(409, "already-exists", `Another site already uses the URL "${cols.slug}". Choose a different slug.`);
  }
  const sets = [];
  const values = [id];
  for (const [k, v] of Object.entries(cols)) {
    if (k === "type") continue;
    sets.push(`${k} = $${values.push(["theme", "pages", "domain"].includes(k) ? J(v) : v)}`);
  }
  if (data) sets.push(`data = data || $${values.push(J(data))}::jsonb`);
  if (!sets.length) return cur;
  const { rows } = await db.query(
    `UPDATE sites SET ${sets.join(", ")}, updated_by = $${values.push(uid || null)}, updated_at = now(), version = version + 1 WHERE id = $1 RETURNING *`,
    values,
  );
  const row = rows[0];
  // The domain was removed / changed: its old claim is released at once (the new one is claimed on the next publish).
  const prev = B.normalizeDomain(cur.domain?.name);
  const next = B.normalizeDomain(row.domain?.name);
  if (prev !== next) await releaseSiteDomains(db, id, next || null);
  if (row.type) await addVersion(db, row, "save", uid);
  return row;
}

export async function listVersions(db, accountId, siteId, { limit = 50 } = {}) {
  const { rows } = await db.query(
    "SELECT id, version, kind, created_by, created_at, octet_length(doc::text) AS bytes FROM site_versions WHERE site_id = $1 AND sub_account_id = $2 ORDER BY id DESC LIMIT $3",
    [siteId, accountId, Math.min(Math.max(Number(limit) || 50, 1), 200)],
  );
  return rows.map((r) => ({ id: String(r.id), version: r.version, kind: r.kind, created_by: r.created_by, created_at: iso(r.created_at), bytes: Number(r.bytes) }));
}

export async function getVersion(db, accountId, siteId, versionId) {
  if (!/^\d{1,18}$/.test(String(versionId))) return null;
  const { rows } = await db.query("SELECT * FROM site_versions WHERE id = $1 AND site_id = $2 AND sub_account_id = $3", [versionId, siteId, accountId]);
  return rows[0] || null;
}

/** Puts a version's draft back (the published pages stay as they are until the next publish). */
export async function restoreVersion(db, { accountId, siteId, versionId, uid }) {
  const v = await getVersion(db, accountId, siteId, versionId);
  if (!v) return null;
  const d = v.doc || {};
  const row = await updateSite(db, { accountId, id: siteId, uid, cols: { name: d.name, slug: d.slug || null, theme: d.theme || {}, pages: d.pages || [], domain: d.domain || { name: "" } } });
  if (row) await db.query("UPDATE site_versions SET kind = 'restore' WHERE id = (SELECT max(id) FROM site_versions WHERE site_id = $1)", [siteId]);
  return row;
}

/* ---- publish / unpublish / delete -------------------------------------------------------------------------- */

/** A claim whose site no longer exists, or no longer uses this hostname. */
async function isStaleClaim(db, claim, domain) {
  const { rows } = await db.query("SELECT sub_account_id, domain FROM sites WHERE id = $1", [claim.site_id]);
  const s = rows[0];
  if (!s) return true;
  return s.sub_account_id !== claim.sub_account_id || B.normalizeDomain(s.domain?.name) !== domain;
}

/**
 * publishSite: sanitised snapshots of every page, the slug index (unique per sub-account), the custom-domain claim,
 * pages removed from the site taken offline (stats kept), a "publish" version. -> { ok, slug, pages, path, domain_warning }
 */
export async function publishSite(db, { accountId, agencyId, siteId, uid }) {
  const site = await getSite(db, accountId, siteId, { forUpdate: true });
  if (!site) throw new SiteError(404, "not-found", "Site not found.");
  if (!["funnel", "website"].includes(site.type)) throw new SiteError(412, "failed-precondition", "External links cannot be published.");
  const slug = B.slugify(site.slug || site.name, "");
  if (!slug) throw new InputError("Give the site a URL slug before publishing.");
  const { pages, errors } = B.buildPublishedPages(site);
  if (errors.length) throw new SiteError(412, "failed-precondition", errors[0]);

  // One transaction-level lock per (sub-account, slug): two publishes of the same slug never both win.
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`site_slug:${accountId}:${slug}`]);
  const { rows: cur } = await db.query("SELECT site_id FROM site_slugs WHERE sub_account_id = $1 AND slug = $2 FOR UPDATE", [accountId, slug]);
  if (cur[0] && cur[0].site_id !== siteId) throw new SiteError(409, "already-exists", `Another site already uses the URL "${slug}". Choose a different slug.`);
  const nav = pages.map((p) => ({ name: p.name, slug: p.slug }));
  await db.query(
    `INSERT INTO site_slugs (sub_account_id, slug, agency_id, site_id, first_page_slug, pages, nav, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (sub_account_id, slug) DO UPDATE SET site_id = EXCLUDED.site_id, agency_id = EXCLUDED.agency_id, first_page_slug = EXCLUDED.first_page_slug,
       pages = EXCLUDED.pages, nav = EXCLUDED.nav, updated_at = now()`,
    [accountId, slug, agencyId || null, siteId, pages[0].slug, J(Object.fromEntries(pages.map((p) => [p.slug, p.page_id]))), J(nav)],
  );
  if (site.published_slug && site.published_slug !== slug) {
    await db.query("DELETE FROM site_slugs WHERE sub_account_id = $1 AND slug = $2 AND site_id = $3", [accountId, site.published_slug, siteId]);
  }

  const theme = B.sanitizeTheme(site.theme);
  const siteName = String(site.name || "").trim().slice(0, 120);
  for (const p of pages) {
    await db.query(
      `INSERT INTO site_pages (id, sub_account_id, agency_id, site_id, page_id, site_slug, site_name, site_type, theme, name, slug, ord, seo, sections, next_page_slug,
                               published, published_at, published_by, unpublished_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, true, now(), $16, NULL)
       ON CONFLICT (id) DO UPDATE SET agency_id = EXCLUDED.agency_id, site_slug = EXCLUDED.site_slug, site_name = EXCLUDED.site_name, site_type = EXCLUDED.site_type,
         theme = EXCLUDED.theme, name = EXCLUDED.name, slug = EXCLUDED.slug, ord = EXCLUDED.ord, seo = EXCLUDED.seo, sections = EXCLUDED.sections,
         next_page_slug = EXCLUDED.next_page_slug, published = true, published_at = now(), published_by = EXCLUDED.published_by, unpublished_at = NULL`,
      [`${siteId}_${p.page_id}`, accountId, agencyId || null, siteId, p.page_id, slug, siteName, site.type, J(theme), p.name, p.slug, p.order, J(p.seo), J(p.sections), p.next_page_slug, uid || null],
    );
  }
  await db.query(
    "UPDATE site_pages SET published = false, unpublished_at = now() WHERE sub_account_id = $1 AND site_id = $2 AND published AND NOT (page_id = ANY ($3::text[]))",
    [accountId, siteId, pages.map((p) => p.page_id)],
  );

  // Custom domain: reserved for this site; served only once verified (never faked here).
  let domainWarning = null;
  let claimed = null;
  const domain = B.normalizeDomain(site.domain?.name);
  if (domain) {
    const { rows: d } = await db.query("SELECT * FROM site_domains WHERE domain = $1 FOR UPDATE", [domain]);
    const mine = d[0] && d[0].site_id === siteId;
    if (d[0] && !mine && !(await isStaleClaim(db, d[0], domain))) {
      domainWarning = `${domain} is already claimed by another site.`;
    } else {
      // A stale claim is taken over but never keeps its verification.
      await db.query(
        `INSERT INTO site_domains (domain, sub_account_id, agency_id, site_id, site_slug, verified, requested_at, verified_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (domain) DO UPDATE SET sub_account_id = EXCLUDED.sub_account_id, agency_id = EXCLUDED.agency_id, site_id = EXCLUDED.site_id, site_slug = EXCLUDED.site_slug,
           verified = EXCLUDED.verified, requested_at = EXCLUDED.requested_at, verified_at = EXCLUDED.verified_at, updated_at = now()`,
        [domain, accountId, agencyId || null, siteId, slug, mine ? d[0].verified : false, mine ? d[0].requested_at : new Date(), mine ? d[0].verified_at : null],
      );
      claimed = domain;
    }
  }
  await releaseSiteDomains(db, siteId, claimed);

  const { rows: upd } = await db.query(
    "UPDATE sites SET status = 'published', published_at = now(), published_slug = $2, published_pages = $3, updated_at = now(), version = version + 1, updated_by = $4 WHERE id = $1 RETURNING *",
    [siteId, slug, pages.length, uid || null],
  );
  await addVersion(db, upd[0], "publish", uid);
  return { ok: true, slug, pages: nav, path: `/s/${accountId}/${slug}`, domain_warning: domainWarning, site: upd[0] };
}

/** Pages unpublished (stats kept), slug freed. */
export async function takeSiteOffline(db, accountId, siteId, publishedSlug) {
  await db.query("UPDATE site_pages SET published = false, unpublished_at = now() WHERE sub_account_id = $1 AND site_id = $2 AND published", [accountId, siteId]);
  if (publishedSlug) await db.query("DELETE FROM site_slugs WHERE sub_account_id = $1 AND slug = $2 AND site_id = $3", [accountId, publishedSlug, siteId]);
}

export async function unpublishSite(db, { accountId, siteId, uid }) {
  const site = await getSite(db, accountId, siteId, { forUpdate: true });
  if (!site) throw new SiteError(404, "not-found", "Site not found.");
  if (!["funnel", "website"].includes(site.type)) throw new SiteError(412, "failed-precondition", "External links cannot be published.");
  await takeSiteOffline(db, accountId, siteId, site.published_slug);
  const { rows } = await db.query("UPDATE sites SET status = 'draft', unpublished_at = now(), updated_at = now(), version = version + 1, updated_by = $2 WHERE id = $1 RETURNING *", [siteId, uid || null]);
  return rows[0];
}

/** Delete (Firebase deleteDoc + onSiteWritten): offline, domain released, the row and its versions removed. */
export async function deleteSite(db, { accountId, siteId }) {
  const site = await getSite(db, accountId, siteId, { forUpdate: true });
  if (!site) return false;
  await takeSiteOffline(db, accountId, siteId, site.published_slug);
  await releaseSiteDomains(db, siteId, null);
  await db.query("DELETE FROM sites WHERE id = $1", [siteId]);
  return true;
}

/* ---- custom domains ------------------------------------------------------------------------------------------ */

/**
 * DNS check of a claimed domain: verified when an A / AAAA record (CNAMEs are followed by the resolver) is one of
 * `targets` (this server's public addresses). -> the site_domains row after the check.
 */
/**
 * DNS check of one domain against this server's addresses. -> { ok, reason, definite }
 * definite = the answer is a real "no" (records elsewhere / no records), not a lookup failure (timeout, SERVFAIL).
 */
export async function checkDomainDns(domain, { resolver, targets }) {
  const found = new Set();
  let error = null;
  for (const fn of ["resolve4", "resolve6"]) {
    try { for (const a of await resolver[fn](domain)) found.add(String(a).toLowerCase()); } catch (e) { if (!["ENODATA", "ENOTFOUND", "ENOTIMP"].includes(e?.code)) error = e?.code || e?.message; }
  }
  const want = new Set(targets.map((t) => t.toLowerCase()));
  const ok = [...found].some((a) => want.has(a));
  const reason = ok ? null : found.size ? `${domain} points to ${[...found].slice(0, 3).join(", ")}, not to this server (${targets.join(", ")}).` : `${domain} has no DNS records yet${error ? ` (${error})` : ""}. DNS changes can take up to a few hours.`;
  return { ok, reason, definite: ok || found.size > 0 || !error };
}

export async function verifyDomain(db, { accountId, siteId, resolver, targets }) {
  const { rows } = await db.query("SELECT * FROM site_domains WHERE site_id = $1 AND sub_account_id = $2 ORDER BY requested_at DESC LIMIT 1 FOR UPDATE", [siteId, accountId]);
  const claim = rows[0];
  if (!claim) throw new SiteError(412, "failed-precondition", "Publish the site with its custom domain first.");
  if (!targets.length) throw new SiteError(412, "failed-precondition", "Custom domains are not set up on this server yet (SITES_DOMAIN_TARGETS).");
  const { ok, reason } = await checkDomainDns(claim.domain, { resolver, targets });
  const { rows: out } = await db.query(
    `UPDATE site_domains SET verified = $2, verified_at = CASE WHEN $2 THEN coalesce(verified_at, now()) ELSE NULL END,
            vps_verified_at = CASE WHEN $2 THEN coalesce(vps_verified_at, now()) ELSE NULL END, check_failures = 0,
            last_check_at = now(), last_check_error = $3, updated_at = now()
      WHERE domain = $1 RETURNING *`,
    [claim.domain, ok, reason],
  );
  return out[0];
}

export const DOMAIN_SWEEP = Object.freeze({
  pendingEveryMin: 15,      // a domain waiting for its DNS: every 15 minutes during its first 2 days ...
  pendingFreshDays: 2,
  pendingSlowEveryMin: 360, // ... then every 6 hours
  pendingGiveUpDays: 30,    // and not at all after 30 days (the editor's "Verify" still works)
  verifiedEveryMin: 1440,   // a verified domain: once a day
  unverifyAfter: 7,         // definite "not here" answers in a row before a VPS-verified domain is taken offline
  batch: 50,
});

/**
 * Re-verification sweep (worker). Pending claims whose DNS now points here become verified (Caddy then issues the
 * certificate on the first visit); verified ones get last_check_error when their DNS moved away, and a domain
 * verified on the VPS is unverified after DOMAIN_SWEEP.unverifyAfter definite failures in a row. Lookup errors
 * (timeouts) change nothing but the check time. -> { checked, verified, unverified }
 */
export async function sweepDomains(pool, { resolver, targets, rules = DOMAIN_SWEEP, log = () => {} } = {}) {
  const out = { checked: 0, verified: 0, unverified: 0 };
  if (!targets?.length || !resolver) return out;
  const { rows } = await pool.query(
    `SELECT domain, verified FROM site_domains
      WHERE (verified AND (last_check_at IS NULL OR last_check_at < now() - make_interval(mins => $1::int)))
         OR (NOT verified AND requested_at > now() - make_interval(days => $2::int) AND (last_check_at IS NULL OR last_check_at < now() - make_interval(mins =>
               CASE WHEN requested_at > now() - make_interval(days => $3::int) THEN $4::int ELSE $5::int END)))
      ORDER BY last_check_at NULLS FIRST LIMIT $6`,
    [rules.verifiedEveryMin, rules.pendingGiveUpDays, rules.pendingFreshDays, rules.pendingEveryMin, rules.pendingSlowEveryMin, rules.batch],
  );
  for (const { domain, verified: was } of rows) {
    let res;
    try { res = await checkDomainDns(domain, { resolver, targets }); } catch (err) { log(`domain ${domain}: ${err.message}`); continue; }
    out.checked++;
    const drop = "($3::boolean AND verified AND vps_verified_at IS NOT NULL AND check_failures + 1 >= $4::int)";
    const { rows: done } = await pool.query(
      `UPDATE site_domains SET
          verified = CASE WHEN $2 THEN true WHEN ${drop} THEN false ELSE verified END,
          verified_at = CASE WHEN $2 THEN coalesce(verified_at, now()) WHEN ${drop} THEN NULL ELSE verified_at END,
          vps_verified_at = CASE WHEN $2 THEN coalesce(vps_verified_at, now()) WHEN ${drop} THEN NULL ELSE vps_verified_at END,
          check_failures = CASE WHEN $2::boolean THEN 0 WHEN $3::boolean THEN check_failures + 1 ELSE check_failures END,
          last_check_at = now(),
          last_check_error = CASE WHEN $2 THEN NULL WHEN $3 THEN $5 ELSE last_check_error END,
          updated_at = now()
        WHERE domain = $1 RETURNING verified`,
      [domain, res.ok, res.definite && !res.ok, rules.unverifyAfter, res.reason],
    );
    const now = done[0]?.verified;
    if (!was && now) { out.verified++; log(`domain ${domain} verified`); }
    if (was && now === false) { out.unverified++; log(`domain ${domain} unverified: ${res.reason}`); }
  }
  return out;
}

/** Worker timer: sweepDomains every 15 minutes (SITES_DOMAIN_TARGETS unset = nothing to do). -> { stop() } */
export function startDomainSweep(pool, { resolver, targets, everyMs = 15 * 60 * 1000, log = () => {} } = {}) {
  if (!targets?.length) return { stop() {} };
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const r = await sweepDomains(pool, { resolver, targets, log });
      if (r.verified || r.unverified) log(`domain sweep: ${JSON.stringify(r)}`);
    } catch (err) { log(`domain sweep failed: ${err.message}`); } finally { busy = false; }
  };
  const t = setInterval(run, everyMs);
  const first = setTimeout(run, 60000);
  t.unref?.(); first.unref?.();
  return { stop() { clearInterval(t); clearTimeout(first); } };
}

/** Caddy's on-demand TLS `ask`: is this hostname a verified site domain? */
export async function domainAllowed(db, host) {
  const domain = B.normalizeDomain(host);
  if (!domain) return false;
  const { rows } = await db.query("SELECT 1 FROM site_domains d JOIN site_slugs s ON s.sub_account_id = d.sub_account_id AND s.slug = d.site_slug WHERE d.domain = $1 AND d.verified", [domain]);
  return Boolean(rows[0]);
}

/* ---- public read model --------------------------------------------------------------------------------------- */

async function verifiedDomainOf(db, accountId, siteId) {
  const { rows } = await db.query("SELECT domain FROM site_domains WHERE site_id = $1 AND sub_account_id = $2 AND verified ORDER BY verified_at NULLS LAST LIMIT 1", [siteId, accountId]);
  return rows[0]?.domain || "";
}

/** A published site from a verified custom domain, or from account + slug: { acc, idx, siteSlug, domain } or null. */
export async function resolveSite(db, { accountId, site, host }) {
  let acc = String(accountId || "");
  let siteSlug = B.slugify(site, "");
  let domain = "";
  if (host) {
    domain = B.normalizeDomain(host);
    if (!domain) return null;
    const { rows } = await db.query("SELECT * FROM site_domains WHERE domain = $1", [domain]);
    if (!rows[0] || !rows[0].verified) return null;
    acc = rows[0].sub_account_id;
    siteSlug = rows[0].site_slug;
  }
  if (!isId(acc) || !siteSlug) return null;
  const { rows } = await db.query("SELECT * FROM site_slugs WHERE sub_account_id = $1 AND slug = $2", [acc, siteSlug]);
  if (!rows[0]) return null;
  return { acc, idx: rows[0], siteSlug, domain: domain || (await verifiedDomainOf(db, acc, rows[0].site_id)) };
}

async function findRedirect(db, acc, domain, page) {
  const { rows } = await db.query("SELECT * FROM url_redirects WHERE sub_account_id = $1 AND path = $2 AND active AND target_url ~* '^https?://'", [acc, redirectPath(page)]);
  const r = rows.find((x) => x.domain === domain) || rows.find((x) => !x.domain);
  return r ? { url: r.target_url, code: r.code === 302 ? 302 : 301 } : null;
}

async function trackingFor(db, acc) {
  const { rows } = await db.query("SELECT settings, data FROM sub_accounts WHERE id = $1", [acc]);
  const t = rows[0]?.data?.external_tracking || rows[0]?.settings?.external_tracking || null;
  const head = String(t?.head_html || "").slice(0, 20000);
  const body = String(t?.body_html || "").slice(0, 20000);
  return head || body ? { head_html: head, body_html: body } : null;
}

/** getPublicPage: -> { status, body, cache } exactly as the Firebase sitesPublic GET /page answered. */
export async function getPublicPage(db, { accountId, site, page, host }) {
  let acc = String(accountId || "");
  let siteSlug = B.slugify(site, "");
  let domain = "";
  if (host) {
    domain = B.normalizeDomain(host);
    if (!domain) return { status: 400, body: { error: "Unknown domain." } };
    const { rows } = await db.query("SELECT * FROM site_domains WHERE domain = $1", [domain]);
    if (!rows[0] || !rows[0].verified) return { status: 404, body: { error: "This domain is not connected to a site." } };
    acc = rows[0].sub_account_id;
    siteSlug = rows[0].site_slug;
  }
  if (!isId(acc) || !siteSlug) return { status: 400, body: { error: "accountId and site are required." } };
  if (domain) {
    const redirect = await findRedirect(db, acc, domain, page);
    if (redirect) return { status: 200, cache: "public, max-age=30, s-maxage=60", body: { redirect } };
  }
  const { rows: ix } = await db.query("SELECT * FROM site_slugs WHERE sub_account_id = $1 AND slug = $2", [acc, siteSlug]);
  const idx = ix[0];
  if (!idx) return { status: 404, body: { error: "This page does not exist." } };
  const pageSlug = B.slugify(page, "") || idx.first_page_slug;
  const pageId = idx.pages?.[pageSlug];
  if (!pageId) return { status: 404, body: { error: "This page does not exist." } };
  const { rows: pr } = await db.query("SELECT * FROM site_pages WHERE id = $1", [`${idx.site_id}_${pageId}`]);
  const p = pr[0];
  if (!p || !p.published || p.sub_account_id !== acc) return { status: 404, body: { error: "This page does not exist." } };
  const canonicalDomain = domain || (await verifiedDomainOf(db, acc, idx.site_id));
  return {
    status: 200,
    cache: "public, max-age=30, s-maxage=120",
    body: {
      account_id: acc,
      site: { id: idx.site_id, name: p.site_name, slug: siteSlug, type: p.site_type, theme: p.theme, nav: idx.nav || [], domain: canonicalDomain || "" },
      page: { id: pageId, name: p.name, slug: p.slug, seo: p.seo, sections: p.sections, next_page_slug: p.next_page_slug || "", is_home: pageSlug === idx.first_page_slug, published_at: iso(p.published_at) },
      ...(domain ? { tracking: await trackingFor(db, acc) } : {}),
    },
  };
}

/** Indexable pages of a resolved site, in nav order: [{ slug, isHome, lastmod }]. */
export async function sitemapPages(db, found) {
  const { acc, idx } = found;
  const nav = idx.nav?.length ? idx.nav : Object.keys(idx.pages || {}).map((slug) => ({ slug }));
  const ids = nav.map((n) => idx.pages?.[n.slug]).filter(Boolean).map((pid) => `${idx.site_id}_${pid}`);
  const { rows } = await db.query("SELECT * FROM site_pages WHERE id = ANY ($1::text[])", [ids]);
  const byId = new Map(rows.map((r) => [r.page_id, r]));
  const out = [];
  for (const n of nav) {
    const p = byId.get(idx.pages?.[n.slug]);
    if (!p || !p.published || p.sub_account_id !== acc || p.seo?.noindex === true) continue;
    out.push({ slug: n.slug, isHome: n.slug === idx.first_page_slug, lastmod: iso(p.published_at) || iso(idx.updated_at) });
  }
  return out;
}

/**
 * One view / conversion per page and browser session (SiteVisit dedupe, 30 days); the first one bumps the
 * published page's counters and its day. -> counted?
 */
export async function recordSiteEvent(db, { accountId, siteId, pageId, sessionId, event }) {
  if (!isId(siteId) || !isId(pageId) || !isId(sessionId) || !["view", "conversion"].includes(event)) return false;
  const rowId = `${siteId}_${pageId}`;
  const { rows } = await db.query("SELECT sub_account_id, published FROM site_pages WHERE id = $1", [rowId]);
  if (!rows[0] || rows[0].sub_account_id !== accountId || rows[0].published !== true) return false;
  const visitId = sha(`${siteId}|${pageId}|${sessionId}|${event}`).slice(0, 40);
  const ins = await db.query("INSERT INTO site_visits (id, sub_account_id, site_id, page_id, event) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING", [visitId, accountId, siteId, pageId, event]);
  if (!ins.rowCount) return false;
  const col = event === "view" ? "views" : "conversions";
  await db.query(`UPDATE site_pages SET ${col} = ${col} + 1, last_${event}_at = now() WHERE id = $1`, [rowId]);
  await db.query(
    `INSERT INTO site_page_daily (page_row_id, sub_account_id, day, ${col}) VALUES ($1, $2, (now() AT TIME ZONE 'UTC')::date, 1)
     ON CONFLICT (page_row_id, day) DO UPDATE SET ${col} = site_page_daily.${col} + 1`,
    [rowId, accountId],
  );
  return true;
}

/** Published-page snapshots (+ the last `days` daily counters) of one site, or of every site of the sub-account. */
export async function pageStats(db, accountId, { siteId = null, days = 30 } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM site_pages WHERE sub_account_id = $1 AND ($2::text IS NULL OR site_id = $2) ORDER BY site_id, ord`,
    [accountId, siteId],
  );
  const { rows: daily } = await db.query(
    `SELECT d.page_row_id, d.day::text AS day, d.views, d.conversions FROM site_page_daily d
      WHERE d.sub_account_id = $1 AND d.day >= (now() AT TIME ZONE 'UTC')::date - $3::int AND ($2::text IS NULL OR d.page_row_id LIKE $2 || '\\_%')`,
    [accountId, siteId, Math.min(Math.max(Number(days) || 30, 1), 400)],
  );
  const byPage = {};
  for (const d of daily) (byPage[d.page_row_id] ||= {})[d.day] = { views: d.views, conversions: d.conversions };
  return { rows, daily: byPage };
}

/** Housekeeping: SiteVisit dedupe rows older than 30 days (the Firestore TTL). */
export async function pruneSiteVisits(db, { days = 30 } = {}) {
  const r = await db.query("DELETE FROM site_visits WHERE created_at < now() - make_interval(days => $1)", [days]);
  return r.rowCount;
}

export { siteDoc };
