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
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import SlotPicker, { formatLongDate, formatTime, viewerTimezone } from "@/components/calendar/SlotPicker";
import { bookingErrorMessage, cancelAppointment, getAppointmentByToken, getRescheduleSlots, rescheduleAppointment } from "@/components/calendar/bookingApi";
import { downloadIcs, googleCalendarUrl, outlookCalendarUrl } from "@/components/calendar/calendarLinks";
import { bookingPageTimezone } from "@/components/calendar/calendarModel";
import { useNoIndex } from "@/hooks/usePageHead";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";

// Label key under appointment.status (scheduled and confirmed both read "Confirmed").
const STATUS = {
  scheduled: { key: "confirmed", tone: "green" },
  confirmed: { key: "confirmed", tone: "green" },
  rescheduled: { key: "rescheduled", tone: "blue" },
  cancelled: { key: "cancelled", tone: "red" },
  completed: { key: "completed", tone: "neutral" },
  no_show: { key: "missed", tone: "neutral" },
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
  const { t } = usePublicTranslation();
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
      .catch((err) => alive && setError(bookingErrorMessage(err, t("appointment.errors.unavailable"))))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [token, t]);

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
          ? t("appointment.notices.moved_emailed")
          : t("appointment.notices.moved_not_emailed")
      );
    } catch (err) {
      setActionError(bookingErrorMessage(err, t("appointment.errors.move_failed")));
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
      setNotice(t("appointment.notices.cancelled"));
    } catch (err) {
      setActionError(bookingErrorMessage(err, t("appointment.errors.cancel_failed")));
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <Shell>
        <SkeletonGroup label={t("appointment.loading")} className="panel">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-6 py-5">
            <div className="space-y-3"><Skeleton className="h-2.5 w-28 opacity-60" /><Skeleton className="h-5 w-56 max-w-full" /></div>
            <Skeleton className="h-6 w-24 rounded-full" />
          </div>
          <div className="flex flex-col gap-6 px-6 py-5">
            <div className="space-y-4"><Skeleton className="h-3 w-80 max-w-full" /><Skeleton className="h-3 w-52" /><Skeleton className="h-3 w-36 opacity-60" /></div>
            <div className="flex flex-wrap gap-2"><Skeleton className="h-8 w-28 rounded-lg" /><Skeleton className="h-8 w-28 rounded-lg" /><Skeleton className="h-8 w-36 rounded-lg" /></div>
          </div>
        </SkeletonGroup>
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
          <h1 className="text-[15px] font-semibold text-ink">{t("appointment.not_found.title")}</h1>
          <p className="mt-1 text-[13px] text-ink-3">{error || t("appointment.not_found.body")}</p>
          <div className="pt-5">
            <Button asChild variant="outline" size="sm">
              <Link to="/">{t("appointment.not_found.home")}</Link>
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
          <StatusPill tone={st.tone}>{t(`appointment.status.${st.key}`)}</StatusPill>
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
              <dt className="sr-only">{t("appointment.details.when")}</dt>
              <dd className={cancelled ? "text-ink-3 line-through" : "tabular-nums text-ink"}>
                {formatLongDate(appt.start, timezone)}, {formatTime(appt.start, timezone, use24h)} – {formatTime(appt.end, timezone, use24h)}
                <span className="ml-1.5 text-[12px] text-ink-3 no-underline">({timezone.replace(/_/g, " ")})</span>
              </dd>
            </div>
            {appt.meeting_url && !cancelled ? (
              <div className="flex items-start gap-2.5">
                <Video aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-4" />
                <dt className="sr-only">{t("appointment.details.join_link")}</dt>
                <dd className="min-w-0"><a href={appt.meeting_url} target="_blank" rel="noreferrer" className="break-all text-blue-400 underline-offset-4 hover:underline">{appt.meeting_url}</a></dd>
              </div>
            ) : appt.location ? (
              <div className="flex items-start gap-2.5">
                <MapPin aria-hidden="true" className="mt-0.5 h-4 w-4 text-ink-4" />
                <dt className="sr-only">{t("appointment.details.location")}</dt>
                <dd className="text-ink-2">{appt.location}</dd>
              </div>
            ) : null}
            {appt.host_name && (
              <div className="flex items-start gap-2.5 text-ink-3">
                <dt className="sr-only">{t("appointment.details.with")}</dt>
                <dd className="pl-[26px]">{t("appointment.details.with_host", { name: appt.host_name })}</dd>
              </div>
            )}
            {cancelled && appt.cancel_reason && (
              <div className="pl-[26px] text-[13px] text-ink-3">
                <dt className="sr-only">{t("appointment.details.reason")}</dt>
                <dd>{t("appointment.details.reason_value", { reason: appt.cancel_reason })}</dd>
              </div>
            )}
          </dl>

          {actionError && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{actionError}</p>}

          {mode === "view" && !cancelled && (
            <div className="flex flex-wrap gap-2">
              {appt.can_reschedule && (
                <Button size="sm" onClick={() => { setMode("reschedule"); setNotice(""); }}>
                  <RefreshCw aria-hidden="true" />
                  {t("appointment.actions.reschedule")}
                </Button>
              )}
              {appt.can_cancel && (
                <Button size="sm" variant="outline" onClick={() => { setMode("cancel"); setNotice(""); }}>
                  <CalendarX2 aria-hidden="true" />
                  {t("appointment.actions.cancel")}
                </Button>
              )}
              {event && (
                <>
                  <Button asChild size="sm" variant="ghost">
                    <a href={googleCalendarUrl(event)} target="_blank" rel="noreferrer"><CalendarPlus aria-hidden="true" />{t("appointment.actions.add_google")}</a>
                  </Button>
                  <Button asChild size="sm" variant="ghost">
                    <a href={outlookCalendarUrl(event)} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />{t("appointment.actions.add_outlook")}</a>
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => downloadIcs(event, `appointment-${appt.id}.ics`)}>
                    <Download aria-hidden="true" />{t("appointment.actions.download_ics")}
                  </Button>
                </>
              )}
              {!appt.can_reschedule && !appt.can_cancel && (
                <p className="w-full text-[12.5px] text-ink-3">{appt.business?.name ? t("appointment.locked_named", { business: appt.business.name }) : t("appointment.locked")}</p>
              )}
            </div>
          )}

          {mode === "cancel" && (
            <form onSubmit={doCancel} className="flex max-w-[520px] flex-col gap-4 border-t border-line pt-5">
              <h2 className="text-[14px] font-semibold text-ink">{t("appointment.cancel.title")}</h2>
              <Field label={t("appointment.cancel.reason")} hint={t("appointment.cancel.reason_hint")}>
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="resize-none" maxLength={1000} />
              </Field>
              <div className="flex gap-2">
                <Button type="submit" variant="destructive" size="sm" disabled={busy}>
                  {busy && <Loader2 aria-hidden="true" className="animate-spin" />}
                  {busy ? t("appointment.cancel.cancelling") : t("appointment.actions.cancel")}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setMode("view")}>{t("appointment.cancel.keep")}</Button>
              </div>
            </form>
          )}

          {mode === "reschedule" && (
            <div className="flex flex-col gap-4 border-t border-line pt-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-ink">{t("appointment.reschedule.title")}</h2>
                <Button type="button" variant="ghost" size="sm" onClick={() => setMode("view")}>{t("appointment.reschedule.back")}</Button>
              </div>
              {busy ? (
                <div className="flex items-center gap-2 py-6 text-[13px] text-ink-3" role="status">
                  <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                  {t("appointment.reschedule.moving")}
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
                  actionLabel={t("appointment.reschedule.confirm")}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </Shell>
  );
}
