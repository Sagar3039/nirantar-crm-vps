import { useState, useEffect, useMemo, useCallback } from "react";
import { toast } from "sonner";
import {
  CalendarDays,
  Plus,
  Copy,
  ExternalLink,
  Code,
  Trash2,
  Clock,
  Search,
  Edit2,
  MoreVertical,
  CheckCircle2,
  Layers,
  DoorOpen,
  Wrench,
  Check,
  Info,
  X,
  BookOpen,
  Loader2
} from "lucide-react";
import { cn } from "@/lib/utils";
import { PageHeader, PageTabs, Segmented, StatusPill } from "@/components/app/kit";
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
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from "@/components/ui/dropdown-menu";

// Common time slots from 12:00 AM to 11:30 PM (every 30 mins)
const TIME_OPTIONS = [
  "12:00 AM", "12:30 AM", "01:00 AM", "01:30 AM", "02:00 AM", "02:30 AM",
  "03:00 AM", "03:30 AM", "04:00 AM", "04:30 AM", "05:00 AM", "05:30 AM",
  "06:00 AM", "06:30 AM", "07:00 AM", "07:30 AM", "08:00 AM", "08:30 AM",
  "09:00 AM", "09:30 AM", "10:00 AM", "10:30 AM", "11:00 AM", "11:30 AM",
  "12:00 PM", "12:30 PM", "01:00 PM", "01:30 PM", "02:00 PM", "02:30 PM",
  "03:00 PM", "03:30 PM", "04:00 PM", "04:30 PM", "05:00 PM", "05:30 PM",
  "06:00 PM", "06:30 PM", "07:00 PM", "07:30 PM", "08:00 PM", "08:30 PM",
  "09:00 PM", "09:30 PM", "10:00 PM", "10:30 PM", "11:00 PM", "11:30 PM"
];

// GoHighLevel Timezones
const GHL_TIMEZONES = [
  { value: "GMT-05:00 America/New_York (EST)", label: "GMT-05:00 America/New_York (EST)" },
  { value: "GMT-06:00 America/Chicago (CST)", label: "GMT-06:00 America/Chicago (CST)" },
  { value: "GMT-07:00 America/Denver (MST)", label: "GMT-07:00 America/Denver (MST)" },
  { value: "GMT-08:00 America/Los_Angeles (PST)", label: "GMT-08:00 America/Los_Angeles (PST)" },
  { value: "GMT+00:00 Europe/London (GMT)", label: "GMT+00:00 Europe/London (GMT)" },
  { value: "GMT+01:00 Europe/Paris (CET)", label: "GMT+01:00 Europe/Paris (CET)" },
  { value: "GMT+02:00 Europe/Athens (EET)", label: "GMT+02:00 Europe/Athens (EET)" },
  { value: "GMT+04:00 Asia/Dubai (GST)", label: "GMT+04:00 Asia/Dubai (GST)" },
  { value: "GMT+05:30 Asia/Kolkata (IST)", label: "GMT+05:30 Asia/Kolkata (IST)" },
  { value: "GMT+08:00 Asia/Singapore (SGT)", label: "GMT+08:00 Asia/Singapore (SGT)" },
  { value: "GMT+09:00 Asia/Tokyo (JST)", label: "GMT+09:00 Asia/Tokyo (JST)" },
  { value: "GMT+10:00 Australia/Sydney (AEST)", label: "GMT+10:00 Australia/Sydney (AEST)" },
  { value: "GMT+00:00 UTC (UTC)", label: "GMT+00:00 UTC (UTC)" }
];

// Empty-state icon tile (matches the kit EmptyState icon).
function CloudIllustration({ icon: Icon = Search, className }) {
  return (
    <div className={cn("mx-auto grid h-10 w-10 place-items-center rounded-lg border border-line bg-surface-2", className)}>
      <Icon aria-hidden="true" className="w-[18px] h-[18px] text-ink-3" />
    </div>
  );
}

export default function CalendarSettingsTab({ accountId }) {
  const { user } = useAuth();

  // Primary Tabs (Row 1): 'calendars' | 'preferences' | 'availability' | 'connections'
  const [primaryTab, setPrimaryTab] = useState("calendars");

  // Secondary Tabs under 'calendars' (Row 2): 'calendars' | 'service_menu' | 'rooms' | 'equipment'
  const [secondaryTab, setSecondaryTab] = useState("calendars");

  // Secondary Tabs under 'connections': 'calendars' | 'video' | 'google_organic'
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

  // Calendars from Firestore (Zero Mock Data)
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

  // ================= FETCH CALENDARS (NO MOCK DATA) =================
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
      toast.success("Preferences saved successfully!");
    } catch (err) {
      console.error("Failed to save preferences:", err);
      toast.error("Failed to save preferences. Please try again.");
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
      toast.success("Schedule changes saved!");
    } catch (err) {
      console.error("Failed to save schedule:", err);
      toast.error("Failed to save schedule.");
    } finally {
      setSavingSchedule(false);
    }
  };

  // Helper to get initials
  const getInitials = (name = "") => {
    const parts = name.trim().split(" ");
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return name.slice(0, 2).toUpperCase() || "SK";
  };

  // Selected staff object
  const currentStaff = useMemo(() => {
    return staffList.find((s) => s.id === selectedStaffId) || staffList[0] || {
      id: "default",
      name: user?.name || "Sonju Jana",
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

  // Handle Save Calendar Modal
  const handleSaveCalendar = async (e) => {
    e.preventDefault();
    if (!calForm.name.trim()) {
      toast.error("Please enter a calendar name.");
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
        toast.success("Calendar updated successfully!");
      } else {
        await addDoc(collection(db, "BookingCalendar"), {
          ...payload,
          created_at: new Date().toISOString()
        });
        toast.success("New calendar created!");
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
      toast.error("Failed to save calendar. Please check permissions.");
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
    if (!confirm(`Delete calendar "${cal.title}" permanently?`)) return;
    try {
      await deleteDoc(doc(db, "BookingCalendar", cal.id));
      toast.success("Calendar deleted");
      fetchCalendars();
    } catch (err) {
      toast.error("Could not delete calendar");
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Calendars" description="Bookable calendars, team availability and the calendar accounts they sync with.">
        <PageTabs
          value={primaryTab}
          onChange={setPrimaryTab}
          items={[
            { key: "calendars", label: "Calendars" },
            { key: "preferences", label: "Preferences" },
            { key: "availability", label: "Availability" },
            { key: "connections", label: "Connections" }
          ]}
        />
      </PageHeader>

      {/* ================= TAB 1: CALENDARS ================= */}
      {primaryTab === "calendars" && (
        <div className="space-y-4">
          <Segmented
            value={secondaryTab}
            onChange={setSecondaryTab}
            items={[
              { key: "calendars", label: "Calendars" },
              { key: "service_menu", label: "Service Menu" },
              { key: "rooms", label: "Rooms" },
              { key: "equipment", label: "Equipment" }
            ]}
          />

          {/* SCREEN 1: CALENDARS (Live Data) */}
          {secondaryTab === "calendars" && (
            <div className="flex flex-col lg:flex-row gap-6 pt-1 items-start">
              {/* Left Sub-Panel: Groups & All Calendars */}
              <div className="w-full lg:w-48 flex-shrink-0 space-y-3">
                <button
                  type="button"
                  onClick={() => setSelectedGroupFilter("all")}
                  className={cn(
                    "w-full text-left h-8 px-2.5 rounded-md text-[13px] flex items-center justify-between cursor-pointer transition-colors",
                    selectedGroupFilter === "all"
                      ? "bg-surface-3 text-ink font-medium"
                      : "text-ink-3 hover:bg-surface-2 hover:text-ink"
                  )}
                >
                  <span>All calendars</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{calendars.length}</span>
                </button>

                <div className="space-y-1 pt-1">
                  <p className="eyebrow px-2.5 pt-2 pb-1">
                    Groups
                  </p>

                  <button
                    type="button"
                    onClick={() => setSelectedGroupFilter("not_grouped")}
                    className={cn(
                      "w-full text-left h-8 px-2.5 rounded-md text-[13px] flex items-center justify-between cursor-pointer transition-colors",
                      selectedGroupFilter === "not_grouped"
                        ? "bg-surface-3 text-ink font-medium"
                        : "text-ink-3 hover:bg-surface-2 hover:text-ink"
                    )}
                  >
                    <span>Not grouped</span>
                    <span className="text-[12px] tabular-nums text-ink-3">
                      {calendars.filter((c) => !c.group).length}
                    </span>
                  </button>

                  {groups.map((grp) => (
                    <button
                      key={grp.id}
                      type="button"
                      onClick={() => setSelectedGroupFilter(grp.id)}
                      className={cn(
                        "w-full text-left h-8 px-2.5 rounded-md text-[13px] flex items-center justify-between cursor-pointer transition-colors",
                        selectedGroupFilter === grp.id
                          ? "bg-surface-3 text-ink font-medium"
                          : "text-ink-3 hover:bg-surface-2 hover:text-ink"
                      )}
                    >
                      <span className="truncate">{grp.name}</span>
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => setCreateGroupModalOpen(true)}
                    className="w-full text-left h-8 px-2.5 rounded-md text-[13px] text-ink-3 hover:bg-surface-2 hover:text-ink transition-colors flex items-center gap-1.5 cursor-pointer"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>New Group</span>
                  </button>
                </div>
              </div>

              {/* Right Main Table Area */}
              <div className="flex-1 w-full space-y-4 min-w-0">
                {/* Filter Row */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    {/* Status Dropdown */}
                    <Select value={statusFilter} onValueChange={setStatusFilter}>
                      <SelectTrigger className="h-8 px-2.5 text-[12.5px] font-medium rounded-lg bg-surface-1 border-line w-28">
                        <span className="text-ink-3 mr-1">Status:</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="inactive">Inactive</SelectItem>
                      </SelectContent>
                    </Select>

                    {/* Type Dropdown */}
                    <Select value={typeFilter} onValueChange={setTypeFilter}>
                      <SelectTrigger className="h-8 px-2.5 text-[12.5px] font-medium rounded-lg bg-surface-1 border-line w-28">
                        <span className="text-ink-3 mr-1">Type:</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All</SelectItem>
                        <SelectItem value="personal">Personal</SelectItem>
                        <SelectItem value="round_robin">Round robin</SelectItem>
                      </SelectContent>
                    </Select>

                    {/* Owned by Dropdown */}
                    <Select value={ownedByFilter} onValueChange={setOwnedByFilter}>
                      <SelectTrigger className="h-8 px-2.5 text-[12.5px] font-medium rounded-lg bg-surface-1 border-line w-36">
                        <span className="text-ink-3 mr-1">Owned by:</span>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="anyone">Anyone</SelectItem>
                        {staffList.map((s) => (
                          <SelectItem key={s.id} value={s.id}>
                            {s.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-2">
                    {/* Search box: Q Calendar/group name */}
                    <div className="relative w-56 sm:w-64">
                      <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Search calendars or groups"
                        aria-label="Search calendars and groups" className="w-full h-8 bg-surface-1 border border-line rounded-lg pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                      />
                    </div>

                    {/* + New calendar Blue Button */}
                    <Button
                      onClick={() => {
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
                        setCreateCalModalOpen(true);
                      }}
                      size="sm" className="shrink-0"
                    >
                      <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                      <span>New Calendar</span>
                    </Button>
                  </div>
                </div>

                {/* Table */}
                <div className="panel overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[13px]">
                      <thead className="border-b border-line text-ink-3 text-[12px]">
                        <tr>
                          <th className="px-5 py-3 font-medium">Calendar name</th>
                          <th className="px-4 py-3 font-medium">Group</th>
                          <th className="px-4 py-3 font-medium">Duration</th>
                          <th className="px-4 py-3 font-medium">Type</th>
                          <th className="px-4 py-3 font-medium">Status</th>
                          <th className="px-4 py-3 font-medium">Date updated</th>
                          <th className="px-4 py-3 text-right font-medium">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {loadingCalendars ? (
                          <tr>
                            <td colSpan={7} className="py-12 text-center text-ink-3">
                              <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto text-ink-4 mb-2" />
                              <span>Loading calendars…</span>
                            </td>
                          </tr>
                        ) : filteredCalendars.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="py-16 text-center">
                              <CloudIllustration icon={CalendarDays} className="mb-3" />
                              <p className="text-[14px] font-semibold text-ink">No calendars yet</p>
                              <p className="text-xs text-ink-3 mt-0.5">
                                Create a calendar so contacts can book time with you or your team.
                              </p>
                            </td>
                          </tr>
                        ) : (
                          filteredCalendars.map((cal) => {
                            const shareUrl = `${origin}/book/${accountId}/${cal.slug}`;
                            const isActive = cal.status === "Active";

                            return (
                              <tr key={cal.id} className="hover:bg-surface-2 transition-colors group">
                                <td className="px-5 py-3.5">
                                  <div>
                                    <p className="font-semibold text-ink">{cal.title}</p>
                                    <div className="flex items-center gap-1 text-[11px] text-ink-3 font-mono mt-0.5">
                                      <span>Id: {cal.id}</span>
                                      <button aria-label="Copy Calendar ID"
                                        type="button"
                                        onClick={() => {
                                          navigator.clipboard.writeText(cal.id);
                                          toast.success("Calendar ID copied!");
                                        }}
                                        className="hover:text-ink transition-colors cursor-pointer"
                                        title="Copy Calendar ID"
                                      >
                                        <Copy aria-hidden="true" className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-4 py-3.5 text-ink-3">
                                  {cal.group || "—"}
                                </td>
                                <td className="px-4 py-3.5 text-ink font-medium">
                                  {cal.duration} min
                                </td>
                                <td className="px-4 py-3.5 text-ink-3">
                                  {cal.type || "Personal"}
                                </td>
                                <td className="px-4 py-3.5">
                                  <StatusPill tone={isActive ? "green" : "neutral"}>{cal.status}</StatusPill>
                                </td>
                                <td className="px-4 py-3.5 text-ink-3 text-[11px]">
                                  {cal.date_updated}
                                </td>
                                <td className="px-4 py-3.5 text-right">
                                  <div className="flex items-center justify-end gap-1.5 text-ink-3" onClick={(e) => e.stopPropagation()}>
                                    {/* Edit icon */}
                                    <button aria-label="Edit calendar"
                                      type="button"
                                      onClick={() => {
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
                                      }}
                                      className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                                      title="Edit calendar"
                                    >
                                      <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                                    </button>

                                    {/* Share / Open link icon */}
                                    <button aria-label="Open booking page in new tab"
                                      type="button"
                                      onClick={() => window.open(shareUrl, "_blank")}
                                      className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                                      title="Open booking page in new tab"
                                    >
                                      <ExternalLink aria-hidden="true" className="w-3.5 h-3.5" />
                                    </button>

                                    {/* Embed Code icon */}
                                    <button aria-label="Get embed code"
                                      type="button"
                                      onClick={() => {
                                        setSelectedEmbedCal({ ...cal, shareUrl });
                                        setEmbedModalOpen(true);
                                      }}
                                      className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                                      title="Get embed code"
                                    >
                                      <Code aria-hidden="true" className="w-3.5 h-3.5" />
                                    </button>

                                    {/* ⋮ Menu */}
                                    <DropdownMenu>
                                      <DropdownMenuTrigger asChild>
                                        <button aria-label="More actions"
                                          type="button"
                                          className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                                        >
                                          <MoreVertical aria-hidden="true" className="w-3.5 h-3.5" />
                                        </button>
                                      </DropdownMenuTrigger>
                                      <DropdownMenuContent align="end" className="w-44 text-xs">
                                        <DropdownMenuItem onClick={() => {
                                          navigator.clipboard.writeText(shareUrl);
                                          toast.success("Public booking link copied!");
                                        }}>
                                          <Copy aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                                          <span>Copy link</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => handleToggleStatus(cal)}>
                                          <Check aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                                          <span>{isActive ? "Deactivate" : "Activate"}</span>
                                        </DropdownMenuItem>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                          onClick={() => handleDeleteCalendar(cal)}
                                          className="text-destructive font-medium cursor-pointer"
                                        >
                                          <Trash2 aria-hidden="true" className="w-3.5 h-3.5 mr-2" />
                                          <span>Delete calendar</span>
                                        </DropdownMenuItem>
                                      </DropdownMenuContent>
                                    </DropdownMenu>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* Pagination Footer */}
                  <div className="p-3 border-t border-line flex items-center justify-end gap-1.5 text-xs text-ink-3">
                    <button
                      type="button"
                      disabled
                      className="px-2.5 py-1 rounded border border-line text-ink-4 cursor-not-allowed text-[11px]"
                    >
                      Previous
                    </button>
                    <span aria-current="page" className="w-7 h-7 rounded-md bg-surface-4 text-ink font-medium flex items-center justify-center text-[12px] tabular-nums">
                      1
                    </span>
                    <button
                      type="button"
                      disabled
                      className="px-2.5 py-1 rounded border border-line text-ink-4 cursor-not-allowed text-[11px]"
                    >
                      Next
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SCREEN 2: SERVICE MENU */}
          {secondaryTab === "service_menu" && (
            <div className="space-y-4 pt-1">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">Service menu</h2>
                <div className="flex items-center gap-2">
                  <div className="relative w-56 sm:w-64">
                    <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={serviceSearch}
                      onChange={(e) => setServiceSearch(e.target.value)}
                      placeholder="Service menu name"
                      aria-label="Search calendars and groups" className="w-full h-8 bg-surface-1 border border-line rounded-lg pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                  <Button
                    onClick={() => setCreateServiceModalOpen(true)}
                    size="sm"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>Create service menu</span>
                  </Button>
                </div>
              </div>

              <div className="panel overflow-hidden">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-line text-ink-3 text-[12px]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Service menu name</th>
                      <th className="px-5 py-3 font-medium">Date updated</th>
                      <th className="px-5 py-3 font-medium">Status</th>
                      <th className="px-5 py-3 text-right font-medium">Action dropdown</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {serviceMenus.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="py-24 text-center">
                          <div className="max-w-md mx-auto space-y-4">
                            <CloudIllustration icon={CalendarDays} />
                            <div className="space-y-1">
                              <p className="text-[13.5px] font-semibold text-ink">Create your customized service menu</p>
                              <p className="text-xs text-ink-3">Start by creating a new service menu and adding Groups to it</p>
                            </div>
                            <Button
                              onClick={() => setCreateServiceModalOpen(true)}
                              size="sm"
                            >
                              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                              <span>Add Service Menu</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      serviceMenus.map((sm) => (
                        <tr key={sm.id} className="hover:bg-surface-2">
                          <td className="px-5 py-3.5 font-semibold text-ink">{sm.name}</td>
                          <td className="px-5 py-3.5 text-ink-3">{sm.date_updated || "Recently"}</td>
                          <td className="px-5 py-3.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                              {sm.status}
                            </span>
                          </td>
                          <td className="px-5 py-3.5 text-right text-ink-3">
                            <button aria-label="Delete service menu"
                              onClick={async () => {
                                if (!confirm(`Delete service menu "${sm.name}"?`)) return;
                                await deleteDoc(doc(db, "CalendarServiceMenu", sm.id));
                                fetchSubServices();
                                toast.success("Service menu deleted");
                              }}
                              className="p-1 hover:text-destructive"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SCREEN 3: ROOMS */}
          {secondaryTab === "rooms" && (
            <div className="space-y-4 pt-1">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">Rooms</h2>
                <div className="flex items-center gap-2">
                  <div className="relative w-56 sm:w-64">
                    <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={roomSearch}
                      onChange={(e) => setRoomSearch(e.target.value)}
                      placeholder="Room name"
                      aria-label="Search calendars and groups" className="w-full h-8 bg-surface-1 border border-line rounded-lg pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                  <Button
                    onClick={() => setCreateRoomModalOpen(true)}
                    size="sm"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>Create room</span>
                  </Button>
                </div>
              </div>

              <div className="panel overflow-hidden">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-line text-ink-3 text-[12px]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Name</th>
                      <th className="px-4 py-3 font-medium">Total capacity</th>
                      <th className="px-4 py-3 font-medium">Services associated to</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Date updated</th>
                      <th className="px-4 py-3 text-right font-medium">Action dropdown</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {rooms.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-24 text-center">
                          <div className="max-w-md mx-auto space-y-4">
                            <CloudIllustration icon={DoorOpen} />
                            <div className="space-y-1">
                              <p className="text-[13.5px] font-semibold text-ink">No rooms found</p>
                              <p className="text-xs text-ink-3">No rooms found in this location</p>
                            </div>
                            <Button
                              onClick={() => setCreateRoomModalOpen(true)}
                              size="sm"
                            >
                              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                              <span>Add new room</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      rooms.map((r) => (
                        <tr key={r.id} className="hover:bg-surface-2">
                          <td className="px-5 py-3.5 font-semibold text-ink">{r.name}</td>
                          <td className="px-4 py-3.5 text-ink-3">{r.capacity}</td>
                          <td className="px-4 py-3.5 text-ink-3">—</td>
                          <td className="px-4 py-3.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                              {r.status}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-ink-3">{r.date_updated || "Recently"}</td>
                          <td className="px-4 py-3.5 text-right text-ink-3">
                            <button aria-label="Delete room"
                              onClick={async () => {
                                if (!confirm(`Delete room "${r.name}"?`)) return;
                                await deleteDoc(doc(db, "CalendarRoom", r.id));
                                fetchSubServices();
                                toast.success("Room deleted");
                              }}
                              className="p-1 hover:text-destructive"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SCREEN 4: EQUIPMENT */}
          {secondaryTab === "equipment" && (
            <div className="space-y-4 pt-1">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-ink">Equipment</h2>
                <div className="flex items-center gap-2">
                  <div className="relative w-56 sm:w-64">
                    <Search aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={equipmentSearch}
                      onChange={(e) => setEquipmentSearch(e.target.value)}
                      placeholder="Name"
                      aria-label="Search calendars and groups" className="w-full h-8 bg-surface-1 border border-line rounded-lg pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    />
                  </div>
                  <Button
                    onClick={() => setCreateEquipmentModalOpen(true)}
                    size="sm"
                  >
                    <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                    <span>Create equipment</span>
                  </Button>
                </div>
              </div>

              <div className="panel overflow-hidden">
                <table className="w-full text-left text-[13px]">
                  <thead className="border-b border-line text-ink-3 text-[12px]">
                    <tr>
                      <th className="px-5 py-3 font-medium">Name</th>
                      <th className="px-4 py-3 font-medium">Total quantity</th>
                      <th className="px-4 py-3 font-medium">Services associated to</th>
                      <th className="px-4 py-3 font-medium">Status</th>
                      <th className="px-4 py-3 font-medium">Date updated</th>
                      <th className="px-4 py-3 text-right font-medium">Action dropdown</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {equipmentList.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-24 text-center">
                          <div className="max-w-md mx-auto space-y-4">
                            <CloudIllustration icon={Wrench} />
                            <div className="space-y-1">
                              <p className="text-[13.5px] font-semibold text-ink">No equipment found</p>
                              <p className="text-xs text-ink-3">No equipment found in this location</p>
                            </div>
                            <Button
                              onClick={() => setCreateEquipmentModalOpen(true)}
                              size="sm"
                            >
                              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                              <span>Add new equipment</span>
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      equipmentList.map((eq) => (
                        <tr key={eq.id} className="hover:bg-surface-2">
                          <td className="px-5 py-3.5 font-semibold text-ink">{eq.name}</td>
                          <td className="px-4 py-3.5 text-ink-3">{eq.quantity}</td>
                          <td className="px-4 py-3.5 text-ink-3">—</td>
                          <td className="px-4 py-3.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                              {eq.status}
                            </span>
                          </td>
                          <td className="px-4 py-3.5 text-ink-3">{eq.date_updated || "Recently"}</td>
                          <td className="px-4 py-3.5 text-right text-ink-3">
                            <button aria-label="Delete equipment"
                              onClick={async () => {
                                if (!confirm(`Delete equipment "${eq.name}"?`)) return;
                                await deleteDoc(doc(db, "CalendarEquipment", eq.id));
                                fetchSubServices();
                                toast.success("Equipment deleted");
                              }}
                              className="p-1 hover:text-destructive"
                            >
                              <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: PREFERENCES (Matching FranNest-LLC-11-05-2026_12_13_AM.png) ================= */}
      {primaryTab === "preferences" && (
        <div className="space-y-6 max-w-5xl pt-1">
          {/* Header */}
          <div>
            <h2 className="text-[15px] font-semibold text-ink">Preferences</h2>
            <div className="flex items-center gap-6 border-b border-line text-xs sm:text-sm font-medium mt-3">
              <button
                type="button"
                className="pb-2.5 font-semibold text-blue-400 border-b-2 border-blue-600 -mb-[1px]"
              >
                Account preference
              </button>
            </div>
          </div>

          {/* Section 1: In app preferences */}
          <div className="space-y-6 pt-2">
            <div>
              <h3 className="text-[13.5px] font-semibold text-ink">In app preferences</h3>
              <p className="text-xs text-ink-3 mt-0.5">Set preferences like start day for the app</p>
            </div>

            <div className="border-t border-line pt-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
                <div className="text-xs font-semibold text-ink">
                  View options
                </div>
                <div className="md:col-span-3 max-w-md space-y-1.5">
                  <Label className="text-xs text-ink-3 font-normal">Week starts on</Label>
                  <Select
                    value={preferences.in_app.week_starts_on}
                    onValueChange={(val) => setPreferences({
                      ...preferences,
                      in_app: { ...preferences.in_app, week_starts_on: val }
                    })}
                  >
                    <SelectTrigger className="h-9 text-xs rounded-md bg-surface-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Sunday">Sunday</SelectItem>
                      <SelectItem value="Monday">Monday</SelectItem>
                      <SelectItem value="Saturday">Saturday</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            <div className="border-t border-line pt-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
                <div className="text-xs font-semibold text-ink">
                  Services
                </div>
                <div className="md:col-span-3 max-w-md space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-ink">Service menu</span>
                    <Switch
                      checked={preferences.in_app.services.service_menu}
                      onCheckedChange={(checked) => setPreferences({
                        ...preferences,
                        in_app: {
                          ...preferences.in_app,
                          services: { ...preferences.in_app.services, service_menu: checked }
                        }
                      })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-ink">Rooms</span>
                    <Switch
                      checked={preferences.in_app.services.rooms}
                      onCheckedChange={(checked) => setPreferences({
                        ...preferences,
                        in_app: {
                          ...preferences.in_app,
                          services: { ...preferences.in_app.services, rooms: checked }
                        }
                      })}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-ink">Equipments</span>
                    <Switch
                      checked={preferences.in_app.services.equipments}
                      onCheckedChange={(checked) => setPreferences({
                        ...preferences,
                        in_app: {
                          ...preferences.in_app,
                          services: { ...preferences.in_app.services, equipments: checked }
                        }
                      })}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Section 2: Widget preferences */}
          <div className="space-y-6 pt-6 border-t border-line">
            <div>
              <h3 className="text-[13.5px] font-semibold text-ink">Widget preferences</h3>
              <p className="text-xs text-ink-3 mt-0.5">Set preferences like language for widget</p>
            </div>

            <div className="border-t border-line pt-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
                <div className="text-xs font-semibold text-ink">
                  Language and region
                </div>
                <div className="md:col-span-3 max-w-md space-y-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs text-ink-3 font-normal">Language</Label>
                    <Select
                      value={preferences.widget.language}
                      onValueChange={(val) => setPreferences({
                        ...preferences,
                        widget: { ...preferences.widget, language: val }
                      })}
                    >
                      <SelectTrigger className="h-9 text-xs rounded-md bg-surface-1">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="English">English</SelectItem>
                        <SelectItem value="Spanish">Spanish</SelectItem>
                        <SelectItem value="French">French</SelectItem>
                        <SelectItem value="German">German</SelectItem>
                        <SelectItem value="Portuguese">Portuguese</SelectItem>
                        <SelectItem value="Hindi">Hindi</SelectItem>
                        <SelectItem value="Japanese">Japanese</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs text-ink-3 font-normal">Time format</Label>
                    <Select
                      value={preferences.widget.time_format}
                      onValueChange={(val) => setPreferences({
                        ...preferences,
                        widget: { ...preferences.widget, time_format: val }
                      })}
                    >
                      <SelectTrigger className="h-9 text-xs rounded-md bg-surface-1">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1:30 PM">1:30 PM</SelectItem>
                        <SelectItem value="13:30">13:30</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            </div>

            <div className="border-t border-line pt-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-start">
                <div className="text-xs font-semibold text-ink">
                  View options
                </div>
                <div className="md:col-span-3 max-w-md space-y-1.5">
                  <Label className="text-xs text-ink-3 font-normal">Week starts on</Label>
                  <Select
                    value={preferences.widget.week_starts_on}
                    onValueChange={(val) => setPreferences({
                      ...preferences,
                      widget: { ...preferences.widget, week_starts_on: val }
                    })}
                  >
                    <SelectTrigger className="h-9 text-xs rounded-md bg-surface-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Sunday">Sunday</SelectItem>
                      <SelectItem value="Monday">Monday</SelectItem>
                      <SelectItem value="Saturday">Saturday</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </div>

          {/* Save preferences button bottom right */}
          <div className="pt-6 flex justify-end">
            <Button
              onClick={handleSavePreferences}
              disabled={savingPrefs}
              className="h-9 px-5 rounded-md text-xs font-semibold bg-primary hover:bg-[#3b76f6] text-white cursor-pointer shadow-xs"
            >
              {savingPrefs ? "Saving…" : "Save preferences"}
            </Button>
          </div>
        </div>
      )}

      {/* ================= TAB 3: AVAILABILITY (Matching FranNest-LLC-11-05-2026_12_14_AM.png) ================= */}
      {primaryTab === "availability" && (
        <div className="space-y-4 pt-1 max-w-6xl">
          {/* Top Banner */}
          {!bannerDismissed && (
            <div className="p-3 bg-blue-500/7 border border-blue-500/30 dark:bg-blue-950/30 dark:border-blue-900 rounded-lg flex items-center justify-between text-xs text-ink">
              <div className="flex items-center gap-2">
                <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-amber-500/15 text-amber-300 dark:bg-amber-950 dark:text-amber-300">
                  New
                </span>
                <span>Simplify your availability with schedules!</span>
                <a href="#learn-more" onClick={(e) => { e.preventDefault(); toast.info("Schedules allow one-click availability assignment across multiple calendars."); }} className="text-blue-400 font-semibold hover:underline">
                  Learn more
                </a>
              </div>
              <button aria-label="Dismiss"
                type="button"
                onClick={() => setBannerDismissed(true)}
                className="text-ink-3 hover:text-ink cursor-pointer"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Schedules Header */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <div>
              <h2 className="text-[14px] font-semibold text-ink">Schedules</h2>
              <p className="text-xs text-ink-3">
                Schedules let you manage availability centrally and apply it across multiple calendars
              </p>
            </div>
            <Button
              onClick={handleSaveSchedule}
              disabled={savingSchedule}
              className={cn(
                "h-8 px-4 rounded-md text-xs font-semibold cursor-pointer",
                isScheduleDirty
                  ? "bg-primary hover:bg-[#3b76f6] text-white shadow-xs"
                  : "bg-blue-500/25 text-blue-300 dark:bg-blue-900 dark:text-blue-300 hover:bg-blue-300"
              )}
            >
              {savingSchedule ? "Saving…" : "Save changes"}
            </Button>
          </div>

          {/* User selector dropdown (SJ Sonju Jana ⌄) */}
          <div className="w-64">
            <Select value={selectedStaffId} onValueChange={(id) => setSelectedStaffId(id)}>
              <SelectTrigger className="h-9 px-2.5 text-xs font-medium rounded-lg bg-surface-1 border-line">
                <div className="flex items-center gap-2">
                  <span className="w-6 h-6 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-semibold flex items-center justify-center shrink-0">
                    {getInitials(currentStaff.name)}
                  </span>
                  <span className="font-semibold text-ink truncate">{currentStaff.name}</span>
                </div>
              </SelectTrigger>
              <SelectContent>
                {staffList.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-500/15 text-blue-300 text-[10px] font-semibold flex items-center justify-center">
                        {getInitials(s.name)}
                      </span>
                      <span>{s.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Schedules Tab Bar */}
          <div className="flex items-center justify-between border-b border-line pt-2 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="pb-2 font-semibold text-blue-400 border-b-2 border-blue-600 -mb-[1px] flex items-center gap-2"
              >
                <span>{scheduleData.schedule_name}</span>
                {scheduleData.is_default && (
                  <span className="text-[10px] font-normal text-ink-3">Default</span>
                )}
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                const name = prompt("Enter new schedule name:", "Evening Hours");
                if (name?.trim()) {
                  setScheduleData({ ...scheduleData, schedule_name: name.trim() });
                  setIsScheduleDirty(true);
                  toast.success(`Schedule "${name}" created!`);
                }
              }}
              className="text-xs font-semibold text-blue-400 hover:text-blue-300 flex items-center gap-1 cursor-pointer"
            >
              <Plus aria-hidden="true" className="w-3.5 h-3.5" />
              <span>Create schedule</span>
            </button>
          </div>

          {/* Schedule Controls Bar: Active on ⓘ, Timezone ⓘ, Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-3">
              {/* Active on */}
              <div className="space-y-1">
                <span className="text-[11px] text-ink-3 font-medium flex items-center gap-1">
                  <span>Active on</span>
                  <Info aria-hidden="true" className="w-3 h-3" />
                </span>
                <Select
                  value={String(scheduleData.active_calendars_count)}
                  onValueChange={(c) => {
                    setScheduleData({ ...scheduleData, active_calendars_count: Number(c) });
                    setIsScheduleDirty(true);
                  }}
                >
                  <SelectTrigger className="h-8 px-2.5 text-xs rounded-md bg-surface-1 border-line w-36">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="1">1 calendar</SelectItem>
                    <SelectItem value="2">2 calendars</SelectItem>
                    <SelectItem value="4">All calendars ({calendars.length})</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Timezone */}
              <div className="space-y-1">
                <span className="text-[11px] text-ink-3 font-medium flex items-center gap-1">
                  <span>Timezone</span>
                  <Info aria-hidden="true" className="w-3 h-3" />
                </span>
                <Select
                  value={scheduleData.timezone}
                  onValueChange={(tz) => {
                    setScheduleData({ ...scheduleData, timezone: tz });
                    setIsScheduleDirty(true);
                  }}
                >
                  <SelectTrigger className="h-8 px-2.5 text-xs rounded-md bg-surface-1 border-line w-64 truncate">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {GHL_TIMEZONES.map((tz) => (
                      <SelectItem key={tz.value} value={tz.value}>
                        {tz.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Actions: Edit, Copy, Delete, ⋮ */}
            <div className="flex items-center gap-1 text-ink-3">
              <button
                type="button"
                onClick={() => {
                  const newName = prompt("Rename schedule:", scheduleData.schedule_name);
                  if (newName?.trim()) {
                    setScheduleData({ ...scheduleData, schedule_name: newName.trim() });
                    setIsScheduleDirty(true);
                  }
                }}
                className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                title="Edit schedule name"
              >
                <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setScheduleData({ ...scheduleData, schedule_name: `${scheduleData.schedule_name} (Copy)` });
                  setIsScheduleDirty(true);
                  toast.success("Schedule duplicated!");
                }}
                className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                title="Duplicate schedule"
              >
                <Copy aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirm("Reset schedule to defaults?")) {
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
                  }
                }}
                className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
                title="Delete schedule"
              >
                <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
              <button aria-label="More actions"
                type="button"
                className="p-1.5 rounded-md hover:bg-surface-3 hover:text-ink transition-colors cursor-pointer"
              >
                <MoreVertical aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 2-Column Split Layout */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 pt-4">
            {/* Left Column (Weekly working hours - 7 cols) */}
            <div className="lg:col-span-7 space-y-4">
              <div>
                <h3 className="text-xs font-semibold text-ink">Weekly working hours</h3>
                <p className="text-[11px] text-ink-3 mt-0.5">
                  Set working days and hours here to determine when availability appears on calendars
                </p>
              </div>

              <div className="divide-y divide-border/60 border-t border-b border-line">
                {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => {
                  const dayData = scheduleData.weekly_hours[day] || { enabled: false, slots: [] };
                  const isChecked = dayData.enabled;

                  const handleToggleDay = (checked) => {
                    const updated = { ...scheduleData.weekly_hours };
                    updated[day] = {
                      enabled: checked,
                      slots: checked && (!dayData.slots || dayData.slots.length === 0)
                        ? [{ start: "08:00 AM", end: "05:00 PM" }]
                        : dayData.slots
                    };
                    setScheduleData({ ...scheduleData, weekly_hours: updated });
                    setIsScheduleDirty(true);
                  };

                  const handleAddSlot = () => {
                    const updated = { ...scheduleData.weekly_hours };
                    const curSlots = [...(updated[day].slots || [])];
                    curSlots.push({ start: "01:00 PM", end: "05:00 PM" });
                    updated[day].slots = curSlots;
                    setScheduleData({ ...scheduleData, weekly_hours: updated });
                    setIsScheduleDirty(true);
                  };

                  const handleRemoveSlot = (index) => {
                    const updated = { ...scheduleData.weekly_hours };
                    const curSlots = updated[day].slots.filter((_, i) => i !== index);
                    if (curSlots.length === 0) {
                      updated[day].enabled = false;
                    }
                    updated[day].slots = curSlots;
                    setScheduleData({ ...scheduleData, weekly_hours: updated });
                    setIsScheduleDirty(true);
                  };

                  const handleSlotChange = (index, key, val) => {
                    const updated = { ...scheduleData.weekly_hours };
                    const curSlots = [...updated[day].slots];
                    curSlots[index] = { ...curSlots[index], [key]: val };
                    updated[day].slots = curSlots;
                    setScheduleData({ ...scheduleData, weekly_hours: updated });
                    setIsScheduleDirty(true);
                  };

                  const handleCopyToAllWeekdays = () => {
                    const updated = { ...scheduleData.weekly_hours };
                    const sourceSlots = dayData.slots || [{ start: "08:00 AM", end: "05:00 PM" }];
                    ["Mon", "Tue", "Wed", "Thu", "Fri"].forEach((wDay) => {
                      updated[wDay] = {
                        enabled: true,
                        slots: JSON.parse(JSON.stringify(sourceSlots))
                      };
                    });
                    setScheduleData({ ...scheduleData, weekly_hours: updated });
                    setIsScheduleDirty(true);
                    toast.success(`Copied ${day} hours to Monday–Friday!`);
                  };

                  return (
                    <div key={day} className="py-3 flex items-start gap-4">
                      {/* Checkbox and Day label */}
                      <div className="flex items-center gap-2.5 w-16 pt-1.5 shrink-0">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={(e) => handleToggleDay(e.target.checked)}
                          className="w-4 h-4 rounded border-line-2 text-blue-400 focus-visible:ring-blue-500 cursor-pointer"
                        />
                        <span className={cn("text-xs font-semibold", isChecked ? "text-ink" : "text-ink-3")}>
                          {day}
                        </span>
                      </div>

                      {/* Time Slots or Unavailable */}
                      <div className="flex-1 min-w-0">
                        {!isChecked ? (
                          <div className="pt-1.5 text-xs text-ink-3">
                            Unavailable
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {dayData.slots.map((slot, sIdx) => (
                              <div key={sIdx} className="flex items-center gap-2 text-xs">
                                <span className="text-[11px] text-ink-3 hidden sm:inline">Start time</span>
                                <Select
                                  value={slot.start}
                                  onValueChange={(val) => handleSlotChange(sIdx, "start", val)}
                                >
                                  <SelectTrigger className="h-8 px-2 text-xs rounded-md bg-surface-1 border-line w-28">
                                    <Clock aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 mr-1 shrink-0" />
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {TIME_OPTIONS.map((t) => (
                                      <SelectItem key={t} value={t}>
                                        {t}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>

                                <span className="text-[11px] text-ink-3 hidden sm:inline">End time</span>
                                <Select
                                  value={slot.end}
                                  onValueChange={(val) => handleSlotChange(sIdx, "end", val)}
                                >
                                  <SelectTrigger className="h-8 px-2 text-xs rounded-md bg-surface-1 border-line w-28">
                                    <Clock aria-hidden="true" className="w-3.5 h-3.5 text-ink-3 mr-1 shrink-0" />
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {TIME_OPTIONS.map((t) => (
                                      <SelectItem key={t} value={t}>
                                        {t}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>

                                {/* Action icons */}
                                <button aria-label="Add time interval"
                                  type="button"
                                  onClick={handleAddSlot}
                                  className="p-1 hover:text-ink text-ink-3 cursor-pointer"
                                  title="Add time interval"
                                >
                                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label="Remove time interval"
                                  type="button"
                                  onClick={() => handleRemoveSlot(sIdx)}
                                  className="p-1 hover:text-destructive text-ink-3 cursor-pointer"
                                  title="Remove time interval"
                                >
                                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label="Copy hours to weekdays"
                                  type="button"
                                  onClick={handleCopyToAllWeekdays}
                                  className="p-1 hover:text-ink text-ink-3 cursor-pointer"
                                  title="Copy hours to weekdays"
                                >
                                  <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right Column (Date specific hours - 5 cols) */}
            <div className="lg:col-span-5 space-y-4">
              <div>
                <h3 className="text-xs font-semibold text-ink">Date specific hours</h3>
                <p className="text-[11px] text-ink-3 mt-0.5">
                  Override weekly hours by marking availability/unavailability for specific dates.
                </p>
              </div>

              <div>
                <Button
                  variant="outline"
                  onClick={() => setDateSpecificModalOpen(true)}
                  className="h-8 px-3 rounded-md text-xs font-semibold gap-1.5 cursor-pointer"
                >
                  <Plus aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Add Date-Specific Hours</span>
                </Button>
              </div>

              {/* Date Specific Hours Content */}
              {scheduleData.date_specific_hours.length === 0 ? (
                <div className="py-16 text-center">
                  <CloudIllustration icon={Search} className="mb-3" />
                  <p className="text-xs font-semibold text-ink">No date specific time added</p>
                  <p className="text-[11px] text-ink-3 mt-0.5">
                    You can add/remove specific date and time to your availability.
                  </p>
                </div>
              ) : (
                <div className="space-y-2 pt-2">
                  {scheduleData.date_specific_hours.map((dItem, idx) => (
                    <div key={idx} className="p-3 rounded-lg border border-line bg-surface-1 flex items-center justify-between text-xs">
                      <div>
                        <p className="font-semibold text-ink">{dItem.date}</p>
                        <p className="text-[11px] text-ink-3">
                          {dItem.unavailable ? "Unavailable" : `${dItem.startTime} - ${dItem.endTime}`}
                        </p>
                      </div>
                      <button aria-label="Remove date-specific hours"
                        type="button"
                        onClick={() => {
                          const updated = scheduleData.date_specific_hours.filter((_, i) => i !== idx);
                          setScheduleData({ ...scheduleData, date_specific_hours: updated });
                          setIsScheduleDirty(true);
                          toast.success("Date override removed");
                        }}
                        className="text-ink-3 hover:text-destructive cursor-pointer p-1"
                      >
                        <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================= TAB 4: CONNECTIONS (Matching FranNest-LLC-11-05-2026_12_14_AM (1).png) ================= */}
      {primaryTab === "connections" && (
        <div className="space-y-4 pt-1 max-w-6xl">
          {/* Top Row: My staff ⓘ & Activity log */}
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <span className="text-[11px] text-ink-3 font-medium flex items-center gap-1">
                <span>My staff</span>
                <Info aria-hidden="true" className="w-3 h-3" />
              </span>
              <Select value={selectedStaffId} onValueChange={(id) => setSelectedStaffId(id)}>
                <SelectTrigger className="h-9 px-2.5 text-xs font-medium rounded-lg bg-surface-1 border-line w-64">
                  <div className="flex items-center gap-2">
                    <span className="w-6 h-6 rounded-full bg-amber-500/15 text-amber-300 text-[10px] font-semibold flex items-center justify-center shrink-0">
                      {getInitials(currentStaff.name)}
                    </span>
                    <span className="font-semibold text-ink truncate">{currentStaff.name}</span>
                  </div>
                </SelectTrigger>
                <SelectContent>
                  {staffList.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <div className="flex items-center gap-2">
                        <span className="w-5 h-5 rounded-full bg-blue-500/15 text-blue-300 text-[10px] font-semibold flex items-center justify-center">
                          {getInitials(s.name)}
                        </span>
                        <span>{s.name}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <Button
              variant="outline"
              size="sm"
              onClick={loadActivityLogs}
              className="h-8 px-3 rounded-md text-xs font-semibold gap-1.5 cursor-pointer"
            >
              <BookOpen aria-hidden="true" className="w-3.5 h-3.5" />
              <span>Activity log</span>
            </Button>
          </div>

          {/* Sub Navigation: Calendars | Video conferencing | Google organic booking */}
          <div className="flex items-center gap-6 border-b border-line text-xs sm:text-sm font-medium pt-2">
            {[
              { id: "calendars", label: "Calendars" },
              { id: "video", label: "Video conferencing" },
              { id: "google_organic", label: "Google organic booking" }
            ].map((sub) => (
              <button
                key={sub.id}
                type="button"
                onClick={() => setConnSubTab(sub.id)}
                className={cn(
                  "pb-2.5 font-semibold transition cursor-pointer border-b-2 -mb-[1px]",
                  connSubTab === sub.id
                    ? "border-blue-600 text-ink font-medium"
                    : "border-transparent text-ink-3 hover:text-ink"
                )}
              >
                <span>{sub.label}</span>
              </button>
            ))}
          </div>

          {/* 1. Calendars Sub-view */}
          {connSubTab === "calendars" && (
            <div className="p-6 rounded-xl border border-line bg-surface-1 shadow-xs space-y-4">
              <h3 className="text-[13.5px] font-semibold text-ink">Connected calendars</h3>
              <CalendarIntegrations
                accountId={accountId}
                onSynced={fetchCalendars}
              />
            </div>
          )}

          {/* 2. Video Conferencing Sub-view */}
          {connSubTab === "video" && (
            <div className="p-6 rounded-xl border border-line bg-surface-1 shadow-xs space-y-6">
              <div>
                <h3 className="text-[13.5px] font-semibold text-ink">Video Conferencing Providers</h3>
                <p className="text-xs text-ink-3 mt-0.5">
                  Configure default video meeting links automatically created when appointments are scheduled.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl border border-line bg-surface-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink">Google Meet</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/30">
                      Default
                    </span>
                  </div>
                  <p className="text-[11px] text-ink-3">
                    Video links are generated via Google Calendar integration automatically.
                  </p>
                </div>

                <div className="p-4 rounded-xl border border-line bg-surface-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink">Zoom</span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 text-[10px] px-2 rounded font-semibold"
                      onClick={() => toast.info("Connect your Zoom account via Integrations tab.")}
                    >
                      Connect
                    </Button>
                  </div>
                  <p className="text-[11px] text-ink-3">
                    Connect Zoom to host webinars and video meetings directly.
                  </p>
                </div>

                <div className="p-4 rounded-xl border border-line bg-surface-2 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-ink">Microsoft Teams</span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 text-[10px] px-2 rounded font-semibold"
                      onClick={() => toast.info("Connect Microsoft 365 Outlook to enable Teams.")}
                    >
                      Connect
                    </Button>
                  </div>
                  <p className="text-[11px] text-ink-3">
                    Generate Teams meeting URLs with Microsoft Office 365 synchronization.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* 3. Google Organic Booking Sub-view */}
          {connSubTab === "google_organic" && (
            <div className="p-6 rounded-xl border border-line bg-surface-1 shadow-xs space-y-4">
              <div>
                <h3 className="text-[13.5px] font-semibold text-ink">Google Organic Booking</h3>
                <p className="text-xs text-ink-3 mt-0.5">
                  Allow prospects searching your business on Google Search and Maps to book appointments instantly.
                </p>
              </div>

              <div className="p-4 rounded-lg bg-blue-500/10 border border-blue-500/30 dark:bg-blue-950/40 dark:border-blue-900 text-xs text-blue-300 dark:text-blue-300">
                <p className="font-semibold">Reserve with Google Integration</p>
                <p className="mt-1">
                  Connect your Google Business Profile to publish your booking calendars directly on Google Maps and Local Search cards.
                </p>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================= MODAL: CREATE / EDIT CALENDAR ================= */}
      <Dialog open={createCalModalOpen} onOpenChange={setCreateCalModalOpen}>
        <DialogContent className="sm:max-w-[500px] rounded-xl">
          <form onSubmit={handleSaveCalendar}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold flex items-center gap-2">
                <CalendarDays aria-hidden="true" className="w-5 h-5 text-blue-400" />
                <span>{editingCalendar ? "Edit Calendar" : "Create Calendar"}</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Configure calendar details, meeting duration, and shareable slug.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4 py-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Calendar Name *</Label>
                <Input
                  required
                  placeholder="e.g. Discovery Meeting"
                  value={calForm.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                    setCalForm({ ...calForm, name, slug: calForm.slug ? calForm.slug : slug });
                  }}
                  className="h-8 text-xs rounded-md"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">URL Slug *</Label>
                <div className="flex items-center">
                  <span className="h-8 px-2.5 rounded-l-md bg-surface-3 border border-r-0 border-line text-[11px] font-mono text-ink-3 flex items-center">
                    /book/{accountId}/
                  </span>
                  <Input
                    required
                    placeholder="meeting-slug"
                    value={calForm.slug}
                    onChange={(e) => setCalForm({ ...calForm, slug: e.target.value })}
                    className="h-8 text-xs rounded-none rounded-r-md font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Duration (Minutes)</Label>
                  <Select
                    value={String(calForm.duration_minutes)}
                    onValueChange={(v) => setCalForm({ ...calForm, duration_minutes: Number(v) })}
                  >
                    <SelectTrigger className="h-8 text-xs rounded-md">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="15">15 Minutes</SelectItem>
                      <SelectItem value="30">30 Minutes</SelectItem>
                      <SelectItem value="45">45 Minutes</SelectItem>
                      <SelectItem value="60">60 Minutes</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold">Calendar Type</Label>
                  <Select
                    value={calForm.type}
                    onValueChange={(v) => setCalForm({ ...calForm, type: v })}
                  >
                    <SelectTrigger className="h-8 text-xs rounded-md">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Personal">Personal</SelectItem>
                      <SelectItem value="Round robin">Round robin</SelectItem>
                      <SelectItem value="Collective">Collective</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Meeting Format</Label>
                <Select
                  value={calForm.appointment_type}
                  onValueChange={(v) => {
                    const loc = v === "phone" ? "Phone Call" : v === "in_person" ? "Office / In-Person" : "Google Meet / Video Call";
                    setCalForm({ ...calForm, appointment_type: v, location: loc });
                  }}
                >
                  <SelectTrigger className="h-8 text-xs rounded-md">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="video">Google Meet / Video Call</SelectItem>
                    <SelectItem value="phone">Phone Call</SelectItem>
                    <SelectItem value="in_person">In-Person Meeting</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Description</Label>
                <Textarea
                  rows={2}
                  placeholder="What is this calendar for?"
                  value={calForm.description}
                  onChange={(e) => setCalForm({ ...calForm, description: e.target.value })}
                  className="text-xs rounded-md resize-none"
                />
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setCreateCalModalOpen(false)}
                className="rounded-md"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={savingCal}
                className="rounded-md font-semibold bg-primary hover:bg-[#3b76f6] text-white"
              >
                {savingCal ? "Saving…" : editingCalendar ? "Save Changes" : "Create Calendar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: CREATE GROUP ================= */}
      <Dialog open={createGroupModalOpen} onOpenChange={setCreateGroupModalOpen}>
        <DialogContent className="sm:max-w-[450px] rounded-xl">
          <form onSubmit={async (e) => {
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
              toast.success(`Group "${groupForm.name.trim()}" created!`);
              setCreateGroupModalOpen(false);
              setGroupForm({ name: "", slug: "", description: "" });
              fetchGroups();
            } catch (err) {
              toast.error("Could not create group");
            }
          }}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold flex items-center gap-2">
                <Layers aria-hidden="true" className="w-5 h-5 text-blue-400" />
                <span>New Calendar Group</span>
              </DialogTitle>
              <DialogDescription className="text-xs">
                Group multiple calendars together under a shared link.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Group Name *</Label>
                <Input
                  required
                  placeholder="e.g. Sales Team"
                  value={groupForm.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                    setGroupForm({ ...groupForm, name, slug: groupForm.slug || slug });
                  }}
                  className="h-8 text-xs rounded-md"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">URL Slug</Label>
                <Input
                  placeholder="sales-team"
                  value={groupForm.slug}
                  onChange={(e) => setGroupForm({ ...groupForm, slug: e.target.value })}
                  className="h-8 text-xs rounded-md font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Description</Label>
                <Textarea
                  rows={2}
                  placeholder="Optional group description"
                  value={groupForm.description}
                  onChange={(e) => setGroupForm({ ...groupForm, description: e.target.value })}
                  className="text-xs rounded-md resize-none"
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateGroupModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Create Group
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: CREATE SERVICE MENU ================= */}
      <Dialog open={createServiceModalOpen} onOpenChange={setCreateServiceModalOpen}>
        <DialogContent className="sm:max-w-[420px] rounded-xl">
          <form onSubmit={async (e) => {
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
              toast.success("Service menu created!");
              setCreateServiceModalOpen(false);
              setServiceForm({ name: "", status: "Active" });
              fetchSubServices();
            } catch (err) {
              toast.error("Could not create service menu");
            }
          }}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold">New Service Menu</DialogTitle>
              <DialogDescription className="text-xs">
                Add a customized service menu to group services.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Service Menu Name *</Label>
                <Input
                  required
                  placeholder="e.g. Consultations & Demos"
                  value={serviceForm.name}
                  onChange={(e) => setServiceForm({ ...serviceForm, name: e.target.value })}
                  className="h-8 text-xs rounded-md"
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateServiceModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Save Service Menu
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: CREATE ROOM ================= */}
      <Dialog open={createRoomModalOpen} onOpenChange={setCreateRoomModalOpen}>
        <DialogContent className="sm:max-w-[420px] rounded-xl">
          <form onSubmit={async (e) => {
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
              toast.success("Room registered!");
              setCreateRoomModalOpen(false);
              setRoomForm({ name: "", capacity: 10, status: "Active" });
              fetchSubServices();
            } catch (err) {
              toast.error("Could not create room");
            }
          }}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold">New Room</DialogTitle>
              <DialogDescription className="text-xs">
                Register a meeting or conference room.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Room Name *</Label>
                <Input
                  required
                  placeholder="e.g. Conference Room A"
                  value={roomForm.name}
                  onChange={(e) => setRoomForm({ ...roomForm, name: e.target.value })}
                  className="h-8 text-xs rounded-md"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Total Capacity</Label>
                <Input
                  type="number"
                  min="1"
                  value={roomForm.capacity}
                  onChange={(e) => setRoomForm({ ...roomForm, capacity: Number(e.target.value) })}
                  className="h-8 text-xs rounded-md"
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateRoomModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Save Room
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: CREATE EQUIPMENT ================= */}
      <Dialog open={createEquipmentModalOpen} onOpenChange={setCreateEquipmentModalOpen}>
        <DialogContent className="sm:max-w-[420px] rounded-xl">
          <form onSubmit={async (e) => {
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
              toast.success("Equipment registered!");
              setCreateEquipmentModalOpen(false);
              setEquipmentForm({ name: "", quantity: 5, status: "Active" });
              fetchSubServices();
            } catch (err) {
              toast.error("Could not register equipment");
            }
          }}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold">New Equipment</DialogTitle>
              <DialogDescription className="text-xs">
                Register equipment that can be booked alongside appointments.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-3">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Equipment Name *</Label>
                <Input
                  required
                  placeholder="e.g. 4K Projector & Screen"
                  value={equipmentForm.name}
                  onChange={(e) => setEquipmentForm({ ...equipmentForm, name: e.target.value })}
                  className="h-8 text-xs rounded-md"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Total Quantity</Label>
                <Input
                  type="number"
                  min="1"
                  value={equipmentForm.quantity}
                  onChange={(e) => setEquipmentForm({ ...equipmentForm, quantity: Number(e.target.value) })}
                  className="h-8 text-xs rounded-md"
                />
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setCreateEquipmentModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Save Equipment
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: DATE SPECIFIC HOURS ================= */}
      <Dialog open={dateSpecificModalOpen} onOpenChange={setDateSpecificModalOpen}>
        <DialogContent className="sm:max-w-[420px] rounded-xl">
          <form onSubmit={(e) => {
            e.preventDefault();
            if (!dateSpecificForm.date) {
              toast.error("Please pick a date");
              return;
            }
            const updated = [...scheduleData.date_specific_hours, { ...dateSpecificForm }];
            setScheduleData({ ...scheduleData, date_specific_hours: updated });
            setIsScheduleDirty(true);
            setDateSpecificModalOpen(false);
            setDateSpecificForm({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
            toast.success("Date override added!");
          }}>
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold">Add Date Specific Hours</DialogTitle>
              <DialogDescription className="text-xs">
                Override regular weekly hours for a specific date or holiday.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-3 py-3 text-xs">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold">Date *</Label>
                <Input
                  type="date"
                  required
                  value={dateSpecificForm.date}
                  onChange={(e) => setDateSpecificForm({ ...dateSpecificForm, date: e.target.value })}
                  className="h-8 text-xs rounded-md font-mono"
                />
              </div>

              <div className="flex items-center justify-between py-1">
                <Label className="text-xs font-semibold">Mark as Unavailable</Label>
                <Switch
                  checked={dateSpecificForm.unavailable}
                  onCheckedChange={(val) => setDateSpecificForm({ ...dateSpecificForm, unavailable: val })}
                />
              </div>

              {!dateSpecificForm.unavailable && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <div className="space-y-1">
                    <Label className="text-xs">Start Time</Label>
                    <Select
                      value={dateSpecificForm.startTime}
                      onValueChange={(val) => setDateSpecificForm({ ...dateSpecificForm, startTime: val })}
                    >
                      <SelectTrigger className="h-8 text-xs rounded-md">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TIME_OPTIONS.map((t) => (
                          <SelectItem key={t} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1">
                    <Label className="text-xs">End Time</Label>
                    <Select
                      value={dateSpecificForm.endTime}
                      onValueChange={(val) => setDateSpecificForm({ ...dateSpecificForm, endTime: val })}
                    >
                      <SelectTrigger className="h-8 text-xs rounded-md">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TIME_OPTIONS.map((t) => (
                          <SelectItem key={t} value={t}>
                            {t}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => setDateSpecificModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" size="sm">
                Add Override
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: ACTIVITY LOG ================= */}
      <Dialog open={activityModalOpen} onOpenChange={setActivityModalOpen}>
        <DialogContent className="sm:max-w-[550px] rounded-xl max-h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-[14px] font-semibold flex items-center gap-2">
              <BookOpen aria-hidden="true" className="w-5 h-5 text-blue-400" />
              <span>Calendar Activity Log</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Audit trail of recent calendar synchronization and booking events.
            </DialogDescription>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto py-2 space-y-3">
            {loadingLogs ? (
              <div className="py-12 text-center text-xs text-ink-3">
                <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto text-ink-4 mb-2" />
                <span>Loading activity log…</span>
              </div>
            ) : activityLogs.length === 0 ? (
              <div className="py-12 text-center text-xs text-ink-3">
                <CheckCircle2 aria-hidden="true" className="w-8 h-8 mx-auto text-emerald-500/60 mb-2" />
                <p className="font-semibold text-ink">All sync operations normal</p>
                <p className="text-[11px] mt-0.5">No conflict or error activities recorded in this sub-account.</p>
              </div>
            ) : (
              activityLogs.map((log) => (
                <div key={log.id} className="p-3 rounded-lg border border-line bg-surface-2 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-ink">{log.title || "Calendar Event"}</span>
                    <span className="text-[11px] text-ink-3 font-mono">
                      {log.created_date ? new Date(log.created_date).toLocaleString() : "Recently"}
                    </span>
                  </div>
                  {log.description && <p className="text-ink-3 text-[11px]">{log.description}</p>}
                </div>
              ))
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setActivityModalOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ================= MODAL: EMBED CALENDAR WIDGET ================= */}
      <Dialog open={embedModalOpen} onOpenChange={setEmbedModalOpen}>
        <DialogContent className="sm:max-w-[550px] rounded-xl">
          <DialogHeader>
            <DialogTitle className="text-[14px] font-semibold flex items-center gap-2">
              <Code aria-hidden="true" className="w-5 h-5 text-blue-400" />
              <span>Embed Booking Calendar</span>
            </DialogTitle>
            <DialogDescription className="text-xs">
              Embed <b>{selectedEmbedCal?.title}</b> into your website, landing page, or funnel.
            </DialogDescription>
          </DialogHeader>

          {selectedEmbedCal && (
            <div className="space-y-4 py-2">
              <div className="space-y-2">
                <Label className="text-xs font-semibold">1. Inline iFrame Embed Code</Label>
                <div className="relative">
                  <pre className="p-3 rounded-lg bg-surface-2 text-ink font-mono text-[11px] overflow-x-auto whitespace-pre-wrap">
                    {`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`}
                  </pre>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      navigator.clipboard.writeText(`<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`);
                      toast.success("iFrame code copied to clipboard!");
                    }}
                    className="absolute top-2 right-2 h-7 px-2.5 rounded-md text-xs font-semibold gap-1"
                  >
                    <Copy aria-hidden="true" className="w-3 h-3" /> Copy
                  </Button>
                </div>
              </div>

              <div className="space-y-2">
                <Label className="text-xs font-semibold">2. Direct Booking URL</Label>
                <div className="flex items-center gap-2">
                  <Input readOnly value={selectedEmbedCal.shareUrl} className="h-8 text-xs font-mono" />
                  <Button aria-label="Copy booking URL"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      navigator.clipboard.writeText(selectedEmbedCal.shareUrl);
                      toast.success("Link copied!");
                    }}
                    className="h-8 rounded-md text-xs font-semibold shrink-0"
                  >
                    <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setEmbedModalOpen(false)} className="rounded-md">
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
