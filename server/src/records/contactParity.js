/**
 * Contact list / contact page features added for HighLevel parity (docs/vps/PARITY_CONTACTS.md).
 *
 *   GET  /accounts/:a/contacts/:id/neighbours     { prevId, nextId, position, total }   "Contact Details 12/4475 < >":
 *        the contact's place in the list it was opened from (same filters / sort query as GET .../contacts), with
 *        keyset reads only (no OFFSET), so it works on page 4,000 of a 170k list too.                      contacts view
 *   POST /accounts/:a/contacts/:id/verify-email   { verification, contact }   checks the contact's email now and
 *        keeps the result (extra.email_verification); refused when the contact is excluded from verification.   edit
 *   GET  /accounts/:a/contacts/:id/audit-logs     { items, nextCursor }        the contact's audit log entries (who
 *        created / changed / deleted it, from the audit_entries the outbox writes). Sub-account admins, as the
 *        sub-account Audit Logs screen.
 *   GET  /accounts/:a/contacts/ids                { ids, total, truncated }   "Select all N" of a list (its filters).
 *   GET  /accounts/:a/assignees                   { users: [{ id, name, email }] }   owner / followers pickers.
 *   GET  /accounts/:a/jobs/:jobId/export.csv      the CSV a finished "Export" job built (text/csv, streamed).
 *        Contacts view + the export permission; only contacts_export jobs of this sub-account.
 */
import { Readable } from "node:stream";
import { isId } from "../lib/ids.js";
import { isAdminOf } from "../auth/permissions.js";
import { contactDoc } from "../lib/contactModel.js";
import { whereFor, SORT_KEYS } from "../repo/contacts.js";
import { resolveFilters } from "../repo/contactQuery.js";
import { listEntries } from "../admin/audit.js";
import { verifyEmailAddress, saveEmailVerification } from "../jobs/contactParityHandlers.js";
import { withTx } from "../db/tx.js";

const MAX_IDS = 200000;

/** Sort key -> SQL expression (the same as repo/contacts.js SORTS). */
const SORT_SQL = {
  created_date: "c.created_at",
  updated_at: "c.updated_at",
  last_activity_at: "coalesce(c.last_activity_at, '1970-01-01 00:00:00+00'::timestamptz)",
  first_name: "lower(coalesce(c.first_name, ''))",
  last_name: "lower(coalesce(c.last_name, ''))",
  email: "lower(coalesce(c.email, ''))",
  company: "lower(coalesce(c.company_name, ''))",
};

export function contactParityRoutes(api, { pool, guard, HttpError, filtersFromQuery }) {
  const fail = (status, code, message) => { throw new HttpError(status, code, message); };
  const contactId = (req) => {
    const id = String(req.params.id || "");
    if (!isId(id)) fail(404, "not-found", "Contact not found.");
    return id;
  };

  api.get("/accounts/:accountId/contacts/:id/neighbours", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const id = contactId(req);
    const q = req.query || {};
    const sort = SORT_KEYS.includes(q.sort) && SORT_SQL[q.sort] ? q.sort : "created_date";
    const dir = q.direction === "asc" ? "asc" : "desc";
    const expr = SORT_SQL[sort];
    const filters = await resolveFilters(pool, ctx.accountId, filtersFromQuery(q), { listId: q.list_id || null, tz: q.tz });
    const only = ctx.onlyAssignedUid;
    const me = (await pool.query(`SELECT c.id FROM contacts c WHERE c.sub_account_id = $1 AND c.id = $2 AND c.deleted_at IS NULL${only ? " AND c.assigned_to = $3" : ""}`,
      only ? [ctx.accountId, id, only] : [ctx.accountId, id])).rows[0];
    if (!me) fail(404, "not-found", "Contact not found.");
    // "before" in list order: a greater value when the list is newest first (desc), a smaller one when ascending.
    const side = async (before) => {
      const { sql, p } = whereFor(ctx.accountId, filters, undefined, { onlyAssignedUid: only });
      const op = (dir === "desc") === before ? ">" : "<";
      const ord = (dir === "desc") === before ? "ASC" : "DESC";
      // The contact's own sort value is read in SQL (a JS Date would lose the microseconds of a timestamp).
      const vals = [...p.values, ctx.accountId, me.id];
      const acc = `$${vals.length - 1}`;
      const own = `$${vals.length}`;
      const cond = `(${expr}, c.id) ${op} ((SELECT ${expr} FROM contacts c WHERE c.sub_account_id = ${acc} AND c.id = ${own}), ${own})`;
      const next = (await pool.query(`SELECT c.id FROM contacts c WHERE ${sql} AND ${cond} ORDER BY ${expr} ${ord}, c.id ${ord} LIMIT 1`, vals)).rows[0]?.id || null;
      return { next, sql, cond, vals };
    };
    const [before, after] = await Promise.all([side(true), side(false)]);
    const [{ n: ahead }] = (await pool.query(`SELECT count(*)::int AS n FROM contacts c WHERE ${before.sql} AND ${before.cond}`, before.vals)).rows;
    const { sql, p } = whereFor(ctx.accountId, filters, undefined, { onlyAssignedUid: only });
    const [{ n: total }] = (await pool.query(`SELECT count(*)::int AS n FROM contacts c WHERE ${sql}`, p.values)).rows;
    // The contact may not match the list's filters any more (edited since): then it has no place in it.
    const inList = (await pool.query(`SELECT 1 FROM contacts c WHERE ${sql} AND c.id = $${p.values.length + 1}`, [...p.values, id])).rows.length > 0;
    return { prevId: before.next, nextId: after.next, position: inList ? ahead + 1 : null, total };
  });

  // "Select all N": the ids of the whole list (same filters as GET .../contacts), at most MAX_IDS.
  api.get("/accounts/:accountId/contacts/ids", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const q = req.query || {};
    const { sql, p } = whereFor(ctx.accountId, await resolveFilters(pool, ctx.accountId, filtersFromQuery(q), { listId: q.list_id || null, tz: q.tz }), undefined, { onlyAssignedUid: ctx.onlyAssignedUid });
    const { rows } = await pool.query(`SELECT c.id FROM contacts c WHERE ${sql} ORDER BY c.created_at DESC, c.id DESC LIMIT ${MAX_IDS + 1}`, p.values);
    return { ids: rows.slice(0, MAX_IDS).map((r) => r.id), total: rows.length, truncated: rows.length > MAX_IDS };
  });

  // Owner / followers pickers: the active team members with access to this sub-account (any team member may read it).
  api.get("/accounts/:accountId/assignees", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const { rows } = await pool.query(
      `SELECT u.id, u.email::text AS email, u.display_name, u.full_name, u.first_name, u.last_name FROM users u
        WHERE coalesce(u.status, 'active') = 'active'
          AND (EXISTS (SELECT 1 FROM user_subaccount_access a WHERE a.user_id = u.id AND a.sub_account_id = $1 AND coalesce(a.status, '') <> 'suspended')
               OR $1 = ANY (u.assigned_subaccounts)
               OR ($2::text IS NOT NULL AND u.agency_id = $2 AND u.role IN ('agency_owner', 'agency_admin')))
        ORDER BY lower(coalesce(u.full_name, u.display_name, u.email::text, u.id)) LIMIT 500`,
      [ctx.accountId, ctx.subAccount?.agency_id || null],
    );
    const nameOf = (u) => u.full_name || u.display_name || [u.first_name, u.last_name].filter(Boolean).join(" ") || u.email || "Team member";
    return { users: rows.map((u) => ({ id: u.id, name: nameOf(u), email: u.email || null })) };
  });

  api.post("/accounts/:accountId/contacts/:id/verify-email", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "edit" });
    const id = contactId(req);
    const only = ctx.onlyAssignedUid;
    const row = (await pool.query(`SELECT * FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL${only ? " AND assigned_to = $3" : ""}`, only ? [ctx.accountId, id, only] : [ctx.accountId, id])).rows[0];
    if (!row) fail(404, "not-found", "Contact not found.");
    if (row.extra?.email_verification_excluded === true) fail(400, "failed-precondition", "This contact is excluded from email verification. Turn that off first.");
    if (!row.email) fail(400, "failed-precondition", "This contact has no email address.");
    const result = await verifyEmailAddress(row.email);
    const saved = await withTx(pool, { ...ctx.actor, source: "email_verification" }, (tx) => saveEmailVerification(tx, ctx.accountId, row, result, ctx.uid));
    return { verification: saved.extra.email_verification, contact: contactDoc(saved) };
  });

  api.get("/accounts/:accountId/contacts/:id/audit-logs", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    if (!isAdminOf(ctx.profile, ctx.uid, ctx.accountId, ctx.subAccount)) fail(403, "permission-denied", "Only sub-account admins can see audit logs.");
    const id = contactId(req);
    return listEntries(pool, {
      scope: { field: "sub_account_id", value: ctx.accountId }, filters: { documentId: id },
      pageSize: Math.max(1, Math.min(Number(req.query?.limit) || 25, 100)), cursor: typeof req.query?.cursor === "string" ? req.query.cursor : null,
    });
  });

  api.get("/accounts/:accountId/jobs/:jobId/export.csv", async (req, reply) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view", boxes: [["contacts", "export_contacts", "export contacts"]] });
    const job = (await pool.query("SELECT id, type, status, params, created_by_uid FROM jobs WHERE sub_account_id = $1 AND id = $2", [ctx.accountId, String(req.params.jobId || "")])).rows[0];
    if (!job || job.type !== "contacts_export") fail(404, "not-found", "Export not found.");
    if (!["completed", "completed_with_errors"].includes(job.status)) fail(409, "failed-precondition", "The export is not finished yet.");
    // Under "only assigned data" a person downloads only their own exports (built from their own contacts).
    if (ctx.onlyAssignedUid && job.created_by_uid !== ctx.uid) fail(404, "not-found", "Export not found.");
    const has = (await pool.query("SELECT 1 FROM job_export_parts WHERE job_id = $1 LIMIT 1", [job.id])).rows.length > 0;
    if (!has) fail(410, "not-found", "This export has expired. Export the contacts again.");
    const name = String(job.params?.file_name || "contacts.csv").replace(/[^A-Za-z0-9._-]/g, "_");
    async function* parts() {
      yield "﻿";
      let after = -1;
      for (;;) {
        const { rows } = await pool.query("SELECT seq, body FROM job_export_parts WHERE job_id = $1 AND seq > $2 ORDER BY seq LIMIT 20", [job.id, after]);
        if (!rows.length) return;
        for (const r of rows) yield `${r.seq === 0 ? "" : "\r\n"}${r.body}`;
        after = rows[rows.length - 1].seq;
      }
    }
    reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${name}"`).header("cache-control", "no-store");
    return reply.send(Readable.from(parts()));
  });
}
