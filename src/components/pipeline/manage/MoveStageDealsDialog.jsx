import { useEffect, useState } from "react";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";

/**
 * Asked when a stage that still has opportunities is deleted: where should they go?
 *   count: number of opportunities in the stage (null when it could not be counted)
 *   options: the remaining stages [{ id, name }]
 *   onConfirm(toStageId)
 */
export default function MoveStageDealsDialog({ open, onOpenChange, stageName, count = null, options = [], onConfirm }) {
  const [toId, setToId] = useState("");
  const optionKey = options.map((o) => o.id).join("|");

  useEffect(() => {
    if (open) setToId(options[0]?.id || "");
  }, [open, optionKey]); // options is a new array every render; its ids are what matter

  const what = count === null ? "Opportunities in this stage" : `${count} ${count === 1 ? "opportunity is" : "opportunities are"} in this stage. They`;

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={`Delete “${stageName || "this stage"}”?`}
      description={`${what} will be moved to the stage you pick when you save the pipeline.`}
      submitText={count ? `Move ${count} & Delete Stage` : "Delete Stage"}
      submitDisabled={!toId}
      danger
      onSubmit={() => {
        onConfirm?.(toId);
        onOpenChange?.(false);
      }}
    >
      <Field label="Move opportunities to" required>
        <NativeSelect value={toId} onChange={(e) => setToId(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.name?.trim() || "Untitled stage"}</option>
          ))}
        </NativeSelect>
      </Field>
      <p className="mt-3 text-[12px] text-ink-3">Nothing changes until you press Save. Cancel the pipeline edit to keep the stage.</p>
    </FormDialog>
  );
}
