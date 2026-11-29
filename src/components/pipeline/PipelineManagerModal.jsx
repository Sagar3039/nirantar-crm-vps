import { useEffect, useMemo, useState } from "react";
import { Trash2, Layers, Loader2, FolderPlus } from "lucide-react";
import { doc, getDoc } from "firebase/firestore";
import { toast } from "sonner";
import { db } from "@/lib/firebase";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import { PageTabs, Field, NativeSelect } from "@/components/app/kit";
import { lostReasonsFor, accountLostReasons, pipelineLostReasonsToSave } from "@/lib/crmModel";
import {
  normalizeStages,
  validateStages,
  newStageId,
  defaultStageProbability,
  countDeals
} from "@/lib/pipelineOps";
import { followBulkAction, startPipelineJob } from "@/lib/bulkActions";
import { usesPgOpportunities } from "@/lib/opportunitiesApi";
import StageEditor from "./manage/StageEditor";
import LostReasonsEditor from "./manage/LostReasonsEditor";
import MoveStageDealsDialog from "./manage/MoveStageDealsDialog";
import { usePipelineDelete } from "./manage/DeletePipelineDialog";
import { friendlyError } from "./manage/pipelineAdmin";
import {
  PIPELINE_TEMPLATES,
  colorForIndex,
  stagesForEditing,
  stagesForSave,
  stageChanges,
  addStageMove,
  isMoveTarget
} from "./manage/stageModel";

const plural = (n) => `${n} ${n === 1 ? "opportunity" : "opportunities"}`;

/** Draft for editing a saved pipeline. Stages keep their ids (deals point at them); missing ids are filled in. */
function editDraft(pipeline, subAccount) {
  const saved = stagesForEditing(normalizeStages(stagesForEditing(pipeline?.stages || [])));
  const own = Array.isArray(pipeline?.lost_reasons) && pipeline.lost_reasons.some((r) => String(r || "").trim());
  return {
    name: pipeline?.name || "",
    saved,
    stages: saved.map((s) => ({ ...s })),
    lostCustom: own,
    lostText: lostReasonsFor(pipeline, subAccount).join("\n"),
    lostTouched: false,
    moves: []
  };
}

/** Draft for a new pipeline, built from a template with fresh stage ids (never the template's / another pipeline's). */
function createDraft(templateKey = PIPELINE_TEMPLATES[0].key, subAccount = null, name = "") {
  const template = PIPELINE_TEMPLATES.find((t) => t.key === templateKey) || PIPELINE_TEMPLATES[0];
  return {
    name,
    template: template.key,
    saved: [],
    stages: stagesForEditing(normalizeStages(template.stages, { freshIds: true })),
    lostCustom: false,
    lostText: accountLostReasons(subAccount).join("\n"),
    lostTouched: false,
    moves: []
  };
}

/**
 * Create or edit a pipeline: name, stages (name, colour, win chance, stale-after days, chart toggles, order), lost
 * reasons, and delete. Used by the Opportunities board and Settings > Opportunities & Pipelines.
 *
 *   mode: "create" | "edit". Create when mode === "create" or there is no pipeline. Without `mode` (older callers)
 *         the dialog shows Edit / New tabs as before.
 *   accountId, subAccount: optional; fall back to pipeline.sub_account_id and a SubAccount read.
 *   onSavePipeline({ id, name, stages, lost_reasons }), onCreatePipeline({ name, stages, is_default, lost_reasons }),
 *   onDeletePipeline(id), onSetDefaultPipeline(id): may throw; this dialog shows the messages.
 *   confirmsDelete: onDeletePipeline already runs the whole safe delete (destination, confirm, new default); the
 *   Delete button then just calls it. Otherwise this dialog moves the opportunities first (usePipelineDelete).
 */
export default function PipelineManagerModal({
  open,
  onOpenChange,
  pipeline = null,
  pipelines = [],
  mode,
  accountId = null,
  subAccount = null,
  onSavePipeline,
  onCreatePipeline,
  onDeletePipeline,
  onSetDefaultPipeline,
  confirmsDelete = false,
  canDelete = true
}) {
  const forceCreate = mode === "create" || !pipeline;
  const showTabs = !mode && Boolean(pipeline);
  const acc = accountId || pipeline?.sub_account_id || pipelines.find((p) => p.sub_account_id)?.sub_account_id || null;

  const [view, setView] = useState(forceCreate ? "create" : "edit");
  const [drafts, setDrafts] = useState({ edit: null, create: null });
  const [loadedAccount, setLoadedAccount] = useState(null);
  const [saving, setSaving] = useState(false);
  const [checkingStageId, setCheckingStageId] = useState(null);
  const [stageDelete, setStageDelete] = useState(null); // { stage, saved, count }

  const account = subAccount || loadedAccount;
  const inherited = useMemo(() => accountLostReasons(account), [account]);

  // Fresh drafts each time the dialog opens (or the pipeline being edited changes).
  useEffect(() => {
    if (!open) return;
    setView(forceCreate ? "create" : "edit");
    setDrafts({ edit: pipeline ? editDraft(pipeline, account) : null, create: createDraft(undefined, account) });
    setStageDelete(null);
    setSaving(false);
    // account is applied separately below so a late SubAccount read does not wipe edits
  }, [open, pipeline?.id, forceCreate]);

  // Read the SubAccount (for the account's lost reasons) when the caller did not pass it.
  useEffect(() => {
    if (!open || subAccount || !acc) return undefined;
    let cancelled = false;
    getDoc(doc(db, "SubAccount", acc))
      .then((snap) => { if (!cancelled && snap.exists()) setLoadedAccount({ id: snap.id, ...snap.data() }); })
      .catch(() => null);
    return () => { cancelled = true; };
  }, [open, subAccount, acc]);

  // When the account's list arrives after opening, refresh the pre-filled reasons the person has not touched.
  useEffect(() => {
    if (!open || !account) return;
    setDrafts((prev) => {
      const next = { ...prev };
      if (prev.edit && !prev.edit.lostTouched) next.edit = { ...prev.edit, lostText: lostReasonsFor(pipeline, account).join("\n") };
      if (prev.create && !prev.create.lostTouched) next.create = { ...prev.create, lostText: accountLostReasons(account).join("\n") };
      return next;
    });
  }, [open, account]);

  const { requestDelete, checkingId, dialog: deleteDialog } = usePipelineDelete({
    accountId: acc,
    pipelines,
    onDeletePipeline,
    onSetDefaultPipeline,
    confirmsDelete,
    onDeleted: () => onOpenChange?.(false)
  });

  const draft = drafts[view];
  const patchDraft = (patch) => setDrafts((prev) => ({ ...prev, [view]: { ...prev[view], ...patch } }));

  const addStage = () => {
    const n = draft.stages.length;
    patchDraft({
      stages: [
        ...draft.stages,
        { id: newStageId(), name: `New Stage ${n + 1}`, order: n, color: colorForIndex(n), probability: "", rot_days: "", show_in_funnel: true, show_in_pie: true }
      ]
    });
  };

  // By id, not index: the list may have changed while the stage's opportunities were being counted.
  const removeStage = (stageId, move = null) => {
    setDrafts((prev) => {
      const d = prev[view];
      const moves = move ? addStageMove(d.moves, move) : d.moves;
      return { ...prev, [view]: { ...d, stages: d.stages.filter((s) => s.id !== stageId), moves } };
    });
  };

  // Deleting a stage: a saved stage with opportunities (or one other deleted stages' deals are headed to) asks
  // where they should go; the move happens on Save.
  const deleteStage = async (index) => {
    const stage = draft.stages[index];
    if (!stage || draft.stages.length <= 1) return;
    const saved = view === "edit" ? draft.saved.find((s) => s.id === stage.id) || null : null;
    let count = 0;
    if (saved && pipeline?.id && acc) {
      setCheckingStageId(stage.id);
      try {
        count = await countDeals(acc, pipeline.id, saved);
      } catch (err) {
        console.warn("Could not count the stage's opportunities:", err?.message || err);
        count = null;
      } finally {
        setCheckingStageId(null);
      }
    }
    const incoming = isMoveTarget(draft.moves, stage.id);
    if (count === 0 && !incoming) {
      removeStage(stage.id, { removedId: stage.id, from: null, toId: null });
      return;
    }
    const pendingIn = draft.moves.filter((m) => m.toId === stage.id).reduce((n, m) => n + (m.count || 0), 0);
    setStageDelete({ stage, saved, count: count === null ? null : count + pendingIn });
  };

  const confirmStageDelete = (toId) => {
    if (!stageDelete) return;
    const { stage, saved, count } = stageDelete;
    removeStage(stage.id, { removedId: stage.id, from: saved, toId, count });
    setStageDelete(null);
  };

  const lostReasonsToSave = () => pipelineLostReasonsToSave({ custom: draft.lostCustom, reasons: draft.lostText }, account);

  const handleSaveEdit = async () => {
    const name = draft.name.trim();
    if (!name) return toast.error("Give the pipeline a name.");
    const stages = normalizeStages(stagesForSave(draft.stages));
    const problem = validateStages(stages);
    if (problem) return toast.error(problem);

    setSaving(true);
    try {
      // 1. The opportunities of deleted stages, and the name of renamed stages on opportunities: one SERVER job
      //    (functions/src/opportunities/stageJob.js), started before the pipeline is saved so a refusal saves nothing.
      //    It runs on its own (Bulk Actions tray): closing this window or the tab doesn't stop it.
      const { renamed } = stageChanges(draft.saved, stages);
      const moves = draft.moves.map((m) => {
        const to = stages.find((s) => s.id === m.toId) || stages[0];
        return { from: { id: m.from.id, name: m.from.name }, to: { id: to.id, name: to.name } };
      });
      let job = null;
      // PostgreSQL: the save itself carries the moves (PATCH .../pipelines/:id { moves }); the server starts the job in
      // the same transaction and answers its actionId.
      if ((moves.length || renamed.length) && acc && pipeline?.id && !usesPgOpportunities(acc)) {
        job = await startPipelineJob({
          accountId: acc, op: "stage_changes", pipelineId: pipeline.id, moves,
          renamed: renamed.map((r) => ({ before: { id: r.before.id, name: r.before.name }, after: { id: r.after.id, name: r.after.name } })),
          savedIds: draft.saved.map((s) => s.id),
        });
      }
      // 2. Save the pipeline.
      const saved = await onSavePipeline?.({ id: pipeline.id, name, stages, lost_reasons: lostReasonsToSave(), ...(usesPgOpportunities(acc) ? { moves } : {}) });
      if (!job && saved?.actionId) job = { actionId: saved.actionId };
      if (job?.actionId) {
        toast.success(moves.length ? "Pipeline saved. Moving the opportunities of deleted stages on the server." : "Pipeline saved. Updating the stage name on its opportunities on the server.", {
          description: "Follow it under Bulk Actions. You can close this window.",
        });
        followBulkAction(job.actionId).then((final) => {
          if (!final) return;
          if (final.status === "completed") {
            toast.success(moves.length ? `Moved ${plural(Number(final.stats?.moved) || 0)} out of deleted stages.` : `Stage name updated on ${plural(Number(final.stats?.renamed) || 0)}.`);
          } else if (final.status !== "cancelled") {
            toast.warning(`Some opportunities were not updated: ${final.last_error || "see Bulk Actions for which ones"}`);
          }
        });
      } else {
        toast.success("Pipeline saved");
      }
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error saving pipeline:", err);
      toast.error(friendlyError(err, "Could not save the pipeline."));
    } finally {
      setSaving(false);
    }
  };

  const handleCreate = async () => {
    const name = draft.name.trim();
    if (!name) return toast.error("Give the new pipeline a name.");
    const stages = normalizeStages(stagesForSave(draft.stages), { freshIds: true });
    const problem = validateStages(stages);
    if (problem) return toast.error(problem);
    if (pipelines.some((p) => String(p.name || "").trim().toLowerCase() === name.toLowerCase())) {
      return toast.error(`A pipeline called “${name}” already exists. Pick another name.`);
    }

    setSaving(true);
    try {
      await onCreatePipeline?.({ name, stages, is_default: false, lost_reasons: lostReasonsToSave() });
      toast.success(`Created pipeline “${name}”`);
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error creating pipeline:", err);
      toast.error(friendlyError(err, "Could not create the pipeline."));
    } finally {
      setSaving(false);
    }
  };

  const onSubmit = (e) => {
    e.preventDefault();
    if (saving || !draft) return;
    if (view === "edit") handleSaveEdit();
    else handleCreate();
  };

  const isEdit = view === "edit";
  const busy = saving || Boolean(checkingId);
  const stageOptions = stageDelete ? draft.stages.filter((s) => s.id !== stageDelete.stage.id).map((s) => ({ id: s.id, name: s.name })) : [];

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange?.(v); }}>
      <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 pt-4 pr-12 pb-3">
          <DialogTitle className="text-[15px] font-semibold text-ink">
            {showTabs ? "Manage Pipelines" : isEdit ? `Edit “${pipeline?.name || "Pipeline"}”` : "New Pipeline"}
          </DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {isEdit
              ? "Rename stages, change their order and colours, and set how the forecast and charts treat them."
              : "Name the pipeline and set up its stages. You can change everything later."}
          </DialogDescription>
          {showTabs && (
            <PageTabs
              size="sm"
              className="mt-3 border-b-0"
              value={view}
              onChange={setView}
              items={[
                { key: "edit", label: "Edit Pipeline", icon: Layers },
                { key: "create", label: "New Pipeline", icon: FolderPlus }
              ]}
            />
          )}
        </div>

        {draft ? (
          <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              <div className={isEdit ? "" : "grid gap-4 sm:grid-cols-2"}>
                <Field label="Pipeline Name" required>
                  <Input
                    required
                    autoComplete="off"
                    maxLength={80}
                    value={draft.name}
                    onChange={(e) => patchDraft({ name: e.target.value })}
                    placeholder={isEdit ? "e.g. Sales Pipeline" : "e.g. Client Onboarding or Renewals"}
                    disabled={saving}
                  />
                </Field>
                {!isEdit && (
                  <Field label="Start from" hint="Replaces the stages below.">
                    <NativeSelect
                      value={draft.template}
                      disabled={saving}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, create: { ...createDraft(e.target.value, account, prev.create.name), lostCustom: prev.create.lostCustom, lostText: prev.create.lostText, lostTouched: prev.create.lostTouched } }))}
                    >
                      {PIPELINE_TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                    </NativeSelect>
                  </Field>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[12.5px] font-medium text-ink-2">
                    Stages <span className="tabular-nums text-ink-4">{draft.stages.length}</span>
                  </p>
                  <p className="text-[12px] text-ink-3">Deals move left to right on the board.</p>
                </div>
                <StageEditor
                  stages={draft.stages}
                  onChange={(stages) => patchDraft({ stages })}
                  onAdd={addStage}
                  onDelete={deleteStage}
                  defaultProbability={defaultStageProbability}
                  busyStageId={checkingStageId}
                  disabled={saving}
                />
                {isEdit && draft.moves.length > 0 && (
                  <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
                    When you save, opportunities in {draft.moves.length === 1 ? "the deleted stage" : `${draft.moves.length} deleted stages`} move to the stage you picked.
                  </p>
                )}
              </div>

              <LostReasonsEditor
                idPrefix={`lost-${view}`}
                custom={draft.lostCustom}
                text={draft.lostText}
                inherited={inherited}
                disabled={saving}
                onChange={(p) => patchDraft({ ...("custom" in p ? { lostCustom: p.custom } : {}), ...("text" in p ? { lostText: p.text } : {}), lostTouched: true })}
              />
            </div>

            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <div className="mr-auto">
                {canDelete && isEdit && pipeline?.id && pipelines.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => requestDelete(pipeline)}
                    className="text-red-300 hover:bg-red-500/10 hover:text-red-300"
                  >
                    {checkingId ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                    Delete Pipeline
                  </Button>
                )}
                {!canDelete && isEdit && pipeline?.id && pipelines.length > 1 && (
                  <LockedButton variant="ghost" size="sm" icon={Trash2} label="Delete pipelines" requestKey="opportunities:delete_deals" accountId={acc}>
                    Delete Pipeline
                  </LockedButton>
                )}
              </div>
              <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange?.(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy || !draft.name.trim() || draft.stages.length === 0}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {isEdit ? (saving ? "Saving…" : "Save Pipeline") : saving ? "Creating…" : "Create Pipeline"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-1 items-center justify-center px-5 py-10 text-[13px] text-ink-3">
            <Loader2 aria-hidden="true" className="mr-2 h-4 w-4 animate-spin" />
            Loading…
          </div>
        )}

        <MoveStageDealsDialog
          open={Boolean(stageDelete)}
          onOpenChange={(v) => { if (!v) setStageDelete(null); }}
          stageName={stageDelete?.stage?.name}
          count={stageDelete?.count ?? null}
          options={stageOptions}
          onConfirm={confirmStageDelete}
        />
        {deleteDialog}
      </DialogContent>
    </Dialog>
  );
}
