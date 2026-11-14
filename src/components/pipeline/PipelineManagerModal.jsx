import { useState, useEffect } from "react";
import {
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Check,
  Layers,
  AlertCircle,
  Loader2,
  FolderPlus
} from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PageTabs, Field } from "@/components/app/kit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { STAGE_COLOR_PALETTE, DEFAULT_PIPELINE_STAGES } from "./pipelineConstants";
import { DEFAULT_LOST_REASONS } from "@/lib/crmModel";
import { toast } from "sonner";

export default function PipelineManagerModal({
  open,
  onOpenChange,
  pipeline = null,
  pipelines = [],
  onSavePipeline,
  onCreatePipeline,
  onDeletePipeline
}) {
  const [activeTab, setActiveTab] = useState("edit"); // "edit" | "create"
  const [name, setName] = useState("");
  const [stages, setStages] = useState([]);
  const [saving, setSaving] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // One reason per line; stored on the pipeline as lost_reasons (empty = the default list).
  const [lostReasonsText, setLostReasonsText] = useState("");

  // New pipeline form
  const [newPipelineName, setNewPipelineName] = useState("");
  const [newPipelineStages, setNewPipelineStages] = useState(DEFAULT_PIPELINE_STAGES);

  useEffect(() => {
    if (open) {
      if (pipeline) {
        setName(pipeline.name || "Sales Pipeline");
        setStages(
          Array.isArray(pipeline.stages) && pipeline.stages.length > 0
            ? pipeline.stages.map((s, idx) => ({
                id: s.id || `stage-${idx}`,
                name: s.name || `Stage ${idx + 1}`,
                order: typeof s.order === "number" ? s.order : idx,
                color: s.color || STAGE_COLOR_PALETTE[idx % STAGE_COLOR_PALETTE.length].value
              }))
            : DEFAULT_PIPELINE_STAGES
        );
      } else {
        setName("Sales Pipeline");
        setStages(DEFAULT_PIPELINE_STAGES);
      }
      setLostReasonsText((Array.isArray(pipeline?.lost_reasons) && pipeline.lost_reasons.length ? pipeline.lost_reasons : DEFAULT_LOST_REASONS).join("\n"));
      setActiveTab(pipeline ? "edit" : "create");
      setNewPipelineName("");
      setNewPipelineStages(DEFAULT_PIPELINE_STAGES);
      setShowDeleteConfirm(false);
    }
  }, [open, pipeline]);

  // Stage Manipulation for active pipeline
  const handleAddStage = () => {
    const nextOrder = stages.length;
    const color = STAGE_COLOR_PALETTE[nextOrder % STAGE_COLOR_PALETTE.length].value;
    setStages((prev) => [
      ...prev,
      {
        id: `stage-${Date.now()}`,
        name: `New Stage ${nextOrder + 1}`,
        order: nextOrder,
        color
      }
    ]);
  };

  const handleUpdateStageName = (index, newName) => {
    setStages((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], name: newName };
      return next;
    });
  };

  const handleUpdateStageColor = (index, newColor) => {
    setStages((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], color: newColor };
      return next;
    });
  };

  const handleMoveStage = (index, direction) => {
    const targetIndex = direction === "up" ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= stages.length) return;

    setStages((prev) => {
      const next = [...prev];
      const temp = next[index];
      next[index] = next[targetIndex];
      next[targetIndex] = temp;
      return next.map((s, i) => ({ ...s, order: i }));
    });
  };

  const handleDeleteStage = (index) => {
    if (stages.length <= 1) {
      toast.error("A pipeline must have at least one stage");
      return;
    }
    setStages((prev) => prev.filter((_, i) => i !== index).map((s, i) => ({ ...s, order: i })));
  };

  // Save changes to current pipeline
  const handleSaveCurrent = async (e) => {
    e?.preventDefault();
    if (!name.trim()) {
      toast.error("Pipeline name cannot be empty");
      return;
    }
    if (stages.length === 0) {
      toast.error("Pipeline must have at least one stage");
      return;
    }

    setSaving(true);
    try {
      const updatedStages = stages.map((s, i) => ({
        id: s.id,
        name: s.name.trim() || `Stage ${i + 1}`,
        order: i,
        color: s.color || "#3b82f6"
      }));

      const reasons = Array.from(new Set(lostReasonsText.split("\n").map((r) => r.trim()).filter(Boolean))).slice(0, 30);
      await onSavePipeline?.({
        id: pipeline?.id,
        name: name.trim(),
        stages: updatedStages,
        lost_reasons: reasons
      });

      toast.success("Pipeline stages updated successfully");
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error updating pipeline:", err);
      toast.error("Failed to update pipeline");
    } finally {
      setSaving(false);
    }
  };

  // Create new pipeline
  const handleCreateNew = async (e) => {
    e?.preventDefault();
    if (!newPipelineName.trim()) {
      toast.error("Please enter a name for the new pipeline");
      return;
    }

    setSaving(true);
    try {
      const formattedStages = newPipelineStages.map((s, i) => ({
        id: s.id,
        name: s.name.trim() || `Stage ${i + 1}`,
        order: i,
        color: s.color || "#3b82f6"
      }));

      await onCreatePipeline?.({
        name: newPipelineName.trim(),
        stages: formattedStages,
        is_default: false
      });

      toast.success(`Created pipeline "${newPipelineName.trim()}"`);
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error creating pipeline:", err);
      toast.error("Failed to create pipeline");
    } finally {
      setSaving(false);
    }
  };

  // Delete pipeline
  const handleDeletePipeline = async () => {
    if (pipelines.length <= 1) {
      toast.error("Cannot delete the only remaining pipeline");
      return;
    }
    if (!pipeline?.id) return;

    setSaving(true);
    try {
      await onDeletePipeline?.(pipeline.id);
      toast.success("Pipeline deleted");
      onOpenChange?.(false);
    } catch (err) {
      console.error("Error deleting pipeline:", err);
      toast.error("Failed to delete pipeline");
    } finally {
      setSaving(false);
    }
  };

  const iconBtn = "h-7 w-7 rounded-md text-ink-4 hover:bg-surface-3 hover:text-ink";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-2xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 pt-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Manage Pipelines</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            Set the stage order, names and colours, or create a new pipeline.
          </DialogDescription>
          <PageTabs
            size="sm"
            className="mt-3 border-b-0"
            value={activeTab}
            onChange={setActiveTab}
            items={[
              { key: "edit", label: "Edit Pipeline", icon: Layers },
              { key: "create", label: "New Pipeline", icon: FolderPlus }
            ]}
          />
        </div>

        {activeTab === "edit" ? (
          <form onSubmit={handleSaveCurrent} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              <Field label="Pipeline Name" required>
                <Input
                  required
                  autoComplete="off"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Sales Pipeline"
                />
              </Field>

              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[12.5px] font-medium text-ink-2">
                    Stages <span className="tabular-nums text-ink-4">{stages.length}</span>
                  </p>
                  <p className="text-[12px] text-ink-3">Deals progress left to right on the board.</p>
                </div>

                <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                  {stages.map((stage, idx) => (
                    <li key={stage.id || idx} className="flex h-11 items-center gap-2 px-2.5">
                      <span className="w-5 shrink-0 text-center text-[12px] tabular-nums text-ink-4">{idx + 1}</span>

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label={`Change colour for ${stage.name || `stage ${idx + 1}`}`}
                            title="Change stage colour"
                            className="grid h-6 w-6 shrink-0 place-items-center rounded-md border border-line-2 transition-colors hover:border-ink-4"
                          >
                            <span aria-hidden="true" className="h-3 w-3 rounded-full" style={{ backgroundColor: stage.color }} />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="grid w-44 grid-cols-4 gap-1 p-2">
                          {STAGE_COLOR_PALETTE.map((c) => (
                            <button
                              key={c.value}
                              type="button"
                              aria-label={c.name}
                              aria-pressed={stage.color === c.value}
                              title={c.name}
                              onClick={() => handleUpdateStageColor(idx, c.value)}
                              className="grid h-8 w-8 place-items-center rounded-lg border border-line transition-colors hover:border-line-2 hover:bg-surface-3"
                            >
                              <span aria-hidden="true" className="grid h-4 w-4 place-items-center rounded-full" style={{ backgroundColor: c.value }}>
                                {stage.color === c.value && <Check aria-hidden="true" className="h-3 w-3 text-white" />}
                              </span>
                            </button>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>

                      <Input
                        aria-label={`Stage ${idx + 1} name`}
                        autoComplete="off"
                        value={stage.name}
                        onChange={(e) => handleUpdateStageName(idx, e.target.value)}
                        placeholder="Stage name"
                        className="h-8 flex-1"
                      />

                      <div className="flex shrink-0 items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Move stage up"
                          title="Move stage up"
                          disabled={idx === 0}
                          onClick={() => handleMoveStage(idx, "up")}
                          className={iconBtn}
                        >
                          <ArrowUp aria-hidden="true" className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Move stage down"
                          title="Move stage down"
                          disabled={idx === stages.length - 1}
                          onClick={() => handleMoveStage(idx, "down")}
                          className={iconBtn}
                        >
                          <ArrowDown aria-hidden="true" className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label="Delete stage"
                          title="Delete stage"
                          disabled={stages.length <= 1}
                          onClick={() => handleDeleteStage(idx)}
                          className="h-7 w-7 rounded-md text-ink-4 hover:bg-red-500/10 hover:text-red-300"
                        >
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ol>

                <Button type="button" variant="ghost" size="sm" onClick={handleAddStage} className="text-ink-2">
                  <Plus aria-hidden="true" />
                  Add Stage
                </Button>
              </div>

              <Field label="Lost Reasons" hint="One per line. Shown when an opportunity is marked Lost.">
                <textarea
                  rows={5}
                  value={lostReasonsText}
                  onChange={(e) => setLostReasonsText(e.target.value)}
                  className="w-full rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] leading-5 text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
                />
              </Field>

              {showDeleteConfirm && (
                <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-3.5 py-3">
                  <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-red-400" />
                  <p className="min-w-0 flex-1 text-[12.5px] text-red-200">
                    Delete &ldquo;{name}&rdquo;? Its deals stay in the database.
                  </p>
                  <div className="flex items-center gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => setShowDeleteConfirm(false)}>
                      Keep Pipeline
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleDeletePipeline}
                      disabled={saving}
                      className="bg-red-600 text-white hover:bg-red-500"
                    >
                      Delete Pipeline
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <div className="mr-auto">
                {pipelines.length > 1 && !showDeleteConfirm && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-red-300 hover:bg-red-500/10 hover:text-red-300"
                  >
                    <Trash2 aria-hidden="true" />
                    Delete Pipeline
                  </Button>
                )}
              </div>
              <Button type="button" variant="outline" onClick={() => onOpenChange?.(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={saving || !name.trim() || stages.length === 0}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? "Saving…" : "Save Pipeline"}
              </Button>
            </div>
          </form>
        ) : (
          <form onSubmit={handleCreateNew} className="flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
              <Field label="Pipeline Name" required>
                <Input
                  required
                  autoComplete="off"
                  value={newPipelineName}
                  onChange={(e) => setNewPipelineName(e.target.value)}
                  placeholder="e.g. Client Onboarding or Renewals"
                />
              </Field>

              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[12.5px] font-medium text-ink-2">
                    Default Stages <span className="tabular-nums text-ink-4">{newPipelineStages.length}</span>
                  </p>
                  <p className="text-[12px] text-ink-3">Rename or reorder them after you create the pipeline.</p>
                </div>
                <ol className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface-1">
                  {newPipelineStages.map((st, idx) => (
                    <li key={idx} className="flex h-10 items-center gap-2.5 px-3 text-[13px]">
                      <span className="w-5 shrink-0 text-center text-[12px] tabular-nums text-ink-4">{idx + 1}</span>
                      <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: st.color }} />
                      <span className="truncate text-ink-2">{st.name}</span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3">
              <Button type="button" variant="outline" onClick={() => setActiveTab("edit")}>
                Back to Edit
              </Button>
              <Button type="submit" disabled={saving || !newPipelineName.trim()}>
                {saving && <Loader2 aria-hidden="true" className="animate-spin" />}
                {saving ? "Creating…" : "Create Pipeline"}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
