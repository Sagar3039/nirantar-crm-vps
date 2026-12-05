import React from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";
import { getTagColorStyle, findTagMeta } from "@/utils/tagColors";
import { useTranslation } from "@/i18n/react";

export default function TagBadge({
  tag,
  tagsMeta = [],
  color: explicitColor,
  parentName: explicitParentName,
  showParent = false,
  showDot = true,
  size = "sm",
  onRemove,
  onClick,
  className = "",
  style: explicitStyle = {},
}) {
  const { t } = useTranslation("common");
  const isObj = typeof tag === "object" && tag !== null;
  const tagName = isObj ? tag.name : tag;
  if (!tagName) return null;

  const meta = isObj ? tag : findTagMeta(tagName, tagsMeta);
  const color = explicitColor || meta?.color || "#64748B";
  const parentName = explicitParentName || meta?.parent_name;
  const style = getTagColorStyle(color);

  const sizeClasses = {
    xs: "text-[10px] px-1.5 py-0.5 gap-1",
    sm: "text-xs px-2.5 py-0.5 gap-1.5",
    md: "text-xs px-3 py-1 gap-1.5 font-medium",
  };

  const dotSizes = {
    xs: "w-1.5 h-1.5",
    sm: "w-2 h-2",
    md: "w-2 h-2",
  };

  return (
    <span
      onClick={onClick}
      style={{
        backgroundColor: style.backgroundColor,
        borderColor: style.borderColor,
        color: style.color,
        ...explicitStyle,
      }}
      className={cn(
        "inline-flex items-center rounded-full border transition select-none font-medium leading-none",
        sizeClasses[size] || sizeClasses.sm,
        onClick && "cursor-pointer hover:opacity-85",
        className
      )}
    >
      {showDot && (
        <span
          className={cn("rounded-full flex-shrink-0", dotSizes[size] || dotSizes.sm)}
          style={{ backgroundColor: style.dotColor }}
        />
      )}

      <span className="truncate max-w-[180px] flex items-center gap-0.5">
        {showParent && parentName && (
          <span className="opacity-60 font-normal">
            {parentName} <span className="opacity-40">/</span>{" "}
          </span>
        )}
        <span>{tagName}</span>
      </span>

      {onRemove && (
        <button aria-label={t("tags.remove", { name: tagName })}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(tagName);
          }}
          className="ml-0.5 -mr-1 p-0.5 rounded-full hover:bg-black/10 transition-colors opacity-70 hover:opacity-100"
          title={t("tags.remove", { name: tagName })}
        >
          <X aria-hidden="true" className={size === "xs" ? "w-2.5 h-2.5" : "w-3 h-3"} />
        </button>
      )}
    </span>
  );
}
