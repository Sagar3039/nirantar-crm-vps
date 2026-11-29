/**
 * Trigger links on the VPS (functions/src/tracking.js trackLink + src/components/conversations/TriggerLinksView.jsx).
 *   GET    /accounts/:a/trigger-links                 the sub-account's links
 *   POST   /accounts/:a/trigger-links { name, target_url }   (edit) -> 12-hex key
 *   PATCH  /accounts/:a/trigger-links/:id { name?, target_url? }, DELETE /accounts/:a/trigger-links/:id
 * Public (the {{trigger_link.<key>}} URL, PUBLIC_API_URL + /v1/hooks/links/<key>?c=<contact id>):
 *   GET|HEAD /v1/hooks/links/:key  -> 302 to the target; a real click (not a scanner / HEAD) adds a trigger_link_clicks
 *   row (its outbox row starts "Trigger link clicked" workflows), bumps the counters and notes it on the contact.
 */
import { randomBytes } from "node:crypto";
import { withTx } from "../db/tx.js";
import { newId } from "../lib/ids.js";
import * as repo from "./repo.js";

export const SCANNER_UA = /bot|crawl|spider|scan|preview|barracuda|proofpoint|mimecast|safelinks|office|facebookexternalhit|slackbot|whatsapp|telegram|curl|wget|python-requests|headless|monitor|check_http/i;
const SYSTEM = { type: "system", id: "trigger_links", name: "Trigger link", source: "webhook" };
export const newTriggerLinkKey = () => randomBytes(6).toString("hex");
const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const isHttpUrl = (v) => { try { const u = new URL(String(v)); return u.protocol === "http:" || u.protocol === "https:"; } catch { return false; } };

export function triggerLinkDoc(r) {
  return { ...(r.data || {}), id: r.id, sub_account_id: r.sub_account_id, key: r.key, name: r.name, target_url: r.target_url, click_count: r.click_count, unique_click_count: r.unique_click_count, last_clicked_at: iso(r.last_clicked_at), created_date: iso(r.created_at), updated_date: iso(r.updated_at) };
}

/** The importer: TriggerLink/{id} as exported. */
export async function upsertTriggerLinkDoc(db, id, d) {
  await db.query(
    `INSERT INTO trigger_links (id, sub_account_id, agency_id, key, name, target_url, click_count, unique_click_count, last_clicked_at, created_at, updated_at)
     VALUES ($1, $2, $3, lower($4), $5, $6, $7, $8, $9, coalesce($10::timestamptz, now()), now())
     ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, target_url = EXCLUDED.target_url, click_count = greatest(trigger_links.click_count, EXCLUDED.click_count),
       unique_click_count = greatest(trigger_links.unique_click_count, EXCLUDED.unique_click_count), last_clicked_at = coalesce(EXCLUDED.last_clicked_at, trigger_links.last_clicked_at), updated_at = now()`,
    [id, d.sub_account_id, d.agency_id || null, String(d.key || ""), d.name || "", d.target_url || "", Number(d.click_count) || 0, Number(d.unique_click_count) || 0, d.last_clicked_at || null, d.created_date || d.created_at || null],
  );
}

export function triggerLinkRoutes(api, { pool, HttpError, guard }) {
  const VIEW = { module: "conversations", action: "view" };
  const EDIT = { module: "conversations", action: "edit" };
  const clean = (b, partial) => {
    const out = {};
    if (!partial || b.name !== undefined) {
      out.name = String(b.name || "").trim().slice(0, 200);
      if (!out.name) throw new HttpError(400, "invalid-argument", "Give the link a name.");
    }
    if (!partial || b.target_url !== undefined) {
      out.target_url = String(b.target_url || "").trim().slice(0, 2000);
      if (!isHttpUrl(out.target_url)) throw new HttpError(400, "invalid-argument", "The link must start with http:// or https://.");
    }
    return out;
  };

  api.get("/accounts/:accountId/trigger-links", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query("SELECT * FROM trigger_links WHERE sub_account_id = $1 ORDER BY created_at DESC LIMIT 1000", [ctx.accountId]);
    return { links: rows.map(triggerLinkDoc) };
  });
  api.get("/accounts/:accountId/trigger-links/clicks", async (req) => {
    const ctx = await guard(req, req.params.accountId, VIEW);
    const { rows } = await pool.query("SELECT * FROM trigger_link_clicks WHERE sub_account_id = $1 ORDER BY clicked_at DESC LIMIT 1000", [ctx.accountId]);
    return { clicks: rows.map((r) => ({ id: r.id, link_id: r.link_id, link_key: r.link_key, link_name: r.link_name, sub_account_id: r.sub_account_id, contact_id: r.contact_id, contact_name: r.contact_name, unique: r.unique, clicked_at: iso(r.clicked_at) })) };
  });
  api.post("/accounts/:accountId/trigger-links", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const f = clean(req.body || {}, false);
    const row = await withTx(pool, ctx.actor, async (db) => (await db.query(
      "INSERT INTO trigger_links (id, sub_account_id, agency_id, key, name, target_url) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *",
      [newId(), ctx.accountId, ctx.subAccount?.agency_id || null, newTriggerLinkKey(), f.name, f.target_url],
    )).rows[0]);
    return reply.code(201).send({ link: triggerLinkDoc(row) });
  });
  api.patch("/accounts/:accountId/trigger-links/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, EDIT);
    const f = clean(req.body || {}, true);
    const sets = Object.keys(f).map((k, i) => `${k} = $${i + 3}`);
    if (!sets.length) throw new HttpError(400, "invalid-argument", "Nothing to change.");
    const { rows } = await withTx(pool, ctx.actor, (db) => db.query(`UPDATE trigger_links SET ${sets.join(", ")}, updated_at = now() WHERE sub_account_id = $1 AND id = $2 RETURNING *`, [ctx.accountId, req.params.id, ...Object.values(f)]));
    if (!rows[0]) throw new HttpError(404, "not-found", "Trigger link not found.");
    return { link: triggerLinkDoc(rows[0]) };
  });
  api.delete("/accounts/:accountId/trigger-links/:id", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "conversations", action: "delete" });
    const { rowCount } = await withTx(pool, ctx.actor, (db) => db.query("DELETE FROM trigger_links WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, req.params.id]));
    if (!rowCount) throw new HttpError(404, "not-found", "Trigger link not found.");
    return { ok: true };
  });
}

const page = (title, text) => `<!doctype html><meta charset="utf-8"><title>${title}</title><p style="font-family:sans-serif;margin:3em auto;max-width:30em">${text}</p>`;

export function triggerLinkPublicRoutes(app, { pool, log = () => {} }) {
  const handler = async (req, reply) => {
    const key = String(req.params.key || "").toLowerCase().slice(0, 64);
    try {
      const link = (await pool.query("SELECT * FROM trigger_links WHERE lower(key) = $1 LIMIT 1", [key])).rows[0];
      if (!link || !isHttpUrl(link.target_url)) return reply.code(404).type("text/html").send(page("Link not found", "This link doesn't exist or was removed."));
      const scanner = req.method === "HEAD" || SCANNER_UA.test(String(req.headers["user-agent"] || ""));
      if (!scanner) {
        const c = String(req.query?.c || "").slice(0, 128);
        await withTx(pool, SYSTEM, async (db) => {
          const contact = c ? (await db.query("SELECT id, first_name, last_name, phone, email FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL", [link.sub_account_id, c])).rows[0] : null;
          const contactId = contact?.id || null;
          const name = contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email || contact.phone || "" : null;
          const unique = !(await db.query("SELECT 1 FROM trigger_link_clicks WHERE link_id = $1 AND contact_id IS NOT DISTINCT FROM $2 LIMIT 1", [link.id, contactId])).rows[0];
          await db.query("INSERT INTO trigger_link_clicks (id, link_id, link_key, link_name, sub_account_id, contact_id, contact_name, \"unique\") VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
            [newId(), link.id, link.key, link.name, link.sub_account_id, contactId, name, unique]);
          await db.query("UPDATE trigger_links SET click_count = click_count + 1, unique_click_count = unique_click_count + $2, last_clicked_at = now() WHERE id = $1", [link.id, unique ? 1 : 0]);
          if (contactId) {
            await repo.insertActivity(db, {
              id: newId(), sub_account_id: link.sub_account_id, agency_id: link.agency_id || null, contact_id: contactId, type: "note", direction: "internal", status: "completed",
              title: "Clicked trigger link", body: `Clicked “${link.name || link.key}”`,
              data: { contact_name: name, owner_email: "", owner_name: "Trigger link", visibility: "internal" },
            });
          }
        });
      }
      return reply.code(302).header("cache-control", "no-store").header("location", link.target_url).send();
    } catch (err) {
      log(`[trigger-links] ${key}: ${err.message}`);
      return reply.code(500).type("text/html").send(page("Something went wrong", "Please try the link again in a moment."));
    }
  };
  app.get("/v1/hooks/links/:key", handler);
}
