/**
 * Stage history of many deals at once for the Opportunities Forecast tab (ForecastTab.jsx: time in stage, stage
 * conversion), which on Firebase read the Activity entries `deal_id in [...]` in chunks of 30:
 *
 *   POST /accounts/:a/deals/stage-history   { deal_ids: [...] (at most 300) } -> { activities }
 * Only the opportunity timeline entries (type "opportunity") of deals the caller may read ("only assigned data":
 * deals they own or follow, DECISIONS.md #1).
 */
import { seesOnlyAssigned } from "../auth/permissions.js";
import { isId } from "../lib/ids.js";
import { activityDoc } from "../conversations/model.js";

const MAX_DEALS = 300;

export function opportunityHistoryRoutes(api, { pool, guard, HttpError }) {
  api.post("/accounts/:accountId/deals/stage-history", async (req) => {
    const ctx = await guard(req, req.params.accountId, { module: "opportunities", action: "view" });
    const raw = req.body?.deal_ids;
    if (!Array.isArray(raw)) throw new HttpError(400, "invalid-argument", "deal_ids must be a list.");
    const ids = [...new Set(raw.map(String))].filter(isId);
    if (ids.length > MAX_DEALS) throw new HttpError(400, "invalid-argument", `At most ${MAX_DEALS} deals at a time.`);
    if (!ids.length) return { activities: [] };
    const restrict = seesOnlyAssigned(ctx) ? ctx.uid : null;
    const { rows } = await pool.query(
      `SELECT a.* FROM activities a
         JOIN deals d ON d.sub_account_id = a.sub_account_id AND d.id = (a.data ->> 'deal_id')
        WHERE a.sub_account_id = $1 AND a.type = 'opportunity' AND (a.data ->> 'deal_id') = ANY ($2::text[])
          AND ($3::text IS NULL OR d.owner_id = $3 OR $3 = ANY (d.follower_ids))
        ORDER BY a.created_at, a.id LIMIT 20000`,
      [ctx.accountId, ids, restrict],
    );
    return { activities: rows.map(activityDoc) };
  });
}
