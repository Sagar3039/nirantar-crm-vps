import { useState } from "react";
import {
  Layers,
  Plus,
  Edit2,
  Trash2,
  Copy,
  CheckCircle2,
  Star,
  MoreVertical,
  Sliders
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
import { toast } from "sonner";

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
    <div className="space-y-5 animate-in fade-in duration-200">
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-slate-200 rounded-xl p-4 shadow-2xs">
        <div>
          <h2 className="text-base font-bold text-slate-900">Manage Sales Pipelines</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure custom sales stages, pipeline rules, and deal flow hierarchies
          </p>
        </div>

        <Button
          onClick={onCreatePipeline}
          className="bg-[#155eef] hover:bg-[#124bba] text-white text-xs sm:text-sm font-semibold rounded-lg px-4 py-2 gap-1.5 shadow-xs cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Create new pipeline</span>
        </Button>
      </div>

      {/* Pipelines Table */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-50/80 border-b border-slate-200 text-slate-500 font-bold uppercase text-[10px] tracking-wider">
            <tr>
              <th className="px-5 py-3.5">Pipeline Name</th>
              <th className="px-4 py-3.5">Stages Sequence</th>
              <th className="px-4 py-3.5">Opportunities</th>
              <th className="px-4 py-3.5">Total Value</th>
              <th className="px-5 py-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {pipelines.map((p) => {
              const pDeals = deals.filter((d) => (d.pipeline_id ? d.pipeline_id === p.id : true));
              const totalVal = pDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
              const stagesCount = p.stages?.length || 0;
              const isDefault = Boolean(p.is_default);
              const isSelected = p.id === activePipelineId;

              return (
                <tr
                  key={p.id}
                  className="hover:bg-slate-50/70 transition-colors group cursor-pointer"
                  onClick={() => onSelectPipeline(p.id)}
                >
                  <td className="px-5 py-4">
                    <div className="flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-lg bg-blue-50 border border-blue-150 flex items-center justify-center text-[#155eef]">
                        <Layers className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 group-hover:text-[#155eef] transition-colors">
                            {p.name}
                          </span>
                          {isDefault && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 px-1.5 py-0.2 rounded-md">
                              <Star className="w-2.5 h-2.5 fill-amber-500" />
                              Default
                            </span>
                          )}
                          {isSelected && (
                            <span className="text-[10px] font-semibold text-[#155eef] bg-blue-50 px-1.5 py-0.2 rounded-md">
                              Active
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          ID: {p.id.slice(0, 8)}...
                        </p>
                      </div>
                    </div>
                  </td>

                  <td className="px-4 py-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {p.stages?.slice(0, 5).map((st, idx) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1 text-[11px] bg-slate-100 px-2 py-0.5 rounded font-medium text-slate-700"
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: st.color || "#3b82f6" }}
                            />
                            {st.name}
                          </span>
                        ))}
                        {stagesCount > 5 && (
                          <span className="text-[10px] text-slate-400 font-bold px-1">
                            +{stagesCount - 5} more
                          </span>
                        )}
                      </div>
                      <p className="text-[10px] text-slate-400">{stagesCount} stages defined</p>
                    </div>
                  </td>

                  <td className="px-4 py-4">
                    <span className="font-bold font-mono text-slate-800 text-xs">
                      {pDeals.length}
                    </span>
                    <span className="text-slate-400 text-[11px] ml-1">deals</span>
                  </td>

                  <td className="px-4 py-4 font-mono font-bold text-slate-900">
                    {formatCurrency(totalVal)}
                  </td>

                  <td className="px-5 py-4 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1.5">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onEditPipeline(p)}
                        className="text-xs h-8 gap-1.5 border-slate-200 text-slate-700 hover:text-slate-900"
                        title="Edit stages and name"
                      >
                        <Edit2 className="w-3.5 h-3.5 text-slate-500" />
                        <span>Edit</span>
                      </Button>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8 text-slate-400 hover:text-slate-800">
                            <MoreVertical className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-44 rounded-xl">
                          <DropdownMenuItem onClick={() => onSelectPipeline(p.id)} className="text-xs">
                            <CheckCircle2 className="w-3.5 h-3.5 mr-2 text-[#155eef]" />
                            Open on Board
                          </DropdownMenuItem>
                          {!isDefault && onSetDefaultPipeline && (
                            <DropdownMenuItem onClick={() => onSetDefaultPipeline(p.id)} className="text-xs">
                              <Star className="w-3.5 h-3.5 mr-2 text-amber-500" />
                              Set as Default
                            </DropdownMenuItem>
                          )}
                          {onDuplicatePipeline && (
                            <DropdownMenuItem onClick={() => onDuplicatePipeline(p)} className="text-xs">
                              <Copy className="w-3.5 h-3.5 mr-2" />
                              Duplicate Pipeline
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuSeparator />
                          {pipelines.length > 1 && (
                            <DropdownMenuItem
                              onClick={() => onDeletePipeline(p.id)}
                              className="text-xs text-rose-600 focus:text-rose-600 focus:bg-rose-50"
                            >
                              <Trash2 className="w-3.5 h-3.5 mr-2" />
                              Delete Pipeline
                            </DropdownMenuItem>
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
    </div>
  );
}
