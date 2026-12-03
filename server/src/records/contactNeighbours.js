/**
 * GET /v1/accounts/:accountId/contacts/:id/neighbours -> { prevId, nextId }: the contacts right above and below this
 * one in the newest-first list (created_at, then id), for the contact page's Previous / Next when it was not opened
 * from a list. Firebase-zero replacement of the Firestore cursor reads (src/lib/accountStats.js contactNeighbours).
 * Contacts imported in the same instant are ordered by id, so none is skipped or repeated.
 */
export function contactNeighbourRoutes(api, { pool, guard, HttpError }) {
  api.get("/accounts/:accountId/contacts/:id/neighbours", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "contacts", action: "view" });
    const only = ctx.onlyAssignedUid || null;
    const { rows: me } = await pool.query("SELECT id, created_at FROM contacts WHERE sub_account_id = $1 AND id = $2 AND deleted_at IS NULL AND ($3::text IS NULL OR assigned_to = $3)", [ctx.accountId, req.params.id, only]);
    if (!me[0]) throw new HttpError(404, "not-found", "Contact not found.");
    const one = async (newer) => {
      const { rows } = await pool.query(
        `SELECT id FROM contacts
          WHERE sub_account_id = $1 AND deleted_at IS NULL AND ($4::text IS NULL OR assigned_to = $4)
            AND (created_at, id) ${newer ? ">" : "<"} ($2::timestamptz, $3::text)
          ORDER BY created_at ${newer ? "ASC" : "DESC"}, id ${newer ? "ASC" : "DESC"} LIMIT 1`,
        [ctx.accountId, me[0].created_at, me[0].id, only],
      );
      return rows[0]?.id || null;
    };
    const [prevId, nextId] = await Promise.all([one(true), one(false)]);
    return { prevId, nextId };
  });
}
