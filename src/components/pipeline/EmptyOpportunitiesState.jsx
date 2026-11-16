import { Plus, Upload, KanbanSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";

/**
 * Empty pipeline: icon, what is missing, what to do next. Buttons the person may not use are left out
 * (canAdd / canImport), and the copy then says who can add deals.
 */
export default function EmptyOpportunitiesState({
  onAddOpportunity,
  onImport,
  pipelineName,
  compact = false,
  canAdd = true,
  canImport = true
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
        ) : null
      }
    />
  );
}
