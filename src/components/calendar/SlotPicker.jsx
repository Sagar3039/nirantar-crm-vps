/**
 * Month grid + time list for picking an open slot. Shared by the public booking page and the
 * appointment reschedule page. Slots come from the server (absolute ISO times); days and times are
 * shown in the visitor's chosen time zone.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Globe } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatTime as formatTimeIn } from "@/i18n/format";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]; // i18n-ignore (stable keys; shown via weekdayName)
/** Short weekday name in the person's language (index 0 = Sunday; 7 Jan 2024 was a Sunday). */
const weekdayName = (d) => formatDate(new Date(2024, 0, 7 + WEEKDAYS.indexOf(d)), { weekday: "short" });
const pad = (n) => String(n).padStart(2, "0");
const keyOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

export function viewerTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function timezoneOptions(extra = []) {
  let list = [];
  try {
    list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  } catch {
    list = [];
  }
  if (!list.length) list = ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney"];
  return [...new Set([...extra.filter(Boolean), ...list])];
}

const dayKeyIn = (iso, tz) => {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
};

export function formatTime(iso, tz, use24h) {
  try {
    return formatTimeIn(iso, { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: !use24h });
  } catch {
    return new Date(iso).toLocaleTimeString();
  }
}

export function formatLongDate(iso, tz) {
  try {
    return formatDate(iso, { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric" });
  } catch {
    return new Date(iso).toDateString();
  }
}

/**
 * The dates SlotPicker asks loadSlots for when it shows `month` (a Date in that month): the month padded by a day
 * either side, because the server range is in the calendar's zone and the grid in the visitor's. Exported so a page
 * can start loading the first month before the picker mounts.
 */
export function slotRangeForMonth(month) {
  const y = month.getFullYear();
  const m = month.getMonth();
  return { from: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), to: new Date(Date.UTC(y, m + 1, 1)).toISOString().slice(0, 10) };
}

/**
 * loadSlots(from, to) -> Promise<{ slots: [{ start, end, seats_left? }] }>  (dates YYYY-MM-DD)
 * onPick(slot) when a time is chosen; selected = the chosen slot (or null).
 */
export default function SlotPicker({ loadSlots, timezone, onTimezoneChange, use24h, onUse24hChange, weekStartsOn = "Sunday", maxDaysAhead = 60, selected, onPick, actionLabel }) {
  const { t } = useTranslation("calendar");
  const today = new Date();
  const [month, setMonth] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [slots, setSlots] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [dayKey, setDayKey] = useState(null);
  const [pending, setPending] = useState(null);

  const fetchMonth = useCallback(async () => {
    setLoading(true);
    setError("");
    const { from, to } = slotRangeForMonth(month);
    try {
      const res = await loadSlots(from, to);
      setSlots(Array.isArray(res?.slots) ? res.slots : []);
    } catch (err) {
      setSlots([]);
      setError(err?.message || t("slots.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [month, loadSlots, t]);

  useEffect(() => {
    fetchMonth();
  }, [fetchMonth]);

  const byDay = useMemo(() => {
    const map = new Map();
    for (const s of slots) {
      const k = dayKeyIn(s.start, timezone);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(s);
    }
    return map;
  }, [slots, timezone]);

  // Jump to the first day with times when the month loads.
  useEffect(() => {
    if (loading) return;
    const y = month.getFullYear(), m = month.getMonth();
    const prefix = `${y}-${pad(m + 1)}-`;
    if (dayKey && dayKey.startsWith(prefix) && byDay.has(dayKey)) return;
    const first = [...byDay.keys()].filter((k) => k.startsWith(prefix)).sort()[0] || null;
    setDayKey(first);
  }, [byDay, loading, month, dayKey]);

  const offset = weekStartsOn === "Monday" ? 1 : weekStartsOn === "Saturday" ? 6 : 0;
  const weekdays = [...WEEKDAYS.slice(offset), ...WEEKDAYS.slice(0, offset)];
  const cells = useMemo(() => {
    const y = month.getFullYear(), m = month.getMonth();
    const lead = (new Date(y, m, 1).getDay() - offset + 7) % 7;
    const total = new Date(y, m + 1, 0).getDate();
    return [...Array(lead).fill(null), ...Array.from({ length: total }, (_, i) => i + 1)];
  }, [month, offset]);

  const todayKey = keyOf(today.getFullYear(), today.getMonth(), today.getDate());
  const atFirstMonth = month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();
  const lastAllowed = new Date(today.getTime() + maxDaysAhead * 86400000);
  const atLastMonth = month.getFullYear() > lastAllowed.getFullYear() || (month.getFullYear() === lastAllowed.getFullYear() && month.getMonth() >= lastAllowed.getMonth());
  const daySlots = dayKey ? byDay.get(dayKey) || [] : [];

  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_220px]">
      <div className="min-w-0">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-semibold text-ink" aria-live="polite">
            {formatDate(month, { month: "long", year: "numeric" })}
          </h2>
          <div className="flex items-center gap-1">
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t("slots.previous_month")} disabled={atFirstMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t("slots.next_month")} disabled={atLastMonth} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1 text-center" role="grid" aria-label={t("slots.choose_date")} aria-busy={loading}>
          {weekdays.map((d) => (
            <div key={d} role="columnheader" className="py-1 text-[11.5px] font-medium text-ink-4">{weekdayName(d)}</div>
          ))}
          {cells.map((d, i) => {
            if (!d) return <div key={`pad-${i}`} />;
            const k = keyOf(month.getFullYear(), month.getMonth(), d);
            const has = byDay.has(k);
            const active = k === dayKey;
            return (
              <button
                key={k}
                type="button"
                role="gridcell"
                aria-selected={active}
                aria-label={has ? t("slots.day_available", { date: formatDate(new Date(month.getFullYear(), month.getMonth(), d), { weekday: "long", month: "long", day: "numeric" }), count: byDay.get(k).length }) : t("slots.day_none", { date: formatDate(new Date(month.getFullYear(), month.getMonth(), d), { weekday: "long", month: "long", day: "numeric" }) })}
                disabled={!has}
                onClick={() => {
                  setDayKey(k);
                  setPending(null);
                }}
                className={cn(
                  "mx-auto grid h-10 w-10 place-items-center rounded-lg text-[13px] tabular-nums transition-colors",
                  active ? "bg-primary font-semibold text-white" : has ? "bg-surface-3 font-medium text-ink hover:bg-surface-4" : "text-ink-4",
                  k === todayKey && !active && "ring-1 ring-inset ring-line-2"
                )}
              >
                {d}
              </button>
            );
          })}
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Globe aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
          <label htmlFor="slot-tz" className="sr-only">{t("slots.time_zone")}</label>
          <NativeSelect id="slot-tz" size="sm" className="w-auto max-w-[240px]" value={timezone} onChange={(e) => onTimezoneChange(e.target.value)}>
            {timezoneOptions([timezone]).map((tz) => (
              <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>
            ))}
          </NativeSelect>
          {onUse24hChange && (
            <button type="button" onClick={() => onUse24hChange(!use24h)} className="rounded-md px-2 py-1 text-[12px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink">
              {use24h ? t("slots.use_12h") : t("slots.use_24h")}
            </button>
          )}
        </div>
      </div>

      <div className="min-w-0">
        <p className="mb-3 text-[13px] font-medium text-ink-2">{dayKey ? formatLongDate(`${dayKey}T12:00:00Z`, "UTC") : t("slots.times")}</p>
        {loading ? (
          <SkeletonGroup label={t("slots.loading")} className="flex flex-col gap-2 pr-1">
            {[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10 w-full rounded-lg" />)}
          </SkeletonGroup>
        ) : error ? (
          <div className="space-y-2 py-2 text-[13px] text-ink-3" role="alert">
            <p>{error}</p>
            <Button type="button" size="sm" variant="outline" onClick={fetchMonth}>{t("slots.try_again")}</Button>
          </div>
        ) : !daySlots.length ? (
          <p className="py-2 text-[13px] text-ink-3">{byDay.size ? t("slots.pick_highlighted") : t("slots.none_this_month")}</p>
        ) : (
          <ul className="flex max-h-[360px] flex-col gap-2 overflow-y-auto pr-1">
            {daySlots.map((s) => {
              const isPending = pending?.start === s.start;
              const isSelected = selected?.start === s.start;
              return (
                <li key={s.start} className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setPending(s)}
                    aria-pressed={isPending || isSelected}
                    className={cn(
                      "h-10 flex-1 rounded-lg border text-[13px] font-medium tabular-nums transition-colors",
                      isPending || isSelected ? "border-line-2 bg-surface-4 text-ink" : "border-line-2 bg-surface-2 text-ink-2 hover:border-blue-400/60 hover:text-ink"
                    )}
                  >
                    {formatTime(s.start, timezone, use24h)}
                    {s.seats_left ? <span className="ml-1.5 text-[11.5px] font-normal text-ink-3">{t("slots.seats_left", { count: s.seats_left })}</span> : null}
                  </button>
                  {isPending && (
                    <Button type="button" className="h-10 flex-1" onClick={() => onPick(s)}>
                      {actionLabel ?? t("common:actions.next")}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
