/**
 * Create / edit a booking calendar (BookingCalendar doc). Everything here is read by the availability
 * engine and the booking callables (functions/src/calendarBooking.js):
 *   type (personal / round robin / collective / class / service) + team members, round-robin strategy, seats,
 *   availability (members' schedules or custom hours), interval, buffers, notice, booking window, daily limit,
 *   meeting format + video provider, intake questions + consent, reminders and notifications.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2, ArrowUp, ArrowDown, X, TriangleAlert, Loader2 } from "lucide-react";
// BookingCalendar reads / writes: Firestore, or the VPS API for sub-accounts on PostgreSQL (src/lib/calendarsStore.js)
import { storeQuery, storeAdd, storeUpdate } from "@/lib/calendarsStore";
import { vpsList } from "@/lib/vpsRecords";
import { connectOAuthCalendar, listCalendarConnections } from "@/lib/calendarSyncApi";
import { FormDialog, Field, NativeSelect, Segmented, StatusPill } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { TIME_OPTIONS, TIMEZONES, OVERRIDE_ERROR_KEYS, defaultCalendarTimezone, ianaOfScheduleZone } from "./constants";
import { IconAction, PrefixInput } from "./parts";
import WeeklyHoursEditor from "./WeeklyHoursEditor";
import { overrideError, zoneMismatch } from "@/components/calendar/calendarModel";
import { browserTimeZone } from "@/lib/localeDefaults";
import { useTranslation } from "@/i18n/react";

// `label` is the English name saved on the calendar (`type`); screens show t("calendar.types.<value>") and
// t("calendar.types.<value>_hint") (namespace "settings").
export const CALENDAR_TYPES = [
  { value: "personal", label: "Personal" }, // i18n-ignore
  { value: "round_robin", label: "Round robin" }, // i18n-ignore
  { value: "collective", label: "Collective" }, // i18n-ignore
  { value: "class", label: "Class" }, // i18n-ignore
  { value: "service", label: "Service" }, // i18n-ignore
];
export const typeLabel = (v) => CALENDAR_TYPES.find((t) => t.value === v)?.label || "Personal"; // i18n-ignore (saved value)

// Labels: settings:calendar.editor.field_types.<value>.
const FIELD_TYPES = ["text", "textarea", "email", "phone", "number", "select", "checkbox", "date"];
// Minutes; shown with durationLabel().
const REMINDER_CHOICES = [10080, 2880, 1440, 240, 120, 60, 30, 15];
const NOTICE_CHOICES = [0, 15, 30, 60, 120, 240, 720, 1440, 2880];
/** 10080 -> "1 week", 2880 -> "2 days", 60 -> "1 hour", 30 -> "30 minutes"; 0 -> "No minimum". */
const durationLabel = (t, m) =>
  m === 0 ? t("calendar.editor.durations.no_minimum")
    : m % 10080 === 0 ? t("calendar.editor.durations.weeks", { count: m / 10080 })
      : m % 1440 === 0 ? t("calendar.editor.durations.days", { count: m / 1440 })
        : m % 60 === 0 ? t("calendar.editor.durations.hours", { count: m / 60 })
          : t("calendar.editor.durations.minutes", { count: m });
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
  // A new calendar starts as a phone call: a video call needs a connected Google / Microsoft calendar for its link.
  const appointmentType = c.appointment_type || (cal ? "video" : "phone");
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
export default function CalendarEditorDialog({ open, onOpenChange, accountId, calendar, staffList, groups, currentUid, isAdmin = false, onSaved, accountTimezone }) {
  const { t } = useTranslation("settings");
  const [tab, setTab] = useState("details");
  const [form, setForm] = useState(() => formFrom(calendar, currentUid, accountTimezone));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [customFields, setCustomFields] = useState([]);
  const [overrideDraft, setOverrideDraft] = useState({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
  // Who the booking's meeting link is made for: { uid, connections: provider -> connected } (null: not known yet).
  const hostUid = form.members[0]?.uid || currentUid || "";
  const [host, setHost] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const formatTouched = useRef(false);
  const draftError = overrideDraft.date ? overrideError(overrideDraft) : "";
  const draftErrorText = draftError && OVERRIDE_ERROR_KEYS[draftError] ? t(OVERRIDE_ERROR_KEYS[draftError]) : draftError;
  // Read when the dialog opens; the account's zone arriving later must not reset a form being edited.
  const accountTzRef = useRef(accountTimezone);
  accountTzRef.current = accountTimezone;

  useEffect(() => {
    if (open) {
      setForm(formFrom(calendar, currentUid, accountTzRef.current));
      setErrors({});
      setTab("details");
      setHost(null);
      formatTouched.current = false;
    }
  }, [open, calendar, currentUid]);

  const loadConnections = async (uid) => {
    if (uid && uid !== currentUid && !isAdmin) return null; // the server shows a teammate's connections to admins only
    try {
      const data = await listCalendarConnections(accountId, uid && uid !== currentUid ? uid : undefined);
      const on = (data?.connections || []).filter((c) => c.status === "connected").map((c) => c.provider);
      return { uid, google: on.includes("google"), outlook: on.includes("outlook") };
    } catch {
      return null; // not known: no warning
    }
  };
  useEffect(() => {
    if (!open || !accountId) return undefined;
    let alive = true;
    loadConnections(hostUid).then((h) => alive && setHost(h));
    return () => { alive = false; };
  }, [open, accountId, hostUid]);
  // A new calendar of someone whose Google is connected starts as a Google Meet call instead.
  useEffect(() => {
    if (open && !calendar && host?.google && !formatTouched.current) setForm((f) => ({ ...f, appointment_type: "video", conference_provider: "google_meet" }));
  }, [open, calendar, host]);

  const connectGoogle = async () => {
    setConnecting(true);
    try {
      await connectOAuthCalendar(accountId, "google");
      setHost(await loadConnections(hostUid));
    } catch (err) {
      toast.error(err?.message || t("calendar.editor.video_warning.connect_failed"));
    } finally {
      setConnecting(false);
    }
  };
  const videoProvider = form.conference_provider === "teams" ? "outlook" : "google";
  const noVideoLink = form.appointment_type === "video" && (form.conference_provider === "none" ? !form.location.trim() : Boolean(host) && !host[videoProvider]);

  useEffect(() => {
    if (!open || !accountId) return;
    // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
    vpsList(accountId, "CustomField", { sub_account_id: accountId })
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
    if (!form.name.trim()) e.name = t("calendar.editor.errors.name");
    const slug = slugify(form.slug || form.name);
    if (!slug) e.slug = t("calendar.editor.errors.slug");
    if (!form.members.length) e.members = t("calendar.editor.errors.members");
    if (form.calendar_type === "collective" && form.members.length < 2) e.members = t("calendar.editor.errors.collective_members");
    if (form.form_fields.some((f) => !String(f.label || "").trim())) e.form = t("calendar.editor.errors.question_label");
    if (form.form_fields.some((f) => f.type === "select" && !String(f.options || "").trim())) e.form = t("calendar.editor.errors.dropdown_options");
    if (slug && !e.slug) {
      const snap = await storeQuery(accountId, "BookingCalendar", null, { slug });
      if (snap.docs.some((d) => d.id !== calendar?.id)) e.slug = t("calendar.editor.errors.slug_taken");
      else if (groups.some((g) => g.slug === slug)) e.slug = t("calendar.editor.errors.slug_taken_group");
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
        toast.success(t("calendar.editor.toasts.updated"));
      } else {
        await storeAdd(accountId, "BookingCalendar", { ...payload, active: true, owner_uid: currentUid || null, created_at: now });
        toast.success(t("calendar.editor.toasts.created"));
      }
      onOpenChange(false);
      onSaved?.();
    } catch (err) {
      console.error("Failed to save calendar:", err);
      toast.error(t("calendar.editor.toasts.save_failed"));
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
      title={calendar ? t("calendar.editor.title_edit", { name: calendar.title || calendar.name || t("calendar.editor.calendar_fallback") }) : t("calendar.editor.title_new")}
      description={t("calendar.editor.description")}
      onSubmit={save}
      submitting={saving}
      submitText={saving ? t("common:status.saving") : calendar ? t("common:actions.save_changes") : t("calendar.editor.create")}
    >
      <div className="flex flex-col gap-5">
        <Segmented
          aria-label={t("calendar.editor.sections_label")}
          value={tab}
          onChange={setTab}
          items={[
            { key: "details", label: t("calendar.editor.tabs.details") },
            { key: "team", label: t("calendar.editor.tabs.team") },
            { key: "availability", label: t("calendar.editor.tabs.availability") },
            { key: "form", label: t("calendar.editor.tabs.form") },
            { key: "notifications", label: t("calendar.editor.tabs.notifications") },
          ]}
        />

        {tab === "details" && (
          <div className="flex flex-col gap-4">
            <Field label={t("calendar.editor.fields.name")} required error={errors.name}>
              <Input
                autoComplete="off"
                placeholder={t("calendar.editor.fields.name_placeholder")}
                value={form.name}
                onChange={(e) => set({ name: e.target.value, slug: calendar || (form.slug && form.slug !== slugify(form.name)) ? form.slug : slugify(e.target.value) })}
              />
            </Field>
            <Field label={t("calendar.editor.fields.slug")} required hint={t("calendar.editor.fields.slug_hint")} error={errors.slug}>
              <PrefixInput prefix={`/book/${accountId}/`} autoComplete="off" spellCheck={false} placeholder="discovery-call" value={form.slug} onChange={(e) => set({ slug: e.target.value })} />
            </Field>
            <Field label={t("calendar.editor.fields.description")} hint={t("calendar.editor.fields.description_hint")}>
              <Textarea rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} className="resize-none" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("calendar.editor.fields.group")}>
                <NativeSelect value={form.group} onChange={(e) => set({ group: e.target.value })}>
                  <option value="">{t("calendar.editor.fields.not_grouped")}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("calendar.editor.fields.duration")}>
                {numberField("duration_minutes", { min: "5", step: "5" })}
              </Field>
              <Field label={t("calendar.editor.fields.meeting_format")}>
                <NativeSelect
                  value={form.appointment_type}
                  onChange={(e) => {
                    const v = e.target.value;
                    formatTouched.current = true;
                    set({ appointment_type: v, conference_provider: v === "video" ? form.conference_provider === "none" ? "google_meet" : form.conference_provider : "none" });
                  }}
                >
                  <option value="video">{t("calendar.editor.formats.video")}</option>
                  <option value="phone">{t("calendar.editor.formats.phone")}</option>
                  <option value="in_person">{t("calendar.editor.formats.in_person")}</option>
                </NativeSelect>
              </Field>
              {form.appointment_type === "video" ? (
                <Field label={t("calendar.editor.fields.video_link")} hint={t("calendar.editor.fields.video_link_hint")}>
                  <NativeSelect value={form.conference_provider} onChange={(e) => set({ conference_provider: e.target.value })}>
                    <option value="google_meet">{t("calendar.editor.video.google_meet")}</option>
                    <option value="teams">{t("calendar.editor.video.teams")}</option>
                    <option value="none">{t("calendar.editor.video.none")}</option>
                  </NativeSelect>
                </Field>
              ) : (
                <div />
              )}
            </div>
            {noVideoLink && (
              <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-[13px] text-amber-300">
                <TriangleAlert aria-hidden="true" className="h-4 w-4 shrink-0" />
                <p className="min-w-0 flex-1">
                  {form.conference_provider === "none" ? t("calendar.editor.video_warning.no_link")
                    : videoProvider === "outlook" ? t("calendar.editor.video_warning.teams")
                      : hostUid && hostUid !== currentUid ? t("calendar.editor.video_warning.google_host", { name: staffById[hostUid]?.name || t("calendar.editor.assigned_user") })
                        : t("calendar.editor.video_warning.google")}
                </p>
                {form.conference_provider === "google_meet" && (!hostUid || hostUid === currentUid) && (
                  <Button type="button" size="sm" variant="outline" onClick={connectGoogle} disabled={connecting}>
                    {connecting && <Loader2 aria-hidden="true" className="animate-spin" />}
                    {t("calendar.settings.conn.connect_google")}
                  </Button>
                )}
              </div>
            )}
            <Field label={form.appointment_type === "in_person" ? t("calendar.editor.fields.address") : form.appointment_type === "phone" ? t("calendar.editor.fields.phone_details") : t("calendar.editor.fields.location")} hint={form.appointment_type === "phone" ? t("calendar.editor.fields.phone_hint") : undefined}>
              <Input value={form.location} onChange={(e) => set({ location: e.target.value })} autoComplete="off" />
            </Field>
          </div>
        )}

        {tab === "team" && (
          <div className="flex flex-col gap-4">
            <Field label={t("calendar.editor.fields.type")}>
              <NativeSelect
                value={form.calendar_type}
                onChange={(e) => {
                  const t = e.target.value;
                  set({ calendar_type: t, members: t === "personal" || t === "class" || t === "service" ? form.members.slice(0, 1) : form.members });
                }}
              >
                {CALENDAR_TYPES.map((ct) => (
                  <option key={ct.value} value={ct.value}>{t(`calendar.types.${ct.value}`)} — {t(`calendar.types.${ct.value}_hint`)}</option>
                ))}
              </NativeSelect>
            </Field>
            {isSeated && (
              <Field label={t("calendar.editor.fields.seats")} hint={t("calendar.editor.fields.seats_hint")}>
                {numberField("seats_per_slot", { min: "1" })}
              </Field>
            )}
            {form.calendar_type === "round_robin" && (
              <Field label={t("calendar.editor.fields.distribution")} hint={t("calendar.editor.fields.distribution_hint")}>
                <NativeSelect value={form.round_robin_strategy} onChange={(e) => set({ round_robin_strategy: e.target.value })}>
                  <option value="availability">{t("calendar.editor.distribution.availability")}</option>
                  <option value="equal_distribution">{t("calendar.editor.distribution.equal")}</option>
                </NativeSelect>
              </Field>
            )}
            <div className="space-y-1.5">
              <p className="text-[12.5px] font-medium text-ink-2">{isTeam ? t("calendar.editor.team_members") : t("calendar.editor.assigned_user")}</p>
              {errors.members && <p role="alert" className="text-[12px] text-red-400">{errors.members}</p>}
              <ul className="divide-y divide-line rounded-lg border border-line">
                {staffList.length === 0 && <li className="px-3 py-3 text-[13px] text-ink-3">{t("calendar.editor.no_members")}</li>}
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
                          aria-label={t("calendar.editor.priority_for", { name: s.name })}
                          value={String(m.priority)}
                          onChange={(e) => set({ members: form.members.map((x) => (x.uid === s.id ? { ...x, priority: Number(e.target.value) } : x)) })}
                        >
                          <option value="9">{t("calendar.editor.priority.high")}</option>
                          <option value="5">{t("calendar.editor.priority.medium")}</option>
                          <option value="1">{t("calendar.editor.priority.low")}</option>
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
            <Field label={t("calendar.editor.fields.hours_source")}>
              <NativeSelect value={form.availability_source} onChange={(e) => set({ availability_source: e.target.value })}>
                <option value="members">{t("calendar.editor.hours_source.members")}</option>
                <option value="custom">{t("calendar.editor.hours_source.custom")}</option>
              </NativeSelect>
            </Field>
            {form.availability_source === "custom" && (
              <div className="flex flex-col gap-3 rounded-lg border border-line">
                <div className="px-4 pt-3">
                  <Field label={t("calendar.editor.fields.time_zone")}>
                    <NativeSelect value={form.custom_schedule.timezone} onChange={(e) => set({ custom_schedule: { ...form.custom_schedule, timezone: e.target.value } })}>
                      {/* A saved zone that isn't in the short list still shows as itself (not as the first entry). */}
                      {!TIMEZONES.some((z) => z.value === form.custom_schedule.timezone) && form.custom_schedule.timezone && (
                        <option value={form.custom_schedule.timezone}>{form.custom_schedule.timezone}</option>
                      )}
                      {TIMEZONES.map((z) => (
                        <option key={z.value} value={z.value}>{z.label}</option>
                      ))}
                    </NativeSelect>
                  </Field>
                  {(() => {
                    const repair = calendar?.timezone_repair;
                    if (repair && !repair.acknowledged_at) {
                      return (
                        <p role="status" className="mt-2 text-[12px] text-ink-3">
                          {t("calendar.editor.zone_repaired", { from: ianaOfScheduleZone(repair.from) || repair.from, to: ianaOfScheduleZone(repair.to) || repair.to })}
                        </p>
                      );
                    }
                    const mismatch = zoneMismatch(form.custom_schedule.timezone, accountTimezone);
                    return mismatch ? (
                      <p role="status" className="mt-2 text-[12px] text-amber-300">
                        {t("calendar.editor.zone_mismatch", { scheduleZone: mismatch.scheduleZone.replace(/_/g, " "), accountZone: mismatch.accountZone.replace(/_/g, " "), example: mismatch.example })}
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
                  <p className="text-[12.5px] font-medium text-ink-2">{t("calendar.editor.date_overrides")}</p>
                  {form.custom_schedule.date_specific_hours.map((o, i) => (
                    <div key={`${o.date}-${i}`} className="flex items-center gap-2 text-[13px]">
                      <span className="font-mono text-ink">{o.date}</span>
                      <span className="text-ink-3">{o.unavailable ? t("calendar.weekly.unavailable") : `${o.startTime} – ${o.endTime}`}</span>
                      <IconAction
                        label={t("calendar.overrides.remove_for", { date: o.date })}
                        icon={X}
                        tone="danger"
                        onClick={() => set({ custom_schedule: { ...form.custom_schedule, date_specific_hours: form.custom_schedule.date_specific_hours.filter((_, j) => j !== i) } })}
                      />
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <Input type="date" aria-label={t("calendar.overrides.date")} className="w-[160px] tabular-nums" value={overrideDraft.date} onChange={(e) => setOverrideDraft({ ...overrideDraft, date: e.target.value })} />
                    <NativeSelect size="sm" className="w-[140px]" aria-label={t("calendar.overrides.type")} value={overrideDraft.unavailable ? "off" : "hours"} onChange={(e) => setOverrideDraft({ ...overrideDraft, unavailable: e.target.value === "off" })}>
                      <option value="off">{t("calendar.weekly.unavailable")}</option>
                      <option value="hours">{t("calendar.overrides.custom_hours")}</option>
                    </NativeSelect>
                    {!overrideDraft.unavailable && (
                      <>
                        <NativeSelect size="sm" className="w-[112px]" aria-label={t("calendar.overrides.start")} value={overrideDraft.startTime} onChange={(e) => setOverrideDraft({ ...overrideDraft, startTime: e.target.value })}>
                          {TIME_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
                        </NativeSelect>
                        <NativeSelect size="sm" className="w-[112px]" aria-label={t("calendar.overrides.end")} value={overrideDraft.endTime} onChange={(e) => setOverrideDraft({ ...overrideDraft, endTime: e.target.value })}>
                          {TIME_OPTIONS.map((o) => <option key={o} value={o}>{o}</option>)}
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
                      {t("calendar.overrides.add")}
                    </Button>
                  </div>
                  {draftError && <p role="alert" className="text-[12px] text-red-400">{draftErrorText}</p>}
                </div>
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={t("calendar.editor.fields.slot_interval")} hint={t("calendar.editor.fields.slot_interval_hint")}>{numberField("slot_interval_minutes", { min: "5", step: "5" })}</Field>
              <Field label={t("calendar.editor.fields.buffer_before")}>{numberField("buffer_before")}</Field>
              <Field label={t("calendar.editor.fields.buffer_after")}>{numberField("buffer_after")}</Field>
              <Field label={t("calendar.editor.fields.min_notice")}>
                <NativeSelect value={String(form.min_notice_minutes)} onChange={(e) => set({ min_notice_minutes: Number(e.target.value) })}>
                  {[...NOTICE_CHOICES.map((n) => ({ value: n, label: durationLabel(t, n) })), ...(NOTICE_CHOICES.includes(Number(form.min_notice_minutes)) ? [] : [{ value: Number(form.min_notice_minutes), label: t("calendar.editor.durations.minutes", { count: Number(form.min_notice_minutes) }) }])].map((n) => (
                    <option key={n.value} value={String(n.value)}>{n.label}</option>
                  ))}
                </NativeSelect>
              </Field>
              <Field label={t("calendar.editor.fields.max_days_ahead")}>{numberField("max_days_ahead", { min: "1" })}</Field>
              <Field label={t("calendar.editor.fields.max_per_day")} hint={t("calendar.editor.fields.max_per_day_hint")}>{numberField("max_per_day")}</Field>
            </div>
          </div>
        )}

        {tab === "form" && (
          <div className="flex flex-col gap-4">
            <p className="text-[12.5px] text-ink-3">{t("calendar.editor.form_intro")}</p>
            {errors.form && <p role="alert" className="text-[12px] text-red-400">{errors.form}</p>}
            {form.form_fields.length > 0 && (
              <ul className="divide-y divide-line rounded-lg border border-line">
                {form.form_fields.map((f, i) => (
                  <li key={f.id || i} className="grid gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1.4fr)_140px_minmax(0,1fr)_auto] sm:items-center">
                    <Input aria-label={t("calendar.editor.question.label", { n: i + 1 })} placeholder={t("calendar.editor.question.placeholder")} value={f.label} onChange={(e) => setField(i, { label: e.target.value })} />
                    <NativeSelect size="sm" aria-label={t("calendar.editor.question.type", { n: i + 1 })} value={f.type || "text"} onChange={(e) => setField(i, { type: e.target.value })}>
                      {FIELD_TYPES.map((ft) => <option key={ft} value={ft}>{t(`calendar.editor.field_types.${ft}`)}</option>)}
                    </NativeSelect>
                    <NativeSelect size="sm" aria-label={t("calendar.editor.question.saves_to", { n: i + 1 })} value={f.map_to || ""} onChange={(e) => setField(i, { map_to: e.target.value })}>
                      <option value="">{t("calendar.editor.question.dont_save")}</option>
                      {customFields.map((cf) => <option key={cf.id} value={cf.id}>{t("calendar.editor.question.contact_field", { name: cf.field_name || cf.name || cf.id })}</option>)}
                    </NativeSelect>
                    <div className="flex items-center gap-1">
                      <label className="flex items-center gap-1.5 pr-1 text-[12px] text-ink-3">
                        <input type="checkbox" checked={Boolean(f.required)} onChange={(e) => setField(i, { required: e.target.checked })} className="h-3.5 w-3.5 accent-primary" />
                        {t("common:status.required")}
                      </label>
                      <IconAction label={t("calendar.editor.question.move_up", { n: i + 1 })} icon={ArrowUp} onClick={() => moveField(i, -1)} disabled={i === 0} />
                      <IconAction label={t("calendar.editor.question.move_down", { n: i + 1 })} icon={ArrowDown} onClick={() => moveField(i, 1)} disabled={i === form.form_fields.length - 1} />
                      <IconAction label={t("calendar.editor.question.remove", { n: i + 1 })} icon={Trash2} tone="danger" onClick={() => set({ form_fields: form.form_fields.filter((_, j) => j !== i) })} />
                    </div>
                    {f.type === "select" && (
                      <Input className="sm:col-span-4" aria-label={t("calendar.editor.question.options", { n: i + 1 })} placeholder={t("calendar.editor.question.options_placeholder")} value={f.options} onChange={(e) => setField(i, { options: e.target.value })} />
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div>
              <Button type="button" size="sm" variant="outline" onClick={() => set({ form_fields: [...form.form_fields, { id: newId(), label: "", type: "text", required: false, options: "", map_to: "" }] })}>
                <Plus aria-hidden="true" />
                {t("calendar.editor.question.add")}
              </Button>
            </div>
            <div className="rounded-lg border border-line px-4 py-1">
              <ToggleLine id="cal-consent" label={t("calendar.editor.consent.label")} hint={t("calendar.editor.consent.hint")} checked={form.consent.enabled} onChange={(v) => set({ consent: { ...form.consent, enabled: v } })} />
              {form.consent.enabled && (
                <div className="space-y-3 pb-3">
                  <Field label={t("calendar.editor.consent.text")}>
                    <Textarea rows={2} className="resize-none" value={form.consent.text} onChange={(e) => set({ consent: { ...form.consent, text: e.target.value } })} />
                  </Field>
                  <label className="flex items-center gap-2 text-[12.5px] text-ink-2">
                    <input type="checkbox" checked={form.consent.required} onChange={(e) => set({ consent: { ...form.consent, required: e.target.checked } })} className="h-3.5 w-3.5 accent-primary" />
                    {t("calendar.editor.consent.required")}
                  </label>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "notifications" && (
          <div className="flex flex-col gap-4">
            <div className="rounded-lg border border-line px-4 py-1 divide-y divide-line">
              <ToggleLine id="cal-rem-email" label={t("calendar.editor.notify.email")} hint={t("calendar.editor.notify.email_hint")} checked={form.reminders.email_enabled} onChange={(v) => set({ reminders: { ...form.reminders, email_enabled: v } })} />
              <ToggleLine id="cal-rem-sms" label={t("calendar.editor.notify.sms")} hint={t("calendar.editor.notify.sms_hint")} checked={form.reminders.sms_enabled} onChange={(v) => set({ reminders: { ...form.reminders, sms_enabled: v } })} />
              <ToggleLine id="cal-notify-user" label={t("calendar.editor.notify.assigned")} hint={t("calendar.editor.notify.assigned_hint")} checked={form.notify_assigned_user} onChange={(v) => set({ notify_assigned_user: v })} />
              <ToggleLine id="cal-allow-resched" label={t("calendar.editor.notify.reschedule")} hint={t("calendar.editor.notify.reschedule_hint")} checked={form.allow_reschedule} onChange={(v) => set({ allow_reschedule: v })} />
              <ToggleLine id="cal-allow-cancel" label={t("calendar.editor.notify.cancel")} checked={form.allow_cancel} onChange={(v) => set({ allow_cancel: v })} />
            </div>
            <div className="space-y-2">
              <p className="text-[12.5px] font-medium text-ink-2">{t("calendar.editor.reminders.title")}</p>
              <div className="flex flex-wrap gap-1.5">
                {form.reminders.offsets_minutes.length === 0 && <span className="text-[12.5px] text-ink-3">{t("calendar.editor.reminders.none")}</span>}
                {[...form.reminders.offsets_minutes].sort((a, b) => b - a).map((o) => (
                  <StatusPill key={o} tone="blue" dot={false} className="gap-1 pr-1">
                    {t("calendar.editor.reminders.before", { when: REMINDER_CHOICES.includes(o) ? durationLabel(t, o) : t("calendar.editor.reminders.min_short", { n: o }) })}
                    <button
                      type="button"
                      aria-label={t("calendar.editor.reminders.remove", { n: o })}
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
                aria-label={t("calendar.editor.reminders.add")}
                value=""
                disabled={form.reminders.offsets_minutes.length >= 5}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (v && !form.reminders.offsets_minutes.includes(v)) set({ reminders: { ...form.reminders, offsets_minutes: [...form.reminders.offsets_minutes, v] } });
                }}
              >
                <option value="">{t("calendar.editor.reminders.add_placeholder")}</option>
                {REMINDER_CHOICES.filter((r) => !form.reminders.offsets_minutes.includes(r)).map((r) => (
                  <option key={r} value={r}>{t("calendar.editor.reminders.before", { when: durationLabel(t, r) })}</option>
                ))}
              </NativeSelect>
            </div>
          </div>
        )}
      </div>
    </FormDialog>
  );
}
