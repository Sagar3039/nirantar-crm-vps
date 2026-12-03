import React, { useState, useEffect, useMemo, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Calendar as CalendarIcon,
  Plus,
  Clock,
  MapPin,
  Video,
  Phone,
  Trash2,
  Edit2,
  ChevronLeft,
  ChevronRight,
  User,
  Search,
  X,
  Copy,
  Sparkles,
  ExternalLink,
  Globe,
  Settings,
  SlidersHorizontal,
  MoreVertical,
  Filter,
  ArrowUpDown,
  Columns,
  CheckCircle2,
  Ban,
  Users
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import { Page, PageHeader, PageTabs, Segmented, Section, EmptyState, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { createBooking, getBookingAvailability, listCalendarConnections } from "@/lib/calendarSyncApi";
import { bookingErrorMessage } from "@/components/calendar/bookingApi";
// Calendly / Cal.com bookings are imported read-only (edits would not sync back and would be overwritten).
import { isReadOnlySource, upcomingAppointments, movedFields, canDragAppointment, dropTimes } from "@/components/calendar/calendarModel";

// Sources include outlook (calendar sync); all-day / owner / status display rules: components/calendar/appointmentDisplay.js.
const SOURCE_LABELS = APPOINTMENT_SOURCE_LABELS;

// ISO (UTC) -> value for <input type="datetime-local"> in the viewer's local time.
const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuCheckboxItem,
  DropdownMenuLabel
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateTimePicker } from "@/components/ui/date-time-picker";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  TooltipProvider
} from "@/components/ui/tooltip";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  updateDoc,
  addDoc,
  onSnapshot
} from "firebase/firestore";
import { db, auth } from "@/lib/firebase";
import { APPOINTMENT_SOURCE_LABELS, appointmentStart, appointmentTimeLabel, appointmentOwner } from "@/components/calendar/appointmentDisplay";
import { getContactsByIds } from "@/lib/contactsData";
import { totalLabel } from "@/lib/accountStatsModel";
import { useContactPicker } from "@/hooks/useContactPicker";
import { usesPgCalendars, calList, calAdd, calUpdate, calDelete, calGetPreferences, calSetPreferences, calWatchAppointments } from "@/lib/calendarsApi";

const contactHasText = (c, text) => {
  const q = text.toLowerCase();
  return (
    `${c.first_name || ""} ${c.last_name || ""}`.toLowerCase().includes(q) ||
    (c.email || "").toLowerCase().includes(q) ||
    (c.phone || "").includes(q) ||
    (c.company || "").toLowerCase().includes(q)
  );
};

// A sub-account on PostgreSQL (VITE_CALENDARS_BACKEND, src/lib/calendarsApiModel.js) reads and writes through the VPS
// API; the server writes the contact's "Scheduled" timeline entry itself, so the Activity write is skipped there.
const _getDocs = async (accountId, coll, filters) => {
  if (usesPgCalendars(accountId)) return calList(accountId, coll, filters || {});
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const _addDoc = async (accountId, coll, data) => {
  if (usesPgCalendars(accountId)) return coll === "Activity" ? null : calAdd(accountId, coll, data);
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};

const _updateDoc = async (accountId, coll, id, data) => {
  if (usesPgCalendars(accountId)) return calUpdate(accountId, coll, id, data);
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};

const _deleteDoc = async (accountId, coll, id) => {
  if (usesPgCalendars(accountId)) return calDelete(accountId, coll, id);
  await deleteDoc(doc(db, coll, id));
  return true;
};

const EVENT_TYPES = [
  { id: "meeting", label: "Video Meeting", icon: Video, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "call", label: "Phone Call", icon: Phone, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "in_person", label: "In-Person", icon: MapPin, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "demo", label: "Product Demo", icon: Sparkles, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "blocked", label: "Blocked Slot / Time Off", icon: Ban, color: "bg-surface-2 text-ink-3 border-line" },
  { id: "other", label: "General Event", icon: CalendarIcon, color: "bg-surface-3 text-ink-2 border-line-2" },
];

// GHL-style rendering: one-way calendar imports show grey; events marked "Free" upstream are dashed (they never block availability).
const eventColor = (ev, typeObj) =>
  ev?.sync_display === "muted"
    ? "bg-surface-2 text-ink-3 border-line"
    : cn(typeObj.color, ev?.busy === false && "border-dashed");

const STATUS_CONFIG = {
  scheduled: { label: "Scheduled", tone: "blue", color: "border-primary/30 bg-primary/10 text-blue-300" },
  // Written by the workflow "Update appointment status" step (functions/src/automation/runner.js).
  confirmed: { label: "Confirmed", tone: "green", color: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" },
  completed: { label: "Completed", tone: "green", color: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" },
  rescheduled: { label: "Rescheduled", tone: "amber", color: "border-amber-500/25 bg-amber-500/10 text-amber-300" },
  cancelled: { label: "Cancelled", tone: "red", color: "border-red-500/25 bg-red-500/10 text-red-300" },
  // GHL appointment statuses: Showed / No-show / Invalid (Completed stays for older appointments and workflows)
  showed: { label: "Showed", tone: "green", color: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" },
  no_show: { label: "No Show", tone: "neutral", color: "border-line-2 bg-surface-3 text-ink-2" },
  invalid: { label: "Invalid", tone: "neutral", color: "border-line-2 bg-surface-3 text-ink-3" },
  // Blocked time is its own kind of entry: shown, never offered as an appointment's status
  blocked: { label: "Blocked", tone: "neutral", color: "border-line-2 bg-surface-3 text-ink-3", pick: false },
};
const PICKABLE_STATUSES = Object.entries(STATUS_CONFIG).filter(([, v]) => v.pick !== false);

// Appointment list columns (Customize List). Title is always shown.
const LIST_COLUMNS = [
  { key: "contact", label: "Contact" },
  { key: "status", label: "Status" },
  { key: "time", label: "Time" },
  { key: "calendar", label: "Calendar" },
  { key: "owner", label: "Owner" },
];
const DEFAULT_COLUMNS = LIST_COLUMNS.map((c) => c.key);
const WEEK_START = { Sunday: 0, Monday: 1, Saturday: 6 };
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const bookingUrl = (accountId, cal) => `${typeof window !== "undefined" ? window.location.origin : ""}/book/${accountId}/${cal.slug || cal.id}`;

export default function AccountCalendars() {
  const { accountId } = useParams();
  const navigate = useNavigate();

  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);

  // GoHighLevel Tab Navigation: 'calendar_view' | 'appointment_list' | 'calendar_settings'
  const [ghlTab, setGhlTab] = useState("calendar_view");
  // Appointment List Filter Tabs: 'upcoming' | 'cancelled' | 'all'
  const [apptListFilter, setApptListFilter] = useState("upcoming");
  // Manage view right drawer state on calendar view (Screenshot 1)
  const [manageViewOpen, setManageViewOpen] = useState(false);
  const [viewByType, setViewByType] = useState("all"); // 'all' | 'appointments' | 'blocked'
  const [selectedCalendarFilter, setSelectedCalendarFilter] = useState("all");
  const [filterSearch, setFilterSearch] = useState("");
  const [calendarSearch, setCalendarSearch] = useState("");

  // View state: 'month' | 'week' | 'day'
  const [viewMode, setViewMode] = useState("month");
  const [currentDate, setCurrentDate] = useState(new Date());
  const [typeFilter, setTypeFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Modal & Details state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [apptModalTab, setApptModalTab] = useState("appointment"); // "appointment" | "blocked"
  const [contactSearch, setContactSearch] = useState("");

  // Calendar sync: Google is connected when the integrations panel reports an active Google connection.
  const [gcalConnected, setGcalConnected] = useState(false);
  const [syncToGoogle, setSyncToGoogle] = useState(true);

  // Form state
  const [form, setForm] = useState({
    id: null,
    title: "",
    description: "",
    contact_id: "",
    start_time: "",
    end_time: "",
    location: "",
    type: "meeting",
    status: "scheduled",
    assigned_to: ""
  });

  // Contacts of the appointment window: the whole list of a small sub-account, newest + search in a large one.
  const contactIds = useMemo(() => (form.contact_id ? [form.contact_id] : []), [form.contact_id]);
  const contactPicker = useContactPicker(accountId, { query: contactSearch, enabled: isModalOpen, selectedIds: contactIds, match: contactHasText, max: 100 });
  // The chosen contact stays in the list (the closed select shows its name) whatever is typed.
  const chosen = contactPicker.byId.get(form.contact_id);
  const contactChoices = chosen && !contactPicker.options.some((c) => c.id === chosen.id) ? [chosen, ...contactPicker.options] : contactPicker.options;

  const [customCalendars, setCustomCalendars] = useState([]);
  // Calendar preferences (Settings › Calendars › Preferences) + saved appointment views / columns.
  const [calPrefs, setCalPrefs] = useState({});

  // GHL Appointment List Sort & Column state
  const [apptSortBy, setApptSortBy] = useState("time_asc");

  const today = new Date();

  useEffect(() => {
    fetchData();
  }, [accountId]);

  // Appointments are live: a booking made on the public page, a contact's reschedule / cancel, a synced Google or
  // Outlook change and a teammate's edit show up without reloading (the page used to read them once).
  useEffect(() => {
    if (!accountId) return undefined;
    if (usesPgCalendars(accountId)) {
      return calWatchAppointments(accountId, setAppointments, (err) => {
        console.error("Appointments listener failed:", err);
        toast.error("Failed to load appointments");
      });
    }
    const unsubscribe = onSnapshot(
      query(collection(db, "Appointment"), where("sub_account_id", "==", accountId)),
      (snap) => setAppointments(snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
      (err) => {
        console.error("Appointments listener failed:", err);
        toast.error("Failed to load appointments");
      }
    );
    return unsubscribe;
  }, [accountId]);

  // The open appointment's details follow live changes too.
  useEffect(() => {
    setSelectedEvent((cur) => (cur ? appointments.find((a) => a.id === cur.id) || cur : cur));
  }, [appointments]);

  // "Write this appointment to your connected calendar" is offered when the signed-in user has one connected.
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    listCalendarConnections(accountId)
      .then((d) => alive && setGcalConnected((d?.connections || []).some((c) => c.status === "connected" && (c.provider === "google" || c.provider === "outlook"))))
      .catch(() => alive && setGcalConnected(false));
    return () => {
      alive = false;
    };
  }, [accountId]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [customCalsRes, prefSnap] = await Promise.all([
        _getDocs(accountId, "BookingCalendar", { sub_account_id: accountId }).catch(() => []),
        usesPgCalendars(accountId)
          ? calGetPreferences(accountId).then((p) => ({ exists: () => true, data: () => p || {} })).catch(() => null)
          : getDoc(doc(db, "CalendarPreferences", accountId)).catch(() => null)
      ]);
      setCustomCalendars(customCalsRes || []);
      setCalPrefs(prefSnap?.exists?.() ? prefSnap.data() : {});
    } catch (err) {
      console.error("Failed to load calendar data:", err);
      toast.error("Failed to load calendars");
    } finally {
      setLoading(false);
    }
  };

  // Real booking calendars (BookingCalendar docs) only.
  const allCalendarsList = useMemo(
    () =>
      customCalendars
        .map((c) => ({
          id: c.id,
          title: c.name || c.title || "Untitled calendar",
          slug: c.slug || c.id,
          duration: c.duration_minutes || 30,
          type: c.appointment_type,
          active: c.active !== false,
          form_fields: Array.isArray(c.form_fields) ? c.form_fields : [],
          raw: c,
        }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [customCalendars]
  );
  const calendarById = useMemo(() => Object.fromEntries(allCalendarsList.map((c) => [c.id, c])), [allCalendarsList]);
  const activeCalendars = allCalendarsList.filter((c) => c.active);

  // ---- saved appointment views + columns (persisted in CalendarPreferences/{accountId}) ----
  const savedViews = Array.isArray(calPrefs.appointment_views) ? calPrefs.appointment_views : [];
  const visibleColumns = Array.isArray(calPrefs.appointment_list_columns) ? calPrefs.appointment_list_columns : DEFAULT_COLUMNS;
  const showCol = (key) => visibleColumns.includes(key);
  const savePrefs = async (patch, okMsg) => {
    const prev = calPrefs;
    setCalPrefs({ ...calPrefs, ...patch });
    try {
      if (usesPgCalendars(accountId)) await calSetPreferences(accountId, patch);
      else await setDoc(doc(db, "CalendarPreferences", accountId), { ...patch, sub_account_id: accountId, updated_at: new Date().toISOString() }, { merge: true });
      if (okMsg) toast.success(okMsg);
    } catch (err) {
      console.error("Failed to save calendar preferences:", err);
      setCalPrefs(prev);
      toast.error("Could not save. Check that you have permission to edit calendars.");
    }
  };
  const saveCurrentView = async () => {
    const name = await promptText({ title: "Save View", label: "View name", placeholder: "e.g. Cancelled this week", confirmText: "Save View" });
    if (!name) return;
    const view = { id: `v${Date.now().toString(36)}`, name: name.slice(0, 60), filter: apptListFilter, type: viewByType, sort: apptSortBy, search: filterSearch, calendar: selectedCalendarFilter };
    await savePrefs({ appointment_views: [...savedViews.filter((v) => v.name !== view.name), view] }, `View "${view.name}" saved`);
  };
  const applyView = (v) => {
    setApptListFilter(v.filter || "upcoming");
    setViewByType(v.type || "all");
    setApptSortBy(v.sort || "time_asc");
    setFilterSearch(v.search || "");
    // Older saved views stored the calendar slug; the filter compares ids.
    const savedCal = v.calendar || "all";
    const match = savedCal === "all" ? null : allCalendarsList.find((c) => c.id === savedCal) || allCalendarsList.find((c) => c.slug === savedCal);
    setSelectedCalendarFilter(match ? match.id : "all");
  };
  const deleteView = async (v) => {
    if (!(await confirmAction({ title: `Delete the view "${v.name}"?`, description: "Only the saved filters are removed. No appointments are deleted.", confirmText: "Delete View", tone: "danger" }))) return;
    await savePrefs({ appointment_views: savedViews.filter((x) => x.id !== v.id) }, "View deleted");
  };
  const toggleColumn = (key, on) => {
    const next = on ? [...new Set([...visibleColumns, key])] : visibleColumns.filter((k) => k !== key);
    savePrefs({ appointment_list_columns: LIST_COLUMNS.map((c) => c.key).filter((k) => next.includes(k)) });
  };
  const weekStart = WEEK_START[calPrefs.in_app?.week_starts_on] ?? 0;

  const allEvents = useMemo(() => {
    // Synced Google / Cal.com / Calendly events are stored as appointments, so one list covers everything.
    return (appointments || []).filter((ev) => {
      // Manage view: View by type filter
      if (viewByType === "appointments" && (ev.type === "blocked" || ev.status === "blocked")) return false;
      if (viewByType === "blocked" && ev.type !== "blocked" && ev.status !== "blocked") return false;

      // Manage view: Selected calendar filter
      if (selectedCalendarFilter !== "all") {
        if (ev.booking_calendar_id !== selectedCalendarFilter) return false;
      }

      if (typeFilter !== "all" && ev.type !== typeFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const corpus = `${ev.title || ""} ${ev.contact_name || ""} ${ev.location || ""} ${ev.description || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, typeFilter, searchQuery, viewByType, selectedCalendarFilter]);

  // Quick Open New Event with prepopulated start time
  const handleOpenNewEvent = (targetDate = null) => {
    let startIso = "";
    let endIso = "";

    const dateToUse = targetDate || new Date();
    const start = new Date(dateToUse);
    if (!targetDate) {
      start.setHours(start.getHours() + 1, 0, 0, 0);
    }
    const end = new Date(start.getTime() + 30 * 60000);

    const formatForInput = (d) => {
      const pad = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    startIso = formatForInput(start);
    endIso = formatForInput(end);

    setForm({
      id: null,
      title: "",
      description: "",
      contact_id: "",
      start_time: startIso,
      end_time: endIso,
      location: "",
      type: "meeting",
      status: "scheduled",
      assigned_to: auth.currentUser?.email || "",
      // Default to a real booking calendar so new appointments go through createBooking.
      booking_calendar_id:
        (selectedCalendarFilter !== "all" && calendarById[selectedCalendarFilter]?.id) || activeCalendars[0]?.id || "",
      slot_start: ""
    });
    setContactSearch("");
    setApptModalTab(viewByType === "blocked" ? "blocked" : "appointment");
    setIsEditMode(false);
    setIsModalOpen(true);
  };

  // Open Edit Event
  const handleEditEvent = (event) => {
    setForm({
      id: event.id,
      title: event.title || "",
      description: event.description || "",
      contact_id: event.contact_id || "",
      start_time: toLocalInput(event.start_time),
      end_time: toLocalInput(event.end_time),
      location: event.location || "",
      type: event.type || "meeting",
      status: event.status || "scheduled",
      assigned_to: event.assigned_to || "",
      booking_calendar_id: event.booking_calendar_id || "",
      slot_start: ""
    });
    setContactSearch("");
    setApptModalTab(event.type === "blocked" || event.status === "blocked" ? "blocked" : "appointment");
    setSyncToGoogle(event.sync_to_google !== false);
    setIsEditMode(true);
    setIsDetailOpen(false);
    setIsModalOpen(true);
  };

  // New appointment on a booking calendar: book through the createBooking callable so the
  // server checks conflicts / availability, sends the confirmation and fires workflow triggers.
  const bookingMode = !isEditMode && Boolean(form.booking_calendar_id) && apptModalTab === "appointment";
  const bookingDate = (form.start_time || "").slice(0, 10);
  const [bookingSlots, setBookingSlots] = useState([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  useEffect(() => {
    if (!isModalOpen || !bookingMode || !/^\d{4}-\d{2}-\d{2}$/.test(bookingDate)) {
      setBookingSlots([]);
      return undefined;
    }
    let cancelled = false;
    const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const day = new Date(`${bookingDate}T00:00:00`);
    // The server works in the calendar's time zone, so ask for a day either side and keep the viewer's local day.
    const from = ymd(new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1));
    const to = ymd(new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1));
    setSlotsLoading(true);
    getBookingAvailability(accountId, form.booking_calendar_id, from, to)
      .then((res) => {
        if (cancelled) return;
        const list = (res?.slots || []).filter((sl) => toLocalInput(sl.start).slice(0, 10) === bookingDate);
        setBookingSlots(list);
        // Clicked a time on the grid: preselect that slot when it is open.
        setForm((f) => {
          if (f.slot_start) return f;
          const match = list.find((sl) => toLocalInput(sl.start) === f.start_time);
          return match ? { ...f, slot_start: match.start, end_time: toLocalInput(match.end) } : f;
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setBookingSlots([]);
        toast.error(bookingErrorMessage(err, "Could not load available times for this calendar."));
      })
      .finally(() => {
        if (!cancelled) setSlotsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isModalOpen, bookingMode, bookingDate, form.booking_calendar_id, accountId]);

  /** The chosen contact: one the picker knows, else read by id (an older contact of a large sub-account). */
  const chosenContact = async () => {
    if (!form.contact_id) return null;
    return contactPicker.byId.get(form.contact_id) || (await getContactsByIds(accountId, [form.contact_id])).get(form.contact_id) || null;
  };

  const handleCreateBooking = async () => {
    const contact = await chosenContact().catch(() => null);
    if (!contact) {
      toast.error("Pick the contact this appointment is for.");
      return;
    }
    if (!contact.email) {
      toast.error("This contact has no email address. Add one before booking them on a calendar.");
      return;
    }
    if (!form.slot_start) {
      toast.error("Pick an available time.");
      return;
    }
    setSaving(true);
    try {
      const name = `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email;
      const rawPhone = String(contact.phone || "").trim();
      const phone = /^[+()\d\s.-]{5,40}$/.test(rawPhone) ? rawPhone : "";
      await createBooking(accountId, form.booking_calendar_id, form.slot_start, { name, email: contact.email, phone }, form.description || "");
      toast.success("Appointment booked");
      setIsModalOpen(false);
      fetchData();
    } catch (err) {
      console.error("createBooking failed:", err);
      toast.error(bookingErrorMessage(err, "Could not book this appointment. Please try again."));
    } finally {
      setSaving(false);
    }
  };

  // Save Event (Create or Update)
  const handleSaveAppointment = async () => {
    if (apptModalTab === "blocked") {
      if (!form.start_time) {
        toast.error("Please enter a start time");
        return;
      }
      setSaving(true);
      try {
        const title = form.title.trim() || "Blocked Off Time";
        const startIso = new Date(form.start_time).toISOString();
        const endIso = form.end_time
          ? new Date(form.end_time).toISOString()
          : new Date(new Date(form.start_time).getTime() + 60 * 60000).toISOString();

        const payload = {
          title,
          description: form.description || "",
          type: "blocked",
          status: "blocked",
          busy: true,
          start_time: startIso,
          end_time: endIso,
          sub_account_id: accountId,
          booking_calendar_id: form.booking_calendar_id || null,
          calendar_title: calendarById[form.booking_calendar_id]?.title || "",
          calendar_slug: calendarById[form.booking_calendar_id]?.slug || "",
          updated_at: new Date().toISOString()
        };

        if (isEditMode && form.id) {
          await _updateDoc(accountId, "Appointment", form.id, payload);
          toast.success("Blocked time updated");
        } else {
          await _addDoc(accountId, "Appointment", {
            ...payload,
            created_at: new Date().toISOString()
          });
          toast.success("Time blocked successfully");
        }
        setIsModalOpen(false);
        // The appointments listener shows it; nothing to reload.
      } catch (err) {
        console.error("Failed to save blocked time:", err);
        toast.error("Failed to save blocked time");
      } finally {
        setSaving(false);
      }
      return;
    }
    if (bookingMode) return handleCreateBooking();
    if (!form.title.trim() || !form.start_time) {
      toast.error("Please enter a title and start time");
      return;
    }
    setSaving(true);
    try {
      const contact = await chosenContact();
      const contactName = contact
        ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() || contact.email
        : "";

      const eventPayload = {
        title: form.title.trim(),
        description: form.description || "",
        contact_id: form.contact_id || null,
        contact_name: contactName,
        start_time: new Date(form.start_time).toISOString(),
        end_time: form.end_time ? new Date(form.end_time).toISOString() : new Date(new Date(form.start_time).getTime() + 30 * 60000).toISOString(),
        location: form.location || "",
        type: form.type || "meeting",
        status: form.status || "scheduled",
        // New appointments default to their creator; an edit keeps the stored owner (it used to hand an unassigned
        // appointment to whoever edited it).
        assigned_to: form.assigned_to || (isEditMode ? "" : auth.currentUser?.email || ""),
        sub_account_id: accountId,
        sync_to_google: syncToGoogle,
        booking_calendar_id: form.booking_calendar_id || null,
        calendar_title: calendarById[form.booking_calendar_id]?.title || "",
        calendar_slug: calendarById[form.booking_calendar_id]?.slug || "",
        updated_at: new Date().toISOString()
      };
      // Owner = whose Google Calendar this appointment is written to (kept on edit).
      if (!isEditMode) eventPayload.owner_uid = auth.currentUser?.uid || null;

      if (isEditMode && form.id) {
        // Moved to another time: reminders start over for the new time (movedFields).
        const before = appointments.find((a) => a.id === form.id);
        await _updateDoc(accountId, "Appointment", form.id, { ...eventPayload, ...movedFields(before, eventPayload.start_time) });
        toast.success("Appointment updated successfully");
      } else {
        await _addDoc(accountId, "Appointment", {
          ...eventPayload,
          created_at: new Date().toISOString()
        });

        // Add corresponding activity record
        if (form.contact_id) {
          await _addDoc(accountId, "Activity", {
            type: form.type === "call" ? "call" : "meeting",
            title: `Scheduled: ${form.title.trim()}`,
            description: `${form.description || "Appointment"} on ${new Date(form.start_time).toLocaleString()}`,
            contact_id: form.contact_id,
            contact_name: contactName,
            sub_account_id: accountId,
            status: "scheduled",
            created_date: new Date().toISOString()
          });
        }
        toast.success("Appointment scheduled successfully!");
      }

      setIsModalOpen(false);
      fetchData();
    } catch (err) {
      console.error(err);
      toast.error("Failed to save appointment");
    } finally {
      setSaving(false);
    }
  };

  // Delete Appointment
  const handleDeleteAppointment = async (id) => {
    if (!(await confirmAction({ title: "Delete this appointment?", description: "The appointment is permanently removed from the calendar.", confirmText: "Delete Appointment" }))) return;
    try {
      await _deleteDoc(accountId, "Appointment", id);
      toast.success("Appointment deleted");
      setIsDetailOpen(false);
      fetchData();
    } catch (err) {
      toast.error("Failed to delete appointment");
    }
  };

  // Drag to reschedule (week / day grids: to that hour; month grid: same time on that day). Same write as the edit
  // dialog, so the "rescheduled" workflow trigger fires and reminders start over for the new time.
  const [dragId, setDragId] = useState(null);
  const moveAppointment = async (apptId, day, hour) => {
    setDragId(null);
    const appt = appointments.find((a) => a.id === apptId);
    if (!canDragAppointment(appt)) return;
    const next = dropTimes(appt, day, hour);
    if (!next) return;
    const patch = { ...next, ...movedFields(appt, next.start_time), updated_at: new Date().toISOString() };
    setAppointments((prev) => prev.map((a) => (a.id === apptId ? { ...a, ...patch } : a)));
    try {
      await _updateDoc(accountId, "Appointment", apptId, patch);
      toast.success(`Moved to ${new Date(next.start_time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`);
    } catch (err) {
      console.error("Failed to move appointment:", err);
      setAppointments((prev) => prev.map((a) => (a.id === apptId ? appt : a)));
      toast.error("Could not move the appointment. Check that you have permission to edit calendars.");
    }
  };
  // Props for a calendar cell that accepts a dragged appointment.
  const dropProps = (day, hour) => ({
    onDragOver: (e) => {
      if (!dragId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDrop: (e) => {
      e.preventDefault();
      const id = e.dataTransfer.getData("text/x-appointment-id") || dragId;
      if (id) moveAppointment(id, day, hour);
    },
  });
  // Props for an appointment chip that can be dragged.
  const dragProps = (ev) =>
    canDragAppointment(ev)
      ? {
          draggable: true,
          onDragStart: (e) => {
            e.dataTransfer.setData("text/x-appointment-id", ev.id);
            e.dataTransfer.effectAllowed = "move";
            setDragId(ev.id);
          },
          onDragEnd: () => setDragId(null),
          title: "Drag to another time to reschedule",
        }
      : {};

  // Update Status
  const handleUpdateStatus = async (id, newStatus) => {
    try {
      await _updateDoc(accountId, "Appointment", id, { status: newStatus, updated_at: new Date().toISOString() });
      setAppointments((prev) =>
        prev.map((a) => (a.id === id ? { ...a, status: newStatus } : a))
      );
      if (selectedEvent?.id === id) {
        setSelectedEvent((prev) => ({ ...prev, status: newStatus }));
      }
      toast.success(`Marked as ${STATUS_CONFIG[newStatus]?.label || newStatus}`);
    } catch (err) {
      toast.error("Failed to update status");
    }
  };

  // Month navigation helpers
  const year = currentDate.getFullYear();
  const month = currentDate.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDayOfWeek = (new Date(year, month, 1).getDay() - weekStart + 7) % 7; // offset from the configured week start
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  // Week View helpers (7 days of current week)
  const currentWeekDays = useMemo(() => {
    const curr = new Date(currentDate);
    const first = curr.getDate() - ((curr.getDay() - weekStart + 7) % 7); // week starts on the configured day
    const week = [];
    for (let i = 0; i < 7; i++) {
      week.push(new Date(curr.getFullYear(), curr.getMonth(), first + i));
    }
    return week;
  }, [currentDate, weekStart]);

  // Week / day time grid covers the full day; it opens scrolled to working hours.
  const HOURS = Array.from({ length: 24 }, (_, i) => i);
  const WORKDAY_START_HOUR = 8;
  const timeGridRef = useRef(null);
  useEffect(() => {
    if (ghlTab !== "calendar_view" || (viewMode !== "week" && viewMode !== "day")) return;
    const el = timeGridRef.current;
    const row = el?.querySelector(`[data-hour="${WORKDAY_START_HOUR}"]`);
    if (!el || !row) return;
    const header = el.querySelector("[data-grid-header]");
    el.scrollTop = Math.max(0, row.offsetTop - (header?.offsetHeight || 0));
  }, [viewMode, ghlTab, loading]);

  // Upcoming sorted events (cancelled ones were counted as "N scheduled")
  const upcomingEvents = useMemo(() => upcomingAppointments(allEvents), [allEvents]);

  // Filtered appointments for Appointment List View (Screenshot 2)
  const filteredAppts = useMemo(() => {
    const now = new Date();
    let list = (appointments || [])
      .filter((a) => {
        if (apptListFilter === "upcoming") {
          return a.status !== "cancelled" && new Date(a.start_time || a.created_at) >= now;
        }
        if (apptListFilter === "cancelled") {
          return a.status === "cancelled";
        }
        return true; // 'all'
      })
      .filter((a) => selectedCalendarFilter === "all" || a.booking_calendar_id === selectedCalendarFilter)
      .filter((a) => {
        if (viewByType === "appointments") return a.type !== "blocked" && a.status !== "blocked";
        if (viewByType === "blocked") return a.type === "blocked" || a.status === "blocked";
        return true;
      })
      .filter((a) => {
        if (!filterSearch.trim()) return true;
        const q = filterSearch.toLowerCase();
        return (
          (a.title || "").toLowerCase().includes(q) ||
          (a.contact_name || "").toLowerCase().includes(q) ||
          (a.contact_email || "").toLowerCase().includes(q) ||
          (a.calendar_slug || "").toLowerCase().includes(q)
        );
      });

    if (apptSortBy === "time_asc") {
      list.sort((a, b) => new Date(a.start_time || 0) - new Date(b.start_time || 0));
    } else if (apptSortBy === "time_desc") {
      list.sort((a, b) => new Date(b.start_time || 0) - new Date(a.start_time || 0));
    } else if (apptSortBy === "title") {
      list.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
    }

    return list;
  }, [appointments, apptListFilter, filterSearch, apptSortBy, selectedCalendarFilter, viewByType]);

  // Month grid: whole weeks, leading/trailing days from the neighbouring months shown dimmed.
  const monthCells = (() => {
    const total = Math.ceil((firstDayOfWeek + daysInMonth) / 7) * 7;
    return Array.from({ length: total }, (_, i) => new Date(year, month, 1 - firstDayOfWeek + i));
  })();
  const sameDay = (a, b) =>
    a.getDate() === b.getDate() && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  const eventsOn = (dateObj) => allEvents.filter((ev) => { const d = appointmentStart(ev); return Boolean(d) && sameDay(d, dateObj); });
  const openEvent = (ev) => {
    setSelectedEvent(ev);
    setIsDetailOpen(true);
  };
  const keyActivate = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.currentTarget.click();
    }
  };
  const fmtTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  // All-day events (Google / Outlook) have no meaningful clock time: "All day", not "5:30 AM".
  const whenLabel = (ev) => (ev.all_day ? "All day" : fmtTime(ev.start_time));
  const calendarSettingsPath = `/account/${accountId}/settings-account?tab=calendars`;
  const goPrev = () => {
    if (viewMode === "week") setCurrentDate(new Date(currentDate.getTime() - 7 * 86400000));
    else if (viewMode === "day") setCurrentDate(new Date(currentDate.getTime() - 86400000));
    else setCurrentDate(new Date(year, month - 1, 1));
  };
  const goNext = () => {
    if (viewMode === "week") setCurrentDate(new Date(currentDate.getTime() + 7 * 86400000));
    else if (viewMode === "day") setCurrentDate(new Date(currentDate.getTime() + 86400000));
    else setCurrentDate(new Date(year, month + 1, 1));
  };
  const periodLabel =
    viewMode === "day"
      ? currentDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })
      : currentDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const hourLabel = (hour) => `${hour % 12 || 12} ${hour >= 12 ? "PM" : "AM"}`;
  const SORT_LABELS = { time_asc: "Soonest first", time_desc: "Latest first", title: "Title A–Z" };
  const TYPE_LABELS = { all: "All types", appointments: "Appointments", blocked: "Blocked time" };

  // Compact event chip used by month and week grids.
  const renderChip = (ev) => {
    const muted = ev?.sync_display === "muted";
    return (
      <button
        key={ev.id}
        type="button"
        {...dragProps(ev)}
        onClick={(e) => {
          e.stopPropagation();
          openEvent(ev);
        }}
        className={cn(
          "flex w-full items-center gap-1.5 rounded-md border px-1.5 py-[3px] text-left text-[11.5px] leading-4 transition-colors",
          muted ? "border-line bg-surface-2 text-ink-3 hover:bg-surface-3" : "border-line-2 bg-surface-3 text-ink-2 hover:bg-surface-4 hover:text-ink",
          ev?.busy === false && "border-dashed",
          dragId === ev.id && "opacity-50"
        )}
      >
        <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", muted ? "bg-ink-4" : ev.status === "cancelled" ? "bg-red-400" : "bg-blue-400")} />
        {ev.start_time && <span className="shrink-0 tabular-nums text-ink-3">{whenLabel(ev)}</span>}
        <span className="truncate">{ev.title}</span>
      </button>
    );
  };

  return (
    <TooltipProvider delayDuration={150}>
      <Page>
        <PageHeader
          title="Calendars"
          description="See your schedule, manage appointments and share booking pages."
        >
          <PageTabs
            items={[
              { key: "calendar_view", label: "Calendar View" },
              { key: "appointment_list", label: "Appointment List", count: appointments.length || null },
              { key: "calendar_settings", label: "Calendar Settings", to: calendarSettingsPath },
            ]}
            value={ghlTab}
            onChange={setGhlTab}
          />
        </PageHeader>

        {/* ================= TAB 1: CALENDAR VIEW ================= */}
        {ghlTab === "calendar_view" && (
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
            <section className="panel min-w-0 overflow-hidden">
              <Toolbar className="border-b border-line px-4 py-3">
                <Button variant="outline" size="sm" onClick={() => setCurrentDate(new Date())}>
                  Today
                </Button>
                <div className="flex items-center">
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Previous period" onClick={goPrev}>
                    <ChevronLeft aria-hidden="true" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Next period" onClick={goNext}>
                    <ChevronRight aria-hidden="true" />
                  </Button>
                </div>
                <h2 className="min-w-[132px] text-[15px] font-semibold tracking-[-0.01em] text-ink" aria-live="polite">
                  {periodLabel}
                </h2>

                <div className="ml-auto flex flex-wrap items-center gap-2">
                  <Segmented
                    items={[
                      { key: "month", label: "Month" },
                      { key: "week", label: "Week" },
                      { key: "day", label: "Day" },
                    ]}
                    value={viewMode}
                    onChange={setViewMode}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    aria-pressed={manageViewOpen}
                    onClick={() => setManageViewOpen(!manageViewOpen)}
                    title="Filter view"
                    className={cn("px-2.5 2xl:px-3", manageViewOpen && "bg-surface-3 border-line-3")}
                  >
                    <SlidersHorizontal aria-hidden="true" className="!size-3.5" />
                    <span className="hidden 2xl:inline">Filter View</span>
                    <span className="sr-only 2xl:hidden">Filter View</span>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button aria-label="More calendar actions" variant="outline" size="icon" className="h-8 w-8">
                        <MoreVertical aria-hidden="true" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64">
                      <DropdownMenuLabel className="text-[12px] font-medium text-ink-3">Booking pages</DropdownMenuLabel>
                      {activeCalendars.length === 0 ? (
                        <DropdownMenuItem onClick={() => navigate(calendarSettingsPath)}>
                          <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                          Create a Booking Calendar
                        </DropdownMenuItem>
                      ) : (
                        activeCalendars.slice(0, 8).map((cal) => (
                          <DropdownMenuItem key={cal.id} onClick={() => window.open(bookingUrl(accountId, cal), "_blank", "noopener")}>
                            <ExternalLink aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                            <span className="truncate">Open {cal.title}</span>
                          </DropdownMenuItem>
                        ))
                      )}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => navigate(calendarSettingsPath)}>
                        <Settings aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                        Calendar Settings
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button size="sm" onClick={() => handleOpenNewEvent()}>
                    <Plus aria-hidden="true" />
                    New Appointment
                  </Button>
                </div>
              </Toolbar>

              {/* MONTH VIEW: one hairline grid */}
              {viewMode === "month" && (
                <div className="overflow-x-auto">
                  <div className="min-w-[680px]">
                    <div className="grid grid-cols-7 border-b border-line">
                      {[...DAY_NAMES.slice(weekStart), ...DAY_NAMES.slice(0, weekStart)].map((d) => (
                        <div key={d} className="px-2.5 py-2 text-[12px] font-medium text-ink-3">
                          {d}
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-7">
                      {monthCells.map((dateObj, idx) => {
                        const inMonth = dateObj.getMonth() === month;
                        const isToday = sameDay(dateObj, today);
                        const dayEvents = eventsOn(dateObj);
                        const lastRow = idx >= monthCells.length - 7;
                        return (
                          <div
                            key={dateObj.toISOString()}
                            role="button"
                            tabIndex={0}
                            aria-label={`Add appointment on ${dateObj.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}`}
                            onKeyDown={keyActivate}
                            onClick={() => handleOpenNewEvent(new Date(dateObj))}
                            {...dropProps(dateObj)}
                            className={cn(
                              "group flex min-h-[112px] cursor-pointer flex-col gap-1 p-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60",
                              (idx + 1) % 7 !== 0 && "border-r border-line",
                              !lastRow && "border-b border-line",
                              inMonth ? "hover:bg-surface-2" : "bg-canvas/50 hover:bg-surface-2"
                            )}
                          >
                            <div className="flex items-center justify-between">
                              <span
                                className={cn(
                                  "grid h-6 min-w-6 place-items-center rounded-full px-1 text-[12px] tabular-nums",
                                  isToday
                                    ? "bg-primary font-semibold text-white"
                                    : inMonth
                                    ? "text-ink-3 group-hover:text-ink-2"
                                    : "text-ink-4/70"
                                )}
                              >
                                {dateObj.getDate() === 1 && !isToday
                                  ? dateObj.toLocaleDateString("en-US", { month: "short", day: "numeric" })
                                  : dateObj.getDate()}
                              </span>
                              <Plus aria-hidden="true" className="h-3.5 w-3.5 text-ink-4 opacity-0 transition-opacity group-hover:opacity-100" />
                            </div>
                            <div className={cn("flex flex-col gap-0.5", !inMonth && "opacity-60")}>
                              {dayEvents.slice(0, 3).map((ev) => (
                                renderChip(ev)
                              ))}
                              {dayEvents.length > 3 && (
                                <span className="px-1.5 text-[11px] text-ink-3">{dayEvents.length - 3} more</span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* WEEK VIEW: hourly hairline grid */}
              {viewMode === "week" && (
                <div ref={timeGridRef} className="max-h-[680px] overflow-auto">
                  <div className="relative min-w-[760px]">
                    <div data-grid-header className="sticky top-0 z-10 grid grid-cols-[64px_repeat(7,minmax(0,1fr))] border-b border-line bg-surface-1">
                      <div />
                      {currentWeekDays.map((dateObj) => {
                        const isCurrent = sameDay(dateObj, today);
                        return (
                          <div key={dateObj.toISOString()} className="flex items-center gap-1.5 border-l border-line px-2.5 py-2">
                            <span className="text-[12px] font-medium text-ink-3">
                              {dateObj.toLocaleDateString("en-US", { weekday: "short" })}
                            </span>
                            <span
                              className={cn(
                                "grid h-6 min-w-6 place-items-center rounded-full px-1 text-[12px] tabular-nums",
                                isCurrent ? "bg-primary font-semibold text-white" : "text-ink-2"
                              )}
                            >
                              {dateObj.getDate()}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    {HOURS.map((hour, rowIdx) => (
                      <div
                        key={hour}
                        data-hour={hour}
                        className={cn(
                          "grid grid-cols-[64px_repeat(7,minmax(0,1fr))]",
                          rowIdx < HOURS.length - 1 && "border-b border-line"
                        )}
                      >
                        <span className="px-2 pt-1.5 text-right text-[11.5px] tabular-nums text-ink-4">{hourLabel(hour)}</span>
                        {currentWeekDays.map((dateObj) => {
                          const cellEvents = allEvents.filter((ev) => {
                            const d = appointmentStart(ev);
                            return Boolean(d) && sameDay(d, dateObj) && d.getHours() === hour;
                          });
                          return (
                            <div
                              key={dateObj.toISOString()}
                              role="button"
                              tabIndex={0}
                              aria-label={`Add appointment ${dateObj.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} at ${hourLabel(hour)}`}
                              onKeyDown={keyActivate}
                              onClick={() => {
                                const target = new Date(dateObj);
                                target.setHours(hour, 0, 0, 0);
                                handleOpenNewEvent(target);
                              }}
                              {...dropProps(dateObj, hour)}
                              className="flex min-h-[52px] cursor-pointer flex-col gap-0.5 border-l border-line p-1 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60"
                            >
                              {cellEvents.map((ev) => (
                                renderChip(ev)
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* DAY VIEW: agenda rows */}
              {viewMode === "day" && (
                <div ref={timeGridRef} className="max-h-[680px] overflow-y-auto">
                <ul className="relative divide-y divide-line">
                  {HOURS.map((hour) => {
                    const hourEvents = allEvents.filter((ev) => {
                      const d = appointmentStart(ev);
                      return Boolean(d) && sameDay(d, currentDate) && d.getHours() === hour;
                    });
                    return (
                      <li key={hour} data-hour={hour} className="flex items-start gap-4 px-4 py-2" {...dropProps(currentDate, hour)}>
                        <span className="w-14 shrink-0 pt-1.5 text-right text-[12px] tabular-nums text-ink-4">{hourLabel(hour)}</span>
                        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                          {hourEvents.length === 0 ? (
                            <button
                              type="button"
                              onClick={() => {
                                const target = new Date(currentDate);
                                target.setHours(hour, 0, 0, 0);
                                handleOpenNewEvent(target);
                              }}
                              className="group flex h-8 items-center gap-1.5 rounded-md px-2 text-left text-[12.5px] text-ink-4 transition-colors hover:bg-surface-2 hover:text-ink-2"
                            >
                              <Plus aria-hidden="true" className="h-3.5 w-3.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                              <span className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                                Add at {hourLabel(hour)}
                              </span>
                            </button>
                          ) : (
                            hourEvents.map((ev) => {
                              const statusObj = STATUS_CONFIG[ev.status];
                              return (
                                <button
                                  type="button"
                                  key={ev.id}
                                  {...dragProps(ev)}
                                  onClick={() => openEvent(ev)}
                                  className={cn(
                                    "flex items-center justify-between gap-4 rounded-lg border border-line-2 bg-surface-2 px-3 py-2.5 text-left transition-colors hover:bg-surface-3",
                                    ev?.busy === false && "border-dashed",
                                    dragId === ev.id && "opacity-50"
                                  )}
                                >
                                  <div className="min-w-0">
                                    <p className="truncate text-[13.5px] font-medium text-ink">
                                      {ev.title}
                                      {SOURCE_LABELS[ev.source] && (
                                        <span className="ml-2 text-[11.5px] font-normal text-ink-3">via {SOURCE_LABELS[ev.source]}</span>
                                      )}
                                    </p>
                                    <p className="mt-0.5 text-[12px] tabular-nums text-ink-3">
                                      {whenLabel(ev)}
                                      {ev.end_time && !ev.all_day ? ` – ${fmtTime(ev.end_time)}` : ""}
                                      {ev.contact_name ? ` · ${ev.contact_name}` : ""}
                                    </p>
                                  </div>
                                  {statusObj && <StatusPill tone={statusObj.tone}>{statusObj.label}</StatusPill>}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                </div>
              )}
            </section>

            {/* Right rail */}
            <aside className="flex min-w-0 flex-col gap-6">
              {manageViewOpen && (
                <Section
                  title="Filter View"
                  actions={
                    <Button variant="ghost" size="icon" className="h-7 w-7" aria-label="Close filters" onClick={() => setManageViewOpen(false)}>
                      <X aria-hidden="true" />
                    </Button>
                  }
                  bodyClassName="flex flex-col gap-4"
                >
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[12px] font-medium text-ink-3">Show</span>
                    <Segmented
                      className="w-full [&>button]:flex-1"
                      items={[
                        { key: "all", label: "All" },
                        { key: "appointments", label: "Appointments" },
                        { key: "blocked", label: "Blocked" },
                      ]}
                      value={viewByType}
                      onChange={setViewByType}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="cal-filter-search" className="text-[12px] font-medium text-ink-3">Calendars</label>
                    <div className="relative">
                      <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                      <Input
                        id="cal-filter-search"
                        autoComplete="off"
                        placeholder="Search calendars…"
                        value={calendarSearch}
                        onChange={(e) => setCalendarSearch(e.target.value)}
                        className="h-8 pl-8 text-[13px]"
                      />
                    </div>
                    <div className="-mx-1 flex flex-col">
                      {[{ id: "all", slug: "all", title: "All Calendars" }, ...allCalendarsList.filter((c) => !calendarSearch || c.title.toLowerCase().includes(calendarSearch.toLowerCase()))].map((cal) => {
                        // Appointments carry booking_calendar_id, so filter by calendar id (not slug).
                        const active = selectedCalendarFilter === cal.id;
                        return (
                          <button
                            key={cal.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setSelectedCalendarFilter(cal.id === "all" ? "all" : active ? "all" : cal.id)}
                            className={cn(
                              "flex h-9 items-center justify-between gap-2 rounded-md px-2 text-left text-[13px] transition-colors",
                              active ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                            )}
                          >
                            <span className="truncate">{cal.title}</span>
                            {active ? (
                              <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-400" />
                            ) : cal.id !== "all" ? (
                              <span className="shrink-0 truncate font-mono text-[11px] text-ink-4">/{cal.slug}</span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </Section>
              )}

              <Section
                title="Upcoming"
                description={upcomingEvents.length ? `${upcomingEvents.length} scheduled` : undefined}
                flush
              >
                {upcomingEvents.length === 0 ? (
                  <EmptyState
                    compact
                    icon={CalendarIcon}
                    title="No upcoming appointments"
                    body="Click a day on the calendar or use New Appointment to book one."
                  />
                ) : (
                  <ul className="max-h-[360px] overflow-y-auto border-t border-line">
                    {upcomingEvents.map((ev) => {
                      const statusObj = STATUS_CONFIG[ev.status];
                      return (
                        <li key={ev.id} className="border-b border-line last:border-b-0">
                          <button
                            type="button"
                            onClick={() => openEvent(ev)}
                            className="flex w-full items-start justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-[13px] font-medium text-ink">{ev.title}</p>
                              <p className="mt-0.5 truncate text-[12px] tabular-nums text-ink-3">
                                {appointmentStart(ev)?.toLocaleString([], ev.all_day ? { weekday: "short", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                                {ev.contact_name ? ` · ${ev.contact_name}` : ""}
                              </p>
                            </div>
                            {statusObj && ev.status !== "scheduled" && (
                              <StatusPill tone={statusObj.tone} className="shrink-0">{statusObj.label}</StatusPill>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Section>

              <Section
                title="Booking Pages"
                actions={
                  <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => navigate(calendarSettingsPath)}>
                    Manage
                  </Button>
                }
                flush
              >
                {allCalendarsList.length === 0 ? (
                  <EmptyState
                    compact
                    icon={CalendarIcon}
                    title="No booking calendars yet"
                    body="Create a calendar to get a booking link contacts can use."
                    action={
                      <Button size="sm" variant="outline" onClick={() => navigate(calendarSettingsPath)}>
                        <Plus aria-hidden="true" />
                        New Calendar
                      </Button>
                    }
                  />
                ) : (
                  <ul className="border-t border-line">
                    {allCalendarsList.map((cal) => {
                      const publicUrl = bookingUrl(accountId, cal);
                      return (
                        <li key={cal.id} className="group flex items-center gap-2 border-b border-line px-5 py-2.5 last:border-b-0">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-[13px] font-medium text-ink">
                              {cal.title}
                              {!cal.active && <span className="ml-1.5 text-[11.5px] font-normal text-ink-4">Inactive</span>}
                            </p>
                            <p className="mt-0.5 truncate text-[12px] text-ink-3">
                              {cal.duration} min · <span className="font-mono text-[11px] text-ink-4">/{cal.slug}</span>
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-ink-3"
                              aria-label={`Schedule ${cal.title}`}
                              title="Schedule in the CRM"
                              onClick={() => {
                                const start = new Date();
                                start.setHours(start.getHours() + 1, 0, 0, 0);
                                const end = new Date(start.getTime() + cal.duration * 60000);
                                setForm({
                                  id: null,
                                  title: cal.title,
                                  description: cal.raw.description || "",
                                  contact_id: "",
                                  start_time: toLocalInput(start.toISOString()),
                                  end_time: toLocalInput(end.toISOString()),
                                  location: cal.raw.location || "",
                                  type: cal.type === "phone" ? "call" : cal.type === "in_person" ? "in_person" : "meeting",
                                  status: "scheduled",
                                  assigned_to: auth.currentUser?.email || "",
                                  booking_calendar_id: cal.id
                                });
                                setIsEditMode(false);
                                setIsModalOpen(true);
                              }}
                            >
                              <Plus aria-hidden="true" className="!size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-ink-3"
                              aria-label={`Copy booking link for ${cal.title}`}
                              title="Copy booking link"
                              disabled={!cal.active}
                              onClick={() => {
                                navigator.clipboard.writeText(publicUrl);
                                toast.success(`Link copied for ${cal.title}`);
                              }}
                            >
                              <Copy aria-hidden="true" className="!size-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-ink-3"
                              aria-label={`Open booking page for ${cal.title}`}
                              title="Open booking page"
                              disabled={!cal.active}
                              onClick={() => window.open(publicUrl, "_blank", "noopener")}
                            >
                              <ExternalLink aria-hidden="true" className="!size-3.5" />
                            </Button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Section>
            </aside>
          </div>
        )}

        {/* ================= TAB 2: APPOINTMENT LIST ================= */}
        {ghlTab === "appointment_list" && (
          <Section flush className="overflow-hidden">
            <Toolbar className="border-b border-line px-4 py-3">
              <Segmented
                items={[
                  { key: "upcoming", label: "Upcoming" },
                  { key: "cancelled", label: "Cancelled" },
                  { key: "all", label: "All" },
                ]}
                value={apptListFilter}
                onChange={setApptListFilter}
              />
              <div className="relative w-full sm:w-64">
                <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
                <Input
                  autoComplete="off"
                  aria-label="Search appointments"
                  value={filterSearch}
                  onChange={(e) => setFilterSearch(e.target.value)}
                  placeholder="Search appointments…"
                  className="h-8 pl-8 pr-7 text-[13px]"
                />
                {filterSearch && (
                  <button
                    aria-label="Clear search"
                    type="button"
                    onClick={() => setFilterSearch("")}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded text-ink-4 hover:text-ink"
                  >
                    <X aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      <Filter aria-hidden="true" className="!size-3.5 text-ink-3" />
                      {TYPE_LABELS[viewByType]}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={() => setViewByType("all")}>All Types</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setViewByType("appointments")}>Appointments Only</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setViewByType("blocked")}>Blocked Time Only</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm">
                      <ArrowUpDown aria-hidden="true" className="!size-3.5 text-ink-3" />
                      {SORT_LABELS[apptSortBy]}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={() => setApptSortBy("time_asc")}>Soonest First</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setApptSortBy("time_desc")}>Latest First</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setApptSortBy("title")}>Title A–Z</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button aria-label="List options" variant="outline" size="icon" className="h-8 w-8">
                      <Columns aria-hidden="true" className="!size-3.5" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-60">
                    <DropdownMenuItem onClick={saveCurrentView}>
                      <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                      Save Current View
                    </DropdownMenuItem>
                    {savedViews.length > 0 && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel className="text-[12px] font-medium text-ink-3">Saved views</DropdownMenuLabel>
                        {savedViews.map((v) => (
                          <DropdownMenuItem key={v.id} onClick={() => applyView(v)} className="justify-between gap-2">
                            <span className="truncate">{v.name}</span>
                            <button
                              type="button"
                              aria-label={`Delete view ${v.name}`}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                deleteView(v);
                              }}
                              className="grid h-5 w-5 shrink-0 place-items-center rounded text-ink-4 hover:bg-surface-3 hover:text-red-300"
                            >
                              <Trash2 aria-hidden="true" className="h-3 w-3" />
                            </button>
                          </DropdownMenuItem>
                        ))}
                      </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuLabel className="text-[12px] font-medium text-ink-3">Columns</DropdownMenuLabel>
                    {LIST_COLUMNS.map((c) => (
                      <DropdownMenuCheckboxItem
                        key={c.key}
                        checked={showCol(c.key)}
                        onCheckedChange={(on) => toggleColumn(c.key, on)}
                        onSelect={(e) => e.preventDefault()}
                      >
                        {c.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button size="sm" onClick={() => handleOpenNewEvent()}>
                  <Plus aria-hidden="true" />
                  New Appointment
                </Button>
              </div>
            </Toolbar>

            {filteredAppts.length === 0 ? (
              <EmptyState
                icon={CalendarIcon}
                title={
                  apptListFilter === "upcoming"
                    ? "No upcoming appointments"
                    : apptListFilter === "cancelled"
                    ? "No cancelled appointments"
                    : "No appointments yet"
                }
                body={
                  filterSearch
                    ? "Nothing matches your search. Try a different title or contact."
                    : apptListFilter === "all"
                    ? "Book your first appointment, or share a booking page so clients can book themselves."
                    : "Switch to All to see every appointment on this account."
                }
                action={
                  apptListFilter !== "all" ? (
                    <Button variant="outline" size="sm" onClick={() => setApptListFilter("all")}>
                      Show All Appointments
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => handleOpenNewEvent()}>
                      <Plus aria-hidden="true" />
                      New Appointment
                    </Button>
                  )
                }
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-line text-[12px] text-ink-3">
                    <tr>
                      <th scope="col" className="h-9 px-5 font-medium">Title</th>
                      {showCol("contact") && <th scope="col" className="h-9 px-4 font-medium">Contact</th>}
                      {showCol("status") && <th scope="col" className="h-9 px-4 font-medium">Status</th>}
                      {showCol("time") && <th scope="col" className="h-9 px-4 font-medium">Time</th>}
                      {showCol("calendar") && <th scope="col" className="h-9 px-4 font-medium">Calendar</th>}
                      {showCol("owner") && <th scope="col" className="h-9 px-4 font-medium">Owner</th>}
                      <th scope="col" className="h-9 px-4"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredAppts.map((appt, idx) => {
                      const statusObj = STATUS_CONFIG[appt.status] || STATUS_CONFIG.scheduled;
                      const startTime = appointmentStart(appt);
                      const calendarName = calendarById[appt.booking_calendar_id]?.title || appt.calendar_title || appt.calendar_slug || SOURCE_LABELS[appt.source] || "—";
                      // The stored owner only: it used to fall back to whoever is viewing the page.
                      const ownerEmail = appointmentOwner(appt);
                      return (
                        <tr
                          key={appt.id || idx}
                          onClick={() => openEvent(appt)}
                          className="group cursor-pointer transition-colors hover:bg-surface-2"
                        >
                          <td className="px-5 py-2.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openEvent(appt);
                              }}
                              className="block max-w-[280px] truncate text-left font-medium text-ink hover:underline underline-offset-2"
                            >
                              {appt.title}
                            </button>
                            {appt.location && <p className="max-w-[280px] truncate text-[12px] text-ink-3">{appt.location}</p>}
                          </td>
                          {showCol("contact") && (
                          <td className="px-4 py-2.5">
                            <p className="text-ink-2">{appt.contact_name || "—"}</p>
                            {appt.contact_email && <p className="text-[12px] text-ink-3">{appt.contact_email}</p>}
                          </td>
                          )}
                          {showCol("status") && (
                          <td className="px-4 py-2.5">
                            <StatusPill tone={statusObj.tone}>{statusObj.label}</StatusPill>
                          </td>
                          )}
                          {showCol("time") && (
                          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-2">
                            {startTime ? (
                              <>
                                {startTime.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                                <span className="ml-1.5 text-ink-3">{appointmentTimeLabel(appt)}</span>
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                          )}
                          {showCol("calendar") && <td className="px-4 py-2.5 text-ink-3">{calendarName}</td>}
                          {showCol("owner") && (
                          <td className="px-4 py-2.5">
                            {ownerEmail ? (
                            <div className="flex items-center gap-2">
                              <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3 text-[11px] font-medium text-ink-2">
                                {ownerEmail.charAt(0).toUpperCase()}
                              </span>
                              <span className="max-w-[140px] truncate text-ink-3" title={ownerEmail}>
                                {ownerEmail.split("@")[0]}
                              </span>
                            </div>
                            ) : (
                              <span className="text-ink-4">Unassigned</span>
                            )}
                          </td>
                          )}
                          <td className="px-4 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                              {/* Calendly / Cal.com imports are read-only here, as in the details dialog (edits were overwritten by the next sync). */}
                              {!isReadOnlySource(appt.source) && (
                                <Button variant="ghost" size="icon" className="h-7 w-7 text-ink-3" aria-label={`Edit ${appt.title}`} onClick={() => handleEditEvent(appt)}>
                                  <Edit2 aria-hidden="true" className="!size-3.5" />
                                </Button>
                              )}
                              {!isReadOnlySource(appt.source) && (
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  className="h-7 w-7 text-ink-3 hover:bg-red-500/10 hover:text-red-300"
                                  aria-label={`Delete ${appt.title}`}
                                  onClick={() => handleDeleteAppointment(appt.id)}
                                >
                                  <Trash2 aria-hidden="true" className="!size-3.5" />
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        )}

        {/* ================= TAB 3: CALENDAR SETTINGS (fallback if accessed directly) ================= */}
        {ghlTab === "calendar_settings" && <CalendarSettingsTab accountId={accountId} />}

        <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-xl">
            <DialogHeader>
              <DialogTitle className="text-[15px] font-semibold">
                <span>{isEditMode ? (apptModalTab === "blocked" ? "Edit Blocked Time" : "Edit Appointment") : (apptModalTab === "blocked" ? "Block Off Time" : "New Appointment")}</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                {apptModalTab === "blocked"
                  ? "Block off time on your calendar to prevent bookings."
                  : bookingMode
                  ? "Books an open time on this calendar. Conflicts are checked, the contact gets the confirmation and calendar workflows run."
                  : "Schedule a meeting, phone call, or client consultation."}
              </DialogDescription>
            </DialogHeader>

            {!isEditMode && (
              <div className="mt-1 flex border-b border-line pb-2">
                <Segmented
                  className="w-full [&>button]:flex-1"
                  items={[
                    { key: "appointment", label: "Appointment" },
                    { key: "blocked", label: "Blocked off time" },
                  ]}
                  value={apptModalTab}
                  onChange={(val) => {
                    setApptModalTab(val);
                    if (val === "blocked" && !form.title) {
                      setForm((f) => ({ ...f, title: "Blocked Off Time" }));
                    }
                  }}
                />
              </div>
            )}

            {apptModalTab === "blocked" ? (
              <div className="grid gap-3 py-2">
                <div className="space-y-1.5">
                  <Label htmlFor="block-cal-select" className="text-[12.5px] font-medium text-ink-2">Calendar</Label>
                  <select
                    id="block-cal-select"
                    value={form.booking_calendar_id || ""}
                    onChange={(e) => setForm({ ...form, booking_calendar_id: e.target.value })}
                    className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                  >
                    <option value="">All calendars (General Block)</option>
                    {allCalendarsList.map((c) => (
                      <option key={c.id} value={c.id}>{c.title}</option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Title</Label>
                  <Input
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="Blocked Off Time"
                    className="rounded-lg text-[13px] font-medium"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-[12.5px] font-medium text-ink-2">Start Time *</Label>
                    <DateTimePicker aria-label="Start time" value={form.start_time} onChange={(v) => setForm((f) => ({ ...f, start_time: v }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[12.5px] font-medium text-ink-2">End Time</Label>
                    <DateTimePicker aria-label="End time" value={form.end_time} onChange={(v) => setForm((f) => ({ ...f, end_time: v }))} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Description / Reason</Label>
                  <Textarea
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                    placeholder="Reason for blocking time (e.g. personal appointment, team event, focus time)…"
                    rows={2}
                    className="rounded-lg text-[13px] resize-none"
                  />
                </div>
              </div>
            ) : (
            <div className="grid gap-4 py-2">
              {/* Booking calendar (reminders, calendar filters and reporting use it) */}
              <div className="space-y-1.5">
                <Label htmlFor="appt-calendar" className="text-[12.5px] font-medium text-ink-2">Calendar</Label>
                <select
                  id="appt-calendar"
                  value={form.booking_calendar_id || ""}
                  onChange={(e) => setForm({ ...form, booking_calendar_id: e.target.value, slot_start: "" })}
                  className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  <option value="">No booking calendar (internal event)</option>
                  {allCalendarsList.map((c) => (
                    <option key={c.id} value={c.id}>{c.title}</option>
                  ))}
                </select>
              </div>

              {/* Event Title */}
              {!bookingMode && (
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Appointment Title *</Label>
                <Input
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. Discovery Call with Sagar"
                  className="rounded-lg text-[13px] font-medium"
                />
              </div>
              )}

              {/* Booking calendar: date + an open slot from the availability engine */}
              {bookingMode && (
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="appt-date" className="text-[12.5px] font-medium text-ink-2">Date *</Label>
                    <Input
                      id="appt-date"
                      type="date"
                      value={bookingDate}
                      onChange={(e) => setForm({ ...form, start_time: e.target.value ? `${e.target.value}T09:00` : "", slot_start: "" })}
                      className="rounded-lg text-[13px] font-mono"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="appt-slot" className="text-[12.5px] font-medium text-ink-2">Available time *</Label>
                    <select
                      id="appt-slot"
                      value={form.slot_start || ""}
                      disabled={slotsLoading || bookingSlots.length === 0}
                      onChange={(e) => {
                        const sl = bookingSlots.find((x) => x.start === e.target.value);
                        setForm({ ...form, slot_start: sl?.start || "", end_time: sl ? toLocalInput(sl.end) : form.end_time });
                      }}
                      className="h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-2.5 text-[13px] text-ink disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      <option value="">
                        {slotsLoading ? "Loading times…" : bookingSlots.length ? "Pick a time" : "No open times this day"}
                      </option>
                      {bookingSlots.map((sl) => (
                        <option key={sl.start} value={sl.start}>
                          {fmtTime(sl.start)}{sl.end ? ` – ${fmtTime(sl.end)}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              {/* Start & End Times */}
              {!bookingMode && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Start Time *</Label>
                  <DateTimePicker aria-label="Start time" value={form.start_time} onChange={(v) => setForm((f) => ({ ...f, start_time: v }))} />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">End Time</Label>
                  <DateTimePicker aria-label="End time" value={form.end_time} onChange={(v) => setForm((f) => ({ ...f, end_time: v }))} />
                </div>
              </div>
              )}

              {/* Contact Link */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-[12.5px] font-medium text-ink-2">Contact (CRM Lead / Client)</Label>
                  {(contactPicker.contacts.length > 8 || !contactPicker.complete) && (
                    <input
                      type="search"
                      value={contactSearch}
                      onChange={(e) => setContactSearch(e.target.value)}
                      placeholder={contactPicker.complete ? "Filter contacts…" : "Search contacts…"}
                      aria-label="Search contacts"
                      className="h-6 w-36 rounded border border-line-2 bg-surface-2 px-2 text-[11px] text-ink placeholder:text-ink-4 focus:outline-none focus:ring-1 focus:ring-primary/40"
                    />
                  )}
                </div>
                <Select
                  value={form.contact_id || "none"}
                  onValueChange={(val) => setForm({ ...form, contact_id: val === "none" ? "" : val })}
                >
                  <SelectTrigger className="rounded-lg text-[13px]">
                    <SelectValue placeholder="Select contact…" />
                  </SelectTrigger>
                  <SelectContent className="max-h-56">
                    <SelectItem value="none">{bookingMode ? "Select a contact…" : "None (Internal Event)"}</SelectItem>
                    {contactChoices.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || c.email || c.company || "Contact"} {c.company ? `(${c.company})` : ""}
                      </SelectItem>
                    ))}
                    {contactPicker.searching && <div role="status" className="px-2 py-1.5 text-[12px] text-ink-3">Searching…</div>}
                  </SelectContent>
                </Select>
                {!contactPicker.complete && !contactPicker.loading && (
                  <p className="text-[11.5px] text-ink-3">
                    {contactSearch.trim()
                      ? contactPicker.searching ? "Searching…" : `${contactPicker.options.length} found`
                      : `Newest contacts of ${totalLabel(contactPicker)}. Type in the search box to find another one.`}
                  </p>
                )}
                {bookingMode && (
                  <p className="text-[11.5px] text-ink-3">The contact needs an email address; the booking confirmation goes there.</p>
                )}
              </div>

              {/* Event Type & Status (a calendar booking takes these from the calendar) */}
              {!bookingMode && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Event Type</Label>
                  <Select
                    value={form.type}
                    onValueChange={(val) => setForm({ ...form, type: val })}
                  >
                    <SelectTrigger className="rounded-lg text-[13px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EVENT_TYPES.map((t) => (
                        <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Status</Label>
                  <Select
                    value={form.status}
                    onValueChange={(val) => setForm({ ...form, status: val })}
                  >
                    <SelectTrigger className="rounded-lg text-[13px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PICKABLE_STATUSES.map(([k, v]) => (
                        <SelectItem key={k} value={k}>{v.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              )}

              {/* Location or Video Meeting Link */}
              {!bookingMode && (
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Location or Meeting Link</Label>
                <Input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="e.g. Google Meet, Zoom link, or Office address"
                  className="rounded-lg text-[13px]"
                />
              </div>
              )}

              {/* Agenda / Description */}
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Agenda & Description</Label>
                <Textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Meeting agenda, discussion topics, preparation notes…"
                  rows={2}
                  className="rounded-lg text-[13px] resize-none"
                />
              </div>

              {/* Google Calendar Sync Option */}
              {gcalConnected && !bookingMode && (
                <label className="flex items-center gap-2 text-xs font-semibold text-ink cursor-pointer select-none bg-surface-2 p-2.5 rounded-lg border border-line">
                  <input
                    type="checkbox"
                    checked={syncToGoogle}
                    onChange={(e) => setSyncToGoogle(e.target.checked)}
                    className="rounded text-primary h-4 w-4 border-input cursor-pointer"
                  />
                  <CalendarIcon aria-hidden="true" className="w-3.5 h-3.5 text-ink-3" />
                  <span>Write this appointment to your connected calendar</span>
                </label>
              )}
            </div>
            )}

            <DialogFooter className="gap-2">
              <Button
                variant="outline"
                onClick={() => setIsModalOpen(false)}
                className="rounded-lg text-[13px] font-semibold"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSaveAppointment}
                disabled={
                  saving ||
                  (apptModalTab === "blocked"
                    ? !form.start_time
                    : bookingMode
                    ? !form.slot_start || !form.contact_id
                    : !form.title.trim() || !form.start_time)
                }
              >
                {saving
                  ? "Saving…"
                  : isEditMode
                  ? (apptModalTab === "blocked" ? "Update Blocked Time" : "Update Appointment")
                  : apptModalTab === "blocked"
                  ? "Block Time"
                  : bookingMode
                  ? "Book Appointment"
                  : "Schedule Appointment"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ================= APPOINTMENT DETAILS ================= */}
        {isDetailOpen && selectedEvent && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="appt-detail-title">
            <div className="w-full max-w-md rounded-xl border border-line-2 bg-surface-1 animate-in zoom-in-95 duration-150">
              <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0">
                  <p className="text-[12px] text-ink-3">
                    {EVENT_TYPES.find((t) => t.id === selectedEvent.type)?.label || selectedEvent.type || "Appointment"}
                    {SOURCE_LABELS[selectedEvent.source] ? ` · via ${SOURCE_LABELS[selectedEvent.source]}` : ""}
                  </p>
                  <h3 id="appt-detail-title" className="mt-0.5 truncate text-[15px] font-semibold text-ink">{selectedEvent.title}</h3>
                </div>
                <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label="Close" onClick={() => setIsDetailOpen(false)}>
                  <X aria-hidden="true" />
                </Button>
              </div>

              <div className="flex flex-col gap-4 px-5 py-4">
                <dl className="flex flex-col gap-2 text-[13px]">
                  <div className="flex items-center gap-2.5 text-ink-2">
                    <Clock aria-hidden="true" className="h-4 w-4 text-ink-4" />
                    <dt className="sr-only">When</dt>
                    <dd className="tabular-nums">
                      {selectedEvent.all_day
                        ? `${appointmentStart(selectedEvent)?.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" }) || ""} · All day`
                        : new Date(selectedEvent.start_time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
                    </dd>
                  </div>
                  {selectedEvent.location && (
                    <div className="flex items-center gap-2.5 text-ink-2">
                      <MapPin aria-hidden="true" className="h-4 w-4 text-ink-4" />
                      <dt className="sr-only">Location</dt>
                      <dd className="truncate">{selectedEvent.location}</dd>
                    </div>
                  )}
                  {selectedEvent.contact_name && (
                    <div className="flex items-center gap-2.5 text-ink-2">
                      <User aria-hidden="true" className="h-4 w-4 text-ink-4" />
                      <dt className="sr-only">Contact</dt>
                      <dd>{selectedEvent.contact_name}</dd>
                    </div>
                  )}
                  {selectedEvent.meeting_url && (
                    <div className="flex items-center gap-2.5 text-ink-2">
                      <Video aria-hidden="true" className="h-4 w-4 text-ink-4" />
                      <dt className="sr-only">Join link</dt>
                      <dd className="min-w-0 truncate">
                        <a href={selectedEvent.meeting_url} target="_blank" rel="noreferrer" className="text-blue-400 underline-offset-4 hover:underline">{selectedEvent.meeting_url}</a>
                      </dd>
                    </div>
                  )}
                  {calendarById[selectedEvent.booking_calendar_id] && (
                    <div className="flex items-center gap-2.5 text-ink-2">
                      <Globe aria-hidden="true" className="h-4 w-4 text-ink-4" />
                      <dt className="sr-only">Calendar</dt>
                      <dd>{calendarById[selectedEvent.booking_calendar_id].title}{selectedEvent.source === "public_booking" ? " · booked online" : ""}</dd>
                    </div>
                  )}
                  {Array.isArray(selectedEvent.guests) && selectedEvent.guests.length > 0 && (
                    <div className="flex items-start gap-2.5 text-ink-2">
                      <Users aria-hidden="true" className="h-4 w-4 text-ink-4 mt-0.5" />
                      <dt className="sr-only">Guests</dt>
                      <dd className="text-[13px]">
                        <span className="font-medium text-ink-3">Guests: </span>
                        {selectedEvent.guests.join(", ")}
                      </dd>
                    </div>
                  )}
                </dl>

                {selectedEvent.answers && Object.keys(selectedEvent.answers).length > 0 && (
                  <div>
                    <p className="mb-1 text-[12px] font-medium text-ink-3">Booking answers</p>
                    <dl className="grid gap-1 rounded-lg border border-line bg-surface-2 p-3 text-[13px]">
                      {Object.entries(selectedEvent.answers).map(([k, v]) => (
                        <div key={k} className="flex gap-2">
                          <dt className="shrink-0 text-ink-3">{calendarById[selectedEvent.booking_calendar_id]?.form_fields.find((f) => f.id === k)?.label || k}:</dt>
                          <dd className="min-w-0 break-words text-ink-2">{typeof v === "boolean" ? (v ? "Yes" : "No") : String(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}

                {selectedEvent.status === "cancelled" && selectedEvent.cancel_reason && (
                  <p className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
                    Cancelled{selectedEvent.cancelled_by === "contact" ? " by the contact" : ""}: {selectedEvent.cancel_reason}
                  </p>
                )}

                {selectedEvent.description && (
                  <div>
                    <p className="mb-1 text-[12px] font-medium text-ink-3">Notes</p>
                    <p className="whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-3 text-[13px] leading-relaxed text-ink-2">
                      {selectedEvent.description}
                    </p>
                  </div>
                )}

                <div>
                  <p className="mb-1.5 text-[12px] font-medium text-ink-3">Status</p>
                  <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Appointment status">
                    {PICKABLE_STATUSES.map(([k, v]) => {
                      const isCurrent = selectedEvent.status === k;
                      return (
                        <button
                          key={k}
                          type="button"
                          role="radio"
                          aria-checked={isCurrent}
                          onClick={() => handleUpdateStatus(selectedEvent.id, k)}
                          className={cn(
                            "h-7 rounded-full border px-2.5 text-[12px] font-medium transition-colors",
                            isCurrent ? v.color : "border-line bg-surface-2 text-ink-3 hover:border-line-2 hover:text-ink"
                          )}
                        >
                          {v.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
                <div className="flex items-center gap-2">
                  {!isReadOnlySource(selectedEvent.source) && (
                    <Button size="sm" variant="outline" onClick={() => handleEditEvent(selectedEvent)}>
                      <Edit2 aria-hidden="true" className="!size-3.5" /> Edit
                    </Button>
                  )}
                  {!isReadOnlySource(selectedEvent.source) && (
                    <Button size="sm" variant="destructive" onClick={() => handleDeleteAppointment(selectedEvent.id)}>
                      <Trash2 aria-hidden="true" className="!size-3.5" /> Delete
                    </Button>
                  )}
                </div>
                <Button size="sm" onClick={() => setIsDetailOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        )}
      </Page>
    </TooltipProvider>
  );
}