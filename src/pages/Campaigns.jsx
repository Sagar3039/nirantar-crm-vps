import { Megaphone, Send, CalendarClock } from "lucide-react";
import CrossAccountList from "@/components/agency/CrossAccountList";
import { t as tr } from "@/i18n";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/** Agency view of every email campaign in every sub-account. Campaigns are written and sent inside a sub-account. */
const TONE = { draft: "neutral", scheduled: "blue", sending: "blue", sent: "green", completed: "green", active: "green", paused: "amber", failed: "red" };
const status = (c) => {
  const s = c.status || "draft";
  return { label: tr(`pages:agency.campaigns.status.${s}`, { defaultValue: s.charAt(0).toUpperCase() + s.slice(1) }), tone: TONE[s] || "neutral" };
};
// Same parts as toLocaleString(), in the CRM's language.
const when = (v) => formatDateTime(v, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" });
const meta = (c) => {
  if (c.status === "scheduled" && c.scheduled_at) return tr("pages:agency.campaigns.scheduled_for", { date: when(c.scheduled_at) });
  // Dispatch stamps last_dispatched_at (functions/src/marketing.js); sent_at only exists on recipient docs.
  const sentAt = c.last_dispatched_at || c.sent_at;
  if (sentAt) return tr("pages:agency.campaigns.sent_at", { date: when(sentAt) });
  return c.subject || "";
};
// Social Planner posts are stored in Campaign too (type "social"); they are not email campaigns.
const live = (c) => !c.deleted_at && c.type !== "social";
const stats = (items) => [
  { label: tr("pages:agency.campaigns.stat_campaigns"), value: items.length, icon: Megaphone },
  { label: tr("pages:agency.campaigns.stat_sent"), value: items.filter((c) => ["sent", "completed"].includes(c.status)).length, icon: Send },
  { label: tr("pages:agency.campaigns.stat_scheduled"), value: items.filter((c) => c.status === "scheduled").length, icon: CalendarClock },
];
const builder = (id) => `/account/${id}/marketing?tab=emails&view=campaigns`;

export default function Campaigns() {
  const { t } = useTranslation("pages");
  return (
    <CrossAccountList
      collection="Campaign"
      title={t("agency.campaigns.title")}
      description={t("agency.campaigns.desc")}
      noun="campaign"
      icon={Megaphone}
      createLabel={t("agency.campaigns.create")}
      builderPath={builder}
      itemPath={(c) => builder(c.sub_account_id)}
      status={status}
      meta={meta}
      stats={stats}
      filterItem={live}
    />
  );
}
