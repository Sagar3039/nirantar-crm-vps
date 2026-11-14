import { useState, useEffect } from "react";
import {
  Settings,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Palette,
  Check,
  Layers,
  AlertCircle,
  Loader2,
  FolderPlus
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from "@/components/ui/dropdown-menu";
import { STAGE_COLOR_PALETTE, DEFAULT_PIPELINE_STAGES } from "./pipelineConstants";
import { cn } from "@/lib/utils";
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
      setActiveTab("edit");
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

      await onSavePipeline?.({
        id: pipeline?.id,
        name: name.trim(),
        stages: updatedStages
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto rounded-xl z-50 p-6">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-primary/10 text-primary">
              <Settings aria-hidden="true" className="w-5 h-5" />
            </div>
            <div>
              <DialogTitle className="text-lg font-semibold text-foreground">
                Pipeline & Stage Manager
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                Configure stage sequence, names, and color tags
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2 border-b border-border/60 pb-3 pt-1">
          <button
            type="button"
            onClick={() => setActiveTab("edit")}
            className={cn(
              "px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition",
              activeTab === "edit"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <Layers aria-hidden="true" className="w-3.5 h-3.5" />
            <span>Edit Current Pipeline</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("create")}
            className={cn(
              "px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition",
              activeTab === "create"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground hover:bg-muted"
            )}
          >
            <FolderPlus aria-hidden="true" className="w-3.5 h-3.5" />
            <span>+ Create New Pipeline</span>
          </button>
        </div>

        {activeTab === "edit" ? (
          <form onSubmit={handleSaveCurrent} className="space-y-4 pt-1">
            {/* Pipeline Name */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">Pipeline Name</Label>
              <Input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Sales Pipeline"
                className="rounded-xl text-sm font-semibold"
              />
            </div>

            {/* Stages List */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-foreground">
                  Stages ({stages.length})
                </Label>
                <span className="text-[11px] text-muted-foreground">
                  Deals progress left to right
                </span>
              </div>

              <div className="space-y-2 border border-border/60 rounded-xl p-2 bg-muted/20 divide-y divide-border/40">
                {stages.map((stage, idx) => (
                  <div
                    key={stage.id || idx}
                    className="flex items-center gap-2 pt-2 first:pt-0 pb-1"
                  >
                    {/* Order index pill */}
                    <span className="w-5 h-5 rounded-full bg-muted flex items-center justify-center text-[10px] font-semibold text-muted-foreground shrink-0">
                      {idx + 1}
                    </span>

                    {/* Color picker dropdown */}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button aria-label="Change stage color"
                          type="button"
                          className="w-7 h-7 rounded-lg border border-border/60 flex items-center justify-center shrink-0 hover:scale-105 transition-transform"
                          style={{ backgroundColor: stage.color }}
                          title="Change stage color"
                        >
                          <Palette aria-hidden="true" className="w-3 h-3 text-white drop-shadow-sm opacity-80" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start" className="p-2 grid grid-cols-4 gap-1.5 w-48 z-50">
                        {STAGE_COLOR_PALETTE.map((c) => (
                          <button
                            key={c.value}
                            type="button"
                            onClick={() => handleUpdateStageColor(idx, c.value)}
                            className="w-8 h-8 rounded-lg flex items-center justify-center border border-border/40 hover:scale-110 transition-transform"
                            style={{ backgroundColor: c.value }}
                            title={c.name}
                          >
                            {stage.color === c.value && (
                              <Check aria-hidden="true" className="w-4 h-4 text-white drop-shadow-sm" />
                            )}
                          </button>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>

                    {/* Stage Name Input */}
                    <Input
                      value={stage.name}
                      onChange={(e) => handleUpdateStageName(idx, e.target.value)}
                      placeholder="Stage Name"
                      className="rounded-lg text-xs font-medium h-8 flex-1"
                    />

                    {/* Move Up / Down Buttons */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      <Button aria-label="Move stage up"
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={idx === 0}
                        onClick={() => handleMoveStage(idx, "up")}
                        className="h-7 w-7 rounded-md text-muted-foreground hover:text-foreground"
                        title="Move stage up"
                      >
                        <ArrowUp aria-hidden="true" className="w-3.5 h-3.5" />
                      </Button>
                      <Button aria-label="Move stage down"
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={idx === stages.length - 1}
                        onClick={() => handleMoveStage(idx, "down")}
                        className="h-7 w-7 rounded-md text-muted-foreground hover:text-foreground"
                        title="Move stage down"
                      >
                        <ArrowDown aria-hidden="true" className="w-3.5 h-3.5" />
                      </Button>

                      {/* Delete button */}
                      <Button aria-label="Delete stage"
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={stages.length <= 1}
                        onClick={() => handleDeleteStage(idx)}
                        className="h-7 w-7 rounded-md text-muted-foreground hover:text-destructive"
                        title="Delete stage"
                      >
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Add Stage Button */}
              <Button
                type="button"
                variant="outline"
                onClick={handleAddStage}
                className="w-full rounded-xl text-xs gap-1.5 border-dashed border-border hover:border-primary hover:text-primary"
              >
                <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                <span>Add Another Stage</span>
              </Button>
            </div>

            {/* Delete Confirmation Box */}
            {showDeleteConfirm && (
              <div className="p-3.5 rounded-xl border border-destructive/30 bg-destructive/10 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-destructive">
                  <AlertCircle aria-hidden="true" className="w-4 h-4 shrink-0" />
                  <span>
                    Are you sure you want to delete &ldquo;{name}&rdquo;? Active deals will remain in the database.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={handleDeletePipeline}
                    disabled={saving}
                    className="rounded-lg h-7 text-xs"
                  >
                    Confirm Delete Pipeline
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowDeleteConfirm(false)}
                    className="rounded-lg h-7 text-xs"
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {/* Footer */}
            <DialogFooter className="pt-4 flex-row justify-between items-center gap-2">
              <div>
                {pipelines.length > 1 && !showDeleteConfirm && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setShowDeleteConfirm(true)}
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive rounded-xl text-xs gap-1.5"
                  >
                    <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Delete Pipeline</span>
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenChange?.(false)}
                  className="rounded-xl text-xs"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={saving || !name.trim() || stages.length === 0}
                  className="rounded-xl text-xs font-semibold gap-1.5"
                >
                  {saving ? (
                    <>
                      <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
                      <span>Saving…</span>
                    </>
                  ) : (
                    <span>Save Pipeline Changes</span>
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        ) : (
          /* Create New Pipeline Form */
          <form onSubmit={handleCreateNew} className="space-y-4 pt-1">
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-foreground">New Pipeline Name *</Label>
              <Input
                required
                value={newPipelineName}
                onChange={(e) => setNewPipelineName(e.target.value)}
                placeholder="e.g. Client Onboarding or Renewals"
                className="rounded-xl text-sm font-semibold"
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-semibold text-foreground">
                Default Stages ({newPipelineStages.length})
              </Label>
              <div className="space-y-1.5 border border-border/60 rounded-xl p-3 bg-muted/20">
                {newPipelineStages.map((st, idx) => (
                  <div key={idx} className="flex items-center gap-2 text-xs">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: st.color }}
                    />
                    <span className="font-semibold text-foreground">{st.name}</span>
                  </div>
                ))}
              </div>
            </div>

            <DialogFooter className="pt-4 gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setActiveTab("edit")}
                className="rounded-xl text-xs"
              >
                Back to Edit
              </Button>
              <Button
                type="submit"
                disabled={saving || !newPipelineName.trim()}
                className="rounded-xl text-xs font-semibold gap-1.5"
              >
                {saving ? (
                  <>
                    <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
                    <span>Creating…</span>
                  </>
                ) : (
                  <span>Create Pipeline</span>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
