/**
 * Contacts per sub-account allowed by the agency's plan (core PLANS limits.contacts; -1 = unlimited).
 *
 * Checked where a person or an integration adds contacts on purpose: "Add Contact", the public API and contact
 * imports. Contacts the system makes for a lead that reaches the sub-account by itself (an inbound message, a form, a
 * booking, a payment) are never refused, so no lead or message is lost when a sub-account is at its limit.
 */
import { core, agencyKey } from "./core.js";
import { getAccount } from "./accounts.js";

/** Refused because the sub-account is at its plan's contact limit (HTTP 403, code resource-exhausted). */
export class ContactLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = "ContactLimitError";
    this.statusCode = 403;
    this.code = "resource-exhausted";
  }
}

/** -> { limit, planName } for the agency; limit -1 when there is no cap (no billing account, or an unlimited plan). */
export async function contactLimitFor(db, agencyId) {
  if (!agencyId) return { limit: -1, planName: null };
  const acc = await getAccount(db, agencyKey(agencyId));
  if (!acc) return { limit: -1, planName: null };
  const access = core.accessFor(acc);
  const n = access.limits?.contacts;
  return { limit: Number.isSafeInteger(n) && n >= 0 ? n : -1, planName: access.plan_name };
}

/**
 * How many more contacts this sub-account may get. -> { limit, used, room, planName }; room is Infinity when unlimited.
 * Counts at most limit + 1 rows, so a large sub-account is never read in full.
 */
export async function contactRoom(db, accountId, agencyId = null) {
  const agency = agencyId || (await db.query("SELECT agency_id FROM sub_accounts WHERE id = $1", [accountId])).rows[0]?.agency_id;
  const { limit, planName } = await contactLimitFor(db, agency);
  if (limit < 0) return { limit, used: null, room: Infinity, planName };
  const { rows } = await db.query(
    "SELECT count(*)::int AS n FROM (SELECT 1 FROM contacts WHERE sub_account_id = $1 AND deleted_at IS NULL LIMIT $2) x",
    [accountId, limit + 1],
  );
  const used = rows[0]?.n || 0;
  return { limit, used, room: Math.max(limit - used, 0), planName };
}

/** The sentence shown when the limit is reached. */
export function contactLimitMessage({ limit, planName }) {
  return `This sub-account has reached the ${limit.toLocaleString("en-US")} contacts its ${planName || "current"} plan allows. Upgrade the agency's plan in Settings → Billing to add more.`;
}

/** Throws ContactLimitError when the sub-account cannot take one more contact. */
export async function assertContactRoom(db, accountId, agencyId) {
  const r = await contactRoom(db, accountId, agencyId);
  if (r.room < 1) {
    const count = r.limit.toLocaleString("en-US");
    const plan = r.planName || "current";
    // Same words as contactLimitMessage, written here so the scanner gives the sentence a translation key.
    throw new ContactLimitError(`This sub-account has reached the ${count} contacts its ${plan} plan allows. Upgrade the agency's plan in Settings → Billing to add more.`);
  }
  return r;
}
