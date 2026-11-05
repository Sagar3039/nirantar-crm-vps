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
  Link2,
  Sparkles,
  ListFilter,
  CalendarCheck,
  ExternalLink,
  Code,
  Globe,
  Settings,
  SlidersHorizontal,
  MoreVertical,
  Filter,
  ArrowUpDown,
  Columns,
  CheckCircle2,
  CalendarDays,
  Layers
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import CalendarIntegrations from "@/components/calendar/CalendarIntegrations";
import CalendarSettingsTab from "@/components/settings/CalendarSettingsTab";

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
import { Switch } from "@/components/ui/switch";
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
  { id: "meeting", label: "Video Meeting", icon: Video, color: "bg-blue-500/10 text-blue-600 border-blue-500/30 dark:bg-blue-500/20 dark:text-blue-400" },
  { id: "call", label: "Phone Call", icon: Phone, color: "bg-emerald-500/10 text-emerald-600 border-emerald-500/30 dark:bg-emerald-500/20 dark:text-emerald-400" },
  { id: "in_person", label: "In-Person", icon: MapPin, color: "bg-purple-500/10 text-purple-600 border-purple-500/30 dark:bg-purple-500/20 dark:text-purple-400" },
  { id: "demo", label: "Product Demo", icon: Sparkles, color: "bg-amber-500/10 text-amber-600 border-amber-500/30 dark:bg-amber-500/20 dark:text-amber-400" },
  { id: "other", label: "General Event", icon: CalendarIcon, color: "bg-slate-500/10 text-slate-600 border-slate-500/30 dark:bg-slate-500/20 dark:text-slate-300" },
];

// GHL-style rendering: one-way calendar imports show grey; events marked "Free" upstream are dashed (they never block availability).
const eventColor = (ev, typeObj) =>
  ev?.sync_display === "muted"
    ? "bg-slate-500/10 text-slate-500 border-slate-400/40 dark:bg-slate-500/15 dark:text-slate-400"
    : cn(typeObj.color, ev?.busy === false && "border-dashed");

const STATUS_CONFIG = {
  scheduled: { label: "Scheduled", color: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 border-blue-200" },
  completed: { label: "Completed", color: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-200" },
  rescheduled: { label: "Rescheduled", color: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300 border-amber-200" },
  cancelled: { label: "Cancelled", color: "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300 border-rose-200" },
  no_show: { label: "No Show", color: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300" },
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
    if (!confirm("Are you sure you want to delete this appointment?")) return;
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

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col h-full min-h-0 bg-background overflow-hidden select-none">
        {/* ================= 1. GHL TOP TAB NAVIGATION (Matching FranNest LLC) ================= */}
        <div className="h-12 px-6 border-b border-border bg-card flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-8">
            <h1 className="text-base font-bold text-foreground">Calendars</h1>
            <div className="flex items-center gap-6 text-xs sm:text-sm font-medium">
              <button
                type="button"
                onClick={() => setGhlTab("calendar_view")}
                className={cn(
                  "py-3 border-b-2 font-semibold transition-all cursor-pointer flex items-center gap-1.5",
                  ghlTab === "calendar_view"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <span>Calendar view</span>
              </button>

              <button
                type="button"
                onClick={() => setGhlTab("appointment_list")}
                className={cn(
                  "py-3 border-b-2 font-semibold transition-all cursor-pointer flex items-center gap-1.5",
                  ghlTab === "appointment_list"
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:text-foreground"
                )}
              >
                <span>Appointment list view</span>
              </button>

              <button
                type="button"
                onClick={() => navigate(`/account/${accountId}/settings-account?tab=calendars`)}
                className="py-3 border-b-2 font-semibold transition-all cursor-pointer flex items-center gap-1.5 border-transparent text-muted-foreground hover:text-foreground"
              >
                <Settings className="w-3.5 h-3.5" />
                <span>Calendar settings</span>
              </button>
            </div>
          </div>
        </div>

        {/* ================= CALENDAR VIEW TOOLBAR (Screenshot 1) ================= */}
        {ghlTab === "calendar_view" && (
          <div className="h-12 px-6 border-b border-border/80 bg-muted/20 flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setCurrentDate(new Date())}
                className="h-8 px-3 rounded-lg text-xs font-semibold cursor-pointer"
              >
                Today
              </Button>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    if (viewMode === "week") setCurrentDate(new Date(currentDate.getTime() - 7 * 86400000));
                    else if (viewMode === "day") setCurrentDate(new Date(currentDate.getTime() - 86400000));
                    else setCurrentDate(new Date(year, month - 1, 1));
                  }}
                  className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="text-xs sm:text-sm font-bold text-foreground px-1.5 min-w-[130px] text-center">
                  {viewMode === "day"
                    ? currentDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })
                    : currentDate.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (viewMode === "week") setCurrentDate(new Date(currentDate.getTime() + 7 * 86400000));
                    else if (viewMode === "day") setCurrentDate(new Date(currentDate.getTime() + 86400000));
                    else setCurrentDate(new Date(year, month + 1, 1));
                  }}
                  className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {/* View Mode Dropdown: Month view v */}
              <Select value={viewMode} onValueChange={setViewMode}>
                <SelectTrigger className="w-32 h-8 text-xs font-semibold rounded-lg bg-background">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="month">Month view</SelectItem>
                  <SelectItem value="week">Week view</SelectItem>
                  <SelectItem value="day">Day view</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              {/* Manage view button (Screenshot 1) */}
              <Button
                variant="outline"
                size="sm"
                onClick={() => setManageViewOpen(!manageViewOpen)}
                className={cn("h-8 px-3 rounded-lg text-xs font-medium gap-1.5 cursor-pointer", manageViewOpen && "bg-muted border-primary text-primary")}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Manage view</span>
              </Button>

              {/* 3-dots dropdown menu (Screenshot 1) */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" className="h-8 w-8 p-0 rounded-lg cursor-pointer">
                    <MoreVertical className="w-4 h-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56 text-xs">
                  <DropdownMenuItem onClick={() => {
                    const origin = typeof window !== "undefined" ? window.location.origin : "";
                    window.open(`${origin}/book/${accountId || "default"}/30-min-demo`, "_blank");
                  }}>
                    <ExternalLink className="w-3.5 h-3.5 mr-2" />
                    <span>Open Public Booking Page</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => {
                    const origin = typeof window !== "undefined" ? window.location.origin : "";
                    navigator.clipboard.writeText(`${origin}/book/${accountId || "default"}/30-min-demo`);
                    toast.success("Public booking link copied!");
                  }}>
                    <Copy className="w-3.5 h-3.5 mr-2" />
                    <span>Copy Booking Link</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate(`/account/${accountId}/settings-account?tab=calendars`)}>
                    <Settings className="w-3.5 h-3.5 mr-2" />
                    <span>Calendar Settings</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>

              {/* Blue + New Button (Screenshot 1) */}
              <Button
                size="sm"
                onClick={() => handleOpenNewEvent()}
                className="h-8 px-3.5 rounded-lg text-xs font-bold gap-1 bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New</span>
              </Button>
            </div>
          </div>
        )}

        {/* ================= 2. MAIN GHL TAB VIEWS ================= */}

        {/* TAB 1: CALENDAR VIEW (Screenshot 1) */}
        {ghlTab === "calendar_view" && (
          <div className="flex-1 flex overflow-hidden">
            {/* Main Calendar Scrollable Grid */}
            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* VIEW 1: MONTH VIEW */}
              {viewMode === "month" && (
            <div className="grid grid-cols-1 xl:grid-cols-4 gap-6">
              {/* Month Grid Card */}
              <div className="xl:col-span-3 bg-card border border-border rounded-2xl shadow-xs p-5 flex flex-col min-h-[640px]">
                {/* Weekday Header */}
                <div className="grid grid-cols-7 gap-2 mb-2">
                  {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => (
                    <div
                      key={d}
                      className={cn(
                        "text-center text-xs font-bold uppercase tracking-wider py-1.5",
                        i === 0 || i === 6 ? "text-muted-foreground/60" : "text-muted-foreground"
                      )}
                    >
                      {d}
                    </div>
                  ))}
                </div>

                {/* Day Cells Grid */}
                <div className="grid grid-cols-7 gap-2 flex-1">
                  {/* Empty cells before month start */}
                  {Array.from({ length: firstDayOfWeek }).map((_, idx) => (
                    <div
                      key={`empty-${idx}`}
                      className="min-h-[100px] rounded-xl border border-transparent bg-muted/10 opacity-30"
                    />
                  ))}

                  {/* Days in current month */}
                  {days.map((dayNum) => {
                    const dayEvents = getEventsForMonthDay(dayNum);
                    const isCurrentDay =
                      dayNum === today.getDate() &&
                      month === today.getMonth() &&
                      year === today.getFullYear();

                    return (
                      <div
                        key={dayNum}
                        onClick={() => {
                          const target = new Date(year, month, dayNum);
                          handleOpenNewEvent(target);
                        }}
                        className={cn(
                          "min-h-[105px] rounded-2xl p-2 border transition-all cursor-pointer flex flex-col justify-between group",
                          isCurrentDay
                            ? "bg-primary/5 border-primary/40 shadow-xs ring-1 ring-primary/20"
                            : "border-border/70 hover:border-primary/40 hover:bg-muted/30 bg-card"
                        )}
                      >
                        {/* Top day number & quick add */}
                        <div className="flex items-center justify-between">
                          <span
                            className={cn(
                              "w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold",
                              isCurrentDay
                                ? "bg-primary text-primary-foreground shadow-xs"
                                : "text-foreground group-hover:text-primary transition-colors"
                            )}
                          >
                            {dayNum}
                          </span>

                          <span className="opacity-0 group-hover:opacity-100 text-[10px] text-muted-foreground font-semibold flex items-center gap-0.5 transition-opacity">
                            <Plus className="w-3 h-3 text-primary" />
                          </span>
                        </div>

                        {/* Events list inside cell */}
                        <div className="space-y-1 my-1 flex-1">
                          {dayEvents.slice(0, 3).map((ev) => {
                            const typeObj = EVENT_TYPES.find((t) => t.id === ev.type) || EVENT_TYPES[0];
                            const Icon = typeObj.icon;

                            return (
                              <div
                                key={ev.id}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSelectedEvent(ev);
                                  setIsDetailOpen(true);
                                }}
                                className={cn(
                                  "px-2 py-1 rounded-lg text-[11px] font-semibold border truncate flex items-center gap-1.5 transition-all shadow-2xs hover:scale-[1.02]",
                                  eventColor(ev, typeObj)
                                )}
                              >
                                <Icon className="w-3 h-3 flex-shrink-0" />
                                <span className="truncate">{ev.title}</span>
                              </div>
                            );
                          })}

                          {dayEvents.length > 3 && (
                            <p className="text-[10px] font-bold text-muted-foreground text-center">
                              +{dayEvents.length - 3} more
                            </p>
                          )}
                        </div>

                        <div />
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Right Sidebar: Upcoming & Quick Actions */}
              <div className="space-y-6">
                {/* Upcoming Schedule Card */}
                <div className="bg-card border border-border rounded-2xl p-5 shadow-xs flex flex-col">
                  <div className="flex items-center justify-between pb-3 border-b border-border mb-3">
                    <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                      <Clock className="w-4 h-4 text-primary" />
                      <span>Upcoming Appointments</span>
                    </h3>
                    <span className="text-xs font-mono font-bold bg-muted px-2 py-0.5 rounded-full text-muted-foreground">
                      {upcomingEvents.length}
                    </span>
                  </div>

                  <div className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
                    {upcomingEvents.length === 0 ? (
                      <div className="text-center py-10 text-muted-foreground space-y-2">
                        <CalendarIcon className="w-8 h-8 mx-auto opacity-30" />
                        <p className="text-xs font-semibold">No upcoming appointments</p>
                      </div>
                    ) : (
                      upcomingEvents.map((ev) => {
                        const typeObj = EVENT_TYPES.find((t) => t.id === ev.type) || EVENT_TYPES[0];
                        const Icon = typeObj.icon;

                        return (
                          <div
                            key={ev.id}
                            onClick={() => {
                              setSelectedEvent(ev);
                              setIsDetailOpen(true);
                            }}
                            className="p-3 rounded-xl border border-border hover:border-primary/50 hover:bg-muted/30 transition-all cursor-pointer space-y-2 group relative shadow-2xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <div className={cn("p-1 rounded-md border", eventColor(ev, typeObj))}>
                                  <Icon className="w-3.5 h-3.5" />
                                </div>
                                <h4 className="text-xs font-bold text-foreground truncate group-hover:text-primary transition-colors">
                                  {ev.title}
                                </h4>
                              </div>

                              {ev.status && (
                                <span className={cn("text-[9px] font-bold px-1.5 py-0.2 rounded border", STATUS_CONFIG[ev.status]?.color || "bg-muted text-muted-foreground")}>
                                  {STATUS_CONFIG[ev.status]?.label || ev.status}
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                              <Clock className="w-3 h-3" />
                              <span>{new Date(ev.start_time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                            </div>

                            {ev.contact_name && (
                              <div className="flex items-center gap-1 text-[11px] text-foreground font-semibold">
                                <User className="w-3 h-3 text-muted-foreground" />
                                <span>{ev.contact_name}</span>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Quick Booking Templates & Public Booking Links */}
                <div className="bg-card border border-border rounded-2xl p-5 shadow-xs space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-500" />
                      <span>Quick Booking Presets</span>
                    </h3>
                    <button
                      type="button"
                      onClick={() => navigate(`/account/${accountId}/settings-account?tab=calendars`)}
                      className="text-[11px] font-bold text-primary hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <span>Manage All</span>
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Predefined 1-click booking templates with shareable public pages:
                  </p>

                  <div className="grid grid-cols-1 gap-2.5">
                    {QUICK_TEMPLATES.map((tmpl, idx) => {
                      const origin = typeof window !== "undefined" ? window.location.origin : "";
                      const publicUrl = `${origin}/book/${accountId}/${tmpl.slug}`;

                      return (
                        <div
                          key={idx}
                          className="p-3 rounded-xl border border-border/80 bg-muted/20 hover:border-primary/40 text-left transition-all flex flex-col justify-between gap-2 group"
                        >
                          <div className="flex items-start justify-between">
                            <div>
                              <p className="text-xs font-bold text-foreground group-hover:text-primary transition-colors">
                                {tmpl.title}
                              </p>
                              <p className="text-[10px] text-muted-foreground">
                                {tmpl.duration} mins • {tmpl.type === "call" ? "Phone Call" : "Video Meeting"}
                              </p>
                            </div>
                            <span className="text-[10px] font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded border border-border/50">
                              /{tmpl.slug}
                            </span>
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-border/40 text-xs">
                            <button
                              type="button"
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
                              className="text-[11px] font-bold text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer"
                              title="Schedule internally inside CRM"
                            >
                              <Plus className="w-3.5 h-3.5 text-primary" />
                              <span>Schedule</span>
                            </button>

                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(publicUrl);
                                  toast.success(`Copied public link for ${tmpl.title}!`);
                                }}
                                className="p-1 text-muted-foreground hover:text-primary rounded hover:bg-muted/60 transition-colors cursor-pointer"
                                title="Copy Public Booking Link"
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => window.open(publicUrl, "_blank")}
                                className="p-1 text-primary hover:text-primary/80 rounded hover:bg-primary/10 transition-colors cursor-pointer flex items-center gap-0.5"
                                title="Open Public Booking Page"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* VIEW 2: WEEK VIEW (7 Column Hourly Time Grid) */}
          {viewMode === "week" && (
            <div className="bg-card border border-border rounded-2xl shadow-xs p-5 overflow-x-auto min-w-[800px]">
              {/* Header row with 7 days */}
              <div className="grid grid-cols-8 gap-2 border-b border-border pb-3 mb-3 text-center">
                <div className="text-xs font-bold text-muted-foreground flex items-center justify-center">Time</div>
                {currentWeekDays.map((dateObj, idx) => {
                  const isCurrent =
                    dateObj.getDate() === today.getDate() &&
                    dateObj.getMonth() === today.getMonth() &&
                    dateObj.getFullYear() === today.getFullYear();

                  return (
                    <div
                      key={idx}
                      className={cn(
                        "p-2 rounded-xl text-center space-y-0.5",
                        isCurrent ? "bg-primary/10 border border-primary/30" : "bg-muted/30"
                      )}
                    >
                      <p className="text-[11px] font-bold text-muted-foreground uppercase">
                        {dateObj.toLocaleDateString("en-US", { weekday: "short" })}
                      </p>
                      <p className={cn("text-base font-extrabold", isCurrent ? "text-primary" : "text-foreground")}>
                        {dateObj.getDate()}
                      </p>
                    </div>
                  );
                })}
              </div>

              {/* Time grid rows */}
              <div className="space-y-2">
                {HOURS.map((hour) => {
                  const timeLabel = `${hour > 12 ? hour - 12 : hour}:00 ${hour >= 12 ? "PM" : "AM"}`;

                  return (
                    <div key={hour} className="grid grid-cols-8 gap-2 min-h-[64px] items-start border-b border-border/40 pb-2">
                      <span className="text-[11px] font-mono text-muted-foreground pt-1 text-right pr-2">
                        {timeLabel}
                      </span>

                      {currentWeekDays.map((dateObj, dayIdx) => {
                        const cellEvents = allEvents.filter((ev) => {
                          const d = new Date(ev.start_time);
                          return (
                            d.getDate() === dateObj.getDate() &&
                            d.getMonth() === dateObj.getMonth() &&
                            d.getFullYear() === dateObj.getFullYear() &&
                            d.getHours() === hour
                          );
                        });

                        return (
                          <div
                            key={dayIdx}
                            onClick={() => {
                              const target = new Date(dateObj);
                              target.setHours(hour, 0, 0, 0);
                              handleOpenNewEvent(target);
                            }}
                            className="min-h-[58px] rounded-xl border border-dashed border-border/50 hover:border-primary/50 hover:bg-muted/40 p-1.5 transition-all cursor-pointer space-y-1"
                          >
                            {cellEvents.map((ev) => {
                              const typeObj = EVENT_TYPES.find((t) => t.id === ev.type) || EVENT_TYPES[0];
                              const Icon = typeObj.icon;

                              return (
                                <div
                                  key={ev.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedEvent(ev);
                                    setIsDetailOpen(true);
                                  }}
                                  className={cn(
                                    "p-1.5 rounded-lg text-xs font-bold border truncate flex items-center gap-1.5 shadow-2xs",
                                    eventColor(ev, typeObj)
                                  )}
                                >
                                  <Icon className="w-3 h-3 flex-shrink-0" />
                                  <span className="truncate">{ev.title}</span>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* VIEW 3: DAY VIEW (Focused Agenda) */}
          {viewMode === "day" && (
            <div className="bg-card border border-border rounded-2xl shadow-xs p-6 max-w-4xl mx-auto space-y-4">
              <div className="flex items-center justify-between pb-4 border-b border-border">
                <div>
                  <h3 className="text-lg font-bold text-foreground">
                    {currentDate.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                  </h3>
                  <p className="text-xs text-muted-foreground">Detailed daily appointment agenda</p>
                </div>
                <Button onClick={() => handleOpenNewEvent(currentDate)} className="rounded-xl text-xs font-bold gap-1.5">
                  <Plus className="w-4 h-4" /> Add Event for Today
                </Button>
              </div>

              <div className="space-y-3">
                {HOURS.map((hour) => {
                  const timeLabel = `${hour > 12 ? hour - 12 : hour}:00 ${hour >= 12 ? "PM" : "AM"}`;
                  const hourEvents = allEvents.filter((ev) => {
                    const d = new Date(ev.start_time);
                    return (
                      d.getDate() === currentDate.getDate() &&
                      d.getMonth() === currentDate.getMonth() &&
                      d.getFullYear() === currentDate.getFullYear() &&
                      d.getHours() === hour
                    );
                  });

                  return (
                    <div key={hour} className="flex gap-4 p-3 rounded-xl border border-border/60 hover:bg-muted/30 transition-all items-start">
                      <span className="w-20 font-mono text-xs font-bold text-muted-foreground pt-1">
                        {timeLabel}
                      </span>

                      <div className="flex-1 space-y-2">
                        {hourEvents.length === 0 ? (
                          <div
                            onClick={() => {
                              const target = new Date(currentDate);
                              target.setHours(hour, 0, 0, 0);
                              handleOpenNewEvent(target);
                            }}
                            className="text-xs text-muted-foreground/50 hover:text-primary cursor-pointer py-1 font-medium flex items-center gap-1"
                          >
                            <Plus className="w-3.5 h-3.5" /> Click to schedule at {timeLabel}
                          </div>
                        ) : (
                          hourEvents.map((ev) => {
                            const typeObj = EVENT_TYPES.find((t) => t.id === ev.type) || EVENT_TYPES[0];
                            const Icon = typeObj.icon;

                            return (
                              <div
                                key={ev.id}
                                onClick={() => {
                                  setSelectedEvent(ev);
                                  setIsDetailOpen(true);
                                }}
                                className={cn(
                                  "p-4 rounded-xl border flex items-center justify-between gap-4 cursor-pointer shadow-xs",
                                  eventColor(ev, typeObj)
                                )}
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2">
                                    <Icon className="w-4 h-4" />
                                    <h4 className="text-sm font-bold">{ev.title}{SOURCE_LABELS[ev.source] && <span className="ml-2 text-[10px] font-semibold text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full align-middle">{SOURCE_LABELS[ev.source]}</span>}</h4>
                                  </div>
                                  <p className="text-xs opacity-80">
                                    {new Date(ev.start_time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} - {new Date(ev.end_time).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} {ev.contact_name ? `• Contact: ${ev.contact_name}` : ""}
                                  </p>
                                </div>

                                <Button size="sm" variant="outline" className="rounded-lg text-xs font-bold bg-card">
                                  View Details
                                </Button>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

            </div>

            {/* Manage View Right Drawer (Screenshot 1) */}
            {manageViewOpen && (
              <div className="w-80 border-l border-border bg-card p-5 overflow-y-auto flex-shrink-0 animate-in slide-in-from-right-3 duration-150 space-y-6">
                <div className="flex items-center justify-between pb-3 border-b border-border">
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <SlidersHorizontal className="w-4 h-4 text-primary" />
                    <span>Manage view</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setManageViewOpen(false)}
                    className="p-1 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* View by type */}
                <div className="space-y-2">
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    View by type
                  </Label>
                  <div className="grid grid-cols-3 gap-1 bg-muted/50 p-1 rounded-xl text-xs">
                    {[
                      { id: "all", label: "All" },
                      { id: "appointments", label: "Appts" },
                      { id: "blocked", label: "Blocked" }
                    ].map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setViewByType(t.id)}
                        className={cn(
                          "py-1.5 rounded-lg font-semibold text-center transition-all cursor-pointer text-[11px]",
                          viewByType === t.id
                            ? "bg-card text-foreground shadow-2xs font-bold"
                            : "text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Filter Calendars Checklist */}
                <div className="space-y-2">
                  <Label className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    Calendars
                  </Label>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Search calendars..."
                      value={filterSearch}
                      onChange={(e) => setFilterSearch(e.target.value)}
                      className="w-full bg-muted/50 border border-input rounded-xl pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>

                  <div className="space-y-1.5 pt-2">
                    <div
                      onClick={() => setSelectedCalendarFilter("all")}
                      className={cn(
                        "p-2.5 rounded-xl border flex items-center justify-between cursor-pointer transition-all",
                        selectedCalendarFilter === "all"
                          ? "bg-primary/5 border-primary/40 text-primary font-bold"
                          : "border-border/60 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
                        <span className="text-xs">All Calendars</span>
                      </div>
                      {selectedCalendarFilter === "all" && <CheckCircle2 className="w-4 h-4 text-primary" />}
                    </div>

                    {allCalendarsList
                      .filter((c) => !filterSearch || c.title.toLowerCase().includes(filterSearch.toLowerCase()))
                      .map((cal) => (
                        <div
                          key={cal.slug}
                          onClick={() => setSelectedCalendarFilter(selectedCalendarFilter === cal.slug ? "all" : cal.slug)}
                          className={cn(
                            "p-2.5 rounded-xl border flex items-center justify-between cursor-pointer transition-all",
                            selectedCalendarFilter === cal.slug
                              ? "bg-primary/5 border-primary/40 text-primary font-bold"
                              : "border-border/60 hover:bg-muted/40 text-muted-foreground hover:text-foreground"
                          )}
                        >
                          <div className="flex items-center gap-2 truncate">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                            <div className="truncate text-left">
                              <p className="text-xs font-semibold truncate text-foreground">{cal.title}</p>
                              <p className="text-[10px] text-muted-foreground font-mono truncate">/{cal.slug}</p>
                            </div>
                          </div>
                          {selectedCalendarFilter === cal.slug && <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />}
                        </div>
                      ))}
                  </div>
                </div>

                <div className="pt-3 border-t border-border flex items-center justify-between text-xs">
                  <span className="text-muted-foreground font-medium">Calendar Settings</span>
                  <button
                    type="button"
                    onClick={() => navigate(`/account/${accountId}/settings-account?tab=calendars`)}
                    className="text-primary font-bold hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span>Configure</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: APPOINTMENT LIST VIEW (Matching FranNest LLC Screenshot) */}
        {ghlTab === "appointment_list" && (
          <div className="flex-1 overflow-y-auto p-6 space-y-4">
            {/* Top Heading & + New appointment Button */}
            <div className="flex items-center justify-between">
              <h2 className="text-2xl font-bold text-foreground tracking-tight">Appointments</h2>
              <Button
                onClick={() => handleOpenNewEvent()}
                className="h-9 px-4 rounded-md text-xs font-semibold gap-1.5 bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>New appointment</span>
              </Button>
            </div>

            {/* Sub-tabs Row: Upcoming | Cancelled | All | + Smart list ... Customize list */}
            <div className="flex items-center justify-between border-b border-border">
              <div className="flex items-center gap-6">
                {[
                  { id: "upcoming", label: "Upcoming" },
                  { id: "cancelled", label: "Cancelled" },
                  { id: "all", label: "All" }
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setApptListFilter(f.id)}
                    className={cn(
                      "pb-2.5 text-sm font-medium transition-all cursor-pointer border-b-2 -mb-[1px]",
                      apptListFilter === f.id
                        ? "border-blue-600 text-blue-600 font-semibold"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {f.label}
                  </button>
                ))}

                <button
                  type="button"
                  onClick={() => toast.info("Smart list created from current filter")}
                  className="pb-2.5 text-sm font-medium text-muted-foreground hover:text-foreground flex items-center gap-1 cursor-pointer transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Smart list</span>
                </button>
              </div>

              <button
                type="button"
                onClick={() => toast.info("Customize list view")}
                className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer transition-colors pb-2.5"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
                <span>Customize list</span>
              </button>
            </div>

            {/* Actions & Filters Row */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-2">
                {/* Advanced filters ( 1 ) */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 px-3 rounded-md text-xs font-medium gap-1.5 bg-background border-border text-foreground hover:bg-muted cursor-pointer shadow-2xs">
                      <Filter className="w-3.5 h-3.5 text-muted-foreground" />
                      <span>Advanced filters ( 1 )</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-52 text-xs">
                    <DropdownMenuItem onClick={() => setViewByType("all")}>All Appointment Types</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setViewByType("appointments")}>Scheduled Meetings Only</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setViewByType("blocked")}>Blocked Time Only</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                {/* Sort by ( 1 ) */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 px-3 rounded-md text-xs font-medium gap-1.5 bg-background border-border text-foreground hover:bg-muted cursor-pointer shadow-2xs">
                      <ArrowUpDown className="w-3.5 h-3.5 text-muted-foreground" />
                      <span>Sort by ( 1 )</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-52 text-xs">
                    <DropdownMenuItem onClick={() => setApptSortBy("time_asc")}>Appointment time (Soonest)</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setApptSortBy("time_desc")}>Appointment time (Latest)</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => setApptSortBy("title")}>Title (A to Z)</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              <div className="flex items-center gap-2">
                {/* Search input: Search by title */}
                <div className="relative w-64 sm:w-72">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={filterSearch}
                    onChange={(e) => setFilterSearch(e.target.value)}
                    placeholder="Search by title"
                    className="w-full h-8 bg-background border border-input rounded-md pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-blue-600 shadow-2xs"
                  />
                  {filterSearch && (
                    <button
                      type="button"
                      onClick={() => setFilterSearch("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Manage columns */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="outline" size="sm" className="h-8 px-3 rounded-md text-xs font-medium gap-1.5 bg-background border-border text-foreground hover:bg-muted cursor-pointer shadow-2xs">
                      <Columns className="w-3.5 h-3.5 text-muted-foreground" />
                      <span>Manage columns</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48 text-xs">
                    <DropdownMenuItem className="font-semibold text-muted-foreground">Visible Columns</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem>✓ Title</DropdownMenuItem>
                    <DropdownMenuItem>✓ Contact</DropdownMenuItem>
                    <DropdownMenuItem>✓ Status</DropdownMenuItem>
                    <DropdownMenuItem>✓ Appointment time</DropdownMenuItem>
                    <DropdownMenuItem>✓ Calendar</DropdownMenuItem>
                    <DropdownMenuItem>✓ Appointment owner</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {/* Table & Exact GHL Empty State */}
            <div className="bg-card border border-border rounded-xl shadow-xs overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/40 border-b border-border text-muted-foreground font-semibold text-[11px]">
                    <tr>
                      <th className="px-5 py-3 w-12 font-medium">#</th>
                      <th className="px-5 py-3 font-medium">Title</th>
                      <th className="px-5 py-3 font-medium">Contact</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 font-medium">Appointment time</th>
                      <th className="px-5 py-3 font-medium">Calendar</th>
                      <th className="px-5 py-3 font-medium">Appointment owner</th>
                      <th className="px-4 py-3 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {filteredAppts.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-24 text-center">
                          <div className="max-w-md mx-auto space-y-4">
                            {/* Exact GHL Desk Calendar Illustration */}
                            <div className="w-44 h-28 mx-auto flex items-center justify-center">
                              <svg viewBox="0 0 160 120" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full drop-shadow-xs">
                                {/* Pen cup on left */}
                                <rect x="24" y="55" width="22" height="34" rx="3" stroke="#94a3b8" strokeWidth="1.5" fill="#f8fafc" />
                                <line x1="29" y1="55" x2="29" y2="89" stroke="#cbd5e1" strokeWidth="1" strokeDasharray="2 2" />
                                <line x1="39" y1="55" x2="39" y2="89" stroke="#cbd5e1" strokeWidth="1" strokeDasharray="2 2" />
                                {/* Pens / pencils */}
                                <path d="M28 55 L24 35 L28 35 L30 55" stroke="#64748b" strokeWidth="1.5" fill="#e2e8f0" />
                                <path d="M34 55 L38 28 L42 30 L37 55" stroke="#64748b" strokeWidth="1.5" fill="#e2e8f0" />
                                <path d="M40 55 L46 40 L44 38 L38 55" stroke="#64748b" strokeWidth="1.5" fill="#e2e8f0" />
                                {/* Desk Calendar Stand Base */}
                                <polygon points="54,92 126,92 132,97 48,97" fill="#0f172a" />
                                {/* Desk Calendar Body */}
                                <rect x="54" y="34" width="72" height="58" rx="4" stroke="#0f172a" strokeWidth="2" fill="#ffffff" />
                                {/* Spiral rings */}
                                <circle cx="68" cy="34" r="3.5" stroke="#0f172a" strokeWidth="1.5" fill="#f1f5f9" />
                                <circle cx="80" cy="34" r="3.5" stroke="#0f172a" strokeWidth="1.5" fill="#f1f5f9" />
                                <circle cx="92" cy="34" r="3.5" stroke="#0f172a" strokeWidth="1.5" fill="#f1f5f9" />
                                <circle cx="104" cy="34" r="3.5" stroke="#0f172a" strokeWidth="1.5" fill="#f1f5f9" />
                                <circle cx="116" cy="34" r="3.5" stroke="#0f172a" strokeWidth="1.5" fill="#f1f5f9" />
                                {/* Calendar grid lines / marks */}
                                <line x1="62" y1="50" x2="118" y2="50" stroke="#e2e8f0" strokeWidth="1.2" />
                                <line x1="62" y1="63" x2="118" y2="63" stroke="#e2e8f0" strokeWidth="1.2" />
                                <line x1="62" y1="76" x2="118" y2="76" stroke="#e2e8f0" strokeWidth="1.2" />
                                <line x1="80" y1="42" x2="80" y2="86" stroke="#e2e8f0" strokeWidth="1.2" />
                                <line x1="100" y1="42" x2="100" y2="86" stroke="#e2e8f0" strokeWidth="1.2" />
                                {/* Cross mark */}
                                <path d="M70 56 L76 62 M76 56 L70 62" stroke="#94a3b8" strokeWidth="1.2" />
                                {/* Sticky note on right */}
                                <rect x="132" y="46" width="16" height="22" rx="1.5" stroke="#94a3b8" strokeWidth="1.2" fill="#fef08a" />
                                <line x1="135" y1="53" x2="145" y2="53" stroke="#d97706" strokeWidth="1" />
                                <line x1="135" y1="58" x2="143" y2="58" stroke="#d97706" strokeWidth="1" />
                              </svg>
                            </div>

                            <div className="space-y-1">
                              <p className="text-base font-bold text-foreground">
                                {apptListFilter === "upcoming"
                                  ? "No upcoming appointments"
                                  : apptListFilter === "cancelled"
                                  ? "No cancelled appointments"
                                  : "No appointments found"}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                {apptListFilter === "upcoming"
                                  ? "You don't have any upcoming appointments right now."
                                  : apptListFilter === "cancelled"
                                  ? "You don't have any cancelled appointments right now."
                                  : "You don't have any appointments right now."}
                              </p>
                            </div>

                            {apptListFilter !== "all" ? (
                              <Button
                                size="sm"
                                onClick={() => setApptListFilter("all")}
                                className="h-9 px-4 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer"
                              >
                                See all appointments
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                onClick={() => handleOpenNewEvent()}
                                className="h-9 px-4 rounded-md text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white shadow-xs cursor-pointer"
                              >
                                + New appointment
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ) : (
                      filteredAppts.map((appt, idx) => {
                        const typeObj = EVENT_TYPES.find((t) => t.id === appt.type) || EVENT_TYPES[0];
                        const Icon = typeObj.icon;
                        const statusObj = STATUS_CONFIG[appt.status] || STATUS_CONFIG.scheduled;
                        const startTime = appt.start_time ? new Date(appt.start_time) : null;
                        const calendarName = appt.calendar_title || appt.calendar_slug || (appt.source ? SOURCE_LABELS[appt.source] : "General Calendar");
                        const ownerEmail = appt.assigned_to || auth.currentUser?.email || "FranNest Host";
                        const ownerInitial = ownerEmail.charAt(0).toUpperCase();

                        return (
                          <tr
                            key={appt.id || idx}
                            onClick={() => {
                              setSelectedEvent(appt);
                              setIsDetailOpen(true);
                            }}
                            className="hover:bg-muted/30 transition-colors cursor-pointer group"
                          >
                            <td className="px-5 py-3.5 font-mono text-[11px] text-muted-foreground">
                              {idx + 1}
                            </td>
                            <td className="px-5 py-3.5 font-bold text-foreground">
                              <div className="flex items-center gap-2">
                                <span className={cn("p-1.5 rounded-lg border shrink-0", eventColor(appt, typeObj))}>
                                  <Icon className="w-3.5 h-3.5" />
                                </span>
                                <div>
                                  <p className="font-semibold text-foreground group-hover:text-primary transition-colors">{appt.title}</p>
                                  {appt.location && <p className="text-[10px] text-muted-foreground">{appt.location}</p>}
                                </div>
                              </div>
                            </td>
                            <td className="px-5 py-3.5">
                              <div>
                                <p className="font-bold text-foreground">{appt.contact_name || "—"}</p>
                                {appt.contact_email && <p className="text-[10px] text-muted-foreground font-mono">{appt.contact_email}</p>}
                              </div>
                            </td>
                            <td className="px-5 py-3.5">
                              <span className={cn("px-2.5 py-0.5 rounded-full text-[10px] font-bold border inline-block", statusObj.color)}>
                                {statusObj.label}
                              </span>
                            </td>
                            <td className="px-5 py-3.5 text-foreground font-medium">
                              {startTime ? (
                                <div>
                                  <p className="font-semibold">{startTime.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</p>
                                  <p className="text-[10px] text-muted-foreground font-mono">
                                    {startTime.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                                  </p>
                                </div>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td className="px-5 py-3.5">
                              <span className="px-2 py-0.5 rounded-lg bg-muted text-[11px] font-medium border border-border/60 text-muted-foreground">
                                {calendarName}
                              </span>
                            </td>
                            <td className="px-5 py-3.5">
                              <div className="flex items-center gap-2">
                                <span className="w-6 h-6 rounded-full bg-primary/10 text-primary font-bold text-[10px] flex items-center justify-center shrink-0 border border-primary/20">
                                  {ownerInitial}
                                </span>
                                <span className="text-xs text-muted-foreground truncate max-w-[140px]" title={ownerEmail}>
                                  {ownerEmail.split("@")[0]}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3.5 text-right">
                              <div className="flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => handleEditEvent(appt)}
                                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                                  title="Edit appointment"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                {!isReadOnlySource(appt.source) && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteAppointment(appt.id)}
                                    className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors cursor-pointer"
                                    title="Delete appointment"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: CALENDAR SETTINGS (Fallback if accessed directly) */}
        {ghlTab === "calendar_settings" && (
          <div className="flex-1 overflow-y-auto p-6 max-w-6xl mx-auto w-full">
            <CalendarSettingsTab accountId={accountId} />
          </div>
        )}

        {/* ================= MODAL: EMBED CALENDAR WIDGET ================= */}
        <Dialog open={embedModalOpen} onOpenChange={setEmbedModalOpen}>
          <DialogContent className="sm:max-w-[550px] rounded-2xl">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <Code className="w-5 h-5 text-primary" />
                <span>Embed Booking Calendar</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Embed <b>{selectedEmbedCal?.title}</b> directly into your website, landing page, WordPress, or GoHighLevel funnel.
              </DialogDescription>
            </DialogHeader>

            {selectedEmbedCal && (
              <div className="space-y-4 py-2">
                <div className="space-y-2">
                  <Label className="text-xs font-bold">1. Inline iFrame Embed Code</Label>
                  <div className="relative">
                    <pre className="p-3 rounded-xl bg-slate-900 text-slate-100 font-mono text-[11px] overflow-x-auto whitespace-pre-wrap">
                      {`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`}
                    </pre>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        navigator.clipboard.writeText(`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`);
                        toast.success("iFrame code copied to clipboard!");
                      }}
                      className="absolute top-2 right-2 h-7 px-2.5 rounded-lg text-xs font-bold gap-1"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </Button>
                  </div>
                </div>

                <div className="space-y-2">
                  <Label className="text-xs font-bold">2. Direct Booking URL</Label>
                  <div className="flex items-center gap-2">
                    <Input readOnly value={selectedEmbedCal.shareUrl} className="h-9 text-xs font-mono" />
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard.writeText(selectedEmbedCal.shareUrl);
                        toast.success("Link copied!");
                      }}
                      className="h-9 rounded-xl text-xs font-bold shrink-0"
                    >
                      <Copy className="w-3.5 h-3.5" />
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
          <DialogContent className="sm:max-w-[500px] rounded-2xl">
            <form onSubmit={handleCreateCustomCalendar}>
              <DialogHeader>
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <CalendarCheck className="w-5 h-5 text-primary" />
                  <span>Create Booking Calendar</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Create a new bookable calendar link with custom meeting duration, location, and description.
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">Calendar Name *</Label>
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
                  <Label className="text-xs font-bold">URL Slug *</Label>
                  <div className="flex items-center">
                    <span className="h-9 px-2.5 rounded-l-xl bg-muted border border-r-0 border-border text-[11px] font-mono text-muted-foreground flex items-center">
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
                    <Label className="text-xs font-bold">Duration (Minutes)</Label>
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
                    <Label className="text-xs font-bold">Meeting Type</Label>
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
                  <Label className="text-xs font-bold">Location Details</Label>
                  <Input
                    placeholder="e.g. Google Meet link or phone number"
                    value={calForm.location}
                    onChange={(e) => setCalForm({ ...calForm, location: e.target.value })}
                    className="h-9 text-xs rounded-xl"
                  />
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">Description</Label>
                  <Textarea
                    rows={2}
                    placeholder="Provide context for attendees about what this meeting will cover..."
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
                  className="rounded-xl font-bold bg-primary text-primary-foreground"
                >
                  {savingCal ? "Creating..." : "Create Calendar"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>

        {/* ================= MODAL: CREATE CALENDAR GROUP ================= */}
        <Dialog open={createGroupModalOpen} onOpenChange={setCreateGroupModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-2xl">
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
                <DialogTitle className="text-base font-bold flex items-center gap-2">
                  <Layers className="w-5 h-5 text-primary" />
                  <span>Create Calendar Group</span>
                </DialogTitle>
                <DialogDescription className="text-xs">
                  Create a shared team group to bundle multiple booking calendars under one URL.
                </DialogDescription>
              </DialogHeader>

              <div className="grid gap-4 py-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">Group Name *</Label>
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
                  <Label className="text-xs font-bold">URL Slug *</Label>
                  <div className="flex items-center">
                    <span className="h-9 px-2.5 rounded-l-xl bg-muted border border-r-0 border-border text-[11px] font-mono text-muted-foreground flex items-center">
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
                  <Label className="text-xs font-bold">Description</Label>
                  <Textarea
                    rows={2}
                    placeholder="Describe the purpose of this group..."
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
                  className="rounded-xl font-bold bg-primary text-primary-foreground"
                >
                  Create Group
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
        <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
          <DialogContent className="sm:max-w-[500px] rounded-2xl">
            <DialogHeader>
              <DialogTitle className="text-base font-bold flex items-center gap-2">
                <CalendarCheck className="w-5 h-5 text-primary" />
                <span>{isEditMode ? "Edit Appointment" : "New Appointment"}</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Schedule a meeting, phone call, or client consultation.
              </DialogDescription>
            </DialogHeader>

            {/* Quick Public Link Helper Banner */}
            <div className="p-2.5 rounded-xl bg-primary/5 border border-primary/20 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 truncate">
                <Globe className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="text-[11px] text-muted-foreground truncate font-mono">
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
                className="h-7 px-2 text-[11px] font-bold text-primary hover:bg-primary/10 gap-1 cursor-pointer shrink-0"
              >
                <ExternalLink className="w-3 h-3" /> View Public Page
              </Button>
            </div>

            <div className="grid gap-4 py-2">
              {/* Event Title */}
              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Appointment Title *</Label>
                <Input
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  placeholder="e.g. Discovery Call with Sagar"
                  className="rounded-xl text-xs font-medium"
                />
              </div>

              {/* Start & End Times */}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">Start Time *</Label>
                  <Input
                    type="datetime-local"
                    value={form.start_time}
                    onChange={(e) => setForm({ ...form, start_time: e.target.value })}
                    className="rounded-xl text-xs font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-bold">End Time</Label>
                  <Input
                    type="datetime-local"
                    value={form.end_time}
                    onChange={(e) => setForm({ ...form, end_time: e.target.value })}
                    className="rounded-xl text-xs font-mono"
                  />
                </div>
              </div>

              {/* Contact Link */}
              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Contact (CRM Lead / Client)</Label>
                <Select
                  value={form.contact_id || "none"}
                  onValueChange={(val) => setForm({ ...form, contact_id: val === "none" ? "" : val })}
                >
                  <SelectTrigger className="rounded-xl text-xs">
                    <SelectValue placeholder="Select contact..." />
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
                  <Label className="text-xs font-bold">Event Type</Label>
                  <Select
                    value={form.type}
                    onValueChange={(val) => setForm({ ...form, type: val })}
                  >
                    <SelectTrigger className="rounded-xl text-xs">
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
                  <Label className="text-xs font-bold">Status</Label>
                  <Select
                    value={form.status}
                    onValueChange={(val) => setForm({ ...form, status: val })}
                  >
                    <SelectTrigger className="rounded-xl text-xs">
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
                <Label className="text-xs font-bold">Location or Meeting Link</Label>
                <Input
                  value={form.location}
                  onChange={(e) => setForm({ ...form, location: e.target.value })}
                  placeholder="e.g. Google Meet, Zoom link, or Office address"
                  className="rounded-xl text-xs"
                />
              </div>

              {/* Agenda / Description */}
              <div className="space-y-1.5">
                <Label className="text-xs font-bold">Agenda & Description</Label>
                <Textarea
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Meeting agenda, discussion topics, preparation notes..."
                  rows={2}
                  className="rounded-xl text-xs resize-none"
                />
              </div>

              {/* Google Calendar Sync Option */}
              {gcalConnected && (
                <label className="flex items-center gap-2 text-xs font-semibold text-foreground cursor-pointer select-none bg-blue-50/60 dark:bg-blue-950/40 p-2.5 rounded-xl border border-blue-100 dark:border-blue-900">
                  <input
                    type="checkbox"
                    checked={syncToGoogle}
                    onChange={(e) => setSyncToGoogle(e.target.checked)}
                    className="rounded text-primary h-4 w-4 border-input cursor-pointer"
                  />
                  <CalendarIcon className="w-3.5 h-3.5 text-blue-600" />
                  <span>Write this appointment to your connected calendar</span>
                </label>
              )}
            </div>

            <DialogFooter className="gap-2">
              <Button
                variant="outline"
                onClick={() => setIsModalOpen(false)}
                className="rounded-xl text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSaveAppointment}
                disabled={saving || !form.title.trim() || !form.start_time}
                className="rounded-xl text-xs font-bold bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {saving ? "Saving..." : isEditMode ? "Update Appointment" : "Confirm & Schedule"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* ================= 4. MODAL: APPOINTMENT DETAILS DRAWER ================= */}
        {isDetailOpen && selectedEvent && (
          <div className="fixed inset-0 bg-black/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
            <div className="bg-card border border-border rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
              <div className="flex items-start justify-between pb-3 border-b border-border">
                <div className="space-y-1 min-w-0">
                  <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded-full border", EVENT_TYPES.find((t) => t.id === selectedEvent.type)?.color || "bg-muted")}>
                    {EVENT_TYPES.find((t) => t.id === selectedEvent.type)?.label || selectedEvent.type}
                  </span>
                  <h3 className="text-base font-extrabold text-foreground truncate">{selectedEvent.title}</h3>
                </div>
                <button
                  onClick={() => setIsDetailOpen(false)}
                  className="p-1 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Date, Time & Location */}
              <div className="space-y-2.5 bg-muted/20 p-3.5 rounded-xl border border-border/60 text-xs">
                <div className="flex items-center gap-2 text-foreground font-semibold">
                  <Clock className="w-4 h-4 text-primary" />
                  <span>
                    {new Date(selectedEvent.start_time).toLocaleString([], { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                  </span>
                </div>

                {selectedEvent.location && (
                  <div className="flex items-center gap-2 text-foreground">
                    <MapPin className="w-4 h-4 text-purple-500" />
                    <span>{selectedEvent.location}</span>
                  </div>
                )}

                {selectedEvent.contact_name && (
                  <div className="flex items-center gap-2 text-foreground">
                    <User className="w-4 h-4 text-blue-500" />
                    <span>Contact: <strong>{selectedEvent.contact_name}</strong></span>
                  </div>
                )}
              </div>

              {/* Description */}
              {selectedEvent.description && (
                <div className="space-y-1">
                  <Label className="text-[11px] font-bold text-muted-foreground">Agenda / Notes</Label>
                  <p className="text-xs text-foreground bg-muted/40 p-3 rounded-xl whitespace-pre-wrap leading-relaxed">
                    {selectedEvent.description}
                  </p>
                </div>
              )}

              {/* Status Switcher Buttons */}
              <div className="space-y-1.5 pt-1">
                <Label className="text-[11px] font-bold text-muted-foreground">Update Status</Label>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {Object.entries(STATUS_CONFIG).map(([k, v]) => {
                    const isCurrent = selectedEvent.status === k;
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => handleUpdateStatus(selectedEvent.id, k)}
                        className={cn(
                          "px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all cursor-pointer",
                          isCurrent
                            ? `${v.color} shadow-xs ring-1 ring-primary/30`
                            : "bg-muted/40 text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {v.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center justify-between pt-3 border-t border-border">
                <div className="flex items-center gap-2">
                  {!isReadOnlySource(selectedEvent.source) && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleEditEvent(selectedEvent)}
                      className="rounded-xl text-xs font-bold gap-1"
                    >
                      <Edit2 className="w-3.5 h-3.5" /> Edit
                    </Button>
                  )}

                  {!isReadOnlySource(selectedEvent.source) && (
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={() => handleDeleteAppointment(selectedEvent.id)}
                      className="rounded-xl text-xs font-bold gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </Button>
                  )}
                </div>

                <Button
                  size="sm"
                  onClick={() => setIsDetailOpen(false)}
                  className="rounded-xl text-xs font-bold"
                >
                  Done
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}