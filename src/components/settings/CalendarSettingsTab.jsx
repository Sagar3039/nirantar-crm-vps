/**
 * Settings > Calendars: bookable calendars and calendar groups (one shared booking page per group),
 * app and widget preferences, per-staff availability schedules, and calendar / video connections.
 */
import { useState, useEffect, useMemo, useCallback } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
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
  Power,
  Info,
  X,
  BookOpen,
  Loader2,
  Lock,
  RotateCcw
} from "lucide-react";
import { cn } from "@/lib/utils";
import {
  PageHeader,
  PageTabs,
  Section,
  StatusPill,
  Toolbar,
  SearchInput,
  EmptyState,
  Field,
  NativeSelect,
  Pagination,
  FormDialog,
  Segmented
} from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { vpsReadSubAccount } from "@/lib/crmVpsApi";
// The VPS API (every sub-account is on the VPS): src/lib/calendarsStore.js
import { storeQuery, storeGet, storeSet, storeAdd, storeUpdate, storeDelete } from "@/lib/calendarsStore";
import { vpsListAssignees as listAssignees } from "@/lib/crmVpsApi";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser } from "@/lib/permissions";
import LockedButton from "@/components/access/LockedButton";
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
import { latestActivities } from "@/lib/contactsData";
import { loadAccountActivities } from "@/lib/accountStats";
import { TIME_OPTIONS, TIMEZONES, OVERRIDE_ERROR_KEYS, defaultCalendarTimezone, ianaOfScheduleZone } from "./calendar/constants";
import { overrideError, zoneMismatch } from "@/components/calendar/calendarModel";
import {
  IconAction,
  Th,
  DataTable,
  theadClass,
  tdClass,
  SaveFooter,
  StaffPicker
} from "./calendar/parts";
import WeeklyHoursEditor from "./calendar/WeeklyHoursEditor";
import CalendarEditorDialog, { CALENDAR_TYPES, typeLabel } from "./calendar/CalendarEditorDialog";
import { listCalendarConnections } from "@/lib/calendarSyncApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

/** Activity types written for appointments (booked, rescheduled, cancelled, reminders) and calendar sync. */
const CALENDAR_ACTIVITY_TYPES = ["meeting", "appointment", "calendar", "calendar_sync", "calendar_event", "sync"];

/** <option>s for a native select, plus the current value if it is not one of them (so it still shows). */
function optionsWithCurrent(options, value, labelFor = (v) => v) {
  const list = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
  const has = value === undefined || value === null || value === "" || list.some((o) => o.value === String(value));
  return [...(has ? [] : [{ value: String(value), label: labelFor(String(value)) }]), ...list].map((o) => (
    <option key={o.value} value={o.value}>{o.label}</option>
  ));
}

/**
 * Default availability (Mon-Fri 8-5) for someone who has no saved CalendarSchedule yet, in the sub-account's zone (what
 * the booking server uses for them), else the viewer's own, else IST.
 */
function defaultSchedule(accountTimezone) {
  const day = (enabled) => ({ enabled, slots: enabled ? [{ start: "08:00 AM", end: "05:00 PM" }] : [] });
  return {
    schedule_name: "Work Hours",
    is_default: true,
    timezone: defaultCalendarTimezone(accountTimezone),
    active_calendars_count: 1,
    weekly_hours: { Sun: day(false), Mon: day(true), Tue: day(true), Wed: day(true), Thu: day(true), Fri: day(true), Sat: day(false) },
    date_specific_hours: []
  };
}

/** Agency-wide roles (and their legacy spellings): listed in the team so they can be picked, never copy targets. */
const AGENCY_WIDE_ROLES = new Set(["platform_admin", "platformAdmin", "agency_owner", "agency_admin", "admin", "owner"]);

const navItemClass = (active) =>
  cn(
    "flex h-8 w-full items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13px] transition-colors",
    active ? "bg-surface-3 font-medium text-ink" : "text-ink-3 hover:bg-surface-2 hover:text-ink"
  );

/**
 * isAdmin - effective admin of this sub-account (platform admin, its admin / owner role, the owner_uid owner, the
 * owner of its agency), as SubAccountLayout decides it. Optional: without it the layout's outlet context is used, and
 * outside the layout the signed-in profile. Admins edit everyone's hours; everyone else edits only their own and
 * sees teammates' hours read-only.
 */
export default function CalendarSettingsTab({ accountId, isAdmin: isAdminProp }) {
  const { t } = useTranslation("settings");
  const { user } = useAuth();
  const access = useOutletContext()?.subAccountAccess;
  const scopedUser = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const isAdmin = isAdminProp ?? (access
    ? Boolean(access.isAdmin)
    : Boolean(user?.isPlatformAdmin || user?.isAgencyOwner || scopedUser?.isSubAccountAdmin));
  // The layout is still loading the account doc that can make an owner / agency owner an admin here.
  const adminKnown = isAdminProp !== undefined || isAdmin || !access?.pending;

  // Top-level tab: 'calendars' | 'preferences' | 'availability' | 'connections'
  // ?section=connections (etc.) deep-links here, e.g. from Settings > Integrations.
  const [primaryTab, setPrimaryTab] = useState(() => {
    const section = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("section") : null;
    return ["calendars", "preferences", "availability", "connections"].includes(section) ? section : "calendars";
  });


  // Sub-view under Connections: 'calendars' | 'video' | 'google_organic'
  const [connSubTab, setConnSubTab] = useState("calendars");
  const [connStaffId, setConnStaffId] = useState("");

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


  // Create / Edit calendar modal
  const [createCalModalOpen, setCreateCalModalOpen] = useState(false);
  const [editingCalendar, setEditingCalendar] = useState(null);
  // Video conferencing: the signed-in user's calendar connections (Meet / Teams links are created through them)
  const [videoConns, setVideoConns] = useState(null);
  const [learnMoreOpen, setLearnMoreOpen] = useState(false);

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
      week_starts_on: "Sunday"
    },
    widget: {
      time_format: "1:30 PM",
      week_starts_on: "Sunday"
    }
  });
  const [savingPrefs, setSavingPrefs] = useState(false);

  // ================= 2. LIVE SCHEDULE / AVAILABILITY (Firestore doc: CalendarSchedule) =================
  // The sub-account's own time zone (Settings > Business Profile): default for new schedules and the mismatch hint.
  const [accountTimezone, setAccountTimezone] = useState("");
  const [scheduleData, setScheduleData] = useState(() => defaultSchedule());
  // timezone_repair / timezone_confirmed of the saved doc (functions/scripts/repairCalendarTimezones.js)
  const [scheduleZoneMeta, setScheduleZoneMeta] = useState({});
  const [isScheduleDirty, setIsScheduleDirty] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);

  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    vpsReadSubAccount(accountId)
      .then((sub) => alive && setAccountTimezone(sub ? String(sub.timezone || "") : ""))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [accountId]);

  // ================= FETCH STAFF MEMBERS =================
  // The VPS assignee list (GET /assignees) may be read by any member of the account; listSubAccountStaff is
  // admin-only, so staff and viewers would be refused on every load.
  const fetchStaff = useCallback(async () => {
    if (!accountId) return;
    setLoadingStaff(true);
    let list = [];
    try {
      const team = await listAssignees(accountId);
      if (Array.isArray(team)) {
        list = team
          .filter((s) => s?.id)
          .map((s) => ({ id: s.id, name: s.name || s.email || "Team member", email: s.email || "", role: s.role || null }));
      }
    } catch {
      /* the current user below keeps the page usable */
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
    // Functional update: picking another team member must not refetch the whole team. Start on the signed-in
    // person's own hours (not whoever sorts first); keep a pick that is still in the team.
    if (list.length > 0) {
      setSelectedStaffId((cur) =>
        cur && list.some((s) => s.id === cur) ? cur : (list.find((s) => s.id === user?.uid)?.id ?? list[0].id)
      );
    }
    setLoadingStaff(false);
  }, [accountId, user]);

  // ================= FETCH CALENDARS =================
  const fetchCalendars = useCallback(async () => {
    if (!accountId) return;
    setLoadingCalendars(true);
    try {
      const q = null;
      const snap = await storeQuery(accountId, "BookingCalendar", q);
      const docs = snap.docs.map((d) => {
        const data = d.data();
        const rawType = String(data.calendar_type || data.type || "personal").toLowerCase();
        const calendarType = CALENDAR_TYPES.some((x) => x.value === rawType) ? rawType : rawType.includes("round") ? "round_robin" : rawType.includes("collective") ? "collective" : "personal";
        return {
          ...data,
          id: d.id,
          title: data.name || data.title || t("calendar.settings.untitled"),
          slug: data.slug || d.id,
          group: data.group || "",
          duration: data.duration_minutes || 30,
          calendar_type: calendarType,
          type_label: typeLabel(calendarType),
          member_uids: Array.isArray(data.members) ? data.members.map((m) => m.uid || m.id) : [],
          status: data.active === false ? "Inactive" : "Active",
          date_updated: data.updated_at
            ? formatDateTime(data.updated_at, { dateStyle: "long", timeStyle: "short" })
            : "—"
        };
      });
      setCalendars(docs);
    } catch (err) {
      console.warn("Could not load booking calendars:", err);
    } finally {
      setLoadingCalendars(false);
    }
  }, [accountId, t]);

  // ================= FETCH GROUPS =================
  const fetchGroups = useCallback(async () => {
    if (!accountId) return;
    try {
      const q = null;
      const snap = await storeQuery(accountId, "CalendarGroup", q);
      setGroups(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      console.warn("Could not load groups:", err);
    }
  }, [accountId]);

  // ================= FETCH LIVE PREFERENCES =================
  const fetchPreferences = useCallback(async () => {
    if (!accountId) return;
    try {
      const prefDoc = await storeGet(accountId, "CalendarPreferences", accountId);
      if (prefDoc.exists()) {
        const d = prefDoc.data();
        setPreferences({
          in_app: {
            week_starts_on: d.in_app?.week_starts_on || "Sunday"
          },
          widget: {
            time_format: d.widget?.time_format || "1:30 PM",
            week_starts_on: d.widget?.week_starts_on || "Sunday"
          }
        });
      }
    } catch (err) {
      // No doc yet: the rule reads resource.data, so a missing doc comes back as permission-denied. Keep the defaults.
      if (err?.code !== "permission-denied") console.warn("Could not load calendar preferences:", err);
    }
  }, [accountId]);

  // ================= FETCH LIVE AVAILABILITY / SCHEDULE =================
  const fetchSchedule = useCallback(async () => {
    if (!accountId) return;
    const targetStaff = selectedStaffId || "default";
    try {
      const schedDoc = await storeGet(accountId, "CalendarSchedule", `${accountId}_${targetStaff}`);
      if (!schedDoc.exists()) {
        setScheduleData(defaultSchedule(accountTimezone)); // not the previous team member's hours
        setScheduleZoneMeta({});
      } else {
        const d = schedDoc.data();
        setScheduleData({
          schedule_name: d.schedule_name || "Work Hours",
          is_default: d.is_default !== false,
          timezone: d.timezone || defaultCalendarTimezone(accountTimezone),
          active_calendars_count: d.active_calendars_count || 1,
          weekly_hours: d.weekly_hours || defaultSchedule().weekly_hours,
          date_specific_hours: d.date_specific_hours || []
        });
        setScheduleZoneMeta({ timezone_repair: d.timezone_repair || null, timezone_confirmed: d.timezone_confirmed === true });
      }
      setIsScheduleDirty(false);
    } catch (err) {
      // No schedule saved for this person yet (the rule refuses reads of a missing doc): keep the default hours.
      if (err?.code === "permission-denied") {
        setScheduleData(defaultSchedule(accountTimezone));
        setScheduleZoneMeta({});
        setIsScheduleDirty(false);
      } else console.warn("Could not load schedule:", err);
    }
  }, [accountId, selectedStaffId, accountTimezone]);

  // Initial load
  useEffect(() => {
    fetchStaff();
    fetchCalendars();
    fetchGroups();
    fetchPreferences();
  }, [fetchStaff, fetchCalendars, fetchGroups, fetchPreferences]);

  // Reload schedule when staff changes
  useEffect(() => {
    fetchSchedule();
  }, [fetchSchedule]);

  // Fetch activity logs
  const loadActivityLogs = async () => {
    setLoadingLogs(true);
    setActivityModalOpen(true);
    try {
      // Every activity of a small account; of a large one the newest entries plus the newest appointment entries.
      const { activities, complete } = await loadAccountActivities(accountId, { preview: 500 });
      const booked = complete ? [] : await latestActivities(accountId, { types: CALENDAR_ACTIVITY_TYPES, max: 200 }).catch(() => []);
      const entries = [...new Map([...activities, ...booked].map((a) => [a.id, a])).values()];
      const logs = entries
        .filter((a) => Boolean(a.appointment_id) || (a.type || "").toLowerCase().includes("calendar") || (a.title || "").toLowerCase().includes("calendar") || (a.type || "").toLowerCase().includes("sync"))
        .sort((a, b) => new Date(b.created_date || b.created_at || 0) - new Date(a.created_date || a.created_at || 0))
        .slice(0, 200);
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
      await storeSet(
        accountId, "CalendarPreferences", accountId,
        {
          ...preferences,
          sub_account_id: accountId,
          updated_at: new Date().toISOString()
        },
        { merge: true }
      );
      toast.success(t("calendar.settings.toasts.prefs_saved"));
    } catch (err) {
      console.error("Failed to save preferences:", err);
      toast.error(t("calendar.settings.toasts.prefs_failed"));
    } finally {
      setSavingPrefs(false);
    }
  };

  // ================= SAVE SCHEDULE TO FIRESTORE =================
  const handleSaveSchedule = async () => {
    if (scheduleReadOnly) return;
    setSavingSchedule(true);
    const targetStaff = selectedStaffId || "default";
    const now = new Date().toISOString();
    // Saving after the time zone repair is the person's answer to it: recorded so the notice goes away, and a zone set
    // back to the old New York default is marked as chosen (the repair script never touches it again).
    const repair = scheduleZoneMeta.timezone_repair;
    const zoneChoice = repair && !repair.acknowledged_at
      ? { timezone_repair: { ...repair, acknowledged_at: now }, ...(scheduleData.timezone === repair.from ? { timezone_confirmed: true } : {}) }
      : {};
    try {
      await storeSet(
        accountId, "CalendarSchedule", `${accountId}_${targetStaff}`,
        {
          ...scheduleData,
          ...zoneChoice,
          staff_id: targetStaff,
          sub_account_id: accountId,
          updated_at: now
        },
        { merge: true }
      );
      if (zoneChoice.timezone_repair) setScheduleZoneMeta((m) => ({ ...m, ...zoneChoice }));
      setIsScheduleDirty(false);
      toast.success(t("calendar.settings.toasts.schedule_saved"));
    } catch (err) {
      console.error("Failed to save schedule:", err);
      toast.error(t("calendar.settings.toasts.schedule_failed"));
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

  // Non-admins may change only their own hours; teammates' schedules stay visible, read-only.
  const scheduleReadOnly = !isAdmin && Boolean(user?.uid) && (selectedStaffId || currentStaff.id) !== user.uid;

  // Filtered calendars
  const filteredCalendars = useMemo(() => {
    return calendars.filter((c) => {
      if (selectedGroupFilter === "not_grouped" && c.group) return false;
      if (selectedGroupFilter !== "all" && selectedGroupFilter !== "not_grouped" && c.group !== selectedGroupFilter) return false;
      if (statusFilter === "active" && c.status !== "Active") return false;
      if (statusFilter === "inactive" && c.status !== "Inactive") return false;
      if (typeFilter !== "all" && c.calendar_type !== typeFilter) return false;
      if (ownedByFilter !== "anyone" && !c.member_uids.includes(ownedByFilter) && c.owner_uid !== ownedByFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const corpus = `${c.title || ""} ${c.id || ""} ${c.slug || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [calendars, selectedGroupFilter, statusFilter, typeFilter, ownedByFilter, searchQuery]);

  // Client-side paging of the filtered list (back to page 1 whenever the filters change).
  useEffect(() => {
    setCalPage(1);
  }, [selectedGroupFilter, statusFilter, typeFilter, ownedByFilter, searchQuery]);
  const calPageCount = Math.max(1, Math.ceil(filteredCalendars.length / calPageSize));
  const safeCalPage = Math.min(calPage, calPageCount);
  const pagedCalendars = filteredCalendars.slice((safeCalPage - 1) * calPageSize, safeCalPage * calPageSize);

  const handleToggleStatus = async (cal) => {
    const newStatus = cal.status === "Active" ? "Inactive" : "Active";
    try {
      await storeUpdate(accountId, "BookingCalendar", cal.id, {
        active: newStatus === "Active",
        updated_at: new Date().toISOString()
      });
      toast.success(newStatus === "Active" ? t("calendar.settings.toasts.marked_active") : t("calendar.settings.toasts.marked_inactive"));
      fetchCalendars();
    } catch (err) {
      toast.error(t("calendar.settings.toasts.status_failed"));
    }
  };

  const handleDeleteCalendar = async (cal) => {
    const ok = await confirmAction({
      title: t("calendar.settings.delete_calendar.title", { name: cal.title }),
      description: t("calendar.settings.delete_calendar.description"),
      confirmText: t("calendar.settings.delete_calendar.confirm"),
      tone: "danger"
    });
    if (!ok) return;
    try {
      await storeDelete(accountId, "BookingCalendar", cal.id);
      toast.success(t("calendar.settings.toasts.calendar_deleted"));
      fetchCalendars();
    } catch (err) {
      toast.error(t("calendar.settings.toasts.calendar_delete_failed"));
    }
  };

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  const groupName = (id) => groups.find((g) => g.id === id)?.name || id;
  const selectedGroup = groups.find((g) => g.id === selectedGroupFilter) || null;
  const groupShareUrl = selectedGroup ? `${origin}/book/${accountId}/${selectedGroup.slug || selectedGroup.id}` : "";

  // Deleting a group ungroups its calendars (they keep their own booking links) and retires the group link.
  const handleDeleteGroup = async (grp) => {
    const inGroup = calendars.filter((c) => c.group === grp.id);
    const ok = await confirmAction({
      title: t("calendar.settings.delete_group.title", { name: grp.name }),
      description: inGroup.length ? t("calendar.settings.delete_group.description_with", { count: inGroup.length }) : t("calendar.settings.delete_group.description"),
      confirmText: t("calendar.settings.delete_group.confirm"),
      tone: "danger"
    });
    if (!ok) return;
    try {
      await Promise.all(inGroup.map((c) => storeUpdate(accountId, "BookingCalendar", c.id, { group: "", updated_at: new Date().toISOString() })));
      await storeDelete(accountId, "CalendarGroup", grp.id);
      setSelectedGroupFilter("all");
      toast.success(t("calendar.settings.toasts.group_deleted"));
      fetchGroups();
      fetchCalendars();
    } catch (err) {
      console.error("Failed to delete group:", err);
      toast.error(t("calendar.settings.toasts.group_delete_failed"));
    }
  };
  const filtersActive = selectedGroupFilter !== "all" || statusFilter !== "all" || typeFilter !== "all" || ownedByFilter !== "anyone" || searchQuery.trim() !== "";
  const clearCalendarFilters = () => {
    setSelectedGroupFilter("all");
    setStatusFilter("all");
    setTypeFilter("all");
    setOwnedByFilter("anyone");
    setSearchQuery("");
  };

  const openNewCalendar = () => {
    setEditingCalendar(null);
    setCreateCalModalOpen(true);
  };

  // ?new=1 (the Calendars page's "New Calendar"): the dialog straight away, once.
  const [searchParams, setSearchParams] = useSearchParams();
  const wantsNew = searchParams.get("new") === "1";
  useEffect(() => {
    if (!wantsNew) return;
    setPrimaryTab("calendars");
    openNewCalendar();
    setSearchParams((p) => {
      const next = new URLSearchParams(p);
      next.delete("new");
      return next;
    }, { replace: true });
  }, [wantsNew]);

  const openEditCalendar = (cal) => {
    setEditingCalendar(cal);
    setCreateCalModalOpen(true);
  };

  // Calendars whose hours come from the selected member's schedule.
  const calendarsUsingSchedule = calendars.filter(
    (c) => c.availability_source !== "custom" && c.member_uids.includes(selectedStaffId || currentStaff.id)
  );

  // Copy targets: the rest of the sub-account's team. Agency owners / platform admins are listed by crmListAssignees
  // because they can open every sub-account, not because they work in this one, so they are left out.
  const copyTargets = staffList.filter((s) => s.id !== (selectedStaffId || currentStaff.id) && !AGENCY_WIDE_ROLES.has(s.role));

  // Copy the selected member's hours to every other team member (writes their CalendarSchedule docs). Admins only.
  const handleCopyScheduleToTeam = async () => {
    if (!isAdmin) return;
    const others = copyTargets;
    if (!others.length) {
      toast.error(t("calendar.settings.copy_hours.no_targets"));
      return;
    }
    const ok = await confirmAction({
      title: t("calendar.settings.copy_hours.title", { name: currentStaff.name, count: others.length }),
      description: t("calendar.settings.copy_hours.description"),
      confirmText: t("calendar.settings.copy_hours.confirm")
    });
    if (!ok) return;
    try {
      const now = new Date().toISOString();
      await Promise.all(
        others.map((s) =>
          storeSet(accountId, "CalendarSchedule", `${accountId}_${s.id}`, { ...scheduleData, is_default: true, staff_id: s.id, sub_account_id: accountId, updated_at: now }, { merge: true })
        )
      );
      toast.success(t("calendar.settings.copy_hours.done", { count: others.length }));
    } catch (err) {
      console.error("Failed to copy schedule:", err);
      toast.error(t("calendar.settings.copy_hours.failed"));
    }
  };

  // Video conferencing state comes from the signed-in user's calendar connections.
  useEffect(() => {
    if (primaryTab !== "connections" || connSubTab !== "video" || !accountId) return;
    let alive = true;
    listCalendarConnections(accountId)
      .then((d) => alive && setVideoConns(d))
      .catch(() => alive && setVideoConns({ connections: [], configured: {} }));
    return () => {
      alive = false;
    };
  }, [primaryTab, connSubTab, accountId]);

  const handleResetSchedule = async () => {
    if (scheduleReadOnly) return;
    const ok = await confirmAction({
      title: t("calendar.settings.reset.title", { name: scheduleData.schedule_name }),
      description: t("calendar.settings.reset.description", { zone: ianaOfScheduleZone(defaultCalendarTimezone(accountTimezone)).replace(/_/g, " ") || t("calendar.settings.reset.your_account_zone") }),
      confirmText: t("calendar.settings.reset.confirm"),
      tone: "danger"
    });
    if (!ok) return;
    setScheduleData(defaultSchedule(accountTimezone));
    setIsScheduleDirty(true);
  };

  // Hours in a zone other than the account's (e.g. New York by accident): shown next to the time zone.
  const scheduleMismatch = zoneMismatch(scheduleData.timezone, accountTimezone);
  const scheduleRepair = scheduleZoneMeta.timezone_repair && !scheduleZoneMeta.timezone_repair.acknowledged_at ? scheduleZoneMeta.timezone_repair : null;

  // Stored values stay English ("Sunday"); the options show the day in the person's language.
  const weekStartOptions = [
    { value: "Sunday", label: t("calendar.week_days.sun") },
    { value: "Monday", label: t("calendar.week_days.mon") },
    { value: "Saturday", label: t("calendar.week_days.sat") }
  ];
  const setInApp = (patch) => setPreferences({ ...preferences, in_app: { ...preferences.in_app, ...patch } });
  const setWidget = (patch) => setPreferences({ ...preferences, widget: { ...preferences.widget, ...patch } });

  const savePrefsButton = (
    <Button size="sm" onClick={handleSavePreferences} disabled={savingPrefs}>
      {savingPrefs && <Loader2 aria-hidden="true" className="animate-spin" />}
      {savingPrefs ? t("common:status.saving") : t("calendar.settings.prefs.save")}
    </Button>
  );

  const embedCode = selectedEmbedCal
    ? `<iframe src="${selectedEmbedCal.shareUrl}?embed=true" width="100%" height="700" frameborder="0"></iframe>`
    : "";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("calendar.settings.title")} description={t("calendar.settings.description")}>
        <PageTabs
          value={primaryTab}
          onChange={setPrimaryTab}
          items={[
            { key: "calendars", label: t("calendar.settings.tabs.calendars"), count: calendars.length || undefined },
            { key: "preferences", label: t("calendar.settings.tabs.preferences") },
            { key: "availability", label: t("calendar.settings.tabs.availability") },
            { key: "connections", label: t("calendar.settings.tabs.connections") }
          ]}
        />
      </PageHeader>

      {/* ================= CALENDARS ================= */}
      {primaryTab === "calendars" && (
        <div className="flex flex-col gap-4">
            <div className="grid items-start gap-6 lg:grid-cols-[200px_minmax(0,1fr)]">
              {/* Group filter */}
              <nav aria-label={t("calendar.settings.groups.nav_label")} className="flex flex-col gap-0.5">
                <button type="button" aria-pressed={selectedGroupFilter === "all"} onClick={() => setSelectedGroupFilter("all")} className={navItemClass(selectedGroupFilter === "all")}>
                  <span>{t("calendar.settings.groups.all")}</span>
                  <span className="text-[12px] tabular-nums text-ink-3">{calendars.length}</span>
                </button>
                <p className="eyebrow px-2.5 pb-1 pt-4">{t("calendar.settings.groups.title")}</p>
                <button type="button" aria-pressed={selectedGroupFilter === "not_grouped"} onClick={() => setSelectedGroupFilter("not_grouped")} className={navItemClass(selectedGroupFilter === "not_grouped")}>
                  <span>{t("calendar.settings.groups.not_grouped")}</span>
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
                  {t("calendar.settings.groups.new")}
                </button>
              </nav>

              <Section flush className="min-w-0 overflow-hidden">
                {selectedGroup && (
                  <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3 text-[13px]">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-ink">{t("calendar.settings.groups.booking_page")}</p>
                      <p className="truncate font-mono text-[12px] text-ink-3">{groupShareUrl}</p>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard.writeText(groupShareUrl);
                        toast.success(t("calendar.settings.groups.link_copied"));
                      }}
                    >
                      <Copy aria-hidden="true" />
                      {t("calendar.settings.groups.copy_link")}
                    </Button>
                    <IconAction label={t("calendar.settings.groups.open_page", { name: selectedGroup.name })} icon={ExternalLink} onClick={() => window.open(groupShareUrl, "_blank")} />
                    <IconAction label={t("calendar.settings.groups.delete", { name: selectedGroup.name })} icon={Trash2} onClick={() => handleDeleteGroup(selectedGroup)} />
                  </div>
                )}
                <Toolbar className="border-b border-line px-5 py-3">
                  <SearchInput
                    value={searchQuery}
                    onChange={setSearchQuery}
                    placeholder={t("calendar.settings.list.search")}
                    className="w-full sm:w-60"
                  />
                  <NativeSelect size="sm" className="w-[132px]" aria-label={t("calendar.settings.list.filter_status")} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    <option value="all">{t("calendar.settings.list.all_statuses")}</option>
                    <option value="active">{t("common:status.active")}</option>
                    <option value="inactive">{t("common:status.inactive")}</option>
                  </NativeSelect>
                  <NativeSelect size="sm" className="w-[132px]" aria-label={t("calendar.settings.list.filter_type")} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                    <option value="all">{t("calendar.settings.list.all_types")}</option>
                    <option value="personal">{t("calendar.types.personal")}</option>
                    {CALENDAR_TYPES.filter((ct) => ct.value !== "personal").map((ct) => (
                      <option key={ct.value} value={ct.value}>{t(`calendar.types.${ct.value}`)}</option>
                    ))}
                  </NativeSelect>
                  <NativeSelect size="sm" className="w-[172px]" aria-label={t("calendar.settings.list.filter_owner")} value={ownedByFilter} onChange={(e) => setOwnedByFilter(e.target.value)}>
                    <option value="anyone">{t("calendar.settings.list.owned_by_anyone")}</option>
                    {staffList.map((s) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </NativeSelect>
                  <Button size="sm" className="ml-auto" onClick={openNewCalendar}>
                    <Plus aria-hidden="true" />
                    {t("calendar.editor.title_new")}
                  </Button>
                </Toolbar>

                {loadingCalendars ? (
                  <div aria-busy="true" aria-label={t("calendar.settings.list.loading")} className="divide-y divide-line">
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
                    title={t("calendar.settings.list.empty_title")}
                    body={t("calendar.settings.list.empty_body")}
                    action={
                      <Button size="sm" onClick={openNewCalendar}>
                        <Plus aria-hidden="true" />
                        {t("calendar.editor.title_new")}
                      </Button>
                    }
                  />
                ) : filteredCalendars.length === 0 ? (
                  <EmptyState
                    compact
                    icon={CalendarDays}
                    title={t("calendar.settings.list.no_match_title")}
                    body={t("calendar.settings.list.no_match_body")}
                    action={
                      filtersActive ? (
                        <Button size="sm" variant="outline" onClick={clearCalendarFilters}>
                          {t("calendar.settings.list.clear_filters")}
                        </Button>
                      ) : null
                    }
                  />
                ) : (
                  <>
                    <DataTable minWidth={760}>
                      <thead className={theadClass}>
                        <tr>
                          <Th>{t("calendar.settings.list.cols.name")}</Th>
                          <Th>{t("calendar.settings.list.cols.group")}</Th>
                          <Th align="right">{t("calendar.settings.list.cols.duration")}</Th>
                          <Th>{t("calendar.settings.list.cols.type")}</Th>
                          <Th>{t("calendar.settings.list.cols.status")}</Th>
                          <Th>{t("calendar.settings.list.cols.updated")}</Th>
                          <Th align="right"><span className="sr-only">{t("calendar.settings.list.cols.actions")}</span></Th>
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
                                    aria-label={t("calendar.settings.list.copy_id_of", { name: cal.title })}
                                    title={t("calendar.settings.list.copy_id")}
                                    onClick={() => {
                                      navigator.clipboard.writeText(cal.id);
                                      toast.success(t("calendar.settings.list.id_copied"));
                                    }}
                                    className="grid h-5 w-5 place-items-center rounded text-ink-4 transition-colors hover:bg-surface-3 hover:text-ink"
                                  >
                                    <Copy aria-hidden="true" className="h-3 w-3" />
                                  </button>
                                </div>
                              </td>
                              <td className={cn(tdClass, "text-ink-3")}>{cal.group ? groupName(cal.group) : "—"}</td>
                              <td className={cn(tdClass, "text-right tabular-nums text-ink-2")}>{t("calendar.settings.list.duration_min", { n: cal.duration })}</td>
                              <td className={cn(tdClass, "text-ink-3")}>{t(`calendar.types.${cal.calendar_type}`)}</td>
                              <td className={tdClass}>
                                <StatusPill tone={isActive ? "green" : "neutral"}>{isActive ? t("common:status.active") : t("common:status.inactive")}</StatusPill>
                              </td>
                              <td className={cn(tdClass, "whitespace-nowrap text-[12.5px] text-ink-3")}>{cal.date_updated}</td>
                              <td className={tdClass}>
                                <div className="flex items-center justify-end gap-0.5">
                                  <IconAction label={t("calendar.editor.title_edit", { name: cal.title })} icon={Pencil} onClick={() => openEditCalendar(cal)} />
                                  <IconAction label={t("calendar.settings.list.open_booking", { name: cal.title })} icon={ExternalLink} onClick={() => window.open(shareUrl, "_blank")} />
                                  <IconAction
                                    label={t("calendar.settings.list.embed_for", { name: cal.title })}
                                    icon={Code}
                                    onClick={() => {
                                      setSelectedEmbedCal({ ...cal, shareUrl });
                                      setEmbedModalOpen(true);
                                    }}
                                  />
                                  <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                      <IconAction label={t("calendar.settings.list.more_actions", { name: cal.title })} icon={MoreHorizontal} />
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end" className="w-48">
                                      <DropdownMenuItem
                                        onClick={() => {
                                          navigator.clipboard.writeText(shareUrl);
                                          toast.success(t("calendar.settings.list.link_copied"));
                                        }}
                                      >
                                        <Copy aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        {t("calendar.settings.list.copy_link")}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem onClick={() => handleToggleStatus(cal)}>
                                        <Power aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        {isActive ? t("calendar.settings.list.deactivate") : t("calendar.settings.list.activate")}
                                      </DropdownMenuItem>
                                      <DropdownMenuSeparator />
                                      <DropdownMenuItem onClick={() => handleDeleteCalendar(cal)} className="text-red-400 focus:text-red-300">
                                        <Trash2 aria-hidden="true" className="mr-2 h-3.5 w-3.5" />
                                        {t("calendar.settings.delete_calendar.confirm")}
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
        </div>
      )}

      {/* ================= PREFERENCES ================= */}
      {primaryTab === "preferences" && (
        <div className="flex max-w-[880px] flex-col gap-6">
          <Section flush title={t("calendar.settings.prefs.app_title")} description={t("calendar.settings.prefs.app_description")}>
            <div className="border-t border-line px-5">
              <Field layout="row" label={t("calendar.settings.prefs.week_starts")} hint={t("calendar.settings.prefs.week_starts_hint")}>
                <NativeSelect value={preferences.in_app.week_starts_on} onChange={(e) => setInApp({ week_starts_on: e.target.value })}>
                  {optionsWithCurrent(weekStartOptions, preferences.in_app.week_starts_on)}
                </NativeSelect>
              </Field>
            </div>
            <SaveFooter>{savePrefsButton}</SaveFooter>
          </Section>

          <Section flush title={t("calendar.settings.prefs.widget_title")} description={t("calendar.settings.prefs.widget_description")}>
            <div className="divide-y divide-line border-t border-line px-5">
              <Field layout="row" label={t("calendar.settings.prefs.time_format")}>
                <NativeSelect value={preferences.widget.time_format} onChange={(e) => setWidget({ time_format: e.target.value })}>
                  {optionsWithCurrent(
                    [
                      { value: "1:30 PM", label: t("calendar.settings.prefs.time_12h") },
                      { value: "13:30", label: t("calendar.settings.prefs.time_24h") }
                    ],
                    preferences.widget.time_format
                  )}
                </NativeSelect>
              </Field>
              <Field layout="row" label={t("calendar.settings.prefs.week_starts")}>
                <NativeSelect value={preferences.widget.week_starts_on} onChange={(e) => setWidget({ week_starts_on: e.target.value })}>
                  {optionsWithCurrent(weekStartOptions, preferences.widget.week_starts_on)}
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
              <div className="min-w-0 flex-1">
                <p>
                  {t("calendar.settings.tip.intro")}{" "}
                  <button
                    type="button"
                    aria-expanded={learnMoreOpen}
                    onClick={() => setLearnMoreOpen(!learnMoreOpen)}
                    className="font-medium text-blue-400 underline-offset-4 transition-colors hover:text-blue-300 hover:underline"
                  >
                    {learnMoreOpen ? t("calendar.settings.tip.show_less") : t("calendar.settings.tip.learn_more")}
                  </button>
                </p>
                {learnMoreOpen && (
                  <ul className="mt-2 list-disc space-y-1 pl-4 text-[12.5px] text-ink-3">
                    <li>{t("calendar.settings.tip.open_times")}</li>
                    <li>{t("calendar.settings.tip.member_schedules")}</li>
                    <li>{t("calendar.settings.tip.round_robin")}</li>
                    <li>{t("calendar.settings.tip.per_calendar")}</li>
                  </ul>
                )}
              </div>
              <IconAction label={t("calendar.settings.tip.dismiss")} icon={X} onClick={() => setBannerDismissed(true)} />
            </div>
          )}

          <Section
            flush
            title={t("calendar.settings.schedule.title")}
            description={t("calendar.settings.schedule.description")}
            actions={
              !adminKnown ? null : isAdmin ? (
                <Button size="sm" variant="outline" onClick={handleCopyScheduleToTeam} disabled={copyTargets.length === 0}>
                  <Copy aria-hidden="true" />
                  {t("calendar.settings.copy_hours.button")}
                </Button>
              ) : (
                <LockedButton
                  size="sm"
                  icon={Copy}
                  label={t("calendar.settings.copy_hours.locked_label")}
                  requestKey="settings:calendars"
                  accountId={accountId}
                  help={t("calendar.settings.copy_hours.locked_help")}
                >
                  {t("calendar.settings.copy_hours.button")}
                </LockedButton>
              )
            }
          >
            <div className="divide-y divide-line border-t border-line px-5">
              <Field layout="row" label={t("calendar.settings.schedule.team_member")} hint={t("calendar.settings.schedule.team_member_hint")} id="avail-staff">
                <StaffPicker
                  value={selectedStaffId}
                  onChange={(id) => setSelectedStaffId(id)}
                  staffList={staffList}
                  currentStaff={currentStaff}
                />
              </Field>
              {scheduleReadOnly && (
                <p role="status" className="flex items-center gap-2 py-3 text-[12.5px] text-ink-3">
                  <Lock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  {t("calendar.settings.schedule.read_only", { name: currentStaff.name })}
                </p>
              )}
              <fieldset disabled={scheduleReadOnly} className="m-0 min-w-0 divide-y divide-line border-0 p-0">
              <div className="grid gap-3 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)] sm:gap-6">
                <div className="space-y-0.5">
                  <p className="text-[12.5px] font-medium text-ink-2">{t("calendar.settings.schedule.name")}</p>
                  <p className="text-[12px] text-ink-3">{t("calendar.settings.schedule.name_hint")}</p>
                </div>
                <div className="flex min-h-9 flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium text-ink">{scheduleData.schedule_name}</span>
                  {scheduleData.is_default && <StatusPill tone="neutral" dot={false}>{t("calendar.settings.schedule.default")}</StatusPill>}
                  <div className="ml-auto flex items-center gap-0.5">
                    <IconAction
                      label={t("calendar.settings.schedule.rename_label")}
                      icon={Pencil}
                      onClick={async () => {
                        const newName = await promptText({ title: t("calendar.settings.schedule.rename_title"), label: t("calendar.settings.schedule.name"), defaultValue: scheduleData.schedule_name, confirmText: t("calendar.settings.schedule.rename") });
                        if (newName) {
                          setScheduleData({ ...scheduleData, schedule_name: newName });
                          setIsScheduleDirty(true);
                        }
                      }}
                    />
                    <IconAction label={t("calendar.settings.schedule.reset_label")} icon={RotateCcw} tone="danger" onClick={handleResetSchedule} />
                  </div>
                </div>
              </div>
              <Field layout="row" label={t("calendar.settings.schedule.used_by")} hint={t("calendar.settings.schedule.used_by_hint")}>
                <div className="flex min-h-9 flex-wrap items-center gap-1.5">
                  {calendarsUsingSchedule.length === 0 ? (
                    <span className="text-[13px] text-ink-3">{t("calendar.settings.schedule.used_by_none")}</span>
                  ) : (
                    calendarsUsingSchedule.map((c) => (
                      <StatusPill key={c.id} tone={c.status === "Active" ? "blue" : "neutral"} dot={false}>{c.title}</StatusPill>
                    ))
                  )}
                </div>
              </Field>
              <Field layout="row" label={t("calendar.editor.fields.time_zone")} hint={t("calendar.settings.schedule.time_zone_hint")}>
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
              {scheduleRepair ? (
                <div role="status" className="flex flex-wrap items-center gap-2 py-3 text-[12.5px] text-ink-2">
                  <Info aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
                  <p className="min-w-0 flex-1">
                    {t(scheduleReadOnly ? "calendar.settings.schedule.repaired_read_only" : "calendar.settings.schedule.repaired", { from: ianaOfScheduleZone(scheduleRepair.from).replace(/_/g, " "), to: ianaOfScheduleZone(scheduleRepair.to).replace(/_/g, " ") })}
                  </p>
                  {scheduleData.timezone !== scheduleRepair.from && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setScheduleData({ ...scheduleData, timezone: scheduleRepair.from });
                        setIsScheduleDirty(true);
                      }}
                    >
                      {t("calendar.settings.schedule.switch_back")}
                    </Button>
                  )}
                </div>
              ) : scheduleMismatch ? (
                <div role="status" className="flex flex-wrap items-center gap-2 py-3 text-[12.5px] text-amber-300">
                  <Info aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  <p className="min-w-0 flex-1">
                    {t("calendar.editor.zone_mismatch", { scheduleZone: scheduleMismatch.scheduleZone.replace(/_/g, " "), accountZone: scheduleMismatch.accountZone.replace(/_/g, " "), example: scheduleMismatch.example })}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setScheduleData({ ...scheduleData, timezone: defaultCalendarTimezone(accountTimezone) });
                      setIsScheduleDirty(true);
                    }}
                  >
                    {t("calendar.settings.schedule.use_zone", { zone: scheduleMismatch.accountZone.replace(/_/g, " ") })}
                  </Button>
                </div>
              ) : null}
              </fieldset>
            </div>
          </Section>

          <fieldset disabled={scheduleReadOnly} className="m-0 grid min-w-0 items-start gap-6 border-0 p-0 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <Section flush title={t("calendar.settings.weekly.title")} description={t("calendar.settings.weekly.description")}>
              <WeeklyHoursEditor
                scheduleData={scheduleData}
                setScheduleData={setScheduleData}
                setIsScheduleDirty={setIsScheduleDirty}
              />
            </Section>

            <Section
              flush
              title={t("calendar.settings.dates.title")}
              description={t("calendar.settings.dates.description")}
              actions={
                <Button size="sm" variant="outline" onClick={() => setDateSpecificModalOpen(true)}>
                  <Plus aria-hidden="true" />
                  {t("calendar.settings.dates.add")}
                </Button>
              }
            >
              {scheduleData.date_specific_hours.length === 0 ? (
                <EmptyState
                  compact
                  icon={CalendarX2}
                  title={t("calendar.settings.dates.empty_title")}
                  body={t("calendar.settings.dates.empty_body")}
                  className="border-t border-line"
                />
              ) : (
                <ul className="divide-y divide-line border-t border-line">
                  {scheduleData.date_specific_hours.map((dItem, idx) => (
                    <li key={idx} className="flex h-12 items-center gap-3 px-5">
                      <div className="min-w-0 flex-1">
                        <p className="font-mono text-[12.5px] text-ink">{dItem.date}</p>
                        <p className="text-[12px] text-ink-3">
                          {dItem.unavailable ? t("calendar.settings.dates.unavailable_all_day") : `${dItem.startTime} – ${dItem.endTime}`}
                        </p>
                      </div>
                      <IconAction
                        label={t("calendar.overrides.remove_for", { date: dItem.date })}
                        icon={Trash2}
                        tone="danger"
                        onClick={() => {
                          const updated = scheduleData.date_specific_hours.filter((_, i) => i !== idx);
                          setScheduleData({ ...scheduleData, date_specific_hours: updated });
                          setIsScheduleDirty(true);
                          toast.success(t("calendar.settings.dates.removed"));
                        }}
                      />
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          </fieldset>

          {!scheduleReadOnly && (
            <div className="panel sticky bottom-4 z-10 flex items-center gap-3 px-5 py-3">
              <p className="mr-auto text-[12.5px] text-ink-3" aria-live="polite">
                {isScheduleDirty ? t("calendar.settings.unsaved") : t("calendar.settings.no_unsaved")}
              </p>
              <Button size="sm" variant={isScheduleDirty ? "default" : "outline"} onClick={handleSaveSchedule} disabled={savingSchedule}>
                {savingSchedule && <Loader2 aria-hidden="true" className="animate-spin" />}
                {savingSchedule ? t("common:status.saving") : t("common:actions.save_changes")}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* ================= CONNECTIONS ================= */}
      {primaryTab === "connections" && (
        <div className="flex flex-col gap-4">
          <Toolbar className="justify-between">
            <Segmented
              aria-label={t("calendar.settings.conn.type_label")}
              value={connSubTab}
              onChange={setConnSubTab}
              items={[
                { key: "calendars", label: t("calendar.settings.tabs.calendars") },
                { key: "video", label: t("calendar.settings.conn.video") },
                { key: "google_organic", label: t("calendar.settings.conn.google_booking") }
              ]}
            />
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="conn-staff" className="text-[12.5px] font-medium text-ink-3">{t("calendar.settings.schedule.team_member")}</label>
              <StaffPicker
                id="conn-staff"
                value={connStaffId}
                onChange={(id) => setConnStaffId(id)}
                staffList={staffList}
                currentStaff={staffList.find((s) => s.id === connStaffId) || currentStaff}
                className="sm:w-60"
              />
              <Button size="sm" variant="outline" onClick={loadActivityLogs}>
                <BookOpen aria-hidden="true" />
                {t("calendar.settings.conn.view_log")}
              </Button>
            </div>
          </Toolbar>

          {connSubTab === "calendars" && <CalendarIntegrations accountId={accountId} userId={connStaffId} onSynced={fetchCalendars} />}

          {connSubTab === "video" && (
            <Section
              flush
              title={t("calendar.settings.conn.video")}
              description={t("calendar.settings.conn.video_description")}
            >
              {(() => {
                const conns = videoConns?.connections || [];
                const google = conns.find((c) => c.provider === "google");
                const outlook = conns.find((c) => c.provider === "outlook");
                const stateOf = (conn) =>
                  !videoConns ? { tone: "neutral", label: t("calendar.settings.conn.checking") } : conn?.status === "connected" ? { tone: "green", label: conn.email ? t("calendar.settings.conn.connected_as", { email: conn.email }) : t("calendar.settings.conn.connected") } : conn ? { tone: "amber", label: t("calendar.settings.conn.reconnect") } : { tone: "neutral", label: t("calendar.settings.conn.not_connected") };
                const g = stateOf(google);
                const o = stateOf(outlook);
                return (
                  <ul className="divide-y divide-line border-t border-line">
                    <li className="flex flex-wrap items-center gap-4 px-5 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-ink">Google Meet{/* i18n-ignore (brand) */}</p>
                        <p className="mt-0.5 text-[12.5px] text-ink-3">{t("calendar.settings.conn.meet_hint")}</p>
                      </div>
                      <StatusPill tone={g.tone}>{g.label}</StatusPill>
                      {videoConns && google?.status !== "connected" && (
                        <Button size="sm" variant="outline" onClick={() => setConnSubTab("calendars")}>
                          {t("calendar.settings.conn.connect_google")}
                        </Button>
                      )}
                    </li>
                    <li className="flex flex-wrap items-center gap-4 px-5 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-ink">Microsoft Teams{/* i18n-ignore (brand) */}</p>
                        <p className="mt-0.5 text-[12.5px] text-ink-3">{t("calendar.settings.conn.teams_hint")}</p>
                      </div>
                      <StatusPill tone={o.tone}>{o.label}</StatusPill>
                      {videoConns && outlook?.status !== "connected" && (
                        <Button size="sm" variant="outline" onClick={() => setConnSubTab("calendars")}>
                          {t("calendar.settings.conn.connect_outlook")}
                        </Button>
                      )}
                    </li>
                    <li className="flex flex-wrap items-center gap-4 px-5 py-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-ink">Zoom</p>
                        <p className="mt-0.5 text-[12.5px] text-ink-3">
                          {t("calendar.settings.conn.zoom_hint")}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" disabled title={t("calendar.settings.conn.zoom_disabled")}>
                        {t("calendar.settings.conn.connect_zoom")}
                      </Button>
                    </li>
                  </ul>
                );
              })()}
            </Section>
          )}

          {connSubTab === "google_organic" && (
            <Section
              title={t("calendar.settings.conn.organic_title")}
              description={t("calendar.settings.conn.organic_description")}
            >
              <div className="flex items-start gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3">
                <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
                <div className="text-[13px]">
                  <p className="font-medium text-ink">{t("calendar.settings.conn.reserve_title")}</p>
                  <p className="mt-0.5 text-ink-3">
                    {t("calendar.settings.conn.reserve_body")}
                  </p>
                </div>
              </div>
            </Section>
          )}
        </div>
      )}

      {/* ================= DIALOG: CREATE / EDIT CALENDAR ================= */}
      <CalendarEditorDialog
        open={createCalModalOpen}
        onOpenChange={(o) => {
          setCreateCalModalOpen(o);
          if (!o) setEditingCalendar(null);
        }}
        accountId={accountId}
        calendar={editingCalendar}
        staffList={staffList}
        groups={groups}
        currentUid={user?.uid || user?.id || ""}
        isAdmin={isAdmin}
        onSaved={fetchCalendars}
        accountTimezone={accountTimezone}
      />

      {/* ================= DIALOG: NEW GROUP ================= */}
      <FormDialog
        open={createGroupModalOpen}
        onOpenChange={setCreateGroupModalOpen}
        size="sm"
        title={t("calendar.settings.new_group.title")}
        description={t("calendar.settings.new_group.description")}
        submitText={t("calendar.settings.new_group.submit")}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!groupForm.name.trim()) return;
          const groupSlug = (groupForm.slug.trim() || groupForm.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
          if (!groupSlug) {
            toast.error(t("calendar.settings.new_group.slug_invalid"));
            return;
          }
          // The group page shares /book/:accountId/:slug with calendars, so the slug must be unique across both.
          if (calendars.some((c) => c.slug === groupSlug) || groups.some((g) => g.slug === groupSlug)) {
            toast.error(t("calendar.settings.new_group.slug_taken", { slug: groupSlug }));
            return;
          }
          try {
            await storeAdd(accountId, "CalendarGroup", {
              name: groupForm.name.trim(),
              slug: groupSlug,
              description: groupForm.description.trim(),
              sub_account_id: accountId,
              created_at: new Date().toISOString()
            });
            toast.success(t("calendar.settings.new_group.created", { name: groupForm.name.trim() }));
            setCreateGroupModalOpen(false);
            setGroupForm({ name: "", slug: "", description: "" });
            fetchGroups();
          } catch (err) {
            toast.error(t("calendar.settings.new_group.failed"));
          }
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label={t("calendar.settings.new_group.name")} required>
            <Input
              required
              autoComplete="off"
              placeholder={t("calendar.settings.new_group.name_placeholder")}
              value={groupForm.name}
              onChange={(e) => {
                const name = e.target.value;
                const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
                setGroupForm({ ...groupForm, name, slug: groupForm.slug || slug });
              }}
            />
          </Field>
          <Field label={t("calendar.editor.fields.slug")} hint={t("calendar.settings.new_group.slug_hint")}>
            <Input
              autoComplete="off"
              spellCheck={false}
              placeholder="sales-team"
              value={groupForm.slug}
              onChange={(e) => setGroupForm({ ...groupForm, slug: e.target.value })}
              className="font-mono"
            />
          </Field>
          <Field label={t("calendar.editor.fields.description")}>
            <Textarea
              rows={2}
              placeholder={t("common:status.optional")}
              value={groupForm.description}
              onChange={(e) => setGroupForm({ ...groupForm, description: e.target.value })}
              className="resize-none"
            />
          </Field>
        </div>
      </FormDialog>

      {/* ================= DIALOG: DATE-SPECIFIC HOURS ================= */}
      <FormDialog
        open={dateSpecificModalOpen}
        onOpenChange={setDateSpecificModalOpen}
        size="sm"
        title={t("calendar.settings.override_dialog.title")}
        description={t("calendar.settings.override_dialog.description")}
        submitText={t("calendar.overrides.add")}
        onSubmit={(e) => {
          e.preventDefault();
          // An end at or before the start used to save "hours" the server reads as none: the whole day was blocked.
          const problem = overrideError(dateSpecificForm);
          if (problem) {
            toast.error(OVERRIDE_ERROR_KEYS[problem] ? t(OVERRIDE_ERROR_KEYS[problem]) : problem);
            return;
          }
          const updated = [...scheduleData.date_specific_hours, { ...dateSpecificForm }];
          setScheduleData({ ...scheduleData, date_specific_hours: updated });
          setIsScheduleDirty(true);
          setDateSpecificModalOpen(false);
          setDateSpecificForm({ date: "", unavailable: true, startTime: "09:00 AM", endTime: "05:00 PM" });
          toast.success(t("calendar.settings.dates.added"));
        }}
      >
        <div className="flex flex-col gap-4">
          <Field label={t("calendar.settings.override_dialog.date")} required>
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
              <label htmlFor="override-unavailable" className="text-[13px] font-medium text-ink">{t("calendar.settings.dates.unavailable_all_day")}</label>
              <p className="text-[12px] text-ink-3">{t("calendar.settings.override_dialog.turn_off_hint")}</p>
            </div>
            <Switch
              id="override-unavailable"
              checked={dateSpecificForm.unavailable}
              onCheckedChange={(val) => setDateSpecificForm({ ...dateSpecificForm, unavailable: val })}
            />
          </div>
          {!dateSpecificForm.unavailable && (
            <div className="grid grid-cols-2 gap-3">
              {dateSpecificForm.date && overrideError(dateSpecificForm) && (
                <p role="alert" className="col-span-2 text-[12px] text-red-400">{OVERRIDE_ERROR_KEYS[overrideError(dateSpecificForm)] ? t(OVERRIDE_ERROR_KEYS[overrideError(dateSpecificForm)]) : overrideError(dateSpecificForm)}</p>
              )}
              <Field label={t("calendar.settings.override_dialog.start")}>
                <NativeSelect value={dateSpecificForm.startTime} onChange={(e) => setDateSpecificForm({ ...dateSpecificForm, startTime: e.target.value })}>
                  {optionsWithCurrent(TIME_OPTIONS, dateSpecificForm.startTime)}
                </NativeSelect>
              </Field>
              <Field label={t("calendar.settings.override_dialog.end")}>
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
        title={t("calendar.settings.log.title")}
        description={t("calendar.settings.log.description")}
        cancelText={t("common:actions.close")}
      >
        {loadingLogs ? (
          <div aria-busy="true" className="flex flex-col items-center py-12 text-[13px] text-ink-3">
            <Loader2 aria-hidden="true" className="mb-2 h-5 w-5 animate-spin text-ink-4" />
            {t("calendar.settings.log.loading")}
          </div>
        ) : activityLogs.length === 0 ? (
          <EmptyState
            compact
            icon={CheckCircle2}
            title={t("calendar.settings.log.empty_title")}
            body={t("calendar.settings.log.empty_body")}
          />
        ) : (
          <ul className="-mx-5 divide-y divide-line">
            {activityLogs.map((log) => (
              <li key={log.id} className="px-5 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[13px] font-medium text-ink">{log.title || t("calendar.settings.log.event_fallback")}</p>
                  <time className="shrink-0 text-[12px] tabular-nums text-ink-3">
                    {log.created_date ? formatDateTime(log.created_date) : t("calendar.settings.log.recently")}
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
        title={selectedEmbedCal ? t("calendar.settings.embed.title_named", { name: selectedEmbedCal.title }) : t("calendar.settings.embed.title")}
        description={t("calendar.settings.embed.description")}
        cancelText={t("common:actions.close")}
      >
        {selectedEmbedCal && (
          <div className="flex flex-col gap-5">
            <Field label={t("calendar.settings.embed.code")} hint={t("calendar.settings.embed.code_hint")}>
              <Textarea readOnly rows={3} value={embedCode} className="resize-none bg-surface-2 font-mono text-[12px] text-ink-2" />
            </Field>
            <div className="-mt-2 flex justify-end">
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(embedCode);
                  toast.success(t("calendar.settings.embed.copied"));
                }}
              >
                <Copy aria-hidden="true" />
                {t("calendar.settings.embed.copy")}
              </Button>
            </div>
            <div className="space-y-1.5">
              <label htmlFor="embed-share-url" className="block text-[12.5px] font-medium text-ink-2">{t("calendar.settings.embed.link")}</label>
              <div className="flex items-center gap-2">
                <Input id="embed-share-url" readOnly value={selectedEmbedCal.shareUrl} className="bg-surface-2 font-mono text-[12px] text-ink-2" />
                <Button
                  size="icon"
                  variant="outline"
                  aria-label={t("calendar.settings.embed.copy_link")}
                  className="h-9 w-9 shrink-0"
                  onClick={() => {
                    navigator.clipboard.writeText(selectedEmbedCal.shareUrl);
                    toast.success(t("calendar.settings.list.link_copied"));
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
