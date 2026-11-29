import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, CalendarPlus, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, NativeSelect, StatusPill, fieldClass } from "@/components/app/kit";
import { _addDoc } from "@/lib/firestoreCrud";
import { addAppointment, appointmentsOnVps, contactAppointments } from "@/lib/appointmentsStore";
import { cn } from "@/lib/utils";
import { appointmentStart, contactDisplayName, splitAppointments } from "./opportunityForm";
import { listWhere } from "./records";
import { TabLoading, TabError, NoContactState, formatWhen, errorText } from "./shared";

const STATUS_TONE = { scheduled: "blue", booked: "blue", confirmed: "green", completed: "green", showed: "green", cancelled: "neutral", canceled: "neutral", no_show: "red", noshow: "red" };
const statusLabel = (s) => String(s || "scheduled").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/**
 * The contact's appointments (Appointment collection, same as the contact page), upcoming and past, plus "Book
 * Appointment": the same quick booking the contact page offers (writes an Appointment and logs it on the contact's
 * timeline). Calendar bookings with availability live on the Calendars page (onNavigate opens it).
 */
export default function AppointmentsTab({ idBase, accountId, agencyId, contact, deal, user, onNavigate }) {
  const contactId = contact?.id || null;
  const [appts, setAppts] = useState(null);
  const [error, setError] = useState("");
  const [booking, setBooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ title: "", date: "", time: "10:00", duration: "30", notes: "" });

  const load = useCallback(async () => {
    if (!contactId || !accountId) return;
    setError("");
    setAppts(null);
    try {
      setAppts(await contactAppointments(accountId, contactId, () => listWhere("Appointment", { contact_id: contactId, sub_account_id: accountId })));
    } catch (err) {
      setAppts([]);
      setError(errorText(err, "Appointments could not be loaded."));
    }
  }, [contactId, accountId]);

  useEffect(() => { load(); }, [load]);

  const { upcoming, past } = useMemo(() => splitAppointments(appts || []), [appts]);

  if (!contactId) return <NoContactState what="Appointments" />;

  const name = contactDisplayName(contact);
  const openBooking = () => {
    setForm({ title: deal?.title ? `${deal.title}: meeting` : `Meeting with ${name}`, date: "", time: "10:00", duration: "30", notes: "" });
    setBooking(true);
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const book = async () => {
    const title = form.title.trim();
    if (!title || !form.date || saving) {
      toast.error("Give the appointment a title and a date.");
      return;
    }
    const start = new Date(`${form.date}T${form.time || "10:00"}`);
    if (Number.isNaN(start.getTime())) {
      toast.error("That date or time doesn't look right.");
      return;
    }
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const minutes = Number(form.duration) || 30;
      const payload = {
        title,
        date: form.date,
        time: form.time || "10:00",
        duration: String(minutes),
        notes: form.notes.trim(),
        status: "scheduled",
        start_time: start.toISOString(),
        end_time: new Date(start.getTime() + minutes * 60000).toISOString(),
        agency_id: agencyId || null,
        source: "local",
        contact_id: contactId,
        contact_name: name,
        contact_email: contact?.email || "",
        contact_phone: contact?.phone || "",
        opportunity_id: deal?.id || undefined,
        // Owner column on the Calendars page (it has no other owner for this appointment).
        assigned_to: user?.email || undefined,
        sub_account_id: accountId,
        created_date: now,
      };
      const onVps = appointmentsOnVps(accountId);
      const created = await addAppointment(accountId, payload, () => _addDoc("Appointment", payload));
      // the VPS writes its own "Scheduled" activity with the appointment
      if (!onVps) _addDoc("Activity", {
        type: "appointment",
        title: `Appointment Booked: ${title}`,
        description: `Scheduled for ${payload.date} at ${payload.time} (${minutes} mins). Notes: ${payload.notes || "None"}`,
        appointment_id: created.id,
        contact_id: contactId,
        contact_name: name,
        sub_account_id: accountId,
        agency_id: agencyId || undefined,
        owner_email: user?.email || "system",
        created_date: now,
      }).catch(() => null);
      setAppts((prev) => [created, ...(prev || [])]);
      setBooking(false);
      toast.success("Appointment booked");
    } catch (err) {
      toast.error(errorText(err, "The appointment could not be booked."));
    } finally {
      setSaving(false);
    }
  };

  const renderList = (list, label) => (
    <section aria-label={label} className="space-y-2">
      <h3 className="eyebrow">{label} <span className="tabular-nums">({list.length})</span></h3>
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-2 px-3 py-4 text-center text-[12.5px] text-ink-3">
          {label === "Upcoming" ? "Nothing booked ahead." : "No past appointments."}
        </p>
      ) : (
        <ul className="space-y-2">
          {list.map((a) => {
            const s = appointmentStart(a);
            const status = String(a.status || "scheduled").toLowerCase();
            return (
              <li key={a.id} className={cn("flex items-start justify-between gap-3 rounded-xl border border-line bg-surface-1 p-3", status.startsWith("cancel") && "opacity-70")}>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-ink">{a.title || "Appointment"}</p>
                  <p className="mt-0.5 text-[12px] tabular-nums text-ink-3">
                    {s ? formatWhen(s) : "No time set"}
                    {a.duration ? ` · ${a.duration} min` : ""}
                    {a.calendar_name ? ` · ${a.calendar_name}` : ""}
                  </p>
                  {a.notes && <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-2">{a.notes}</p>}
                </div>
                <StatusPill tone={STATUS_TONE[status] || "neutral"}>{statusLabel(status)}</StatusPill>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[13px] text-ink-3">Appointments with {name}.</p>
        <div className="flex items-center gap-2">
          {onNavigate && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate(`/account/${accountId}/calendars`)}>
              <ExternalLink aria-hidden="true" />
              Open Calendars
            </Button>
          )}
          {!booking && (
            <Button type="button" size="sm" onClick={openBooking}>
              <CalendarPlus aria-hidden="true" />
              Book Appointment
            </Button>
          )}
        </div>
      </div>

      {booking && (
        <form
          aria-label="Book appointment"
          className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3"
          onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); book(); }}
        >
          <Field label="Title" required>
            <Input id={`${idBase}-appt-title`} autoComplete="off" value={form.title} onChange={set("title")} autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Date" required>
              <Input id={`${idBase}-appt-date`} type="date" value={form.date} onChange={set("date")} className="tabular-nums" />
            </Field>
            <Field label="Time">
              <Input id={`${idBase}-appt-time`} type="time" value={form.time} onChange={set("time")} className="tabular-nums" />
            </Field>
            <Field label="Length">
              <NativeSelect id={`${idBase}-appt-duration`} value={form.duration} onChange={set("duration")}>
                {["15", "30", "45", "60", "90"].map((m) => <option key={m} value={m}>{m} minutes</option>)}
              </NativeSelect>
            </Field>
          </div>
          <Field label="Notes">
            <textarea id={`${idBase}-appt-notes`} rows={2} value={form.notes} onChange={set("notes")} placeholder="Optional" className={cn(fieldClass, "resize-y py-2 leading-5")} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setBooking(false)}>Cancel</Button>
            <Button type="submit" size="sm" disabled={saving || !form.title.trim() || !form.date}>{saving ? "Booking…" : "Book Appointment"}</Button>
          </div>
        </form>
      )}

      {error && <TabError message={error} onRetry={load} />}
      {appts === null ? (
        <TabLoading label="Loading appointments…" />
      ) : appts.length === 0 && !booking ? (
        !error && (
          <EmptyState
            compact
            icon={CalendarDays}
            title="No appointments yet"
            body={`Book a meeting with ${name} to keep this deal moving.`}
            action={<Button type="button" size="sm" variant="outline" onClick={openBooking}>Book Appointment</Button>}
          />
        )
      ) : (
        <div className="space-y-5">
          {renderList(upcoming, "Upcoming")}
          {renderList(past, "Past")}
        </div>
      )}
    </div>
  );
}
