/**
 * The auditLogs callable on PostgreSQL (functions/src/wave/audit.js): op list | actors | subaccounts | export | exports |
 * download, same access (sub-account scope: its admins, agency owner, platform admins; agency scope: the agency owner,
 * platform admins, "platform" for platform admins only). Exports are built in the request (at most MAX_ROWS rows,
 * CSV like audit/exports.js) into the files store (audit-exports/<scope>/<id>.csv) and downloaded through a 15-minute
 * signed link.
 */
import { withTx } from "../db/tx.js";
import * as tenancy from "../repo/tenancy.js";
import { writeBuffer, signPath } from "../files/store.js";
import { newId } from "../lib/ids.js";
import { model, auditQuery, auditExports, listEntries, eachEntry, listActors, writeAudit, requestInfo } from "./audit.js";
import { fail, activeCaller, requireSubAccountAdmin, requireAgencyOwner, isPlatformAdmin, actorOf, requireString } from "./people.js";

const FILE_DAYS = auditExports.FILE_DAYS;
const LINK_MINUTES = auditExports.LINK_MINUTES;

export function createAuditLogs({ pool, files = null, now = () => Date.now() }) {
  async function resolveScope(req, data) {
    if (data.scope !== "agency") {
      const accountId = requireString(data.accountId, "accountId");
      if (accountId.startsWith("agency_default")) throw fail("invalid-argument", "Choose a sub-account.");
      const c = await requireSubAccountAdmin(pool, req, accountId);
      return { scope: { field: "sub_account_id", value: accountId }, caller: c, agencyId: c.subAccount?.agency_id || null, subAccountId: accountId };
    }
    const c = await activeCaller(pool, req);
    const isPA = isPlatformAdmin(c.profile);
    let agencyId;
    if (data.agencyId === "platform") {
      if (!isPA) throw fail("permission-denied", "Platform admins only.");
      agencyId = "platform";
    } else if (isPA) {
      agencyId = String(data.agencyId || c.profile.agency_id || "").trim();
      if (!agencyId) throw fail("invalid-argument", "agencyId is required.");
    } else {
      agencyId = c.profile.agency_id;
      if (!agencyId) throw fail("failed-precondition", "Your account is not linked to an agency.");
      if (data.agencyId && data.agencyId !== agencyId) throw fail("permission-denied", "You do not have access to this agency.");
      await requireAgencyOwner(pool, req, agencyId, c);
    }
    const sub = data.filters && typeof data.filters.subAccountId === "string" ? data.filters.subAccountId.trim() : "";
    if (sub && agencyId !== "platform") {
      const s = await tenancy.getSubAccountDoc(pool, sub);
      if (!s || (s.agency_id || null) !== agencyId) throw fail("permission-denied", "That sub-account is not in this agency.");
      return { scope: { field: "sub_account_id", value: sub }, listScope: { field: "agency_id", value: agencyId }, caller: c, agencyId, subAccountId: sub };
    }
    return { scope: { field: "agency_id", value: agencyId }, caller: c, agencyId, subAccountId: null };
  }

  const exportView = (r) => {
    const exp = r.expires_at ? new Date(r.expires_at).toISOString() : null;
    const expired = exp ? Date.parse(exp) <= now() : false;
    return {
      id: r.id, status: expired && r.status === "ready" ? "expired" : r.status, row_count: r.row_count || 0, truncated: Boolean(r.truncated), error: r.error || null,
      file_name: r.file?.name || null, size_bytes: r.file?.size || null, filters: r.filters || {}, created_by: r.created_by || null,
      created_at: r.created_at ? new Date(r.created_at).toISOString() : null, completed_at: r.completed_at ? new Date(r.completed_at).toISOString() : null, expires_at: exp,
    };
  };

  async function buildExport(ctx, filters, timeZone, createdBy) {
    const id = newId();
    const listScope = ctx.listScope || ctx.scope;
    const t = now();
    const row = {
      id, scope_key: `${listScope.field}:${listScope.value}`, scope_field: ctx.scope.field, scope_value: ctx.scope.value, agency_id: ctx.agencyId, sub_account_id: ctx.subAccountId,
      filters, time_zone: typeof timeZone === "string" ? timeZone.slice(0, 64) : "Asia/Kolkata", created_by: createdBy,
    };
    await pool.query(
      `INSERT INTO audit_exports (id, scope_key, scope_field, scope_value, agency_id, sub_account_id, filters, time_zone, status, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'queued', $9, $10, $11)`,
      [id, row.scope_key, row.scope_field, row.scope_value, row.agency_id, row.sub_account_id, JSON.stringify(filters), row.time_zone, JSON.stringify(createdBy), new Date(t), new Date(t + FILE_DAYS * 86400000)],
    );
    try {
      if (!files?.dir || !files?.secret) throw new Error("files store not set up");
      const label = (m) => model.MODULE_LABEL[m] || m;
      const lines = [auditExports.CSV_HEADER.map(auditExports.csvCell).join(",")];
      const out = await eachEntry(pool, { scope: ctx.scope, filters, onPage: async (items) => { for (const e of items) lines.push(auditExports.csvRow(e, row.time_zone, label)); } });
      const body = Buffer.from(`﻿${lines.join("\r\n")}\r\n`, "utf8");
      const name = `audit-log-${new Date(t).toISOString().slice(0, 10)}-${id.slice(0, 6)}.csv`;
      const path = `audit-exports/${String(ctx.scope.value).replace(/[^A-Za-z0-9_-]/g, "_")}/${id}.csv`;
      await writeBuffer(files, path, body, { maxBytes: 200 * 1024 * 1024 });
      await pool.query("UPDATE audit_exports SET status = 'ready', row_count = $2, truncated = $3, file = $4, completed_at = now() WHERE id = $1", [id, out.rows, out.truncated, JSON.stringify({ path, name, size: body.length })]);
    } catch {
      await pool.query("UPDATE audit_exports SET status = 'failed', error = 'The export could not be built. Try a shorter date range or try again.', completed_at = now() WHERE id = $1", [id]);
    }
    return exportView((await pool.query("SELECT * FROM audit_exports WHERE id = $1", [id])).rows[0]);
  }

  async function auditLogs(req, data = {}) {
    const op = String(data.op || "list");
    const ctx = await resolveScope(req, data);
    let filters;
    try { filters = auditQuery.normalizeFilters(data.filters || {}); } catch (err) { throw fail("invalid-argument", err.message); }
    const c = ctx.caller;
    const audit = (action, summary, extra = {}) => withTx(pool, actorOf(c), (db) => writeAudit(db, {
      agencyId: ctx.agencyId, subAccountId: ctx.subAccountId, actor: c, action, targetType: "audit_export", summary, request: requestInfo(req), ...extra,
    }));
    switch (op) {
      case "list": {
        const out = await listEntries(pool, { scope: ctx.scope, filters, pageSize: data.pageSize, cursor: typeof data.cursor === "string" ? data.cursor : null });
        return { items: out.items, nextCursor: out.nextCursor };
      }
      case "actors": return { actors: await listActors(pool, ctx) };
      case "subaccounts": {
        if (ctx.scope.field !== "agency_id" || ctx.agencyId === "platform") return { subAccounts: [] };
        const { rows } = await pool.query("SELECT id, coalesce(nullif(name, ''), data->>'business_name', id) AS name FROM sub_accounts WHERE agency_id = $1 ORDER BY lower(name) LIMIT 1000", [ctx.agencyId]);
        return { subAccounts: rows };
      }
      case "export": {
        const createdBy = { uid: c.uid, name: model.nameOfProfile(c.profile || {}, c.email), email: c.profile?.email || c.email || null };
        const job = await buildExport(ctx, filters, data.timeZone, createdBy);
        await audit("audit_log.exported", `Exported the audit log to CSV${filters.from ? ` (${filters.from.slice(0, 10)} to ${(filters.to || "").slice(0, 10) || "now"})` : ""}`, { documentId: job.id, documentName: "Audit log export", metadata: { filters } });
        return { export: job };
      }
      case "exports": {
        const s = ctx.listScope || ctx.scope;
        const { rows } = await pool.query("SELECT * FROM audit_exports WHERE scope_key = $1 ORDER BY created_at DESC LIMIT 25", [`${s.field}:${s.value}`]);
        return { exports: rows.map(exportView) };
      }
      case "download": {
        const s = ctx.listScope || ctx.scope;
        const { rows } = await pool.query("SELECT * FROM audit_exports WHERE id = $1 AND scope_key = $2", [String(data.exportId || ""), `${s.field}:${s.value}`]);
        if (!rows[0]) throw fail("not-found", "Export not found.");
        const v = exportView(rows[0]);
        if (v.status === "expired") throw fail("failed-precondition", "This export has expired. Export again.");
        if (rows[0].status !== "ready" || !rows[0].file?.path) throw fail("failed-precondition", "This export is not ready yet.");
        const ttlS = Math.max(60, Math.min(LINK_MINUTES * 60, Math.floor((Date.parse(v.expires_at) - now()) / 1000)));
        const { url, exp } = signPath(files, rows[0].file.path, { ttlS, now: now() });
        await audit("audit_log.export_downloaded", `Downloaded audit log export ${v.file_name} (${v.row_count} rows)`, { documentId: v.id, documentName: v.file_name });
        return { url, expires_at: new Date(exp * 1000).toISOString(), file_name: v.file_name, size_bytes: v.size_bytes };
      }
      default: throw fail("invalid-argument", `Unknown op "${op}".`);
    }
  }

  return { auditLogs, resolveScope };
}
