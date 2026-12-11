/** Turns the numbers from the getCampaignStats backend function into what the stats screen shows. Pure, so it is unit-tested. */
import { lt } from "./libText.js";

const pct = (n, base) => (base > 0 ? Math.round((Math.min(n, base) / base) * 1000) / 10 : 0);
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/**
 * @param {object} stats  response of getCampaignStats({ accountId, campaignId })
 * @returns {{ type, sent, total, funnel: {key,label,count,percent}[], problems: {key,label,count}[], reasons: {code,text,count,status}[], notes: string[] }}
 */
export function buildCampaignStats(stats = {}) {
  const type = stats.campaign?.type === "sms" ? "sms" : "email";
  const total = num(stats.total);
  const sent = num(stats.sent);
  const funnel = [{ key: "sent", get label() { return lt("campaignStats.funnel.sent", {}, "Sent"); }, count: sent, percent: sent > 0 ? 100 : 0 }];
  funnel.push({ key: "delivered", get label() { return lt("campaignStats.funnel.delivered", {}, "Delivered"); }, count: num(stats.delivered), percent: pct(num(stats.delivered), sent) });
  if (type === "email") {
    funnel.push({ key: "opened", get label() { return lt("campaignStats.funnel.opened", {}, "Opened"); }, count: num(stats.opened), percent: pct(num(stats.opened), sent) });
    funnel.push({ key: "clicked", get label() { return lt("campaignStats.funnel.clicked", {}, "Clicked"); }, count: num(stats.clicked), percent: pct(num(stats.clicked), sent) });
  }
  const problems = [
    { key: "bounced", get label() { return lt("campaignStats.funnel.bounced", {}, "Bounced"); }, count: num(stats.bounced) },
    { key: "unsubscribed", get label() { return lt("campaignStats.funnel.unsubscribed", {}, "Unsubscribed"); }, count: num(stats.unsubscribed) },
    { key: "failed", get label() { return lt("campaignStats.funnel.failed", {}, "Failed to send"); }, count: num(stats.failed) },
    { key: "skipped", get label() { return lt("campaignStats.funnel.skipped", {}, "Skipped (opted out / no address)"); }, count: num(stats.skipped) },
  ].filter((p) => p.count > 0 && (type === "email" || p.key !== "unsubscribed"));

  const notes = [];
  if (type === "email" && sent > 0) notes.push(lt("campaignStats.notes.opens", {}, "Opens are an estimate: email apps that block images are not counted, and some apps load images automatically."));
  if (total === 0) notes.push(lt("campaignStats.notes.none", {}, "No recipients yet - statistics appear after the campaign is sent."));
  // why some were not sent (the server puts the most common first)
  const reasons = (Array.isArray(stats.reasons) ? stats.reasons : []).filter((r) => r && (r.code || r.text) && num(r.count) > 0);
  return { type, sent, total, funnel, problems, reasons, notes };
}

/** Reasons the screens have their own words for (marketing:campaigns.reasons.*; server/src/email/failureReasons.js). */
export const FAILURE_CODES = [
  "no_valid_email", "unsubscribed_or_dnd_email", "duplicate_address", "contact_deleted", "suppressed", "no_longer_in_audience",
  "sender_not_verified", "sender_account", "bad_address", "unreachable", "interrupted", "see_results",
];

/**
 * What the campaign list shows under a campaign that did not go out: { code, text }, or null when nothing is wrong.
 * code: one of FAILURE_CODES (the text of last_error, when the server knew which one it is); else the text as it is.
 */
export function campaignProblem(camp) {
  const text = String(camp?.last_error || "").trim();
  if (!text) return null;
  const info = camp.last_error_info;
  if (info?.code && info.text === text && FAILURE_CODES.includes(info.code)) return { code: info.code, text };
  if (/see the recipient errors/i.test(text)) return { code: "see_results", text }; // campaigns that failed before 2026-12
  return { code: null, text };
}
