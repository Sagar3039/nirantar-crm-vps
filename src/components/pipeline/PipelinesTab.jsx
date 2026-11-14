import {
  Layers,
  Plus,
  Edit2,
  Trash2,
  Copy,
  CheckCircle2,
  Star,
  MoreHorizontal,
  ChevronRight
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { formatCurrency } from "./pipelineConstants";
import { Section, EmptyState, StatusPill } from "@/components/app/kit";

export default function PipelinesTab({
  pipelines = [],
  deals = [],
  activePipelineId,
  onSelectPipeline,
  onEditPipeline,
  onCreatePipeline,
  onDuplicatePipeline,
  onDeletePipeline,
  onSetDefaultPipeline
}) {
  return (
    <Section
      flush
      title="Pipelines"
      description="Each pipeline has its own stages. Open one on the board, or edit its name and stages."
      actions={
        <Button size="sm" onClick={onCreatePipeline}>
          <Plus aria-hidden="true" />
          Create Pipeline
        </Button>
      }
    >
      {pipelines.length === 0 ? (
        <EmptyState
          icon={Layers}
          title="No Pipelines Yet"
          body="Create a pipeline to define the stages your deals move through."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-y border-line text-[12px] text-ink-3">
              <tr className="h-9 whitespace-nowrap">
                <th scope="col" className="px-5 font-medium">Pipeline</th>
                <th scope="col" className="px-3 font-medium">Stages</th>
                <th scope="col" className="px-3 text-right font-medium">Opportunities</th>
                <th scope="col" className="px-3 text-right font-medium">Total Value</th>
                <th scope="col" className="px-5 text-right font-medium"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {pipelines.map((p) => {
                const pDeals = deals.filter((d) => (d.pipeline_id ? d.pipeline_id === p.id : true));
                const totalVal = pDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
                const stagesCount = p.stages?.length || 0;
                const isDefault = Boolean(p.is_default);
                const isSelected = p.id === activePipelineId;

                return (
                  <tr
                    key={p.id}
                    className="group h-14 cursor-pointer transition-colors hover:bg-surface-2"
                    onClick={() => onSelectPipeline(p.id)}
                  >
                    <td className="px-5">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectPipeline(p.id);
                          }}
                          className="whitespace-nowrap text-left font-medium text-ink hover:text-blue-300"
                        >
                          {p.name}
                        </button>
                        {isDefault && <StatusPill tone="neutral" dot={false} className="shrink-0 whitespace-nowrap">Default</StatusPill>}
                        {isSelected && <StatusPill tone="blue" className="shrink-0 whitespace-nowrap">On Board</StatusPill>}
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-ink-4">{p.id.slice(0, 8)}</p>
                    </td>

                    <td className="px-3">
                      <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5 py-2 text-[12px] text-ink-2">
                        {p.stages?.slice(0, 5).map((st, idx) => (
                          <span key={idx} className="inline-flex items-center gap-1">
                            {idx > 0 && <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />}
                            <span className="whitespace-nowrap rounded-md border border-line bg-surface-2 px-1.5 py-0.5">{st.name}</span>
                          </span>
                        ))}
                        {stagesCount > 5 && (
                          <span className="pl-1 text-ink-4 tabular-nums">+{stagesCount - 5} more</span>
                        )}
                      </div>
                    </td>

                    <td className="px-3 text-right text-ink-2 tabular-nums">{pDeals.length}</td>
                    <td className="px-3 text-right font-medium text-ink tabular-nums">{formatCurrency(totalVal)}</td>

                    <td className="px-5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => onEditPipeline(p)} title="Edit name and stages">
                          <Edit2 aria-hidden="true" className="text-ink-3" />
                          Edit
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button aria-label={`More actions for ${p.name}`} variant="ghost" size="icon" className="h-8 w-8">
                              <MoreHorizontal aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem onClick={() => onSelectPipeline(p.id)} className="gap-2">
                              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                              Open on Board
                            </DropdownMenuItem>
                            {!isDefault && onSetDefaultPipeline && (
                              <DropdownMenuItem onClick={() => onSetDefaultPipeline(p.id)} className="gap-2">
                                <Star aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                Set as Default
                              </DropdownMenuItem>
                            )}
                            {onDuplicatePipeline && (
                              <DropdownMenuItem onClick={() => onDuplicatePipeline(p)} className="gap-2">
                                <Copy aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                Duplicate Pipeline
                              </DropdownMenuItem>
                            )}
                            {pipelines.length > 1 && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onClick={() => onDeletePipeline(p.id)}
                                  className="gap-2 text-red-300 focus:bg-red-500/10 focus:text-red-300"
                                >
                                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                  Delete Pipeline
                                </DropdownMenuItem>
                              </>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

