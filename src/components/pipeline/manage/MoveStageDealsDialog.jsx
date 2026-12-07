import { useEffect, useState } from "react";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";

/**
 * Asked when a stage that still has opportunities is deleted: where should they go?
 *   count: number of opportunities in the stage (null when it could not be counted)
 *   options: the remaining stages [{ id, name }]
 *   onConfirm(toStageId)
 */
export default function MoveStageDealsDialog({ open, onOpenChange, stageName, count = null, options = [], onConfirm }) {
  const { t } = useTranslation("pipeline");
  const [toId, setToId] = useState("");
  const optionKey = options.map((o) => o.id).join("|");

  useEffect(() => {
    if (open) setToId(options[0]?.id || "");
  }, [open, optionKey]); // options is a new array every render; its ids are what matter

  const description = count === null ? t("dialogs.move_stage.desc_unknown") : t("dialogs.move_stage.desc", { count });

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title={t("dialogs.move_stage.title", { name: stageName || t("dialogs.move_stage.this_stage") })}
      description={description}
      submitText={count ? t("dialogs.move_stage.submit_move", { n: count }) : t("dialogs.move_stage.submit")}
      submitDisabled={!toId}
      danger
      onSubmit={() => {
        onConfirm?.(toId);
        onOpenChange?.(false);
      }}
    >
      <Field label={t("dialogs.move_stage.to")} required>
        <NativeSelect value={toId} onChange={(e) => setToId(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>{o.name?.trim() || t("dialogs.move_stage.untitled")}</option>
          ))}
        </NativeSelect>
      </Field>
      <p className="mt-3 text-[12px] text-ink-3">{t("dialogs.move_stage.note")}</p>
    </FormDialog>
  );
}
