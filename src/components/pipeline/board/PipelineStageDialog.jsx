import { useEffect, useMemo, useState } from "react";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";

/**
 * Pick a pipeline and one of its stages. Used to move selected opportunities to another pipeline and to choose
 * where the opportunities of a pipeline go before it is deleted. onSubmit({ pipeline, stage }) may be async.
 */
export default function PipelineStageDialog({
  open,
  onOpenChange,
  title,
  description,
  submitText = "Move",
  pipelines = [],
  danger = false,
  onSubmit
}) {
  const [pipelineId, setPipelineId] = useState("");
  const [stageId, setStageId] = useState("");
  const [saving, setSaving] = useState(false);

  // Reset when the dialog opens (or the list of pipelines really changes, not on every new array).
  const pipelineKey = pipelines.map((p) => p.id).join("|");
  useEffect(() => {
    if (!open) return;
    const first = pipelines.find((p) => p.is_default) || pipelines[0];
    setPipelineId(first?.id || "");
    setStageId(first?.stages?.[0]?.id || "");
    setSaving(false);
  }, [open, pipelineKey]);

  const pipeline = useMemo(() => pipelines.find((p) => p.id === pipelineId) || null, [pipelines, pipelineId]);
  const stage = pipeline?.stages?.find((s) => s.id === stageId) || null;

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!saving) onOpenChange(v); }}
      size="sm"
      title={title}
      description={description}
      submitText={submitText}
      submitting={saving}
      submitDisabled={!pipeline || !stage}
      danger={danger}
      onSubmit={async () => {
        setSaving(true);
        try {
          const ok = await onSubmit?.({ pipeline, stage });
          if (ok !== false) onOpenChange(false);
        } finally {
          setSaving(false);
        }
      }}
    >
      {pipelines.length === 0 ? (
        <p className="text-[13px] text-ink-3">There is no other pipeline to move them to. Create one first.</p>
      ) : (
        <div className="space-y-4">
          <Field label="Pipeline" required>
            <NativeSelect
              value={pipelineId}
              onChange={(e) => {
                const next = pipelines.find((p) => p.id === e.target.value);
                setPipelineId(e.target.value);
                setStageId(next?.stages?.[0]?.id || "");
              }}
              required
            >
              {pipelines.map((p) => <option key={p.id} value={p.id}>{p.name}{p.is_default ? " (default)" : ""}</option>)}
            </NativeSelect>
          </Field>
          <Field label="Stage" required>
            <NativeSelect value={stageId} onChange={(e) => setStageId(e.target.value)} required>
              {(pipeline?.stages || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </NativeSelect>
          </Field>
        </div>
      )}
    </FormDialog>
  );
}
