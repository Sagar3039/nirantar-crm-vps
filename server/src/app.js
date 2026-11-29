/**
 * The HTTP API (Fastify). buildApp({ pool, identity, hub, config }) -> fastify instance (not listening).
 *   identity: { verifyToken(idToken), loadAccess(uid, accountId) }   src/auth/firebase.js (Google public keys + PostgreSQL tenancy)
 *   hub:      src/events/hub.js (live updates)
 * Routes: see docs/vps/DESIGN.md "API surface". Every /v1 route needs `Authorization: Bearer <Firebase ID token>`,
 * except the SSE stream, which takes a short-lived signed ticket (EventSource cannot send headers).
 */
import Fastify from "fastify";
import { createHmac, timingSafeEqual } from "node:crypto";
import { authorize, isAdminOf, seesOnlyAssigned } from "./auth/permissions.js";
import { withTx } from "./db/tx.js";
import { InputError, parseContactInput, parseCompanyInput, contactDoc, companyDoc } from "./lib/contactModel.js";
import { isId, newId } from "./lib/ids.js";
import * as contacts from "./repo/contacts.js";
import * as companies from "./repo/companies.js";
import { tenancyRoutes } from "./routes/tenancy.js";

export class HttpError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const MAX_IDS = 10000;
const TICKET_TTL_S = 60;

const arr = (v) => (v === undefined ? [] : Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);
const flag = (v) => v === "1" || v === "true" || v === true;

function idList(v, what = "ids") {
  if (!Array.isArray(v) || !v.length) throw new InputError(`${what} must be a non-empty list.`);
  if (v.length > MAX_IDS) throw new InputError(`At most ${MAX_IDS} ${what} per request.`);
  const out = [...new Set(v.map(String))];
  if (!out.every(isId)) throw new InputError(`${what} contains an invalid id.`);
  return out;
}

/** Query string -> repo filters (the same names the browser adapter sends, see src/lib/contactsApi.js). */
export function filtersFromQuery(q = {}) {
  return {
    q: q.q ? String(q.q).slice(0, 200) : "",
    status: q.status || null,
    source: q.source || null,
    tags: arr(q.tag),
    tagsAll: arr(q.tags_all),
    assignedTo: q.assigned_to || null,
    companyId: q.company_id || null,
    importList: q.import_list || null,
    hasEmail: flag(q.has_email),
    hasPhone: flag(q.has_phone),
    createdAfter: q.created_after || null,
    createdBefore: q.created_before || null,
  };
}

function bodyFilters(f = {}) {
  if (!f || typeof f !== "object") throw new InputError("filters must be an object.");
  return filtersFromQuery(f);
}

export function signTicket(secret, { uid, accountId, exp }) {
  const payload = Buffer.from(JSON.stringify({ uid, accountId, exp })).toString("base64url");
  return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}

export function readTicket(secret, ticket, now = Date.now()) {
  const [payload, sig] = String(ticket || "").split(".");
  if (!payload || !sig) return null;
  const want = createHmac("sha256", secret).update(payload).digest();
  let got;
  try { got = Buffer.from(sig, "base64url"); } catch { return null; }
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try {
    const t = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return t.exp * 1000 > now ? t : null;
  } catch {
    return null;
  }
}

export function buildApp({ pool, identity, hub, config }) {
  const app = Fastify({ logger: config.logger ?? { level: config.logLevel || "info", redact: ["req.headers.authorization"] }, bodyLimit: 2 * 1024 * 1024, trustProxy: true });
  const origins = new Set(config.corsOrigins || []);

  // CORS for the Vite app's origins only.
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (origin && origins.has(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "Origin");
      reply.header("access-control-allow-headers", "authorization, content-type, if-match, last-event-id");
      reply.header("access-control-allow-methods", "GET, POST, PATCH, DELETE, OPTIONS");
      reply.header("access-control-max-age", "600");
    }
    if (req.method === "OPTIONS") return reply.code(204).send();
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError || err instanceof InputError) return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    if (err.validation) return reply.code(400).send({ error: { code: "invalid-argument", message: err.message } });
    if (err.code === "23503") return reply.code(400).send({ error: { code: "invalid-argument", message: "That company is not in this sub-account." } });
    if (err.code === "23505") return reply.code(409).send({ error: { code: "already-exists", message: "That record already exists." } });
    if (err.code === "22P02" || err.code === "22007" || err.code === "22008") return reply.code(400).send({ error: { code: "invalid-argument", message: "A value has the wrong format." } });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: { code: "bad-request", message: err.message } });
    req.log.error(err);
    return reply.code(500).send({ error: { code: "internal", message: "Something went wrong on the server." } });
  });

  /* ---- auth ---------------------------------------------------------------------------------------------------- */

  async function authenticate(req) {
    const m = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || "");
    if (!m) throw new HttpError(401, "unauthenticated", "You must be signed in.");
    try {
      req.token = await identity.verifyToken(m[1]);
    } catch {
      throw new HttpError(401, "unauthenticated", "Your sign-in has expired. Sign in again.");
    }
    req.uid = req.token.uid;
  }

  /** Loads the caller's profile + the sub-account and checks `need` exactly like the Firebase version. -> ctx */
  async function guard(req, accountId, need, uid = req.uid, token = req.token) {
    if (!isId(accountId)) throw new HttpError(400, "invalid-argument", "accountId is required.");
    const { profile, subAccount, locks, maintenance } = await identity.loadAccess(uid, accountId);
    const ctx = { uid, token, profile, accountId, subAccount, locks, maintenance };
    const r = authorize(ctx, need);
    if (!r.ok) throw new HttpError(r.status, r.code, r.message);
    if (need.admin && !isAdminOf(profile, uid, accountId, subAccount)) throw new HttpError(403, "permission-denied", "This action requires a sub-account admin.");
    ctx.onlyAssignedUid = config.restrictAssignedContacts && seesOnlyAssigned(ctx) ? uid : null;
    ctx.actor = { type: "user", id: uid, name: profile?.full_name || profile?.name || token?.email || null, source: "web" };
    return ctx;
  }

  const VIEW = { module: "contacts", action: "view" };
  const tx = (ctx, fn) => withTx(pool, ctx.actor, fn);
  const expected = (req) => (req.headers["if-match"] ? Number(String(req.headers["if-match"]).replace(/\W/g, "")) : null);

  /* ---- health / metrics (no auth; Caddy keeps /metrics internal) ------------------------------------------------ */

  app.get("/healthz", async () => {
    await pool.query("SELECT 1");
    return { ok: true };
  });

  app.get("/metrics", async (req, reply) => {
    if (config.metricsToken && req.headers.authorization !== `Bearer ${config.metricsToken}`) throw new HttpError(401, "unauthenticated", "metrics token required");
    const { rows } = await pool.query(
      `SELECT count(*) FILTER (WHERE processed_at IS NULL)::int AS pending,
              count(*) FILTER (WHERE processed_at IS NOT NULL AND last_error IS NOT NULL)::int AS dead,
              coalesce(extract(epoch FROM now() - min(created_at) FILTER (WHERE processed_at IS NULL)), 0)::float AS oldest_s
         FROM outbox`,
    );
    const h = hub?.stats?.() || { streams: 0, accounts: 0, listening: false };
    reply.type("text/plain; version=0.0.4");
    return [
      `crm_outbox_pending ${rows[0].pending}`,
      `crm_outbox_dead ${rows[0].dead}`,
      `crm_outbox_oldest_pending_seconds ${rows[0].oldest_s}`,
      `crm_sse_streams ${h.streams}`,
      `crm_sse_listening ${h.listening ? 1 : 0}`,
      `crm_pg_pool_total ${pool.totalCount ?? 0}`,
      `crm_pg_pool_waiting ${pool.waitingCount ?? 0}`,
      "",
    ].join("\n");
  });

  /* ---- authenticated API ---------------------------------------------------------------------------------------- */

  app.register(async (api) => {
    api.addHook("onRequest", async (req) => {
      if (req.method === "OPTIONS") return;
      if (/^\/v1\/accounts\/[^/]+\/stream(\?|$)/.test(req.url)) return; // ticket instead
      await authenticate(req);
    });

    /* tenancy reads: /me, /agencies/:id, /accounts/:id (src/routes/tenancy.js) */
    tenancyRoutes(api, { pool, HttpError });

    /* contacts */
    api.get("/accounts/:accountId/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const r = await contacts.listContacts(pool, ctx.accountId, {
        filters: filtersFromQuery(q),
        sort: q.sort || "created_date",
        direction: q.direction || "desc",
        limit: q.limit,
        cursor: q.cursor || null,
        withTotal: flag(q.total),
        onlyAssignedUid: ctx.onlyAssignedUid,
      });
      return { contacts: r.rows.map(contactDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.get("/accounts/:accountId/contacts/count", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      return { total: await contacts.countContacts(pool, ctx.accountId, filtersFromQuery(req.query), { onlyAssignedUid: ctx.onlyAssignedUid }) };
    });

    api.get("/accounts/:accountId/contacts/search", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const rows = await contacts.searchContacts(pool, ctx.accountId, req.query?.q, { limit: req.query?.limit, onlyAssignedUid: ctx.onlyAssignedUid });
      return { contacts: rows.map(contactDoc) };
    });

    api.post("/accounts/:accountId/contacts/lookup", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const ids = idList(req.body?.ids).slice(0, 1000);
      const r = await contacts.listContacts(pool, ctx.accountId, { filters: { ids }, limit: 200, onlyAssignedUid: ctx.onlyAssignedUid });
      let rows = r.rows;
      let cursor = r.nextCursor;
      while (cursor) {
        const more = await contacts.listContacts(pool, ctx.accountId, { filters: { ids }, limit: 200, cursor, onlyAssignedUid: ctx.onlyAssignedUid });
        rows = rows.concat(more.rows);
        cursor = more.nextCursor;
      }
      return { contacts: rows.map(contactDoc) };
    });

    api.get("/accounts/:accountId/contacts/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const row = await contacts.getContact(pool, ctx.accountId, req.params.id);
      if (!row || (ctx.onlyAssignedUid && row.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
      return { contact: contactDoc(row) };
    });

    api.post("/accounts/:accountId/contacts", async (req, reply) => {
      const input = parseContactInput(req.body);
      const importing = input.columns.created_source === "import";
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "create", extra: importing ? ["import"] : [] });
      if (ctx.onlyAssignedUid && !input.columns.assigned_to) input.columns.assigned_to = ctx.uid;
      const row = await tx(ctx, (db) => contacts.insertContact(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, input }));
      return reply.code(201).send({ contact: contactDoc(row) });
    });

    api.patch("/accounts/:accountId/contacts/:id", async (req) => {
      const input = parseContactInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        const cur = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!cur || (ctx.onlyAssignedUid && cur.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        const out = await contacts.updateContact(db, { accountId: ctx.accountId, id: req.params.id, actorUid: ctx.uid, input, expectedVersion: expected(req) });
        if (!out) throw new HttpError(409, "conflict", "Someone else changed this contact. Reload it and try again.");
        return out;
      });
      return { contact: contactDoc(row) };
    });

    api.delete("/accounts/:accountId/contacts/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ids = await tx(ctx, async (db) => {
        const cur = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!cur || (ctx.onlyAssignedUid && cur.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        return contacts.softDeleteContacts(db, ctx.accountId, [req.params.id], { actorUid: ctx.uid });
      });
      return { deleted: ids };
    });

    api.post("/accounts/:accountId/contacts/bulk/tags", async (req) => {
      const b = req.body || {};
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      const selection = b.ids ? { ids: idList(b.ids) } : { filters: bodyFilters(b.filters) };
      const actor = { ...ctx.actor, source: "bulk" };
      const r = await contacts.bulkTags((fn) => withTx(pool, actor, fn), pool, ctx.accountId, { op: b.op, tags: b.tags, selection, onlyAssignedUid: ctx.onlyAssignedUid, actorUid: ctx.uid });
      return r;
    });

    api.post("/accounts/:accountId/contacts/bulk/delete", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete", boxes: [["contacts", "bulk_actions", "run bulk actions"]] });
      const ids = idList(req.body?.ids);
      const actionId = newId();
      const deleted = await tx({ ...ctx, actor: { ...ctx.actor, source: "bulk" } }, async (db) => {
        let allowed = ids;
        if (ctx.onlyAssignedUid) {
          const { rows } = await db.query("SELECT id FROM contacts WHERE sub_account_id = $1 AND id = ANY ($2::text[]) AND assigned_to = $3", [ctx.accountId, ids, ctx.uid]);
          allowed = rows.map((r) => r.id);
        }
        return contacts.softDeleteContacts(db, ctx.accountId, allowed, { actorUid: ctx.uid, via: "bulk", actionId });
      });
      return { deleted: deleted.length, actionId };
    });

    /* recycle bin */
    api.get("/accounts/:accountId/recycle-bin/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const q = req.query || {};
      const r = await contacts.listContacts(pool, ctx.accountId, { filters: { ...filtersFromQuery(q), deleted: true }, sort: "deleted_at", direction: "desc", limit: q.limit, cursor: q.cursor || null, withTotal: flag(q.total) });
      return { contacts: r.rows.map(contactDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.post("/accounts/:accountId/recycle-bin/contacts/restore", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ids = idList(req.body?.ids);
      return { restored: await tx(ctx, (db) => contacts.restoreContacts(db, ctx.accountId, ids)) };
    });

    api.post("/accounts/:accountId/recycle-bin/contacts/purge", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete", admin: true });
      const ids = idList(req.body?.ids);
      return { purged: await tx(ctx, (db) => contacts.purgeContacts(db, ctx.accountId, ids)) };
    });

    /* notes / activities */
    api.get("/accounts/:accountId/contacts/:id/activities", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const c = await contacts.getContact(pool, ctx.accountId, req.params.id);
      if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
      const { rows } = await pool.query(
        "SELECT * FROM contact_activities WHERE sub_account_id = $1 AND contact_id = $2 ORDER BY created_at DESC, id DESC LIMIT 200",
        [ctx.accountId, req.params.id],
      );
      return { activities: rows.map((a) => ({ ...a.data, id: a.id, contact_id: a.contact_id, sub_account_id: a.sub_account_id, type: a.type, body: a.body, created_date: a.created_at.toISOString(), created_by: a.created_by })) };
    });

    api.post("/accounts/:accountId/contacts/:id/notes", async (req, reply) => {
      const body = typeof req.body?.body === "string" ? req.body.body.trim() : "";
      if (!body || body.length > 20000) throw new InputError("A note needs text (at most 20,000 characters).");
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        const c = await contacts.getContact(db, ctx.accountId, req.params.id);
        if (!c || (ctx.onlyAssignedUid && c.assigned_to !== ctx.onlyAssignedUid)) throw new HttpError(404, "not-found", "Contact not found.");
        const { rows } = await db.query(
          "INSERT INTO contact_activities (id, sub_account_id, contact_id, type, body, created_by) VALUES ($1, $2, $3, 'note', $4, $5) RETURNING *",
          [newId(), ctx.accountId, c.id, body, ctx.uid],
        );
        return rows[0];
      });
      return reply.code(201).send({ activity: { id: row.id, contact_id: row.contact_id, type: row.type, body: row.body, created_date: row.created_at.toISOString() } });
    });

    api.get("/accounts/:accountId/tags", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const { rows } = await pool.query("SELECT name, color FROM account_tags WHERE sub_account_id = $1 ORDER BY tag_key LIMIT 5000", [ctx.accountId]);
      return { tags: rows };
    });

    /* companies (the Contacts permissions, like firestore.rules match /Company) */
    api.get("/accounts/:accountId/companies", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const q = req.query || {};
      const r = await companies.listCompanies(pool, ctx.accountId, { q: q.q, sort: q.sort || "name", direction: q.direction || "asc", limit: q.limit, cursor: q.cursor || null, withTotal: flag(q.total) });
      return { companies: r.rows.map(companyDoc), nextCursor: r.nextCursor, ...(r.total !== undefined ? { total: r.total } : {}) };
    });

    api.get("/accounts/:accountId/companies/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, VIEW);
      const row = await companies.getCompany(pool, ctx.accountId, req.params.id);
      if (!row) throw new HttpError(404, "not-found", "Company not found.");
      return { company: companyDoc(row) };
    });

    api.post("/accounts/:accountId/companies", async (req, reply) => {
      const input = parseCompanyInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "create" });
      const row = await tx(ctx, (db) => companies.insertCompany(db, { accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, actorUid: ctx.uid, input }));
      return reply.code(201).send({ company: companyDoc(row) });
    });

    api.patch("/accounts/:accountId/companies/:id", async (req) => {
      const input = parseCompanyInput(req.body);
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const row = await tx(ctx, async (db) => {
        if (!(await companies.getCompany(db, ctx.accountId, req.params.id))) throw new HttpError(404, "not-found", "Company not found.");
        const out = await companies.updateCompany(db, { accountId: ctx.accountId, id: req.params.id, actorUid: ctx.uid, input, expectedVersion: expected(req) });
        if (!out) throw new HttpError(409, "conflict", "Someone else changed this company. Reload it and try again.");
        return out;
      });
      return { company: companyDoc(row) };
    });

    api.delete("/accounts/:accountId/companies/:id", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "delete" });
      const ok = await tx(ctx, (db) => companies.deleteCompany(db, ctx.accountId, req.params.id, ctx.uid));
      if (!ok) throw new HttpError(404, "not-found", "Company not found.");
      return { deleted: true };
    });

    api.post("/accounts/:accountId/companies/:id/contacts", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const ids = idList(req.body?.contactIds, "contactIds");
      const linked = await tx(ctx, async (db) => {
        const co = await companies.getCompany(db, ctx.accountId, req.params.id);
        if (!co) throw new HttpError(404, "not-found", "Company not found.");
        return companies.linkContacts(db, ctx.accountId, co, ids, ctx.uid);
      });
      return { linked };
    });

    api.post("/accounts/:accountId/companies/:id/contacts/unlink", async (req) => {
      const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
      const ids = idList(req.body?.contactIds, "contactIds");
      return { unlinked: await tx(ctx, (db) => companies.unlinkContacts(db, ctx.accountId, req.params.id, ids, ctx.uid)) };
    });

    /* live updates */
    api.post("/stream-tickets", async (req) => {
      const ctx = await guard(req, req.body?.accountId, VIEW);
      const exp = Math.floor(Date.now() / 1000) + TICKET_TTL_S;
      return { ticket: signTicket(config.streamSecret, { uid: ctx.uid, accountId: ctx.accountId, exp }), expiresIn: TICKET_TTL_S };
    });

    api.get("/accounts/:accountId/stream", async (req, reply) => {
      const t = readTicket(config.streamSecret, req.query?.ticket);
      if (!t || t.accountId !== req.params.accountId) throw new HttpError(401, "unauthenticated", "The stream ticket is missing or expired.");
      // Access is checked again now (a ticket outlives a removed role by at most TICKET_TTL_S).
      await guard(req, t.accountId, VIEW, t.uid, { uid: t.uid });
      reply.hijack();
      const res = reply.raw;
      const head = { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" };
      const origin = req.headers.origin;
      if (origin && origins.has(origin)) Object.assign(head, { "access-control-allow-origin": origin, vary: "Origin" });
      res.writeHead(200, head);
      res.write("retry: 3000\n\n");
      const send = (ev) => {
        if (ev.type === "change") res.write(`id: ${ev.id}\nevent: change\ndata: ${JSON.stringify(ev)}\n\n`);
        else res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      };
      // EventSource sends Last-Event-ID on its own reconnects; the browser adapter, which reconnects with a new
      // ticket, passes it as ?last_event_id=.
      const since = req.headers["last-event-id"] || req.query?.last_event_id || null;
      const unsubscribe = await hub.subscribe(t.accountId, send, { sinceId: since });
      send({ type: "ready", accountId: t.accountId });
      const ping = setInterval(() => res.write(": ping\n\n"), config.pingMs || 25000);
      const close = () => { clearInterval(ping); unsubscribe(); };
      req.raw.on("close", close);
      res.on("error", close);
    });
  }, { prefix: "/v1" });

  return app;
}
