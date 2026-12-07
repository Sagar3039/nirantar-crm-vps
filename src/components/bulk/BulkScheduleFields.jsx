import { Info, Minus, Plus } from "lucide-react";
import { MODES, REPEAT_UNITS, WEEKDAYS, MAX_BATCH, MAX_INTERVAL, localInputValue, planSummary, zoneLabel } from "@/lib/bulkScheduleModel";
import { NativeSelect, fieldClass } from "@/components/app/kit";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import { cn } from "@/lib/utils";
import { useTranslation, Trans } from "@/i18n/react";

const LABEL = "block text-[12.5px] font-medium text-ink-2";
const Req = () => <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>;

/** A number with − / + buttons, as on the GoHighLevel dialog. */
function Stepper({ id, value, onChange, min = 0, max, disabled, label }) {
  const { t } = useTranslation("bulk");
  const n = Number(value) || 0;
  const set = (v) => onChange(Math.max(min, Math.min(max, v)));
  return (
    <div className={cn("flex h-9 w-full items-center rounded-lg border border-line-2 bg-surface-1 focus-within:border-primary/70 focus-within:ring-2 focus-within:ring-primary/25", disabled && "opacity-50")}>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))}
        className="h-full min-w-0 flex-1 bg-transparent px-3 text-[13.5px] tabular-nums text-ink focus-visible:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button type="button" aria-label={t("schedule.decrease", { label })} disabled={disabled || n <= min} onClick={() => set(n - 1)} className="grid h-full w-8 place-items-center text-ink-3 hover:text-ink disabled:opacity-40">
        <Minus aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
      <button type="button" aria-label={t("schedule.increase", { label })} disabled={disabled || n >= max} onClick={() => set(n + 1)} className="grid h-full w-8 place-items-center text-ink-3 hover:text-ink disabled:opacity-40">
        <Plus aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/**
 * The "Mode" section of the bulk dialogs (GoHighLevel): Send all at once / Send at scheduled time / Send in drip mode;
 * for drip a start date & time, batch quantity, repeat after N minutes / hours / days, the weekdays to send on and an
 * optional daily time window - all in the sub-account's time zone (`timeZone`, shown in the labels: "IST").
 *   value / onChange: the form of src/lib/bulkScheduleModel.js; recipientCount: for the batch preview line.
 *   modes: which modes are offered (all three by default); editing: changing a paused job (no past-start check).
 */
export default function BulkScheduleFields({ value, onChange, timeZone, recipientCount = 0, disabled = false, modes = ["now", "scheduled", "drip"], idPrefix = "bulk", showNote = true }) {
  const { t } = useTranslation("bulk");
  const set = (patch) => onChange({ ...value, ...patch });
  const zone = zoneLabel(timeZone);
  const minLocal = localInputValue(Date.now(), timeZone);
  const plan = planSummary(value, recipientCount, timeZone);
  const toggleDay = (d) => set({ days: value.days.includes(d) ? value.days.filter((x) => x !== d) : [...value.days, d] });

  return (
    <fieldset className="min-w-0 space-y-4" disabled={disabled}>
      <div className="space-y-2">
        <legend className={LABEL}>{t("schedule.mode")}</legend>
        <div role="radiogroup" aria-label={t("schedule.mode")} className="flex flex-wrap gap-x-6 gap-y-2">
          {MODES.filter((m) => modes.includes(m.value)).map((m) => (
            <label key={m.value} className="flex cursor-pointer items-center gap-2 text-[13.5px] text-ink-2">
              <input
                type="radio"
                name={`${idPrefix}-mode`}
                value={m.value}
                checked={value.mode === m.value}
                onChange={() => set({ mode: m.value })}
                className="h-4 w-4 accent-[hsl(var(--primary))]"
              />
              {m.label}
            </label>
          ))}
        </div>
      </div>

      {value.mode !== "now" && (
        <div className="space-y-1.5">
          <label htmlFor={`${idPrefix}-start`} className={LABEL} title={timeZone}>
            {value.mode === "drip" ? t("schedule.pick_start", { zone }) : t("schedule.pick_date", { zone })}<Req />
          </label>
          <DateTimePicker
            id={`${idPrefix}-start`}
            className="max-w-[16rem]"
            value={value.startLocal}
            min={minLocal}
            timeZone={timeZone}
            disabled={disabled}
            required
            onChange={(startLocal) => set({ startLocal })}
            aria-describedby={`${idPrefix}-start-hint`}
          />
          <p id={`${idPrefix}-start-hint`} className="text-[12px] text-ink-3">{t("schedule.zone_hint", { zone: timeZone })}</p>
        </div>
      )}

      {value.mode === "drip" && (
        <>
          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-batch`} className={LABEL}>{t("schedule.batch")}<Req /></label>
            <div className="max-w-[16rem]">
              <Stepper id={`${idPrefix}-batch`} label={t("schedule.batch_aria")} value={value.batchSize} min={0} max={MAX_BATCH} disabled={disabled} onChange={(v) => set({ batchSize: v })} />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={`${idPrefix}-repeat`} className={LABEL}>{t("schedule.repeat")}<Req /></label>
            <div className="grid grid-cols-2 gap-3">
              <Stepper id={`${idPrefix}-repeat`} label={t("schedule.repeat_aria")} value={value.repeatValue} min={0} max={MAX_INTERVAL} disabled={disabled} onChange={(v) => set({ repeatValue: v })} />
              <NativeSelect aria-label={t("schedule.repeat_unit")} value={value.repeatUnit} onChange={(e) => set({ repeatUnit: e.target.value })}>
                {REPEAT_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
              </NativeSelect>
            </div>
          </div>

          <div className="space-y-2">
            <p id={`${idPrefix}-days`} className={LABEL}>{t("schedule.send_on")}<Req /></p>
            <div role="group" aria-labelledby={`${idPrefix}-days`} className="flex flex-wrap gap-x-5 gap-y-2">
              {WEEKDAYS.map((d) => (
                <label key={d.value} className="flex cursor-pointer items-center gap-2 text-[13.5px] text-ink-2">
                  <input type="checkbox" checked={value.days.includes(d.value)} onChange={() => toggleDay(d.value)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
                  {d.label}
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <p className="text-[12.5px] font-medium text-ink-2"><Trans t={t} i18nKey="schedule.window" components={{ opt: <span className="font-normal text-ink-3" /> }} /></p>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-win-start`} className={LABEL}>{t("schedule.window_start")}</label>
                <input id={`${idPrefix}-win-start`} type="time" className={cn(fieldClass, "h-9 max-w-[10rem]")} value={value.windowStart} onChange={(e) => set({ windowStart: e.target.value })} />
              </div>
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-win-end`} className={LABEL}>{t("schedule.window_end")}</label>
                <input id={`${idPrefix}-win-end`} type="time" className={cn(fieldClass, "h-9 max-w-[10rem]")} value={value.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} />
              </div>
            </div>
          </div>
        </>
      )}

      {value.mode === "drip" && showNote && (
        <p role="note" className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-[12.5px] text-blue-200">
          <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {t("schedule.drip_note")}
            {plan ? <span className="mt-1 block text-blue-300/90">{plan}.</span> : null}
          </span>
        </p>
      )}
      {value.mode === "scheduled" && plan && <p className="text-[12px] text-ink-3">{plan}.</p>}
    </fieldset>
  );
}
