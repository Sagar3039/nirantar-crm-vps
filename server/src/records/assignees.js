/**
 * GET /accounts/:a/assignees -> { users: [{ id, name, email }] }: the people who can own / follow records of the
 * sub-account (the VPS replacement of the crmListAssignees callable): active users assigned to it or given access to
 * it, and the agency owners of its agency. Anyone who can open the sub-account may read the list.
 * One entry per person: two user rows with the same email (any case) show once (the first, by name then id).
 */
export function assigneeRoutes(api, { pool, guard }) {
  api.get("/accounts/:accountId/assignees", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "general", action: "view" });
    const rows = await assignableUsers(pool, ctx.accountId, ctx.subAccount?.agency_id || null);
    return { users: uniquePeople(rows.map((u) => ({ id: u.id, name: userName(u), email: u.email ? String(u.email) : null }))) };
  });
}

export const userName = (u) => u.full_name || u.display_name || [u.first_name, u.last_name].filter(Boolean).join(" ").trim() || u.email || "Team member";

/** The users rows behind the list (team chat checks the people it adds with it). */
export async function assignableUsers(db, accountId, agencyId) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.full_name, u.first_name, u.last_name,
            EXISTS (SELECT 1 FROM user_subaccount_access x WHERE x.user_id = u.id AND x.sub_account_id = $1 AND x.status = 'suspended') AND u.role <> 'agency_owner' AS suspended
       FROM users u
      WHERE coalesce(u.status, 'active') = 'active'
        AND ($1 = ANY(u.assigned_subaccounts)
             OR EXISTS (SELECT 1 FROM user_subaccount_access a WHERE a.user_id = u.id AND a.sub_account_id = $1 AND coalesce(a.status, '') <> 'suspended')
             OR ($2::text IS NOT NULL AND u.agency_id = $2 AND u.role = 'agency_owner'))
      ORDER BY lower(coalesce(u.full_name, u.display_name, u.email::text, u.id)), u.id LIMIT 1000`,
    [accountId, agencyId],
  );
  return rows;
}

/** Drop repeats of a person: the same id, or the same email ignoring case. */
export function uniquePeople(list) {
  const seen = new Set();
  const out = [];
  for (const m of list || []) {
    const id = m?.id ? `id:${m.id}` : "";
    const email = m?.email ? `em:${String(m.email).trim().toLowerCase()}` : "";
    if (!id && !email) continue;
    if ((id && seen.has(id)) || (email && seen.has(email))) continue;
    if (id) seen.add(id);
    if (email) seen.add(email);
    out.push(m);
  }
  return out;
}
