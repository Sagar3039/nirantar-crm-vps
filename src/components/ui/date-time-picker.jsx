import { useEffect, useRef, useState } from "react";
import { CalendarClock } from "lucide-react";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Calendar } from "@/components/ui/calendar";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import {
  displayLocal, from12h, isAfterMax, isBeforeMin, listKeyIndex, minuteOptions, normalizeLocal, nowLocal, parseLocal,
  roundUpToStep, to12h, withDate, withTime,
} from "@/lib/dateTimePickerModel";

const TRIGGER =
  "flex h-9 w-full items-center gap-2 rounded-lg border border-line-2 bg-surface-1 px-3 text-left text-[13.5px] text-ink tabular-nums transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25 disabled:cursor-not-allowed disabled:opacity-50";
const FOOT_BTN = "h-8 rounded-lg px-3 text-[12.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";
const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const pad2 = (n) => String(n).padStart(2, "0");

/** One column of the time part (hours / minutes / AM-PM): a listbox; arrow keys, Home / End move the choice. */
function TimeColumn({ label, options, selected, onPick, open }) {
  const listRef = useRef(null);
  const index = options.findIndex((o) => o.value === selected);
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector('[aria-selected="true"]');
    try { el?.scrollIntoView?.({ block: "center" }); } catch { /* old browsers */ }
  }, [open, selected]);
  const onKeyDown = (e) => {
    const next = listKeyIndex(e.key, index, options.length);
    if (next === null) return;
    e.preventDefault();
    onPick(options[next].value);
    requestAnimationFrame(() => listRef.current?.querySelectorAll('[role="option"]')[next]?.focus());
  };
  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex max-h-[17rem] w-12 flex-col gap-0.5 overflow-y-auto overscroll-contain py-1 [scrollbar-width:thin]"
    >
      {options.map((o, i) => {
        const on = o.value === selected;
        return (
          <button
            key={o.value}
            type="button"
            role="option"
            aria-selected={on}
            aria-label={o.aria || o.label}
            tabIndex={on || (index < 0 && i === 0) ? 0 : -1}
            onClick={() => onPick(o.value)}
            className={cn(
              "mx-1 h-7 shrink-0 rounded-md text-[12.5px] tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50",
              on ? "bg-primary text-primary-foreground" : "text-ink-2 hover:bg-surface-3 hover:text-ink",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The app's date & time picker: a field that opens a calendar with hour / minute / AM-PM columns, Clear and Today,
 * and Cancel / Set. Nothing changes until Set; Cancel, Escape or a click outside leaves the previous value.
 *   value / onChange(value): "YYYY-MM-DDTHH:mm" wall-clock strings ("" = none) - the datetime-local format.
 *   min / max: same format; days outside are greyed and Set says why it can't be used.
 *   timeZone: the zone "Today" and the default time use (the sub-account's); the browser's when not given.
 *   minuteStep: the minute column's step (the value's own minute is always offered).
 */
export function DateTimePicker({
  id, value, onChange, min = "", max = "", timeZone, minuteStep = 5, placeholder: placeholderProp, disabled = false,
  required = false, className, contentClassName, align = "start", "aria-describedby": describedBy, "aria-invalid": invalid,
  "aria-label": ariaLabel, name,
}) {
  const { t } = useTranslation("common");
  const placeholder = placeholderProp ?? t("date_picker.placeholder");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [month, setMonth] = useState(() => new Date());
  const current = normalizeLocal(value);

  const startDraft = () => {
    const base = current || roundUpToStep(nowLocal(timeZone), minuteStep);
    const p = parseLocal(base);
    setDraft(current);
    if (p) setMonth(new Date(p.y, p.mo - 1, 1));
  };
  const onOpenChange = (next) => {
    if (next) startDraft();
    setOpen(next); // closing without Set (Escape, click outside, Cancel) drops the draft: `value` never changed
  };

  const d = parseLocal(draft);
  const minP = parseLocal(min);
  const maxP = parseLocal(max);
  const time = d ? to12h(d.h) : null;
  const fallbackDate = () => roundUpToStep(nowLocal(timeZone), minuteStep);
  const setTime = (h, mi) => setDraft((cur) => withTime(cur, { h, mi }, fallbackDate()));
  const changed = draft !== current; // an unchanged value can always be kept, even one now in the past
  const tooEarly = changed && isBeforeMin(draft, min);
  const tooLate = changed && isAfterMax(draft, max);

  const disabledDays = [
    ...(minP ? [{ before: new Date(minP.y, minP.mo - 1, minP.d) }] : []),
    ...(maxP ? [{ after: new Date(maxP.y, maxP.mo - 1, maxP.d) }] : []),
  ];

  const hours = HOURS.map((h) => ({ value: h, label: String(h), aria: `${h} o'clock` }));
  const minutes = minuteOptions(minuteStep, d ? d.mi : null).map((m) => ({ value: m, label: pad2(m), aria: `${pad2(m)} minutes` }));
  const periods = [{ value: "AM", label: "AM" }, { value: "PM", label: "PM" }];

  const pickDay = (day) => {
    if (!day) return;
    setDraft((cur) => {
      const fallback = parseLocal(roundUpToStep(nowLocal(timeZone), minuteStep));
      return withDate(cur, { y: day.getFullYear(), mo: day.getMonth() + 1, d: day.getDate() }, fallback ? `${pad2(fallback.h)}:${pad2(fallback.mi)}` : "09:00");
    });
  };
  const today = () => {
    const now = roundUpToStep(nowLocal(timeZone), minuteStep);
    const p = parseLocal(now);
    if (!p) return;
    setDraft((cur) => (parseLocal(cur) ? withDate(cur, p) : now));
    setMonth(new Date(p.y, p.mo - 1, 1));
  };
  const confirm = () => {
    if (tooEarly || tooLate) return;
    if (changed) onChange?.(draft);
    setOpen(false);
  };

  const shown = displayLocal(current);
  const selectedDay = d ? new Date(d.y, d.mo - 1, d.d) : undefined;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange} modal>
      <PopoverPrimitive.Trigger asChild>
        <button
          id={id}
          type="button"
          name={name}
          disabled={disabled}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          aria-required={required || undefined}
          data-value={current}
          className={cn(TRIGGER, className)}
        >
          <span className={cn("min-w-0 flex-1 truncate", !shown && "text-ink-4")}>{shown || placeholder}</span>
          <CalendarClock aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align={align}
          sideOffset={6}
          collisionPadding={12}
          role="dialog"
          aria-label={t("date_picker.label")}
          data-date-time-picker=""
          className={cn(
            "z-[100] w-auto max-w-[calc(100vw-1.5rem)] rounded-xl border border-line-2 bg-surface-1 text-ink shadow-2xl outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
            contentClassName,
          )}
          onKeyDown={(e) => {
            // Enter on a day / time choice picks it; Ctrl/Cmd+Enter sets the value from anywhere in the picker.
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); confirm(); }
          }}
        >
          <div className="flex flex-col sm:flex-row">
            <Calendar
              mode="single"
              selected={selectedDay}
              onSelect={pickDay}
              month={month}
              onMonthChange={setMonth}
              disabled={disabledDays}
              initialFocus
              weekStartsOn={0}
            />
            <div className="flex justify-center gap-1 border-t border-line px-2 py-2 sm:border-l sm:border-t-0" aria-label={t("date_picker.time")}>
              <TimeColumn
                label={t("date_picker.hour")}
                open={open}
                options={hours}
                selected={time ? time.hour12 : null}
                onPick={(h12) => setTime(from12h(h12, time ? time.pm : false), d ? d.mi : 0)}
              />
              <TimeColumn
                label={t("date_picker.minute")}
                open={open}
                options={minutes}
                selected={d ? d.mi : null}
                onPick={(mi) => setTime(d ? d.h : parseLocal(fallbackDate())?.h ?? 9, mi)}
              />
              <TimeColumn
                label={t("date_picker.period")}
                open={open}
                options={periods}
                selected={time ? (time.pm ? "PM" : "AM") : null}
                onPick={(p) => setTime(from12h(time ? time.hour12 : 12, p === "PM"), d ? d.mi : 0)}
              />
            </div>
          </div>
          {(tooEarly || tooLate) && (
            <p role="alert" className="border-t border-line px-3 py-2 text-[12px] text-amber-300">
              {tooEarly ? t("date_picker.too_early", { when: displayLocal(min) }) : t("date_picker.too_late", { when: displayLocal(max) })}
            </p>
          )}
          <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2">
            <div className="flex items-center gap-1">
              <button type="button" onClick={() => setDraft("")} className={cn(FOOT_BTN, "text-ink-3 hover:bg-surface-3 hover:text-ink")}>{t("actions.clear")}</button>
              <button type="button" onClick={today} className={cn(FOOT_BTN, "text-blue-400 hover:bg-surface-3 hover:text-blue-300")}>{t("date_picker.today")}</button>
            </div>
            <div className="flex items-center gap-2">
              <PopoverPrimitive.Close asChild>
                <button type="button" className={cn(FOOT_BTN, "border border-line-2 text-ink-2 hover:bg-surface-3 hover:text-ink")}>{t("actions.cancel")}</button>
              </PopoverPrimitive.Close>
              <button
                type="button"
                onClick={confirm}
                disabled={tooEarly || tooLate}
                className={cn(FOOT_BTN, "bg-primary text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50")}
              >
                {t("date_picker.set")}
              </button>
            </div>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export default DateTimePicker;
