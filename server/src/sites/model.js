/**
 * Sites: input checks for the builder API and row <-> document shapes (the Firestore Site / SitePage / SiteDomain
 * documents the app already reads). Pure, no I/O.
 */
import { InputError } from "../lib/contactModel.js";
import { isId } from "../lib/ids.js";
import { B } from "./vendor/index.js";

/** The editor refuses bigger documents (SiteEditor MAX_DOC_BYTES); the API enforces the same. */
export const MAX_SITE_BYTES = 900_000;
export const SITE_TYPES = ["funnel", "website"];
const RESERVED = new Set(["id", "sub_account_id", "agency_id", "status", "published_at", "published_slug", "published_pages", "unpublished_at", "created_at", "updated_at",
  "created_by", "updated_by", "version", "type", "name", "slug", "url", "theme", "pages", "domain"]);

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v, max) => (v === undefined || v === null ? "" : String(v).trim().slice(0, max));

function isHttpUrl(v) {
  try {
    const u = new URL(String(v));
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** sites row -> the Site document. */
export function siteDoc(r) {
  if (!r) return null;
  return {
    ...(r.data || {}),
    id: r.id,
    sub_account_id: r.sub_account_id,
    agency_id: r.agency_id || null,
    ...(r.type ? { type: r.type } : {}),
    name: r.name,
    ...(r.slug ? { slug: r.slug } : {}),
    ...(r.url ? { url: r.url } : {}),
    status: r.status,
    theme: r.theme || {},
    pages: r.pages || [],
    domain: r.domain || { name: "" },
    published_at: iso(r.published_at),
    published_slug: r.published_slug || null,
    published_pages: r.published_pages ?? null,
    unpublished_at: iso(r.unpublished_at),
    version: r.version,
    created_by: r.created_by || null,
    updated_by: r.updated_by || null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

/** site_pages row -> the SitePage document (with `daily` when the caller attached it). */
export function sitePageDoc(r, daily = null) {
  if (!r) return null;
  return {
    ...(r.data || {}),
    id: r.id,
    sub_account_id: r.sub_account_id,
    agency_id: r.agency_id || null,
    site_id: r.site_id,
    page_id: r.page_id,
    site_slug: r.site_slug,
    site_name: r.site_name,
    site_type: r.site_type,
    theme: r.theme,
    name: r.name,
    slug: r.slug,
    order: r.ord,
    seo: r.seo,
    sections: r.sections,
    next_page_slug: r.next_page_slug,
    published: r.published,
    published_at: iso(r.published_at),
    published_by: r.published_by || null,
    unpublished_at: iso(r.unpublished_at),
    views: r.views,
    conversions: r.conversions,
    last_view_at: iso(r.last_view_at),
    last_conversion_at: iso(r.last_conversion_at),
    ...(daily ? { daily } : {}),
  };
}

export function siteDomainDoc(r) {
  if (!r) return null;
  return {
    id: r.domain, domain: r.domain, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, site_id: r.site_id, site_slug: r.site_slug,
    verified: r.verified, requested_at: iso(r.requested_at), verified_at: iso(r.verified_at), last_check_at: iso(r.last_check_at),
    last_check_error: r.last_check_error || null, updated_at: iso(r.updated_at),
  };
}

function cleanJson(v, what, maxBytes) {
  if (v === undefined) return undefined;
  let s;
  try { s = JSON.stringify(v); } catch { throw new InputError(`${what} is not valid.`); }
  if (s && s.length > maxBytes) throw new InputError(`${what} is too large.`);
  return v;
}

/** The draft page tree as the editor keeps it: a list (max 30) of objects with an id; everything else as given. */
function cleanPages(v) {
  if (!Array.isArray(v)) throw new InputError("pages must be a list.");
  if (v.length > B.LIMITS.pages) throw new InputError(`A site can have at most ${B.LIMITS.pages} pages.`);
  for (const p of v) {
    if (!isObj(p)) throw new InputError("Every page must be an object.");
    if (!isId(String(p.id || ""))) throw new InputError("Every page needs an id.");
    if (p.sections !== undefined && !Array.isArray(p.sections)) throw new InputError("A page's sections must be a list.");
  }
  return v;
}

/**
 * Builder input -> column values. Create: `type` funnel / website, or an external link (`url`, no type). Server-owned
 * fields (status, published_*, ids, timestamps) are ignored; anything unknown goes to `data` (max 40 keys).
 * -> { cols: { type?, name?, slug?, url?, theme?, pages?, domain? }, data: {...} | undefined }
 */
export function parseSiteInput(body, { create = false } = {}) {
  if (!isObj(body)) throw new InputError("The body must be an object.");
  const cols = {};
  if (create) {
    if (body.type === undefined || body.type === null || body.type === "" || body.type === "link") {
      if (!isHttpUrl(body.url)) throw new InputError("An external link needs a web address starting with https://.");
      cols.type = null;
    } else if (SITE_TYPES.includes(body.type)) cols.type = body.type;
    else throw new InputError("type must be funnel or website.");
  }
  if (body.name !== undefined || create) {
    cols.name = str(body.name, 120);
    if (!cols.name) throw new InputError("Enter a name.");
  }
  if (body.slug !== undefined) cols.slug = B.slugify(body.slug, "") || null;
  if (body.url !== undefined) {
    const u = str(body.url, 2000);
    if (u && !isHttpUrl(u)) throw new InputError("Enter a web address starting with https://.");
    cols.url = u || null;
  }
  if (body.theme !== undefined) {
    if (!isObj(body.theme)) throw new InputError("theme must be an object.");
    cols.theme = cleanJson(body.theme, "theme", 10000);
  }
  if (body.pages !== undefined) cols.pages = cleanPages(body.pages);
  if (body.domain !== undefined) {
    if (body.domain !== null && !isObj(body.domain)) throw new InputError("domain must be an object like { name }.");
    const raw = str(body.domain?.name, 300).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (raw && !B.normalizeDomain(raw)) throw new InputError("Enter a domain like www.example.com (no https:// or path).");
    cols.domain = { ...(body.domain || {}), name: raw };
  }
  const extra = Object.entries(body).filter(([k]) => !RESERVED.has(k) && /^[a-z][a-z0-9_]{0,60}$/.test(k));
  if (extra.length > 40) throw new InputError("Too many fields.");
  const data = extra.length ? Object.fromEntries(extra) : undefined;
  if (JSON.stringify({ cols, data }).length > MAX_SITE_BYTES) throw new InputError("This site is too large to save. Split long pages or remove some sections.");
  return { cols, data };
}

/** What a version stores (and a restore puts back). */
export const versionDoc = (row) => ({ type: row.type, name: row.name, slug: row.slug, theme: row.theme, pages: row.pages, domain: row.domain });

/** Settings > URL Redirects path ("/old" form). */
export const redirectPath = (page) => `/${String(page || "").trim().replace(/^\/+|\/+$/g, "")}`;
