import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import {
  Users,
  Search,
  Check,
  Edit2,
  Trash2,
  Loader2,
  Copy,
  ChevronLeft,
  Lock,
  Camera,
  Info,
  ChevronRight,
  Ban,
  ShieldCheck,
  Link2,
  Plus,
  Clock,
  CheckCircle2,
  Send,
  Mic
} from "lucide-react";
import { vpsCallable } from "@/lib/vpsCallable";
import { httpsCallable } from "@/lib/callable";
import { readSubAccount } from "@/lib/tenancyWrites";
import PhoneInput from "@/components/ui/phone-input";
import { functions } from "@/lib/firebase";
import { sendResetLink } from "@/components/auth/sendResetLink";
import { useAuth } from "@/lib/AuthContext";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDate } from "@/i18n/format";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTabs, Toolbar, EmptyState, StatusPill } from "@/components/app/kit";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import { MODULE_PERMISSIONS_CONFIG, storedBoxValue } from "@/lib/permissions";
import { confirmAction } from "@/components/app/confirm";
import { uploadFile, resizeImageToBlob } from "@/lib/storageUpload";
import { COUNTRIES } from "@/utils/countries";
import AccessRequestsPanel from "@/components/access/AccessRequestsPanel";
import { staffFocusTarget } from "@/components/access/accessRequestUtils";
import { deleteStaffLogin } from "@/lib/dataRightsApi";
import { typeToConfirmLocked, typeToConfirmWord } from "@/lib/typeToConfirm";

const AVATAR_COLORS = [
  "bg-surface-4", "bg-surface-4", "bg-surface-4", "bg-surface-4"
];

function getAvatarColor(str = "") {
  let h = 0;
  for (let i = 0; i < str.length; i++) h += str.charCodeAt(i);
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

function getInitials(name = "") {
  if (!name) return "U";
  return name
    .trim()
    .split(/\s+/)
    .map(p => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

const BROWSER_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } })();
const TIME_ZONES = (() => { try { return Intl.supportedValuesOf("timeZone"); } catch { return [BROWSER_TZ, "UTC"]; } })();

/** The person's booking hours (their CalendarSchedule; the booking engine reads the same doc). */
const DEFAULT_AVAILABILITY = {
  days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  start_time: "09:00",
  end_time: "17:00",
  timezone: BROWSER_TZ,
};

const DEFAULT_CALL_SETTINGS = {
  inbound_number: "",
  forward_calls_to: ["web_app"],
};

const DEFAULT_NOTIFICATIONS = {
  email: true,
  sms: false,
  new_lead: true,
  new_deal: true,
  appointment_booked: true,
  in_app: true
};

/** Permission presets shared by "Add User" and invite links. */
function buildPresetPermissions(presetName) {
  const nextPerms = {};
  const only = (allowed) => MODULE_PERMISSIONS_CONFIG.forEach((m) => {
    const en = allowed.has(m.id);
    nextPerms[m.id] = { enabled: en };
    m.subPermissions.forEach((sp) => { nextPerms[m.id][sp.id] = en; });
  });
  if (presetName === "full") {
    MODULE_PERMISSIONS_CONFIG.forEach((m) => {
      nextPerms[m.id] = { enabled: true };
      m.subPermissions.forEach((sp) => { nextPerms[m.id][sp.id] = true; });
    });
  } else if (presetName === "standard") {
    only(new Set(["contacts", "conversations", "calendars", "opportunities"]));
  } else if (presetName === "support") {
    only(new Set(["contacts", "conversations", "calendars"]));
  } else if (presetName === "readonly") {
    MODULE_PERMISSIONS_CONFIG.forEach((m) => {
      nextPerms[m.id] = { enabled: true };
      m.subPermissions.forEach((sp) => { nextPerms[m.id][sp.id] = sp.id.startsWith("view") || sp.id.startsWith("read"); });
    });
  }
  return nextPerms;
}

/** Country of the sub-account (ISO code + dial code), used for phone numbers typed without a "+". */
function accountCountry(subAccountDoc) {
  const byName = (v) => COUNTRIES.find((c) => c.name.toLowerCase() === String(v || "").toLowerCase() || c.code.toLowerCase() === String(v || "").toLowerCase());
  const byDial = (v) => COUNTRIES.find((c) => `+${c.dialCode}` === String(v || "").trim() || c.dialCode === String(v || "").replace(/\D/g, ""));
  const c = byName(subAccountDoc?.country) || byDial(subAccountDoc?.phone_country_code) || COUNTRIES[0];
  return { code: c.code, dial: c.dialCode };
}

/** "+<digits>" from what was typed; numbers without "+" get the sub-account's country code. */
function normalizeStaffPhone(raw, dial) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (v.startsWith("+")) return `+${v.slice(1).replace(/\D/g, "")}`;
  return `+${dial}${v.replace(/\D/g, "").replace(/^0+/, "")}`;
}

const cleanError = (err, fallback) => String(err?.message || fallback).replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "");

/** The user editor is a guided flow: one step at a time, Save & Next until the last step. */
const EDITOR_STEPS = [
  { id: "user_info" },
  { id: "roles_permissions" },
  { id: "call_settings" },
  { id: "availability" },
  { id: "calendar" },
  { id: "notifications" },
];

/**
 * Can an admin of this sub-account delete this person's login (not just remove them)? Only someone who works in no
 * other sub-account and is not an agency owner or this account's owner (the server checks the same).
 */
const loginDeletableIn = (accountId) => (m) => Boolean(m) && !m.isAgencyOwner && !m.isSubAccountOwner
  && Array.isArray(m.assigned_subaccounts) && m.assigned_subaccounts.every((id) => id === accountId);

export default function SubAccountStaffManager({ accountId }) {
  const { user: currentAuthUser } = useAuth();
  const { t } = useTranslation("settings");
  // Step names and hints come from the dictionary (staff.steps.<id>).
  const stepLabel = (st) => t(`staff.steps.${st.id}.label`);
  const stepHint = (st) => t(`staff.steps.${st.id}.hint`);
  const loginDeletable = loginDeletableIn(accountId);
  const fileInputRef = useRef(null);

  // View mode: "table" (Screenshot 1) vs "editor" (Screenshots 2, 3, 4)
  const [viewMode, setViewMode] = useState("table"); // "table" | "editor"
  const [editorSubTab, setEditorSubTab] = useState("user_info"); // "user_info" | "roles_permissions" | "call_settings" | "availability" | "calendar" | "notifications"
  const [selectedModuleInPermissions, setSelectedModuleInPermissions] = useState("ai_agents");
  const [permissionsSearch, setPermissionsSearch] = useState("");

  // Staff list & table state
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [copiedId, setCopiedId] = useState(null);
  const [twilioNumbers, setTwilioNumbers] = useState([]);

  // Active editing user state
  const [editingUserId, setEditingUserId] = useState(null); // null = new user
  const [userForm, setUserForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
    phone: "",
    extension: "",
    avatar_url: "",
    role: "staff", // "sub_account_admin" | "staff"
    user_type: "ACCOUNT-ADMIN",
    restrict_assigned_data: false,
    permissions: {},
    call_settings: DEFAULT_CALL_SETTINGS,
    availability: DEFAULT_AVAILABILITY,
    notifications: DEFAULT_NOTIFICATIONS,
    signature: "",
    status: "active"
  });

  const [savingUser, setSavingUser] = useState(false);
  // Only a changed availability tab is saved: otherwise editing a name would overwrite the person's real schedule.
  const [availabilityDirty, setAvailabilityDirty] = useState(false);
  const savedSnapshotRef = useRef("");
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [savedSteps, setSavedSteps] = useState(() => new Set());
  const setAvail = (patch) => { setAvailabilityDirty(true); setUserForm((p) => ({ ...p, availability: { ...p.availability, ...patch } })); };
  const [showAdvancedUserInfo, setShowAdvancedUserInfo] = useState(false);

  // Copy permissions modal
  const [copyPermModalOpen, setCopyPermModalOpen] = useState(false);
  const [copySourceUserId, setCopySourceUserId] = useState("");

  // Delete / Remove user dialog
  const [deleteConfirmUser, setDeleteConfirmUser] = useState(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const [deleteLoginToo, setDeleteLoginToo] = useState(false);
  // "Remove and Delete Login" cannot be undone: like the agency Team page, the person's email has to be typed first.
  const [deleteLoginTyped, setDeleteLoginTyped] = useState("");
  const [subAccountDoc, setSubAccountDoc] = useState(null);
  const country = useMemo(() => accountCountry(subAccountDoc), [subAccountDoc]);
  const [resendingInvite, setResendingInvite] = useState(false);

  useEffect(() => {
    if (!accountId) return;
    readSubAccount(accountId).then((sub) => { if (sub) setSubAccountDoc({ ...sub, id: accountId }); }).catch(() => {});
  }, [accountId]);

  // Invitation Links state
  const [topTab, setTopTab] = useState("staff"); // "staff" | "invites"
  const [invites, setInvites] = useState([]);
  const [loadingInvites, setLoadingInvites] = useState(false);
  const [createInviteOpen, setCreateInviteOpen] = useState(false);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [newInviteForm, setNewInviteForm] = useState({
    role: "staff",
    permissions: {},
    expiresInDays: 7,
    maxUses: 1,
    restrictEmail: "",
    label: ""
  });
  const [generatedInviteResult, setGeneratedInviteResult] = useState(null);
  const [copiedLink, setCopiedLink] = useState(null);

  // Load invitation links
  const loadInvites = useCallback(async () => {
    if (!accountId) return;
    setLoadingInvites(true);
    try {
      // Invitations are server-only (Firestore rules deny client reads), so only the callable can list them.
      const res = await vpsCallable("listSubAccountInvites")({ accountId });
      setInvites(res.data?.invites || []);
    } catch (err) {
      console.error("Error loading invites:", err);
    } finally {
      setLoadingInvites(false);
    }
  }, [accountId]);

  useEffect(() => {
    if (topTab === "invites") {
      loadInvites();
    }
  }, [topTab, loadInvites]);

  const handleOpenCreateInvite = () => {
    // Same safe default as "Add User": Staff with the standard preset.
    const defaultPerms = buildPresetPermissions("standard");

    setNewInviteForm({
      role: "staff",
      permissions: defaultPerms,
      expiresInDays: 7,
      maxUses: 1,
      restrictEmail: "",
      label: ""
    });
    setGeneratedInviteResult(null);
    setCreateInviteOpen(true);
  };

  const handleApplyInvitePreset = (presetName) => {
    const nextPerms = buildPresetPermissions(presetName);
    setNewInviteForm(p => ({ ...p, permissions: nextPerms }));
  };

  const handleCreateInviteSubmit = async () => {
    if (!accountId) return;
    setCreatingInvite(true);
    try {
      const res = await vpsCallable("createSubAccountInvite")({
        accountId,
        role: newInviteForm.role,
        permissions: newInviteForm.permissions,
        expiresInDays: Number(newInviteForm.expiresInDays) || 7,
        maxUses: Number(newInviteForm.maxUses) >= 0 ? Number(newInviteForm.maxUses) : 1,
        restrictEmail: newInviteForm.restrictEmail?.trim() || null,
        label: newInviteForm.label?.trim() || ""
      });

      if (res.data?.success) {
        const token = res.data.token;
        const inviteUrl = `${window.location.origin}/join/${token}`;
        setGeneratedInviteResult({
          token,
          inviteUrl,
          role: newInviteForm.role,
          expiresInDays: newInviteForm.expiresInDays,
          maxUses: newInviteForm.maxUses
        });
        toast.success(t("staff.invites.toasts.generated"));
        loadInvites();
      } else {
        throw new Error(res.data?.message || t("staff.invites.toasts.create_invite_failed"));
      }
    } catch (err) {
      console.error("Create invite error:", err);
      toast.error(err?.message || t("staff.invites.toasts.create_failed"));
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (inviteId) => {
    if (!accountId || !inviteId) return;
    try {
      await vpsCallable("revokeSubAccountInvite")({ accountId, inviteId });
      toast.success(t("staff.invites.toasts.revoked"));
      setInvites(prev => prev.map(inv => inv.id === inviteId ? { ...inv, status: "revoked" } : inv));
    } catch (err) {
      console.error("Revoke error:", err);
      toast.error(err?.message || t("staff.invites.toasts.revoke_failed"));
    }
  };

  const copyInviteUrl = (url, id) => {
    navigator.clipboard.writeText(url);
    setCopiedLink(id);
    toast.success(t("staff.invites.toasts.copied"));
    setTimeout(() => setCopiedLink(null), 2500);
  };

  // Load team members and phone numbers
  const loadData = useCallback(async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      let staffList = [];

      // 1. Try cloud function first
      try {
        const res = await vpsCallable("listSubAccountStaff")({ accountId });
        if (res.data?.staff && Array.isArray(res.data.staff)) {
          staffList = res.data.staff;
        }
      } catch (fnErr) {
        console.warn("listSubAccountStaff callable error:", fnErr);
      }

      // No direct Firestore fallback: listing users from the browser would show
      // people outside this sub-account and is blocked by the security rules.

      setStaff(staffList.map((m) => (m.status === "suspended" ? { ...m, status: "disabled" } : m)));

      // 2. Load Twilio numbers for call routing (assigned numbers only -
      // the shared account's full list must not leak into this picker)
      try {
        const res = await httpsCallable(functions, "getTwilioNumbers")({ accountId });
        const assigned = res.data?.assigned || [];
        const def = res.data?.defaultNumber;
        const sorted = def && assigned.includes(def) ? [def, ...assigned.filter((n) => n !== def)] : assigned;
        setTwilioNumbers(sorted);
      } catch {
        setTwilioNumbers([]);
      }
    } catch (err) {
      console.error("Error loading staff:", err);
      toast.error(t("staff.toasts.load_failed"));
    } finally {
      setLoading(false);
    }
  }, [accountId, currentAuthUser, t]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Filtered staff list for the table
  const filteredStaff = useMemo(() => {
    return staff.filter(m => {
      const name = `${m.first_name || ""} ${m.last_name || ""} ${m.full_name || ""} ${m.display_name || ""}`.toLowerCase();
      const email = (m.email || "").toLowerCase();
      const phone = (m.phone || m.phone_number || "").toLowerCase();
      const id = (m.id || "").toLowerCase();
      const query = searchQuery.toLowerCase().trim();

      const matchesSearch = !query || name.includes(query) || email.includes(query) || phone.includes(query) || id.includes(query);

      const userRole = m.role || "staff";
      const matchesRole = roleFilter === "all" ||
        (roleFilter === "ACCOUNT-ADMIN" && (userRole === "sub_account_admin" || userRole === "sub_account_owner" || userRole === "admin")) ||
        (roleFilter === "ACCOUNT-USER" && (userRole === "staff" || userRole === "user" || userRole === "viewer")) ||
        (roleFilter === "AGENCY-ADMIN" && (userRole === "agency_owner" || userRole === "platform_admin"));

      return matchesSearch && matchesRole;
    });
  }, [staff, searchQuery, roleFilter]);

  const PAGE_SIZE = 15;
  const pageCount = Math.max(1, Math.ceil(filteredStaff.length / PAGE_SIZE));
  const pagedStaff = useMemo(() => filteredStaff.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filteredStaff, page]);
  // Back to page 1 whenever the search or filter changes, and never past the last page.
  useEffect(() => { setPage(1); }, [searchQuery, roleFilter]);
  useEffect(() => { if (page > pageCount) setPage(pageCount); }, [page, pageCount]);

  const callerCanManageAgencyOwners = Boolean(currentAuthUser?.isPlatformAdmin || currentAuthUser?.role === "platform_admin" || currentAuthUser?.isAgencyOwner || currentAuthUser?.role === "agency_owner");

  // Open editor for a new user
  const handleOpenNewUser = () => {
    // New people start as Staff with the standard preset (contacts, conversations, calendars, opportunities,
    // tasks). Admin access is a deliberate choice under Roles & Permissions, never the default.
    const defaultPerms = buildPresetPermissions("standard");

    setEditingUserId(null);
    setUserForm({
      first_name: "",
      last_name: "",
      email: "",
      phone: "",
      extension: "",
      avatar_url: "",
      role: "staff",
      user_type: "ACCOUNT-USER",
      restrict_assigned_data: false,
      permissions: defaultPerms,
      call_settings: { ...DEFAULT_CALL_SETTINGS },
      availability: DEFAULT_AVAILABILITY,
      notifications: DEFAULT_NOTIFICATIONS,
      signature: "",
      status: "active"
    });
    setAvailabilityDirty(false);
    setEditorSubTab("user_info");
    setSavedSteps(new Set());
    savedSnapshotRef.current = "";
    setViewMode("editor");
  };

  // Open editor for an existing user
  const handleOpenEditUser = (member) => {
    setEditingUserId(member.id);

    // Populate permissions from member or default
    const existingPerms = member.permissions || {};
    const fullPerms = {};
    MODULE_PERMISSIONS_CONFIG.forEach(m => {
      fullPerms[m.id] = {
        enabled: existingPerms[m.id] !== false && existingPerms[m.id]?.enabled !== false,
      };
      // Through the legacy keys the Team page writes (contacts.delete, calendars.book, ...), so saving here never
      // turns on something that was off there; destructive boxes never stored show unticked, as enforced.
      m.subPermissions.forEach(sp => {
        fullPerms[m.id][sp.id] = storedBoxValue(existingPerms[m.id], m.id, sp.id);
      });
    });
    // Calling (incl. "Access Call Recordings") isn't a module above: carry it over, or saving would drop it.
    if (existingPerms.calling && typeof existingPerms.calling === "object") fullPerms.calling = { ...existingPerms.calling };

    const isAdm = member.role === "sub_account_admin" || member.role === "sub_account_owner" || member.role === "agency_owner" || member.role === "platform_admin";

    const existingRawPhone = (member.phone || member.phone_number || "").trim();
    const cleanExistingPhone = normalizeStaffPhone(existingRawPhone, country.dial);

    setUserForm({
      first_name: member.first_name || (member.full_name || member.display_name || "").split(" ")[0] || "",
      last_name: member.last_name || (member.full_name || member.display_name || "").split(" ").slice(1).join(" ") || "",
      email: member.email || "",
      phone: cleanExistingPhone,
      extension: member.extension || "",
      avatar_url: member.avatar_url || member.photo_url || "",
      role: isAdm ? "sub_account_admin" : member.role === "viewer" ? "viewer" : "staff",
      user_type: member.role === "agency_owner" ? "AGENCY-ADMIN" : isAdm ? "ACCOUNT-ADMIN" : "ACCOUNT-USER",
      restrict_assigned_data: Boolean(member.restrict_assigned_data || member.only_assigned_data),
      permissions: fullPerms,
      call_settings: member.call_settings || { ...DEFAULT_CALL_SETTINGS },
      availability: member.availability ? { ...DEFAULT_AVAILABILITY, ...member.availability, timezone: member.availability.timezone || BROWSER_TZ } : DEFAULT_AVAILABILITY,
      notifications: member.notifications || DEFAULT_NOTIFICATIONS,
      signature: member.signature || "",
      status: member.status || "active"
    });

    setAvailabilityDirty(false);
    setEditorSubTab("user_info");
    setSavedSteps(new Set(EDITOR_STEPS.map((st) => st.id)));
    savedSnapshotRef.current = "__fill__";
    setViewMode("editor");
  };

  // Avatar upload
  const handleAvatarUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      toast.error(t("staff.toasts.image_type"));
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error(t("staff.toasts.image_size"));
      return;
    }
    setAvatarUploading(true);
    try {
      const blob = await resizeImageToBlob(file);
      const { url } = await uploadFile(`accounts/${accountId}/staff/${Date.now()}.jpg`, blob, { contentType: "image/jpeg" });
      setUserForm(p => ({ ...p, avatar_url: url }));
    } catch (err) {
      toast.error(cleanError(err, t("staff.toasts.upload_failed")));
    } finally {
      setAvatarUploading(false);
    }
  };

  // Password reset trigger
  const handleForgotPassword = () => sendResetLink(userForm.email);

  // Resend the welcome email with a fresh one-time set-password link
  const resendInvite = async (uid, label) => {
    if (!uid) return;
    setResendingInvite(true);
    try {
      const res = await vpsCallable("resendStaffInvite")({ accountId, uid });
      toast.success(t("staff.toasts.invite_sent", { who: res.data?.email || label || t("staff.toasts.the_team_member") }));
    } catch (err) {
      toast.error(cleanError(err, t("staff.toasts.resend_failed")));
    } finally {
      setResendingInvite(false);
    }
  };

  // Toggle master module permission
  const handleToggleModuleMaster = (moduleId, enabled) => {
    setUserForm(prev => {
      const modConfig = MODULE_PERMISSIONS_CONFIG.find(m => m.id === moduleId);
      const nextMod = { enabled };
      if (modConfig) {
        modConfig.subPermissions.forEach(sp => {
          nextMod[sp.id] = enabled;
        });
      }
      return {
        ...prev,
        permissions: {
          ...prev.permissions,
          [moduleId]: nextMod
        }
      };
    });
  };

  // Toggle individual sub-permission
  const handleToggleSubPermission = (moduleId, subPermId, checked) => {
    setUserForm(prev => {
      const currentMod = prev.permissions[moduleId] || { enabled: true };
      const nextMod = {
        ...currentMod,
        [subPermId]: checked
      };
      return {
        ...prev,
        permissions: {
          ...prev.permissions,
          [moduleId]: nextMod
        }
      };
    });
  };

  // Copy permissions from another team member
  const handleCopyPermissions = () => {
    if (!copySourceUserId) {
      toast.error(t("staff.toasts.pick_member"));
      return;
    }
    const srcUser = staff.find(s => s.id === copySourceUserId);
    if (!srcUser || !srcUser.permissions) {
      toast.error(t("staff.toasts.no_perms"));
      return;
    }

    setUserForm(prev => ({
      ...prev,
      permissions: JSON.parse(JSON.stringify(srcUser.permissions))
    }));

    setCopyPermModalOpen(false);
    toast.success(t("staff.toasts.perms_copied", { name: srcUser.first_name || srcUser.display_name || srcUser.email }));
  };

  // Save / Update User
  const handleSaveUser = async ({ advance = false, exit = false } = {}) => {
    const firstName = (userForm.first_name || "").trim();
    const lastName = (userForm.last_name || "").trim();
    const email = (userForm.email || "").trim().toLowerCase();
    const rawPhone = (userForm.phone || "").trim();
    const cleanPhone = normalizeStaffPhone(rawPhone, country.dial);
    const extension = (userForm.extension || "").trim();

    if (!firstName) {
      toast.error(t("staff.errors.first_name"));
      setEditorSubTab("user_info");
      return false;
    }
    if (!lastName) {
      toast.error(t("staff.errors.last_name"));
      setEditorSubTab("user_info");
      return false;
    }
    if (!email) {
      toast.error(t("staff.errors.email"));
      setEditorSubTab("user_info");
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error(t("staff.errors.email_invalid"));
      setEditorSubTab("user_info");
      return false;
    }
    if (rawPhone && !/^\+[1-9]\d{6,14}$/.test(cleanPhone)) {
      toast.error(t("staff.errors.phone"));
      setEditorSubTab("user_info");
      return false;
    }
    const avail = userForm.availability || DEFAULT_AVAILABILITY;
    if (availabilityDirty && avail.start_time && avail.end_time && avail.start_time >= avail.end_time) {
      toast.error(t("staff.errors.hours"));
      setEditorSubTab("availability");
      return false;
    }

    setSavingUser(true);
    try {
      const fullName = `${firstName} ${lastName}`.trim();
      const payload = {
        first_name: firstName,
        last_name: lastName,
        full_name: fullName,
        display_name: fullName,
        email: email,
        phone: cleanPhone,
        phone_number: cleanPhone,
        extension: extension,
        avatar_url: userForm.avatar_url || "",
        photo_url: userForm.avatar_url || "",
        role: userForm.role || "staff",
        restrict_assigned_data: Boolean(userForm.restrict_assigned_data),
        permissions: userForm.permissions || {},
        call_settings: userForm.call_settings || {},
        availability: availabilityDirty && !userForm.availability?.split ? userForm.availability : undefined,
        notifications: userForm.notifications || {},
        signature: userForm.signature || "",
        status: userForm.status || "active",
        updated_at: new Date().toISOString()
      };

      // All changes go through Cloud Functions, which verify that the person is
      // in this agency and this sub-account. The browser never writes other
      // users' profiles (the security rules forbid it).
      const serverStatus = payload.status === "disabled" || payload.status === "suspended" ? "suspended" : "active";
      if (editingUserId) {
        await vpsCallable("updateSubAccountStaff")({
          accountId,
          uid: editingUserId,
          role: payload.role,
          status: serverStatus,
          permissions: payload.permissions,
          profile: {
            first_name: payload.first_name,
            last_name: payload.last_name,
            display_name: payload.display_name,
            phone_number: payload.phone_number,
            extension: payload.extension,
            photo_url: payload.photo_url,
            restrict_assigned_data: payload.restrict_assigned_data,
            call_settings: payload.call_settings,
            availability: payload.availability,
            notifications: payload.notifications,
            signature: payload.signature,
          },
        });
        if (!advance) toast.success(t("staff.toasts.saved"));
      } else {
        const res = await vpsCallable("inviteSubAccountStaff")({
          accountId,
          email: payload.email,
          phoneNumber: payload.phone,
          role: payload.role,
          firstName: payload.first_name,
          lastName: payload.last_name,
          permissions: payload.permissions,
          // Everything filled in on the other tabs is saved with the new user (it used to be dropped).
          profile: {
            extension: payload.extension,
            photo_url: payload.photo_url,
            avatar_url: payload.avatar_url,
            restrict_assigned_data: payload.restrict_assigned_data,
            call_settings: payload.call_settings,
            availability: payload.availability,
            notifications: payload.notifications,
            signature: payload.signature,
          },
        });
        if (!res.data?.success) throw new Error(t("staff.errors.add_failed"));
        // Someone with their own place in another agency joins when they accept the emailed invitation.
        if (res.data?.pending) {
          toast.success(res.data.message || t("staff.toasts.invited", { name: fullName }), { duration: 12000 });
          setAvailabilityDirty(false);
          loadData();
          setViewMode("table");
          return;
        }
        const newId = res.data?.member?.id;
        // From now on the editor updates this person instead of creating them again.
        if (newId) setEditingUserId(newId);
        if (res.data?.emailSent === false) {
          toast.warning(
            res.data?.isNew
              ? t("staff.toasts.added_no_email", { name: fullName })
              : t("staff.toasts.access_no_email", { name: fullName }),
            res.data?.isNew && newId
              ? { duration: 12000, action: { label: t("staff.actions.resend_invite"), onClick: () => resendInvite(newId, email) } }
              : { duration: 8000 }
          );
        } else if (res.data?.isNew) {
          toast.success(t("staff.toasts.added", { name: fullName, email }));
        } else {
          toast.success(t("staff.toasts.existing", { name: fullName }));
        }
      }

      setAvailabilityDirty(false);
      savedSnapshotRef.current = JSON.stringify(userForm);
      setSavedSteps((prev) => new Set([...prev, editorSubTab]));
      loadData();
      if (exit) {
        setViewMode("table");
      } else if (advance) {
        const i = EDITOR_STEPS.findIndex((st) => st.id === editorSubTab);
        const nextStep = EDITOR_STEPS[i + 1];
        if (nextStep) setEditorSubTab(nextStep.id);
      }
      return true;
    } catch (err) {
      console.error("Failed to save user:", err);
      toast.error(cleanError(err, t("staff.toasts.save_failed")));
      return false;
    } finally {
      setSavingUser(false);
    }
  };

  useEffect(() => {
    if (viewMode === "editor" && savedSnapshotRef.current === "__fill__") savedSnapshotRef.current = JSON.stringify(userForm);
  }, [viewMode, userForm]);

  // Leaving the editor asks first when something hasn't been saved.
  const isDirty = () => {
    if (savedSnapshotRef.current === "__fill__") return false;
    if (savedSnapshotRef.current === "") return Boolean(userForm.first_name || userForm.last_name || userForm.email);
    return savedSnapshotRef.current !== JSON.stringify(userForm);
  };
  const leaveEditor = async () => {
    if (isDirty() && !(await confirmAction({
      title: t("staff.leave.title"),
      description: t("staff.leave.body"),
      confirmText: t("staff.leave.confirm"),
      cancelText: t("staff.leave.cancel"),
    }))) return;
    setViewMode("table");
  };

  // Delete user from sub-account
  const deletingLogin = Boolean(deleteConfirmUser) && deleteLoginToo && loginDeletable(deleteConfirmUser);
  // Their email (as on the Team page); their name or id when there is no email, so there is always something to type.
  const deleteLoginWord = deleteConfirmUser
    ? typeToConfirmWord(deleteConfirmUser.email || deleteConfirmUser.full_name || deleteConfirmUser.display_name || deleteConfirmUser.id)
    : "";
  const deleteLoginLocked = deletingLogin && typeToConfirmLocked(deleteLoginWord, deleteLoginTyped);
  const closeDeleteDialog = () => {
    setDeleteConfirmUser(null);
    setDeleteLoginToo(false);
    setDeleteLoginTyped("");
  };
  const handleConfirmDelete = async () => {
    if (!deleteConfirmUser || deleteLoginLocked) return;
    setDeletingUser(true);
    try {
      if (deletingLogin) {
        await deleteStaffLogin(deleteConfirmUser.id, accountId);
        toast.success(t("staff.toasts.login_deleted"));
      } else {
        await vpsCallable("removeSubAccountStaff")({
          accountId,
          uid: deleteConfirmUser.id
        });
        toast.success(t("staff.toasts.removed"));
      }
      closeDeleteDialog();
      await loadData();
    } catch (err) {
      console.error("Failed to delete user:", err);
      toast.error(err?.message || t("staff.toasts.remove_failed"));
    } finally {
      setDeletingUser(false);
    }
  };

  // Toggle user status (active vs disabled)
  const handleToggleUserStatus = async (member) => {
    const isDisabled = member.status === "disabled" || member.status === "suspended";
    const nextStatus = isDisabled ? "active" : "disabled";
    setStaff(prev => prev.map(m => m.id === member.id ? { ...m, status: nextStatus } : m));
    try {
      await vpsCallable("updateSubAccountStaff")({
        accountId,
        uid: member.id,
        status: isDisabled ? "active" : "suspended",
      });
      toast.success(nextStatus === "active" ? t("staff.toasts.marked_active") : t("staff.toasts.marked_disabled"));
    } catch (err) {
      toast.error(err?.message || t("staff.toasts.status_failed"));
      await loadData();
    }
  };

  const copyIdToClipboard = (id) => {
    navigator.clipboard.writeText(id);
    setCopiedId(id);
    toast.success(t("staff.toasts.id_copied"));
    setTimeout(() => setCopiedId(null), 2000);
  };

  // Filtered permission module list based on search
  const filteredModules = useMemo(() => {
    if (!permissionsSearch.trim()) return MODULE_PERMISSIONS_CONFIG;
    const q = permissionsSearch.toLowerCase();
    return MODULE_PERMISSIONS_CONFIG.filter(m => {
      return m.name.toLowerCase().includes(q) || m.subPermissions.some(sp => sp.label.toLowerCase().includes(q));
    });
  }, [permissionsSearch]);

  // Smooth scroll to a specific module permission section
  const handleScrollToModule = (moduleId) => {
    setSelectedModuleInPermissions(moduleId);
    if (editorSubTab !== "roles_permissions") {
      setEditorSubTab("roles_permissions");
    }
    setTimeout(() => {
      const el = document.getElementById(`module-permission-${moduleId}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }, 60);
  };

  // ---- Access requests ("Request access" from a locked screen) ----
  // "Open staff settings": that person's editor, Roles & Permissions, scrolled to the permission they asked for
  // (or to the role picker for admin-only things).
  const openStaffForRequest = (req) => {
    const member = staff.find((m) => m.id === req.requester_uid);
    const who = req.requester_name || req.requester_email || t("staff.toasts.this_person");
    if (!member) {
      toast.info(loading ? t("staff.toasts.list_loading") : t("staff.toasts.not_on_list", { who }));
      return false;
    }
    if (member.role === "agency_owner" && !callerCanManageAgencyOwners) {
      toast.info(t("staff.toasts.agency_owner"));
      return false;
    }
    if (viewMode !== "editor" || editingUserId !== member.id) handleOpenEditUser(member);
    const target = staffFocusTarget(req.key, MODULE_PERMISSIONS_CONFIG);
    setPermissionsSearch("");
    setEditorSubTab("roles_permissions");
    if (target) setSelectedModuleInPermissions(target);
    setTimeout(() => {
      document.getElementById(target ? `module-permission-${target}` : "staff-role-field")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 120);
    return true;
  };

  // A one-click grant changed this person's permissions on the server: reload so the editor doesn't save stale ones.
  const handleRequestResolved = (_req, { granted }) => {
    if (granted) loadData();
  };

  const setRecordingsAccess = (on) => {
    setUserForm((p) => ({
      ...p,
      permissions: { ...p.permissions, calling: { ...(p.permissions?.calling || {}), recordings: on } },
    }));
  };

  return (
    <TooltipProvider delayDuration={150}>
      <div className="flex flex-col gap-6">

        {/* =========================================================================
            SCREENSHOT 1: TABLE VIEW
           ========================================================================= */}
        {viewMode === "table" && (
          <div className="flex flex-col gap-4">
            <PageHeader
              title={t("staff.title")}
              description={t("staff.description")}
              actions={
                <>
                  <Button type="button" variant="outline" size="sm" onClick={handleOpenCreateInvite}>
                    <Link2 aria-hidden="true" className="w-4 h-4" /> {t("staff.actions.create_invite")}
                  </Button>
                  <Button type="button" size="sm" onClick={handleOpenNewUser}>
                    <Plus aria-hidden="true" className="w-4 h-4" /> {t("staff.actions.add_user")}
                  </Button>
                </>
              }
            >
              <PageTabs
                value={topTab}
                onChange={(k) => {
                  setTopTab(k);
                  if (k === "invites") loadInvites();
                }}
                items={[
                  { key: "staff", label: t("staff.tabs.staff"), count: staff.length },
                  { key: "invites", label: t("staff.tabs.invites"), count: invites.length > 0 ? invites.filter(i => i.status === "active").length : undefined },
                ]}
              />
            </PageHeader>

            {/* Pending "Request access" asks from this account's staff (renders nothing when there are none). */}
            <AccessRequestsPanel
              accountId={accountId}
              onOpenStaff={openStaffForRequest}
              staffReady={!loading}
              onResolved={handleRequestResolved}
            />

            {topTab === "staff" && (
              <Toolbar>
                <div className="relative flex-1 min-w-[220px] max-w-sm">
                  <Search aria-hidden="true" className="w-4 h-4 text-ink-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    aria-label={t("staff.search.label")}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t("staff.search.placeholder")}
                    className="w-full h-8 pl-9 pr-3 text-[13px] bg-surface-1 border border-line rounded-lg text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>
                <select
                  aria-label={t("staff.filter.label")}
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="h-8 px-2.5 text-[13px] text-ink-2 bg-surface-1 border border-line rounded-lg min-w-[150px] cursor-pointer transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  <option value="all">{t("staff.filter.all")}</option>
                  <option value="ACCOUNT-ADMIN">{t("staff.user_types.account_admin")}</option>
                  <option value="ACCOUNT-USER">{t("staff.user_types.account_user")}</option>
                  <option value="AGENCY-ADMIN">{t("staff.user_types.agency_admin")}</option>
                </select>
              </Toolbar>
            )}

            {/* Staff Data Table */}
            {topTab === "staff" ? (
            <div className="panel overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] text-ink-3">
                      <th className="h-10 px-4 font-medium">{t("staff.table.name")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.table.email")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.table.phone")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.table.user_type")}</th>
                      <th className="h-10 px-4 font-medium text-center w-28">{t("staff.table.action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {loading ? (
                      <tr>
                        <td colSpan={5} className="text-center py-16 text-ink-3">
                          <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto mb-2 text-ink-4" />
                          <p className="text-xs">{t("staff.loading")}</p>
                        </td>
                      </tr>
                    ) : filteredStaff.length === 0 ? (
                      <tr>
                        <td colSpan={5}>
                          <EmptyState
                            compact
                            icon={Users}
                            title={t("staff.empty.title")}
                            body={t("staff.empty.body")}
                          />
                        </td>
                      </tr>
                    ) : (
                      pagedStaff.map((member) => {
                        const name = member.full_name || member.display_name || `${member.first_name || ""} ${member.last_name || ""}`.trim() || member.email;
                        const role = member.role || "staff";
                        // In a sub-account, check if the member is the sub-account owner or admin
                        const isAccountOwnerOrAdmin =
                          role === "sub_account_admin" ||
                          role === "sub_account_owner" ||
                          role === "admin" ||
                          member.id === subAccountDoc?.owner_uid ||
                          (subAccountDoc?.owner_email && member.email && subAccountDoc.owner_email.toLowerCase() === member.email.toLowerCase()) ||
                          (subAccountDoc?.email && member.email && subAccountDoc.email.toLowerCase() === member.email.toLowerCase());
                        const userTypeBadge = isAccountOwnerOrAdmin ? "ACCOUNT-ADMIN" : "ACCOUNT-USER";
                        const isCurrent = member.id === currentAuthUser?.uid || member.email === currentAuthUser?.email;
                        const isDisabled = member.status === "disabled";
                        // Agency owners are managed from the agency Team page; the server refuses these edits.
                        const isLocked = member.role === "agency_owner" && !callerCanManageAgencyOwners;

                        return (
                          <tr key={member.id} className={cn("hover:bg-surface-2 transition-colors", isDisabled && "text-ink-3")}>
                            {/* Name Column with Avatar */}
                            <td className="py-2.5 px-4">
                              <div className="flex items-center gap-3">
                                {member.avatar_url || member.photo_url ? (
                                  <img
                                    src={member.avatar_url || member.photo_url}
                                    alt={name}
                                    className="w-7 h-7 rounded-full object-cover flex-shrink-0"
                                  />
                                ) : (
                                  <div className={cn("w-7 h-7 rounded-full flex items-center justify-center border border-line-2 bg-surface-3 text-ink-2 text-[11px] font-semibold flex-shrink-0")}>
                                    {getInitials(name)}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <span className="font-semibold text-ink truncate block">
                                    {name} {isCurrent && <span className="ml-1 text-[11px] text-ink-3 font-normal">{t("staff.row.you")}</span>}
                                  </span>
                                </div>
                              </div>
                            </td>

                            {/* Email Column with Monospace ID & Copy Button */}
                            <td className="py-2.5 px-4">
                              <div className="space-y-0.5">
                                <p className="text-ink font-medium">{member.email}</p>
                                {member.pending_signup ? <p className="text-[11px] text-amber-400">{t("staff.row.waiting")}</p> : <div className="flex items-center gap-1 text-[11px] text-ink-3 font-mono">
                                  <span>{member.id}</span>
                                  <button
                                    type="button"
                                    onClick={() => copyIdToClipboard(member.id)}
                                    title={t("staff.row.copy_id")}
                                    className="hover:text-ink-2 p-0.5 rounded cursor-pointer"
                                  >
                                    {copiedId === member.id ? (
                                      <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy aria-hidden="true" className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>}
                              </div>
                            </td>

                            {/* Phone Column */}
                            <td className="py-2.5 px-4 text-ink-2">
                              {member.phone || member.phone_number || "—"}
                            </td>

                            {/* User Type Column */}
                            <td className="py-2.5 px-4">
                              <StatusPill tone={userTypeBadge === "ACCOUNT-ADMIN" ? "blue" : "neutral"} dot={false}>
                                {userTypeBadge === "ACCOUNT-ADMIN" ? t("staff.user_types.account_admin") : t("staff.user_types.account_user")}
                              </StatusPill>
                              {isDisabled && <StatusPill tone="amber" className="ml-1.5">{t("staff.row.disabled")}</StatusPill>}
                            </td>

                            {/* Action Column (Edit, Delete, Disable) */}
                            <td className="py-2.5 px-4 text-center">
                              <div className="flex items-center justify-center gap-2">
                                <button aria-label={isLocked ? t("staff.row.agency_locked") : t("staff.row.edit")}
                                  type="button"
                                  disabled={isLocked}
                                  onClick={() => handleOpenEditUser(member)}
                                  title={isLocked ? t("staff.row.agency_locked") : t("staff.row.edit")}
                                  className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label={isCurrent ? t("staff.row.cannot_remove") : t("staff.row.delete", { name })}
                                  type="button"
                                  disabled={isCurrent || isLocked}
                                  onClick={() => setDeleteConfirmUser(member)}
                                  title={isCurrent ? t("staff.row.cannot_remove") : t("staff.row.delete", { name })}
                                  className={cn(
                                    "p-1.5 rounded-lg transition-colors cursor-pointer",
                                    isCurrent || isLocked
                                      ? "text-ink-3 cursor-not-allowed opacity-40"
                                      : "text-ink-3 hover:text-rose-400 hover:bg-surface-3"
                                  )}
                                >
                                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label={isCurrent ? t("staff.row.cannot_disable") : isDisabled ? t("staff.row.reactivate") : t("staff.row.disable")}
                                  type="button"
                                  disabled={isCurrent || isLocked}
                                  onClick={() => handleToggleUserStatus(member)}
                                  title={isCurrent ? t("staff.row.cannot_disable") : isDisabled ? t("staff.row.reactivate") : t("staff.row.disable")}
                                  className={cn(
                                    "p-1.5 rounded-lg transition-colors cursor-pointer",
                                    (isCurrent || isLocked) && "cursor-not-allowed opacity-40",
                                    isDisabled
                                      ? "text-emerald-400 hover:bg-emerald-500/10"
                                      : "text-ink-3 hover:text-amber-400 hover:bg-surface-3"
                                  )}
                                >
                                  <Ban aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Table Footer with Pagination */}
              <div className="px-4 py-2.5 border-t border-line flex items-center justify-between text-[12.5px] text-ink-3">
                <span>{t("staff.pagination.page", { page, pages: pageCount })}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="h-7 px-2.5 border border-line rounded-md text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
                  >
                    {t("common:actions.previous")}
                  </button>
                  <span aria-current="page" className="h-7 min-w-7 px-2 flex items-center justify-center rounded-md bg-surface-4 text-ink font-medium tabular-nums">
                    {page}
                  </span>
                  <button
                    type="button"
                    disabled={page >= pageCount}
                    onClick={() => setPage(p => p + 1)}
                    className="h-7 px-2.5 border border-line rounded-md text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
                  >
                    {t("common:actions.next")}
                  </button>
                </div>
              </div>
            </div>
            ) : (
            /* =========================================================================
                INVITATION LINKS VIEW
               ========================================================================= */
            <div className="panel overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] text-ink-3">
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.link")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.role")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.uses")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.expires")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.created_by")}</th>
                      <th className="h-10 px-4 font-medium">{t("staff.invites.table.status")}</th>
                      <th className="h-10 px-4 font-medium text-center w-28">{t("staff.table.action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {loadingInvites ? (
                      <tr>
                        <td colSpan={7} className="text-center py-16 text-ink-3">
                          <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto mb-2 text-ink-4" />
                          <p className="text-xs">{t("staff.invites.loading")}</p>
                        </td>
                      </tr>
                    ) : invites.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <EmptyState
                            compact
                            icon={Link2}
                            title={t("staff.invites.empty.title")}
                            body={t("staff.invites.empty.body")}
                            action={
                              <Button type="button" size="sm" onClick={handleOpenCreateInvite}>
                                <Plus aria-hidden="true" className="w-4 h-4" /> {t("staff.actions.create_invite")}
                              </Button>
                            }
                          />
                        </td>
                      </tr>
                    ) : (
                      invites.map((inv) => {
                        const url = `${window.location.origin}/join/${inv.token}`;
                        const isExpired = inv.expires_at && new Date() > new Date(inv.expires_at);
                        const isExhausted = inv.max_uses > 0 && inv.used_count >= inv.max_uses;
                        const isRevoked = inv.status === "revoked";
                        const isActive = !isRevoked && !isExpired && !isExhausted && inv.status === "active";

                        const statusBadge = isRevoked ? (
                          <StatusPill tone="red">{t("staff.invites.status.revoked")}</StatusPill>
                        ) : isExhausted ? (
                          <StatusPill tone="neutral">{t("staff.invites.status.max_uses")}</StatusPill>
                        ) : isExpired ? (
                          <StatusPill tone="amber">{t("staff.invites.status.expired")}</StatusPill>
                        ) : (
                          <StatusPill tone="green">{t("staff.invites.status.active")}</StatusPill>
                        );

                        return (
                          <tr key={inv.id} className="hover:bg-surface-2/70 transition-colors">
                            <td className="py-2.5 px-4">
                              <div className="space-y-0.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-ink text-[11px] font-medium max-w-[200px] truncate block">
                                    /join/{inv.token}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => copyInviteUrl(url, inv.id)}
                                    title={t("staff.invites.copy_full")}
                                    className="hover:text-blue-400 text-ink-3 p-1 rounded cursor-pointer"
                                  >
                                    {copiedLink === inv.id ? (
                                      <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-400" />
                                    ) : (
                                      <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                                {inv.label && <p className="text-[10px] text-ink-3">{inv.label}</p>}
                                {inv.restrict_email && (
                                  <p className="text-[10px] text-amber-400 font-mono">{t("staff.invites.restricted", { email: inv.restrict_email })}</p>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-4">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium bg-surface-3 text-ink-2 border border-line-2">
                                <ShieldCheck aria-hidden="true" className="w-3 h-3" />
                                {inv.role === "sub_account_admin" ? t("staff.invites.roles.admin") : inv.role === "viewer" ? t("staff.invites.roles.viewer") : t("staff.invites.roles.staff")}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-ink-2 font-medium">
                              {inv.used_count || 0} / {inv.max_uses > 0 ? inv.max_uses : "∞"}
                            </td>
                            <td className="py-2.5 px-4 text-ink-2">
                              {inv.expires_at ? (
                                <span className="flex items-center gap-1">
                                  <Clock aria-hidden="true" className="w-3 h-3 text-ink-3" />
                                  {formatDate(inv.expires_at, { year: "numeric", month: "numeric", day: "numeric" })}
                                </span>
                              ) : (
                                <span className="text-ink-3">{t("staff.invites.never")}</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-ink-2">
                              {inv.created_by_name || t("staff.invites.admin")}
                            </td>
                            <td className="py-2.5 px-4">
                              {statusBadge}
                            </td>
                            <td className="py-2.5 px-4 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                <button aria-label={t("staff.invites.copy")}
                                  type="button"
                                  onClick={() => copyInviteUrl(url, inv.id)}
                                  className="p-1.5 hover:bg-surface-3 text-ink-3 hover:text-ink rounded-lg transition-colors cursor-pointer"
                                  title={t("staff.invites.copy")}
                                >
                                  <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                {isActive && (
                                  <button aria-label={t("staff.invites.revoke")}
                                    type="button"
                                    onClick={() => handleRevokeInvite(inv.id)}
                                    className="p-1.5 hover:bg-rose-500/10 text-ink-3 hover:text-rose-400 rounded-lg transition-colors cursor-pointer"
                                    title={t("staff.invites.revoke")}
                                  >
                                    <Ban aria-hidden="true" className="w-3.5 h-3.5" />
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
          </div>
        )}

        {/* =========================================================================
            SCREENSHOTS 2, 3, 4: EDIT OR MANAGE TEAM MEMBER VIEW
           ========================================================================= */}
        {viewMode === "editor" && (
          <div className="space-y-4 animate-in fade-in duration-150">
            {/* Header: where you are + Save & Exit */}
            {(() => {
              const i = Math.max(0, EDITOR_STEPS.findIndex((st) => st.id === editorSubTab));
              const step = EDITOR_STEPS[i];
              return (
                <div className="flex flex-wrap items-end justify-between gap-3 border-b border-line pb-4">
                  <div className="min-w-0">
                    <button type="button" onClick={leaveEditor} className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-ink-3 hover:text-ink">
                      <ChevronLeft aria-hidden="true" className="h-4 w-4" /> {t("staff.editor.back")}
                    </button>
                    <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">
                      {editingUserId ? t("staff.editor.edit_title", { name: [userForm.first_name, userForm.last_name].filter(Boolean).join(" ") || t("staff.editor.team_member") }) : t("staff.editor.add_title")}
                    </h2>
                    <p className="mt-0.5 text-[13px] text-ink-3">
                      <span className="font-medium text-ink-2">{t("staff.editor.step", { n: i + 1, total: EDITOR_STEPS.length, label: stepLabel(step) })}</span> {stepHint(step)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {editorSubTab === "roles_permissions" && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setCopyPermModalOpen(true)}>
                        <Users aria-hidden="true" /> {t("staff.editor.copy_from")}
                      </Button>
                    )}
                    <Button type="button" variant="outline" size="sm" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser({ exit: true })}>
                      {t("staff.editor.save_exit")}
                    </Button>
                  </div>
                </div>
              );
            })()}

            {/* This person's pending access requests, so the admin can mark them done after switching it on. */}
            {editingUserId && (
              <AccessRequestsPanel
                accountId={accountId}
                requesterUid={editingUserId}
                compact
                onOpenStaff={openStaffForRequest}
                staffActionLabel={t("staff.editor.show_setting")}
              />
            )}

            {/* 2-Column Editor Layout (Vertical Menu + Content Card) */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start pt-1">

              {/* Left Sub-Tabs Menu (Sticky) */}
              <div className="md:col-span-3 space-y-1 bg-surface-1 border border-line rounded-xl p-2 shadow-2xs sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
                {EDITOR_STEPS.map((tab, stepIndex) => {
                  const isActive = editorSubTab === tab.id;
                  const isDone = savedSteps.has(tab.id);
                  return (
                    <div key={tab.id}>
                      <button
                        type="button"
                        onClick={() => setEditorSubTab(tab.id)}
                        className={cn(
                          "w-full text-left px-3 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer",
                          isActive
                            ? "bg-blue-500/10 text-blue-400 font-semibold"
                            : "text-ink-2 hover:bg-surface-2 hover:text-ink"
                        )}
                      >
                        <span className="flex items-center gap-2.5">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "grid h-5 w-5 shrink-0 place-items-center rounded-full border text-[10.5px] tabular-nums",
                              isActive ? "border-primary bg-primary text-white" : isDone ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" : "border-line-2 text-ink-3"
                            )}
                          >
                            {isDone && !isActive ? <Check className="h-3 w-3" /> : stepIndex + 1}
                          </span>
                          <span>{stepLabel(tab)}</span>
                          <span className="sr-only">{isActive ? t("staff.editor.current_step") : isDone ? t("staff.editor.saved") : ""}</span>
                        </span>
                        {tab.id === "roles_permissions" && isActive && (
                          <ChevronRight aria-hidden="true" className="w-3.5 h-3.5 text-blue-400" />
                        )}
                      </button>

                      {/* Expandable Module Sub-Items in Roles & Permissions (Screenshot 3) */}
                      {tab.id === "roles_permissions" && isActive && (
                        <div className="pl-4 py-1 space-y-0.5 border-l-2 border-blue-500/30 ml-2 mt-1">
                          {MODULE_PERMISSIONS_CONFIG.map(mod => {
                            const isModSelected = selectedModuleInPermissions === mod.id;
                            const isModEnabled = userForm.permissions[mod.id]?.enabled !== false;
                            return (
                              <button
                                key={mod.id}
                                type="button"
                                onClick={() => handleScrollToModule(mod.id)}
                                className={cn(
                                  "w-full text-left px-2 py-1.5 rounded-md text-[11px] transition-colors flex items-center gap-1.5 truncate cursor-pointer",
                                  isModSelected
                                    ? "bg-blue-500/10 text-blue-300 font-semibold"
                                    : "text-ink-3 hover:text-ink hover:bg-surface-2"
                                )}
                              >
                                <span className={cn("w-1.5 h-1.5 rounded-full flex-shrink-0", isModEnabled ? "bg-blue-600" : "bg-line-2")} />
                                <span className="truncate">{mod.name}</span>
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => handleScrollToModule("calling")}
                            className={cn(
                              "w-full text-left px-2 py-1.5 rounded-md text-[11px] transition-colors flex items-center gap-1.5 truncate cursor-pointer",
                              selectedModuleInPermissions === "calling"
                                ? "bg-blue-500/10 text-blue-300 font-semibold"
                                : "text-ink-3 hover:text-ink hover:bg-surface-2"
                            )}
                          >
                            <span className={cn("w-1.5 h-1.5 rounded-full flex-shrink-0", userForm.role === "sub_account_admin" || userForm.permissions?.calling?.recordings === true ? "bg-blue-600" : "bg-line-2")} />
                            <span className="truncate">{t("staff.roles.call_recordings")}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Right Content Panel */}
              <div className="md:col-span-9 bg-surface-1 border border-line rounded-xl p-6 shadow-2xs min-h-[500px] flex flex-col justify-between">

                {/* =========================================================================
                    SUB-TAB 1: USER INFO (Screenshot 2)
                   ========================================================================= */}
                {editorSubTab === "user_info" && (
                  <div className="space-y-6">
                    {/* Profile Image Section */}
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-6">
                      <div role="button" tabIndex={0} onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); } }}
                        onClick={() => fileInputRef.current?.click()}
                        className="w-24 h-24 rounded-full border-2 border-dashed border-line-2 hover:border-blue-500 bg-surface-2 flex items-center justify-center cursor-pointer relative overflow-hidden transition-colors flex-shrink-0 group"
                        title={t("staff.info.photo_upload")}
                      >
                        {userForm.avatar_url ? (
                          <img
                            src={userForm.avatar_url}
                            alt={t("staff.info.photo_alt")}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Users aria-hidden="true" className="w-10 h-10 text-ink-3 group-hover:text-blue-500 transition-colors" />
                        )}
                        <div className="absolute bottom-0 right-0 bg-surface-1 border border-line rounded-full p-1.5 shadow-2xs">
                          <Camera aria-hidden="true" className="w-3.5 h-3.5 text-ink-2" />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <h3 className="text-[13.5px] font-semibold text-ink">{t("staff.info.photo_title")}</h3>
                        <p className="text-xs text-ink-3" aria-live="polite">
                          {avatarUploading ? t("staff.info.uploading") : t("staff.info.photo_hint")}
                        </p>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          onChange={handleAvatarUpload}
                          className="hidden"
                        />
                      </div>
                    </div>

                    {/* First Name & Last Name */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label htmlFor="staff-first-name" className="text-xs font-semibold text-ink-2 block mb-1">
                          {t("staff.info.first_name")} <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="staff-first-name"
                          autoComplete="given-name"
                          type="text"
                          value={userForm.first_name}
                          onChange={(e) => setUserForm(p => ({ ...p, first_name: e.target.value }))}
                          placeholder={t("staff.info.first_name")}
                          required
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>

                      <div>
                        <label htmlFor="staff-last-name" className="text-xs font-semibold text-ink-2 block mb-1">
                          {t("staff.info.last_name")} <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="staff-last-name"
                          autoComplete="family-name"
                          type="text"
                          value={userForm.last_name}
                          onChange={(e) => setUserForm(p => ({ ...p, last_name: e.target.value }))}
                          placeholder={t("staff.info.last_name")}
                          required
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>
                    </div>

                    {/* Email, Phone, Extension */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label htmlFor="staff-email" className="text-xs font-semibold text-ink-2 block mb-1">
                          {t("staff.info.email")} <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="staff-email"
                          autoComplete="email" spellCheck={false}
                          type="email"
                          value={userForm.email}
                          onChange={(e) => setUserForm(p => ({ ...p, email: e.target.value }))}
                          placeholder="user@example.com"
                          required
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-ink-2 block mb-1">
                          {t("staff.info.phone")}
                        </label>
                        <PhoneInput
                          value={userForm.phone}
                          onChange={(e) => setUserForm(p => ({ ...p, phone: e.target.value }))}
                          placeholder={t("staff.info.phone")}
                          size="sm"
                          defaultCountry={country.code}
                        />
                      </div>

                      <div>
                        <label htmlFor="staff-extension" className="text-xs font-semibold text-ink-2 block mb-1">
                          {t("staff.info.extension")}
                        </label>
                        <input
                          id="staff-extension"
                          autoComplete="off"
                          type="text"
                          value={userForm.extension}
                          onChange={(e) => setUserForm(p => ({ ...p, extension: e.target.value }))}
                          placeholder={t("staff.info.extension")}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>
                    </div>

                    {/* Sign-in access */}
                    {editingUserId ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                        <p className="mr-auto text-[12.5px] text-ink-3">
                          {t("staff.info.reset_hint")}
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={handleForgotPassword}>
                          <Lock aria-hidden="true" /> {t("staff.info.send_reset")}
                        </Button>
                        <Button type="button" variant="outline" size="sm" disabled={resendingInvite} onClick={() => resendInvite(editingUserId, userForm.email)}>
                          {resendingInvite ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} {t("staff.actions.resend_invite")}
                        </Button>
                      </div>
                    ) : (
                      <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {t("staff.info.welcome", { email: userForm.email || t("staff.info.this_person") })}
                      </p>
                    )}

                    {/* Advanced Settings Collapsible */}
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedUserInfo(p => !p)}
                        className="text-xs font-semibold text-ink-2 hover:text-ink flex items-center gap-1 cursor-pointer"
                      >
                        <span>{t("staff.info.advanced")}</span>
                        <ChevronRight aria-hidden="true" className={cn("w-3.5 h-3.5 transition-transform", showAdvancedUserInfo && "rotate-90")} />
                      </button>

                      {showAdvancedUserInfo && (
                        <div className="mt-3 p-4 border border-line rounded-xl bg-surface-2/50 space-y-3 animate-in fade-in duration-150">
                          <div>
                            <label className="text-xs font-semibold text-ink-2 block mb-1">
                              {t("staff.info.signature")}
                            </label>
                            <textarea
                              rows={3}
                              value={userForm.signature}
                              onChange={(e) => setUserForm(p => ({ ...p, signature: e.target.value }))}
                              placeholder={t("staff.info.signature_placeholder")}
                              className="w-full border border-line rounded-lg p-2.5 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 2: ROLES & PERMISSIONS (Screenshot 3)
                   ========================================================================= */}
                {editorSubTab === "roles_permissions" && (
                  <div className="space-y-5">
                    <div>
                      <h3 className="text-[14px] font-semibold text-ink">{t("staff.roles.title")}</h3>
                    </div>

                    {/* User Role Dropdown (Admin vs User) */}
                    <div id="staff-role-field" className="scroll-mt-24">
                      <label htmlFor="staff-role-select" className="text-xs font-semibold text-ink-2 block mb-1">
                        {t("staff.roles.user_role")}
                      </label>
                      <select
                        id="staff-role-select"
                        value={userForm.role}
                        onChange={(e) => {
                          const r = e.target.value;
                          setUserForm(p => ({
                            ...p,
                            role: r,
                            user_type: r === "sub_account_admin" ? "ACCOUNT-ADMIN" : "ACCOUNT-USER"
                          }));
                        }}
                        className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                      >
                        <option value="staff">{t("staff.roles.user")}</option>
                        <option value="viewer">{t("staff.roles.viewer")}</option>
                        <option value="sub_account_admin">{t("staff.roles.admin")}</option>
                      </select>
                      <p className="mt-1.5 text-[12px] text-ink-3">
                        {userForm.role === "sub_account_admin"
                          ? t("staff.roles.admin_hint")
                          : userForm.role === "viewer"
                            ? t("staff.roles.viewer_hint")
                            : t("staff.roles.user_hint")}
                      </p>
                    </div>

                    {/* "Only assigned data" (Users.restrict_assigned_data): also enforced by firestore.rules for opportunities. */}
                    <div className="flex items-start justify-between gap-4 rounded-xl border border-line bg-surface-1 p-4">
                      <div className="min-w-0">
                        <label htmlFor="restrict-assigned-data" className="text-xs font-semibold text-ink block cursor-pointer">
                          {t("staff.roles.restrict_label")}
                        </label>
                        <p id="restrict-assigned-data-hint" className="mt-1 text-[12px] text-ink-3">
                          {userForm.role === "sub_account_admin"
                            ? t("staff.roles.restrict_admin_hint")
                            : t("staff.roles.restrict_hint")}
                        </p>
                      </div>
                      <Switch
                        id="restrict-assigned-data"
                        aria-describedby="restrict-assigned-data-hint"
                        checked={Boolean(userForm.restrict_assigned_data)}
                        onCheckedChange={(checked) => setUserForm(p => ({ ...p, restrict_assigned_data: checked }))}
                      />
                    </div>

                    {/* "Access Call Recordings" (permissions.calling.recordings): not a module above, so it gets its own switch. */}
                    <div
                      id="module-permission-calling"
                      className={cn(
                        "flex items-start justify-between gap-4 rounded-xl border p-4 transition scroll-mt-24",
                        selectedModuleInPermissions === "calling"
                          ? "border-blue-500 ring-2 ring-blue-500/20 bg-blue-500/5"
                          : "border-line bg-surface-1"
                      )}
                    >
                      <div className="min-w-0">
                        <label htmlFor="perm-call-recordings" className="text-xs font-semibold text-ink flex items-center gap-1.5 cursor-pointer">
                          <Mic aria-hidden="true" className="w-4 h-4 text-blue-400" /> {t("staff.roles.recordings_label")}
                        </label>
                        <p id="perm-call-recordings-hint" className="mt-1 text-[12px] text-ink-3">
                          {userForm.role === "sub_account_admin"
                            ? t("staff.roles.recordings_admin")
                            : userForm.role === "viewer"
                              ? t("staff.roles.recordings_viewer")
                              : t("staff.roles.recordings_user")}
                        </p>
                      </div>
                      <Switch
                        id="perm-call-recordings"
                        aria-describedby="perm-call-recordings-hint"
                        disabled={userForm.role !== "staff"}
                        checked={userForm.role === "sub_account_admin" || (userForm.role === "staff" && userForm.permissions?.calling?.recordings === true)}
                        onCheckedChange={setRecordingsAccess}
                      />
                    </div>

                    {userForm.role === "staff" && (
                      <div>
                        <p className="text-xs font-semibold text-ink-2 mb-1.5">{t("staff.presets.title")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            { id: "standard", label: t("staff.presets.standard") },
                            { id: "support", label: t("staff.presets.support") },
                            { id: "readonly", label: t("staff.presets.readonly") },
                            { id: "full", label: t("staff.presets.everything") },
                          ].map((preset) => (
                            <Button
                              key={preset.id}
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => {
                                // Presets cover the modules; the Call Recordings switch above is kept as it is.
                                setUserForm(p => ({
                                  ...p,
                                  permissions: { ...buildPresetPermissions(preset.id), ...(p.permissions?.calling ? { calling: p.permissions.calling } : {}) },
                                }));
                                toast.success(t("staff.presets.applied", { preset: preset.label }));
                              }}
                            >
                              {preset.label}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Search Permissions */}
                    <div className="relative max-w-sm pt-2">
                      <Search aria-hidden="true" className="w-4 h-4 text-ink-3 absolute left-3 top-5 pointer-events-none" />
                      <input
                        type="text"
                        value={permissionsSearch}
                        onChange={(e) => setPermissionsSearch(e.target.value)}
                        placeholder={t("staff.roles.search")}
                        className="w-full h-9 pl-9 pr-3 text-xs bg-surface-1 border border-line rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-blue-600 text-ink placeholder:text-ink-4"
                      />
                    </div>

                    {/* Quick Jump Bar for Modules */}
                    <div className="pt-2 border-t border-line">
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-line scrollbar-none">
                        <span className="text-[11px] font-semibold text-ink-3 whitespace-nowrap mr-1 flex-shrink-0">{t("staff.roles.jump")}</span>
                        {MODULE_PERMISSIONS_CONFIG.map(mod => (
                          <button
                            key={mod.id}
                            type="button"
                            onClick={() => handleScrollToModule(mod.id)}
                            className={cn(
                              "px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer border flex-shrink-0",
                              selectedModuleInPermissions === mod.id
                                ? "bg-primary text-white border-primary shadow-2xs font-semibold"
                                : "bg-surface-2 text-ink-2 border-line hover:bg-surface-3 hover:text-ink"
                            )}
                          >
                            {mod.name}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => handleScrollToModule("calling")}
                          className={cn(
                            "px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer border flex-shrink-0",
                            selectedModuleInPermissions === "calling"
                              ? "bg-primary text-white border-primary shadow-2xs font-semibold"
                              : "bg-surface-2 text-ink-2 border-line hover:bg-surface-3 hover:text-ink"
                          )}
                        >
                          {t("staff.roles.call_recordings")}
                        </button>
                      </div>
                    </div>

                    {/* Active Selected Module Granular Checkboxes */}
                    <div className="space-y-4 pt-1">
                      {filteredModules.map(mod => {
                        const isCurrentActive = selectedModuleInPermissions === mod.id;
                        const modState = userForm.permissions[mod.id] || { enabled: true };
                        const isMasterEnabled = modState.enabled !== false;

                        return (
                          <div
                            key={mod.id}
                            id={`module-permission-${mod.id}`}
                            className={cn(
                              "border rounded-xl p-4 transition scroll-mt-24",
                              isCurrentActive
                                ? "border-blue-500 ring-2 ring-blue-500/20 bg-blue-500/5 shadow-xs"
                                : "border-line bg-surface-1 hover:border-line-2"
                            )}
                          >
                            {/* Module Header with Master Toggle */}
                            <div className="flex items-center justify-between pb-3 border-b border-line">
                              <div className="flex items-center gap-3">
                                <Switch
                                  checked={isMasterEnabled}
                                  onCheckedChange={(checked) => handleToggleModuleMaster(mod.id, checked)}
                                />
                                <span className="text-xs font-semibold text-ink flex items-center gap-1.5">
                                  <mod.icon className="w-4 h-4 text-blue-400" />
                                  <span>{mod.name}</span>
                                </span>
                              </div>

                              <span className={cn("text-[10px] font-semibold px-2 py-0.5 rounded uppercase", isMasterEnabled ? "bg-emerald-500/15 text-emerald-300" : "bg-surface-3 text-ink-3")}>
                                {isMasterEnabled ? t("staff.roles.enabled") : t("staff.roles.disabled")}
                              </span>
                            </div>

                            {/* Granular Sub-Checkboxes */}
                            {isMasterEnabled && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-3 pl-2">
                                {mod.subPermissions.map(sub => {
                                  const isChecked = modState[sub.id] !== false;
                                  return (
                                    <label key={sub.id} className="flex items-center gap-2 cursor-pointer select-none">
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={(e) => handleToggleSubPermission(mod.id, sub.id, e.target.checked)}
                                        className="w-4 h-4 rounded text-blue-400 border-line-2 focus-visible:ring-blue-500 cursor-pointer"
                                      />
                                      <span className="text-xs text-ink-2">{sub.label}</span>
                                    </label>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 3: CALL & VOICEMAIL SETTINGS (Screenshot 4)
                   ========================================================================= */}
                {editorSubTab === "call_settings" && (
                  <div className="space-y-6">
                    <h3 className="text-[14px] font-semibold text-ink">{t("staff.call.title")}</h3>

                    {/* Inbound Number */}
                    <div>
                      <label className="text-xs font-semibold text-ink-2 block mb-1">
                        {t("staff.call.inbound")}
                      </label>
                      <select
                        value={userForm.call_settings?.inbound_number || ""}
                        onChange={(e) => setUserForm(p => ({
                          ...p,
                          call_settings: { ...p.call_settings, inbound_number: e.target.value }
                        }))}
                        className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                      >
                        <option value="">{t("staff.call.select_number")}</option>
                        {twilioNumbers.map(n => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                      <p className="text-[11px] text-ink-3 mt-1 leading-relaxed">
                        {t("staff.call.inbound_hint")}
                      </p>
                    </div>

                    {/* Forward Calls to (Checkboxes) */}
                    <div className="space-y-2">
                      <span className="text-xs font-semibold text-ink-2 block">{t("staff.call.forward")}</span>
                      <div className="flex flex-wrap items-center gap-6">
                        {[
                          { id: "web_app", label: t("staff.call.web_app"), hint: t("staff.call.web_app_hint") },
                          { id: "my_phone", label: t("staff.call.my_phone"), hint: t("staff.call.my_phone_hint") },
                        ].map(target => {
                          const currentFwd = userForm.call_settings?.forward_calls_to?.length ? userForm.call_settings.forward_calls_to : ["web_app"];
                          const isChecked = currentFwd.includes(target.id);
                          return (
                            <label key={target.id} className="flex items-center gap-2 cursor-pointer select-none" title={target.hint}>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const updated = e.target.checked
                                    ? [...currentFwd.filter((x) => x === "web_app" || x === "my_phone"), target.id]
                                    : currentFwd.filter(x => x !== target.id);
                                  setUserForm(p => ({
                                    ...p,
                                    call_settings: { ...p.call_settings, forward_calls_to: Array.from(new Set(updated)) }
                                  }));
                                }}
                                className="w-4 h-4 rounded text-blue-400 border-line-2 focus-visible:ring-blue-500 cursor-pointer"
                              />
                              <span className="text-xs text-ink-2">{target.label}</span>
                            </label>
                          );
                        })}
                      </div>
                      <p className="text-[11px] text-ink-3 leading-relaxed">
                        {t("staff.call.both")} {(userForm.call_settings?.forward_calls_to || []).includes("my_phone") && !userForm.phone
                          ? t("staff.call.no_phone")
                          : t("staff.call.voicemail")}
                      </p>
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 4: USER AVAILABILITY
                   ========================================================================= */}
                {editorSubTab === "availability" && (
                  <div className="space-y-5">
                    <h3 className="text-[14px] font-semibold text-ink">{t("staff.availability.title")}</h3>
                    <p className="text-xs text-ink-3">
                      <Trans
                        t={t}
                        i18nKey="staff.availability.intro"
                        components={{ link: <a href={`/account/${accountId}/settings-account?tab=calendars`} className="font-medium text-blue-400 hover:underline" /> }}
                      />
                    </p>
                    {userForm.availability?.split ? (
                      <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        {t("staff.availability.split")}
                      </p>
                    ) : (
                    <>
                    {/* Days Selection */}
                    <div className="space-y-2">
                      <span className="text-xs font-semibold text-ink-2 block">{t("staff.availability.days")}</span>
                      <div className="flex flex-wrap gap-2">
                        {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(day => {
                          const isChecked = (userForm.availability?.days || []).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              aria-pressed={isChecked}
                              onClick={() => {
                                const current = userForm.availability?.days || [];
                                setAvail({ days: isChecked ? current.filter(d => d !== day) : [...current, day] });
                              }}
                              className={cn(
                                "px-3 py-1.5 rounded-lg text-xs font-semibold border transition cursor-pointer",
                                isChecked
                                  ? "bg-primary text-white border-primary shadow-2xs"
                                  : "bg-surface-1 text-ink-2 border-line hover:border-line-2"
                              )}
                            >
                              {t(`staff.availability.short_days.${day.toLowerCase()}`)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Hours + time zone */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 max-w-xl">
                      <div>
                        <label htmlFor="avail-from" className="text-xs font-semibold text-ink-2 block mb-1">{t("staff.availability.from")}</label>
                        <input
                          id="avail-from"
                          type="time"
                          value={userForm.availability?.start_time || "09:00"}
                          onChange={(e) => setAvail({ start_time: e.target.value })}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label htmlFor="avail-to" className="text-xs font-semibold text-ink-2 block mb-1">{t("staff.availability.to")}</label>
                        <input
                          id="avail-to"
                          type="time"
                          value={userForm.availability?.end_time || "17:00"}
                          onChange={(e) => setAvail({ end_time: e.target.value })}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label htmlFor="avail-tz" className="text-xs font-semibold text-ink-2 block mb-1">{t("staff.availability.time_zone")}</label>
                        <select
                          id="avail-tz"
                          value={userForm.availability?.timezone || BROWSER_TZ}
                          onChange={(e) => setAvail({ timezone: e.target.value })}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                        >
                          {TIME_ZONES.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>)}
                        </select>
                      </div>
                    </div>
                    </>
                    )}
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 5: CALENDAR CONFIGURATION
                   ========================================================================= */}
                {editorSubTab === "calendar" && (
                  <div className="space-y-5">
                    <h3 className="text-[14px] font-semibold text-ink">{t("staff.calendar.title")}</h3>
                    <p className="text-xs text-ink-3">
                      {t("staff.calendar.body")}
                    </p>

                    <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        <Trans
                          t={t}
                          i18nKey="staff.calendar.how"
                          components={{ link: <a href={`/account/${accountId}/settings-account?tab=calendars`} className="font-medium text-blue-400 hover:underline" /> }}
                        />
                      </span>
                    </p>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 6: NOTIFICATION SETTINGS
                   ========================================================================= */}
                {editorSubTab === "notifications" && (
                  <div className="space-y-5">
                    <h3 className="text-[14px] font-semibold text-ink">{t("staff.notifications.title")}</h3>
                    <p className="text-xs text-ink-3">
                      {t("staff.notifications.body")}
                    </p>

                    <div className="space-y-3">
                      {[
                        { key: "in_app", label: t("staff.notifications.items.in_app") },
                        { key: "email", label: t("staff.notifications.items.email") },
                        { key: "new_lead", label: t("staff.notifications.items.new_lead") },
                        { key: "new_deal", label: t("staff.notifications.items.new_deal") },
                        { key: "appointment_booked", label: t("staff.notifications.items.appointment_booked") },
                        { key: "email_tasks", label: t("staff.notifications.items.email_tasks") },
                        { key: "email_payments", label: t("staff.notifications.items.email_payments") },
                        { key: "email_messages", label: t("staff.notifications.items.email_messages"), defaultOff: true },
                        { key: "email_forms", label: t("staff.notifications.items.email_forms"), defaultOff: true },
                        { key: "email_other", label: t("staff.notifications.items.email_everything") },
                        { key: "sms", label: t("staff.notifications.items.sms"), defaultOff: true },
                      ].map(item => (
                        <div key={item.key} className="flex items-center justify-between py-2 border-b border-line">
                          <span className="text-xs font-medium text-ink-2">{item.label}</span>
                          <Switch
                            checked={item.defaultOff ? userForm.notifications?.[item.key] === true : userForm.notifications?.[item.key] !== false}
                            onCheckedChange={(val) => setUserForm(p => ({
                              ...p,
                              notifications: { ...p.notifications, [item.key]: val }
                            }))}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Step footer: Back / Save & Exit / Save & Next */}
                {(() => {
                  const i = Math.max(0, EDITOR_STEPS.findIndex((st) => st.id === editorSubTab));
                  const prev = EDITOR_STEPS[i - 1];
                  const next = EDITOR_STEPS[i + 1];
                  return (
                    <div className="mt-6 border-t border-line pt-5">
                      <div className="flex flex-wrap items-center gap-2">
                        {prev ? (
                          <Button type="button" variant="ghost" onClick={() => setEditorSubTab(prev.id)}>
                            <ChevronLeft aria-hidden="true" /> {t("common:actions.back")}
                          </Button>
                        ) : (
                          <Button type="button" variant="ghost" onClick={leaveEditor}>{t("common:actions.cancel")}</Button>
                        )}
                        <span className="mr-auto" />
                        {next && (
                          <Button type="button" variant="outline" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser({ exit: true })}>
                            {t("staff.editor.save_exit")}
                          </Button>
                        )}
                        <Button type="button" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser(next ? { advance: true } : { exit: true })}>
                          {savingUser && <Loader2 aria-hidden="true" className="animate-spin" />}
                          {next ? <>{t("staff.editor.save_next", { step: stepLabel(next) })} <ChevronRight aria-hidden="true" /></> : t("staff.editor.save_finish")}
                        </Button>
                      </div>
                      {!editingUserId && i === 0 && (
                        <p className="mt-2 text-right text-[12px] text-ink-3">
                          {t("staff.editor.first_step_note")}
                        </p>
                      )}
                    </div>
                  );
                })()}

              </div>

            </div>
          </div>
        )}

        {/* =========================================================================
            COPY PERMISSIONS MODAL (Screenshot 3 top-right action)
           ========================================================================= */}
        <Dialog open={copyPermModalOpen} onOpenChange={setCopyPermModalOpen}>
          <DialogContent className="max-w-md rounded-xl p-6 bg-surface-1 border-line">
            <DialogHeader>
              <DialogTitle className="text-[13.5px] font-semibold text-ink flex items-center gap-2">
                <Users aria-hidden="true" className="w-4 h-4 text-blue-400" />
                {t("staff.copy.title")}
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-3">
                {t("staff.copy.description")}
              </DialogDescription>
            </DialogHeader>

            <div className="py-3 space-y-2">
              <label className="text-xs font-semibold text-ink-2 block">
                {t("staff.copy.select")}
              </label>
              <select
                value={copySourceUserId}
                onChange={(e) => setCopySourceUserId(e.target.value)}
                className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 outline-none bg-surface-1 text-ink"
              >
                <option value="">{t("staff.copy.choose")}</option>
                {staff
                  .filter(m => m.id !== editingUserId)
                  .map(m => (
                    <option key={m.id} value={m.id}>
                      {m.full_name || m.display_name || m.email} ({m.role || "staff"})
                    </option>
                  ))}
              </select>
            </div>

            <DialogFooter className="gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCopyPermModalOpen(false)}
                className="px-3.5 py-1.5 border border-line text-ink-2 rounded-lg text-xs font-semibold hover:bg-surface-2 cursor-pointer"
              >
                {t("common:actions.cancel")}
              </button>
              <button
                type="button"
                onClick={handleCopyPermissions}
                disabled={!copySourceUserId}
                className="px-4 py-1.5 bg-primary hover:bg-[#3b76f6] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs disabled:opacity-50"
              >
                {t("staff.copy.confirm")}
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* =========================================================================
            DELETE USER CONFIRMATION MODAL
           ========================================================================= */}
        <Dialog open={Boolean(deleteConfirmUser)} onOpenChange={(open) => { if (!open) closeDeleteDialog(); }}>
          <DialogContent className="max-w-sm rounded-xl p-6 bg-surface-1 border-line">
            <DialogHeader>
              <DialogTitle className="text-[13.5px] font-semibold text-ink flex items-center gap-2 text-rose-400">
                <Trash2 aria-hidden="true" className="w-4 h-4" />
                {t("staff.remove.title")}
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-2 pt-1 leading-relaxed">
                <Trans
                  t={t}
                  i18nKey="staff.remove.body"
                  values={{ name: deleteConfirmUser?.full_name || deleteConfirmUser?.display_name || deleteConfirmUser?.email }}
                  components={{ b: <strong className="text-ink font-semibold" /> }}
                />
              </DialogDescription>
            </DialogHeader>
            {deleteConfirmUser && loginDeletable(deleteConfirmUser) && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-2">
                <input
                  type="checkbox"
                  checked={deleteLoginToo}
                  onChange={(e) => { setDeleteLoginToo(e.target.checked); setDeleteLoginTyped(""); }}
                  className="mt-0.5 h-3.5 w-3.5 accent-[#2563eb]"
                />
                <span>
                  {t("staff.remove.delete_login")}
                </span>
              </label>
            )}
            {deletingLogin && (
              <div>
                <label htmlFor="delete-login-confirm" className="mb-1.5 block text-xs font-medium text-ink-3">
                  <Trans
                    t={t}
                    i18nKey="staff.remove.type_to_confirm"
                    values={{ word: deleteLoginWord }}
                    components={{ code: <span className="font-mono text-ink" /> }}
                  />
                </label>
                <input
                  id="delete-login-confirm"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  value={deleteLoginTyped}
                  onChange={(e) => setDeleteLoginTyped(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && !deleteLoginLocked && !deletingUser) handleConfirmDelete(); }}
                  className="w-full rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-xs text-ink outline-none focus:border-primary"
                  autoFocus
                />
              </div>
            )}

            <DialogFooter className="gap-2 pt-3">
              <button
                type="button"
                onClick={closeDeleteDialog}
                className="px-3.5 py-1.5 border border-line text-ink-2 rounded-lg text-xs font-semibold hover:bg-surface-2 cursor-pointer"
              >
                {t("common:actions.cancel")}
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deletingUser || deleteLoginLocked}
                className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
              >
                {deletingUser && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                <span>{deleteLoginToo ? t("staff.remove.confirm_login") : t("staff.remove.confirm")}</span>
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* =========================================================================
            CREATE INVITATION LINK DIALOG (GoHighLevel Style)
           ========================================================================= */}
        <Dialog open={createInviteOpen} onOpenChange={setCreateInviteOpen}>
          <DialogContent className="max-w-xl rounded-xl p-6 bg-surface-1 border-line max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle className="text-[14px] font-semibold text-ink flex items-center gap-2">
                <Link2 aria-hidden="true" className="w-5 h-5 text-blue-400" />
                {t("staff.create.title")}
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-3 pt-0.5">
                {t("staff.create.description")}
              </DialogDescription>
            </DialogHeader>

            {generatedInviteResult ? (
              <div className="space-y-4 py-2">
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-300 font-semibold text-xs">
                    <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-emerald-400" />
                    <span>{t("staff.create.ready")}</span>
                  </div>
                  <div className="bg-surface-1 border border-emerald-500/30 rounded-lg p-2.5 flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-ink break-all select-all">
                      {generatedInviteResult.inviteUrl}
                    </span>
                    <button
                      type="button"
                      onClick={() => copyInviteUrl(generatedInviteResult.inviteUrl, "generated")}
                      className="px-3 py-1.5 bg-primary hover:bg-[#3b76f6] text-white font-semibold text-xs rounded-lg transition-colors shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {copiedLink === "generated" ? (
                        <>
                          <Check aria-hidden="true" className="w-3.5 h-3.5" />
                          <span>{t("staff.create.copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                          <span>{t("staff.create.copy")}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-emerald-300">
                    {t("staff.create.share", { role: generatedInviteResult.role })}
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4 py-2">
                {/* Role Pre-decision */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-ink-2 block">{t("staff.create.role")}</label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: "staff", label: t("staff.create.roles.staff"), desc: t("staff.create.roles.staff_desc") },
                      { id: "sub_account_admin", label: t("staff.create.roles.admin"), desc: t("staff.create.roles.admin_desc") },
                      { id: "viewer", label: t("staff.create.roles.viewer"), desc: t("staff.create.roles.viewer_desc") },
                    ].map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setNewInviteForm(p => ({ ...p, role: r.id }))}
                        className={cn(
                          "p-3 rounded-xl border text-left transition cursor-pointer",
                          newInviteForm.role === r.id
                            ? "border-blue-600 bg-blue-500/5 ring-1 ring-blue-600"
                            : "border-line hover:border-line-2 bg-surface-1"
                        )}
                      >
                        <div className="font-semibold text-xs text-ink">{r.label}</div>
                        <div className="text-[10px] text-ink-3 mt-0.5">{r.desc}</div>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Permissions presets if role is staff */}
                {newInviteForm.role === "staff" && (
                  <div className="space-y-2 pt-1 border-t border-line">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-semibold text-ink-2">{t("staff.create.preset")}</label>
                      <span className="text-[10px] text-ink-3">{t("staff.create.quick")}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { id: "full", label: t("staff.presets.full_operations") },
                        { id: "standard", label: t("staff.presets.standard") },
                        { id: "support", label: t("staff.presets.support") },
                        { id: "readonly", label: t("staff.presets.readonly") },
                      ].map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => handleApplyInvitePreset(preset.id)}
                          className="px-2.5 py-1 text-[11px] font-medium bg-surface-3 hover:bg-surface-4 text-ink-2 rounded-lg cursor-pointer transition-colors"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    {/* Granular module toggles summary */}
                    <div className="bg-surface-2 border border-line rounded-xl p-3 max-h-44 overflow-y-auto space-y-2">
                      <span className="text-[10px] font-semibold uppercase text-ink-3 tracking-wider block">{t("staff.create.modules")}</span>
                      <div className="grid grid-cols-2 gap-2">
                        {MODULE_PERMISSIONS_CONFIG.map((m) => {
                          const isChecked = newInviteForm.permissions[m.id]?.enabled !== false;
                          return (
                            <label key={m.id} className="flex items-center gap-2 text-xs text-ink-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const val = e.target.checked;
                                  setNewInviteForm(p => ({
                                    ...p,
                                    permissions: {
                                      ...p.permissions,
                                      [m.id]: { ...(p.permissions[m.id] || {}), enabled: val }
                                    }
                                  }));
                                }}
                                className="rounded text-blue-400 focus-visible:ring-blue-500"
                              />
                              <span className="truncate">{m.name}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* Expiration & Max Uses */}
                <div className="grid grid-cols-2 gap-3 pt-1 border-t border-line">
                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">{t("staff.create.expiration")}</label>
                    <select
                      value={newInviteForm.expiresInDays}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, expiresInDays: Number(e.target.value) }))}
                      className="w-full h-9 border border-line rounded-lg px-2.5 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                    >
                      <option value={1}>{t("staff.create.expire_24h")}</option>
                      <option value={7}>{t("staff.create.expire_7d")}</option>
                      <option value={30}>{t("staff.create.expire_30d")}</option>
                      <option value={0}>{t("staff.create.expire_never")}</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">{t("staff.create.limit")}</label>
                    <select
                      value={newInviteForm.maxUses}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, maxUses: Number(e.target.value) }))}
                      className="w-full h-9 border border-line rounded-lg px-2.5 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                    >
                      <option value={1}>{t("staff.create.uses_single")}</option>
                      <option value={5}>{t("staff.create.uses_five")}</option>
                      <option value={10}>{t("staff.create.uses_ten")}</option>
                      <option value={0}>{t("staff.create.uses_unlimited")}</option>
                    </select>
                  </div>
                </div>

                {/* Optional Email Restriction & Label */}
                <div className="grid grid-cols-2 gap-3 pt-1 border-t border-line">
                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">
                      {t("staff.create.restrict")} <span className="font-normal text-ink-3">{t("staff.create.optional")}</span>
                    </label>
                    <input spellCheck={false}
                      type="email"
                      value={newInviteForm.restrictEmail}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, restrictEmail: e.target.value }))}
                      placeholder={t("staff.create.restrict_placeholder")}
                      className="w-full h-9 border border-line rounded-lg px-3 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600 placeholder:text-ink-4"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">
                      {t("staff.create.label")} <span className="font-normal text-ink-3">{t("staff.create.optional")}</span>
                    </label>
                    <input
                      type="text"
                      value={newInviteForm.label}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, label: e.target.value }))}
                      placeholder={t("staff.create.label_placeholder")}
                      className="w-full h-9 border border-line rounded-lg px-3 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600 placeholder:text-ink-4"
                    />
                  </div>
                </div>
              </div>
            )}

            <DialogFooter className="gap-2 pt-3 border-t border-line">
              <button
                type="button"
                onClick={() => {
                  setCreateInviteOpen(false);
                  setGeneratedInviteResult(null);
                }}
                className="px-3.5 py-1.5 border border-line text-ink-2 rounded-lg text-xs font-semibold hover:bg-surface-2 cursor-pointer"
              >
                {t("common:actions.close")}
              </button>
              {!generatedInviteResult && (
                <button
                  type="button"
                  onClick={handleCreateInviteSubmit}
                  disabled={creatingInvite}
                  className="px-4 py-1.5 bg-primary hover:bg-[#3b76f6] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  {creatingInvite && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t("staff.create.generate")}</span>
                </button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </div>
    </TooltipProvider>
  );
}
