/**
 * Conversations right rail: the open contact's appointments (GHL "Appointments"): upcoming and past, "Search by
 * calendar name", a status menu per appointment and Add (book a free time on a booking calendar).
 * Read from the VPS scoped to this contact (GET /appointments?contact_id=, newest first, 50 more per "Show more").
 * Add has two ways (GHL): "Free slot", the default when the sub-account has a booking calendar, uses the staff booking
 * API (POST /calendars/:id/availability + /bookings), the same rules as the booking page: conflicts checked, the
 * contact gets the confirmation and the calendar's workflows run; "Custom date/time" saves an appointment at any date
 * and time (title, start / end, optional calendar, assigned user, notes) with the same fields as the contact page's
 * "Book appointment" form (lib/contactAppointments.js), so sub-accounts without a booking calendar can book too.
 */
import { useEffect, useMemo, useState } from "react";
import { CalendarDays, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Field, FormDialog, NativeSelect, Segmented, fieldClass } from "@/components/app/kit";
import { calList, calUpdate, pgBookingAvailability, pgCreateBooking } from "@/lib/calendarsApi";
import { bookCustomAppointment } from "@/lib/contactAppointments";
import { pgListAssignees } from "@/lib/contactsApi";
import { useAuth } from "@/lib/AuthContext";
import { vpsRequest } from "@/lib/vpsRecords";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatDateTime, formatTime } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, matches, usePanelList } from "./PanelShell";
import useRailContact from "./useRailContact";

const enc = encodeURIComponent;
const STATUSES = ["scheduled", "confirmed", "showed", "no_show", "cancelled", "invalid"];
const startOf = (a) => Date.parse(a.start_time || a.date || "") || 0;
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** The contact's appointments (blocked times left out), newest first. */
export async function listContactAppointments(accountId, contactId, limit = 50) {
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/appointments`, { query: { contact_id: contactId, type: "appointments", limit } });
  return (r.appointments || []).filter((a) => a.type !== "blocked" && a.status !== "blocked").sort((a, b) => startOf(b) - startOf(a));
}

export default function AppointmentsPanel({ accountId, contactId, contact: given = null }) {
  const { t } = useTranslation(["conversations", "calendar"]);
  const { contact } = useRailContact(accountId, contactId, given);
  const list = usePanelList((limit) => listContactAppointments(accountId, contactId, limit), [accountId, contactId], { entities: ["appointment"], errorText: t("rail.appointments.load_failed") });
  const [calendars, setCalendars] = useState([]);
  const [q, setQ] = useState("");
  const [when, setWhen] = useState("upcoming");
  const [booking, setBooking] = useState(false);

  useEffect(() => {
    let live = true;
    calList(accountId, "BookingCalendar").then((c) => { if (live) setCalendars((c || []).filter((x) => !x.deleted_at)); }).catch(() => {});
    return () => { live = false; };
  }, [accountId]);
  const calName = useMemo(() => { const m = new Map(calendars.map((c) => [c.id, c.name])); return (a) => m.get(a.booking_calendar_id) || m.get(a.calendar_id) || a.calendar_name || ""; }, [calendars]);

  const now = Date.now();
  const rows = list.rows
    .filter((a) => (when === "upcoming" ? startOf(a) >= now : startOf(a) < now))
    .filter((a) => matches(q, calName(a), a.title))
    .sort((a, b) => (when === "upcoming" ? startOf(a) - startOf(b) : startOf(b) - startOf(a)));

  const setStatus = async (a, status) => {
    list.setRows((r) => r.map((x) => (x.id === a.id ? { ...x, status } : x)));
    try {
      await calUpdate(accountId, "Appointment", a.id, { status });
      toast.success(t("rail.appointments.status_saved"));
    } catch (err) {
      toast.error(err?.message || t("rail.appointments.status_failed"));
      list.reload();
    }
  };

  return (
    <>
      <PanelShell
        title={t("rail.appointments.title")}
        count={list.loading ? null : list.rows.length}
        onAdd={() => setBooking(true)}
        addTestId="rail-appointments-add"
        search={q}
        onSearch={setQ}
        searchPlaceholder={t("rail.appointments.search")}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        more={list.hasMore ? list.more : null}
        loadingMore={list.loadingMore}
        toolbar={<Segmented aria-label={t("rail.appointments.when")} value={when} onChange={setWhen} items={[{ key: "upcoming", label: t("rail.appointments.upcoming") }, { key: "past", label: t("rail.appointments.past") }]} />}
        empty={!rows.length && <PanelEmpty icon={CalendarDays} title={q ? t("rail.common.no_match") : when === "upcoming" ? t("rail.appointments.empty_upcoming") : t("rail.appointments.empty_past")} body={q || when === "past" ? null : t("rail.appointments.empty_body")} />}
      >
        <ul className="space-y-2" aria-label={t("rail.appointments.title")}>
          {rows.map((a) => {
            const cal = calName(a);
            return (
              <PanelRow key={a.id}>
                <p className="truncate text-[13px] font-medium text-ink">{a.title || cal || t("rail.appointments.untitled")}</p>
                <p className="mt-0.5 text-[12px] text-ink-3">{startOf(a) ? formatDateTime(startOf(a), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}{cal ? ` · ${cal}` : ""}</p>
                <select
                  className="mt-1.5 h-7 w-full rounded-md border border-line-2 bg-surface-1 px-2 text-[12px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  aria-label={t("rail.appointments.status_for", { title: a.title || cal || t("rail.appointments.untitled") })}
                  value={STATUSES.includes(a.status) ? a.status : ""}
                  onChange={(e) => setStatus(a, e.target.value)}
                >
                  {!STATUSES.includes(a.status) && <option value="">{t(`calendar:page.status.${a.status}`, { defaultValue: a.status || "" })}</option>}
                  {STATUSES.map((s) => <option key={s} value={s}>{t(`calendar:page.status.${s}`)}</option>)}
                </select>
              </PanelRow>
            );
          })}
        </ul>
      </PanelShell>
      {booking && <BookDialog accountId={accountId} contact={contact} calendars={calendars} onClose={() => setBooking(false)} onBooked={() => { setBooking(false); setWhen("upcoming"); list.reload(); }} />}
    </>
  );
}

/** Book the contact on a booking calendar: calendar, day, a free time (the calendar's real availability). */
function BookDialog({ accountId, contact, calendars, onClose, onBooked }) {
  const { t } = useTranslation(["conversations", "calendar"]);
  const { user } = useAuth();
  const active = calendars.filter((c) => c.is_active !== false);
  const [mode, setMode] = useState(active.length ? "slot" : "custom");
  const [calendarId, setCalendarId] = useState(active[0]?.id || "");
  const [day, setDay] = useState(ymd(new Date()));
  const [slots, setSlots] = useState({ loading: false, list: [], error: "" });
  const [start, setStart] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // custom date / time
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState("10:00");
  const [to, setTo] = useState("10:30");
  const [customCal, setCustomCal] = useState("");
  const [team, setTeam] = useState([]);
  const [assigneeId, setAssigneeId] = useState(user?.uid || "");
  const name = contact ? [contact.first_name, contact.last_name].filter(Boolean).join(" ") || contact.full_name || "" : "";
  const email = String(contact?.email || "").trim();

  useEffect(() => {
    if (mode !== "slot" || !calendarId || !day) { setSlots({ loading: false, list: [], error: "" }); return undefined; }
    let live = true;
    setStart("");
    setSlots({ loading: true, list: [], error: "" });
    pgBookingAvailability(accountId, calendarId, day, day)
      .then((r) => { if (live) setSlots({ loading: false, list: (r?.slots || []).filter((s) => Date.parse(s.start) > Date.now()), error: "" }); })
      .catch((err) => { if (live) setSlots({ loading: false, list: [], error: err?.message || t("rail.appointments.slots_failed") }); });
    return () => { live = false; };
  }, [accountId, calendarId, day, mode, t]);

  useEffect(() => {
    if (mode !== "custom") return undefined;
    let live = true;
    pgListAssignees(accountId).then((u) => { if (live) setTeam(u || []); }).catch(() => {});
    return () => { live = false; };
  }, [accountId, mode]);
  const people = useMemo(() => {
    const me = user ? [{ id: user.uid, name: user.full_name || user.displayName || user.email || "", email: user.email || "" }] : [];
    return team.length ? team : me;
  }, [team, user]);

  const submitSlot = async () => {
    if (!email) return setError(t("rail.appointments.need_email"));
    if (!start) return setError(t("rail.appointments.need_slot"));
    setSaving(true);
    setError("");
    try {
      await pgCreateBooking(accountId, calendarId, start, { name: name || email, email, phone: contact?.phone || "" }, notes.trim());
      toast.success(t("rail.appointments.booked"));
      onBooked();
    } catch (err) {
      setError(err?.message || t("rail.appointments.book_failed"));
    } finally {
      setSaving(false);
    }
  };

  const submitCustom = async () => {
    setSaving(true);
    setError("");
    try {
      const who = people.find((p) => (p.id || p.uid) === assigneeId) || null;
      const cal = active.find((c) => c.id === customCal) || null;
      await bookCustomAppointment(accountId, {
        title, date: day, start: from, end: to, notes,
        calendarId: cal?.id || "", calendarName: cal?.name || "",
        assignee: who ? { id: who.id || who.uid, email: who.email || "", name: who.name || who.display_name || who.email || "" } : null,
      }, { contact, contactId: contact?.id, agencyId: contact?.agency_id || null, fallbackAssigneeEmail: user?.email || "" });
      toast.success(t("rail.appointments.booked"));
      onBooked();
    } catch (err) {
      setError(err?.reason ? t(`rail.appointments.custom_${err.reason}`) : err?.message || t("rail.appointments.book_failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open
      onOpenChange={(v) => { if (!v) onClose(); }}
      title={t("rail.appointments.book_title")}
      description={name ? t("rail.appointments.book_for", { name }) : undefined}
      onSubmit={mode === "slot" ? submitSlot : submitCustom}
      submitText={t("rail.appointments.book")}
      submitting={saving}
      size="sm"
    >
      <div className="space-y-3" data-testid="rail-appointment-dialog">
        <Segmented
          value={mode}
          onChange={(v) => { setMode(v); setError(""); }}
          aria-label={t("rail.appointments.book_how")}
          items={[{ key: "slot", label: t("rail.appointments.mode_slot") }, { key: "custom", label: t("rail.appointments.mode_custom") }]}
        />
        {mode === "slot" ? (
          !active.length ? (
            <p className="text-[13px] text-ink-3">{t("rail.appointments.no_calendars_custom")}</p>
          ) : (
            <>
              {!email && <p role="alert" className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">{t("rail.appointments.need_email")}</p>}
              <Field label={t("rail.appointments.calendar")} required>
                <NativeSelect value={calendarId} onChange={(e) => setCalendarId(e.target.value)}>
                  {active.map((c) => <option key={c.id} value={c.id}>{c.name || t("rail.appointments.untitled_calendar")}</option>)}
                </NativeSelect>
              </Field>
              <Field label={t("rail.appointments.day")} required>
                <input type="date" className={cn(fieldClass, "h-9")} value={day} min={ymd(new Date())} onChange={(e) => setDay(e.target.value)} />
              </Field>
              <Field label={t("rail.appointments.time")} required error={error && !start ? error : ""}>
                {slots.loading ? (
                  <div role="status" className="flex h-9 items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> {t("rail.appointments.slots_loading")}</div>
                ) : (
                  <NativeSelect value={start} onChange={(e) => { setStart(e.target.value); setError(""); }} disabled={!slots.list.length}>
                    <option value="">{slots.error || (slots.list.length ? t("rail.appointments.pick_time") : t("rail.appointments.no_slots", { date: day ? formatDate(`${day}T12:00:00`) : "" }))}</option>
                    {slots.list.map((s) => <option key={s.start} value={s.start}>{formatTime(s.start)}</option>)}
                  </NativeSelect>
                )}
              </Field>
            </>
          )
        ) : (
          <>
            <Field label={t("rail.appointments.custom_title")} required>
              <input data-testid="rail-appointment-title" className={cn(fieldClass, "h-9")} value={title} maxLength={200} onChange={(e) => { setTitle(e.target.value); setError(""); }} placeholder={t("rail.appointments.custom_title_ph")} />
            </Field>
            <Field label={t("rail.appointments.day")} required>
              <input data-testid="rail-appointment-date" type="date" className={cn(fieldClass, "h-9")} value={day} onChange={(e) => { setDay(e.target.value); setError(""); }} />
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("rail.appointments.start")} required>
                <input data-testid="rail-appointment-start" type="time" className={cn(fieldClass, "h-9")} value={from} onChange={(e) => { setFrom(e.target.value); setError(""); }} />
              </Field>
              <Field label={t("rail.appointments.end")} required>
                <input data-testid="rail-appointment-end" type="time" className={cn(fieldClass, "h-9")} value={to} onChange={(e) => { setTo(e.target.value); setError(""); }} />
              </Field>
            </div>
            <Field label={t("rail.appointments.calendar_optional")}>
              <NativeSelect data-testid="rail-appointment-calendar" value={customCal} onChange={(e) => setCustomCal(e.target.value)}>
                <option value="">{t("rail.appointments.no_calendar")}</option>
                {active.map((c) => <option key={c.id} value={c.id}>{c.name || t("rail.appointments.untitled_calendar")}</option>)}
              </NativeSelect>
            </Field>
            <Field label={t("rail.appointments.assigned_to")}>
              <NativeSelect data-testid="rail-appointment-assignee" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">{t("rail.appointments.unassigned")}</option>
                {people.map((p) => <option key={p.id || p.uid} value={p.id || p.uid}>{p.name || p.display_name || p.email}</option>)}
              </NativeSelect>
            </Field>
          </>
        )}
        {(mode === "custom" || active.length > 0) && (
          <Field label={t("rail.appointments.notes")}>
            <textarea data-testid="rail-appointment-notes" className={cn(fieldClass, "min-h-[64px] py-2")} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} />
          </Field>
        )}
        {error && (mode === "custom" || start) && <p role="alert" className="text-[12.5px] text-red-400">{error}</p>}
      </div>
    </FormDialog>
  );
}
