import { Plus, Upload, KanbanSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/app/kit";

/** Empty pipeline: icon, what is missing, what to do next. */
export default function EmptyOpportunitiesState({
  onAddOpportunity,
  onImport,
  pipelineName,
  compact = false
}) {
  return (
    <EmptyState
      icon={KanbanSquare}
      compact={compact}
      title="No Opportunities Yet"
      body={`${pipelineName ? `${pipelineName} is empty. ` : ""}Add an opportunity to track a deal through these stages, or import existing deals from a CSV file.`}
      action={
        <>
          <Button size="sm" variant="outline" onClick={onAddOpportunity}>
            <Plus aria-hidden="true" />
            Add Opportunity
          </Button>
          <Button size="sm" variant="ghost" onClick={onImport}>
            <Upload aria-hidden="true" />
            Import CSV
          </Button>
        </>
      }
    />
  );
}
