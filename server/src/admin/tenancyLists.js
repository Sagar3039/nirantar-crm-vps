/**
 * Tenancy lists the agency and platform pages read (they read Firestore collections before; the same read rules as
 * firestore.rules, applied here). Inside the authenticated /v1 scope.
 *
 *   GET /v1/tenancy/sub-accounts?agency_id=&ids=a,b&limit=     { subAccounts: [SubAccount docs] }
 *        platform admin: every sub-account (or one agency's); agency owner: their agency's (+ any they may read);
 *        everyone else: the ones they may read (assigned, owned, owner e-mail)
 *   GET /v1/tenancy/agencies?ids=a,b                           { agencies: [Agency docs] }   platform admin: all; else own
 *   GET /v1/tenancy/users?agency_id=                           { users: [light profiles] }    platform admin: all / one
 *        agency; agency owner: their agency. Fields: id, email, display_name, full_name, first_name, last_name, role,
 *        status, agency_id, assigned_subaccounts, created_at, updated_at, photo_url, phone_number.
 */
import * as tenancy from "../repo/tenancy.js";
import { canReadSubAccount, isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { isId } from "../lib/ids.js";
import { fail } from "./people.js";

const MAX = 5000;
const idsOf = (raw) => String(raw || "").split(",").map((s) => s.trim()).filter((s) => isId(s)).slice(0, 500);
const verifiedEmail = (token) => (token?.email_verified === true && typeof token.email === "string" ? token.email.trim().toLowerCase() : null);

async function me(pool, req) {
  const profile = await tenancy.getUserDoc(pool, req.uid);
  if (!profile || profile.status !== "active") throw fail("permission-denied", "Your account is not active.");
  if (req.token?.chat_session || String(req.uid || "").startsWith("chat_")) throw fail("permission-denied", "This sign-in is for website chat only.");
  return profile;
}

export async function listSubAccountDocs(pool, req, { agencyId = null, ids = [], limit = MAX } = {}) {
  const profile = await me(pool, req);
  const lim = Math.min(Math.max(Number(limit) || MAX, 1), MAX);
  const where = [];
  const params = [];
  if (isPlatformAdmin(profile)) {
    if (agencyId) { params.push(agencyId); where.push(`agency_id = $${params.length}`); }
    if (ids.length) { params.push(ids); where.push(`id = ANY($${params.length}::text[])`); }
  } else {
    const assigned = Array.isArray(profile.assigned_subaccounts) ? profile.assigned_subaccounts : [];
    const scoped = Object.keys(profile.subaccount_access || {});
    const ors = [];
    if (isAgencyOwner(profile) && profile.agency_id) { params.push(profile.agency_id); ors.push(`agency_id = $${params.length}`); }
    params.push([...new Set([...assigned, ...scoped])]); ors.push(`id = ANY($${params.length}::text[])`);
    params.push(req.uid); ors.push(`owner_uid = $${params.length}`);
    const email = verifiedEmail(req.token);
    if (email) { params.push(email); ors.push(`owner_email = $${params.length}::citext`); }
    where.push(`(${ors.join(" OR ")})`);
    if (agencyId) { params.push(agencyId); where.push(`agency_id = $${params.length}`); }
    if (ids.length) { params.push(ids); where.push(`id = ANY($${params.length}::text[])`); }
  }
  params.push(lim);
  const { rows } = await pool.query(`SELECT * FROM sub_accounts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY lower(name), id LIMIT $${params.length}`, params);
  const docs = rows.map((r) => ({ ...tenancy.subAccountDoc(r), id: r.id }));
  return isPlatformAdmin(profile) ? docs : docs.filter((s) => canReadSubAccount({ uid: req.uid, token: req.token, profile, subAccount: s }));
}

export function tenancyListRoutes(api, { pool, run }) {
  api.get("/tenancy/sub-accounts", run(async (req) => {
    const q = req.query || {};
    const agencyId = isId(q.agency_id) ? q.agency_id : null;
    return { subAccounts: await listSubAccountDocs(pool, req, { agencyId, ids: idsOf(q.ids), limit: q.limit }) };
  }));

  api.get("/tenancy/agencies", run(async (req) => {
    const profile = await me(pool, req);
    const ids = idsOf(req.query?.ids);
    if (isPlatformAdmin(profile)) return { agencies: await tenancy.listAgencies(pool, ids.length ? { ids } : { limit: MAX }) };
    if (!profile.agency_id) return { agencies: [] };
    return { agencies: await tenancy.listAgencies(pool, { ids: [profile.agency_id] }) };
  }));

  api.get("/tenancy/users", run(async (req) => {
    const profile = await me(pool, req);
    const pa = isPlatformAdmin(profile);
    if (!pa && !isAgencyOwner(profile)) throw fail("permission-denied", "This list is for platform admins and agency owners.");
    const agencyId = pa ? (isId(req.query?.agency_id) ? req.query.agency_id : null) : profile.agency_id;
    const { rows } = await pool.query(
      `SELECT id, email::text AS email, display_name, full_name, first_name, last_name, role, status, agency_id, assigned_subaccounts, photo_url, phone_number, created_at, updated_at
         FROM users ${agencyId ? "WHERE agency_id = $1" : pa ? "" : "WHERE false"} ORDER BY coalesce(created_at, updated_at) DESC NULLS LAST, id LIMIT ${MAX}`,
      agencyId ? [agencyId] : [],
    );
    return { users: rows.map((r) => ({ ...r, created_at: r.created_at ? new Date(r.created_at).toISOString() : null, updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null, assigned_subaccounts: r.assigned_subaccounts || [] })) };
  }));
}
