/**
 * Settings > Calendars: bookable calendars (with service menus, rooms, equipment), app and widget
 * preferences, per-staff availability schedules, and calendar / video connections.
 */
import { useState, useEffect, useMemo, useCallback } from "react";
import { toast } from "sonner";
import {
  CalendarDays,
  CalendarX2,
  Plus,
  Copy,
  ExternalLink,
  Code,
  Trash2,
  Pencil,
  MoreHorizontal,
  CheckCircle2,
  DoorOpen,
  Wrench,
  Power,
  Info,
  X,
  BookOpen,
  Loader2,
  RotateCcw,
  LayoutList
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PageHeader,
  PageTabs,
  Segmented,
  Section,
  StatusPill,
  Toolbar,
  SearchInput,
  EmptyState,
  Field,
  NativeSelect,
  Pagination,
  FormDialog
} from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import {
  collection,
  query,
  where,
  getDocs,
  getDoc,
  doc,
  deleteDoc,
  addDoc,
  setDoc,
  updateDoc
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import CalendarIntegrations from "@/components/calendar/CalendarIntegrations";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";
import { TIME_OPTIONS, TIMEZONES } from "./calendar/constants";
import {
  IconAction,
  Th,
  DataTable,
  theadClass,
  tdClass,
  SaveFooter,
  ToggleRow,
  PrefixInput,
  StaffPicker
} from "./calendar/parts";
import WeeklyHoursEditor from "./calendar/WeeklyHoursEditor";
import ResourceList, { statusCell } from "./calendar/ResourceList";

/** <option>s for a native select, plus the current value if it is not one of them (so it still shows). */
function optionsWithCurrent(options, value, labelFor = (v) => v) {
  const list = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const has = value === undefined || value === null || value === "" || list.some((o) => o.value === String(value));
  return [...(has ? [] : [{ value: String(value), label: labelFor(String(value)) }]), ...list].map((o) => (
    <option key={o.value} value={o.value}>{o.label}</option>
  ));
}

const EMPTY_CAL_FORM = () => ({
  name: "",
  slug: "",
  description: "",
  duration_minutes: 30,
  appointment_type: "video",
  type: "Personal",
  location: "Google Meet / Video Call"
});

const navItemClass = (active) =>
  cn(
    "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors",
    active ? "bg-surface-3 font-medium text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink"
  );

export default function CalendarSettingsTab({ accountId }) {
  const { user } = useAuth();

  // Top-level tab: 'calendars' | 'preferences' | 'availability' | 'connections'
  const [primaryTab, setPrimaryTab] = useState("calendars");

  // Resource switch under Calendars: 'calendars' | 'service_menu' | 'rooms' | 'equipment'
  const [secondaryTab, setSecondaryTab] = useState("calendars");

  // Sub-view under Connections: 'calendars' | 'video' | 'google_organic'
  const [connSubTab, setConnSubTab] = useState("calendars");

  // Staff members list
  const [staffList, setStaffList] = useState([]);
  const [selectedStaffId, setSelectedStaffId] = useState("");
  const [loadingStaff, setLoadingStaff] = useState(false);

  // Filter state for Calendars Table
  const [selectedGroupFilter, setSelectedGroupFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [ownedByFilter, setOwnedByFilter] = useState("anyone");
  const [searchQuery, setSearchQuery] = useState("");
  const [calPage, setCalPage] = useState(1);
  const [calPageSize, setCalPageSize] = useState(10);

  // Calendars from Firestore
  const [calendars, setCalendars] = useState([]);
  const [loadingCalendars, setLoadingCalendars] = useState(true);

  // Groups from Firestore
  const [groups, setGroups] = useState([]);
  const [createGroupModalOpen, setCreateGroupModalOpen] = useState(false);
  const [groupForm, setGroupForm] = useState({ name: "", slug: "", description: "" });

  // Service menu items from Firestore
  const [serviceMenus, setServiceMenus] = useState([]);
  const [serviceSearch, setServiceSearch] = useState("");
  const [createServiceModalOpen, setCreateServiceModalOpen] = useState(false);
  const [serviceForm, setServiceForm] = useState({ name: "", status: "Active" });

  // Rooms items from Firestore
  const [rooms, setRooms] = useState([]);
  const [roomSearch, setRoomSearch] = useState("");
  const [createRoomModalOpen, setCreateRoomModalOpen] = useState(false);
  const [roomForm, setRoomForm] = useState({ name: "", capacity: 10, status: "Active" });

  // Equipment items from Firestore
  const [equipmentList, setEquipmentList] = useState([]);
  const [equipmentSearch, setEquipmentSearch] = useState("");
  const [createEquipmentModalOpen, setCreateEquipmentModalOpen] = useState(false);
  const [equipmentForm, setEquipmentForm] = useState({ name: "", quantity: 5, status: "Active" });

  // Create / Edit calendar modal
  const [createCalModalOpen, setCreateCalModalOpen] = useState(false);
  const [editingCalendar, setEditingCalendar] = useState(null);
  const [calForm, setCalForm] = useState({
    name: "",
    slug: "",
    description: "",
    duration_minutes: 30,
    appointment_type: "video",
    type: "Personal",
    location: "Google Meet / Video Call"
  });
  const [savingCal, setSavingCal] = useState(false);

  // Embed modal
  const [embedModalOpen, setEmbedModalOpen] = useState(false);
  const [selectedEmbedCal, setSelectedEmbedCal] = useState(null);

  // Activity Log modal
  const [activityModalOpen, setActivityModalOpen] = useState(false);
  const [activityLogs, setActivityLogs] = useState([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  // Date specific hours modal
  const [dateSpecificModalOpen, setDateSpecificModalOpen] = useState(false);
  const [dateSpecificForm, setDateSpecificForm] = useState({
    date: "",
    unavailable: true,
    startTime: "09:00 AM",
    endTime: "05:00 PM"
  });

  // Banner dismissed
  const [bannerDismissed, setBannerDismissed] = useState(false);

  // ================= 1. LIVE PREFERENCES (Firestore doc: CalendarPreferences) =================
  const [preferences, setPreferences] = useState({
    in_app: {
      week_starts_on: "Sunday",
      services: {
        service_menu: true,
        rooms: true,
        equipments: true
      }
    },
    widget: {
      language: "English",
      time_format: "1:30 PM",
      week_starts_on: "Sunday"
    }
  });
  const [savingPrefs, setSavingPrefs] = useState(false);

  // ================= 2. LIVE SCHEDULE / AVAILABILITY (Firestore doc: CalendarSchedule) =================
  const [scheduleData, setScheduleData] = useState({
    schedule_name: "Work Hours",
    is_default: true,
    timezone: "GMT-05:00 America/New_York (EST)",
    active_calendars_count: 1,
    weekly_hours: {
      Sun: { enabled: false, slots: [] },
      Mon: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
      Tue: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
      Wed: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
      Thu: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
      Fri: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
      Sat: { enabled: false, slots: [] }
    },
    date_specific_hours: []
  });
  const [isScheduleDirty, setIsScheduleDirty] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  // ================= FETCH STAFF MEMBERS =================
  const fetchStaff = useCallback(async () => {
    if (!accountId) return;
    setLoadingStaff(true);
    let list = [];
    try {
      const res = await httpsCallable(functions, "listSubAccountStaff")({ accountId });
      if (res.data?.staff && Array.isArray(res.data.staff)) {
        list = res.data.staff.map((s) => ({
          id: s.id || s.uid,
          name: s.display_name || `${s.first_name || ""} ${s.last_name || ""}`.trim() || s.email,
          email: s.email,
          role: s.role
        }));
      }
    } catch (err) {
      console.warn("listSubAccountStaff not available, falling back to current user:", err);
    }

    if (list.length === 0 && user) {
      list = [
        {
          id: user.uid,
          name: user.name || user.displayName || user.email?.split("@")[0] || "Staff Member",
          email: user.email,
          role: user.role || "Admin"
        }
      ];
    }
    setStaffList(list);
    if (list.length > 0 && !selectedStaffId) {
      setSelectedStaffId(list[0].id);
    }
    setLoadingStaff(false);
  }, [accountId, user, selectedStaffId]);

  // ================= FETCH CALENDARS =================
  const fetchCalendars = useCallback(async () => {
    if (!accountId) return;
    setLoadingCalendars(true);
    try {
      const q = query(collection(db, "BookingCalendar"), where("sub_account_id", "==", accountId));
      const snap = await getDocs(q);
      const docs = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          title: data.name || data.title || "Untitled Calendar",
          slug: data.slug || d.id,
          group: data.group || "",
          duration: data.duration_minutes || 30,
          type: data.type || "Personal",
          appointment_type: data.appointment_type || "video",
          location: data.location || "Google Meet / Video Call",
          status: data.active === false ? "Inactive" : "Active",
          date_updated: data.updated_at
            ? new Date(data.updated_at).toLocaleString([], { dateStyle: "long", timeStyle: "short" })
            : "Recently",
          ...data
        };
      });
      setCalendars(docs);
    } catch (err) {
      console.warn("Could not load booking calendars:", err);
    } finally {
      setLoadingCalendars(false);
    }
  }, [accountId]);

  // ================= FETCH GROUPS =================
  const fetchGroups = useCallback(async () => {
    if (!accountId) return;
    try {
      const q = query(collection(db, "CalendarGroup"), where("sub_account_id", "==", accountId));
      const snap = await getDocs(q);
      setGroups(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.warn("Could not load groups:", err);
    }
  }, [accountId]);

  // ================= FETCH SERVICES, ROOMS, EQUIPMENT =================
  const fetchSubServices = useCallback(async () => {
    if (!accountId) return;
    try {
      const [smSnap, rSnap, eqSnap] = await Promise.all([
        getDocs(query(collection(db, "CalendarServiceMenu"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "CalendarRoom"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "CalendarEquipment"), where("sub_account_id", "==", accountId)))
      ]);
      setServiceMenus(smSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setRooms(rSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
      setEquipmentList(eqSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.warn("Could not load sub services:", err);
    }
  }, [accountId]);

  // ================= FETCH LIVE PREFERENCES =================
  const fetchPreferences = useCallback(async () => {
    if (!accountId) return;
    try {
      const prefDoc = await getDoc(doc(db, "CalendarPreferences", accountId));
      if (prefDoc.exists()) {
        const d = prefDoc.data();
        setPreferences({
          in_app: {
            week_starts_on: d.in_app?.week_starts_on || "Sunday",
            services: {
              service_menu: d.in_app?.services?.service_menu !== false,
              rooms: d.in_app?.services?.rooms !== false,
              equipments: d.in_app?.services?.equipments !== false
            }
          },
          widget: {
            language: d.widget?.language || "English",
            time_format: d.widget?.time_format || "1:30 PM",
            week_starts_on: d.widget?.week_starts_on || "Sunday"
          }
        });
      }
    } catch (err) {
      console.warn("Could not load calendar preferences:", err);
    }
  }, [accountId]);

  // ================= FETCH LIVE AVAILABILITY / SCHEDULE =================
  const fetchSchedule = useCallback(async () => {
    if (!accountId) return;
    const targetStaff = selectedStaffId || "default";
    try {
      const schedDoc = await getDoc(doc(db, "CalendarSchedule", `${accountId}_${targetStaff}`));
      if (schedDoc.exists()) {
        const d = schedDoc.data();
        setScheduleData({
          schedule_name: d.schedule_name || "Work Hours",
          is_default: d.is_default !== false,
          timezone: d.timezone || "GMT-05:00 America/New_York (EST)",
          active_calendars_count: d.active_calendars_count || 1,
          weekly_hours: d.weekly_hours || {
            Sun: { enabled: false, slots: [] },
            Mon: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
            Tue: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
            Wed: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
            Thu: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
            Fri: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
            Sat: { enabled: false, slots: [] }
          },
          date_specific_hours: d.date_specific_hours || []
        });
      }
      setIsScheduleDirty(false);
    } catch (err) {
      console.warn("Could not load schedule:", err);
    }
  }, [accountId, selectedStaffId]);

  // Initial load
  useEffect(() => {
    fetchStaff();
    fetchCalendars();
    fetchGroups();
    fetchSubServices();
    fetchPreferences();
  }, [fetchStaff, fetchCalendars, fetchGroups, fetchSubServices, fetchPreferences]);

  // Reload schedule when staff changes
  useEffect(() => {
    fetchSchedule();
  }, [fetchSchedule]);

  // Fetch activity logs
  const loadActivityLogs = async () => {
    setLoadingLogs(true);
    setActivityModalOpen(true);
    try {
      const q = query(
        collection(db, "Activity"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const logs = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((a) => (a.type || "").toLowerCase().includes("calendar") || (a.title || "").toLowerCase().includes("calendar") || (a.type || "").toLowerCase().includes("sync"))
        .sort((a, b) => new Date(b.created_date || 0) - new Date(a.created_date || 0));
      setActivityLogs(logs);
    } catch (err) {
      console.warn("Could not load activity logs:", err);
    } finally {
      setLoadingLogs(false);
    }
  };

  // ================= SAVE PREFERENCES TO FIRESTORE =================
  const handleSavePreferences = async () => {
    setSavingPrefs(true);
    try {
      await setDoc(
        doc(db, "CalendarPreferences", accountId),
        {
          ...preferences,
          sub_account_id: accountId,
          updated_at: new Date().toISOString()
        },
        { merge: true }
      );
      toast.success("Preferences saved");
    } catch (err) {
      console.error("Failed to save preferences:", err);
      toast.error("Could not save preferences. Try again.");
    } finally {
      setSavingPrefs(false);
    }
  };

  // ================= SAVE SCHEDULE TO FIRESTORE =================
  const handleSaveSchedule = async () => {
    setSavingSchedule(true);
    const targetStaff = selectedStaffId || "default";
    try {
      await setDoc(
        doc(db, "CalendarSchedule", `${accountId}_${targetStaff}`),
        {
          ...scheduleData,
          staff_id: targetStaff,
          sub_account_id: accountId,
          updated_at: new Date().toISOString()
        },
        { merge: true }
      );
      setIsScheduleDirty(false);
      toast.success("Schedule saved");
    } catch (err) {
      console.error("Failed to save schedule:", err);
      toast.error("Could not save schedule. Try again.");
    } finally {
      setSavingSchedule(false);
    }
  };

  // Selected staff object
  const currentStaff = useMemo(() => {
    return staffList.find((s) => s.id === selectedStaffId) || staffList[0] || {
      id: "default",
      name: user?.name || "You",
      email: user?.email || ""
    };
  }, [staffList, selectedStaffId, user]);

  // Filtered calendars
  const filteredCalendars = useMemo(() => {
    return calendars.filter((c) => {
      if (selectedGroupFilter === "not_grouped" && c.group) return false;
      if (selectedGroupFilter !== "all" && selectedGroupFilter !== "not_grouped" && c.group !== selectedGroupFilter) return false;
      if (statusFilter === "active" && c.status !== "Active") return false;
      if (statusFilter === "inactive" && c.status !== "Inactive") return false;
      if (typeFilter === "personal" && (c.type || "").toLowerCase() !== "personal") return false;
      if (typeFilter === "round_robin" && !(c.type || "").toLowerCase().includes("round")) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const corpus = `${c.title || ""} ${c.id || ""} ${c.slug || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [calendars, selectedGroupFilter, statusFilter, typeFilter, searchQuery]);

  // Client-side paging of the filtered list (back to page 1 whenever the filters change).
  useEffect(() => {
    setCalPage(1);
  }, [selectedGroupFilter, statusFilter, typeFilter, searchQuery]);
  const calPageCount = Math.max(1, Math.ceil(filteredCalendars.length / calPageSize));
  const safeCalPage = Math.min(calPage, calPageCount);
  const pagedCalendars = filteredCalendars.slice((safeCalPage - 1) * calPageSize, safeCalPage * calPageSize);

  // Handle Save Calendar Modal
  const handleSaveCalendar = async (e) => {
    e.preventDefault();
    if (!calForm.name.trim()) {
      toast.error("Enter a calendar name.");
      return;
    }
    const cleanSlug = (calForm.slug.trim() || calForm.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-")).replace(/^-|-$/g, "");
    setSavingCal(true);

    try {
      const payload = {
        name: calForm.name.trim(),
        title: calForm.name.trim(),
        slug: cleanSlug,
        description: calForm.description.trim(),
        duration_minutes: Number(calForm.duration_minutes) || 30,
        appointment_type: calForm.appointment_type,
        type: calForm.type || "Personal",
        location: calForm.location,
        sub_account_id: accountId,
        active: true,
        updated_at: new Date().toISOString()
      };

      if (editingCalendar) {
        await updateDoc(doc(db, "BookingCalendar", editingCalendar.id), payload);
        toast.success("Calendar updated");
      } else {
        await addDoc(collection(db, "BookingCalendar"), {
          ...payload,
          created_at: new Date().toISOString()
        });
        toast.success("Calendar created");
      }

      setCreateCalModalOpen(false);
      setEditingCalendar(null);
      setCalForm({
        name: "",
        slug: "",
        description: "",
        duration_minutes: 30,
        appointment_type: "video",
        type: "Personal",
        location: "Google Meet / Video Call"
      });
      fetchCalendars();
    } catch (err) {
      console.error("Failed to save calendar:", err);
      toast.error("Could not save the calendar. Check that you have permission to edit calendars.");
    } finally {
      setSavingCal(false);
    }
  };

  const handleToggleStatus = async (cal) => {
    const newStatus = cal.status === "Active" ? "Inactive" : "Active";
    try {
      await updateDoc(doc(db, "BookingCalendar", cal.id), {
        active: newStatus === "Active",
        updated_at: new Date().toISOString()
      });
      toast.success(`Calendar marked as ${newStatus}`);
      fetchCalendars();
    } catch (err) {
      toast.error("Could not update calendar status");
    }
  };

  const handleDeleteCalendar = async (cal) => {
    const ok = await confirmAction({
      title: `Delete the “${cal.title}” calendar?`,
      description: "Its booking link stops working and it is removed from any group. Existing appointments stay on your calendar. This can't be undone.",
      confirmText: "Delete Calendar",
      tone: "danger"
    });
    if (!ok) return;
    try {
      await deleteDoc(doc(db, "BookingCalendar", cal.id));
      toast.success("Calendar deleted");
      fetchCalendars();
    } catch (err) {
      toast.error("Could not delete calendar");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const groupName = (id) => groups.find((g) => g.id === id)?.name || id;
  const filtersActive = selectedGroupFilter !== "all" || statusFilter !== "all" || typeFilter !== "all" || searchQuery.trim() !== "";
  const clearCalendarFilters = () => {
    setSelectedGroupFilter("all");
    setStatusFilter("all");
    setTypeFilter("all");
    setSearchQuery("");
  };

  const openNewCalendar = () => {
    setEditingCalendar(null);
    setCalForm(EMPTY_CAL_FORM());
    setCreateCalModalOpen(true);
  };

  const openEditCalendar = (cal) => {
    setEditingCalendar(cal);
    setCalForm({
      name: cal.title || cal.name,
      slug: cal.slug || "",
      description: cal.description || "",
      duration_minutes: cal.duration || 30,
      appointment_type: cal.appointment_type || "video",
      type: cal.type || "Personal",
      location: cal.location || "Google Meet / Video Call"
    });
    setCreateCalModalOpen(true);
  };

  const handleResetSchedule = async () => {
    const ok = await confirmAction({
      title: `Reset “${scheduleData.schedule_name}” to the default hours?`,
      description:
        "Weekly hours go back to Monday–Friday, 8:00 AM–5:00 PM, the time zone to New York, and all date-specific hours are cleared. Nothing is saved until you click Save Changes.",
      confirmText: "Reset Schedule",
      tone: "danger"
    });
    if (!ok) return;
    setScheduleData({
      schedule_name: "Work Hours",
      is_default: true,
      timezone: "GMT-05:00 America/New_York (EST)",
      active_calendars_count: 1,
      weekly_hours: {
        Sun: { enabled: false, slots: [] },
        Mon: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
        Tue: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
        Wed: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
        Thu: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
        Fri: { enabled: true, slots: [{ start: "08:00 AM", end: "05:00 PM" }] },
        Sat: { enabled: false, slots: [] }
      },
      date_specific_hours: []
    });
    setIsScheduleDirty(true);
  };

  const setInApp = (patch) => setPreferences({ ...preferences, in_app: { ...preferences.in_app, ...patch } });
  const setService = (key, checked) =>
    setPreferences({
      ...preferences,
      in_app: { ...preferences.in_app, services: { ...preferences.in_app.services, [key]: checked } }
    });
  const setWidget = (patch) => setPreferences({ ...preferences, widget: { ...preferences.widget, ...patch } });

  const savePrefsButton = (
    <Button size="sm" onClick={handleSavePreferences} disabled={savingPrefs}>
      {savingPrefs && <Loader2 aria-hidden="true" className="animate-spin" />}
      {savingPrefs ? "Saving…" : "Save Preferences"}
    </Button>
  );

  const embedCode = selectedEmbedCal
    ? `<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`
    : "";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Calendars" description="Bookable calendars, team availability and the calendar accounts they sync with.">
        <PageTabs
          value={primaryTab}
          onChange={setPrimaryTab}
          items={[
            { key: "calendars", label: "Calendars", count: calendars.length || undefined },
            { key: "preferences", label: "Preferences" },
            { key: "availability", label: "Availability" },
            { key: "connections", label: "Connections" }
          ]}
        />
      </PageHeader>

      {/* ================= CALENDARS ================= */}
      {primaryTab === "calendars" && (
        <div className="flex flex-col gap-4">
          <Segmented
            aria-label="Calendar resources"
            value={secondaryTab}
            onChange={setSecondaryTab}
            items={[
              { key: "calendars", label: "Calendars" },
              { key: "service_menu", label: "Service Menus" },
              { key: "rooms", label: "Rooms" },
              { key: "equipment", label: "Equipment" }
            ]}
          />

          {secondaryTab === "calendars" && (
            <div className="grid items-start gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
              {/* Group filter */}
              <nav aria-label="Calendar groups" className="flex flex-col gap-0.5">
                <button type="button" aria-pressed={selectedGroupFilter === "all"} onClick={() => setSelectedGroupFilter("all")} className={navItemClass(selectedGroupFilter === "all")}>
                  <span>All Calendars</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{calendars.length}</span>
                </button>
                <p className="eyebrow px-2.5 pb-1 pt-4">Groups</p>
                <button type="button" aria-pressed={selectedGroupFilter === "not_grouped"} onClick={() => setSelectedGroupFilter("not_grouped")} className={navItemClass(selectedGroupFilter === "not_grouped")}>
                  <span>Not Grouped</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{calendars.filter((c) => !c.group).length}</span>
                </button>
                {groups.map((grp) => (
                  <button key={grp.id} type="button" aria-pressed={selectedGroupFilter === grp.id} onClick={() => setSelectedGroupFilter(grp.id)} className={navItemClass(selectedGroupFilter === grp.id)}>
                    <span className="truncate">{grp.name}</span>
                    <span className="text-[12px] tabular-nums text-ink-3">{calendars.filter((c) => c.group === grp.id).length}</span>
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setCreateGroupModalOpen(true)}
                  className="mt-1 flex h-8 w-full items-center gap-1.5 rounded-md px-2.5 text-left text-[13px] text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
                >
                  <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                  New Group
                </button>
              </nav>

              <Section flush className="min-w-0 overflow-hidden">
                <Toolbar className="border-b border-line px-5 py-3">
                  <SearchInput
                    value={searchQuery}
                    onChange={setSearchQuery}
                    placeholder="Search calendars…"
                    className="w-full sm:w-60"
                  />
                  <NativeSelect size="sm" className="w-[132px]" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    <option value="all">All statuses</option>
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                  </NativeSelect>
                  <NativeSelect size="sm" className="w-[132px]" aria-label="Filter by type" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                    <option value="all">All types</option>
                    <option value="personal">Personal</option>
                    <option value="round_robin">Round robin</option>
                  </NativeSelect>
                  <NativeSelect size="sm" className="w-[172px]" aria-label="Filter by owner" value={ownedByFilter} onChange={(e) => setOwnedByFilter(e.target.value)}>
                    <option value="anyone">Owned by anyone</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </NativeSelect>
                  <Button size="sm" className="ml-auto" onClick={openNewCalendar}>
                    <Plus aria-hidden="true" />
                    New Calendar
                  </Button>
                </Toolbar>

                {loadingCalendars ? (
                  <div aria-busy="true" aria-label="Loading calendars…" className="divide-y divide-line">
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="flex h-11 items-center gap-4 px-5">
                        <div className="h-3 w-40 animate-pulse rounded bg-surface-3" />
                        <div className="h-3 w-16 animate-pulse rounded bg-surface-3" />
                        <div className="ml-auto h-3 w-24 animate-pulse rounded bg-surface-3" />
                      </div>
                    ))}
                  </div>
                ) : calendars.length === 0 ? (
                  <EmptyState
                    icon={CalendarDays}
                    title="No calendars yet"
                    body="Create a calendar so contacts can book time with you or your team."
                    action={
                      <Button size="sm" onClick={openNewCalendar}>
                        <Plus aria-hidden="true" />
                        New Calendar
                      </Button>
                    }
                  />
                ) : filteredCalendars.length === 0 ? (
                  <EmptyState
                    compact
                    icon={CalendarDays}
                    title="No calendars match these filters"
                    body="Try another group, status or type, or clear the filters."
                    action={
                      filtersActive ? (
                        <Button size="sm" variant="outline" onClick={clearCalendarFilters}>
                          Clear Filters
                        </Button>
                      ) : null
                    }
                  />
                ) : (
                  <>
                    <DataTable minWidth={760}>
                      <thead className={theadClass}>
                        <tr>
                          <Th>Name</Th>
                          <Th>Group</Th>
                          <Th align="right">Duration</Th>
                          <Th>Type</Th>
                          <Th>Status</Th>
                          <Th>Updated</Th>
                          <Th align="right"><span className="sr-only">Actions</span></Th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {pagedCalendars.map((cal) => {
                          const shareUrl = `${origin}/book/${accountId}/${cal.slug}`;
                          const isActive = cal.status === "Active";
                          return (
                            <tr key={cal.id} className="transition-colors hover:bg-surface-2">
                              <td className={cn(tdClass, "py-2")}>
                                <p className="font-medium text-ink">{cal.title}</p>
                                <div className="mt-0.5 flex items-center gap-1 font-mono text-[11px] text-ink-4">
                                  <span className="truncate">{cal.id}</span>
                                  <button
                                    type="button"
                                    aria-label={`Copy ID of ${cal.title}`}
                                    title="Copy calendar ID"
                                    onClick={() => {
                                      navigator.clipboard.writeText(cal.id);
                                      toast.success("Calendar ID copied");
                                    }}
                                    className="grid h-5 w-5 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
                                  >
                                    <Copy aria-hidden="true" className="h-3 w-3" />
                                  </button>
                                </div>
                              </td>
                              <td className={cn(tdClass, "text-ink-3")}>{cal.group ? groupName(cal.group) : "—"}</td>
                              <td className={cn(tdClass, "text-right tabular-nums text-ink-2")}>{cal.duration} min</td>
                              <td className={cn(tdClass, "text-ink-3")}>{cal.type || "Personal"}</td>
                              <td className={tdClass}>
                                <StatusPill tone={isActive ? "green" : "neutral"}>{cal.status}</StatusPill>
                              </td>
                              <td className={cn(tdClass, "whitespace-nowrap text-[12.5px] text-ink-3")}>{cal.date_updated}</td>
                              <td className={tdClass}>
                                <div className="flex items-center justify-end gap-0.5">
                                  <IconAction label={`Edit ${cal.title}`} icon={Pencil} onClick={() => openEditCalendar(cal)} />
                                  <IconAction label={`Open booking page for ${cal.title}`} icon={ExternalLink} onClick={() => window.open(shareUrl, "_blank")} />
                                  <IconAction
                                    label={`Get embed code for ${cal.title}`}
                                    icon={Code}
                                    onClick={() => {
                                      setSelectedEmbedCal({ ...cal, shareUrl });
                                      setEmbedModalOpen(true);
                                    }}
                                  />
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <IconAction label={`More actions for ${cal.title}`} icon={MoreHorizontal} />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-48">
                                      <DropdownMenuItem
                                        onClick={() => {
                                          navigator.clipboard.writeText(shareUrl);
                                          toast.success("Booking link copied");
                                        }}
                                      >
                                        <Copy aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        Copy Booking Link
                                      </DropdownMenuItem>
                                      <DropdownMenuItem onClick={() => handleToggleStatus(cal)}>
                                        <Power aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        {isActive ? "Deactivate Calendar" : "Activate Calendar"}
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem onClick={() => handleDeleteCalendar(cal)} className="text-red-400 focus:text-red-300">
                                        <Trash2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        Delete Calendar
                                      </DropdownMenuItem>
                                    </DropdownMenuContent>
                                  </DropdownMenu>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </DataTable>
                    <Pagination
                      page={safeCalPage}
                      pageSize={calPageSize}
                      total={filteredCalendars.length}
                      onPageChange={setCalPage}
                      onPageSizeChange={(n) => {
                        setCalPageSize(n);
                        setCalPage(1);
                      }}
                    />
                  </>
                )}
              </Section>
            </div>
          )}

          {secondaryTab === "service_menu" && (
            <ResourceList
              title="Service Menus"
              description="Bundle calendar groups into a menu contacts pick a service from."
              rows={serviceMenus}
              search={serviceSearch}
              onSearchChange={setServiceSearch}
              searchPlaceholder="Search service menus…"
              addLabel="New Service Menu"
              onAdd={() => setCreateServiceModalOpen(true)}
              columns={[
                { key: "name", label: "Name", className: "font-medium text-ink" },
                { key: "date_updated", label: "Updated", render: (r) => r.date_updated || "Recently" },
                { key: "status", label: "Status", render: statusCell, className: "" }
              ]}
              emptyIcon={LayoutList}
              emptyTitle="No service menus yet"
              emptyBody="Create a service menu, then add calendar groups to it."
              deleteLabel={(sm) => `Delete ${sm.name}`}
              onDelete={async (sm) => {
                const ok = await confirmAction({
                  title: `Delete the “${sm.name}” service menu?`,
                  description: "It disappears from your booking pages. The calendars in it are not deleted. This can't be undone.",
                  confirmText: "Delete Service Menu",
                  tone: "danger"
                });
                if (!ok) return;
                await deleteDoc(doc(db, "CalendarServiceMenu", sm.id));
                fetchSubServices();
                toast.success("Service menu deleted");
              }}
            />
          )}

          {secondaryTab === "rooms" && (
            <ResourceList
              title="Rooms"
              description="Meeting and conference rooms that appointments can reserve."
              rows={rooms}
              search={roomSearch}
              onSearchChange={setRoomSearch}
              searchPlaceholder="Search rooms…"
              addLabel="New Room"
              onAdd={() => setCreateRoomModalOpen(true)}
              columns={[
                { key: "name", label: "Name", className: "font-medium text-ink" },
                { key: "capacity", label: "Capacity", align: "right", className: "tabular-nums text-ink-2" },
                { key: "services", label: "Used By", render: () => "—" },
                { key: "status", label: "Status", render: statusCell, className: "" },
                { key: "date_updated", label: "Updated", render: (r) => r.date_updated || "Recently" }
              ]}
              emptyIcon={DoorOpen}
              emptyTitle="No rooms yet"
              emptyBody="Add a room so appointments can reserve it."
              deleteLabel={(r) => `Delete ${r.name}`}
              onDelete={async (r) => {
                const ok = await confirmAction({
                  title: `Delete the room “${r.name}”?`,
                  description: "It can no longer be reserved for appointments. This can't be undone.",
                  confirmText: "Delete Room",
                  tone: "danger"
                });
                if (!ok) return;
                await deleteDoc(doc(db, "CalendarRoom", r.id));
                fetchSubServices();
                toast.success("Room deleted");
              }}
            />
          )}

          {secondaryTab === "equipment" && (
            <ResourceList
              title="Equipment"
              description="Equipment that can be booked alongside appointments."
              rows={equipmentList}
              search={equipmentSearch}
              onSearchChange={setEquipmentSearch}
              searchPlaceholder="Search equipment…"
              addLabel="New Equipment"
              onAdd={() => setCreateEquipmentModalOpen(true)}
              columns={[
                { key: "name", label: "Name", className: "font-medium text-ink" },
                { key: "quantity", label: "Quantity", align: "right", className: "tabular-nums text-ink-2" },
                { key: "services", label: "Used By", render: () => "—" },
                { key: "status", label: "Status", render: statusCell, className: "" },
                { key: "date_updated", label: "Updated", render: (r) => r.date_updated || "Recently" }
              ]}
              emptyIcon={Wrench}
              emptyTitle="No equipment yet"
              emptyBody="Add equipment so appointments can book it."
              deleteLabel={(eq) => `Delete ${eq.name}`}
              onDelete={async (eq) => {
                const ok = await confirmAction({
                  title: `Delete “${eq.name}”?`,
                  description: "This equipment can no longer be booked with appointments. This can't be undone.",
                  confirmText: "Delete Equipment",
                  tone: "danger"
                });
                if (!ok) return;
                await deleteDoc(doc(db, "CalendarEquipment", eq.id));
                fetchSubServices();
                toast.success("Equipment deleted");
              }}
            />
          )}
        </div>
      )}

      {/* ================= PREFERENCES ================= */}
      {primaryTab === "preferences" && (
        <div className="flex max-w-[880px] flex-col gap-6">
          <Section flush title="App Preferences" description="How calendars look in the app and which booking extras your team uses.">
            <div className="border-t border-line px-5">
              <Field layout="row" label="Week starts on" hint="First day shown in calendar views.">
                <NativeSelect value={preferences.in_app.week_starts_on} onChange={(e) => setInApp({ week_starts_on: e.target.value })}>
                  {optionsWithCurrent(["Sunday", "Monday", "Saturday"], preferences.in_app.week_starts_on)}
                </NativeSelect>
              </Field>
            </div>
            <ul className="divide-y divide-line border-t border-line">
              <ToggleRow
                id="pref-service-menu"
                title="Service menus"
                description="Let contacts pick a service before choosing a time."
                checked={preferences.in_app.services.service_menu}
                onCheckedChange={(checked) => setService("service_menu", checked)}
              />
              <ToggleRow
                id="pref-rooms"
                title="Rooms"
                description="Reserve a room with each appointment."
                checked={preferences.in_app.services.rooms}
                onCheckedChange={(checked) => setService("rooms", checked)}
              />
              <ToggleRow
                id="pref-equipments"
                title="Equipment"
                description="Book equipment alongside appointments."
                checked={preferences.in_app.services.equipments}
                onCheckedChange={(checked) => setService("equipments", checked)}
              />
            </ul>
            <SaveFooter>{savePrefsButton}</SaveFooter>
          </Section>

          <Section flush title="Booking Widget" description="Language and formats contacts see on your booking pages.">
            <div className="divide-y divide-line border-t border-line px-5">
              <Field layout="row" label="Language">
                <NativeSelect value={preferences.widget.language} onChange={(e) => setWidget({ language: e.target.value })}>
                  {optionsWithCurrent(["English", "Spanish", "French", "German", "Portuguese", "Hindi", "Japanese"], preferences.widget.language)}
                </NativeSelect>
              </Field>
              <Field layout="row" label="Time format">
                <NativeSelect value={preferences.widget.time_format} onChange={(e) => setWidget({ time_format: e.target.value })}>
                  {optionsWithCurrent(
                    [
                      { value: "1:30 PM", label: "12-hour (1:30 PM)" },
                      { value: "13:30", label: "24-hour (13:30)" }
                    ],
                    preferences.widget.time_format
                  )}
                </NativeSelect>
              </Field>
              <Field layout="row" label="Week starts on">
                <NativeSelect value={preferences.widget.week_starts_on} onChange={(e) => setWidget({ week_starts_on: e.target.value })}>
                  {optionsWithCurrent(["Sunday", "Monday", "Saturday"], preferences.widget.week_starts_on)}
                </NativeSelect>
              </Field>
            </div>
            <SaveFooter>{savePrefsButton}</SaveFooter>
          </Section>
        </div>
      )}

      {/* ================= AVAILABILITY ================= */}
      {primaryTab === "availability" && (
        <div className="flex flex-col gap-6">
          {!bannerDismissed && (
            <div className="panel flex items-center gap-3 px-4 py-2.5 text-[13px] text-ink-2">
              <Info aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
              <p className="min-w-0 flex-1">
                Schedules let you set availability once and apply it to several calendars.{" "}
                <button
                  type="button"
                  onClick={() => toast.info("Schedules allow one-click availability assignment across multiple calendars.")}
                  className="font-medium text-blue-400 underline-offset-4 transition-colors hover:text-blue-300 hover:underline"
                >
                  Learn More
                </button>
              </p>
              <IconAction label="Dismiss tip" icon={X} onClick={() => setBannerDismissed(true)} />
            </div>
          )}

          <Section
            flush
            title="Schedule"
            description="Pick a team member, then set when they can be booked."
            actions={
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  const name = await promptText({ title: "New Schedule", label: "Schedule name", placeholder: "e.g. Evening Hours", confirmText: "Create Schedule" });
                  if (name) {
                    setScheduleData({ ...scheduleData, schedule_name: name });
                    setIsScheduleDirty(true);
                    toast.success(`Schedule "${name}" created`);
                  }
                }}
              >
                <Plus aria-hidden="true" />
                New Schedule
              </Button>
            }
          >
            <div className="divide-y divide-line border-t border-line px-5">
              <Field layout="row" label="Team member" hint="Each team member has their own schedule." id="avail-staff">
                <StaffPicker
                  value={selectedStaffId}
                  onChange={(id) => setSelectedStaffId(id)}
                  staffList={staffList}
                  currentStaff={currentStaff}
                />
              </Field>
              <div className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-[12.5px] font-medium text-ink-2">Schedule name</p>
                  <p className="text-[12px] text-ink-3">Shown when you assign this schedule to a calendar.</p>
                </div>
                <div className="flex min-h-9 flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium text-ink">{scheduleData.schedule_name}</span>
                  {scheduleData.is_default && <StatusPill tone="neutral" dot={false}>Default</StatusPill>}
                  <div className="ml-auto flex items-center gap-0.5">
                    <IconAction
                      label="Rename schedule"
                      icon={Pencil}
                      onClick={async () => {
                        const newName = await promptText({ title: "Rename Schedule", label: "Schedule name", defaultValue: scheduleData.schedule_name, confirmText: "Rename" });
                        if (newName) {
                          setScheduleData({ ...scheduleData, schedule_name: newName });
                          setIsScheduleDirty(true);
                        }
                      }}
                    />
                    <IconAction
                      label="Duplicate schedule"
                      icon={Copy}
                      onClick={() => {
                        setScheduleData({ ...scheduleData, schedule_name: `${scheduleData.schedule_name} (Copy)` });
                        setIsScheduleDirty(true);
                        toast.success("Schedule duplicated");
                      }}
                    />
                    <IconAction label="Reset schedule to default hours" icon={RotateCcw} tone="danger" onClick={handleResetSchedule} />
                  </div>
                </div>
              </div>
              <Field layout="row" label="Active on" hint="Calendars that use this schedule.">
                <NativeSelect
                  value={String(scheduleData.active_calendars_count)}
                  onChange={(e) => {
                    setScheduleData({ ...scheduleData, active_calendars_count: Number(e.target.value) });
                    setIsScheduleDirty(true);
                  }}
                >
                  {optionsWithCurrent(
                    [
                      { value: "1", label: "1 calendar" },
                      { value: "2", label: "2 calendars" },
                      { value: "4", label: `All calendars (${calendars.length})` }
                    ],
                    String(scheduleData.active_calendars_count),
                    (v) => `${v} calendars`
                  )}
                </NativeSelect>
              </Field>
              <Field layout="row" label="Time zone" hint="Hours below are in this time zone.">
                <NativeSelect
                  value={scheduleData.timezone}
                  onChange={(e) => {
                    setScheduleData({ ...scheduleData, timezone: e.target.value });
                    setIsScheduleDirty(true);
                  }}
                >
                  {optionsWithCurrent(TIMEZONES, scheduleData.timezone)}
                </NativeSelect>
              </Field>
            </div>
          </Section>

          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Section flush title="Weekly Hours" description="Turn days on and set the hours when bookings can happen.">
              <WeeklyHoursEditor
                scheduleData={scheduleData}
                setScheduleData={setScheduleData}
                setIsScheduleDirty={setIsScheduleDirty}
              />
            </Section>

            <Section
              flush
              title="Date-Specific Hours"
              description="Override weekly hours for holidays or one-off dates."
              actions={
                <Button size="sm" variant="outline" onClick={() => setDateSpecificModalOpen(true)}>
                  <Plus aria-hidden="true" />
                  Add Date
                </Button>
              }
            >
              {scheduleData.date_specific_hours.length === 0 ? (
                <EmptyState
                  compact
                  icon={CalendarX2}
                  title="No date overrides"
                  body="Add a date to block it off or give it different hours."
                  className="border-t border-line"
                />
              ) : (
                <ul className="divide-y divide-line border-t border-line">
                  {scheduleData.date_specific_hours.map((dItem, idx) => (
                    <li key={idx} className="flex h-12 items-center gap-3 px-5">
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-[12.5px] text-ink">{dItem.date}</p>
                        <p className="text-[12px] text-ink-3">
                          {dItem.unavailable ? "Unavailable all day" : `${dItem.startTime} – ${dItem.endTime}`}
                        </p>
                      </div>
                      <IconAction
                        label={`Remove override for ${dItem.date}`}
                        icon={Trash2}
                        tone="danger"
                        onClick={() => {
                          const updated = scheduleData.date_specific_hours.filter((_, i) => i !== idx);
                          setScheduleData({ ...scheduleData, date_specific_hours: updated });
                          setIsScheduleDirty(true);
                          toast.success("Date override removed");
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </div>

          <div className="panel sticky bottom-4 z-10 flex items-center gap-3 px-5 py-3">
            <p className="mr-auto text-[12.5px] text-ink-3" aria-live="polite">
              {isScheduleDirty ? "You have unsaved schedule changes." : "No unsaved changes."}
            </p>
            <Button size="sm" variant={isScheduleDirty ? "default" : "outline"} onClick={handleSaveSchedule} disabled={savingSchedule}>
              {savingSchedule && <Loader2 aria-hidden="true" className="animate-spin" />}
              {savingSchedule ? "Saving…" : "Save Changes"}
            </Button>
          </div>
        </div>
      )}

      {/* ================= CONNECTIONS ================= */}
      {primaryTab === "connections" && (
        <div className="flex flex-col gap-4">
          <Toolbar className="justify-between">
            <Segmented
              aria-label="Connection type"
              value={connSubTab}
              onChange={setConnSubTab}
              items={[
                { key: "calendars", label: "Calendars" },
                { key: "video", label: "Video Conferencing" },
                { key: "google_organic", label: "Google Booking" }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="conn-staff" className="text-[12.5px] font-medium text-ink-3">Team member</label>
              <StaffPicker
                id="conn-staff"
                value={selectedStaffId}
                onChange={(id) => setSelectedStaffId(id)}
                staffList={staffList}
                currentStaff={currentStaff}
                className="sm:w-60"
              />
              <Button size="sm" variant="outline" onClick={loadActivityLogs}>
                <BookOpen aria-hidden="true" />
                View Activity Log
              </Button>
            </div>
          </Toolbar>

          {connSubTab === "calendars" && <CalendarIntegrations accountId={accountId} onSynced={fetchCalendars} />}

          {connSubTab === "video" && (
            <Section flush title="Video Conferencing" description="The meeting link added to video appointments when they are booked.">
              <ul className="divide-y divide-line border-t border-line">
                <li className="flex items-center gap-4 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-ink">Google Meet</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">Links are created through your Google Calendar connection.</p>
                  </div>
                  <StatusPill tone="green">Default</StatusPill>
                </li>
                <li className="flex items-center gap-4 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-ink">Zoom</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">Host video meetings and webinars on Zoom.</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => toast.info("Connect your Zoom account via Integrations tab.")}>
                    Connect Zoom
                  </Button>
                </li>
                <li className="flex items-center gap-4 px-5 py-3.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium text-ink">Microsoft Teams</p>
                    <p className="mt-0.5 text-[12.5px] text-ink-3">Create Teams links through your Microsoft 365 connection.</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => toast.info("Connect Microsoft 365 Outlook to enable Teams.")}>
                    Connect Teams
                  </Button>
                </li>
              </ul>
            </Section>
          )}

          {connSubTab === "google_organic" && (
            <Section
              title="Google Organic Booking"
              description="Let people who find your business on Google Search and Maps book an appointment from there."
            >
              <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3">
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                <div className="text-[13px]">
                  <p className="font-medium text-ink">Reserve with Google</p>
                  <p className="mt-0.5 text-ink-3">
                    Connect your Google Business Profile to show your booking calendars on Google Maps and local search results.
                  </p>
                </div>
              </div>
            </Section>
          )}
        </div>
      )}

      {/* ================= DIALOG: CREATE / EDIT CALENDAR ================= */}
      <FormDialog
        open={createCalModalOpen}
        onOpenChange={setCreateCalModalOpen}
        title={editingCalendar ? `Edit ${editingCalendar.title || "Calendar"}` : "New Calendar"}
        description="Name, booking link and meeting details."
        onSubmit={handleSaveCalendar}
        submitting={savingCal}
        submitText={savingCal ? "Saving…" : editingCalendar ? "Save Changes" : "Create Calendar"}
      >
        <div className="flex flex-col gap-6">
          <fieldset className="flex flex-col gap-4">
            <legend className="eyebrow mb-3">Details</legend>
            <Field label="Calendar name" required>
              <Input
                required
                autoComplete="off"
                placeholder="e.g. Discovery Call"
                value={calForm.name}
                onChange={(e) => {
                  const name = e.target.value;
                  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                  setCalForm({ ...calForm, name, slug: calForm.slug ? calForm.slug : slug });
                }}
              />
            </Field>
            <Field label="URL slug" required hint="Lowercase letters, numbers and dashes.">
              <PrefixInput
                prefix={`/book/${accountId}/`}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="discovery-call"
                value={calForm.slug}
                onChange={(e) => setCalForm({ ...calForm, slug: e.target.value })}
              />
            </Field>
            <Field label="Description">
              <Textarea
                rows={2}
                placeholder="What is this calendar for?"
                value={calForm.description}
                onChange={(e) => setCalForm({ ...calForm, description: e.target.value })}
                className="resize-none"
              />
            </Field>
          </fieldset>

          <fieldset className="flex flex-col gap-4">
            <legend className="eyebrow mb-3">Meeting</legend>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Duration">
                <NativeSelect value={String(calForm.duration_minutes)} onChange={(e) => setCalForm({ ...calForm, duration_minutes: Number(e.target.value) })}>
                  {optionsWithCurrent(
                    [
                      { value: "15", label: "15 minutes" },
                      { value: "30", label: "30 minutes" },
                      { value: "45", label: "45 minutes" },
                      { value: "60", label: "60 minutes" }
                    ],
                    String(calForm.duration_minutes),
                    (v) => `${v} minutes`
                  )}
                </NativeSelect>
              </Field>
              <Field label="Calendar type">
                <NativeSelect value={calForm.type} onChange={(e) => setCalForm({ ...calForm, type: e.target.value })}>
                  {optionsWithCurrent(["Personal", "Round robin", "Collective"], calForm.type)}
                </NativeSelect>
              </Field>
            </div>
            <Field label="Meeting format" hint="Sets where the meeting happens.">
              <NativeSelect
                value={calForm.appointment_type}
                onChange={(e) => {
                  const v = e.target.value;
                  const loc = v === "phone" ? "Phone Call" : v === "in_person" ? "Office / In-Person" : "Google Meet / Video Call";
                  setCalForm({ ...calForm, appointment_type: v, location: loc });
                }}
              >
                <option value="video">Video call (Google Meet)</option>
                <option value="phone">Phone call</option>
                <option value="in_person">In person</option>
              </NativeSelect>
            </Field>
          </fieldset>
        </div>
      </FormDialog>

      {/* ================= DIALOG: NEW GROUP ================= */}
      <FormDialog
        open={createGroupModalOpen}
        onOpenChange={setCreateGroupModalOpen}
        size="sm"
        title="New Calendar Group"
        description="Group calendars together under one shared booking link."
        submitText="Create Group"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!groupForm.name.trim()) return;
          try {
            await addDoc(collection(db, "CalendarGroup"), {
              name: groupForm.name.trim(),
              slug: groupForm.slug.trim() || groupForm.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
              description: groupForm.description.trim(),
              sub_account_id: accountId,
              created_at: new Date().toISOString()
            });
            toast.success(`Group "${groupForm.name.trim()}" created`);
            setCreateGroupModalOpen(false);
            setGroupForm({ name: "", slug: "", description: "" });
            fetchGroups();
          } catch (err) {
            toast.error("Could not create group");
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label="Group name" required>
            <Input
              required
              autoComplete="off"
              placeholder="e.g. Sales Team"
              value={groupForm.name}
              onChange={(e) => {
                const name = e.target.value;
                const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                setGroupForm({ ...groupForm, name, slug: groupForm.slug || slug });
              }}
            />
          </Field>
          <Field label="URL slug" hint="Filled in from the name. Lowercase letters, numbers and dashes.">
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="sales-team"
              value={groupForm.slug}
              onChange={(e) => setGroupForm({ ...groupForm, slug: e.target.value })}
              className="font-mono"
            />
          </Field>
          <Field label="Description">
            <Textarea
              rows={2}
              placeholder="Optional"
              value={groupForm.description}
              onChange={(e) => setGroupForm({ ...groupForm, description: e.target.value })}
              className="resize-none"
            />
          </Field>
        </div>
      </FormDialog>

      {/* ================= DIALOG: NEW SERVICE MENU ================= */}
      <FormDialog
        open={createServiceModalOpen}
        onOpenChange={setCreateServiceModalOpen}
        size="sm"
        title="New Service Menu"
        description="A menu contacts pick a service from before booking."
        submitText="Create Service Menu"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!serviceForm.name.trim()) return;
          try {
            await addDoc(collection(db, "CalendarServiceMenu"), {
              name: serviceForm.name.trim(),
              status: serviceForm.status,
              sub_account_id: accountId,
              date_updated: new Date().toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }),
              created_at: new Date().toISOString()
            });
            toast.success("Service menu created");
            setCreateServiceModalOpen(false);
            setServiceForm({ name: "", status: "Active" });
            fetchSubServices();
          } catch (err) {
            toast.error("Could not create service menu");
          }
        }}
      >
        <Field label="Name" required>
          <Input
            required
            autoComplete="off"
            placeholder="e.g. Consultations and Demos"
            value={serviceForm.name}
            onChange={(e) => setServiceForm({ ...serviceForm, name: e.target.value })}
          />
        </Field>
      </FormDialog>

      {/* ================= DIALOG: NEW ROOM ================= */}
      <FormDialog
        open={createRoomModalOpen}
        onOpenChange={setCreateRoomModalOpen}
        size="sm"
        title="New Room"
        description="A meeting or conference room appointments can reserve."
        submitText="Create Room"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!roomForm.name.trim()) return;
          try {
            await addDoc(collection(db, "CalendarRoom"), {
              name: roomForm.name.trim(),
              capacity: Number(roomForm.capacity) || 1,
              status: roomForm.status,
              sub_account_id: accountId,
              date_updated: new Date().toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }),
              created_at: new Date().toISOString()
            });
            toast.success("Room created");
            setCreateRoomModalOpen(false);
            setRoomForm({ name: "", capacity: 10, status: "Active" });
            fetchSubServices();
          } catch (err) {
            toast.error("Could not create room");
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label="Room name" required>
            <Input
              required
              autoComplete="off"
              placeholder="e.g. Conference Room A"
              value={roomForm.name}
              onChange={(e) => setRoomForm({ ...roomForm, name: e.target.value })}
            />
          </Field>
          <Field label="Capacity" hint="How many people the room holds.">
            <Input
              type="number"
              inputMode="numeric"
              min="1"
              value={roomForm.capacity}
              onChange={(e) => setRoomForm({ ...roomForm, capacity: Number(e.target.value) })}
              className="tabular-nums"
            />
          </Field>
        </div>
      </FormDialog>

      {/* ================= DIALOG: NEW EQUIPMENT ================= */}
      <FormDialog
        open={createEquipmentModalOpen}
        onOpenChange={setCreateEquipmentModalOpen}
        size="sm"
        title="New Equipment"
        description="Equipment that can be booked alongside appointments."
        submitText="Create Equipment"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!equipmentForm.name.trim()) return;
          try {
            await addDoc(collection(db, "CalendarEquipment"), {
              name: equipmentForm.name.trim(),
              quantity: Number(equipmentForm.quantity) || 1,
              status: equipmentForm.status,
              sub_account_id: accountId,
              date_updated: new Date().toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }),
              created_at: new Date().toISOString()
            });
            toast.success("Equipment created");
            setCreateEquipmentModalOpen(false);
            setEquipmentForm({ name: "", quantity: 5, status: "Active" });
            fetchSubServices();
          } catch (err) {
            toast.error("Could not create equipment");
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label="Equipment name" required>
            <Input
              required
              autoComplete="off"
              placeholder="e.g. Projector and screen"
              value={equipmentForm.name}
              onChange={(e) => setEquipmentForm({ ...equipmentForm, name: e.target.value })}
            />
          </Field>
          <Field label="Quantity" hint="How many units you have.">
            <Input
              type="number"
              inputMode="numeric"
              min="1"
              value={equipmentForm.quantity}
              onChange={(e) => setEquipmentForm({ ...equipmentForm, quantity: Number(e.target.value) })}
              className="tabular-nums"
            />
          </Field>
        </div>
      </FormDialog>

      {/* ================= DIALOG: DATE-SPECIFIC HOURS ================= */}
      <FormDialog
        open={dateSpecificModalOpen}
        onOpenChange={setDateSpecificModalOpen}
        size="sm"
        title="Add Date Override"
        description="Block off a date or give it different hours than the weekly schedule."
        submitText="Add Override"
        onSubmit={(e) => {
          e.preventDefault();
          if (!dateSpecificForm.date) {
            toast.error("Pick a date first.");
            return;
          }
          const updated = [...scheduleData.date_specific_hours, { ...dateSpecificForm }];
          setScheduleData({ ...scheduleData, date_specific_hours: updated });
          setIsScheduleDirty(true);
          setDateSpecificModalOpen(false);
          setDateSpecificForm({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
          toast.success("Date override added");
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label="Date" required>
            <Input
              type="date"
              required
              value={dateSpecificForm.date}
              onChange={(e) => setDateSpecificForm({ ...dateSpecificForm, date: e.target.value })}
              className="tabular-nums"
            />
          </Field>
          <div className="flex items-center justify-between gap-4 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
            <div>
              <label htmlFor="override-unavailable" className="text-[13px] font-medium text-ink">Unavailable all day</label>
              <p className="text-[12px] text-ink-3">Turn off to set custom hours instead.</p>
            </div>
            <Switch
              id="override-unavailable"
              checked={dateSpecificForm.unavailable}
              onCheckedChange={(val) => setDateSpecificForm({ ...dateSpecificForm, unavailable: val })}
            />
          </div>
          {!dateSpecificForm.unavailable && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Start time">
                <NativeSelect value={dateSpecificForm.startTime} onChange={(e) => setDateSpecificForm({ ...dateSpecificForm, startTime: e.target.value })}>
                  {optionsWithCurrent(TIME_OPTIONS, dateSpecificForm.startTime)}
                </NativeSelect>
              </Field>
              <Field label="End time">
                <NativeSelect value={dateSpecificForm.endTime} onChange={(e) => setDateSpecificForm({ ...dateSpecificForm, endTime: e.target.value })}>
                  {optionsWithCurrent(TIME_OPTIONS, dateSpecificForm.endTime)}
                </NativeSelect>
              </Field>
            </div>
          )}
        </div>
      </FormDialog>

      {/* ================= DIALOG: ACTIVITY LOG ================= */}
      <FormDialog
        open={activityModalOpen}
        onOpenChange={setActivityModalOpen}
        title="Calendar Activity Log"
        description="Recent calendar sync and booking events for this account."
        cancelText="Close"
      >
        {loadingLogs ? (
          <div aria-busy="true" className="flex flex-col items-center py-12 text-[13px] text-ink-3">
            <Loader2 aria-hidden="true" className="mb-2 h-5 w-5 animate-spin text-ink-4" />
            Loading activity log…
          </div>
        ) : activityLogs.length === 0 ? (
          <EmptyState
            compact
            icon={CheckCircle2}
            title="No calendar activity yet"
            body="Sync errors, conflicts and booking events will show up here."
          />
        ) : (
          <ul className="-mx-5 divide-y divide-line">
            {activityLogs.map((log) => (
              <li key={log.id} className="px-5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[13px] font-medium text-ink">{log.title || "Calendar event"}</p>
                  <time className="shrink-0 text-[12px] tabular-nums text-ink-3">
                    {log.created_date ? new Date(log.created_date).toLocaleString() : "Recently"}
                  </time>
                </div>
                {log.description && <p className="mt-0.5 text-[12.5px] text-ink-3">{log.description}</p>}
              </li>
            ))}
          </ul>
        )}
      </FormDialog>

      {/* ================= DIALOG: EMBED ================= */}
      <FormDialog
        open={embedModalOpen}
        onOpenChange={setEmbedModalOpen}
        title={selectedEmbedCal ? `Embed ${selectedEmbedCal.title}` : "Embed Calendar"}
        description="Add this booking calendar to your website, landing page or funnel."
        cancelText="Close"
      >
        {selectedEmbedCal && (
          <div className="flex flex-col gap-5">
            <Field label="Embed code" hint="Paste this where the calendar should appear on your page.">
              <Textarea readOnly rows={3} value={embedCode} className="resize-none bg-surface-2 font-mono text-[12px] text-ink-2" />
            </Field>
            <div className="-mt-2 flex justify-end">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(embedCode);
                  toast.success("Embed code copied");
                }}
              >
                <Copy aria-hidden="true" />
                Copy Embed Code
              </Button>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="embed-share-url" className="block text-[12.5px] font-medium text-ink-2">Booking link</label>
              <div className="flex items-center gap-2">
                <Input id="embed-share-url" readOnly value={selectedEmbedCal.shareUrl} className="bg-surface-2 font-mono text-[12px] text-ink-2" />
                <Button
                  size="icon"
                  variant="outline"
                  aria-label="Copy booking link"
                  className="h-9 w-9 shrink-0"
                  onClick={() => {
                    navigator.clipboard.writeText(selectedEmbedCal.shareUrl);
                    toast.success("Booking link copied");
                  }}
                >
                  <Copy aria-hidden="true" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </FormDialog>
    </div>
  );
}
