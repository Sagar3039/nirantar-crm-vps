/**
 * Why a campaign's emails did not go out, in plain words (the campaign list and its Results).
 *   plainReason(error)                 -> { code, text }   code: the screens translate it; null = the text is the reason itself
 *   failureReasons(db, campaignId, n)  -> [{ code, text, count, status }], most common first
 */
const CODES = {
  no_valid_email: "They have no valid email address.",
  unsubscribed_or_dnd_email: "They unsubscribed or are marked Do Not Disturb.",
  duplicate_address: "Their address is already in the list.",
  contact_deleted: "The contact was deleted.",
  suppressed: "Their address bounced, unsubscribed or reported spam before.",
  no_longer_in_audience: "They are no longer in this campaign's list.",
  sender_not_verified: "Your sender email address isn't verified yet. Check Settings > Email Services.",
  sender_account: "Your own email account refused the email. Check Settings > Email Services.",
  bad_address: "The email address isn't valid.",
  unreachable: "The email service could not be reached. Try again later.",
  interrupted: "Sending was interrupted, so these were not sent again.",
};
const SAME = { contact_not_found: "contact_deleted" };
const PATTERNS = [
  ["sender_not_verified", /not verified|failed the check in region|domain .*(isn't|is not) verified/i],
  ["sender_account", /SendGrid said .*(authoriz|forbidden|permission|api key|credit)/i],
  ["bad_address", /invalid recipient|invalid (email|address)|illegal address|local address contains|missing final '@domain'|domain contains/i],
  ["unreachable", /could not reach/i],
  ["interrupted", /interrupted/i],
  ["suppressed", /suppression list/i],
];

export function plainReason(error) {
  const raw = String(error || "").trim();
  const code = CODES[raw] ? raw : SAME[raw] || PATTERNS.find(([, re]) => re.test(raw))?.[0] || null;
  if (code) return { code, text: CODES[code] };
  return { code: null, text: raw.replace(/^(email )?not sent:\s*/i, "").replace(/^./, (c) => c.toUpperCase()) };
}

export async function failureReasons(db, campaignId, n = 5) {
  const { rows } = await db.query(
    `SELECT status, error, count(*)::int AS n FROM campaign_recipients
      WHERE campaign_id = $1 AND parent_collection = 'Campaign' AND status IN ('failed', 'skipped') AND error IS NOT NULL
      GROUP BY status, error ORDER BY n DESC LIMIT 50`,
    [campaignId],
  );
  const out = new Map();
  for (const r of rows) {
    const { code, text } = plainReason(r.error);
    const key = `${r.status}|${code || text}`;
    const had = out.get(key);
    if (had) had.count += r.n;
    else out.set(key, { code, text, count: r.n, status: r.status });
  }
  return [...out.values()].sort((a, b) => b.count - a.count).slice(0, n);
}
