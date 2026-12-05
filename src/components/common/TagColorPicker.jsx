import React, { useState } from "react";
import { Check, Pipette } from "lucide-react";
import { cn } from "@/lib/utils";
import { TAG_COLOR_PALETTES, DEFAULT_TAG_COLOR } from "@/utils/tagColors";
import TagBadge from "./TagBadge";
import { useTranslation } from "@/i18n/react";

export default function TagColorPicker({
  value = DEFAULT_TAG_COLOR,
  onChange,
  tagName = "Preview Tag",
  parentName = "",
  showPreview = true,
  className = "",
}) {
  const { t } = useTranslation("common");
  const [customHex, setCustomHex] = useState(value);

  const handleSelectColor = (hex) => {
    onChange?.(hex);
    setCustomHex(hex);
  };

  const handleCustomHexChange = (e) => {
    let val = e.target.value;
    if (!val.startsWith("#")) val = "#" + val;
    setCustomHex(val);
    if (/^#[0-9A-F]{6}$/i.test(val)) {
      onChange?.(val);
    }
  };

  return (
    <div className={cn("space-y-3", className)}>
      {/* Live Preview */}
      {showPreview && (
        <div className="flex items-center justify-between p-2.5 bg-surface-2 border border-line rounded-lg">
          <span className="text-[11px] font-medium text-ink-3 uppercase tracking-wider">{t("tags.preview")}</span>
          <TagBadge
            tag={tagName || "Tag Name"}
            color={value}
            parentName={parentName}
            showParent={Boolean(parentName)}
            size="md"
          />
        </div>
      )}

      {/* Preset Swatches */}
      <div>
        <label className="text-[11px] font-semibold text-ink-2 mb-1.5 block">{t("tags.preset_colors")}</label>
        <div className="grid grid-cols-7 gap-1.5">
          {TAG_COLOR_PALETTES.map((palette) => {
            const isSelected = value?.toLowerCase() === palette.hex.toLowerCase();
            return (
              <button
                key={palette.id}
                type="button"
                onClick={() => handleSelectColor(palette.hex)}
                title={palette.name}
                className={cn(
                  "h-7 w-full rounded-md flex items-center justify-center transition relative group",
                  isSelected
                    ? "ring-2 ring-offset-1 ring-line-2 shadow-sm scale-105"
                    : "hover:scale-105 hover:shadow-xs"
                )}
                style={{ backgroundColor: palette.hex }}
              >
                {isSelected && <Check aria-hidden="true" className="w-3.5 h-3.5 text-white stroke-[3]" />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Custom Color Input */}
      <div className="flex items-center gap-2 pt-1">
        <label
          title={t("tags.custom_color")}
          className="relative flex items-center justify-center w-8 h-8 rounded-md border border-line-2 cursor-pointer overflow-hidden shadow-xs hover:border-line-2"
          style={{ backgroundColor: value }}
        >
          <input
            type="color"
            value={value && value.startsWith("#") && value.length === 7 ? value : DEFAULT_TAG_COLOR}
            onChange={(e) => handleSelectColor(e.target.value)}
            className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
          />
          <Pipette aria-hidden="true" className="w-3.5 h-3.5 text-white drop-shadow mix-blend-difference pointer-events-none" />
        </label>
        <div className="flex-1 relative">
          <input
            type="text"
            value={customHex}
            onChange={handleCustomHexChange}
            placeholder="#64748B"
            maxLength={7}
            className="w-full text-xs font-mono h-8 px-2.5 border border-line-2 rounded-md focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-500 uppercase"
          />
        </div>
      </div>
    </div>
  );
}
