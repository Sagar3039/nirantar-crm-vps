import { WEEKDAYS, REPEAT_UNITS, dripRounds } from "@/lib/bulkMessagingModel";
import { cn } from "@/lib/utils";
import { Field, NativeSelect, fieldClass } from "@/components/app/kit";
import { Checkbox } from "@/components/ui/checkbox";

const COMMON_ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/London", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC"];
const input = cn(fieldClass, "h-9");

/**
 * Delivery options of a bulk send, same three modes as HighLevel:
 *   all at once  |  scheduled for a time  |  drip (N contacts every X minutes / hours / days)
 * plus "send only on these days / between these hours" for all-at-once and drip sends.
 */
export default function BulkDeliveryOptions({ value, onChange, recipientCount, disabled }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const zones = Array.from(new Set([value.timezone, ...COMMON_ZONES].filter(Boolean)));
  const modes = [
    ["now", "Send All at Once", "Starts right away"],
    ["scheduled", "Schedule for Later", "Everyone at one time"],
    ["drip", "Send in Batches", "N contacts every X time"],
  ];
  return (
    <fieldset className="min-w-0 space-y-3 disabled:opacity-60" disabled={disabled}>
      <legend className="mb-2 text-[12.5px] font-medium text-ink-2">When to Send</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Delivery mode">
        {modes.map(([id, label, hint]) => {
          const active = value.mode === id;
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => set({ mode: id })}
              className={cn(
                "flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                active ? "border-primary/60 bg-primary/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2"
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "mt-0.5 grid h-3.5 w-3.5 shrink-0 place-items-center rounded-full border",
                  active ? "border-primary" : "border-line-2"
                )}
              >
                {active && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
              </span>
              <span className="min-w-0">
                <span className="block text-[13px] font-medium text-ink">{label}</span>
                <span className="block text-[12px] text-ink-3">{hint}</span>
              </span>
            </button>
          );
        })}
      </div>

      {value.mode === "scheduled" && (
        <Field label="Send On" hint="Your browser's time zone. The send happens on the server, so you can close this page.">
          <input type="datetime-local" className={input} value={value.scheduledAt} onChange={(e) => set({ scheduledAt: e.target.value })} />
        </Field>
      )}

      {value.mode === "drip" && (
        <div className="space-y-3 rounded-xl border border-line bg-surface-2 p-3">
          <div className="grid grid-cols-3 gap-3">
            <Field label="Batch Quantity">
              <input type="number" inputMode="numeric" min="1" max="10000" className={cn(input, "tabular-nums")} value={value.batchQuantity} onChange={(e) => set({ batchQuantity: e.target.value })} />
            </Field>
            <Field label="Repeat After">
              <input type="number" inputMode="numeric" min="1" className={cn(input, "tabular-nums")} value={value.repeatAfter} onChange={(e) => set({ repeatAfter: e.target.value })} />
            </Field>
            <Field label="Unit">
              <NativeSelect value={value.repeatUnit} onChange={(e) => set({ repeatUnit: e.target.value })}>
                {REPEAT_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </NativeSelect>
            </Field>
          </div>
          <p className="text-[12px] text-ink-3">
            {recipientCount > 0 && Number(value.batchQuantity) > 0
              ? `${recipientCount} recipient${recipientCount === 1 ? "" : "s"} → ${dripRounds(recipientCount, value.batchQuantity)} batch${dripRounds(recipientCount, value.batchQuantity) === 1 ? "" : "es"}, one every ${value.repeatAfter || "?"} ${value.repeatUnit}. “Repeat after” means “run every” - it does not repeat the whole list.`
              : "Each run sends the next batch until everyone has been messaged."}
          </p>
        </div>
      )}

      {value.mode !== "scheduled" && (
        <div className="space-y-2.5">
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <Checkbox checked={value.limitDays} onCheckedChange={(v) => set({ limitDays: v === true })} />
            Send only on certain days
          </label>
          {value.limitDays && (
            <div className="flex flex-wrap gap-1.5 pl-6" role="group" aria-label="Days to send on">
              {WEEKDAYS.map((d, i) => {
                const on = value.sendOnDays.includes(i);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set({ sendOnDays: on ? value.sendOnDays.filter((x) => x !== i) : [...value.sendOnDays, i] })}
                    className={cn(
                      "h-7 rounded-lg border px-2.5 text-[12px] font-medium transition-colors",
                      on ? "border-primary/60 bg-primary/10 text-blue-300" : "border-line bg-surface-1 text-ink-3 hover:bg-surface-2 hover:text-ink-2"
                    )}
                  >
                    {d}
                  </button>
                );
              })}
            </div>
          )}
          <label className="flex items-center gap-2 text-[13px] text-ink-2">
            <Checkbox checked={value.limitHours} onCheckedChange={(v) => set({ limitHours: v === true })} />
            Send only between certain hours
          </label>
          {value.limitHours && (
            <div className="grid grid-cols-3 gap-3 pl-6">
              <Field label="From">
                <input type="time" className={input} value={value.windowStart} onChange={(e) => set({ windowStart: e.target.value })} />
              </Field>
              <Field label="Until">
                <input type="time" className={input} value={value.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} />
              </Field>
              <Field label="Time Zone">
                <NativeSelect value={value.timezone} onChange={(e) => set({ timezone: e.target.value })}>
                  {zones.map((z) => <option key={z} value={z}>{z}</option>)}
                </NativeSelect>
              </Field>
            </div>
          )}
          {value.limitDays && !value.limitHours && (
            <label className="flex items-center gap-2 pl-6 text-[12.5px] text-ink-3">
              Time zone for the days
              <NativeSelect size="sm" className="w-auto min-w-[180px]" value={value.timezone} onChange={(e) => set({ timezone: e.target.value })}>
                {zones.map((z) => <option key={z} value={z}>{z}</option>)}
              </NativeSelect>
            </label>
          )}
          <p className="text-[12px] text-ink-3">Contacts outside these days or hours are not skipped - their message waits for the next opening.</p>
        </div>
      )}
    </fieldset>
  );
}

/** "Will send to N · Skipped M: reasons" box shared by both dialogs. */
export function RecipientSummary({ selected, eligible, counts, labels, channelLabel }) {
  const skipped = selected - eligible;
  const cells = [
    { label: "Selected", value: selected, tone: "text-ink" },
    { label: `Will Receive the ${channelLabel}`, value: eligible, tone: eligible ? "text-emerald-300" : "text-red-300" },
    { label: "Skipped", value: skipped, tone: skipped ? "text-amber-300" : "text-ink" },
  ];
  return (
    <div className="overflow-hidden rounded-xl border border-line" aria-live="polite">
      <dl className="grid grid-cols-3 divide-x divide-line">
        {cells.map((c) => (
          <div key={c.label} className="px-3.5 py-2.5">
            <dt className="text-[12px] text-ink-3">{c.label}</dt>
            <dd className={cn("mt-0.5 text-[18px] font-semibold leading-6 tabular-nums", c.tone)}>{c.value}</dd>
          </div>
        ))}
      </dl>
      {skipped > 0 && (
        <ul className="space-y-0.5 border-t border-line bg-amber-500/5 px-3.5 py-2 text-[12px] text-amber-300">
          {Object.entries(counts).map(([reason, n]) => <li key={reason}><span className="tabular-nums">{n}</span> × {labels[reason] || reason}</li>)}
        </ul>
      )}
    </div>
  );
}
