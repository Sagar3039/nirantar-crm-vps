/**
 * Create / edit a booking calendar (BookingCalendar doc). Everything here is read by the availability
 * engine and the booking callables (functions/src/calendarBooking.js):
 *   type (personal / round robin / collective / class / service) + team members, round-robin strategy, seats,
 *   availability (members' schedules or custom hours), interval, buffers, notice, booking window, daily limit,
 *   meeting format + video provider, intake questions + consent, reminders and notifications.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, ArrowUp, ArrowDown, X } from "lucide-react";
import { collection, query, where } from "firebase/firestore";
// BookingCalendar reads / writes: Firestore, or the VPS API for sub-accounts on PostgreSQL (src/lib/calendarsStore.js)
import { storeQuery, storeAdd, storeUpdate } from "@/lib/calendarsStore";
import { scopedList } from "@/lib/accountDocs";
import { db } from "@/lib/firebase";
import { FormDialog, Field, NativeSelect, Segmented, StatusPill } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { TIME_OPTIONS, TIMEZONES, defaultCalendarTimezone, ianaOfScheduleZone } from "./constants";
import { IconAction, PrefixInput } from "./parts";
import WeeklyHoursEditor from "./WeeklyHoursEditor";
import { overrideError, zoneMismatch } from "@/components/calendar/calendarModel";
import { browserTimeZone } from "@/lib/localeDefaults";

export const CALENDAR_TYPES = [
  { value: "personal", label: "Personal", hint: "One person's bookings." },
  { value: "round_robin", label: "Round robin", hint: "Bookings rotate across the team." },
  { value: "collective", label: "Collective", hint: "Everyone selected attends; only times all are free." },
  { value: "class", label: "Class", hint: "A group session with several seats per time." },
  { value: "service", label: "Service", hint: "Bookable service with seats (e.g. several chairs)." },
];
export const typeLabel = (v) => CALENDAR_TYPES.find((t) => t.value === v)?.label || "Personal";

const FIELD_TYPES = [
  { value: "text", label: "Short text" },
  { value: "textarea", label: "Paragraph" },
  { value: "email", label: "Email" },
  { value: "phone", label: "Phone" },
  { value: "number", label: "Number" },
  { value: "select", label: "Dropdown" },
  { value: "checkbox", label: "Checkbox" },
  { value: "date", label: "Date" },
];
const REMINDER_CHOICES = [
  { value: 10080, label: "1 week" },
  { value: 2880, label: "2 days" },
  { value: 1440, label: "1 day" },
  { value: 240, label: "4 hours" },
  { value: 120, label: "2 hours" },
  { value: 60, label: "1 hour" },
  { value: 30, label: "30 minutes" },
  { value: 15, label: "15 minutes" },
];
const NOTICE_CHOICES = [
  { value: 0, label: "No minimum" },
  { value: 15, label: "15 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 120, label: "2 hours" },
  { value: 240, label: "4 hours" },
  { value: 720, label: "12 hours" },
  { value: 1440, label: "1 day" },
  { value: 2880, label: "2 days" },
];
const DEFAULT_WEEK = () => ({
  Sun: { enabled: false, slots: [] },
  Mon: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] },
  Tue: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] },
  Wed: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] },
  Thu: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] },
  Fri: { enabled: true, slots: [{ start: "09:00 AM", end: "05:00 PM" }] },
  Sat: { enabled: false, slots: [] },
});
// Custom hours nobody set a zone for start in the sub-account's zone, else the viewer's, else IST. This used to fall back
// to New York (the first list entry) for any browser zone missing from the list - "Asia/Calcutta" included, the name
// Chrome reports on many Indian PCs - so Indian calendars took bookings at 6:30 PM-3:30 AM IST.

const slugify = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const newId = () => `q${Math.random().toString(36).slice(2, 8)}`;

const legacyType = (c) => {
  const t = String(c?.calendar_type || c?.type || "").toLowerCase();
  if (CALENDAR_TYPES.some((x) => x.value === t)) return t;
  if (t.includes("round")) return "round_robin";
  if (t.includes("collective")) return "collective";
  return "personal";
};

function formFrom(cal, currentUid, accountTimezone) {
  const c = cal || {};
  const appointmentType = c.appointment_type || "video";
  const schedTz = c.custom_schedule?.timezone || defaultCalendarTimezone(accountTimezone);
  return {
    name: c.name || c.title || "",
    slug: c.slug || "",
    description: c.description || "",
    group: c.group || "",
    calendar_type: legacyType(c),
    members: Array.isArray(c.members) && c.members.length ? c.members.map((m) => ({ uid: m.uid || m.id, priority: m.priority ?? 5 })) : currentUid ? [{ uid: currentUid, priority: 5 }] : [],
    round_robin_strategy: c.round_robin_strategy === "equal_distribution" ? "equal_distribution" : "availability",
    seats_per_slot: c.seats_per_slot || 10,
    duration_minutes: c.duration_minutes || 30,
    slot_interval_minutes: c.slot_interval_minutes || c.duration_minutes || 30,
    appointment_type: appointmentType,
    location: c.location || "",
    conference_provider: c.conference_provider || (appointmentType === "video" ? "google_meet" : "none"),
    availability_source: c.availability_source === "custom" ? "custom" : "members",
    custom_schedule: {
      timezone: schedTz,
      weekly_hours: c.custom_schedule?.weekly_hours || DEFAULT_WEEK(),
      date_specific_hours: c.custom_schedule?.date_specific_hours || [],
    },
    buffer_before: c.buffer_before || 0,
    buffer_after: c.buffer_after || 0,
    min_notice_minutes: c.min_notice_minutes ?? 60,
    max_days_ahead: c.max_days_ahead || 60,
    max_per_day: c.max_per_day || 0,
    form_fields: Array.isArray(c.form_fields) ? c.form_fields.map((f) => ({ ...f, options: Array.isArray(f.options) ? f.options.join(", ") : f.options || "" })) : [],
    consent: { enabled: Boolean(c.consent?.enabled), required: c.consent?.required !== false, text: c.consent?.text || "I agree to receive emails and text messages about this appointment." },
    reminders: {
      email_enabled: c.reminders?.email_enabled !== false,
      sms_enabled: c.reminders?.sms_enabled === true,
      offsets_minutes: Array.isArray(c.reminders?.offsets_minutes) ? c.reminders.offsets_minutes : [1440, 60],
    },
    notify_assigned_user: c.notify_assigned_user !== false,
    allow_reschedule: c.allow_reschedule !== false,
    allow_cancel: c.allow_cancel !== false,
  };
}

function ToggleLine({ id, label, hint, checked, onChange }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <label htmlFor={id} className="text-[13px] font-medium text-ink">{label}</label>
        {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}

/** accountTimezone: the sub-account's own zone (SubAccount.timezone), the default for new custom hours. */
export default function CalendarEditorDialog({ open, onOpenChange, accountId, calendar, staffList, groups, currentUid, onSaved, accountTimezone }) {
  const [tab, setTab] = useState("details");
  const [form, setForm] = useState(() => formFrom(calendar, currentUid, accountTimezone));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [customFields, setCustomFields] = useState([]);
  const [overrideDraft, setOverrideDraft] = useState({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
  const draftError = overrideDraft.date ? overrideError(overrideDraft) : "";
  // Read when the dialog opens; the account's zone arriving later must not reset a form being edited.
  const accountTzRef = useRef(accountTimezone);
  accountTzRef.current = accountTimezone;

  useEffect(() => {
    if (open) {
      setForm(formFrom(calendar, currentUid, accountTzRef.current));
      setErrors({});
      setTab("details");
    }
  }, [open, calendar, currentUid]);

  useEffect(() => {
    if (!open || !accountId) return;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    scopedList("CustomField", accountId)
      .then((list) => setCustomFields(list.filter((f) => !f.object_type || /contact/i.test(f.object_type))))
      .catch(() => setCustomFields([]));
  }, [open, accountId]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const isTeam = form.calendar_type === "round_robin" || form.calendar_type === "collective";
  const isSeated = form.calendar_type === "class" || form.calendar_type === "service";
  const staffById = useMemo(() => Object.fromEntries(staffList.map((s) => [s.id, s])), [staffList]);

  const toggleMember = (uid, on) => {
    if (form.calendar_type === "personal" || isSeated) return set({ members: on ? [{ uid, priority: 5 }] : [] });
    set({ members: on ? [...form.members, { uid, priority: 5 }] : form.members.filter((m) => m.uid !== uid) });
  };

  const setField = (i, patch) => set({ form_fields: form.form_fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const moveField = (i, d) => {
    const list = [...form.form_fields];
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    set({ form_fields: list });
  };

  const validate = async () => {
    const e = {};
    if (!form.name.trim()) e.name = "Enter a calendar name.";
    const slug = slugify(form.slug || form.name);
    if (!slug) e.slug = "Enter a URL slug.";
    if (!form.members.length) e.members = "Pick at least one team member.";
    if (form.calendar_type === "collective" && form.members.length < 2) e.members = "A collective calendar needs at least two team members.";
    if (form.form_fields.some((f) => !String(f.label || "").trim())) e.form = "Every question needs a label.";
    if (form.form_fields.some((f) => f.type === "select" && !String(f.options || "").trim())) e.form = "Dropdown questions need options.";
    if (slug && !e.slug) {
      const snap = await storeQuery(accountId, "BookingCalendar", query(collection(db, "BookingCalendar"), where("sub_account_id", "==", accountId), where("slug", "==", slug)), { slug });
      if (snap.docs.some((d) => d.id !== calendar?.id)) e.slug = "Another calendar already uses this URL.";
      else if (groups.some((g) => g.slug === slug)) e.slug = "A calendar group already uses this URL.";
    }
    setErrors(e);
    if (e.name || e.slug) setTab("details");
    else if (e.members) setTab("team");
    else if (e.form) setTab("form");
    return Object.keys(e).length === 0 ? slug : null;
  };

  const save = async () => {
    setSaving(true);
    try {
      const slug = await validate();
      if (!slug) return;
      const members = form.members
        .filter((m) => staffById[m.uid] || calendar?.members?.some((x) => (x.uid || x.id) === m.uid))
        .map((m) => {
          const s = staffById[m.uid];
          const prev = calendar?.members?.find((x) => (x.uid || x.id) === m.uid) || {};
          return { uid: m.uid, email: s?.email || prev.email || "", name: s?.name || prev.name || "", priority: Number(m.priority) || 5 };
        });
      const tz = form.availability_source === "custom" ? ianaOfScheduleZone(form.custom_schedule.timezone) : calendar?.timezone || "";
      const now = new Date().toISOString();
      // Saving custom hours whose zone was changed by the time zone repair (or kept on New York) records the choice.
      const zoneChoice =
        calendar?.timezone_repair && !calendar.timezone_repair.acknowledged_at
          ? { timezone_repair: { ...calendar.timezone_repair, acknowledged_at: now }, ...(form.custom_schedule.timezone === calendar.timezone_repair.from ? { timezone_confirmed: true } : {}) }
          : {};
      const payload = {
        name: form.name.trim(),
        title: form.name.trim(),
        slug,
        description: form.description.trim(),
        group: form.group || "",
        calendar_type: form.calendar_type,
        type: typeLabel(form.calendar_type),
        mode: form.calendar_type === "collective" ? "collective" : "round_robin",
        members,
        member_uids: members.map((m) => m.uid),
        round_robin_strategy: form.round_robin_strategy,
        seats_per_slot: isSeated ? Math.max(1, Number(form.seats_per_slot) || 1) : 1,
        duration_minutes: Number(form.duration_minutes) || 30,
        slot_interval_minutes: Number(form.slot_interval_minutes) || Number(form.duration_minutes) || 30,
        appointment_type: form.appointment_type,
        location: form.location.trim(),
        conference_provider: form.appointment_type === "video" ? form.conference_provider : "none",
        availability_source: form.availability_source,
        custom_schedule: form.custom_schedule,
        timezone: tz || accountTimezone || browserTimeZone(),
        ...zoneChoice,
        buffer_before: Number(form.buffer_before) || 0,
        buffer_after: Number(form.buffer_after) || 0,
        min_notice_minutes: Number(form.min_notice_minutes) || 0,
        max_days_ahead: Number(form.max_days_ahead) || 60,
        max_per_day: Number(form.max_per_day) || 0,
        form_fields: form.form_fields.map((f) => ({
          id: f.id || newId(),
          label: String(f.label).trim(),
          type: f.type || "text",
          required: Boolean(f.required),
          options: f.type === "select" ? String(f.options || "").split(",").map((o) => o.trim()).filter(Boolean) : [],
          map_to: f.map_to || "",
        })),
        consent: { enabled: form.consent.enabled, required: form.consent.required, text: form.consent.text.trim() },
        reminders: form.reminders,
        notify_assigned_user: form.notify_assigned_user,
        allow_reschedule: form.allow_reschedule,
        allow_cancel: form.allow_cancel,
        sub_account_id: accountId,
        updated_at: now,
      };
      if (calendar?.id) {
        await storeUpdate(accountId, "BookingCalendar", calendar.id, payload);
        toast.success("Calendar updated");
      } else {
        await storeAdd(accountId, "BookingCalendar", { ...payload, active: true, owner_uid: currentUid || null, created_at: now });
        toast.success("Calendar created");
      }
      onOpenChange(false);
      onSaved?.();
    } catch (err) {
      console.error("Failed to save calendar:", err);
      toast.error("Could not save the calendar. Check that you have permission to edit calendars.");
    } finally {
      setSaving(false);
    }
  };

  const numberField = (key, props = {}) => (
    <Input type="number" inputMode="numeric" min="0" className="tabular-nums" value={form[key]} onChange={(e) => set({ [key]: e.target.value })} {...props} />
  );

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={calendar ? `Edit ${calendar.title || calendar.name || "Calendar"}` : "New Calendar"}
      description="Who can be booked, when, and what contacts are asked."
      onSubmit={save}
      submitting={saving}
      submitText={saving ? "Saving…" : calendar ? "Save Changes" : "Create Calendar"}
    >
      <div className="flex flex-col gap-5">
        <Segmented
          aria-label="Calendar settings section"
          value={tab}
          onChange={setTab}
          items={[
            { key: "details", label: "Details" },
            { key: "team", label: "Team" },
            { key: "availability", label: "Availability" },
            { key: "form", label: "Booking Form" },
            { key: "notifications", label: "Notifications" },
          ]}
        />

        {tab === "details" && (
          <div className="flex flex-col gap-4">
            <Field label="Calendar name" required error={errors.name}>
              <Input
                autoComplete="off"
                placeholder="e.g. Discovery Call"
                value={form.name}
                onChange={(e) => set({ name: e.target.value, slug: calendar || (form.slug && form.slug !== slugify(form.name)) ? form.slug : slugify(e.target.value) })}
              />
            </Field>
            <Field label="URL slug" required hint="Lowercase letters, numbers and dashes." error={errors.slug}>
              <PrefixInput prefix={`/book/${accountId}/`} autoComplete="off" spellCheck={false} placeholder="discovery-call" value={form.slug} onChange={(e) => set({ slug: e.target.value })} />
            </Field>
            <Field label="Description" hint="Shown on the booking page.">
              <Textarea rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} className="resize-none" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Group">
                <NativeSelect value={form.group} onChange={(e) => set({ group: e.target.value })}>
                  <option value="">Not grouped</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Duration (minutes)">
                {numberField("duration_minutes", { min: "5", step: "5" })}
              </Field>
              <Field label="Meeting format">
                <NativeSelect
                  value={form.appointment_type}
                  onChange={(e) => {
                    const v = e.target.value;
                    set({ appointment_type: v, conference_provider: v === "video" ? form.conference_provider === "none" ? "google_meet" : form.conference_provider : "none" });
                  }}
                >
                  <option value="video">Video call</option>
                  <option value="phone">Phone call</option>
                  <option value="in_person">In person</option>
                </NativeSelect>
              </Field>
              {form.appointment_type === "video" ? (
                <Field label="Video link" hint="Created on the assigned user's connected calendar when booked.">
                  <NativeSelect value={form.conference_provider} onChange={(e) => set({ conference_provider: e.target.value })}>
                    <option value="google_meet">Google Meet (Google Calendar connection)</option>
                    <option value="teams">Microsoft Teams (Outlook / Microsoft 365 connection)</option>
                    <option value="none">None, use the location below</option>
                  </NativeSelect>
                </Field>
              ) : (
                <div />
              )}
            </div>
            <Field label={form.appointment_type === "in_person" ? "Address" : form.appointment_type === "phone" ? "Phone details" : "Location or link"} hint={form.appointment_type === "phone" ? "e.g. We'll call the number you give us." : undefined}>
              <Input value={form.location} onChange={(e) => set({ location: e.target.value })} autoComplete="off" />
            </Field>
          </div>
        )}

        {tab === "team" && (
          <div className="flex flex-col gap-4">
            <Field label="Calendar type">
              <NativeSelect
                value={form.calendar_type}
                onChange={(e) => {
                  const t = e.target.value;
                  set({ calendar_type: t, members: t === "personal" || t === "class" || t === "service" ? form.members.slice(0, 1) : form.members });
                }}
              >
                {CALENDAR_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>{t.label} — {t.hint}</option>
                ))}
              </NativeSelect>
            </Field>
            {isSeated && (
              <Field label="Seats per time slot" hint="How many contacts can book the same time.">
                {numberField("seats_per_slot", { min: "1" })}
              </Field>
            )}
            {form.calendar_type === "round_robin" && (
              <Field label="Distribution" hint="How bookings are shared across the team.">
                <NativeSelect value={form.round_robin_strategy} onChange={(e) => set({ round_robin_strategy: e.target.value })}>
                  <option value="availability">Optimize for availability (show every open time; higher priority first)</option>
                  <option value="equal_distribution">Optimize for equal distribution (offer the least-booked member first)</option>
                </NativeSelect>
              </Field>
            )}
            <div className="space-y-1.5">
              <p className="text-[12.5px] font-medium text-ink-2">{isTeam ? "Team members" : "Assigned user"}</p>
              {errors.members && <p role="alert" className="text-[12px] text-red-400">{errors.members}</p>}
              <ul className="divide-y divide-line rounded-lg border border-line">
                {staffList.length === 0 && <li className="px-3 py-3 text-[13px] text-ink-3">No team members found for this account.</li>}
                {staffList.map((s) => {
                  const m = form.members.find((x) => x.uid === s.id);
                  const id = `cal-member-${s.id}`;
                  return (
                    <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                      <input
                        id={id}
                        type={isTeam ? "checkbox" : "radio"}
                        name="cal-member"
                        checked={Boolean(m)}
                        onChange={(e) => toggleMember(s.id, e.target.checked)}
                        className="h-4 w-4 accent-primary"
                      />
                      <label htmlFor={id} className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-ink">{s.name}</span>
                        <span className="block truncate text-[12px] text-ink-3">{s.email}</span>
                      </label>
                      {m && form.calendar_type === "round_robin" && (
                        <NativeSelect
                          size="sm"
                          className="w-[130px]"
                          aria-label={`Priority for ${s.name}`}
                          value={String(m.priority)}
                          onChange={(e) => set({ members: form.members.map((x) => (x.uid === s.id ? { ...x, priority: Number(e.target.value) } : x)) })}
                        >
                          <option value="9">High priority</option>
                          <option value="5">Medium priority</option>
                          <option value="1">Low priority</option>
                        </NativeSelect>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        )}

        {tab === "availability" && (
          <div className="flex flex-col gap-4">
            <Field label="Hours come from">
              <NativeSelect value={form.availability_source} onChange={(e) => set({ availability_source: e.target.value })}>
                <option value="members">Each team member's schedule (Settings › Calendars › Availability)</option>
                <option value="custom">Custom hours for this calendar</option>
              </NativeSelect>
            </Field>
            {form.availability_source === "custom" && (
              <div className="flex flex-col gap-3 rounded-lg border border-line">
                <div className="px-4 pt-3">
                  <Field label="Time zone">
                    <NativeSelect value={form.custom_schedule.timezone} onChange={(e) => set({ custom_schedule: { ...form.custom_schedule, timezone: e.target.value } })}>
                      {/* A saved zone that isn't in the short list still shows as itself (not as the first entry). */}
                      {!TIMEZONES.some((t) => t.value === form.custom_schedule.timezone) && form.custom_schedule.timezone && (
                        <option value={form.custom_schedule.timezone}>{form.custom_schedule.timezone}</option>
                      )}
                      {TIMEZONES.map((t) => (
                        <option key={t.value} value={t.value}>{t.label}</option>
                      ))}
                    </NativeSelect>
                  </Field>
                  {(() => {
                    const repair = calendar?.timezone_repair;
                    if (repair && !repair.acknowledged_at) {
                      return (
                        <p role="status" className="mt-2 text-[12px] text-ink-3">
                          The time zone was changed from {ianaOfScheduleZone(repair.from) || repair.from} to {ianaOfScheduleZone(repair.to) || repair.to} because New York was an old default, not a choice. Saving keeps the zone selected above.
                        </p>
                      );
                    }
                    const mismatch = zoneMismatch(form.custom_schedule.timezone, accountTimezone);
                    return mismatch ? (
                      <p role="status" className="mt-2 text-[12px] text-amber-300">
                        These hours are in {mismatch.scheduleZone.replace(/_/g, " ")} time, but this account is set to {mismatch.accountZone.replace(/_/g, " ")}: 8:00 AM here is {mismatch.example} there.
                      </p>
                    ) : null;
                  })()}
                </div>
                <WeeklyHoursEditor
                  scheduleData={form.custom_schedule}
                  setScheduleData={(next) => set({ custom_schedule: next })}
                  setIsScheduleDirty={() => {}}
                />
                <div className="space-y-2 border-t border-line px-4 py-3">
                  <p className="text-[12.5px] font-medium text-ink-2">Date overrides</p>
                  {form.custom_schedule.date_specific_hours.map((o, i) => (
                    <div key={`${o.date}-${i}`} className="flex items-center gap-2 text-[13px]">
                      <span className="font-mono text-ink">{o.date}</span>
                      <span className="text-ink-3">{o.unavailable ? "Unavailable" : `${o.startTime} – ${o.endTime}`}</span>
                      <IconAction
                        label={`Remove override for ${o.date}`}
                        icon={X}
                        tone="danger"
                        onClick={() => set({ custom_schedule: { ...form.custom_schedule, date_specific_hours: form.custom_schedule.date_specific_hours.filter((_, j) => j !== i) } })}
                      />
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" aria-label="Override date" className="w-[160px] tabular-nums" value={overrideDraft.date} onChange={(e) => setOverrideDraft({ ...overrideDraft, date: e.target.value })} />
                    <NativeSelect size="sm" className="w-[140px]" aria-label="Override type" value={overrideDraft.unavailable ? "off" : "hours"} onChange={(e) => setOverrideDraft({ ...overrideDraft, unavailable: e.target.value === "off" })}>
                      <option value="off">Unavailable</option>
                      <option value="hours">Custom hours</option>
                    </NativeSelect>
                    {!overrideDraft.unavailable && (
                      <>
                        <NativeSelect size="sm" className="w-[112px]" aria-label="Override start" value={overrideDraft.startTime} onChange={(e) => setOverrideDraft({ ...overrideDraft, startTime: e.target.value })}>
                          {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                        </NativeSelect>
                        <NativeSelect size="sm" className="w-[112px]" aria-label="Override end" value={overrideDraft.endTime} onChange={(e) => setOverrideDraft({ ...overrideDraft, endTime: e.target.value })}>
                          {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                        </NativeSelect>
                      </>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!overrideDraft.date || Boolean(draftError)}
                      onClick={() => {
                        if (overrideError(overrideDraft)) return;
                        set({ custom_schedule: { ...form.custom_schedule, date_specific_hours: [...form.custom_schedule.date_specific_hours, { ...overrideDraft }] } });
                        setOverrideDraft({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
                      }}
                    >
                      <Plus aria-hidden="true" />
                      Add Override
                    </Button>
                  </div>
                  {draftError && <p role="alert" className="text-[12px] text-red-400">{draftError}</p>}
                </div>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Slot interval (min)" hint="Gap between start times.">{numberField("slot_interval_minutes", { min: "5", step: "5" })}</Field>
              <Field label="Buffer before (min)">{numberField("buffer_before")}</Field>
              <Field label="Buffer after (min)">{numberField("buffer_after")}</Field>
              <Field label="Minimum notice">
                <NativeSelect value={String(form.min_notice_minutes)} onChange={(e) => set({ min_notice_minutes: Number(e.target.value) })}>
                  {[...NOTICE_CHOICES, ...(NOTICE_CHOICES.some((n) => n.value === Number(form.min_notice_minutes)) ? [] : [{ value: Number(form.min_notice_minutes), label: `${form.min_notice_minutes} minutes` }])].map((n) => (
                    <option key={n.value} value={String(n.value)}>{n.label}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label="Book up to (days ahead)">{numberField("max_days_ahead", { min: "1" })}</Field>
              <Field label="Max bookings per day" hint="Per team member. 0 = no limit.">{numberField("max_per_day")}</Field>
            </div>
          </div>
        )}

        {tab === "form" && (
          <div className="flex flex-col gap-4">
            <p className="text-[12.5px] text-ink-3">Name, email and phone are always asked. Add your own questions below; answers are saved on the appointment, and on the contact when mapped to a custom field.</p>
            {errors.form && <p role="alert" className="text-[12px] text-red-400">{errors.form}</p>}
            {form.form_fields.length > 0 && (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {form.form_fields.map((f, i) => (
                  <li key={f.id || i} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1.4fr)_140px_minmax(0,1fr)_auto] sm:items-center">
                    <Input aria-label={`Question ${i + 1} label`} placeholder="Question" value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
                    <NativeSelect size="sm" aria-label={`Question ${i + 1} type`} value={f.type || "text"} onChange={(e) => setField(i, { type: e.target.value })}>
                      {FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                    </NativeSelect>
                    <NativeSelect size="sm" aria-label={`Question ${i + 1} saves to`} value={f.map_to || ""} onChange={(e) => setField(i, { map_to: e.target.value })}>
                      <option value="">Don't save to contact</option>
                      {customFields.map((cf) => <option key={cf.id} value={cf.id}>Contact: {cf.field_name || cf.name || cf.id}</option>)}
                    </NativeSelect>
                    <div className="flex items-center gap-1">
                      <label className="flex items-center gap-1.5 pr-1 text-[12px] text-ink-3">
                        <input type="checkbox" checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} className="h-3.5 w-3.5 accent-primary" />
                        Required
                      </label>
                      <IconAction label={`Move question ${i + 1} up`} icon={ArrowUp} onClick={() => moveField(i, -1)} disabled={i === 0} />
                      <IconAction label={`Move question ${i + 1} down`} icon={ArrowDown} onClick={() => moveField(i, 1)} disabled={i === form.form_fields.length - 1} />
                      <IconAction label={`Remove question ${i + 1}`} icon={Trash2} tone="danger" onClick={() => set({ form_fields: form.form_fields.filter((_, j) => j !== i) })} />
                    </div>
                    {f.type === "select" && (
                      <Input className="sm:col-span-4" aria-label={`Question ${i + 1} options`} placeholder="Options, separated by commas" value={f.options} onChange={(e) => setField(i, { options: e.target.value })} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button type="button" size="sm" variant="outline" onClick={() => set({ form_fields: [...form.form_fields, { id: newId(), label: "", type: "text", required: false, options: "", map_to: "" }] })}>
                <Plus aria-hidden="true" />
                Add Question
              </Button>
            </div>
            <div className="rounded-lg border border-line px-4 py-1">
              <ToggleLine id="cal-consent" label="Consent checkbox" hint="Shown above the Book button. Recorded on the appointment." checked={form.consent.enabled} onChange={(v) => set({ consent: { ...form.consent, enabled: v } })} />
              {form.consent.enabled && (
                <div className="space-y-3 pb-3">
                  <Field label="Consent text">
                    <Textarea rows={2} className="resize-none" value={form.consent.text} onChange={(e) => set({ consent: { ...form.consent, text: e.target.value } })} />
                  </Field>
                  <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                    <input type="checkbox" checked={form.consent.required} onChange={(e) => set({ consent: { ...form.consent, required: e.target.checked } })} className="h-3.5 w-3.5 accent-primary" />
                    Required to book (SMS reminders are only sent when it is accepted)
                  </label>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "notifications" && (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg border border-line px-4 py-1 divide-y divide-line">
              <ToggleLine id="cal-rem-email" label="Email reminders" hint="Sent under your business name with the link to reschedule or cancel. Guests get their own." checked={form.reminders.email_enabled} onChange={(v) => set({ reminders: { ...form.reminders, email_enabled: v } })} />
              <ToggleLine id="cal-rem-sms" label="SMS confirmations and reminders" hint="Sent from this account's Twilio number. Contacts with SMS DND are skipped." checked={form.reminders.sms_enabled} onChange={(v) => set({ reminders: { ...form.reminders, sms_enabled: v } })} />
              <ToggleLine id="cal-notify-user" label="Notify the assigned user" hint="Email the team member on new, moved and cancelled bookings." checked={form.notify_assigned_user} onChange={(v) => set({ notify_assigned_user: v })} />
              <ToggleLine id="cal-allow-resched" label="Let contacts reschedule" hint="From the link in their confirmation and reminders." checked={form.allow_reschedule} onChange={(v) => set({ allow_reschedule: v })} />
              <ToggleLine id="cal-allow-cancel" label="Let contacts cancel" checked={form.allow_cancel} onChange={(v) => set({ allow_cancel: v })} />
            </div>
            <div className="space-y-2">
              <p className="text-[12.5px] font-medium text-ink-2">Send reminders</p>
              <div className="flex flex-wrap gap-1.5">
                {form.reminders.offsets_minutes.length === 0 && <span className="text-[12.5px] text-ink-3">No reminders.</span>}
                {[...form.reminders.offsets_minutes].sort((a, b) => b - a).map((o) => (
                  <StatusPill key={o} tone="blue" dot={false} className="gap-1 pr-1">
                    {REMINDER_CHOICES.find((r) => r.value === o)?.label || `${o} min`} before
                    <button
                      type="button"
                      aria-label={`Remove ${o} minute reminder`}
                      onClick={() => set({ reminders: { ...form.reminders, offsets_minutes: form.reminders.offsets_minutes.filter((x) => x !== o) } })}
                      className="grid h-4 w-4 place-items-center rounded-full hover:bg-surface-4"
                    >
                      <X aria-hidden="true" className="h-3 w-3" />
                    </button>
                  </StatusPill>
                ))}
              </div>
              <NativeSelect
                size="sm"
                className="w-[200px]"
                aria-label="Add a reminder"
                value=""
                disabled={form.reminders.offsets_minutes.length >= 5}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v && !form.reminders.offsets_minutes.includes(v)) set({ reminders: { ...form.reminders, offsets_minutes: [...form.reminders.offsets_minutes, v] } });
                }}
              >
                <option value="">Add a reminder…</option>
                {REMINDER_CHOICES.filter((r) => !form.reminders.offsets_minutes.includes(r.value)).map((r) => (
                  <option key={r.value} value={r.value}>{r.label} before</option>
                ))}
              </NativeSelect>
            </div>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
