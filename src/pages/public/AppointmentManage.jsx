/**
 * Public appointment page: /appointment/:token (link in confirmation and reminder messages).
 * Shows the booking and lets the contact reschedule (same availability engine as the booking page)
 * or cancel with a reason. The signed token is checked server-side on every call.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { AlertCircle, CalendarPlus, CalendarX2, CheckCircle2, Clock, Download, ExternalLink, Loader2, MapPin, RefreshCw, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, StatusPill } from "@/components/app/kit";
import SlotPicker, { formatLongDate, formatTime, viewerTimezone } from "@/components/calendar/SlotPicker";
import { bookingErrorMessage, cancelAppointment, getAppointmentByToken, getRescheduleSlots, rescheduleAppointment } from "@/components/calendar/bookingApi";
import { downloadIcs, googleCalendarUrl, outlookCalendarUrl } from "@/components/calendar/calendarLinks";
import { bookingPageTimezone } from "@/components/calendar/calendarModel";
import { useNoIndex } from "@/hooks/usePageHead";

const STATUS = {
  scheduled: { label: "Confirmed", tone: "green" },
  confirmed: { label: "Confirmed", tone: "green" },
  rescheduled: { label: "Rescheduled", tone: "blue" },
  cancelled: { label: "Cancelled", tone: "red" },
  completed: { label: "Completed", tone: "neutral" },
  no_show: { label: "Missed", tone: "neutral" },
};

function Shell({ children }) {
  return (
    <div className="min-h-screen bg-canvas px-4 py-8 sm:py-14">
      <main className="mx-auto w-full max-w-[880px]">{children}</main>
    </div>
  );
}

export default function AppointmentManage() {
  useNoIndex(); // signed-in or private screen: keep it out of search results
  const { token } = useParams();
  const [appt, setAppt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("view"); // view | reschedule | cancel
  const [timezone, setTimezone] = useState(() => bookingPageTimezone(null, viewerTimezone()));
  const [use24h, setUse24h] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    getAppointmentByToken(token)
      .then((a) => {
        if (!alive) return;
        setAppt(a);
        setUse24h(a?.widget?.time_format === "13:30"); // the business's booking widget format, as on the booking page
      })
      .catch((err) => alive && setError(bookingErrorMessage(err, "This appointment link isn't available.")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [token]);

  const loadSlots = useCallback((from, to) => getRescheduleSlots(token, from, to), [token]);

  const event = useMemo(() => {
    if (!appt) return null;
    return {
      uid: appt.id,
      title: appt.calendar_name,
      start: appt.start,
      end: appt.end,
      location: appt.meeting_url || appt.location,
      details: [appt.business?.name ? `With ${appt.business.name}` : "", appt.meeting_url ? `Join: ${appt.meeting_url}` : "", `Manage: ${window.location.href}`].filter(Boolean).join("\n"),
      url: window.location.href,
    };
  }, [appt]);

  const doReschedule = async (slot) => {
    setBusy(true);
    setActionError("");
    try {
      const res = await rescheduleAppointment(token, slot.start);
      setAppt((prev) => ({ ...prev, ...res }));
      setMode("view");
      // Only claim the email when the server says it went out.
      setNotice(
        res?.confirmation_email_sent
          ? "Your appointment has been moved. We sent you an updated confirmation."
          : "Your appointment has been moved. We couldn't email an updated confirmation, so keep these details or add the event to your calendar below."
      );
    } catch (err) {
      setActionError(bookingErrorMessage(err, "We couldn't move your appointment. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  const doCancel = async (e) => {
    e.preventDefault();
    setBusy(true);
    setActionError("");
    try {
      const res = await cancelAppointment(token, reason.trim());
      setAppt((prev) => ({ ...prev, ...res }));
      setMode("view");
      setNotice("Your appointment has been cancelled.");
    } catch (err) {
      setActionError(bookingErrorMessage(err, "We couldn't cancel your appointment. Please try again."));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Shell>
        <div className="flex items-center justify-center gap-2 py-24 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
          Loading your appointment…
        </div>
      </Shell>
    );
  }

  if (error || !appt) {
    return (
      <Shell>
        <div className="panel mx-auto max-w-md px-8 py-12 text-center">
          <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
            <AlertCircle aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
          </div>
          <h1 className="text-[15px] font-semibold text-ink">Appointment not found</h1>
          <p className="mt-1 text-[13px] text-ink-3">{error || "This link is invalid or has expired. Use the link from your latest confirmation email."}</p>
          <div className="pt-5">
            <Button asChild variant="outline" size="sm">
              <Link to="/">Go to Home</Link>
            </Button>
          </div>
        </div>
      </Shell>
    );
  }

  const st = STATUS[appt.status] || STATUS.scheduled;
  const cancelled = appt.status === "cancelled";

  return (
    <Shell>
      <div className="panel overflow-hidden">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-6 py-5">
          <div className="min-w-0">
            {appt.business?.name && <p className="text-[12.5px] text-ink-3">{appt.business.name}</p>}
            <h1 className="mt-0.5 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{appt.calendar_name}</h1>
          </div>
          <StatusPill tone={st.tone}>{st.label}</StatusPill>
        </header>

        <div className="flex flex-col gap-5 px-6 py-5">
          {notice && (
            <p role="status" className="flex items-center gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-300">
              <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
              {notice}
            </p>
          )}

          <dl className="grid gap-2.5 text-[13.5px]">
            <div className="flex items-start gap-2.5">
              <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-4" />
              <dt className="sr-only">When</dt>
              <dd className={cancelled ? "text-ink-3 line-through" : "tabular-nums text-ink"}>
                {formatLongDate(appt.start, timezone)}, {formatTime(appt.start, timezone, use24h)} – {formatTime(appt.end, timezone, use24h)}
                <span className="ml-1.5 text-[12px] text-ink-3 no-underline">({timezone.replace(/_/g, " ")})</span>
              </dd>
            </div>
            {appt.meeting_url && !cancelled ? (
              <div className="flex items-start gap-2.5">
                <Video aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-4" />
                <dt className="sr-only">Join link</dt>
                <dd className="min-w-0"><a href={appt.meeting_url} target="_blank" rel="noreferrer" className="break-all text-blue-400 underline-offset-4 hover:underline">{appt.meeting_url}</a></dd>
              </div>
            ) : appt.location ? (
              <div className="flex items-start gap-2.5">
                <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-4" />
                <dt className="sr-only">Location</dt>
                <dd className="text-ink-2">{appt.location}</dd>
              </div>
            ) : null}
            {appt.host_name && (
              <div className="flex items-start gap-2.5 text-ink-3">
                <dt className="sr-only">With</dt>
                <dd className="pl-[26px]">With {appt.host_name}</dd>
              </div>
            )}
            {cancelled && appt.cancel_reason && (
              <div className="pl-[26px] text-[13px] text-ink-3">
                <dt className="sr-only">Reason</dt>
                <dd>Reason: {appt.cancel_reason}</dd>
              </div>
            )}
          </dl>

          {actionError && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{actionError}</p>}

          {mode === "view" && !cancelled && (
            <div className="flex flex-wrap gap-2">
              {appt.can_reschedule && (
                <Button size="sm" onClick={() => { setMode("reschedule"); setNotice(""); }}>
                  <RefreshCw aria-hidden="true" />
                  Reschedule
                </Button>
              )}
              {appt.can_cancel && (
                <Button size="sm" variant="outline" onClick={() => { setMode("cancel"); setNotice(""); }}>
                  <CalendarX2 aria-hidden="true" />
                  Cancel Appointment
                </Button>
              )}
              {event && (
                <>
                  <Button asChild size="sm" variant="ghost">
                    <a href={googleCalendarUrl(event)} target="_blank" rel="noreferrer"><CalendarPlus aria-hidden="true" />Add to Google Calendar</a>
                  </Button>
                  <Button asChild size="sm" variant="ghost">
                    <a href={outlookCalendarUrl(event)} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />Add to Outlook</a>
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => downloadIcs(event, `appointment-${appt.id}.ics`)}>
                    <Download aria-hidden="true" />Download .ics
                  </Button>
                </>
              )}
              {!appt.can_reschedule && !appt.can_cancel && (
                <p className="w-full text-[12.5px] text-ink-3">This appointment can no longer be changed online. Contact {appt.business?.name || "the business"} if you need help.</p>
              )}
            </div>
          )}

          {mode === "cancel" && (
            <form onSubmit={doCancel} className="flex max-w-[520px] flex-col gap-4 border-t border-line pt-5">
              <h2 className="text-[14px] font-semibold text-ink">Cancel this appointment?</h2>
              <Field label="Reason" hint="Optional. Shared with the business.">
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="resize-none" maxLength={1000} />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" variant="destructive" size="sm" disabled={busy}>
                  {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {busy ? "Cancelling…" : "Cancel Appointment"}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setMode("view")}>Keep Appointment</Button>
              </div>
            </form>
          )}

          {mode === "reschedule" && (
            <div className="flex flex-col gap-4 border-t border-line pt-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink">Pick a New Time</h2>
                <Button type="button" variant="ghost" size="sm" onClick={() => setMode("view")}>Back</Button>
              </div>
              {busy ? (
                <div className="flex items-center gap-2 py-6 text-[13px] text-ink-3" role="status">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  Moving your appointment…
                </div>
              ) : (
                <SlotPicker
                  loadSlots={loadSlots}
                  timezone={timezone}
                  onTimezoneChange={setTimezone}
                  use24h={use24h}
                  onUse24hChange={setUse24h}
                  weekStartsOn={appt.widget?.week_starts_on}
                  maxDaysAhead={appt.max_days_ahead || 60}
                  onPick={doReschedule}
                  actionLabel="Confirm"
                />
              )}
            </div>
          )}
        </div>
      </div>
    </Shell>
  );
}
