/**
 * Sites builder API (signed-in staff; registered inside the authenticated /v1 scope). Port of the Firestore writes the
 * app made directly (Site, Form, UrlRedirect) and of the publishSite / unpublishSite callables. Permissions as
 * firestore.rules / functions/src/sites/api.js: Site documents use the "general" module (create / edit / delete,
 * delete needs an explicit grant), publishing and forms the "sites" module, URL redirects "account_tools" + the
 * My Staff "domains" box. Reads need access to the sub-account.
 *
 *   GET    /accounts/:a/sites                      { sites, stats: { siteId: { views, conversions } } }
 *   POST   /accounts/:a/sites                      create (funnel / website / external link)          -> 201 { site }
 *   GET    /accounts/:a/sites/:id                  { site, domain }
 *   PATCH  /accounts/:a/sites/:id                  save the draft (If-Match: version) -> { site }; a "save" version
 *   DELETE /accounts/:a/sites/:id                  offline + domain released + deleted
 *   POST   /accounts/:a/sites/:id/duplicate        copy as a draft (new page / section ids, no domain)  -> 201 { site }
 *   POST   /accounts/:a/sites/:id/publish          { ok, slug, pages, path, domain_warning, site }
 *   POST   /accounts/:a/sites/:id/unpublish        { ok, site }
 *   GET    /accounts/:a/sites/:id/versions         { versions: [{ id, version, kind, created_by, created_at, bytes }] }
 *   GET    /accounts/:a/sites/:id/versions/:v      { version: { ..., doc } }
 *   POST   /accounts/:a/sites/:id/versions/:v/restore   draft put back -> { site }
 *   GET    /accounts/:a/sites/:id/pages            published snapshots with counters + daily (SitePage docs)
 *   GET    /accounts/:a/site-pages                 the same for every site of the sub-account (no sections)
 *   POST   /accounts/:a/sites/:id/domain/verify    DNS check of the claimed domain -> { domain }
 *   GET    /accounts/:a/site-domains/:domain       { domain } (the editor's "Connected / Waiting" pill)
 *   GET    /accounts/:a/forms, POST, GET/PATCH/DELETE /accounts/:a/forms/:id         Form documents
 *   GET    /accounts/:a/forms/:id/submissions?cursor   { submissions, nextCursor } newest first
 *   GET    /accounts/:a/custom-fields?object_type=      CustomField documents (form field mapping)
 *   GET    /accounts/:a/url-redirects, POST, PATCH/DELETE /accounts/:a/url-redirects/:id
 */
import { promises as dnsPromises } from "node:dns";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";
import { upsertFormDoc } from "../repo/intake.js";
import { B } from "./vendor/index.js";
import * as R from "./repo.js";
import { parseSiteInput, redirectPath, siteDoc, siteDomainDoc, sitePageDoc } from "./model.js";
import { sitesConfig } from "./config.js";

const GEN = (action) => ({ module: "general", action });
const SITES = (action) => ({ module: "sites", action });
const REDIRECTS = (action) => ({ module: "account_tools", action, boxes: action === "view" ? [] : [["account_tools", "domains", "manage URL redirects"]] });
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const uid8 = (p) => `${p}${Math.random().toString(36).slice(2, 10)}`;

const formDoc = (r) => r && ({
  ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id || null, name: r.name, kind: r.kind, status: r.status, archived: r.archived,
  steps: r.steps, settings: r.settings, submission_count: r.submission_count, last_submission_at: iso(r.last_submission_at), created_at: iso(r.created_at), updated_at: iso(r.updated_at),
});
const submissionDoc = (r) => ({
  id: r.id, sub_account_id: r.sub_account_id, agency_id: r.agency_id, form_id: r.form_id, form_name: r.form_name, form_kind: r.form_kind, contact_id: r.contact_id,
  contact_created: r.contact_created, answers: r.answers, answers_labelled: r.answers_labelled, contact_fields: r.contact_fields, email: r.email || "", phone: r.phone || "",
  tags_applied: r.tags_applied, utm: r.utm, page: r.page, notification: r.notification, notification_error: r.notification_error, notification_at: iso(r.notification_at), created_at: iso(r.created_at),
});
const redirectDoc = (r) => ({ ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, path: r.path, domain: r.domain || "", target_url: r.target_url, code: r.code, active: r.active, created_at: iso(r.created_at), updated_at: iso(r.updated_at) });

const FORM_RESERVED = new Set(["id", "sub_account_id", "agency_id", "submission_count", "last_submission_at", "created_at", "updated_at"]);

/** Form builder input -> the Form document fields the intake code reads (validated sizes). */
export function parseFormInput(b, { create = false } = {}) {
  if (!isObj(b)) throw new InputError("The body must be an object.");
  const out = {};
  if (b.name !== undefined || create) {
    out.name = String(b.name ?? "").trim().slice(0, 200);
    if (!out.name) throw new InputError("Enter a name.");
  }
  if (b.kind !== undefined) out.kind = b.kind === "survey" ? "survey" : "form";
  if (b.status !== undefined) out.status = ["draft", "active", "published"].includes(b.status) ? b.status : "active";
  if (b.archived !== undefined) out.archived = b.archived === true;
  if (b.steps !== undefined) {
    if (!Array.isArray(b.steps) || b.steps.length > 20 || b.steps.some((s) => !isObj(s))) throw new InputError("steps must be a list of at most 20 steps.");
    out.steps = b.steps;
  }
  if (b.settings !== undefined) {
    if (!isObj(b.settings)) throw new InputError("settings must be an object.");
    out.settings = b.settings;
  }
  for (const [k, v] of Object.entries(b)) if (!FORM_RESERVED.has(k) && !(k in out) && /^[a-z][a-z0-9_]{0,60}$/.test(k)) out[k] = v;
  if (JSON.stringify(out).length > 500_000) throw new InputError("This form is too large to save.");
  return out;
}

export function sitesRoutes(api, { pool, guard, HttpError, config = sitesConfig(), resolver = dnsPromises }) {
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const expected = (req) => (req.headers["if-match"] ? Number(String(req.headers["if-match"]).replace(/\W/g, "")) : null);
  const site404 = () => new HttpError(404, "not-found", "Site not found.");
  const wrap = (fn) => async (...a) => {
    try { return await fn(...a); } catch (err) {
      if (err instanceof R.SiteError) throw new HttpError(err.statusCode, err.code, err.message);
      throw err;
    }
  };
  const P = "/accounts/:accountId";

  api.get(`${P}/sites`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const [rows, st] = await Promise.all([R.listSites(pool, ctx.accountId), pool.query("SELECT site_id, sum(views)::int AS views, sum(conversions)::int AS conversions FROM site_pages WHERE sub_account_id = $1 GROUP BY site_id", [ctx.accountId])]);
    return { sites: rows.map(siteDoc), stats: Object.fromEntries(st.rows.map((r) => [r.site_id, { views: r.views, conversions: r.conversions }])) };
  });

  api.post(`${P}/sites`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, GEN("create"));
    const { cols, data } = parseSiteInput(req.body, { create: true });
    const row = await tx(ctx, (db) => R.createSite(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, uid: ctx.uid, cols, data }));
    return reply.code(201).send({ site: siteDoc(row) });
  });

  api.get(`${P}/sites/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const row = await R.getSite(pool, ctx.accountId, req.params.id);
    if (!row) throw site404();
    const { rows } = await pool.query("SELECT * FROM site_domains WHERE site_id = $1 AND sub_account_id = $2 ORDER BY requested_at DESC LIMIT 1", [row.id, ctx.accountId]);
    return { site: siteDoc(row), domain: siteDomainDoc(rows[0]) };
  });

  api.patch(`${P}/sites/:id`, wrap(async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("edit"));
    const { cols, data } = parseSiteInput(req.body || {});
    const row = await tx(ctx, (db) => R.updateSite(db, { accountId: ctx.accountId, id: req.params.id, uid: ctx.uid, cols, data, expected: expected(req) }));
    if (!row) throw site404();
    return { site: siteDoc(row) };
  }));

  api.delete(`${P}/sites/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("delete"));
    const ok = await tx(ctx, (db) => R.deleteSite(db, { accountId: ctx.accountId, siteId: req.params.id }));
    if (!ok) throw site404();
    return { ok: true };
  });

  api.post(`${P}/sites/:id/duplicate`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, GEN("create"));
    const row = await tx(ctx, async (db) => {
      const src = await R.getSite(db, ctx.accountId, req.params.id);
      if (!src) return null;
      const pages = (src.pages || []).map((p) => ({ ...p, id: uid8("p"), sections: (p.sections || []).map((s) => ({ ...s, id: uid8("s") })) }));
      return R.createSite(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, uid: ctx.uid, data: src.data,
        cols: { type: src.type, name: `${src.name} (copy)`.slice(0, 120), slug: `${B.slugify(src.slug || src.name, "site")}-copy`, url: src.url, theme: src.theme, pages, domain: { name: "" } },
      });
    });
    if (!row) throw site404();
    return reply.code(201).send({ site: siteDoc(row) });
  });

  api.post(`${P}/sites/:id/publish`, wrap(async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("edit"));
    const out = await tx(ctx, (db) => R.publishSite(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, siteId: req.params.id, uid: ctx.uid }));
    return { ...out, site: siteDoc(out.site) };
  }));

  api.post(`${P}/sites/:id/unpublish`, wrap(async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("edit"));
    const row = await tx(ctx, (db) => R.unpublishSite(db, { accountId: ctx.accountId, siteId: req.params.id, uid: ctx.uid }));
    return { ok: true, site: siteDoc(row) };
  }));

  api.get(`${P}/sites/:id/versions`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    if (!(await R.getSite(pool, ctx.accountId, req.params.id))) throw site404();
    return { versions: await R.listVersions(pool, ctx.accountId, req.params.id, { limit: req.query?.limit }) };
  });

  api.get(`${P}/sites/:id/versions/:v`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const v = await R.getVersion(pool, ctx.accountId, req.params.id, req.params.v);
    if (!v) throw new HttpError(404, "not-found", "Version not found.");
    return { version: { id: String(v.id), version: v.version, kind: v.kind, created_by: v.created_by, created_at: iso(v.created_at), doc: v.doc } };
  });

  api.post(`${P}/sites/:id/versions/:v/restore`, wrap(async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("edit"));
    const row = await tx(ctx, (db) => R.restoreVersion(db, { accountId: ctx.accountId, siteId: req.params.id, versionId: req.params.v, uid: ctx.uid }));
    if (!row) throw new HttpError(404, "not-found", "Version not found.");
    return { site: siteDoc(row) };
  }));

  api.get(`${P}/sites/:id/pages`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    if (!isId(req.params.id)) throw site404();
    const { rows, daily } = await R.pageStats(pool, ctx.accountId, { siteId: req.params.id, days: req.query?.days });
    return { pages: rows.map((r) => sitePageDoc(r, daily[r.id] || {})) };
  });

  api.get(`${P}/site-pages`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const { rows } = await R.pageStats(pool, ctx.accountId, { days: 1 });
    return { pages: rows.map((r) => { const { sections: _s, ...d } = sitePageDoc(r); return d; }) };
  });

  api.post(`${P}/sites/:id/domain/verify`, wrap(async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("edit"));
    if (!(await R.getSite(pool, ctx.accountId, req.params.id))) throw site404();
    const row = await tx(ctx, (db) => R.verifyDomain(db, { accountId: ctx.accountId, siteId: req.params.id, resolver, targets: config.domainTargets }));
    return { domain: siteDomainDoc(row), targets: config.domainTargets };
  }));

  api.get(`${P}/site-domains/:domain`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const d = B.normalizeDomain(req.params.domain);
    const { rows } = d ? await pool.query("SELECT * FROM site_domains WHERE domain = $1", [d]) : { rows: [] };
    // Another sub-account's claim is reported as "taken" without its details.
    if (rows[0] && rows[0].sub_account_id !== ctx.accountId) return { domain: { id: d, domain: d, taken: true, verified: false } };
    return { domain: siteDomainDoc(rows[0]) || null, targets: config.domainTargets };
  });

  /* ---- forms ------------------------------------------------------------------------------------------------- */

  const getForm = async (db, accountId, id) => {
    if (!isId(id)) return null;
    const { rows } = await db.query("SELECT * FROM forms WHERE id = $1 AND sub_account_id = $2", [id, accountId]);
    return rows[0] || null;
  };

  api.get(`${P}/forms`, async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("view"));
    const { rows } = await pool.query("SELECT * FROM forms WHERE sub_account_id = $1 ORDER BY updated_at DESC LIMIT 1000", [ctx.accountId]);
    return { forms: rows.map(formDoc) };
  });

  api.post(`${P}/forms`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, SITES("create"));
    const input = parseFormInput(req.body, { create: true });
    const id = newId();
    const row = await tx(ctx, async (db) => {
      await upsertFormDoc(db, id, { status: "active", kind: "form", steps: [], settings: {}, ...input, sub_account_id: ctx.accountId, agency_id: ctx.subAccount?.agency_id || null, created_by: ctx.uid });
      return getForm(db, ctx.accountId, id);
    });
    return reply.code(201).send({ form: formDoc(row) });
  });

  api.get(`${P}/forms/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("view"));
    const row = await getForm(pool, ctx.accountId, req.params.id);
    if (!row) throw new HttpError(404, "not-found", "Form not found.");
    return { form: formDoc(row) };
  });

  api.patch(`${P}/forms/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("edit"));
    const input = parseFormInput(req.body || {});
    const row = await tx(ctx, async (db) => {
      const cur = await getForm(db, ctx.accountId, req.params.id);
      if (!cur) return null;
      const doc = { ...formDoc(cur), ...input, updated_by: ctx.uid, updated_at: new Date().toISOString() };
      await upsertFormDoc(db, cur.id, doc);
      return getForm(db, ctx.accountId, cur.id);
    });
    if (!row) throw new HttpError(404, "not-found", "Form not found.");
    return { form: formDoc(row) };
  });

  api.delete(`${P}/forms/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("delete"));
    const r = await tx(ctx, (db) => db.query("DELETE FROM forms WHERE id = $1 AND sub_account_id = $2", [req.params.id, ctx.accountId]));
    if (!r.rowCount) throw new HttpError(404, "not-found", "Form not found.");
    return { ok: true };
  });

  api.get(`${P}/forms/:id/submissions`, async (req) => {
    const ctx = await guard(req, req.params.accountId, SITES("view"));
    const size = Math.min(Math.max(Number(req.query?.limit) || 50, 1), 200);
    const cur = String(req.query?.cursor || "");
    const [at, cid] = cur ? Buffer.from(cur, "base64url").toString("utf8").split("|") : [];
    const { rows } = await pool.query(
      `SELECT * FROM form_submissions WHERE sub_account_id = $1 AND form_id = $2 ${at ? "AND (created_at, id) < ($4::timestamptz, $5)" : ""} ORDER BY created_at DESC, id DESC LIMIT $3`,
      at ? [ctx.accountId, req.params.id, size + 1, at, cid] : [ctx.accountId, req.params.id, size + 1],
    );
    const page = rows.slice(0, size);
    const last = page[page.length - 1];
    return { submissions: page.map(submissionDoc), nextCursor: rows.length > size ? Buffer.from(`${last.created_at.toISOString()}|${last.id}`).toString("base64url") : null };
  });

  api.get(`${P}/custom-fields`, async (req) => {
    const ctx = await guard(req, req.params.accountId, GEN("view"));
    const { rows } = await pool.query(
      "SELECT * FROM custom_field_defs WHERE (sub_account_id = $1 OR sub_account_id IS NULL OR sub_account_id = '') AND ($2::text IS NULL OR object_type = $2) ORDER BY name LIMIT 1000",
      [ctx.accountId, req.query?.object_type || null],
    );
    return { fields: rows.map((r) => ({ ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, object_type: r.object_type, name: r.name, field_type: r.field_type })) };
  });

  /* ---- Settings > URL Redirects ---------------------------------------------------------------------------- */

  const parseRedirect = (b = {}, create = false) => {
    if (!isObj(b)) throw new InputError("The body must be an object.");
    const out = {};
    if (b.path !== undefined || create) {
      out.path = redirectPath(b.path);
      if (out.path === "/" || out.path.length > 500) throw new InputError("Enter the path to redirect, like /old-page.");
    }
    if (b.target_url !== undefined || create) {
      out.target_url = String(b.target_url || "").trim().slice(0, 2000);
      if (!/^https?:\/\//i.test(out.target_url)) throw new InputError("The target must start with https://.");
    }
    if (b.domain !== undefined) out.domain = b.domain ? B.normalizeDomain(b.domain) || "" : "";
    if (b.code !== undefined) out.code = Number(b.code) === 302 ? 302 : 301;
    if (b.active !== undefined) out.active = b.active !== false;
    return out;
  };

  api.get(`${P}/url-redirects`, async (req) => {
    const ctx = await guard(req, req.params.accountId, REDIRECTS("view"));
    const { rows } = await pool.query("SELECT * FROM url_redirects WHERE sub_account_id = $1 ORDER BY path LIMIT 1000", [ctx.accountId]);
    return { redirects: rows.map(redirectDoc) };
  });

  api.post(`${P}/url-redirects`, async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, REDIRECTS("create"));
    const r = parseRedirect(req.body, true);
    const { rows } = await pool.query(
      "INSERT INTO url_redirects (id, sub_account_id, path, domain, target_url, code, active) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *",
      [newId(), ctx.accountId, r.path, r.domain || null, r.target_url, r.code || 301, r.active !== false],
    );
    return reply.code(201).send({ redirect: redirectDoc(rows[0]) });
  });

  api.patch(`${P}/url-redirects/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, REDIRECTS("edit"));
    const r = parseRedirect(req.body);
    const sets = Object.keys(r).map((k, i) => `${k} = $${i + 3}`);
    if (!sets.length) throw new InputError("Nothing to change.");
    const { rows } = await pool.query(`UPDATE url_redirects SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 AND sub_account_id = $2 RETURNING *`, [req.params.id, ctx.accountId, ...Object.values(r).map((v) => (v === "" ? null : v))]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Redirect not found.");
    return { redirect: redirectDoc(rows[0]) };
  });

  api.delete(`${P}/url-redirects/:id`, async (req) => {
    const ctx = await guard(req, req.params.accountId, REDIRECTS("delete"));
    const r = await pool.query("DELETE FROM url_redirects WHERE id = $1 AND sub_account_id = $2", [req.params.id, ctx.accountId]);
    if (!r.rowCount) throw new HttpError(404, "not-found", "Redirect not found.");
    return { ok: true };
  });
}
