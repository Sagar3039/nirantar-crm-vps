/**
 * Public booking page: /book/:accountId/:slug (also /book/:slug, /booking/...).
 * When the slug belongs to a calendar group instead of a calendar, the page lists the group's
 * calendars and each one links to its own booking page (GHL group links).
 * Everything comes from the booking callables: calendar details, open times (the availability engine)
 * and the booking itself. There is no client-side fallback: an unknown or inactive calendar shows
 * "calendar not found".
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { AlertCircle, ArrowLeft, CalendarPlus, CheckCircle2, ChevronRight, Clock, Download, ExternalLink, Loader2, MapPin, Phone, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, NativeSelect } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import SlotPicker, { slotRangeForMonth, viewerTimezone } from "@/components/calendar/SlotPicker";
import { bookPublic, bookingErrorMessage, getPublicCalendar, getPublicSlots, warmUpBooking } from "@/components/calendar/bookingApi";
import { downloadIcs, googleCalendarUrl, outlookCalendarUrl } from "@/components/calendar/calendarLinks";
import { bookingPageTimezone, isSlotGoneMessage } from "@/components/calendar/calendarModel";
import { useNoIndex, usePageHead } from "@/hooks/usePageHead";
import { NOINDEX, INDEX } from "@/lib/seo";
import { usePublicTranslation } from "@/i18n/usePublicTranslation";
import { formatDate, formatTime as formatClock } from "@/i18n/format";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function NotFound({ message }) {
  useNoIndex();
  const { t } = usePublicTranslation("pages");
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="panel w-full max-w-md px-8 py-12 text-center">
        <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
          <AlertCircle aria-hidden="true" className="h-[18px] w-[18px] text-ink-3" />
        </div>
        <h1 className="text-[15px] font-semibold text-ink">{t("publicBooking.not_found.title")}</h1>
        <p className="mt-1 text-[13px] text-ink-3">{message || t("publicBooking.not_found.body")}</p>
      </div>
    </div>
  );
}

/** Calendar group page: pick one of the group's calendars, then book it on its own page. */
function GroupPicker({ group, isEmbedded }) {
  const { t } = usePublicTranslation("pages");
  const businessName = group.business?.name || "";
  const suffix = isEmbedded ? "?embed=true" : "";
  return (
    <div className={isEmbedded ? "bg-canvas" : "min-h-screen bg-canvas px-4 py-8 sm:py-14"}>
      <main className="panel mx-auto w-full max-w-[640px] p-6">
        {businessName && <p className="text-[12.5px] text-ink-3">{businessName}</p>}
        <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{group.name}</h1>
        {group.description && <p className="mt-2 whitespace-pre-wrap text-[13.5px] text-ink-2">{group.description}</p>}
        <h2 className="mb-2 mt-6 text-[14px] font-semibold text-ink">{t("publicBooking.group.choose")}</h2>
        <ul className="divide-y divide-line rounded-lg border border-line">
          {group.calendars.map((c) => (
            <li key={c.id}>
              <Link
                to={`/book/${encodeURIComponent(group.sub_account_id)}/${encodeURIComponent(c.slug)}${suffix}`}
                className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface-2"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{c.name}</p>
                  {c.description && <p className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{c.description}</p>}
                </div>
                <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] tabular-nums text-ink-3">
                  <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                  {t("publicBooking.minutes", { minutes: c.duration_minutes })}
                </span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
              </Link>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}

function MeetingMeta({ cal }) {
  const { t } = usePublicTranslation("pages");
  const Icon = cal.appointment_type === "phone" ? Phone : cal.appointment_type === "in_person" ? MapPin : Video;
  const where =
    cal.conference_provider === "google_meet" ? t("publicBooking.meta.google_meet") : cal.conference_provider === "teams" ? t("publicBooking.meta.teams") : cal.location || (cal.appointment_type === "phone" ? t("publicBooking.meta.phone") : t("publicBooking.meta.online"));
  return (
    <ul className="flex flex-col gap-2 text-[13px] text-ink-2">
      <li className="flex items-center gap-2">
        <Clock aria-hidden="true" className="h-4 w-4 text-ink-4" />
        {t("publicBooking.minutes", { minutes: cal.duration_minutes })}
      </li>
      <li className="flex items-center gap-2">
        <Icon aria-hidden="true" className="h-4 w-4 text-ink-4" />
        {where}
      </li>
      {cal.seats_per_slot > 1 && (
        <li className="flex items-center gap-2">
          <Users aria-hidden="true" className="h-4 w-4 text-ink-4" />
          {t("publicBooking.meta.group_session", { count: cal.seats_per_slot })}
        </li>
      )}
    </ul>
  );
}

function QuestionInput({ field, value, onChange, ...rest }) {
  const { t } = usePublicTranslation("pages");
  if (field.type === "textarea") return <Textarea {...rest} rows={3} value={value || ""} onChange={(e) => onChange(e.target.value)} className="resize-none" />;
  if (field.type === "select")
    return (
      <NativeSelect {...rest} value={value || ""} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("publicBooking.form.choose")}</option>
        {field.options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </NativeSelect>
    );
  if (field.type === "checkbox")
    return (
      <input {...rest} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 rounded border-line-2 accent-primary" />
    );
  const type = { email: "email", phone: "tel", number: "number", date: "date" }[field.type] || "text";
  return <Input {...rest} type={type} value={value || ""} onChange={(e) => onChange(e.target.value)} autoComplete="off" />;
}

export default function PublicBooking() {
  // Opened by the business's customer: their language, not the CRM user's.
  const { t, lng } = usePublicTranslation("pages");
  const params = useParams();
  const [searchParams] = useSearchParams();
  // /book/:accountId/:slug, or /book/:slug (slug resolved server-side only when it is unique).
  const accountId = params.slug ? params.accountId : "";
  const slug = params.slug || params.accountId || "";
  const isEmbedded = searchParams.get("embed") === "true";

  const [cal, setCal] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [timezone, setTimezone] = useState(() => bookingPageTimezone(searchParams.get("tz"), viewerTimezone()));
  const [use24h, setUse24h] = useState(false);
  const [step, setStep] = useState("time");
  const [slot, setSlot] = useState(null);
  const [form, setForm] = useState({ name: "", email: "", phone: "", notes: "", guests: "" });
  const [answers, setAnswers] = useState({});
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [booked, setBooked] = useState(null);

  // Each booking call runs in its own function, and each one's first start took seconds. So the page starts all three
  // at once: the calendar, this month's open times (handed to the time picker when it asks for them) and a warm-up of
  // the booking function, instead of one after another.
  const firstMonth = useRef(null);
  useEffect(() => {
    let alive = true;
    setLoading(true);
    const { from, to } = slotRangeForMonth(new Date());
    firstMonth.current = { from, to, used: false, promise: getPublicSlots(accountId, slug, from, to).catch(() => null) };
    warmUpBooking();
    getPublicCalendar(accountId, slug)
      .then((meta) => {
        if (!alive) return;
        setCal(meta);
        setUse24h(meta.widget?.time_format === "13:30");
      })
      .catch((err) => alive && setLoadError(bookingErrorMessage(err, t("publicBooking.errors.unavailable"))))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [accountId, slug]);

  // Search and share tags in the business's name (never Inasuitcase's: this page is the business's own).
  // One address per calendar: /booking/... and ?embed=true point their canonical at /book/<account>/<slug>.
  const headSpec = cal && !loadError
    ? {
        title: [cal.name, cal.business?.name].filter(Boolean).join(" | ") || t("publicBooking.head.title"),
        description: String(cal.description || (cal.business?.name ? t("publicBooking.head.description_named", { business: cal.business.name }) : t("publicBooking.head.description"))).replace(/\s+/g, " ").trim().slice(0, 160),
        path: `/book/${cal.sub_account_id || accountId}/${cal.slug || slug}`,
        origin: window.location.origin,
        siteName: cal.business?.name || "",
        image: cal.business?.logo_url || "",
        imageAlt: cal.business?.name || "",
        robots: isEmbedded ? NOINDEX : INDEX,
      }
    : null;
  usePageHead(headSpec, headSpec ? `${cal.id}:${isEmbedded}` : "");

  const loadSlots = useCallback((from, to) => {
    const fresh = () => getPublicSlots(cal?.sub_account_id || accountId, cal?.id || slug, from, to);
    const pre = firstMonth.current;
    if (pre && !pre.used && pre.from === from && pre.to === to) {
      pre.used = true;
      return pre.promise.then((res) => res || fresh());
    }
    return fresh();
  }, [cal, accountId, slug]);

  // Dates and times in the visitor's language, in the time zone the page shows.
  const formatLongDate = (iso, tz) => {
    try {
      return formatDate(iso, { locale: lng, timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric" });
    } catch {
      return new Date(iso).toDateString();
    }
  };
  const formatTime = (iso, tz, h24) => {
    try {
      return formatClock(iso, { locale: lng, timeZone: tz, hour: "numeric", minute: "2-digit", hour12: !h24 });
    } catch {
      return new Date(iso).toLocaleTimeString();
    }
  };

  const validate = () => {
    const e = {};
    if (!form.name.trim()) e.name = t("publicBooking.errors.name");
    if (!EMAIL_RE.test(form.email.trim())) e.email = t("publicBooking.errors.email");
    for (const f of cal.form_fields || []) {
      const v = answers[f.id];
      if (f.required && (f.type === "checkbox" ? v !== true : !String(v ?? "").trim())) e[`q_${f.id}`] = t("publicBooking.errors.required");
    }
    if (cal.consent?.required && !consent) e.consent = t("publicBooking.errors.consent");
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const submit = async (ev) => {
    ev.preventDefault();
    if (!validate()) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await bookPublic(cal.sub_account_id, cal.id, {
        start: slot.start,
        timezone,
        consent,
        notes: form.notes.trim(),
        contact: {
          name: form.name.trim(),
          email: form.email.trim().toLowerCase(),
          phone: form.phone.trim(),
          guests: form.guests.split(/[,;\s]+/).map((g) => g.trim()).filter((g) => EMAIL_RE.test(g)),
          answers,
        },
      });
      setBooked(res);
      setStep("done");
    } catch (err) {
      const msg = bookingErrorMessage(err, t("publicBooking.errors.book_failed"));
      setSubmitError(msg);
      // The time is gone (taken since, or by someone booking at the same moment): back to the times, freshly loaded.
      if (isSlotGoneMessage(msg)) {
        setSlot(null);
        setStep("time");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const event = useMemo(() => {
    if (!booked || !cal) return null;
    const manageUrl = booked.manage_token ? `${window.location.origin}/appointment/${encodeURIComponent(booked.manage_token)}` : "";
    return {
      uid: booked.appointment_id,
      title: booked.title || cal.name,
      start: booked.start,
      end: booked.end,
      location: booked.meeting_url || booked.location || "",
      details: [cal.business?.name ? t("publicBooking.event.with", { business: cal.business.name }) : "", booked.meeting_url ? t("publicBooking.event.join", { url: booked.meeting_url }) : "", manageUrl ? t("publicBooking.event.manage", { url: manageUrl }) : ""].filter(Boolean).join("\n"),
      url: manageUrl,
    };
  }, [booked, cal, t]);

  if (loading) {
    return (
      <div className={isEmbedded ? "bg-canvas" : "min-h-screen bg-canvas px-4 py-8 sm:py-14"}>
        <main className="mx-auto w-full max-w-[1000px]">
          <SkeletonGroup label={t("publicBooking.loading")} className="panel grid lg:grid-cols-[300px_minmax(0,1fr)]">
            <div className="flex flex-col gap-5 border-b border-line p-6 lg:border-b-0 lg:border-r">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 flex-shrink-0 rounded-lg" />
                <div className="flex-1 space-y-2"><Skeleton className="h-2.5 w-24 opacity-60" /><Skeleton className="h-3 w-32" /></div>
              </div>
              <Skeleton className="h-6 w-4/5" />
              <div className="space-y-3"><Skeleton className="h-3 w-28" /><Skeleton className="h-3 w-40" /></div>
            </div>
            <div className="min-w-0 p-6">
              <Skeleton className="mb-5 h-3.5 w-36" />
              <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_220px]">
                <div>
                  <Skeleton className="mb-5 h-3.5 w-28" />
                  <div className="grid grid-cols-7 gap-1">
                    {Array.from({ length: 42 }, (_, i) => <div key={i} className="grid h-10 place-items-center"><Skeleton className="h-7 w-7 rounded-lg" /></div>)}
                  </div>
                </div>
                <div className="hidden space-y-2 md:block">
                  <Skeleton className="mb-4 h-3 w-32" />
                  {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10 w-full rounded-lg" />)}
                </div>
              </div>
            </div>
          </SkeletonGroup>
        </main>
      </div>
    );
  }
  if (loadError || !cal) return <NotFound message={loadError} />;
  if (cal.kind === "group") return <GroupPicker group={cal} isEmbedded={isEmbedded} />;

  const businessName = cal.business?.name || "";
  const hostLine = cal.host?.team?.length ? cal.host.team.join(", ") : cal.host?.name || businessName;

  return (
    <div className={isEmbedded ? "bg-canvas" : "min-h-screen bg-canvas px-4 py-8 sm:py-14"}>
      <main className="mx-auto w-full max-w-[1000px]">
        <div className="panel grid overflow-hidden lg:grid-cols-[300px_minmax(0,1fr)]">
          <aside className="flex flex-col gap-5 border-b border-line p-6 lg:border-b-0 lg:border-r">
            {step === "form" && (
              <button type="button" onClick={() => setStep("time")} className="inline-flex w-fit items-center gap-1.5 rounded-md text-[12.5px] font-medium text-ink-3 transition-colors hover:text-ink">
                <ArrowLeft aria-hidden="true" className="h-4 w-4" />
                {t("publicBooking.back_to_times")}
              </button>
            )}
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-lg border border-line-2 bg-surface-3 text-[13px] font-semibold text-ink">
                {cal.business?.logo_url ? <img src={cal.business.logo_url} alt="" className="h-full w-full object-cover" /> : (businessName || cal.name).slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0">
                {businessName && <p className="truncate text-[12.5px] text-ink-3">{businessName}</p>}
                {hostLine && hostLine !== businessName && <p className="truncate text-[13.5px] font-medium text-ink">{hostLine}</p>}
              </div>
            </div>
            <div>
              <h1 className="text-[22px] font-semibold leading-7 tracking-[-0.02em] text-ink">{cal.name}</h1>
              {cal.description && <p className="mt-2 whitespace-pre-wrap text-[13.5px] text-ink-2">{cal.description}</p>}
            </div>
            <MeetingMeta cal={cal} />
            {slot && step !== "time" && (
              <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[13px]">
                <p className="font-medium text-ink">{formatLongDate(slot.start, timezone)}</p>
                <p className="mt-0.5 tabular-nums text-ink-3">
                  {formatTime(slot.start, timezone, use24h)} – {formatTime(slot.end, timezone, use24h)} · {timezone.replace(/_/g, " ")}
                </p>
              </div>
            )}
          </aside>

          <section className="min-w-0 p-6">
            {step === "time" && (
              <>
                <h2 className="mb-4 text-[14px] font-semibold text-ink">{t("publicBooking.time_title")}</h2>
                {submitError && <p role="alert" className="mb-4 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[13px] text-amber-300">{submitError}</p>}
                <SlotPicker
                  loadSlots={loadSlots}
                  timezone={timezone}
                  onTimezoneChange={setTimezone}
                  use24h={use24h}
                  onUse24hChange={setUse24h}
                  weekStartsOn={cal.widget?.week_starts_on}
                  maxDaysAhead={cal.max_days_ahead}
                  selected={slot}
                  onPick={(s) => {
                    setSlot(s);
                    setSubmitError("");
                    setStep("form");
                  }}
                />
              </>
            )}

            {step === "form" && slot && (
              <form onSubmit={submit} noValidate className="flex max-w-[520px] flex-col gap-4">
                <h2 className="text-[14px] font-semibold text-ink">{t("publicBooking.form.title")}</h2>
                <Field label={t("publicBooking.form.name")} required error={errors.name}>
                  <Input autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </Field>
                <Field label={t("publicBooking.form.email")} required error={errors.email}>
                  <Input type="email" autoComplete="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
                </Field>
                <Field label={t("publicBooking.form.phone")} hint={t("publicBooking.form.phone_hint")}>
                  <Input type="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                </Field>
                {(cal.form_fields || []).map((f) =>
                  f.type === "checkbox" ? (
                    <div key={f.id} className="space-y-1">
                      <label className="flex items-start gap-2.5 text-[13px] text-ink-2">
                        <span className="pt-0.5">
                          <QuestionInput field={f} value={answers[f.id]} onChange={(v) => setAnswers({ ...answers, [f.id]: v })} />
                        </span>
                        <span>
                          {f.label}
                          {f.required && <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>}
                        </span>
                      </label>
                      {errors[`q_${f.id}`] && <p role="alert" className="text-[12px] text-red-400">{errors[`q_${f.id}`]}</p>}
                    </div>
                  ) : (
                    <Field key={f.id} label={f.label} required={f.required} error={errors[`q_${f.id}`]}>
                      <QuestionInput field={f} value={answers[f.id]} onChange={(v) => setAnswers({ ...answers, [f.id]: v })} />
                    </Field>
                  )
                )}
                <Field label={t("publicBooking.form.notes")}>
                  <Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className="resize-none" />
                </Field>
                <Field label={t("publicBooking.form.guests")} hint={t("publicBooking.form.guests_hint")}>
                  <Input value={form.guests} onChange={(e) => setForm({ ...form, guests: e.target.value })} autoComplete="off" />
                </Field>
                {cal.consent && (
                  <div className="space-y-1">
                    <label className="flex items-start gap-2.5 text-[12.5px] text-ink-2">
                      <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-line-2 accent-primary" />
                      <span>
                        {cal.consent.text}
                        {cal.consent.required && <span aria-hidden="true" className="ml-0.5 text-red-400">*</span>}
                      </span>
                    </label>
                    {errors.consent && <p role="alert" className="text-[12px] text-red-400">{errors.consent}</p>}
                  </div>
                )}
                {submitError && <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{submitError}</p>}
                <div>
                  <Button type="submit" disabled={submitting}>
                    {submitting && <Loader2 aria-hidden="true" className="animate-spin" />}
                    {submitting ? t("publicBooking.form.booking") : t("publicBooking.form.confirm")}
                  </Button>
                </div>
              </form>
            )}

            {step === "done" && booked && event && (
              <div className="flex max-w-[520px] flex-col gap-5">
                <div className="flex items-start gap-3">
                  <CheckCircle2 aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  <div>
                    <h2 className="text-[15px] font-semibold text-ink">{t("publicBooking.done.title")}</h2>
                    <p className="mt-0.5 text-[13px] text-ink-3">
                      {booked.confirmation_email_sent === false
                        ? t("publicBooking.done.not_emailed")
                        : t("publicBooking.done.emailed", { email: booked.contact?.email })}
                    </p>
                  </div>
                </div>
                <dl className="grid gap-2 rounded-lg border border-line bg-surface-2 px-4 py-3 text-[13px]">
                  <div className="flex gap-3"><dt className="w-20 shrink-0 text-ink-3">{t("publicBooking.done.what")}</dt><dd className="text-ink">{cal.name}</dd></div>
                  <div className="flex gap-3"><dt className="w-20 shrink-0 text-ink-3">{t("publicBooking.done.when")}</dt><dd className="tabular-nums text-ink">{formatLongDate(booked.start, timezone)}, {formatTime(booked.start, timezone, use24h)} – {formatTime(booked.end, timezone, use24h)} <span className="text-ink-3">({timezone.replace(/_/g, " ")})</span></dd></div>
                  {booked.host_name && <div className="flex gap-3"><dt className="w-20 shrink-0 text-ink-3">{t("publicBooking.done.with")}</dt><dd className="text-ink">{booked.host_name}</dd></div>}
                  {booked.meeting_url ? (
                    <div className="flex gap-3"><dt className="w-20 shrink-0 text-ink-3">{t("publicBooking.done.join")}</dt><dd className="min-w-0"><a href={booked.meeting_url} target="_blank" rel="noreferrer" className="break-all text-blue-400 underline-offset-4 hover:underline">{booked.meeting_url}</a></dd></div>
                  ) : booked.location ? (
                    <div className="flex gap-3"><dt className="w-20 shrink-0 text-ink-3">{t("publicBooking.done.where")}</dt><dd className="text-ink">{booked.location}</dd></div>
                  ) : null}
                </dl>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline" size="sm">
                    <a href={googleCalendarUrl(event)} target="_blank" rel="noreferrer"><CalendarPlus aria-hidden="true" />{t("publicBooking.done.add_google")}</a>
                  </Button>
                  <Button asChild variant="outline" size="sm">
                    <a href={outlookCalendarUrl(event)} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />{t("publicBooking.done.add_outlook")}</a>
                  </Button>
                  <Button type="button" variant="outline" size="sm" onClick={() => downloadIcs(event, `appointment-${booked.appointment_id}.ics`)}>
                    <Download aria-hidden="true" />{t("publicBooking.done.download_ics")}
                  </Button>
                </div>
                {booked.manage_token && (
                  <p className="text-[13px] text-ink-3">
                    {t("publicBooking.done.change")}{" "}
                    <Link to={`/appointment/${encodeURIComponent(booked.manage_token)}`} className="font-medium text-blue-400 underline-offset-4 hover:underline">{t("publicBooking.done.manage")}</Link>
                  </p>
                )}
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
