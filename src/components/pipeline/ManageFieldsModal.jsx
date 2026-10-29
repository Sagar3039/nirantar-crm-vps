import React from "react";
import CustomizeCardDrawer from "./CustomizeCardDrawer";
import { DEFAULT_CUSTOMIZE_CARD_CONFIG } from "./pipelineConstants";

export default function ManageFieldsModal({
  open,
  onOpenChange,
  cardFields,
  cardConfig = DEFAULT_CUSTOMIZE_CARD_CONFIG,
  onSaveFields
}) {
  return (
    <CustomizeCardDrawer
      open={open}
      onClose={() => onOpenChange?.(false)}
      cardConfig={cardConfig}
      selectedFields={cardFields}
      onApply={(newConfig) => {
        onSaveFields?.(newConfig);
        onOpenChange?.(false);
      }}
    />
  );
}
