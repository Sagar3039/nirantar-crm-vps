/**
 * Marketing > Affiliates on the VPS: the page counted contacts per referral code (Contact.referred_by, kept in the
 * contact's `extra`) with Firestore aggregation queries.
 *
 *   GET /accounts/:a/contacts/referrals?codes=A,B    { counts: { code: n }, contacts: [{ id, referred_by }] (at most 2,000) }
 */
const MAX_CODES = 100;
const MAX_CONTACTS = 2000;

export function marketingExtrasRoutes(api, { pool, guard, HttpError }) {
  api.get("/accounts/:accountId/contacts/referrals", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const codes = [...new Set(String(req.query?.codes || "").split(",").map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 100)))];
    if (codes.length > MAX_CODES) throw new HttpError(400, "invalid-argument", `At most ${MAX_CODES} codes.`);
    if (!codes.length) return { counts: {}, contacts: [] };
    const [counts, contacts] = await Promise.all([
      pool.query(`SELECT extra->>'referred_by' AS code, count(*)::int AS n FROM contacts
                   WHERE sub_account_id = $1 AND deleted_at IS NULL AND extra->>'referred_by' = ANY ($2::text[]) GROUP BY 1`, [ctx.accountId, codes]),
      pool.query(`SELECT id, extra->>'referred_by' AS referred_by FROM contacts
                   WHERE sub_account_id = $1 AND deleted_at IS NULL AND extra->>'referred_by' = ANY ($2::text[]) ORDER BY created_at DESC LIMIT $3`, [ctx.accountId, codes, MAX_CONTACTS]),
    ]);
    return { counts: Object.fromEntries(counts.rows.map((r) => [r.code, r.n])), contacts: contacts.rows };
  });
}
