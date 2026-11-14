import React, { useState, useEffect, useMemo } from "react";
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
  CheckCircle2
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";
import { Page, PageHeader, PageTabs, Segmented, Section, EmptyState, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

// Calendly / Cal.com bookings are imported read-only (edits would not sync back and would be overwritten).
const isReadOnlySource = (src) => src === "calendly" || src === "calcom";
const SOURCE_LABELS = { google: "Google", calendly: "Calendly", calcom: "Cal.com" };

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
  DropdownMenuSeparator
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
  deleteDoc,
  updateDoc,
  addDoc
} from "firebase/firestore";
import { db, auth } from "@/lib/firebase";

const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, "==", v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
};

const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};

const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};

const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};

const EVENT_TYPES = [
  { id: "meeting", label: "Video Meeting", icon: Video, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "call", label: "Phone Call", icon: Phone, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "in_person", label: "In-Person", icon: MapPin, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "demo", label: "Product Demo", icon: Sparkles, color: "bg-surface-3 text-ink-2 border-line-2" },
  { id: "other", label: "General Event", icon: CalendarIcon, color: "bg-surface-3 text-ink-2 border-line-2" },
];

// GHL-style rendering: one-way calendar imports show grey; events marked "Free" upstream are dashed (they never block availability).
const eventColor = (ev, typeObj) =>
  ev?.sync_display === "muted"
    ? "bg-surface-2 text-ink-3 border-line"
    : cn(typeObj.color, ev?.busy === false && "border-dashed");

const STATUS_CONFIG = {
  scheduled: { label: "Scheduled", tone: "blue", color: "border-primary/30 bg-primary/10 text-blue-300" },
  completed: { label: "Completed", tone: "green", color: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300" },
  rescheduled: { label: "Rescheduled", tone: "amber", color: "border-amber-500/25 bg-amber-500/10 text-amber-300" },
  cancelled: { label: "Cancelled", tone: "red", color: "border-red-500/25 bg-red-500/10 text-red-300" },
  no_show: { label: "No Show", tone: "neutral", color: "border-line-2 bg-surface-3 text-ink-2" },
};

const QUICK_TEMPLATES = [
  { title: "15-Min Discovery Call", slug: "15-min-discovery", duration: 15, type: "call", desc: "Introductory discovery discussion on business goals and requirements." },
  { title: "30-Min Product Demo", slug: "30-min-demo", duration: 30, type: "meeting", desc: "Live walkthrough of Nirantar CRM features, pipelines, and automations." },
  { title: "45-Min Strategy Session", slug: "45-min-strategy", duration: 45, type: "meeting", desc: "Deep dive consulting and workflow implementation planning." },
  { title: "60-Min Quarterly Review", slug: "vip-consultation", duration: 60, type: "in_person", desc: "Account quarterly performance review and milestones roadmap." },
];

export default function AccountCalendars() {
  const { accountId } = useParams();
  const navigate = useNavigate();

  const [appointments, setAppointments] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [loading, setLoading] = useState(true);

  // GoHighLevel Tab Navigation: 'calendar_view' | 'appointment_list' | 'calendar_settings'
  const [ghlTab, setGhlTab] = useState("calendar_view");
  // Calendar Settings Subtabs: 'calendars' | 'groups' | 'preferences'
  const [settingsSubTab, setSettingsSubTab] = useState("calendars");
  // Appointment List Filter Tabs: 'upcoming' | 'cancelled' | 'all'
  const [apptListFilter, setApptListFilter] = useState("upcoming");
  // Manage view right drawer state on calendar view (Screenshot 1)
  const [manageViewOpen, setManageViewOpen] = useState(false);
  const [viewByType, setViewByType] = useState("all"); // 'all' | 'appointments' | 'blocked'
  const [selectedCalendarFilter, setSelectedCalendarFilter] = useState("all");
  const [filterSearch, setFilterSearch] = useState("");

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

  const [customCalendars, setCustomCalendars] = useState([]);
  const [embedModalOpen, setEmbedModalOpen] = useState(false);
  const [selectedEmbedCal, setSelectedEmbedCal] = useState(null);
  const [createCalModalOpen, setCreateCalModalOpen] = useState(false);
  const [calForm, setCalForm] = useState({
    name: "",
    slug: "",
    description: "",
    duration_minutes: 30,
    appointment_type: "video",
    location: "Google Meet / Video Call"
  });
  const [savingCal, setSavingCal] = useState(false);

  // GHL Appointment List Sort & Column state
  const [apptSortBy, setApptSortBy] = useState("time_asc");

  // GHL Calendar Settings: Groups state
  const [calendarGroups, setCalendarGroups] = useState([
    {
      id: "grp_sales",
      name: "Sales & Consultations",
      slug: "sales-team",
      description: "Introductory discovery calls and custom solution walkthroughs.",
      calendars: ["15-min-discovery", "30-min-demo", "45-min-strategy"]
    },
    {
      id: "grp_vip",
      name: "Executive & VIP Services",
      slug: "vip-clients",
      description: "Dedicated 1-on-1 strategy sessions for enterprise and VIP partners.",
      calendars: ["vip-consultation"]
    }
  ]);
  const [createGroupModalOpen, setCreateGroupModalOpen] = useState(false);
  const [groupForm, setGroupForm] = useState({ name: "", slug: "", description: "", calendars: ["30-min-demo"] });

  // GHL Calendar Settings: Preferences state
  const [calendarPrefs, setCalendarPrefs] = useState({
    defaultTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York",
    startHour: "09:00",
    endHour: "17:00",
    slotDuration: "30",
    workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
    autoConfirm: true
  });
  const [calActiveStatus, setCalActiveStatus] = useState({});

  const today = new Date();

  useEffect(() => {
    fetchData();
  }, [accountId]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [apptsRes, contactsRes, usersRes, customCalsRes] = await Promise.all([
        _getDocs("Appointment", { sub_account_id: accountId }),
        _getDocs("Contact", { sub_account_id: accountId }),
        _getDocs("User", { account_id: accountId }).catch(() => []),
        _getDocs("BookingCalendar", { sub_account_id: accountId }).catch(() => [])
      ]);
      setAppointments(apptsRes || []);
      setContacts(contactsRes || []);
      setStaffList(usersRes || []);
      setCustomCalendars(customCalsRes || []);
    } catch (err) {
      console.error("Failed to load calendar data:", err);
      toast.error("Failed to load appointments");
    } finally {
      setLoading(false);
    }
  };

  const handleCreateCustomCalendar = async (e) => {
    e.preventDefault();
    if (!calForm.name.trim()) {
      toast.error("Please enter a calendar name.");
      return;
    }
    const cleanSlug = (calForm.slug.trim() || calForm.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")).replace(/^-|-$/g, "");
    setSavingCal(true);
    try {
      const newCal = {
        name: calForm.name.trim(),
        slug: cleanSlug,
        description: calForm.description.trim(),
        duration_minutes: Number(calForm.duration_minutes) || 30,
        slot_interval_minutes: Number(calForm.duration_minutes) || 30,
        appointment_type: calForm.appointment_type,
        location: calForm.location,
        sub_account_id: accountId,
        active: true,
        created_at: new Date().toISOString()
      };
      await _addDoc("BookingCalendar", newCal);
      toast.success("New booking calendar created!");
      setCreateCalModalOpen(false);
      setCalForm({
        name: "",
        slug: "",
        description: "",
        duration_minutes: 30,
        appointment_type: "video",
        location: "Google Meet / Video Call"
      });
      fetchData();
    } catch (err) {
      console.error("Failed to create booking calendar:", err);
      toast.error("Failed to create calendar. Please try again.");
    } finally {
      setSavingCal(false);
    }
  };

  // Full list of booking calendars combining custom and preset templates
  const allCalendarsList = useMemo(() => {
    return [
      ...customCalendars.map((c) => ({
        id: c.id,
        title: c.name,
        slug: c.slug || c.id,
        desc: c.description || "Custom appointment booking calendar.",
        duration: c.duration_minutes || 30,
        type: c.appointment_type === "phone" ? "Phone Call" : c.location || "Video Meeting",
        isCustom: true,
        active: calActiveStatus[c.slug || c.id] !== false
      })),
      ...QUICK_TEMPLATES.map((tmpl) => ({
        id: tmpl.slug,
        title: tmpl.title,
        slug: tmpl.slug,
        desc: tmpl.desc,
        duration: tmpl.duration,
        type: tmpl.type === "call" ? "Phone Call" : "Video Meeting",
        isCustom: false,
        active: calActiveStatus[tmpl.slug] !== false
      })).filter((p) => !customCalendars.some((c) => (c.slug || c.id) === p.slug))
    ];
  }, [customCalendars, calActiveStatus]);

  const allEvents = useMemo(() => {
    // Synced Google / Cal.com / Calendly events are stored as appointments, so one list covers everything.
    return (appointments || []).filter((ev) => {
      // Manage view: View by type filter
      if (viewByType === "appointments" && (ev.type === "blocked" || ev.status === "blocked")) return false;
      if (viewByType === "blocked" && ev.type !== "blocked" && ev.status !== "blocked") return false;

      // Manage view: Selected calendar filter
      if (selectedCalendarFilter !== "all") {
        const matchesCal =
          ev.calendar_slug === selectedCalendarFilter ||
          (ev.source && ev.source === selectedCalendarFilter) ||
          (ev.title || "").toLowerCase().includes(selectedCalendarFilter.toLowerCase());
        if (!matchesCal) return false;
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
      assigned_to: auth.currentUser?.email || ""
    });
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
      assigned_to: event.assigned_to || ""
    });
    setSyncToGoogle(event.sync_to_google !== false);
    setIsEditMode(true);
    setIsDetailOpen(false);
    setIsModalOpen(true);
  };

  // Save Event (Create or Update)
  const handleSaveAppointment = async () => {
    if (!form.title.trim() || !form.start_time) {
      toast.error("Please enter a title and start time");
      return;
    }
    setSaving(true);
    try {
      const contact = contacts.find((c) => c.id === form.contact_id);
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
        assigned_to: form.assigned_to || auth.currentUser?.email || "",
        sub_account_id: accountId,
        sync_to_google: syncToGoogle,
        updated_at: new Date().toISOString()
      };
      // Owner = whose Google Calendar this appointment is written to (kept on edit).
      if (!isEditMode) eventPayload.owner_uid = auth.currentUser?.uid || null;

      if (isEditMode && form.id) {
        await _updateDoc("Appointment", form.id, eventPayload);
        toast.success("Appointment updated successfully");
      } else {
        await _addDoc("Appointment", {
          ...eventPayload,
          created_at: new Date().toISOString()
        });

        // Add corresponding activity record
        if (form.contact_id) {
          await _addDoc("Activity", {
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
      await _deleteDoc("Appointment", id);
      toast.success("Appointment deleted");
      setIsDetailOpen(false);
      fetchData();
    } catch (err) {
      toast.error("Failed to delete appointment");
    }
  };

  // Update Status
  const handleUpdateStatus = async (id, newStatus) => {
    try {
      await _updateDoc("Appointment", id, { status: newStatus });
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
  const firstDayOfWeek = new Date(year, month, 1).getDay(); // 0 = Sun
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  // Month grid day events
  const getEventsForMonthDay = (day) => {
    return allEvents.filter((ev) => {
      const d = new Date(ev.start_time);
      return d.getDate() === day && d.getMonth() === month && d.getFullYear() === year;
    });
  };

  // Week View helpers (7 days of current week)
  const currentWeekDays = useMemo(() => {
    const curr = new Date(currentDate);
    const first = curr.getDate() - curr.getDay(); // First day is Sunday
    const week = [];
    for (let i = 0; i < 7; i++) {
      const next = new Date(curr.setDate(first + i));
      week.push(next);
    }
    return week;
  }, [currentDate]);

  // Hours array for week / day time grid (8 AM to 8 PM)
  const HOURS = Array.from({ length: 13 }, (_, i) => i + 8); // 8 to 20

  // Upcoming sorted events
  const upcomingEvents = useMemo(() => {
    const now = new Date();
    return allEvents
      .filter((a) => new Date(a.start_time) >= now)
      .sort((a, b) => new Date(a.start_time) - new Date(b.start_time));
  }, [allEvents]);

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
  }, [appointments, apptListFilter, filterSearch, apptSortBy]);

  // Month grid: whole weeks, leading/trailing days from the neighbouring months shown dimmed.
  const monthCells = (() => {
    const total = Math.ceil((firstDayOfWeek + daysInMonth) / 7) * 7;
    return Array.from({ length: total }, (_, i) => new Date(year, month, 1 - firstDayOfWeek + i));
  })();
  const sameDay = (a, b) =>
    a.getDate() === b.getDate() && a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  const eventsOn = (dateObj) => allEvents.filter((ev) => sameDay(new Date(ev.start_time), dateObj));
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
  const hourLabel = (hour) => `${hour > 12 ? hour - 12 : hour} ${hour >= 12 ? "PM" : "AM"}`;
  const SORT_LABELS = { time_asc: "Soonest first", time_desc: "Latest first", title: "Title A–Z" };
  const TYPE_LABELS = { all: "All types", appointments: "Appointments", blocked: "Blocked time" };

  // Compact event chip used by month and week grids.
  const renderChip = (ev) => {
    const muted = ev?.sync_display === "muted";
    return (
      <button
        key={ev.id}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          openEvent(ev);
        }}
        className={cn(
          "flex w-full items-center gap-1.5 rounded-md border px-1.5 py-[3px] text-left text-[11.5px] leading-4 transition-colors",
          muted ? "border-line bg-surface-2 text-ink-3 hover:bg-surface-3" : "border-line-2 bg-surface-3 text-ink-2 hover:bg-surface-4 hover:text-ink",
          ev?.busy === false && "border-dashed"
        )}
      >
        <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", muted ? "bg-ink-4" : ev.status === "cancelled" ? "bg-red-400" : "bg-blue-400")} />
        {ev.start_time && <span className="shrink-0 tabular-nums text-ink-3">{fmtTime(ev.start_time)}</span>}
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
                    className={cn("px-2.5 2xl:px-3", manageViewOpen && "bg-surface-3 border-[#3e3e44]")}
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
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuItem
                        onClick={() => {
                          const origin = typeof window !== "undefined" ? window.location.origin : "";
                          window.open(`${origin}/book/${accountId || "default"}/30-min-demo`, "_blank");
                        }}
                      >
                        <ExternalLink aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                        Open Booking Page
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          const origin = typeof window !== "undefined" ? window.location.origin : "";
                          navigator.clipboard.writeText(`${origin}/book/${accountId || "default"}/30-min-demo`);
                          toast.success("Booking link copied");
                        }}
                      >
                        <Copy aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                        Copy Booking Link
                      </DropdownMenuItem>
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
                      {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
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
                <div className="overflow-x-auto">
                  <div className="min-w-[760px]">
                    <div className="grid grid-cols-[64px_repeat(7,minmax(0,1fr))] border-b border-line">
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
                        className={cn(
                          "grid grid-cols-[64px_repeat(7,minmax(0,1fr))]",
                          rowIdx < HOURS.length - 1 && "border-b border-line"
                        )}
                      >
                        <span className="px-2 pt-1.5 text-right text-[11.5px] tabular-nums text-ink-4">{hourLabel(hour)}</span>
                        {currentWeekDays.map((dateObj) => {
                          const cellEvents = allEvents.filter((ev) => {
                            const d = new Date(ev.start_time);
                            return sameDay(d, dateObj) && d.getHours() === hour;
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
                <ul className="divide-y divide-line">
                  {HOURS.map((hour) => {
                    const hourEvents = allEvents.filter((ev) => {
                      const d = new Date(ev.start_time);
                      return sameDay(d, currentDate) && d.getHours() === hour;
                    });
                    return (
                      <li key={hour} className="flex items-start gap-4 px-4 py-2">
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
                                  onClick={() => openEvent(ev)}
                                  className={cn(
                                    "flex items-center justify-between gap-4 rounded-lg border border-line-2 bg-surface-2 px-3 py-2.5 text-left transition-colors hover:bg-surface-3",
                                    ev?.busy === false && "border-dashed"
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
                                      {fmtTime(ev.start_time)}
                                      {ev.end_time ? ` – ${fmtTime(ev.end_time)}` : ""}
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
                        value={filterSearch}
                        onChange={(e) => setFilterSearch(e.target.value)}
                        className="h-8 pl-8 text-[13px]"
                      />
                    </div>
                    <div className="-mx-1 flex flex-col">
                      {[{ slug: "all", title: "All Calendars" }, ...allCalendarsList.filter((c) => !filterSearch || c.title.toLowerCase().includes(filterSearch.toLowerCase()))].map((cal) => {
                        const active = selectedCalendarFilter === cal.slug;
                        return (
                          <button
                            key={cal.slug}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setSelectedCalendarFilter(cal.slug === "all" ? "all" : active ? "all" : cal.slug)}
                            className={cn(
                              "flex h-9 items-center justify-between gap-2 rounded-md px-2 text-left text-[13px] transition-colors",
                              active ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                            )}
                          >
                            <span className="truncate">{cal.title}</span>
                            {active ? (
                              <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-400" />
                            ) : cal.slug !== "all" ? (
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
                                {new Date(ev.start_time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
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
                <ul className="border-t border-line">
                  {QUICK_TEMPLATES.map((tmpl) => {
                    const origin = typeof window !== "undefined" ? window.location.origin : "";
                    const publicUrl = `${origin}/book/${accountId}/${tmpl.slug}`;
                    return (
                      <li key={tmpl.slug} className="group flex items-center gap-2 border-b border-line px-5 py-2.5 last:border-b-0">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-ink">{tmpl.title}</p>
                          <p className="mt-0.5 truncate text-[12px] text-ink-3">
                            {tmpl.duration} min · <span className="font-mono text-[11px] text-ink-4">/{tmpl.slug}</span>
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-ink-3"
                            aria-label={`Schedule ${tmpl.title}`}
                            title="Schedule in the CRM"
                            onClick={() => {
                              const start = new Date();
                              start.setHours(start.getHours() + 1, 0, 0, 0);
                              const end = new Date(start.getTime() + tmpl.duration * 60000);
                              const formatForInput = (d) => {
                                const pad = (n) => String(n).padStart(2, "0");
                                return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
                              };
                              setForm({
                                id: null,
                                title: tmpl.title,
                                description: tmpl.desc,
                                contact_id: "",
                                start_time: formatForInput(start),
                                end_time: formatForInput(end),
                                location: "",
                                type: tmpl.type,
                                status: "scheduled",
                                assigned_to: auth.currentUser?.email || ""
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
                            aria-label={`Copy booking link for ${tmpl.title}`}
                            title="Copy booking link"
                            onClick={() => {
                              navigator.clipboard.writeText(publicUrl);
                              toast.success(`Link copied for ${tmpl.title}`);
                            }}
                          >
                            <Copy aria-hidden="true" className="!size-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7 text-ink-3"
                            aria-label={`Open booking page for ${tmpl.title}`}
                            title="Open booking page"
                            onClick={() => window.open(publicUrl, "_blank")}
                          >
                            <ExternalLink aria-hidden="true" className="!size-3.5" />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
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
                  <DropdownMenuContent align="end" className="w-52">
                    <DropdownMenuItem onClick={() => toast.info("Smart list created from current filter")}>
                      <Plus aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                      Save as Smart List
                    </DropdownMenuItem>
                    <DropdownMenuItem onClick={() => toast.info("Customize list view")}>
                      <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                      Customize List
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled className="text-[12px] text-ink-3">
                      Columns: Title, Contact, Status, Time, Calendar, Owner
                    </DropdownMenuItem>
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
                      <th scope="col" className="h-9 px-4 font-medium">Contact</th>
                      <th scope="col" className="h-9 px-4 font-medium">Status</th>
                      <th scope="col" className="h-9 px-4 font-medium">Time</th>
                      <th scope="col" className="h-9 px-4 font-medium">Calendar</th>
                      <th scope="col" className="h-9 px-4 font-medium">Owner</th>
                      <th scope="col" className="h-9 px-4"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {filteredAppts.map((appt, idx) => {
                      const statusObj = STATUS_CONFIG[appt.status] || STATUS_CONFIG.scheduled;
                      const startTime = appt.start_time ? new Date(appt.start_time) : null;
                      const calendarName = appt.calendar_title || appt.calendar_slug || (appt.source ? SOURCE_LABELS[appt.source] : "General");
                      const ownerEmail = appt.assigned_to || auth.currentUser?.email || "Host";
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
                          <td className="px-4 py-2.5">
                            <p className="text-ink-2">{appt.contact_name || "—"}</p>
                            {appt.contact_email && <p className="text-[12px] text-ink-3">{appt.contact_email}</p>}
                          </td>
                          <td className="px-4 py-2.5">
                            <StatusPill tone={statusObj.tone}>{statusObj.label}</StatusPill>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 tabular-nums text-ink-2">
                            {startTime ? (
                              <>
                                {startTime.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                                <span className="ml-1.5 text-ink-3">{startTime.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
                              </>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-ink-3">{calendarName}</td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3 text-[11px] font-medium text-ink-2">
                                {ownerEmail.charAt(0).toUpperCase()}
                              </span>
                              <span className="max-w-[140px] truncate text-ink-3" title={ownerEmail}>
                                {ownerEmail.split("@")[0]}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
                              <Button variant="ghost" size="icon" className="h-7 w-7 text-ink-3" aria-label={`Edit ${appt.title}`} onClick={() => handleEditEvent(appt)}>
                                <Edit2 aria-hidden="true" className="!size-3.5" />
                              </Button>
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

        {/* ================= MODAL: EMBED CALENDAR WIDGET ================= */}
        <Dialog open={embedModalOpen} onOpenChange={setEmbedModalOpen}>
          <DialogContent className="sm:max-w-[550px] rounded-xl">
            <DialogHeader>
              <DialogTitle className="text-[15px] font-semibold">
                <span>Embed Booking Calendar</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Embed <b>{selectedEmbedCal?.title}</b> directly into your website, landing page, WordPress, or GoHighLevel funnel.
              </DialogDescription>
            </DialogHeader>

            {selectedEmbedCal && (
              <div className="space-y-4 py-2">
                <div className="space-y-2">
                  <Label className="text-[12.5px] font-medium text-ink-2">1. Inline iFrame Embed Code</Label>
                  <div className="relative">
                    <pre className="p-3 rounded-xl bg-surface-2 text-ink font-mono text-[11px] overflow-x-auto whitespace-pre-wrap">
                      {`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`}
                    </pre>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        navigator.clipboard.writeText(`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`);
                        toast.success("iFrame code copied to clipboard!");
                      }}
                      className="absolute top-2 right-2 h-7 px-2.5 rounded-lg text-xs font-semibold gap-1"
                    >
                      <Copy aria-hidden="true" className="w-3 h-3" /> Copy
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label className="text-[12.5px] font-medium text-ink-2">2. Direct Booking URL</Label>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={selectedEmbedCal.shareUrl} className="h-9 text-xs font-mono" />
                    <Button aria-label="Copy share link"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard.writeText(selectedEmbedCal.shareUrl);
                        toast.success("Link copied!");
                      }}
                      className="h-9 rounded-lg text-[13px] font-semibold shrink-0"
                    >
                      <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => setEmbedModalOpen(false)} className="rounded-xl">
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ================= MODAL: CREATE CUSTOM BOOKING CALENDAR ================= */}
        <Dialog open={createCalModalOpen} onOpenChange={setCreateCalModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-xl">
            <form onSubmit={handleCreateCustomCalendar}>
              <DialogHeader>
                <DialogTitle className="text-[15px] font-semibold">
                  <span>Create Booking Calendar</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Create a new bookable calendar link with custom meeting duration, location, and description.
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-3">
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Calendar Name *</Label>
                  <Input
                    required
                    placeholder="e.g. VIP Client Consultation"
                    value={calForm.name}
                    onChange={(e) => {
                      const name = e.target.value;
                      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                      setCalForm({ ...calForm, name, slug: calForm.slug ? calForm.slug : slug });
                    }}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">URL Slug *</Label>
                  <div className="flex items-center">
                    <span className="h-9 px-2.5 rounded-l-xl bg-muted border border-r-0 border-line text-[11px] font-mono text-ink-3 flex items-center">
                      /book/{accountId}/
                    </span>
                    <Input
                      required
                      placeholder="vip-consultation"
                      value={calForm.slug}
                      onChange={(e) => setCalForm({ ...calForm, slug: e.target.value })}
                      className="h-9 text-xs rounded-none rounded-r-xl font-mono"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label className="text-[12.5px] font-medium text-ink-2">Duration (Minutes)</Label>
                    <Select
                      value={String(calForm.duration_minutes)}
                      onValueChange={(v) => setCalForm({ ...calForm, duration_minutes: Number(v) })}
                    >
                      <SelectTrigger className="h-9 text-xs rounded-xl">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="15">15 Minutes</SelectItem>
                        <SelectItem value="30">30 Minutes</SelectItem>
                        <SelectItem value="45">45 Minutes</SelectItem>
                        <SelectItem value="60">60 Minutes</SelectItem>
                        <SelectItem value="90">90 Minutes</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-[12.5px] font-medium text-ink-2">Meeting Type</Label>
                    <Select
                      value={calForm.appointment_type}
                      onValueChange={(v) => {
                        const loc = v === "phone" ? "Phone Call" : v === "in_person" ? "Office / In-Person" : "Google Meet / Video Call";
                        setCalForm({ ...calForm, appointment_type: v, location: loc });
                      }}
                    >
                      <SelectTrigger className="h-9 text-xs rounded-xl">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="video">Video Call (Google Meet / Zoom)</SelectItem>
                        <SelectItem value="phone">Phone Call</SelectItem>
                        <SelectItem value="in_person">In-Person Meeting</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Location Details</Label>
                  <Input
                    placeholder="e.g. Google Meet link or phone number"
                    value={calForm.location}
                    onChange={(e) => setCalForm({ ...calForm, location: e.target.value })}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Description</Label>
                  <Textarea
                    rows={2}
                    placeholder="Provide context for attendees about what this meeting will cover…"
                    value={calForm.description}
                    onChange={(e) => setCalForm({ ...calForm, description: e.target.value })}
                    className="text-xs rounded-xl resize-none"
                  />
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCreateCalModalOpen(false)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={savingCal}
                  className="rounded-xl font-semibold bg-primary text-primary-foreground"
                >
                  {savingCal ? "Creating…" : "Create Calendar"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* ================= MODAL: CREATE CALENDAR GROUP ================= */}
        <Dialog open={createGroupModalOpen} onOpenChange={setCreateGroupModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-xl">
            <form onSubmit={(e) => {
              e.preventDefault();
              if (!groupForm.name.trim()) return;
              const slug = groupForm.slug.trim() || groupForm.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
              setCalendarGroups([...calendarGroups, {
                id: `grp_${Date.now()}`,
                name: groupForm.name.trim(),
                slug,
                description: groupForm.description.trim() || "Team booking calendar group.",
                calendars: groupForm.calendars || ["30-min-demo"]
              }]);
              toast.success("Calendar group created!");
              setCreateGroupModalOpen(false);
              setGroupForm({ name: "", slug: "", description: "", calendars: ["30-min-demo"] });
            }}>
              <DialogHeader>
                <DialogTitle className="text-[15px] font-semibold">
                  <span>Create Calendar Group</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Create a shared team group to bundle multiple booking calendars under one URL.
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-3">
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Group Name *</Label>
                  <Input
                    required
                    placeholder="e.g. Sales & Consultation Team"
                    value={groupForm.name}
                    onChange={(e) => {
                      const name = e.target.value;
                      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                      setGroupForm({ ...groupForm, name, slug: groupForm.slug || slug });
                    }}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">URL Slug *</Label>
                  <div className="flex items-center">
                    <span className="h-9 px-2.5 rounded-l-xl bg-muted border border-r-0 border-line text-[11px] font-mono text-ink-3 flex items-center">
                      /book/{accountId}?group=
                    </span>
                    <Input
                      required
                      placeholder="sales-team"
                      value={groupForm.slug}
                      onChange={(e) => setGroupForm({ ...groupForm, slug: e.target.value })}
                      className="h-9 text-xs rounded-none rounded-r-xl font-mono"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Description</Label>
                  <Textarea
                    rows={2}
                    placeholder="Describe the purpose of this group…"
                    value={groupForm.description}
                    onChange={(e) => setGroupForm({ ...groupForm, description: e.target.value })}
                    className="text-xs rounded-xl resize-none"
                  />
                </div>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setCreateGroupModalOpen(false)}
                  className="rounded-xl"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  className="rounded-xl font-semibold bg-primary text-primary-foreground"
                >
                  Create Group
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-xl">
            <DialogHeader>
              <DialogTitle className="text-[15px] font-semibold">
                <span>{isEditMode ? "Edit Appointment" : "New Appointment"}</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Schedule a meeting, phone call, or client consultation.
              </DialogDescription>
            </DialogHeader>

            {/* Quick Public Link Helper Banner */}
            <div className="p-2.5 rounded-lg bg-surface-2 border border-line flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 truncate">
                <Globe aria-hidden="true" className="w-3.5 h-3.5 text-ink-4 shrink-0" />
                <span className="text-[11px] text-ink-3 truncate font-mono">
                  /book/{accountId || "default"}/30-min-demo
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  const origin = typeof window !== "undefined" ? window.location.origin : "";
                  const url = `${origin}/book/${accountId || "default"}/30-min-demo`;
                  window.open(url, "_blank");
                }}
                className="h-7 px-2 text-[12px] gap-1 shrink-0"
              >
                <ExternalLink aria-hidden="true" className="!size-3" /> Open Booking Page
              </Button>
            </div>

            <div className="grid gap-4 py-2">
              {/* Event Title */}
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Appointment Title *</Label>
                <Input
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. Discovery Call with Sagar"
                  className="rounded-lg text-[13px] font-medium"
                />
              </div>

              {/* Start & End Times */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">Start Time *</Label>
                  <Input
                    type="datetime-local"
                    value={form.start_time}
                    onChange={(e) => setForm({ ...form, start_time: e.target.value })}
                    className="rounded-lg text-[13px] font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12.5px] font-medium text-ink-2">End Time</Label>
                  <Input
                    type="datetime-local"
                    value={form.end_time}
                    onChange={(e) => setForm({ ...form, end_time: e.target.value })}
                    className="rounded-lg text-[13px] font-mono"
                  />
                </div>
              </div>

              {/* Contact Link */}
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Contact (CRM Lead / Client)</Label>
                <Select
                  value={form.contact_id || "none"}
                  onValueChange={(val) => setForm({ ...form, contact_id: val === "none" ? "" : val })}
                >
                  <SelectTrigger className="rounded-lg text-[13px]">
                    <SelectValue placeholder="Select contact…" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None (Internal Event)</SelectItem>
                    {contacts.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.phone || c.email} {c.company ? `(${c.company})` : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Event Type & Status */}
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
                      {Object.entries(STATUS_CONFIG).map(([k, v]) => (
                        <SelectItem key={k} value={k}>{v.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Location or Video Meeting Link */}
              <div className="space-y-1.5">
                <Label className="text-[12.5px] font-medium text-ink-2">Location or Meeting Link</Label>
                <Input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="e.g. Google Meet, Zoom link, or Office address"
                  className="rounded-lg text-[13px]"
                />
              </div>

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
              {gcalConnected && (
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
                disabled={saving || !form.title.trim() || !form.start_time}
                
              >
                {saving ? "Saving…" : isEditMode ? "Update Appointment" : "Schedule Appointment"}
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
                      {new Date(selectedEvent.start_time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}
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
                </dl>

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
                    {Object.entries(STATUS_CONFIG).map(([k, v]) => {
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