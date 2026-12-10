/**
 * Contacts > Import > "Import from HubSpot":
 *   GET    /accounts/:id/hubspot            is it connected (never the token)
 *   POST   /accounts/:id/hubspot/connect    { token }: checked against HubSpot, then kept sealed   (sub-account admin)
 *   DELETE /accounts/:id/hubspot            forget the token                                      (sub-account admin)
 *   GET    /accounts/:id/hubspot/overview   counts, samples, properties and deal pipelines of the connected account
 *   POST   /accounts/:id/hubspot/imports    start the import: a hubspot_import job (./job.js)
 * Importing needs what the CSV import needs: contacts create + import (+ edit to update), and for deals the
 * opportunities permissions.
 */
import { authorize, isAdminOf, seesOnlyAssigned } from "../auth/permissions.js";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { currencyFor } from "../lib/dealModel.js";
import { hit } from "../lib/rateLimit.js";
import { cleanTags } from "../lib/tags.js";
import * as deals from "../repo/deals.js";
import * as jobs from "../repo/jobs.js";
import { getSubAccountDoc } from "../repo/tenancy.js";
import { createHubspot, HubspotError, isToken } from "./client.js";
import { DEFAULT_MAPPING, FIELDS, OBJECTS, checkMapping, isOptOutProperty, propertyView, stageStatus } from "./model.js";
import { boxOf, connectionDoc, getConnection, openToken } from "./store.js";

const IMPORT = { module: "contacts", action: "create", extra: ["import"] };
const IMPORT_UPDATE = { ...IMPORT, extra: ["import", "edit"] };
const SAMPLE = 5;
const isObj = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export function hubspotRoutes(api, { pool, guard, HttpError, config }) {
  const box = boxOf(config);
  const client = (token) => createHubspot({ token, fetchImpl: config.hubspotFetch || fetch });

  /** Calls HubSpot; its errors become ours (a HubSpot 401 must not look like our own "sign in again"). */
  const ask = async (fn) => {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof HubspotError)) throw err;
      if (err.kind === "token") throw new HttpError(400, "failed-precondition", "HubSpot did not accept the access token. Check it in HubSpot and connect again.");
      if (err.kind === "scope") throw new HttpError(400, "failed-precondition", "The HubSpot private app is missing permissions. Add its read scopes in HubSpot and try again.");
      if (err.kind === "rate") throw new HttpError(429, "resource-exhausted", "HubSpot is receiving too many requests. Try again in a minute.");
      throw new HttpError(502, "unavailable", "HubSpot could not be reached. Try again in a moment.");
    }
  };
  const limit = async (ctx) => {
    const r = await hit(pool, "hubspot", `${ctx.accountId}:${ctx.uid}`, 10);
    if (!r.ok) throw new HttpError(429, "resource-exhausted", "Too many requests. Please wait a minute and try again.");
  };
  const connected = async (accountId) => {
    const row = await getConnection(pool, accountId);
    const token = openToken(box, row);
    if (!token) throw new HttpError(400, "failed-precondition", "Connect HubSpot first.");
    return { row, hs: client(token) };
  };

  api.get("/accounts/:accountId/hubspot", async (req) => {
    const ctx = await guard(req, req.params.accountId, IMPORT);
    return { ...connectionDoc(await getConnection(pool, ctx.accountId)), can_connect: isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount) };
  });

  api.post("/accounts/:accountId/hubspot/connect", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...IMPORT, admin: true });
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!isToken(token)) throw new InputError("Paste the access token of a HubSpot private app.");
    if (!box.configured) throw new HttpError(503, "unavailable", "HubSpot can't be connected yet: the server has no key to keep the token safe.");
    await limit(ctx);
    const hs = client(token);
    const portal = await ask(async () => {
      await hs.list("contacts", { limit: 1 });
      return hs.portalId();
    });
    const row = await withTx(pool, ctx.actor, async (db) => (await db.query(
      `INSERT INTO hubspot_connections (sub_account_id, agency_id, token_enc, portal_id, connected_by, connected_by_name) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (sub_account_id) DO UPDATE SET token_enc = EXCLUDED.token_enc, portal_id = EXCLUDED.portal_id, connected_by = EXCLUDED.connected_by,
         connected_by_name = EXCLUDED.connected_by_name, connected_at = now() RETURNING *`,
      [ctx.accountId, ctx.subAccount?.agency_id || null, box.seal(token), portal, ctx.uid, String(ctx.actor.name || "").slice(0, 120) || null],
    )).rows[0]);
    return connectionDoc(row);
  });

  api.delete("/accounts/:accountId/hubspot", async (req) => {
    const ctx = await guard(req, req.params.accountId, { ...IMPORT, admin: true });
    await pool.query("DELETE FROM hubspot_connections WHERE sub_account_id = $1", [ctx.accountId]);
    return { connected: false };
  });

  /** One kind of object: { count, properties, mapping, fields, sample }, or { missing_scope: true }. */
  async function overviewOf(hs, object) {
    try {
      const count = await hs.count(object);
      const properties = (await hs.properties(object)).filter((p) => !p.hidden).map(propertyView).sort((a, b) => a.label.localeCompare(b.label));
      const names = Object.keys(DEFAULT_MAPPING[object]).filter((n) => properties.some((p) => p.name === n));
      const page = await hs.list(object, { limit: SAMPLE, properties: names });
      const cell = (v) => (v === null || v === undefined ? "" : String(v).slice(0, 200));
      return {
        count, properties, fields: FIELDS[object], mapping: Object.fromEntries(names.map((n) => [n, DEFAULT_MAPPING[object][n]])),
        sample: page.results.map((r) => Object.fromEntries(names.map((n) => [n, cell(r.properties?.[n])]))),
      };
    } catch (err) {
      if (err instanceof HubspotError && err.kind === "scope") return { missing_scope: true };
      throw err;
    }
  }

  api.get("/accounts/:accountId/hubspot/overview", async (req) => {
    const ctx = await guard(req, req.params.accountId, IMPORT);
    const { row, hs } = await connected(ctx.accountId);
    await limit(ctx);
    return ask(async () => {
      const objects = {};
      for (const o of OBJECTS) objects[o] = await overviewOf(hs, o); // one at a time: HubSpot's search allows few calls a second
      const pipelines = objects.deals.missing_scope ? [] : await hs.pipelines();
      return {
        ...connectionDoc(row), objects,
        pipelines: pipelines.map((p) => ({
          id: String(p.id), label: String(p.label || ""), stages: (p.stages || []).map((s) => ({ id: String(s.id), label: String(s.label || ""), status: stageStatus(s) })),
        })),
      };
    });
  });

  /** The chosen pipeline and { "<HubSpot pipeline>:<stage>": { stage_id, status } } of the stages that are imported. */
  async function dealConfig(ctx, b, hsPipelines) {
    const pipeline = await deals.getPipeline(pool, ctx.accountId, String(b.pipeline_id || ""));
    if (!pipeline) throw new InputError("Choose the pipeline the deals go to.");
    const own = new Set((pipeline.stages || []).map((s) => s.id));
    const stages = {};
    for (const p of hsPipelines) {
      for (const s of p.stages || []) {
        const to = isObj(b.stages) ? b.stages[`${p.id}:${s.id}`] : null;
        if (!to) continue;
        if (!own.has(to)) throw new InputError("A stage in the mapping no longer exists. Reload the page.");
        stages[`${p.id}:${s.id}`] = { stage_id: to, status: stageStatus(s) };
      }
    }
    if (!Object.keys(stages).length) throw new InputError("Map at least one HubSpot stage to a stage of the pipeline.");
    return {
      pipeline_id: pipeline.id, stages,
      deal_params: { currency: currencyFor(ctx.subAccount), ...(seesOnlyAssigned(ctx) ? { restricted_uid: ctx.uid, restricted_name: ctx.actor.name || null } : {}) },
    };
  }

  api.post("/accounts/:accountId/hubspot/imports", async (req, reply) => {
    const b = isObj(req.body) ? req.body : {};
    const mode = b.mode === "create_update" ? "create_update" : "create";
    const ctx = await guard(req, req.params.accountId, mode === "create_update" ? IMPORT_UPDATE : IMPORT);
    const objects = OBJECTS.filter((o) => Array.isArray(b.objects) && b.objects.includes(o));
    if (objects.includes("deals")) {
      await guard(req, req.params.accountId, { module: "opportunities", action: "create" });
      if (mode === "create_update") await guard(req, req.params.accountId, { module: "opportunities", action: "edit" });
    }
    if (!objects.length) throw new InputError("Choose what to import.");
    const { row, hs } = await connected(ctx.accountId);
    await limit(ctx);

    const { rows: defs } = await pool.query("SELECT id, data FROM custom_field_defs WHERE sub_account_id = $1", [ctx.accountId]);
    const customFields = defs.map((d) => ({ ...d.data, id: d.id }));
    const hub = await ask(async () => {
      const out = { properties: {}, total: 0, pipelines: [] };
      for (const o of objects) {
        out.properties[o] = await hs.properties(o);
        out.total += await hs.count(o);
      }
      if (objects.includes("deals")) out.pipelines = await hs.pipelines();
      return out;
    });
    const fields = Object.fromEntries(objects.map((o) => [o, checkMapping(o, isObj(b.mapping) ? b.mapping[o] : null, hub.properties[o], customFields)]));
    const sub = await getSubAccountDoc(pool, ctx.accountId);
    const people = objects.includes("contacts");
    const smartList = people ? String(b.smart_list || "").trim().slice(0, 120) : "";
    const cfg = {
      objects, fields, mode, links: b.links === true && people, tags: cleanTags(b.tags).slice(0, 20), skip_workflows: b.skip_workflows !== false,
      ...(smartList ? { smart_list: smartList, list_key: `import_${smartList.toLowerCase().replace(/[^a-z0-9_-]/g, "_")}` } : {}),
      ...(people ? { opt_out: hub.properties.contacts.map((p) => p.name).filter(isOptOutProperty).slice(0, 14) } : {}),
      ...(objects.includes("deals") ? await dealConfig(ctx, b, hub.pipelines) : {}),
      allow_duplicates: sub?.deduplication_settings?.allow_duplicates === true,
      allow_duplicate_deals: sub?.opportunity_settings?.allow_duplicate_opportunities === true,
      can_edit: authorize(ctx, IMPORT_UPDATE).ok, can_edit_deals: authorize(ctx, { module: "opportunities", action: "edit" }).ok,
    };
    const job = await withTx(pool, { ...ctx.actor, source: "bulk" }, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`hubspot_import:${ctx.accountId}`]);
      const { rows: [running] } = await db.query("SELECT 1 FROM jobs WHERE sub_account_id = $1 AND type = 'hubspot_import' AND status = ANY ($2::text[]) LIMIT 1", [ctx.accountId, jobs.RUNNING]);
      if (running) throw new HttpError(409, "failed-precondition", "A HubSpot import is already running in this sub-account. Wait for it to finish, or cancel it in Bulk Actions.");
      const j = await jobs.createJob(db, {
        accountId: ctx.accountId, agencyId: ctx.subAccount?.agency_id, type: "hubspot_import", title: "Import from HubSpot", fileName: "HubSpot", items: null, totalExtra: hub.total,
        params: { op: "hubspot_import", mode, objects, tags: cfg.tags, smart_list: smartList || null, skip_workflows: cfg.skip_workflows },
        createdBy: { uid: ctx.uid, name: String(ctx.actor.name || "Team member").slice(0, 120), email: String(ctx.token?.email || "").slice(0, 200) },
        stats: { created: 0, updated: 0, duplicates: 0, warnings: 0 },
      });
      await db.query("INSERT INTO hubspot_imports (job_id, sub_account_id, portal_id, config, phase) VALUES ($1, $2, $3, $4, $5)", [j.id, ctx.accountId, row.portal_id, JSON.stringify(cfg), objects[0]]);
      return (await db.query("UPDATE jobs SET status = 'queued', updated_at = now() WHERE id = $1 RETURNING *", [j.id])).rows[0];
    });
    return reply.code(201).send({ actionId: job.id, total: job.total, status: job.status, job: jobs.jobDoc(job) });
  });
}
