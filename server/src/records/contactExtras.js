/**
 * The contact page's Payments tab on the VPS (functions/src/wave/crm.js crmListContactPayments, crmModel
 * runListContactPayments): the contact's invoices and the payments made for them / by them.
 *
 *   GET  /accounts/:a/contacts/:id/payments     { invoices, transactions, subscriptions } sub-account admins
 *   GET  /accounts/:a/activity-feed             { activities }                  ?types=a,b&limit= the newest activities of
 *        the sub-account (any type: messages, calls, notes, ...; accountStats.latestActivities)            read access
 *   POST /accounts/:a/contacts/by-keys          { contacts }                    { emails, phones } exact matches
 *        (contactsData.findContactsByKeys: duplicate checks, inbox / import matching)                     contacts view
 *
 * An invoice / payment belongs to the contact when it names the contact, or names no contact but the contact's
 * e-mail; a payment of one of those invoices belongs too.
 */
import { isId } from "../lib/ids.js";
import { isAdminOf } from "../auth/permissions.js";
import { activityDoc } from "../conversations/model.js";
import { contactDoc } from "../lib/contactModel.js";

const iso = (v) => (v instanceof Date ? v.toISOString() : v ?? null);
const up = (v) => String(v || "").toUpperCase() || null;

export function contactExtraRoutes(api, { pool, guard, HttpError }) {
  api.get("/accounts/:accountId/contacts/:id/payments", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    if (!isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) throw new HttpError(403, "permission-denied", "Only sub-account admins can see billing for a contact.");
    const id = String(req.params.id || "");
    if (!isId(id)) throw new HttpError(404, "not-found", "Contact not found.");
    const c = (await pool.query("SELECT id, email FROM contacts WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, id])).rows[0];
    if (!c) throw new HttpError(404, "not-found", "Contact not found.");
    const email = String(c.email || "").trim().toLowerCase();
    const mine = `(contact_id = $2 OR (contact_id IS NULL AND $3 <> '' AND lower(trim(coalesce(doc->>'customer_email', ''))) = $3))`;
    const inv = (await pool.query(`SELECT * FROM pay_invoices WHERE sub_account_id = $1 AND ${mine} ORDER BY created_at DESC LIMIT 500`, [ctx.accountId, id, email])).rows;
    const invIds = inv.map((r) => r.id);
    const tx = (await pool.query(
      `SELECT * FROM pay_transactions WHERE sub_account_id = $1 AND (${mine} OR (doc->>'source' = 'invoice' AND doc->>'source_id' = ANY($4::text[]))) ORDER BY created_at DESC LIMIT 500`,
      [ctx.accountId, id, email, invIds],
    )).rows;
    const invoices = inv.map((r) => {
      const d = r.doc || {};
      return {
        id: r.id, number: r.number || d.number || null, title: d.title || "Invoice", status: r.status || "draft", total_cents: Number(r.total_cents ?? d.total_cents) || 0,
        currency: up(d.currency), due_date: r.due_date || d.due_date || null, created_at: d.created_at || iso(r.created_at), paid_at: d.paid_at || null,
        public_token: r.status && r.status !== "draft" ? r.public_token || d.public_token || null : null,
      };
    });
    const transactions = tx.map((r) => {
      const d = r.doc || {};
      return {
        id: r.id, description: d.description || "Payment", status: r.status || "succeeded", amount_cents: Number(r.amount_cents ?? d.amount_cents) || 0, currency: up(d.currency),
        method: d.method || null, source: d.source || null, source_id: d.source_id || null, created_at: d.created_at || iso(r.created_at),
      };
    });
    // subscriptions of this contact (Conversations right rail, Payments panel); by contact id or, like the rest, e-mail
    const subs = (await pool.query(`SELECT * FROM pay_subscriptions WHERE sub_account_id = $1 AND ${mine} ORDER BY created_at DESC LIMIT 200`, [ctx.accountId, id, email]).catch(() => ({ rows: [] }))).rows;
    const subscriptions = subs.map((r) => {
      const d = r.doc || {};
      return {
        id: r.id, name: d.product_name || d.name || "Subscription", status: r.status || d.status || "active", price_cents: Number(d.price_cents) || 0, currency: up(d.currency),
        interval: d.interval || null, interval_count: Number(d.interval_count) || 1, next_billing_at: d.next_billing_at || iso(r.next_billing_at), created_at: d.created_at || iso(r.created_at),
      };
    });
    return { invoices, transactions, subscriptions };
  });

  api.get("/accounts/:accountId/activity-feed", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const types = String(req.query?.types || "").split(",").map((t) => t.trim()).filter((t) => /^[a-z_]{1,40}$/.test(t)).slice(0, 50);
    const limit = Math.max(1, Math.min(Number(req.query?.limit) || 500, 2000));
    const { rows } = await pool.query(
      `SELECT * FROM activities WHERE sub_account_id = $1 ${types.length ? "AND type = ANY($3::text[])" : ""} ORDER BY created_at DESC, id DESC LIMIT $2`,
      types.length ? [ctx.accountId, limit, types] : [ctx.accountId, limit],
    );
    return { activities: rows.map(activityDoc) };
  });

  api.post("/accounts/:accountId/contacts/by-keys", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const list = (v) => (Array.isArray(v) ? v.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 500) : []);
    const emails = [...new Set(list(req.body?.emails).map((e) => e.toLowerCase()))];
    const tails = [...new Set(list(req.body?.phones).map((p) => p.replace(/\D/g, "").slice(-10)).filter((d) => d.length >= 6))];
    if (!emails.length && !tails.length) return { contacts: [] };
    const { rows } = await pool.query(
      `SELECT * FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL AND (email_key = ANY($2::text[]) OR phone_tail = ANY($3::text[])) LIMIT 2000`,
      [ctx.accountId, emails, tails],
    );
    return { contacts: rows.map(contactDoc) };
  });
}
