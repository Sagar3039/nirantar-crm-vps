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
  CalendarCheck
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import GoogleCalendarSync from "@/components/calendar/GoogleCalendarSync";
import { createGoogleCalendarEvent, getStoredGoogleCalendarToken } from "@/lib/googleCalendarService";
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

const STATUS_CONFIG = {
  scheduled: { label: "Scheduled", color: "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300 border-blue-200" },
  completed: { label: "Completed", color: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-200" },
  rescheduled: { label: "Rescheduled", color: "bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-300 border-amber-200" },
  cancelled: { label: "Cancelled", color: "bg-rose-50 text-rose-700 dark:bg-rose-950 dark:text-rose-300 border-rose-200" },
  no_show: { label: "No Show", color: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-300" },
};

const QUICK_TEMPLATES = [
  { title: "15-Min Discovery Call", duration: 15, type: "call", desc: "Introductory discovery discussion on business goals and requirements." },
  { title: "30-Min Product Demo", duration: 30, type: "meeting", desc: "Live walkthrough of Nirantar CRM features, pipelines, and automations." },
  { title: "45-Min Strategy Session", duration: 45, type: "meeting", desc: "Deep dive consulting and workflow implementation planning." },
  { title: "60-Min Quarterly Review", duration: 60, type: "in_person", desc: "Account quarterly performance review and milestones roadmap." },
];

export default function AccountCalendars() {
  const { accountId } = useParams();
  const navigate = useNavigate();

  const [appointments, setAppointments] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [staffList, setStaffList] = useState([]);
  const [loading, setLoading] = useState(true);

  // View state: 'month' | 'week' | 'day' | 'agenda' | 'booking_links'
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

  // Google sync state
  const [gcalEvents, setGcalEvents] = useState([]);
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

  const today = new Date();

  useEffect(() => {
    fetchData();
  }, [accountId]);

  const fetchData = async () => {
    setLoading(true);
    try {
      const [apptsRes, contactsRes, usersRes] = await Promise.all([
        _getDocs("Appointment", { sub_account_id: accountId }),
        _getDocs("Contact", { sub_account_id: accountId }),
        _getDocs("User", { account_id: accountId }).catch(() => [])
      ]);
      setAppointments(apptsRes || []);
      setContacts(contactsRes || []);
      setStaffList(usersRes || []);
    } catch (err) {
      console.error("Failed to load calendar data:", err);
      toast.error("Failed to load appointments");
    } finally {
      setLoading(false);
    }
  };

  // Google calendar events normalizer
  const normalizeGcalEvent = (ev) => {
    let startTime = ev.start?.dateTime;
    if (!startTime && ev.start?.date) {
      startTime = `${ev.start.date}T00:00:00`;
    }
    let endTime = ev.end?.dateTime;
    if (!endTime && ev.end?.date) {
      endTime = `${ev.end.date}T23:59:59`;
    }

    const attendeesNames = (ev.attendees || [])
      .map((a) => a.displayName || a.email)
      .filter(Boolean)
      .join(", ");

    return {
      id: `gcal_${ev.id}`,
      title: ev.summary || "(Google Event)",
      description: ev.description || "",
      start_time: startTime || new Date().toISOString(),
      end_time: endTime || new Date().toISOString(),
      location: ev.location || (ev.hangoutLink ? "Google Meet" : ""),
      type: ev.hangoutLink ? "meeting" : "other",
      contact_name: attendeesNames || "",
      source: "google",
      status: "scheduled",
      htmlLink: ev.htmlLink,
      hangoutLink: ev.hangoutLink
    };
  };

  const allEvents = useMemo(() => {
    const local = appointments || [];
    const gcal = (gcalEvents || []).map(normalizeGcalEvent);
    const merged = [...local, ...gcal];

    return merged.filter((ev) => {
      if (typeFilter !== "all" && ev.type !== typeFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const corpus = `${ev.title || ""} ${ev.contact_name || ""} ${ev.location || ""} ${ev.description || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [appointments, gcalEvents, typeFilter, searchQuery]);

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
      start_time: event.start_time?.slice(0, 16) || "",
      end_time: event.end_time?.slice(0, 16) || "",
      location: event.location || "",
      type: event.type || "meeting",
      status: event.status || "scheduled",
      assigned_to: event.assigned_to || ""
    });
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
        updated_at: new Date().toISOString()
      };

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

      // Sync with Google Calendar if enabled
      if (gcalConnected && syncToGoogle) {
        const stored = getStoredGoogleCalendarToken();
        if (stored?.token) {
          try {
            await createGoogleCalendarEvent(stored.token, {
              title: form.title.trim(),
              description: form.description,
              start_time: form.start_time,
              end_time: form.end_time,
              location: form.location,
              attendees: contact?.email ? [contact.email] : []
            });
            toast.success("Event synced to Google Calendar!");
          } catch (gErr) {
            console.warn("Failed to sync to Google Calendar:", gErr);
            toast.error(`Saved to CRM, but Google Calendar sync failed: ${gErr.message}`);
          }
        }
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

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col h-full min-h-0 bg-background overflow-hidden select-none">
        {/* ================= 1. CALENDAR TOP NAVIGATION HEADER ================= */}
        <div className="h-14 px-6 border-b border-border bg-card flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 bg-blue-600 rounded-xl flex items-center justify-center text-white shadow-xs">
                <CalendarIcon className="w-4 h-4" />
              </div>
              <h1 className="text-base font-extrabold text-foreground tracking-tight">
                Calendar & Appointments
              </h1>
            </div>

            {/* Date Navigation Bar */}
            <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  if (viewMode === "week") {
                    setCurrentDate(new Date(currentDate.getTime() - 7 * 86400000));
                  } else if (viewMode === "day") {
                    setCurrentDate(new Date(currentDate.getTime() - 86400000));
                  } else {
                    setCurrentDate(new Date(year, month - 1, 1));
                  }
                }}
                className="p-1.5 hover:bg-card rounded-lg text-muted-foreground hover:text-foreground transition-all cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setCurrentDate(new Date())}
                className="px-2.5 py-1 text-xs font-bold text-foreground hover:bg-card rounded-lg transition-all cursor-pointer"
              >
                Today
              </button>

              <button
                type="button"
                onClick={() => {
                  if (viewMode === "week") {
                    setCurrentDate(new Date(currentDate.getTime() + 7 * 86400000));
                  } else if (viewMode === "day") {
                    setCurrentDate(new Date(currentDate.getTime() + 86400000));
                  } else {
                    setCurrentDate(new Date(year, month + 1, 1));
                  }
                }}
                className="p-1.5 hover:bg-card rounded-lg text-muted-foreground hover:text-foreground transition-all cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {/* Current Period Label */}
            <span className="text-sm font-bold text-foreground">
              {viewMode === "day"
                ? currentDate.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })
                : currentDate.toLocaleDateString("en-US", { month: "long", year: "numeric" })}
            </span>
          </div>

          {/* View Mode Pills & Action Button */}
          <div className="flex items-center gap-3">
            {/* View Switcher Pills */}
            <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-xl">
              {[
                { id: "month", label: "Month" },
                { id: "week", label: "Week" },
                { id: "day", label: "Day" },
                { id: "agenda", label: "Agenda" },
                { id: "booking_links", label: "Booking Links" }
              ].map((v) => {
                const isActive = viewMode === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => setViewMode(v.id)}
                    className={cn(
                      "px-3 py-1.5 text-xs font-semibold rounded-lg transition-all cursor-pointer",
                      isActive
                        ? "bg-card text-foreground shadow-xs font-bold"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>

            {/* Type Filter */}
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-36 h-9 text-xs font-medium rounded-xl border-input">
                <SelectValue placeholder="All Event Types" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Event Types</SelectItem>
                {EVENT_TYPES.map((t) => (
                  <SelectItem key={t.id} value={t.id}>{t.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* Primary New Event Button */}
            <Button
              onClick={() => handleOpenNewEvent()}
              className="h-9 px-4 rounded-xl text-xs font-bold gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Appointment</span>
            </Button>
          </div>
        </div>

        {/* ================= 2. MAIN CALENDAR BODY ================= */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Google Calendar Sync Banner */}
          <GoogleCalendarSync
            subAccountId={accountId}
            onEvents={setGcalEvents}
            onConnectedChange={setGcalConnected}
          />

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
                                  typeObj.color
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
                                <div className={cn("p-1 rounded-md border", typeObj.color)}>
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

                {/* Quick Booking Templates */}
                <div className="bg-card border border-border rounded-2xl p-5 shadow-xs space-y-3">
                  <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-amber-500" />
                    <span>Quick Booking Presets</span>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    1-Click to schedule predefined appointments:
                  </p>

                  <div className="grid grid-cols-1 gap-2">
                    {QUICK_TEMPLATES.map((tmpl, idx) => (
                      <button
                        key={idx}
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
                        className="p-2.5 rounded-xl border border-border/80 bg-muted/20 hover:bg-muted hover:border-primary/40 text-left transition-all cursor-pointer flex items-center justify-between group"
                      >
                        <div>
                          <p className="text-xs font-bold text-foreground group-hover:text-primary transition-colors">
                            {tmpl.title}
                          </p>
                          <p className="text-[10px] text-muted-foreground">{tmpl.duration} mins • {tmpl.type}</p>
                        </div>
                        <Plus className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary" />
                      </button>
                    ))}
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
                                    typeObj.color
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
                                  typeObj.color
                                )}
                              >
                                <div className="space-y-1">
                                  <div className="flex items-center gap-2">
                                    <Icon className="w-4 h-4" />
                                    <h4 className="text-sm font-bold">{ev.title}</h4>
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

          {/* VIEW 4: AGENDA / TABLE VIEW */}
          {viewMode === "agenda" && (
            <div className="bg-card border border-border rounded-2xl shadow-xs overflow-hidden">
              <div className="p-4 border-b border-border flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ListFilter className="w-4 h-4 text-primary" />
                  <h3 className="text-sm font-bold text-foreground">Appointments Master List</h3>
                  <span className="text-xs font-mono font-bold bg-muted px-2 py-0.5 rounded-full text-muted-foreground">
                    {allEvents.length} total
                  </span>
                </div>

                <div className="relative w-64">
                  <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search appointments..."
                    className="w-full bg-muted/60 border border-input rounded-xl pl-8 pr-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/40 border-b border-border text-muted-foreground font-bold uppercase text-[10px] tracking-wider">
                    <tr>
                      <th className="px-5 py-3">Event Title</th>
                      <th className="px-4 py-3">Type</th>
                      <th className="px-4 py-3">Contact</th>
                      <th className="px-4 py-3">Date & Time</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {allEvents.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-12 text-muted-foreground">
                          No appointments found
                        </td>
                      </tr>
                    ) : (
                      allEvents.map((ev) => {
                        const typeObj = EVENT_TYPES.find((t) => t.id === ev.type) || EVENT_TYPES[0];
                        const Icon = typeObj.icon;

                        return (
                          <tr
                            key={ev.id}
                            onClick={() => {
                              setSelectedEvent(ev);
                              setIsDetailOpen(true);
                            }}
                            className="hover:bg-muted/40 transition-colors cursor-pointer"
                          >
                            <td className="px-5 py-3.5 font-bold text-foreground">
                              <div className="flex items-center gap-2">
                                <Icon className="w-4 h-4 text-primary" />
                                <span>{ev.title}</span>
                              </div>
                            </td>
                            <td className="px-4 py-3.5">
                              <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold border", typeObj.color)}>
                                {typeObj.label}
                              </span>
                            </td>
                            <td className="px-4 py-3.5 font-medium text-foreground">
                              {ev.contact_name || "—"}
                            </td>
                            <td className="px-4 py-3.5 font-mono text-muted-foreground">
                              {new Date(ev.start_time).toLocaleString([], { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                            </td>
                            <td className="px-4 py-3.5">
                              <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold border", STATUS_CONFIG[ev.status]?.color || "bg-muted text-muted-foreground")}>
                                {STATUS_CONFIG[ev.status]?.label || ev.status || "Scheduled"}
                              </span>
                            </td>
                            <td className="px-5 py-3.5 text-right">
                              <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => handleEditEvent(ev)}
                                  className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
                                  title="Edit"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                {ev.source !== "google" && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteAppointment(ev.id)}
                                    className="p-1.5 rounded-lg hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                                    title="Delete"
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
          )}

          {/* VIEW 5: SHAREABLE BOOKING LINKS */}
          {viewMode === "booking_links" && (
            <div className="bg-card border border-border rounded-2xl shadow-xs p-6 space-y-6 max-w-4xl mx-auto">
              <div className="flex items-center justify-between pb-4 border-b border-border">
                <div>
                  <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                    <Link2 className="w-4 h-4 text-primary" />
                    <span>Public Scheduling & Booking Links</span>
                  </h3>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    Share your calendar link with leads and clients to let them book appointments directly into your CRM.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  {
                    title: "15-Minute Intro Discovery",
                    slug: "15-min-discovery",
                    desc: "Quick introduction call to qualify new leads and understand pain points.",
                    duration: "15 mins",
                    type: "Phone Call"
                  },
                  {
                    title: "30-Minute Product Demo",
                    slug: "30-min-demo",
                    desc: "Comprehensive product demonstration of Nirantar CRM features.",
                    duration: "30 mins",
                    type: "Video Meeting"
                  },
                  {
                    title: "45-Minute Strategy Consulting",
                    slug: "45-min-strategy",
                    desc: "In-depth consultation for onboarding, custom automations, and pipelines.",
                    duration: "45 mins",
                    type: "Video Meeting"
                  },
                  {
                    title: "VIP Executive Consultation",
                    slug: "vip-consultation",
                    desc: "Dedicated 1-on-1 strategy meeting for enterprise clients.",
                    duration: "60 mins",
                    type: "In-Person / Video"
                  }
                ].map((link, idx) => {
                  const shareUrl = `https://nirantarcrm.web.app/book/${accountId}/${link.slug}`;

                  return (
                    <div key={idx} className="p-5 rounded-2xl border border-border bg-muted/20 hover:border-primary/50 transition-all space-y-3 flex flex-col justify-between">
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <h4 className="text-sm font-bold text-foreground">{link.title}</h4>
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20">
                            {link.duration}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {link.desc}
                        </p>
                      </div>

                      <div className="pt-2 border-t border-border/50 flex items-center justify-between gap-2">
                        <span className="text-[11px] font-mono text-muted-foreground truncate">
                          /book/{accountId}/{link.slug}
                        </span>

                        <div className="flex items-center gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              navigator.clipboard.writeText(shareUrl);
                              toast.success("Booking link copied to clipboard!");
                            }}
                            className="h-8 rounded-lg text-xs font-bold gap-1 cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" /> Copy Link
                          </Button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* ================= 3. MODAL: CREATE / EDIT APPOINTMENT ================= */}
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
                  <span>Sync this appointment to your Google Calendar</span>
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
                  {selectedEvent.source !== "google" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => handleEditEvent(selectedEvent)}
                      className="rounded-xl text-xs font-bold gap-1"
                    >
                      <Edit2 className="w-3.5 h-3.5" /> Edit
                    </Button>
                  )}

                  {selectedEvent.source !== "google" && (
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