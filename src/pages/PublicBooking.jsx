import { useEffect, useState, useMemo, useCallback } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import {
  Calendar as CalendarIcon,
  Clock,
  Video,
  Phone,
  MapPin,
  Globe,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Users,
  ArrowLeft,
  CalendarPlus,
  Download,
  ExternalLink,
  Check
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  getPublicBookingCalendar,
  getPublicBookingAvailability,
  createPublicBooking
} from "@/lib/calendarSyncApi";
import { db } from "@/lib/firebase";
import { collection, addDoc, getDocs, query, where, doc, getDoc } from "firebase/firestore";
import { toast } from "sonner";

// Common timezones list for user selection
const POPULAR_TIMEZONES = [
  { value: "America/New_York", label: "Eastern Time - New York (ET)" },
  { value: "America/Chicago", label: "Central Time - Chicago (CT)" },
  { value: "America/Denver", label: "Mountain Time - Denver (MT)" },
  { value: "America/Los_Angeles", label: "Pacific Time - Los Angeles (PT)" },
  { value: "America/Anchorage", label: "Alaska Time (AKT)" },
  { value: "Pacific/Honolulu", label: "Hawaii Time (HT)" },
  { value: "Europe/London", label: "Greenwich Mean Time - London (GMT/BST)" },
  { value: "Europe/Paris", label: "Central European Time - Paris/Berlin (CET)" },
  { value: "Asia/Dubai", label: "Gulf Standard Time - Dubai (GST)" },
  { value: "Asia/Kolkata", label: "India Standard Time - Mumbai/Delhi (IST)" },
  { value: "Asia/Singapore", label: "Singapore Time (SGT)" },
  { value: "Asia/Tokyo", label: "Japan Standard Time - Tokyo (JST)" },
  { value: "Australia/Sydney", label: "Australian Eastern Time - Sydney (AEST)" },
  { value: "Pacific/Auckland", label: "New Zealand Time - Auckland (NZST)" },
  { value: "UTC", label: "Coordinated Universal Time (UTC)" }
];

const PRESETS = {
  "15-min-discovery": {
    name: "15-Minute Intro Discovery",
    slug: "15-min-discovery",
    description: "Quick introduction call to qualify your requirements, identify pain points, and map the right solutions.",
    duration_minutes: 15,
    slot_interval_minutes: 15,
    appointment_type: "phone",
    location: "Phone Call",
    mode: "round_robin"
  },
  "30-min-demo": {
    name: "30-Minute Product Demo",
    slug: "30-min-demo",
    description: "Comprehensive product demonstration of Nirantar CRM features including lead pipelines, calendar booking, automation workflows, and messaging.",
    duration_minutes: 30,
    slot_interval_minutes: 30,
    appointment_type: "video",
    location: "Google Meet / Video Call",
    mode: "round_robin"
  },
  "45-min-strategy": {
    name: "45-Minute Strategy Consulting",
    slug: "45-min-strategy",
    description: "In-depth strategy consultation for team onboarding, workflow automations, custom funnels, and enterprise API integrations.",
    duration_minutes: 45,
    slot_interval_minutes: 45,
    appointment_type: "video",
    location: "Google Meet / Video Call",
    mode: "round_robin"
  },
  "vip-consultation": {
    name: "VIP Executive Consultation",
    slug: "vip-consultation",
    description: "Dedicated 1-on-1 strategy meeting for leadership and enterprise clients.",
    duration_minutes: 60,
    slot_interval_minutes: 60,
    appointment_type: "video",
    location: "Executive Suite / Video",
    mode: "round_robin"
  }
};

const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];

export default function PublicBooking() {
  const { accountId: rawAccountId, slug: rawSlug } = useParams();
  const [searchParams] = useSearchParams();

  // If URL is /book/:slug or /book/:accountId/:slug
  const accountId = rawSlug ? rawAccountId : (rawAccountId && !rawAccountId.includes("-") ? rawAccountId : "default");
  const slug = rawSlug || rawAccountId || "30-min-demo";

  // Configuration and loading states
  const [loadingConfig, setLoadingConfig] = useState(true);
  const [calendarConfig, setCalendarConfig] = useState(null);
  const [configError, setConfigError] = useState("");

  // Flow step: 'datetime' | 'form' | 'success'
  const [step, setStep] = useState("datetime");

  // Timezone & format state
  const [timezone, setTimezone] = useState(() => {
    try {
      return searchParams.get("tz") || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  });
  const [use24Hour, setUse24Hour] = useState(false);
  const [showTzPicker, setShowTzPicker] = useState(false);
  const [tzSearch, setTzSearch] = useState("");

  // Calendar Date Picker State
  const [currentMonth, setCurrentMonth] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState(null);
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [pendingSlot, setPendingSlot] = useState(null);

  // Availability slots
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [availableSlots, setAvailableSlots] = useState([]);

  // Attendee Form State
  const [form, setForm] = useState({
    name: "",
    email: "",
    phone: "",
    notes: "",
    guests: "",
    smsOptIn: true
  });
  const [showGuests, setShowGuests] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [confirmedBooking, setConfirmedBooking] = useState(null);

  const isEmbedded = searchParams.get("embed") === "true" || (typeof window !== "undefined" && window.self !== window.top);

  // 1. Load Calendar Metadata
  useEffect(() => {
    let isMounted = true;
    async function loadMeta() {
      setLoadingConfig(true);
      setConfigError("");
      try {
        const meta = await getPublicBookingCalendar(accountId, slug);
        if (isMounted) {
          setCalendarConfig(meta);
          if (meta.timezone && !searchParams.get("tz")) {
            // Keep visitor timezone or fallback to calendar
          }
        }
      } catch (err) {
        console.warn("[PublicBooking] Backend getPublicBookingCalendar call notice:", err?.message);
        // Fallback to local preset or Firestore query
        try {
          let foundDoc = null;
          if (accountId && accountId !== "default") {
            const q = query(collection(db, "BookingCalendar"), where("sub_account_id", "==", accountId), where("slug", "==", slug));
            const snap = await getDocs(q);
            if (!snap.empty) {
              foundDoc = { id: snap.docs[0].id, ...snap.docs[0].data() };
            }
          }

          let subName = "Nirantar CRM";
          if (accountId && accountId !== "default") {
            const subSnap = await getDoc(doc(db, "SubAccount", accountId));
            if (subSnap.exists()) {
              subName = subSnap.data()?.name || subSnap.data()?.business_name || "Nirantar CRM";
            }
          }

          const preset = PRESETS[slug] || {
            name: slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (l) => l.toUpperCase()),
            slug,
            description: "Schedule a high-priority meeting with our team.",
            duration_minutes: 30,
            slot_interval_minutes: 30,
            appointment_type: "video",
            location: "Google Meet / Video Call"
          };

          const fallbackConfig = {
            ...preset,
            ...(foundDoc || {}),
            sub_account_id: accountId,
            business: {
              id: accountId,
              name: subName,
              logo_url: null,
              phone: "",
              email: ""
            },
            host: {
              name: subName,
              email: "support@nirantarcrm.com",
              avatar_url: null
            }
          };

          if (isMounted) {
            setCalendarConfig(fallbackConfig);
          }
        } catch (innerErr) {
          console.error("Local config fallback error:", innerErr);
          if (isMounted) {
            setConfigError("Could not load booking calendar details. Please verify the URL.");
          }
        }
      } finally {
        if (isMounted) setLoadingConfig(false);
      }
    }

    loadMeta();
    return () => { isMounted = false; };
  }, [accountId, slug, searchParams]);

  // 2. Fetch or compute available slots for the selected month
  const fetchMonthAvailability = useCallback(async () => {
    if (!calendarConfig) return;
    setLoadingSlots(true);

    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);

    const fromStr = firstDay.toISOString().split("T")[0];
    const toStr = lastDay.toISOString().split("T")[0];

    try {
      const res = await getPublicBookingAvailability(accountId, slug, fromStr, toStr, timezone);
      if (res?.slots) {
        setAvailableSlots(res.slots);
        return;
      }
    } catch (err) {
      console.warn("[PublicBooking] Backend availability notice, computing client-side slots:", err?.message);
    }

    // Client-side slot generator fallback
    const dur = Number(calendarConfig.duration_minutes) || 30;
    const slots = [];
    const now = new Date();

    for (let d = 1; d <= lastDay.getDate(); d++) {
      const dateObj = new Date(year, month, d);
      const dayOfWeek = dateObj.getDay();

      // Skip weekends by default unless configured
      if (dayOfWeek === 0 || dayOfWeek === 6) continue;

      // Available business hours: 09:00 to 17:00
      for (let hour = 9; hour < 17; hour++) {
        for (let min = 0; min < 60; min += dur) {
          if (hour + (min + dur) / 60 > 17) continue;

          const slotStart = new Date(year, month, d, hour, min, 0);
          const slotEnd = new Date(slotStart.getTime() + dur * 60000);

          // Skip past slots (minimum 1 hour notice)
          if (slotStart.getTime() <= now.getTime() + 60 * 60 * 1000) continue;

          slots.push({
            start: slotStart.toISOString(),
            end: slotEnd.toISOString()
          });
        }
      }
    }

    setAvailableSlots(slots);
    setLoadingSlots(false);
  }, [calendarConfig, currentMonth, accountId, slug, timezone]);

  useEffect(() => {
    fetchMonthAvailability();
  }, [fetchMonthAvailability]);

  // Days in current month grid
  const calendarDays = useMemo(() => {
    const year = currentMonth.getFullYear();
    const month = currentMonth.getMonth();
    const firstDayIndex = new Date(year, month, 1).getDay();
    const totalDays = new Date(year, month + 1, 0).getDate();

    const days = [];
    // Pad previous month days
    for (let i = 0; i < firstDayIndex; i++) {
      days.push({ day: null, isCurrentMonth: false });
    }

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let day = 1; day <= totalDays; day++) {
      const date = new Date(year, month, day);
      date.setHours(0, 0, 0, 0);

      const isPast = date < today;
      const dateKey = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

      const daySlots = availableSlots.filter((s) => s.start.startsWith(dateKey));
      const hasSlots = daySlots.length > 0;

      days.push({
        day,
        date,
        dateKey,
        isPast,
        hasSlots,
        slotsCount: daySlots.length,
        isToday: date.getTime() === today.getTime(),
        isCurrentMonth: true
      });
    }

    return days;
  }, [currentMonth, availableSlots]);

  // Slots available for the specifically selected date
  const selectedDateSlots = useMemo(() => {
    if (!selectedDate) return [];
    const dateKey = selectedDate.toISOString().split("T")[0];
    return availableSlots.filter((s) => s.start.startsWith(dateKey));
  }, [selectedDate, availableSlots]);

  // Auto-select first available date if none selected
  useEffect(() => {
    if (!selectedDate && availableSlots.length > 0) {
      const firstSlotDate = new Date(availableSlots[0].start);
      firstSlotDate.setHours(0, 0, 0, 0);
      setSelectedDate(firstSlotDate);
    }
  }, [availableSlots, selectedDate]);

  // Navigation: previous / next month
  const handlePrevMonth = () => {
    const prev = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1);
    const now = new Date();
    if (prev.getFullYear() < now.getFullYear() || (prev.getFullYear() === now.getFullYear() && prev.getMonth() < now.getMonth())) {
      return; // don't go to past months
    }
    setCurrentMonth(prev);
    setSelectedSlot(null);
    setPendingSlot(null);
  };

  const handleNextMonth = () => {
    const next = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1);
    setCurrentMonth(next);
    setSelectedSlot(null);
    setPendingSlot(null);
  };

  // Format time according to chosen timezone and 12/24 hour preference
  const formatSlotTime = (isoString) => {
    const d = new Date(isoString);
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        hour: "numeric",
        minute: "2-digit",
        hour12: !use24Hour
      }).format(d);
    } catch {
      return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", hour12: !use24Hour });
    }
  };

  // Format full date display
  const formatFullDate = (date) => {
    if (!date) return "";
    return new Intl.DateTimeFormat("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric"
    }).format(date);
  };

  // Timezone search filtered list
  const filteredTimezones = useMemo(() => {
    if (!tzSearch) return POPULAR_TIMEZONES;
    return POPULAR_TIMEZONES.filter((tz) =>
      tz.label.toLowerCase().includes(tzSearch.toLowerCase()) ||
      tz.value.toLowerCase().includes(tzSearch.toLowerCase())
    );
  }, [tzSearch]);

  // Booking submission handler
  const handleConfirmBooking = async (e) => {
    e.preventDefault();
    if (!selectedSlot) {
      toast.error("Please select a time slot first.");
      return;
    }
    if (!form.name.trim()) {
      toast.error("Please enter your name.");
      return;
    }
    if (!form.email.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email.trim())) {
      toast.error("Please enter a valid email address.");
      return;
    }

    setSubmitting(true);
    setSubmitError("");

    const guestEmails = form.guests
      .split(/[,;\s]+/)
      .map((g) => g.trim().toLowerCase())
      .filter((g) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g));

    const payload = {
      start: selectedSlot.start,
      contact: {
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        phone: form.phone.trim(),
        notes: form.notes.trim(),
        guests: guestEmails,
        answers: {
          smsOptIn: form.smsOptIn
        }
      },
      notes: form.notes.trim()
    };

    try {
      const res = await createPublicBooking(accountId, slug, payload);
      if (res?.success) {
        setConfirmedBooking({
          ...res,
          selectedSlot,
          form,
          guestEmails
        });
        setStep("success");
        toast.success("Appointment successfully scheduled!");
        return;
      }
    } catch (err) {
      console.warn("[PublicBooking] Backend createPublicBooking notice:", err?.message);
    }

    // Client-side fallback write directly to Firestore
    try {
      const now = new Date().toISOString();
      const apptTitle = `${calendarConfig.name || "Meeting"} with ${form.name.trim()}`;
      const apptData = {
        title: apptTitle,
        description: form.notes.trim(),
        location: calendarConfig.location || "Google Meet / Video Call",
        start_time: selectedSlot.start,
        end_time: selectedSlot.end,
        duration_minutes: calendarConfig.duration_minutes || 30,
        type: calendarConfig.appointment_type || "meeting",
        status: "scheduled",
        contact_name: form.name.trim(),
        contact_email: form.email.trim().toLowerCase(),
        contact_phone: form.phone.trim(),
        assigned_to: calendarConfig.host?.email || "",
        source: "public_booking",
        booking_calendar_id: calendarConfig.id || slug,
        sub_account_id: accountId,
        busy: true,
        guests: guestEmails,
        created_at: now,
        updated_at: now
      };

      const docRef = await addDoc(collection(db, "Appointment"), apptData);

      setConfirmedBooking({
        appointment_id: docRef.id,
        title: apptTitle,
        start: selectedSlot.start,
        end: selectedSlot.end,
        duration_minutes: calendarConfig.duration_minutes || 30,
        location: calendarConfig.location || "Google Meet / Video Call",
        host_name: calendarConfig.host?.name || calendarConfig.business?.name || "Team Host",
        selectedSlot,
        form,
        guestEmails
      });
      setStep("success");
      toast.success("Appointment successfully scheduled!");
    } catch (innerErr) {
      console.error("Failed to record booking:", innerErr);
      setSubmitError("We could not complete your booking. Please try again or pick a different time.");
      toast.error("Failed to schedule appointment.");
    } finally {
      setSubmitting(false);
    }
  };

  // Calendar sync URLs for confirmation step
  const getGoogleCalendarUrl = () => {
    if (!confirmedBooking) return "#";
    const startIso = new Date(confirmedBooking.start).toISOString().replace(/-|:|\.\d\d\d/g, "");
    const endIso = new Date(confirmedBooking.end).toISOString().replace(/-|:|\.\d\d\d/g, "");
    const title = encodeURIComponent(confirmedBooking.title || calendarConfig?.name || "Meeting");
    const details = encodeURIComponent(`Meeting scheduled with ${calendarConfig?.business?.name || "Nirantar CRM"}.\n\nLocation: ${confirmedBooking.location}\nNotes: ${form.notes || "None"}`);
    const location = encodeURIComponent(confirmedBooking.location || "Online");
    return `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${title}&dates=${startIso}/${endIso}&details=${details}&location=${location}`;
  };

  const getOutlookCalendarUrl = () => {
    if (!confirmedBooking) return "#";
    const start = encodeURIComponent(confirmedBooking.start);
    const end = encodeURIComponent(confirmedBooking.end);
    const title = encodeURIComponent(confirmedBooking.title || calendarConfig?.name || "Meeting");
    const body = encodeURIComponent(`Meeting with ${calendarConfig?.business?.name || "Nirantar CRM"}.\n\nLocation: ${confirmedBooking.location}`);
    const location = encodeURIComponent(confirmedBooking.location || "Online");
    return `https://outlook.live.com/calendar/0/deeplink/compose?path=/calendar/action/compose&rru=addevent&subject=${title}&startdt=${start}&enddt=${end}&body=${body}&location=${location}`;
  };

  const downloadIcsFile = () => {
    if (!confirmedBooking) return;
    const start = new Date(confirmedBooking.start).toISOString().replace(/-|:|\.\d\d\d/g, "");
    const end = new Date(confirmedBooking.end).toISOString().replace(/-|:|\.\d\d\d/g, "");
    const now = new Date().toISOString().replace(/-|:|\.\d\d\d/g, "");

    const icsContent = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Nirantar CRM//Calendar Booking//EN",
      "CALSCALE:GREGORIAN",
      "METHOD:REQUEST",
      "BEGIN:VEVENT",
      `UID:nirantar-${confirmedBooking.appointment_id || Date.now()}@nirantarcrm.com`,
      `DTSTAMP:${now}`,
      `DTSTART:${start}`,
      `DTEND:${end}`,
      `SUMMARY:${confirmedBooking.title || calendarConfig?.name || "Meeting"}`,
      `DESCRIPTION:Meeting scheduled with ${calendarConfig?.business?.name || "Nirantar CRM"}. Location: ${confirmedBooking.location}`,
      `LOCATION:${confirmedBooking.location || "Video Call"}`,
      "STATUS:CONFIRMED",
      "END:VEVENT",
      "END:VCALENDAR"
    ].join("\r\n");

    const blob = new Blob([icsContent], { type: "text/calendar;charset=utf-8" });
    const link = document.createElement("a");
    link.href = window.URL.createObjectURL(blob);
    link.setAttribute("download", `appointment-${confirmedBooking.appointment_id || "event"}.ics`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Loading view
  if (loadingConfig) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
        <div className="flex flex-col items-center gap-3 text-ink-3" role="status">
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
          <p className="text-[13px]">Loading calendar…</p>
        </div>
      </div>
    );
  }

  // Error view
  if (configError || !calendarConfig) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center p-4">
        <div className="panel max-w-md w-full px-8 py-12 text-center">
          <div className="mx-auto mb-3 grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2">
            <AlertCircle className="w-[18px] h-[18px] text-ink-3" aria-hidden="true" />
          </div>
          <h1 className="text-[15px] font-semibold text-ink">Booking Page Not Found</h1>
          <p className="mt-1 text-[13px] text-ink-3">
            {configError || "This booking link may be inactive or expired. Please contact the organizer for an updated link."}
          </p>
          <div className="pt-5">
            <Button asChild variant="outline" size="sm">
              <Link to="/">Go to Home</Link>
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const businessName = calendarConfig.business?.name || "Nirantar CRM";
  const hostName = calendarConfig.host?.name || businessName;
  const locationLabel = calendarConfig.location || (calendarConfig.appointment_type === "phone" ? "Phone Call" : "Google Meet / Video Call");

  return (
    <div className={`min-h-screen bg-canvas flex flex-col justify-between ${isEmbedded ? "p-0" : "px-4 py-8 sm:py-14"}`}>
      <main className="w-full max-w-[1040px] mx-auto my-auto">
        {/* Main Card Container */}
        <div className="panel overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[600px]">
          
          {/* =========================================================================
              LEFT COLUMN: HOST & EVENT DETAILS (GHL / Calendly Parity)
             ========================================================================= */}
          <div className="lg:col-span-4 p-6 sm:p-7 border-b lg:border-b-0 lg:border-r border-line flex flex-col justify-between">
            <div className="space-y-6">
              {/* Back button if in form step */}
              {step === "form" && (
                <button
                  type="button"
                  onClick={() => setStep("datetime")}
                  className="inline-flex items-center gap-1.5 rounded-md text-[12.5px] font-medium text-ink-3 hover:text-ink transition-colors -mt-1 group"
                >
                  <ArrowLeft className="w-4 h-4 group-hover:-translate-x-0.5 transition-transform" aria-hidden="true" />
                  <span>Back to Date & Time</span>
                </button>
              )}

              {/* Host & Business Header */}
              <div className="flex items-center gap-3.5">
                <div className="w-10 h-10 rounded-lg bg-surface-3 border border-line-2 flex items-center justify-center text-ink font-semibold text-[13px] overflow-hidden shrink-0">
                  {calendarConfig.business?.logo_url ? (
                    <img src={calendarConfig.business.logo_url} alt={businessName} className="w-full h-full object-cover" />
                  ) : (
                    <span>{businessName.slice(0, 2).toUpperCase()}</span>
                  )}
                </div>
                <div>
                  <p className="text-[12.5px] text-ink-3">
                    {businessName}
                  </p>
                  <p className="text-[13.5px] font-medium text-ink">{hostName}</p>
                </div>
              </div>

              {/* Meeting Title & Description */}
              <div className="space-y-2 pt-2">
                <h1 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">
                  {calendarConfig.name}
                </h1>
                <p className="text-[13.5px] text-ink-3 leading-relaxed whitespace-pre-line">
                  {calendarConfig.description}
                </p>
              </div>

              {/* Badges / Meeting Specs */}
              <div className="space-y-2.5 pt-2">
                <div className="flex items-center gap-2.5 text-[13px] text-ink-2">
                  <div className="w-7 h-7 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4" aria-hidden="true" />
                  </div>
                  <span className="tabular-nums">{calendarConfig.duration_minutes} minutes</span>
                </div>

                <div className="flex items-center gap-2.5 text-[13px] text-ink-2">
                  <div className="w-7 h-7 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center shrink-0">
                    {calendarConfig.appointment_type === "phone" ? (
                      <Phone className="w-4 h-4" aria-hidden="true" />
                    ) : calendarConfig.appointment_type === "in_person" ? (
                      <MapPin className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Video className="w-4 h-4" aria-hidden="true" />
                    )}
                  </div>
                  <span>{locationLabel}</span>
                </div>

                {/* Selected Slot Recap (shows when a slot is clicked) */}
                {selectedSlot && step !== "success" && (
                  <div className="mt-4 p-3.5 rounded-lg bg-surface-2 border border-line-2 text-ink space-y-1">
                    <div className="flex items-center gap-2 text-[13px] font-medium">
                      <CalendarIcon className="w-4 h-4 shrink-0 text-ink-3" aria-hidden="true" />
                      <span>{formatFullDate(new Date(selectedSlot.start))}</span>
                    </div>
                    <div className="flex items-center gap-2 text-[12.5px] text-ink-3 pl-6 tabular-nums">
                      <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{formatSlotTime(selectedSlot.start)} - {formatSlotTime(selectedSlot.end)} ({timezone.split("/").pop().replace(/_/g, " ")})</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Timezone Selector & Format Toggle in Footer of Sidebar */}
            <div className="pt-6 border-t border-line mt-6 space-y-3">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setShowTzPicker(!showTzPicker)}
                  aria-expanded={showTzPicker}
                  className="flex items-center justify-between w-full h-9 px-3 rounded-lg text-[12.5px] bg-surface-1 border border-line-2 hover:border-[#3e3e44] text-ink-2 transition-colors group"
                >
                  <div className="flex items-center gap-2 truncate">
                    <Globe className="w-3.5 h-3.5 text-ink-4 shrink-0" aria-hidden="true" />
                    <span className="truncate">Timezone: {timezone.replace(/_/g, " ")}</span>
                  </div>
                  <span className="text-[12px] text-ink-3 ml-1 group-hover:text-ink">Change</span>
                </button>

                {/* Timezone Search Dropdown */}
                {showTzPicker && (
                  <div className="absolute bottom-full left-0 mb-2 w-full max-h-64 bg-surface-2 text-ink-2 border border-line-2 rounded-lg p-1.5 z-50 overflow-y-auto space-y-0.5 text-[12.5px]">
                    <Input
                      aria-label="Search timezones"
                      placeholder="Search timezones…"
                      value={tzSearch}
                      onChange={(e) => setTzSearch(e.target.value)}
                      className="h-8 text-xs mb-1"
                      autoFocus
                    />
                    {filteredTimezones.map((tz) => (
                      <button
                        key={tz.value}
                        type="button"
                        onClick={() => {
                          setTimezone(tz.value);
                          setShowTzPicker(false);
                          setTzSearch("");
                        }}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg flex items-center justify-between transition-colors ${timezone === tz.value ? "bg-surface-4 text-ink" : "hover:bg-surface-3 hover:text-ink"}`}
                      >
                        <span className="truncate">{tz.label}</span>
                        {timezone === tz.value && <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* 12h / 24h Toggle */}
              <div className="flex items-center justify-between text-[12.5px] text-ink-3 px-0.5">
                <span>Time format</span>
                <div role="radiogroup" aria-label="Time format" className="flex items-center gap-0.5 bg-surface-1 p-0.5 rounded-lg border border-line h-7">
                  <button
                    type="button"
                    onClick={() => setUse24Hour(false)}
                    role="radio" aria-checked={!use24Hour}
                    className={`h-full px-2 rounded-md text-[12px] font-medium transition-colors ${!use24Hour ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink"}`}
                  >
                    12h
                  </button>
                  <button
                    type="button"
                    onClick={() => setUse24Hour(true)}
                    role="radio" aria-checked={use24Hour}
                    className={`h-full px-2 rounded-md text-[12px] font-medium transition-colors ${use24Hour ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink"}`}
                  >
                    24h
                  </button>
                </div>
              </div>
            </div>
          </div>

          {/* =========================================================================
              RIGHT COLUMN: STEP-BY-STEP INTERACTIVE WORKFLOW
             ========================================================================= */}
          <div className="lg:col-span-8 p-6 sm:p-7 flex flex-col justify-between">

            {/* ---------------- STEP 1: DATE & TIME SELECTION ---------------- */}
            {step === "datetime" && (
              <div className="space-y-6">
                <div>
                  <h2 className="text-[16px] font-semibold text-ink">Pick a Date & Time</h2>
                  <p className="text-[13px] text-ink-3 mt-0.5">
                    Days with open times are marked with a dot.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
                  {/* Calendar Month Grid (7 cols on md) */}
                  <div className="md:col-span-7 space-y-4">
                    {/* Month Header & Controls */}
                    <div className="flex items-center justify-between">
                      <h3 className="text-[14px] font-semibold text-ink" aria-live="polite">
                        {MONTHS[currentMonth.getMonth()]} {currentMonth.getFullYear()}
                      </h3>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={handlePrevMonth}
                          className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-surface-3 text-ink-3 hover:text-ink transition-colors"
                          aria-label="Previous month"
                        >
                          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={handleNextMonth}
                          className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-surface-3 text-ink-3 hover:text-ink transition-colors"
                          aria-label="Next month"
                        >
                          <ChevronRight className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {/* Weekday Labels */}
                    <div className="grid grid-cols-7 text-center text-[12px] font-medium text-ink-3 pb-1">
                      {DAYS_SHORT.map((day) => (
                        <div key={day} className="py-1">
                          {day}
                        </div>
                      ))}
                    </div>

                    {/* Days Grid */}
                    <div className="grid grid-cols-7 gap-1 text-center text-[13px]">
                      {calendarDays.map((item, idx) => {
                        if (!item.isCurrentMonth) {
                          return <div key={`empty-${idx}`} className="h-9 sm:h-10" />;
                        }

                        const isSelected = selectedDate && item.dateKey === selectedDate.toISOString().split("T")[0];
                        const isDisabled = item.isPast || !item.hasSlots;

                        return (
                          <button
                            key={item.dateKey}
                            type="button"
                            disabled={isDisabled}
                            onClick={() => {
                              setSelectedDate(item.date);
                              setSelectedSlot(null);
                              setPendingSlot(null);
                            }}
                            aria-pressed={Boolean(isSelected)}
                            aria-label={item.date.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }) + (isDisabled ? ", unavailable" : ", available")}
                            className={`h-10 rounded-lg flex flex-col items-center justify-center relative transition-colors tabular-nums ${
                              isSelected
                                ? "bg-primary text-white font-semibold"
                                : isDisabled
                                ? "text-ink-4/60 cursor-not-allowed"
                                : "text-ink font-medium bg-surface-2 hover:bg-surface-3"
                            } ${item.isToday && !isSelected ? "ring-1 ring-inset ring-line-2" : ""}`}
                          >
                            <span>{item.day}</span>
                            {/* Open slots dot indicator */}
                            {!isDisabled && (
                              <span
                                className={`w-1 h-1 rounded-full mt-0.5 ${
                                  isSelected ? "bg-white" : "bg-blue-400"
                                }`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {/* Calendar legend */}
                    <div className="flex items-center gap-4 text-[12px] text-ink-3 pt-3 border-t border-line">
                      <div className="flex items-center gap-1.5">
                        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-blue-400" />
                        <span>Available</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-ink-4" />
                        <span>Unavailable</span>
                      </div>
                    </div>
                  </div>

                  {/* Time Slots Column (5 cols on md) */}
                  <div className="md:col-span-5 flex flex-col space-y-3 pt-2 md:pt-0 md:border-l md:border-line md:pl-5">
                    <div className="flex items-center justify-between">
                      <h4 className="text-[13px] font-medium text-ink-2">
                        {selectedDate ? (
                          <span>{selectedDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}</span>
                        ) : (
                          <span>Select a date</span>
                        )}
                      </h4>
                      {selectedDateSlots.length > 0 && (
                        <span className="text-[12px] text-ink-3 tabular-nums">
                          {selectedDateSlots.length} times
                        </span>
                      )}
                    </div>

                    {loadingSlots ? (
                      <div className="flex flex-col items-center justify-center py-12 text-ink-3 space-y-2">
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span className="text-[12.5px]">Checking availability…</span>
                      </div>
                    ) : selectedDateSlots.length === 0 ? (
                      <div className="flex flex-col items-center justify-center py-10 text-center text-ink-3 px-3 rounded-lg border border-dashed border-line">
                        <CalendarIcon className="w-[18px] h-[18px] mb-2 text-ink-4" aria-hidden="true" />
                        <p className="text-[13px] font-medium text-ink">{selectedDate ? "No open times on this date" : "Pick a date first"}</p>
                        <p className="mt-1 text-[12.5px] leading-relaxed">
                          Choose a day with a dot to see its open times.
                        </p>
                      </div>
                    ) : (
                      <div className="space-y-2 max-h-[380px] overflow-y-auto pr-1">
                        {selectedDateSlots.map((slot, idx) => {
                          const isPending = pendingSlot?.start === slot.start;
                          const formattedTime = formatSlotTime(slot.start);

                          return (
                            <div key={idx} className="flex items-center gap-2 transition-colors">
                              <button
                                type="button"
                                onClick={() => setPendingSlot(slot)}
                                aria-pressed={isPending}
                                className={`flex-1 h-10 px-3 rounded-lg border text-[13px] font-medium tabular-nums transition-colors text-center ${
                                  isPending
                                    ? "bg-surface-4 border-line-2 text-ink"
                                    : "border-line-2 bg-surface-1 hover:border-[#3e3e44] hover:bg-surface-3 text-ink-2 hover:text-ink"
                                }`}
                              >
                                {formattedTime}
                              </button>

                              {/* Calendly style: clicking a slot shows the "Next" confirm button */}
                              {isPending && (
                                <Button
                                  type="button"
                                  size="sm"
                                  onClick={() => {
                                    setSelectedSlot(slot);
                                    setStep("form");
                                  }}
                                  className="h-10 px-4 shrink-0"
                                >
                                  <span>Next</span>
                                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                </Button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* ---------------- STEP 2: GUEST DETAILS FORM ---------------- */}
            {step === "form" && (
              <form onSubmit={handleConfirmBooking} className="space-y-5">
                <div>
                  <h2 className="text-[16px] font-semibold text-ink">Your Details</h2>
                  <p className="text-[13px] text-ink-3 mt-0.5">
                    We use these to confirm the booking and send you the invite.
                  </p>
                </div>

                {submitError && (
                  <div role="alert" className="p-3 rounded-lg bg-red-500/10 border border-red-500/25 text-red-300 text-[13px] flex items-center gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{submitError}</span>
                  </div>
                )}

                <div className="space-y-4">
                  {/* Full Name */}
                  <div className="space-y-1.5">
                    <Label htmlFor="book-name" className="text-[12.5px] font-medium text-ink-2">Name <span className="text-ink-4">(required)</span></Label>
                    <Input
                      id="book-name"
                      type="text"
                      required
                      placeholder="e.g. Sarah Jenkins"
                      name="name"
                      autoComplete="name"
                      value={form.name}
                      onChange={(e) => setForm({ ...form, name: e.target.value })}
                      className="h-10 text-[13.5px]"
                      autoFocus
                    />
                  </div>

                  {/* Email */}
                  <div className="space-y-1.5">
                    <Label htmlFor="book-email" className="text-[12.5px] font-medium text-ink-2">Email <span className="text-ink-4">(required)</span></Label>
                    <Input
                      id="book-email"
                      type="email"
                      required
                      placeholder="you@company.com"
                      name="email"
                      autoComplete="email"
                      spellCheck={false}
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      className="h-10 text-[13.5px]"
                    />
                    <p className="text-[12px] text-ink-3">
                      We'll send the calendar invitation and meeting link here.
                    </p>
                  </div>

                  {/* Phone */}
                  <div className="space-y-1.5">
                    <Label htmlFor="book-phone" className="text-[12.5px] font-medium text-ink-2">Phone</Label>
                    <Input
                      id="book-phone"
                      type="tel"
                      placeholder="+1 (555) 000-0000"
                      name="phone"
                      autoComplete="tel"
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      className="h-10 text-[13.5px]"
                    />
                  </div>

                  {/* Add Guests toggle */}
                  <div className="pt-1">
                    {!showGuests ? (
                      <button
                        type="button"
                        onClick={() => setShowGuests(true)}
                        className="inline-flex items-center gap-1.5 rounded-md text-[13px] font-medium text-blue-300 hover:text-blue-200 transition-colors"
                      >
                        <Users className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Add Guests</span>
                      </button>
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <Label htmlFor="book-guests" className="text-[12.5px] font-medium text-ink-2">Guest emails <span className="text-ink-4">(comma separated)</span></Label>
                          <button
                            type="button"
                            onClick={() => setShowGuests(false)}
                            className="rounded text-[12px] text-ink-3 hover:text-ink"
                          >
                            Remove
                          </button>
                        </div>
                        <Input
                          id="book-guests"
                          placeholder="colleague1@company.com, colleague2@company.com"
                          name="guests"
                          inputMode="email"
                          autoComplete="off"
                          spellCheck={false}
                          value={form.guests}
                          onChange={(e) => setForm({ ...form, guests: e.target.value })}
                          className="h-10 text-[13.5px]"
                        />
                      </div>
                    )}
                  </div>

                  {/* Notes / Questions */}
                  <div className="space-y-1.5">
                    <Label htmlFor="book-notes" className="text-[12.5px] font-medium text-ink-2">Anything we should know before the meeting?</Label>
                    <Textarea
                      id="book-notes"
                      rows={3}
                      placeholder="What goals or questions would you like to discuss?"
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      className="text-[13.5px] resize-none"
                    />
                  </div>

                  {/* SMS Reminder Opt-in */}
                  <div className="flex items-center gap-2 pt-1">
                    <Checkbox
                      id="smsOptIn"
                      checked={form.smsOptIn}
                      onCheckedChange={(v) => setForm({ ...form, smsOptIn: Boolean(v) })}
                    />
                    <Label htmlFor="smsOptIn" className="text-[13px] text-ink-3 font-normal cursor-pointer">
                      Send me confirmation & reminder notifications before the meeting.
                    </Label>
                  </div>
                </div>

                <div className="pt-4 flex items-center gap-3">
                  <Button
                    type="submit"
                    disabled={submitting}
                    className="flex-1 h-10"
                  >
                    {submitting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>Booking…</span>
                      </>
                    ) : (
                      <>
                        <span>Confirm Booking</span>
                      </>
                    )}
                  </Button>
                </div>
              </form>
            )}

            {/* ---------------- STEP 3: CONFIRMATION SUCCESS SCREEN ---------------- */}
            {step === "success" && confirmedBooking && (
              <div className="flex flex-col items-center justify-center text-center space-y-6 py-4">
                <div className="w-11 h-11 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 flex items-center justify-center">
                  <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
                </div>

                <div className="space-y-1.5 max-w-md">
                  <h2 className="text-[22px] leading-7 font-semibold tracking-[-0.02em] text-ink">
                    You're Booked
                  </h2>
                  <p className="text-[13.5px] text-ink-3 leading-relaxed">
                    A calendar invitation has been sent to{" "}
                    <span className="font-medium text-ink-2">{form.email}</span>.
                  </p>
                </div>

                {/* Event Summary Card */}
                <div className="w-full max-w-md bg-surface-2 border border-line rounded-xl p-5 text-left space-y-3.5">
                  <div className="border-b border-line pb-3">
                    <span className="text-[12px] text-ink-3">
                      Confirmed
                    </span>
                    <h3 className="text-[15px] font-semibold text-ink mt-0.5">
                      {calendarConfig.name}
                    </h3>
                    <p className="text-[12.5px] text-ink-3 mt-0.5">
                      With {hostName} · {businessName}
                    </p>
                  </div>

                  <div className="space-y-2 text-[13px]">
                    <div className="flex items-center gap-2.5 text-ink font-medium">
                      <CalendarIcon className="w-4 h-4 text-ink-4 shrink-0" aria-hidden="true" />
                      <span>{formatFullDate(new Date(confirmedBooking.start))}</span>
                    </div>

                    <div className="flex items-center gap-2.5 text-ink-2 tabular-nums">
                      <Clock className="w-4 h-4 text-ink-4 shrink-0" aria-hidden="true" />
                      <span>{formatSlotTime(confirmedBooking.start)} - {formatSlotTime(confirmedBooking.end)} ({timezone.split("/").pop().replace(/_/g, " ")})</span>
                    </div>

                    <div className="flex items-center gap-2.5 text-ink-3">
                      <Video className="w-4 h-4 text-ink-4 shrink-0" aria-hidden="true" />
                      <span>{locationLabel}</span>
                    </div>
                  </div>
                </div>

                {/* Add to Calendar Actions (GHL & Calendly standard) */}
                <div className="w-full max-w-md space-y-2 pt-2">
                  <span className="text-[12.5px] font-medium text-ink-3 block text-center">
                    Add to Your Calendar
                  </span>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <Button
                      asChild
                      variant="outline"
                      size="sm"
                      
                    >
                      <a href={getGoogleCalendarUrl()} target="_blank" rel="noopener noreferrer">
                        <CalendarPlus className="w-3.5 h-3.5 text-ink-3" aria-hidden="true" />
                        <span>Google</span>
                      </a>
                    </Button>

                    <Button
                      asChild
                      variant="outline"
                      size="sm"
                      
                    >
                      <a href={getOutlookCalendarUrl()} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="w-3.5 h-3.5 text-ink-3" aria-hidden="true" />
                        <span>Outlook</span>
                      </a>
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={downloadIcsFile}
                      
                    >
                      <Download className="w-3.5 h-3.5 text-ink-3" aria-hidden="true" />
                      <span>Apple / iCal</span>
                    </Button>
                  </div>
                </div>

                <div className="pt-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setStep("datetime");
                      setSelectedSlot(null);
                      setPendingSlot(null);
                      setConfirmedBooking(null);
                    }}
                    >
                    Book Another Time
                  </Button>
                </div>
              </div>
            )}

            {/* Sub-footer Security / Brand Badge */}
            {!isEmbedded && (
              <div className="pt-5 border-t border-line mt-6 text-[12px] text-ink-4">
                Scheduling by Nirantar
              </div>
            )}

          </div>
        </div>
      </main>
    </div>
  );
}
