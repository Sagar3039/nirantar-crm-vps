import { WEEKDAYS, REPEAT_UNITS, dripRounds } from "@/lib/bulkMessagingModel";
import { cn } from "@/lib/utils";

const COMMON_ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC"];
const field = "w-full rounded-lg border border-border bg-white px-3 py-2 text-sm outline-none focus:border-primary focus:ring-1 focus:ring-primary/30 disabled:opacity-50";

/**
 * Delivery options of a bulk send, same three modes as HighLevel:
 *   all at once  |  scheduled for a time  |  drip (N contacts every X minutes / hours / days)
 * plus "send only on these days / between these hours" for all-at-once and drip sends.
 */
export default function BulkDeliveryOptions({ value, onChange, recipientCount, disabled }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const zones = Array.from(new Set([value.timezone, ...COMMON_ZONES].filter(Boolean)));
  const modes = [
    ["now", "Send all at once", "Starts right away"],
    ["scheduled", "Schedule for later", "Everyone at one time"],
    ["drip", "Send in batches (drip)", "N contacts every X time"],
  ];
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="mb-1 text-xs font-semibold text-foreground">When to send</legend>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Delivery mode">
        {modes.map(([id, label, hint]) => (
          <button key={id} type="button" role="radio" aria-checked={value.mode === id} onClick={() => set({ mode: id })}
            className={cn("rounded-lg border px-2.5 py-2 text-left transition-colors", value.mode === id ? "border-primary bg-primary/5 ring-1 ring-primary/30" : "border-border hover:bg-slate-50")}>
            <span className="block text-xs font-semibold text-foreground">{label}</span>
            <span className="block text-[11px] text-muted-foreground">{hint}</span>
          </button>
        ))}
      </div>

      {value.mode === "scheduled" && (
        <label className="block text-xs font-medium text-foreground">Send on
          <input type="datetime-local" className={cn(field, "mt-1")} value={value.scheduledAt} onChange={(e) => set({ scheduledAt: e.target.value })} />
          <span className="mt-1 block text-[11px] font-normal text-muted-foreground">Your browser's time zone. The send happens on the server, so you can close this page.</span>
        </label>
      )}

      {value.mode === "drip" && (
        <div className="space-y-2 rounded-lg border border-border bg-slate-50 p-3">
          <div className="grid grid-cols-3 gap-2">
            <label className="text-xs font-medium text-foreground">Batch quantity
              <input type="number" min="1" max="10000" className={cn(field, "mt-1")} value={value.batchQuantity} onChange={(e) => set({ batchQuantity: e.target.value })} />
            </label>
            <label className="text-xs font-medium text-foreground">Repeat after
              <input type="number" min="1" className={cn(field, "mt-1")} value={value.repeatAfter} onChange={(e) => set({ repeatAfter: e.target.value })} />
            </label>
            <label className="text-xs font-medium text-foreground">Unit
              <select className={cn(field, "mt-1")} value={value.repeatUnit} onChange={(e) => set({ repeatUnit: e.target.value })}>
                {REPEAT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </label>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {recipientCount > 0 && Number(value.batchQuantity) > 0
              ? `${recipientCount} recipient${recipientCount === 1 ? "" : "s"} → ${dripRounds(recipientCount, value.batchQuantity)} batch${dripRounds(recipientCount, value.batchQuantity) === 1 ? "" : "es"}, one every ${value.repeatAfter || "?"} ${value.repeatUnit}. “Repeat after” means “run every” - it does not repeat the whole list.`
              : "Each run sends the next batch until everyone has been messaged."}
          </p>
        </div>
      )}

      {value.mode !== "scheduled" && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input type="checkbox" checked={value.limitDays} onChange={(e) => set({ limitDays: e.target.checked })} /> Send only on certain days
          </label>
          {value.limitDays && (
            <div className="flex flex-wrap gap-1.5 pl-6" role="group" aria-label="Days to send on">
              {WEEKDAYS.map((d, i) => {
                const on = value.sendOnDays.includes(i);
                return (
                  <button key={d} type="button" aria-pressed={on} onClick={() => set({ sendOnDays: on ? value.sendOnDays.filter((x) => x !== i) : [...value.sendOnDays, i] })}
                    className={cn("rounded-md border px-2.5 py-1 text-xs font-medium", on ? "border-primary bg-primary text-white" : "border-border bg-white text-muted-foreground hover:bg-slate-50")}>{d}</button>
                );
              })}
            </div>
          )}
          <label className="flex items-center gap-2 text-xs text-foreground">
            <input type="checkbox" checked={value.limitHours} onChange={(e) => set({ limitHours: e.target.checked })} /> Send only between certain hours
          </label>
          {value.limitHours && (
            <div className="grid grid-cols-3 gap-2 pl-6">
              <label className="text-xs font-medium text-foreground">From<input type="time" className={cn(field, "mt-1")} value={value.windowStart} onChange={(e) => set({ windowStart: e.target.value })} /></label>
              <label className="text-xs font-medium text-foreground">Until<input type="time" className={cn(field, "mt-1")} value={value.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} /></label>
              <label className="text-xs font-medium text-foreground">Time zone
                <select className={cn(field, "mt-1")} value={value.timezone} onChange={(e) => set({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</select>
              </label>
            </div>
          )}
          {value.limitDays && !value.limitHours && (
            <label className="flex items-center gap-2 pl-6 text-xs text-muted-foreground">Time zone for the days:
              <select className={cn(field, "w-auto py-1")} value={value.timezone} onChange={(e) => set({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</select>
            </label>
          )}
          <p className="text-[11px] text-muted-foreground">Contacts outside these days or hours are not skipped - their message waits for the next opening.</p>
        </div>
      )}
    </fieldset>
  );
}

/** "Will send to N · Skipped M: reasons" box shared by both dialogs. */
export function RecipientSummary({ selected, eligible, counts, labels, channelLabel }) {
  const skipped = selected - eligible;
  return (
    <div className="grid grid-cols-3 gap-2 text-center" aria-live="polite">
      <div className="rounded-lg bg-slate-50 p-2.5"><p className="text-lg font-bold text-foreground">{selected}</p><p className="text-[11px] text-muted-foreground">Selected</p></div>
      <div className={cn("rounded-lg p-2.5", eligible ? "bg-emerald-50" : "bg-rose-50")}><p className={cn("text-lg font-bold", eligible ? "text-emerald-700" : "text-rose-700")}>{eligible}</p><p className="text-[11px] text-muted-foreground">Will receive the {channelLabel}</p></div>
      <div className={cn("rounded-lg p-2.5", skipped ? "bg-amber-50" : "bg-slate-50")}><p className={cn("text-lg font-bold", skipped ? "text-amber-700" : "text-foreground")}>{skipped}</p><p className="text-[11px] text-muted-foreground">Skipped</p></div>
      {skipped > 0 && (
        <ul className="col-span-3 rounded-lg border border-amber-200 bg-amber-50/60 p-2 text-left text-[11px] text-amber-900">
          {Object.entries(counts).map(([reason, n]) => <li key={reason}>{n} × {labels[reason] || reason}</li>)}
        </ul>
      )}
    </div>
  );
}
