import { useMemo } from "react";
import {
  Layers,
  Plus,
  Edit2,
  Trash2,
  Copy,
  CheckCircle2,
  Star,
  MoreHorizontal,
  ChevronRight,
  Loader2,
  Lock
} from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { normalizeStages } from "@/lib/pipelineOps";
import { formatCurrency } from "./pipelineConstants";
import { useTranslation } from "@/i18n/react";
import { Section, EmptyState, StatusPill } from "@/components/app/kit";
import { usePipelineDelete } from "./manage/DeletePipelineDialog";
import { stagesForEditing } from "./manage/stageModel";

/**
 * Pipelines tab of the Opportunities page: every pipeline with its stages, opportunity count and open value.
 * Deleting moves the pipeline's opportunities to another pipeline first (see usePipelineDelete).
 *
 * Props from the board: pipelines, deals (all loaded opportunities of the sub-account), activePipelineId,
 * onSelectPipeline(id), onEditPipeline(p), onCreatePipeline(), onDuplicatePipeline(p), onDeletePipeline(id),
 * onSetDefaultPipeline(id). Optional: accountId (else pipeline.sub_account_id), currency (else the deals' own / USD),
 * canManage / canCreate / canDelete (default true; when false, Create Pipeline and Delete stay visible with a lock that
 * explains why and lets the person ask an admin - lockReason replaces the default "Your role doesn't include" text),
 * confirmsDelete (onDeletePipeline already asks where the opportunities go and confirms: call it directly).
 */
export default function PipelinesTab({
  pipelines = [],
  deals = [],
  activePipelineId,
  onSelectPipeline,
  onEditPipeline,
  onCreatePipeline,
  onDuplicatePipeline,
  onDeletePipeline,
  onSetDefaultPipeline,
  accountId = null,
  currency = null,
  canManage = true,
  canCreate = true,
  canDelete = true,
  lockReason,
  confirmsDelete = false
}) {
  const { t } = useTranslation("pipeline");
  const { requestDelete, checkingId, dialog } = usePipelineDelete({
    accountId,
    pipelines,
    deals,
    onDeletePipeline,
    onSetDefaultPipeline,
    confirmsDelete
  });

  // Per pipeline: opportunities, open ones and their value. Deals without a pipeline (older data) count toward
  // the default pipeline, where the board shows them.
  const stats = useMemo(() => {
    const fallbackId = (pipelines.find((p) => p.is_default) || pipelines[0])?.id || null;
    const out = new Map(pipelines.map((p) => [p.id, { total: 0, open: 0, openValue: 0, currency: null }]));
    for (const d of deals) {
      const s = out.get(d.pipeline_id && out.has(d.pipeline_id) ? d.pipeline_id : fallbackId);
      if (!s) continue;
      s.total += 1;
      if (String(d.status || "open").toLowerCase() === "open") {
        s.open += 1;
        s.openValue += Number(d.value) || 0;
        if (!s.currency && d.currency) s.currency = d.currency;
      }
    }
    return out;
  }, [pipelines, deals]);

  const duplicate = (p) =>
    // Fresh stage ids: the copy must never share stage ids with the original.
    onDuplicatePipeline?.({ ...p, stages: normalizeStages(stagesForEditing(p.stages || []), { freshIds: true }) });

  return (
    <Section
      flush
      title={t("manage.list.title")}
      description={t("manage.list.description")}
      actions={
        canCreate && onCreatePipeline ? (
          <Button size="sm" onClick={onCreatePipeline}>
            <Plus aria-hidden="true" />
            {t("manage.list.create")}
          </Button>
        ) : !canCreate ? (
          <LockedButton
            variant="default"
            size="sm"
            icon={Plus}
            label={t("manage.list.create_label")}
            requestKey={canManage ? "opportunities:create_deals" : "opportunities:edit_deals"}
            accountId={accountId}
            reason={lockReason}
          >
            {t("manage.list.create")}
          </LockedButton>
        ) : null
      }
    >
      {pipelines.length === 0 ? (
        <EmptyState
          icon={Layers}
          title={t("manage.list.empty")}
          body={t("manage.list.empty_body")}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead className="border-y border-line text-[12px] text-ink-3">
              <tr className="h-9 whitespace-nowrap">
                <th scope="col" className="px-5 font-medium">{t("manage.list.col_pipeline")}</th>
                <th scope="col" className="px-3 font-medium">{t("manage.list.col_stages")}</th>
                <th scope="col" className="px-3 text-right font-medium">{t("manage.list.col_opps")}</th>
                <th scope="col" className="px-3 text-right font-medium">{t("manage.list.col_value")}</th>
                <th scope="col" className="px-5 text-right font-medium"><span className="sr-only">{t("manage.list.col_actions")}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {pipelines.map((p) => {
                const s = stats.get(p.id) || { total: 0, open: 0, openValue: 0 };
                const stages = stagesForEditing(p.stages || []);
                const stagesCount = stages.length;
                const isDefault = Boolean(p.is_default);
                const isSelected = p.id === activePipelineId;
                const deleting = checkingId === p.id;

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
                        {isDefault && <StatusPill tone="neutral" dot={false} className="shrink-0 whitespace-nowrap">{t("manage.list.default")}</StatusPill>}
                        {isSelected && <StatusPill tone="blue" className="shrink-0 whitespace-nowrap">{t("manage.list.on_board")}</StatusPill>}
                      </div>
                      <p className="mt-0.5 text-[12px] text-ink-4 tabular-nums">
                        {t("manage.list.stages", { count: stagesCount })}
                      </p>
                    </td>

                    <td className="px-3">
                      <div className="flex flex-wrap items-center gap-x-1 gap-y-1.5 py-2 text-[12px] text-ink-2">
                        {stages.slice(0, 5).map((st, idx) => (
                          <span key={st.id || idx} className="inline-flex items-center gap-1">
                            {idx > 0 && <ChevronRight aria-hidden="true" className="h-3 w-3 text-ink-4" />}
                            <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-line bg-surface-2 px-1.5 py-0.5">
                              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: st.color }} />
                              {st.name}
                            </span>
                          </span>
                        ))}
                        {stagesCount > 5 && (
                          <span className="pl-1 text-ink-4 tabular-nums">{t("manage.list.more", { n: stagesCount - 5 })}</span>
                        )}
                      </div>
                    </td>

                    <td className="px-3 text-right tabular-nums">
                      <span className="text-ink-2">{s.total}</span>
                      {s.total > 0 && <span className="block text-[11.5px] text-ink-4">{t("manage.list.open", { n: s.open })}</span>}
                    </td>
                    <td className="px-3 text-right font-medium text-ink tabular-nums">
                      {formatCurrency(s.openValue, currency || s.currency || "USD")}
                    </td>

                    <td className="px-5 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center justify-end gap-1">
                        {canManage && onEditPipeline && (
                          <Button variant="ghost" size="sm" onClick={() => onEditPipeline(p)} title={t("manage.list.edit_title")}>
                            <Edit2 aria-hidden="true" className="text-ink-3" />
                            {t("manage.list.edit")}
                          </Button>
                        )}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button aria-label={t("manage.list.more_actions", { name: p.name })} variant="ghost" size="icon" className="h-8 w-8" disabled={deleting}>
                              {deleting ? <Loader2 aria-hidden="true" className="animate-spin" /> : <MoreHorizontal aria-hidden="true" />}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem onClick={() => onSelectPipeline(p.id)} className="gap-2">
                              <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                              {t("manage.list.open_board")}
                            </DropdownMenuItem>
                            {!isDefault && canManage && onSetDefaultPipeline && (
                              <DropdownMenuItem onClick={() => onSetDefaultPipeline(p.id)} className="gap-2">
                                <Star aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                {t("manage.list.set_default")}
                              </DropdownMenuItem>
                            )}
                            {canCreate && onDuplicatePipeline && (
                              <DropdownMenuItem onClick={() => duplicate(p)} className="gap-2">
                                <Copy aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />
                                {t("manage.list.duplicate")}
                              </DropdownMenuItem>
                            )}
                            {!canDelete && pipelines.length > 1 && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  disabled
                                  title={t("manage.list.locked")}
                                  className="cursor-not-allowed gap-2 data-[disabled]:pointer-events-auto"
                                >
                                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                  {t("manage.list.delete")}
                                  <Lock aria-hidden="true" className="ml-auto !size-3 text-ink-4" /><span className="sr-only">{t("manage.list.locked_sr")}</span>
                                </DropdownMenuItem>
                              </>
                            )}
                            {canDelete && pipelines.length > 1 && onDeletePipeline && (
                              <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                  onClick={() => requestDelete(p)}
                                  className="gap-2 text-red-300 focus:bg-red-500/10 focus:text-red-300"
                                >
                                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                                  {t("manage.list.delete")}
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
      {dialog}
    </Section>
  );
}
