import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays, CalendarPlus, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, Field, NativeSelect, StatusPill, fieldClass } from "@/components/app/kit";
import { addAppointment, contactAppointments } from "@/lib/appointmentsStore";
import { cn } from "@/lib/utils";
import { appointmentStart, contactDisplayName, splitAppointments } from "./opportunityForm";
import { TabLoading, TabError, NoContactState, formatWhen, errorText } from "./shared";
import { useTranslation } from "@/i18n/react";

const STATUS_TONE = { scheduled: "blue", booked: "blue", confirmed: "green", completed: "green", showed: "green", cancelled: "neutral", canceled: "neutral", no_show: "red", noshow: "red" };
const statusLabel = (s) => String(s || "scheduled").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/**
 * The contact's appointments (Appointment collection, same as the contact page), upcoming and past, plus "Book
 * Appointment": the same quick booking the contact page offers (writes an Appointment and logs it on the contact's
 * timeline). Calendar bookings with availability live on the Calendars page (onNavigate opens it).
 */
export default function AppointmentsTab({ idBase, accountId, agencyId, contact, deal, user, onNavigate }) {
  const { t } = useTranslation("pipeline");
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
      setAppts(await contactAppointments(accountId, contactId));
    } catch (err) {
      setAppts([]);
      setError(errorText(err, t("modal.appts.load_failed")));
    }
  }, [contactId, accountId, t]);

  useEffect(() => { load(); }, [load]);

  const { upcoming, past } = useMemo(() => splitAppointments(appts || []), [appts]);

  if (!contactId) return <NoContactState what={t("modal.appts.what")} />;

  const name = contactDisplayName(contact);
  const openBooking = () => {
    setForm({ title: deal?.title ? t("modal.appts.default_title_deal", { title: deal.title }) : t("modal.appts.default_title_contact", { name }), date: "", time: "10:00", duration: "30", notes: "" });
    setBooking(true);
  };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const book = async () => {
    const title = form.title.trim();
    if (!title || !form.date || saving) {
      toast.error(t("modal.appts.need_title_date"));
      return;
    }
    const start = new Date(`${form.date}T${form.time || "10:00"}`);
    if (Number.isNaN(start.getTime())) {
      toast.error(t("modal.appts.bad_date"));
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
      const created = await addAppointment(accountId, payload);
      // the server writes its own "Scheduled" activity with the appointment
      setAppts((prev) => [created, ...(prev || [])]);
      setBooking(false);
      toast.success(t("modal.appts.booked"));
    } catch (err) {
      toast.error(errorText(err, t("modal.appts.book_failed")));
    } finally {
      setSaving(false);
    }
  };

  const renderList = (list, label) => (
    <section aria-label={label} className="space-y-2">
      <h3 className="eyebrow">{label} <span className="tabular-nums">({list.length})</span></h3>
      {list.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-2 px-3 py-4 text-center text-[12.5px] text-ink-3">
          {label === t("modal.appts.upcoming") ? t("modal.appts.nothing_ahead") : t("modal.appts.no_past")}
        </p>
      ) : (
        <ul className="space-y-2">
          {list.map((a) => {
            const s = appointmentStart(a);
            const status = String(a.status || "scheduled").toLowerCase();
            return (
              <li key={a.id} className={cn("flex items-start justify-between gap-3 rounded-xl border border-line bg-surface-1 p-3", status.startsWith("cancel") && "opacity-70")}>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium text-ink">{a.title || t("modal.appts.untitled")}</p>
                  <p className="mt-0.5 text-[12px] tabular-nums text-ink-3">
                    {s ? formatWhen(s) : t("modal.appts.no_time")}
                    {a.duration ? ` · ${t("modal.appts.minutes_short", { count: Number(a.duration) || 0 })}` : ""}
                    {a.calendar_name ? ` · ${a.calendar_name}` : ""}
                  </p>
                  {a.notes && <p className="mt-1 line-clamp-2 text-[12.5px] text-ink-2">{a.notes}</p>}
                </div>
                <StatusPill tone={STATUS_TONE[status] || "neutral"}>{t(`modal.appts.status.${status}`, { defaultValue: statusLabel(status) })}</StatusPill>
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
        <p className="text-[13px] text-ink-3">{t("modal.appts.with", { name })}</p>
        <div className="flex items-center gap-2">
          {onNavigate && (
            <Button type="button" variant="ghost" size="sm" onClick={() => onNavigate(`/account/${accountId}/calendars`)}>
              <ExternalLink aria-hidden="true" />
              {t("modal.appts.open_calendars")}
            </Button>
          )}
          {!booking && (
            <Button type="button" size="sm" onClick={openBooking}>
              <CalendarPlus aria-hidden="true" />
              {t("modal.appts.book")}
            </Button>
          )}
        </div>
      </div>

      {booking && (
        <form
          aria-label={t("modal.appts.book_label")}
          className="space-y-3 rounded-xl border border-primary/30 bg-primary/5 p-3"
          onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); book(); }}
        >
          <Field label={t("modal.appts.title")} required>
            <Input id={`${idBase}-appt-title`} autoComplete="off" value={form.title} onChange={set("title")} autoFocus />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label={t("modal.appts.date")} required>
              <Input id={`${idBase}-appt-date`} type="date" value={form.date} onChange={set("date")} className="tabular-nums" />
            </Field>
            <Field label={t("modal.appts.time")}>
              <Input id={`${idBase}-appt-time`} type="time" value={form.time} onChange={set("time")} className="tabular-nums" />
            </Field>
            <Field label={t("modal.appts.length")}>
              <NativeSelect id={`${idBase}-appt-duration`} value={form.duration} onChange={set("duration")}>
                {["15", "30", "45", "60", "90"].map((m) => <option key={m} value={m}>{t("modal.appts.minutes", { count: Number(m) })}</option>)}
              </NativeSelect>
            </Field>
          </div>
          <Field label={t("modal.appts.notes")}>
            <textarea id={`${idBase}-appt-notes`} rows={2} value={form.notes} onChange={set("notes")} placeholder={t("modal.appts.optional")} className={cn(fieldClass, "resize-y py-2 leading-5")} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setBooking(false)}>{t("common:actions.cancel")}</Button>
            <Button type="submit" size="sm" disabled={saving || !form.title.trim() || !form.date}>{saving ? t("modal.appts.booking") : t("modal.appts.book")}</Button>
          </div>
        </form>
      )}

      {error && <TabError message={error} onRetry={load} />}
      {appts === null ? (
        <TabLoading label={t("modal.appts.loading")} />
      ) : appts.length === 0 && !booking ? (
        !error && (
          <EmptyState
            compact
            icon={CalendarDays}
            title={t("modal.appts.empty_title")}
            body={t("modal.appts.empty_body", { name })}
            action={<Button type="button" size="sm" variant="outline" onClick={openBooking}>{t("modal.appts.book")}</Button>}
          />
        )
      ) : (
        <div className="space-y-5">
          {renderList(upcoming, t("modal.appts.upcoming"))}
          {renderList(past, t("modal.appts.past"))}
        </div>
      )}
    </div>
  );
}
