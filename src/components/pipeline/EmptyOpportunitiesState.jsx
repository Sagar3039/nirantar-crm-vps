import { Plus, Upload, KanbanSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { EmptyState } from "@/components/app/kit";

/**
 * Empty pipeline: icon, what is missing, what to do next. When the person may not add deals (canAdd false), the
 * Add button stays visible with a lock that explains why and lets them ask an admin (accountId / lockReason).
 */
export default function EmptyOpportunitiesState({
  onAddOpportunity,
  onImport,
  pipelineName,
  compact = false,
  canAdd = true,
  canImport = true,
  accountId = null,
  lockReason
}) {
  const prefix = pipelineName ? `${pipelineName} is empty. ` : "";
  const body = canAdd || canImport
    ? `${prefix}Add an opportunity to track a deal through these stages${canImport ? ", or import existing deals from a CSV file" : ""}.`
    : `${prefix}Opportunities added by your team will show up here.`;
  return (
    <EmptyState
      icon={KanbanSquare}
      compact={compact}
      title="No Opportunities Yet"
      body={body}
      action={
        canAdd || canImport ? (
          <>
            {canAdd && (
              <Button size="sm" variant="outline" onClick={onAddOpportunity}>
                <Plus aria-hidden="true" />
                Add Opportunity
              </Button>
            )}
            {canImport && (
              <Button size="sm" variant="ghost" onClick={onImport}>
                <Upload aria-hidden="true" />
                Import CSV
              </Button>
            )}
          </>
        ) : (
          <LockedButton size="sm" icon={Plus} label="Create opportunities" requestKey="opportunities:create_deals" accountId={accountId} reason={lockReason}>
            Add Opportunity
          </LockedButton>
        )
      }
    />
  );
}
