import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { countDeals } from "@/lib/pipelineOps";
import { followBulkAction, startPipelineJob } from "@/lib/bulkActions";
import { stagesForEditing } from "./stageModel";
import { setDefaultPipelineDirect, deletePipelineDirect, friendlyError } from "./pipelineAdmin";

const plural = (n) => `${n} ${n === 1 ? "opportunity" : "opportunities"}`;

/**
 * Asks where a pipeline's opportunities should go before it is deleted.
 *   pipeline, count (null = unknown), others: the remaining pipelines
 *   onConfirm({ pipeline, stage }) -> Promise (the dialog stays open, busy, until it settles)
 */
export function DeletePipelineDialog({ open, onOpenChange, pipeline, count = null, others = [], onConfirm }) {
  const [destId, setDestId] = useState("");
  const [stageId, setStageId] = useState("");
  const [busy, setBusy] = useState(false);

  const dest = others.find((p) => p.id === destId) || null;
  const destStages = useMemo(() => stagesForEditing(dest?.stages || []), [dest]);
  const othersKey = others.map((p) => p.id).join("|");

  useEffect(() => {
    if (!open) return;
    const first = others.find((p) => p.is_default) || others[0];
    setDestId(first?.id || "");
    setBusy(false);
  }, [open, othersKey]); // others is a new array every render; its ids are what matter

  useEffect(() => {
    setStageId(destStages[0]?.id || destStages[0]?.name || "");
  }, [destStages]);

  if (!pipeline) return null;
  const stage = destStages.find((s) => (s.id || s.name) === stageId) || destStages[0] || null;
  const nextDefault = pipeline.is_default ? dest : null;

  const submit = async () => {
    if (!dest || !stage) return;
    setBusy(true);
    try {
      await onConfirm?.({ pipeline: dest, stage: { ...stage, id: stage.id ?? null } });
      onOpenChange?.(false);
    } catch {
      /* the caller already showed the error */
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!busy) onOpenChange?.(v); }}
      size="md"
      title={`Delete “${pipeline.name || "this pipeline"}”?`}
      description={
        count === null
          ? "This pipeline may still have opportunities. Choose where they should go, then the pipeline is deleted."
          : `${plural(count)} ${count === 1 ? "is" : "are"} in this pipeline. Choose where to move ${count === 1 ? "it" : "them"}, then the pipeline is deleted.`
      }
      submitText={count ? `Move ${plural(count)} & Delete` : "Move & Delete Pipeline"}
      submitting={busy}
      submitDisabled={!dest || !stage}
      danger
      onSubmit={submit}
    >
      <div className="space-y-4">
        <Field label="Move to pipeline" required>
          <NativeSelect value={destId} onChange={(e) => setDestId(e.target.value)} disabled={busy}>
            {others.map((p) => (
              <option key={p.id} value={p.id}>{p.name || "Untitled pipeline"}{p.is_default ? " (default)" : ""}</option>
            ))}
          </NativeSelect>
        </Field>
        <Field label="Stage" required>
          <NativeSelect value={stageId} onChange={(e) => setStageId(e.target.value)} disabled={busy || !destStages.length}>
            {destStages.map((s, i) => (
              <option key={s.id || `${s.name}-${i}`} value={s.id || s.name}>{s.name || `Stage ${i + 1}`}</option>
            ))}
          </NativeSelect>
        </Field>
        {nextDefault && (
          <p className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
            This is your default pipeline. &ldquo;{nextDefault.name}&rdquo; will become the default.
          </p>
        )}
        <p className="text-[12px] text-ink-3">Opportunities keep their value, contact, owner and history. Deleting the pipeline can&apos;t be undone.</p>
      </div>
    </FormDialog>
  );
}

/**
 * Safe pipeline delete for any screen: counts the pipeline's opportunities; none -> a plain confirm; some -> the
 * dialog above, which starts the server job that moves them and then deletes the pipeline (stageJob.js). The last
 * pipeline can't be deleted,
 * and deleting the default makes another pipeline the default first.
 *
 *   const { requestDelete, checkingId, dialog } = usePipelineDelete({ accountId, pipelines, deals, onDeletePipeline, onSetDefaultPipeline, onDeleted });
 *   ... <Button onClick={() => requestDelete(p)} /> ... {dialog}
 *
 * accountId falls back to pipeline.sub_account_id; `deals` (optional) is used for the count only if the server count
 * fails. onDeletePipeline(id, { confirmed: true, moved }) / onSetDefaultPipeline(id) default to direct Firestore
 * writes; onDeletePipeline may resolve false for "not deleted".
 * confirmsDelete: the caller's onDeletePipeline(id) already runs the whole safe flow (count, destination, confirm,
 * new default), so requestDelete just calls it.
 */
export function usePipelineDelete({ accountId = null, pipelines = [], deals = null, onDeletePipeline, onSetDefaultPipeline, onDeleted, confirmsDelete = false } = {}) {
  const [pending, setPending] = useState(null); // { pipeline, count }
  const [checkingId, setCheckingId] = useState(null);

  const others = pending ? pipelines.filter((p) => p.id !== pending.pipeline.id) : [];

  const perform = async (pipeline, dest) => {
    const acc = accountId || pipeline.sub_account_id || null;
    const rest = pipelines.filter((p) => p.id !== pipeline.id);
    try {
      if (dest) {
        // Opportunities to move: a SERVER job moves them all, then deletes the pipeline (and makes the destination the
        // default when this one was). It runs on its own (Bulk Actions tray): closing the window or the tab doesn't
        // stop it, and the pipeline is only deleted once every opportunity is out of it.
        if (!acc) throw new Error("No sub-account selected.");
        const job = await startPipelineJob({ accountId: acc, op: "move_pipeline", pipelineId: pipeline.id, toPipelineId: dest.pipeline.id, toStageId: dest.stage.id, toStage: dest.stage.name, deletePipeline: true });
        toast.success(`Moving the opportunities of “${pipeline.name}” to “${dest.pipeline.name}” › ${dest.stage.name}, then deleting it.`, {
          description: "It runs on the server and shows under Bulk Actions. You can close this window.",
        });
        followBulkAction(job.actionId).then((final) => {
          if (!final) return;
          const n = Number(final.stats?.moved) || 0;
          if (final.pipeline_deleted) {
            toast.success(`Deleted “${pipeline.name}”. Moved ${plural(n)} to “${dest.pipeline.name}” › ${dest.stage.name}.`);
            onDeleted?.(pipeline);
          } else if (final.status !== "cancelled" || final.pipeline_kept) {
            toast.warning(final.pipeline_kept || final.last_error || `“${pipeline.name}” was not deleted.`);
          }
        });
        return;
      }
      // No opportunities: the pipeline is deleted right here (one document).
      if (pipeline.is_default && rest.length) {
        if (onSetDefaultPipeline) await onSetDefaultPipeline(rest[0].id);
        else await setDefaultPipelineDirect(pipelines, rest[0].id, acc);
      }
      const res = onDeletePipeline ? await onDeletePipeline(pipeline.id, { confirmed: true, moved: 0 }) : await deletePipelineDirect(pipeline.id, acc);
      if (res === false) return;
      toast.success(`Deleted “${pipeline.name}”.`);
      onDeleted?.(pipeline);
    } catch (err) {
      console.error("Pipeline delete failed:", err);
      toast.error(friendlyError(err, "Could not delete the pipeline."));
      throw err;
    }
  };

  const requestDelete = async (pipeline) => {
    if (!pipeline?.id) return;
    if (confirmsDelete && onDeletePipeline) {
      setCheckingId(pipeline.id);
      try {
        const res = await onDeletePipeline(pipeline.id);
        if (res !== false) onDeleted?.(pipeline);
      } catch (err) {
        toast.error(friendlyError(err, "Could not delete the pipeline."));
      } finally {
        setCheckingId(null);
      }
      return;
    }
    if (pipelines.length <= 1) {
      toast.error("You need at least one pipeline. Create another one before deleting this.");
      return;
    }
    const acc = accountId || pipeline.sub_account_id || null;
    setCheckingId(pipeline.id);
    let count = null;
    try {
      if (acc) count = await countDeals(acc, pipeline.id);
    } catch (err) {
      console.warn("Could not count the pipeline's opportunities:", err?.message || err);
    }
    if (count === null && Array.isArray(deals)) count = deals.filter((d) => d.pipeline_id === pipeline.id && !d._legacy).length || null;
    setCheckingId(null);

    if (count === 0) {
      const rest = pipelines.filter((p) => p.id !== pipeline.id);
      const ok = await confirmAction({
        title: `Delete “${pipeline.name || "this pipeline"}”?`,
        description: `It has no opportunities.${pipeline.is_default ? ` “${rest[0]?.name}” will become your default pipeline.` : ""} This can't be undone.`,
        confirmText: "Delete Pipeline",
        tone: "danger"
      });
      if (ok) await perform(pipeline, null).catch(() => null);
      return;
    }
    setPending({ pipeline, count });
  };

  const dialog = (
    <DeletePipelineDialog
      open={Boolean(pending)}
      onOpenChange={(v) => { if (!v) setPending(null); }}
      pipeline={pending?.pipeline || null}
      count={pending?.count ?? null}
      others={others}
      onConfirm={(dest) => perform(pending.pipeline, dest)}
    />
  );

  return { requestDelete, checkingId, dialog };
}

export default DeletePipelineDialog;
