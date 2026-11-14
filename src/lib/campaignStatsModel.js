/** Turns the numbers from the getCampaignStats backend function into what the stats screen shows. Pure, so it is unit-tested. */

const pct = (n, base) => (base > 0 ? Math.round((Math.min(n, base) / base) * 1000) / 10 : 0);
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);

/**
 * @param {object} stats  response of getCampaignStats({ accountId, campaignId })
 * @returns {{ type, sent, total, funnel: {key,label,count,percent}[], problems: {key,label,count}[], notes: string[] }}
 */
export function buildCampaignStats(stats = {}) {
  const type = stats.campaign?.type === "sms" ? "sms" : "email";
  const total = num(stats.total);
  const sent = num(stats.sent);
  const funnel = [{ key: "sent", label: "Sent", count: sent, percent: sent > 0 ? 100 : 0 }];
  funnel.push({ key: "delivered", label: "Delivered", count: num(stats.delivered), percent: pct(num(stats.delivered), sent) });
  if (type === "email") {
    funnel.push({ key: "opened", label: "Opened", count: num(stats.opened), percent: pct(num(stats.opened), sent) });
    funnel.push({ key: "clicked", label: "Clicked", count: num(stats.clicked), percent: pct(num(stats.clicked), sent) });
  }
  const problems = [
    { key: "bounced", label: "Bounced", count: num(stats.bounced) },
    { key: "unsubscribed", label: "Unsubscribed", count: num(stats.unsubscribed) },
    { key: "failed", label: "Failed to send", count: num(stats.failed) },
    { key: "skipped", label: "Skipped (opted out / no address)", count: num(stats.skipped) },
  ].filter((p) => p.count > 0 && (type === "email" || p.key !== "unsubscribed"));

  const notes = [];
  if (type === "email") notes.push("Opens are an estimate: email apps that block images are not counted, and some apps load images automatically.");
  if (total === 0) notes.push("No recipients yet - statistics appear after the campaign is sent.");
  return { type, sent, total, funnel, problems, notes };
}
