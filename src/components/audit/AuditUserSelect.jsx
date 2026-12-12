import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { fieldClass } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { actorsSummary } from "@/lib/auditLogModel";
import { useTranslation } from "@/i18n/react";

/**
 * "Select users": a multi-select of team members, workflows and the non-person actors (System, Public visitor).
 * options: [{ key, name, email, label }]. value: keys. A plain dropdown (no portal) so it works the same everywhere.
 */
export default function AuditUserSelect({ options = [], value = [], onChange, className, loading = false }) {
  const { t } = useTranslation("audit");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? options.filter((o) => `${o.name} ${o.email || ""} ${o.label || ""}`.toLowerCase().includes(s)) : options;
  }, [options, q]);

  const toggle = (key) => onChange(value.includes(key) ? value.filter((k) => k !== key) : [...value, key].slice(0, 30));

  return (
    <div ref={box} className={cn("relative", className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("logs.users.select")}
        onClick={() => setOpen((v) => !v)}
        className={cn(fieldClass, "flex h-8 items-center justify-between gap-2 text-left", !value.length && "text-ink-4")}
      >
        <span className="truncate">{actorsSummary(value, options)}</span>
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-4" />
      </button>
      {open && (
        <div className="absolute left-0 z-30 mt-1 w-72 rounded-lg border border-line-2 bg-surface-1 p-1.5 shadow-xl">
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("logs.users.search")}
            aria-label={t("logs.users.search")}
            className={cn(fieldClass, "mb-1 h-8")}
          />
          <ul role="listbox" aria-multiselectable="true" aria-label={t("logs.users.list")} className="max-h-64 overflow-y-auto">
            {loading && !options.length && <li><SkeletonList rows={4} dense avatar="square" trailing={false} divided={false} label={t("common:status.loading")} /></li>}
            {!loading && !shown.length && <li className="px-2 py-2 text-[12.5px] text-ink-3">{t("logs.users.no_match")}</li>}
            {shown.map((o) => {
              const on = value.includes(o.key);
              return (
                <li key={o.key} role="option" aria-selected={on}>
                  <button type="button" onClick={() => toggle(o.key)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface-3">
                    <span className={cn("grid h-4 w-4 shrink-0 place-items-center rounded border", on ? "border-primary bg-primary text-white" : "border-line-2")}>
                      {on && <Check aria-hidden="true" className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] text-ink">{o.name}</span>
                      <span className="block truncate text-[11.5px] text-ink-3">{o.email || o.label}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {value.length > 0 && (
            <div className="mt-1 flex justify-end border-t border-line pt-1">
              <button type="button" onClick={() => onChange([])} className="rounded px-2 py-1 text-[12px] text-blue-400 hover:bg-surface-3">{t("logs.users.clear")}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
