/**
 * The plan's contact limit (core.cjs PLANS[].limits.contacts, per sub-account; -1 = no limit).
 * Enforced where people add contacts themselves: by hand, the public API and imports. Leads that come in on their own
 * (texts, calls, forms, bookings, ads) are never refused, so no customer is lost.
 */
import { core } from "./core.js";

/** -> { limit, left, plan } of one sub-account; limit and left are Infinity without a limit. */
export async function contactRoom(db, accountId) {
  const { rows } = await db.query("SELECT b.plan_id, b.plan_kind FROM sub_accounts s JOIN billing_accounts b ON b.id = 'agency_' || s.agency_id WHERE s.id = $1", [accountId]);
  const plan = rows[0] && rows[0].plan_kind !== "saas" ? core.getPlan(rows[0].plan_id) : null;
  const limit = plan?.limits?.contacts ?? -1;
  if (limit < 0) return { limit: Infinity, left: Infinity, plan };
  const n = (await db.query("SELECT count(*)::int AS n FROM (SELECT 1 FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL LIMIT $2) c", [accountId, limit])).rows[0].n;
  return { limit, left: limit - n, plan };
}

export const contactLimitMessage = ({ limit, plan }) =>
  `This sub-account has reached the ${plan.name} plan's limit of ${limit.toLocaleString("en-US")} contacts. Delete some contacts, or ask your agency to choose a bigger plan.`;

/** Refuses (403) when the sub-account is full. */
export async function assertContactRoom(db, accountId) {
  const room = await contactRoom(db, accountId);
  if (room.left <= 0) throw Object.assign(new Error(contactLimitMessage(room)), { statusCode: 403, code: "contact-limit", expected: true });
}
