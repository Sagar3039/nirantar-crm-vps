/**
 * Weekly availability editor: one row per day with an on/off switch, its time ranges,
 * and add / remove / copy-to-weekdays icon buttons. Edits the schedule passed in and marks it dirty.
 */
import { toast } from "sonner";
import { Plus, Trash2, Copy } from "lucide-react";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { NativeSelect } from "@/components/app/kit";
import { TIME_OPTIONS, WEEK_DAYS } from "./constants";
import { IconAction } from "./parts";
import { useTranslation } from "@/i18n/react";

function TimeSelect({ value, onChange, label }) {
  return (
    <NativeSelect size="sm" className="w-[112px]" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {/* Keep a stored value selectable even if it is not on the 30-minute grid. */}
      {!TIME_OPTIONS.includes(value) && value ? <option value={value}>{value}</option> : null}
      {TIME_OPTIONS.map((t) => (
        <option key={t} value={t}>{t}</option>
      ))}
    </NativeSelect>
  );
}

export default function WeeklyHoursEditor({ scheduleData, setScheduleData, setIsScheduleDirty }) {
  const { t } = useTranslation("settings");
  return (
    <ul className="divide-y divide-line border-t border-line">
      {WEEK_DAYS.map(({ key: day, labelKey }) => {
        const dayLabel = t(labelKey);
        const dayData = scheduleData.weekly_hours[day] || { enabled: false, slots: [] };
        const isChecked = dayData.enabled;
        const switchId = `avail-day-${day}`;

        const handleToggleDay = (checked) => {
          const updated = {
            ...scheduleData.weekly_hours,
            [day]: {
              enabled: checked,
              slots: checked && (!dayData.slots || dayData.slots.length === 0)
                ? [{ start: "08:00 AM", end: "05:00 PM" }]
                : [...(dayData.slots || [])]
            }
          };
          setScheduleData({ ...scheduleData, weekly_hours: updated });
          setIsScheduleDirty(true);
        };

        const handleAddSlot = () => {
          const curSlots = [...(dayData.slots || [])];
          curSlots.push({ start: "01:00 PM", end: "05:00 PM" });
          const updated = {
            ...scheduleData.weekly_hours,
            [day]: {
              ...dayData,
              slots: curSlots
            }
          };
          setScheduleData({ ...scheduleData, weekly_hours: updated });
          setIsScheduleDirty(true);
        };

        const handleRemoveSlot = (index) => {
          const curSlots = (dayData.slots || []).filter((_, i) => i !== index);
          const updated = {
            ...scheduleData.weekly_hours,
            [day]: {
              ...dayData,
              enabled: curSlots.length > 0,
              slots: curSlots
            }
          };
          setScheduleData({ ...scheduleData, weekly_hours: updated });
          setIsScheduleDirty(true);
        };

        const handleSlotChange = (index, key, val) => {
          const curSlots = (dayData.slots || []).map((slot, i) =>
            i === index ? { ...slot, [key]: val } : slot
          );
          const updated = {
            ...scheduleData.weekly_hours,
            [day]: {
              ...dayData,
              slots: curSlots
            }
          };
          setScheduleData({ ...scheduleData, weekly_hours: updated });
          setIsScheduleDirty(true);
        };

        const handleCopyToAllWeekdays = () => {
          const updated = { ...scheduleData.weekly_hours };
          const sourceSlots = dayData.slots || [{ start: "08:00 AM", end: "05:00 PM" }];
          ["Mon", "Tue", "Wed", "Thu", "Fri"].forEach((wDay) => {
            updated[wDay] = {
              enabled: true,
              slots: JSON.parse(JSON.stringify(sourceSlots))
            };
          });
          setScheduleData({ ...scheduleData, weekly_hours: updated });
          setIsScheduleDirty(true);
          toast.success(t("calendar.weekly.copied", { day: t(`calendar.week_days_short.${day.toLowerCase()}`) }));
        };

        const slots = dayData.slots || [];

        return (
          <li key={day} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-start sm:gap-4">
            <div className="flex h-8 w-36 shrink-0 items-center gap-3">
              <Switch id={switchId} checked={isChecked} onCheckedChange={handleToggleDay} />
              <label htmlFor={switchId} className={cn("text-[13px] font-medium", isChecked ? "text-ink" : "text-ink-3")}>
                {dayLabel}
              </label>
            </div>

            <div className="min-w-0 flex-1">
              {!isChecked ? (
                <p className="flex h-8 items-center text-[13px] text-ink-4">{t("calendar.weekly.unavailable")}</p>
              ) : slots.length === 0 ? (
                <div className="flex h-8 items-center gap-1">
                  <span className="text-[13px] text-ink-4">{t("calendar.weekly.no_hours")}</span>
                  <IconAction label={t("calendar.weekly.add_range", { day: dayLabel })} icon={Plus} onClick={handleAddSlot} />
                </div>
              ) : (
                <ul className="space-y-2">
                  {slots.map((slot, sIdx) => (
                    <li key={sIdx} className="flex flex-wrap items-center gap-2">
                      <TimeSelect
                        label={t("calendar.weekly.range_start", { day: dayLabel, n: sIdx + 1 })}
                        value={slot.start}
                        onChange={(val) => handleSlotChange(sIdx, "start", val)}
                      />
                      <span aria-hidden="true" className="text-ink-4">–</span>
                      <TimeSelect
                        label={t("calendar.weekly.range_end", { day: dayLabel, n: sIdx + 1 })}
                        value={slot.end}
                        onChange={(val) => handleSlotChange(sIdx, "end", val)}
                      />
                      <div className="flex items-center gap-0.5">
                        <IconAction
                          label={t("calendar.weekly.remove_range", { day: dayLabel, n: sIdx + 1 })}
                          icon={Trash2}
                          tone="danger"
                          onClick={() => handleRemoveSlot(sIdx)}
                        />
                        {sIdx === 0 && (
                          <>
                            <IconAction label={t("calendar.weekly.add_range", { day: dayLabel })} icon={Plus} onClick={handleAddSlot} />
                            <IconAction label={t("calendar.weekly.copy_to_weekdays", { day: dayLabel })} icon={Copy} onClick={handleCopyToAllWeekdays} />
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
