/** Small presentational pieces shared by the calendar settings sub-tabs. */
import { forwardRef } from "react";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";

export const getInitials = (name = "") => {
  const parts = name.trim().split(" ");
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.slice(0, 2).toUpperCase() || "SK";
};

/** 28px icon-only button. `label` becomes aria-label and tooltip. */
export const IconAction = forwardRef(function IconAction({ label, icon: Icon, tone = "default", className, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={cn(
        "grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 disabled:pointer-events-none disabled:opacity-40",
        tone === "danger" ? "hover:text-red-400" : "hover:text-ink",
        className
      )}
      {...props}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
    </button>
  );
});

/** Table header cell. */
export function Th({ children, className, align = "left" }) {
  return (
    <th scope="col" className={cn("h-9 px-4 font-medium first:pl-5 last:pr-5", align === "right" && "text-right", className)}>
      {children}
    </th>
  );
}

/** Table wrapper: dense rows, hairline dividers. */
export function DataTable({ children, minWidth = 640 }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[13px]" style={{ minWidth }}>
        {children}
      </table>
    </div>
  );
}

export const theadClass = "border-b border-line text-[12px] text-ink-3";
export const tdClass = "h-11 px-4 first:pl-5 last:pr-5";

/** Footer row at the bottom of a Section holding its save button. */
export function SaveFooter({ children, start }) {
  return (
    <div className="flex items-center gap-2 border-t border-line px-5 py-3">
      <div className="mr-auto text-[12.5px] text-ink-3">{start}</div>
      {children}
    </div>
  );
}

/** Settings row with a switch on the right; the title is the switch's label. */
export function ToggleRow({ id, title, description, checked, onCheckedChange }) {
  return (
    <li className="flex items-start gap-4 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="text-[13px] font-medium text-ink">{title}</label>
        {description && <p className="mt-0.5 text-[12.5px] leading-5 text-ink-3">{description}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} className="mt-0.5" />
    </li>
  );
}

/** Text input with a fixed, non-editable prefix (e.g. a URL path). id / aria go to the input. */
export const PrefixInput = forwardRef(function PrefixInput({ prefix, className, ...props }, ref) {
  return (
    <div className="flex h-9 items-stretch rounded-lg border border-line-2 bg-surface-1 transition-[border-color,box-shadow] focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25">
      <span className="flex max-w-[55%] items-center truncate border-r border-line bg-surface-2 px-2.5 font-mono text-[12px] text-ink-3 rounded-l-lg">
        {prefix}
      </span>
      <input
        ref={ref}
        className={cn(
          "min-w-0 flex-1 rounded-r-lg bg-transparent px-2.5 font-mono text-[12.5px] text-ink placeholder:text-ink-4 focus-visible:outline-none",
          className
        )}
        {...props}
      />
    </div>
  );
});

/** Staff member picker with initials. `id` lands on the trigger so a <label htmlFor> works. */
export function StaffPicker({ id, value, onChange, staffList, currentStaff, className, ...aria }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className={cn("h-9 w-full sm:w-72", className)} {...aria}>
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line bg-surface-4 text-[10px] font-semibold text-ink-2">
            {getInitials(currentStaff.name)}
          </span>
          <span className="truncate text-[13px] font-medium text-ink">{currentStaff.name}</span>
        </span>
      </SelectTrigger>
      <SelectContent>
        {staffList.map((s) => (
          <SelectItem key={s.id} value={s.id}>
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className="grid h-5 w-5 place-items-center rounded-full bg-surface-4 text-[10px] font-semibold text-ink-2">
                {getInitials(s.name)}
              </span>
              <span>{s.name}</span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
