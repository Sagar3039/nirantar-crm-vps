import { Zap, Play, Activity } from "lucide-react";
import CrossAccountList from "@/components/agency/CrossAccountList";

/** Agency view of every workflow in every sub-account. Workflows are built inside a sub-account. */
const live = (w) => !w.deleted_at;
const status = (w) => (w.status === "active" ? { label: "Published", tone: "green" } : { label: "Draft", tone: "neutral" });
const meta = (w) => {
  const runs = Number(w.stats?.enrolled_total ?? w.enrolled_total ?? w.run_count ?? 0);
  return `${runs.toLocaleString()} enrolled${w.description ? ` · ${w.description}` : ""}`;
};
const stats = (items) => [
  { label: "Workflows", value: items.length, icon: Zap },
  { label: "Published", value: items.filter((w) => w.status === "active").length, icon: Play },
  { label: "Sub-accounts using workflows", value: new Set(items.map((w) => w.sub_account_id)).size, icon: Activity },
];

export default function Automations() {
  return (
    <CrossAccountList
      collection="Automation"
      title="Automations"
      description="Workflows across all your sub-accounts. Open one to edit it in its sub-account's builder."
      noun="workflow"
      icon={Zap}
      createLabel="Create Workflow"
      builderPath={(id) => `/account/${id}/automation`}
      itemPath={(w) => `/account/${w.sub_account_id}/automation/${w.id}`}
      status={status}
      meta={meta}
      stats={stats}
      filterItem={live}
    />
  );
}
