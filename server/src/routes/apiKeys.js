/**
 * API keys for the public REST API (Settings > API Keys; Firebase: billing callable api_keys_list / _create / _revoke,
 * functions/src/billing/service.js). Registered inside the authenticated /v1 scope. Agency owners of the agency (and
 * platform admins) only. A key is `nnt_live_` + 48 hex characters, returned once; only its sha256 is stored.
 *
 *   GET  /v1/agencies/:agencyId/api-keys                 { keys: [{ id, name, prefix, last4, permissions, sub_account_id, created_at, last_used_at }] }
 *   POST /v1/agencies/:agencyId/api-keys                 { name?, permissions?, sub_account_id? } -> 201 { key: { ..., key } }
 *   POST /v1/agencies/:agencyId/api-keys/:keyId/revoke   { ok, id }
 */
import { createHash, randomBytes } from "node:crypto";
import { isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { withTx } from "../db/tx.js";
import { InputError } from "../lib/contactModel.js";
import { isId, newId } from "../lib/ids.js";

export const hashKey = (token) => createHash("sha256").update(String(token)).digest("hex");
export const newApiToken = () => `nnt_live_${randomBytes(24).toString("hex")}`;
const PERMISSION_RE = /^(\*|(contacts|opportunities|appointments)\.(\*|read|write))$/;

const keyDoc = (r) => ({
  id: r.id, agency_id: r.agency_id, name: r.name, prefix: r.prefix, last4: r.last4, permissions: r.permissions, sub_account_id: r.sub_account_id,
  created_at: r.created_at.toISOString(), last_used_at: r.last_used_at ? r.last_used_at.toISOString() : null,
});

export function apiKeyRoutes(api, { pool, identity, HttpError }) {
  async function ownerCtx(req) {
    const agencyId = req.params.agencyId;
    if (!isId(agencyId)) throw new HttpError(400, "invalid-argument", "agencyId is required.");
    const { profile } = await identity.loadAccess(req.uid, "-");
    if (!profile || profile.status !== "active") throw new HttpError(403, "permission-denied", "Your account has not been approved yet.");
    if (!isPlatformAdmin(profile) && !(isAgencyOwner(profile) && profile.agency_id === agencyId)) throw new HttpError(403, "permission-denied", "Only the agency owner can manage API keys.");
    const { rows } = await pool.query("SELECT id, status FROM agencies WHERE id = $1", [agencyId]);
    if (!rows[0]) throw new HttpError(404, "not-found", "Agency not found.");
    return { agencyId, actor: { type: "user", id: req.uid, name: profile.full_name || profile.display_name || req.token?.email || null, source: "web" } };
  }

  api.get("/agencies/:agencyId/api-keys", async (req) => {
    const { agencyId } = await ownerCtx(req);
    const { rows } = await pool.query("SELECT * FROM api_keys WHERE agency_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 100", [agencyId]);
    return { keys: rows.map(keyDoc) };
  });

  api.post("/agencies/:agencyId/api-keys", async (req, reply) => {
    const ctx = await ownerCtx(req);
    const b = req.body || {};
    const name = String(b.name || "").trim().slice(0, 100) || "Default API Key";
    const permissions = b.permissions === undefined ? ["*"] : Array.isArray(b.permissions) ? [...new Set(b.permissions.map(String))] : null;
    if (!permissions || !permissions.length || permissions.length > 10 || !permissions.every((p) => PERMISSION_RE.test(p))) throw new InputError('permissions must be a list like ["*"] or ["contacts.read", "opportunities.write"].');
    let subId = null;
    if (b.sub_account_id) {
      if (!isId(b.sub_account_id)) throw new InputError("sub_account_id is invalid.");
      const { rows } = await pool.query("SELECT id FROM sub_accounts WHERE id = $1 AND agency_id = $2", [b.sub_account_id, ctx.agencyId]);
      if (!rows[0]) throw new InputError("That sub-account is not in this agency.");
      subId = b.sub_account_id;
    }
    const token = newApiToken();
    const row = await withTx(pool, ctx.actor, async (db) => (await db.query(
      `INSERT INTO api_keys (id, agency_id, sub_account_id, name, prefix, last4, key_hash, permissions, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [newId(), ctx.agencyId, subId, name, token.slice(0, 12), token.slice(-4), hashKey(token), permissions, req.uid],
    )).rows[0]);
    return reply.code(201).send({ key: { ...keyDoc(row), key: token } });
  });

  api.post("/agencies/:agencyId/api-keys/:keyId/revoke", async (req) => {
    const ctx = await ownerCtx(req);
    if (!isId(req.params.keyId)) throw new HttpError(404, "not-found", "API key not found.");
    const { rowCount } = await pool.query("UPDATE api_keys SET revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, $3) WHERE id = $1 AND agency_id = $2", [req.params.keyId, ctx.agencyId, req.uid]);
    if (!rowCount) throw new HttpError(404, "not-found", "API key not found.");
    return { ok: true, id: req.params.keyId };
  });
}
