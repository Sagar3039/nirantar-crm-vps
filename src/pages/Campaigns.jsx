import { Megaphone, Send, CalendarClock } from "lucide-react";
import CrossAccountList from "@/components/agency/CrossAccountList";

/** Agency view of every email campaign in every sub-account. Campaigns are written and sent inside a sub-account. */
const TONE = { draft: "neutral", scheduled: "blue", sending: "blue", sent: "green", completed: "green", active: "green", paused: "amber", failed: "red" };
const status = (c) => {
  const s = c.status || "draft";
  return { label: s.charAt(0).toUpperCase() + s.slice(1), tone: TONE[s] || "neutral" };
};
const meta = (c) => {
  if (c.status === "scheduled" && c.scheduled_at) return `Scheduled for ${new Date(c.scheduled_at).toLocaleString()}`;
  // Dispatch stamps last_dispatched_at (functions/src/marketing.js); sent_at only exists on recipient docs.
  const sentAt = c.last_dispatched_at || c.sent_at;
  if (sentAt) return `Sent ${new Date(sentAt).toLocaleString()}`;
  return c.subject || "";
};
// Social Planner posts are stored in Campaign too (type "social"); they are not email campaigns.
const live = (c) => !c.deleted_at && c.type !== "social";
const stats = (items) => [
  { label: "Campaigns", value: items.length, icon: Megaphone },
  { label: "Sent", value: items.filter((c) => ["sent", "completed"].includes(c.status)).length, icon: Send },
  { label: "Scheduled", value: items.filter((c) => c.status === "scheduled").length, icon: CalendarClock },
];
const builder = (id) => `/account/${id}/marketing?tab=emails&view=campaigns`;

export default function Campaigns() {
  return (
    <CrossAccountList
      collection="Campaign"
      title="Campaigns"
      description="Email campaigns across all your sub-accounts. Open one to edit, schedule or send it from its sub-account."
      noun="campaign"
      icon={Megaphone}
      createLabel="Create Campaign"
      builderPath={builder}
      itemPath={(c) => builder(c.sub_account_id)}
      status={status}
      meta={meta}
      stats={stats}
      filterItem={live}
    />
  );
}
