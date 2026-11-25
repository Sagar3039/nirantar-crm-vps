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
import { httpsCallable } from "@/lib/callable";
import { sendPasswordResetEmail } from "firebase/auth";
import PhoneInput from "@/components/ui/phone-input";
import { functions, auth, db } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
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
  { id: "user_info", label: "User Info", hint: "Name, email and phone. Saving creates the account and emails the invite." },
  { id: "roles_permissions", label: "Roles & Permissions", hint: "Choose what this person can see and do." },
  { id: "call_settings", label: "Call & Voicemail", hint: "How calls reach them." },
  { id: "availability", label: "Availability", hint: "The hours people can book them." },
  { id: "calendar", label: "Calendar", hint: "Calendars they take bookings on." },
  { id: "notifications", label: "Notifications", hint: "Which alerts they receive." },
];

/**
 * Can an admin of this sub-account delete this person's login (not just remove them)? Only someone who works in no
 * other sub-account and is not an agency owner or this account's owner (the server checks the same).
 */
const loginDeletableIn = (accountId) => (m) => Boolean(m) && !m.isAgencyOwner && !m.isSubAccountOwner
  && Array.isArray(m.assigned_subaccounts) && m.assigned_subaccounts.every((id) => id === accountId);

export default function SubAccountStaffManager({ accountId }) {
  const { user: currentAuthUser } = useAuth();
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
    import("firebase/firestore").then(({ doc, getDoc }) => {
      getDoc(doc(db, "SubAccount", accountId))
        .then((snap) => {
          if (snap.exists()) setSubAccountDoc({ id: snap.id, ...snap.data() });
        })
        .catch(() => {});
    });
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
      const res = await httpsCallable(functions, "listSubAccountInvites")({ accountId });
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
      const res = await httpsCallable(functions, "createSubAccountInvite")({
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
        toast.success("Invitation link generated successfully!");
        loadInvites();
      } else {
        throw new Error(res.data?.message || "Failed to create invite");
      }
    } catch (err) {
      console.error("Create invite error:", err);
      toast.error(err?.message || "Failed to create invitation link");
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleRevokeInvite = async (inviteId) => {
    if (!accountId || !inviteId) return;
    try {
      await httpsCallable(functions, "revokeSubAccountInvite")({ accountId, inviteId });
      toast.success("Invitation link revoked");
      setInvites(prev => prev.map(inv => inv.id === inviteId ? { ...inv, status: "revoked" } : inv));
    } catch (err) {
      console.error("Revoke error:", err);
      toast.error(err?.message || "Failed to revoke invitation link");
    }
  };

  const copyInviteUrl = (url, id) => {
    navigator.clipboard.writeText(url);
    setCopiedLink(id);
    toast.success("Invitation link copied to clipboard!");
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
        const res = await httpsCallable(functions, "listSubAccountStaff")({ accountId });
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
      toast.error("Failed to load staff list");
    } finally {
      setLoading(false);
    }
  }, [accountId, currentAuthUser]);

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
      toast.error("Pick a JPG, PNG or WebP image.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error("That image is over 10 MB. Pick a smaller one.");
      return;
    }
    setAvatarUploading(true);
    try {
      const blob = await resizeImageToBlob(file);
      const { url } = await uploadFile(`accounts/${accountId}/staff/${Date.now()}.jpg`, blob, { contentType: "image/jpeg" });
      setUserForm(p => ({ ...p, avatar_url: url }));
    } catch (err) {
      toast.error(cleanError(err, "Could not upload that image."));
    } finally {
      setAvatarUploading(false);
    }
  };

  // Password reset trigger
  const handleForgotPassword = async () => {
    if (!userForm.email) {
      toast.error("User does not have an email address");
      return;
    }
    try {
      // Branded reset email from this agency (System Emails); Firebase's own email if that can't be sent.
      let sent = false;
      try { sent = (await httpsCallable(functions, "requestPasswordReset")({ email: userForm.email })).data?.sent === true; } catch { /* fall back below */ }
      if (!sent) await sendPasswordResetEmail(auth, userForm.email);
      toast.success(`Password reset email sent to ${userForm.email}`);
    } catch (err) {
      toast.error(`Could not send the reset email: ${cleanError(err, "try again in a moment")}.`);
    }
  };

  // Resend the welcome email with a fresh one-time set-password link
  const resendInvite = async (uid, label) => {
    if (!uid) return;
    setResendingInvite(true);
    try {
      const res = await httpsCallable(functions, "resendStaffInvite")({ accountId, uid });
      toast.success(`Invite sent to ${res.data?.email || label || "the team member"}.`);
    } catch (err) {
      toast.error(cleanError(err, "Could not resend the invite."));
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
      toast.error("Please select a team member to copy from");
      return;
    }
    const srcUser = staff.find(s => s.id === copySourceUserId);
    if (!srcUser || !srcUser.permissions) {
      toast.error("Selected member has no configured permissions to copy");
      return;
    }

    setUserForm(prev => ({
      ...prev,
      permissions: JSON.parse(JSON.stringify(srcUser.permissions))
    }));

    setCopyPermModalOpen(false);
    toast.success(`Copied permissions from ${srcUser.first_name || srcUser.display_name || srcUser.email}`);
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
      toast.error("Add a first name to continue.");
      setEditorSubTab("user_info");
      return false;
    }
    if (!lastName) {
      toast.error("Add a last name to continue.");
      setEditorSubTab("user_info");
      return false;
    }
    if (!email) {
      toast.error("Add an email address to continue.");
      setEditorSubTab("user_info");
      return false;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("That email address doesn't look right.");
      setEditorSubTab("user_info");
      return false;
    }
    if (rawPhone && !/^\+[1-9]\d{6,14}$/.test(cleanPhone)) {
      toast.error("Enter a valid phone number, or leave it empty");
      setEditorSubTab("user_info");
      return false;
    }
    const avail = userForm.availability || DEFAULT_AVAILABILITY;
    if (availabilityDirty && avail.start_time && avail.end_time && avail.start_time >= avail.end_time) {
      toast.error("Availability: the end time must be after the start time");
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
        await httpsCallable(functions, "updateSubAccountStaff")({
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
        if (!advance) toast.success("Changes saved");
      } else {
        const res = await httpsCallable(functions, "inviteSubAccountStaff")({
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
        if (!res.data?.success) throw new Error("Could not add this team member.");
        const newId = res.data?.member?.id;
        // From now on the editor updates this person instead of creating them again.
        if (newId) setEditingUserId(newId);
        if (res.data?.emailSent === false) {
          toast.warning(
            res.data?.isNew
              ? `${fullName} was added, but the welcome email couldn't be sent. Check Email Services, then resend it.`
              : `${fullName} now has access, but the notification email couldn't be sent.`,
            res.data?.isNew && newId
              ? { duration: 12000, action: { label: "Resend Invite", onClick: () => resendInvite(newId, email) } }
              : { duration: 8000 }
          );
        } else if (res.data?.isNew) {
          toast.success(`${fullName} was added. We emailed ${email} a link to set their password.`);
        } else {
          toast.success(`${fullName} already had an account. They now have access here and we let them know by email.`);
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
      toast.error(cleanError(err, "Failed to save user"));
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
      title: "Leave without saving?",
      description: "Changes on this step haven't been saved yet. Leave anyway and lose them?",
      confirmText: "Leave Without Saving",
      cancelText: "Keep Editing",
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
        toast.success("Login deleted. Their records were kept.");
      } else {
        await httpsCallable(functions, "removeSubAccountStaff")({
          accountId,
          uid: deleteConfirmUser.id
        });
        toast.success("User removed from sub-account");
      }
      closeDeleteDialog();
      await loadData();
    } catch (err) {
      console.error("Failed to delete user:", err);
      toast.error(err?.message || "Failed to remove user");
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
      await httpsCallable(functions, "updateSubAccountStaff")({
        accountId,
        uid: member.id,
        status: isDisabled ? "active" : "suspended",
      });
      toast.success(`User marked as ${nextStatus}`);
    } catch (err) {
      toast.error(err?.message || "Failed to update user status");
      await loadData();
    }
  };

  const copyIdToClipboard = (id) => {
    navigator.clipboard.writeText(id);
    setCopiedId(id);
    toast.success("User ID copied to clipboard");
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
    const who = req.requester_name || req.requester_email || "This person";
    if (!member) {
      toast.info(loading ? "Your staff list is still loading. Try again in a moment." : `${who} isn't on this sub-account's staff list any more.`);
      return false;
    }
    if (member.role === "agency_owner" && !callerCanManageAgencyOwners) {
      toast.info("Agency owners are managed from the agency Team page.");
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
              title="My Staff"
              description="People who can sign in to this sub-account, and links that let new people join with a preset role."
              actions={
                <>
                  <Button type="button" variant="outline" size="sm" onClick={handleOpenCreateInvite}>
                    <Link2 aria-hidden="true" className="w-4 h-4" /> Create Invite Link
                  </Button>
                  <Button type="button" size="sm" onClick={handleOpenNewUser}>
                    <Plus aria-hidden="true" className="w-4 h-4" /> Add User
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
                  { key: "staff", label: "Staff", count: staff.length },
                  { key: "invites", label: "Invitation Links", count: invites.length > 0 ? invites.filter(i => i.status === "active").length : undefined },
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
                    aria-label="Search staff"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by name, email, phone or ID"
                    className="w-full h-8 pl-9 pr-3 text-[13px] bg-surface-1 border border-line rounded-lg text-ink placeholder:text-ink-4 transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                  />
                </div>
                <select
                  aria-label="Filter by user role"
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="h-8 px-2.5 text-[13px] text-ink-2 bg-surface-1 border border-line rounded-lg min-w-[150px] cursor-pointer transition-colors hover:border-line-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                >
                  <option value="all">All roles</option>
                  <option value="ACCOUNT-ADMIN">Account Admin</option>
                  <option value="ACCOUNT-USER">Account User</option>
                  <option value="AGENCY-ADMIN">Agency Admin</option>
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
                      <th className="h-10 px-4 font-medium">Name</th>
                      <th className="h-10 px-4 font-medium">Email</th>
                      <th className="h-10 px-4 font-medium">Phone</th>
                      <th className="h-10 px-4 font-medium">User Type</th>
                      <th className="h-10 px-4 font-medium text-center w-28">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {loading ? (
                      <tr>
                        <td colSpan={5} className="text-center py-16 text-ink-3">
                          <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto mb-2 text-ink-4" />
                          <p className="text-xs">Loading team members…</p>
                        </td>
                      </tr>
                    ) : filteredStaff.length === 0 ? (
                      <tr>
                        <td colSpan={5}>
                          <EmptyState
                            compact
                            icon={Users}
                            title="No staff match"
                            body="Clear the search or role filter, or add a user to give someone access to this sub-account."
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
                                    {name} {isCurrent && <span className="ml-1 text-[11px] text-ink-3 font-normal">(You)</span>}
                                  </span>
                                </div>
                              </div>
                            </td>

                            {/* Email Column with Monospace ID & Copy Button */}
                            <td className="py-2.5 px-4">
                              <div className="space-y-0.5">
                                <p className="text-ink font-medium">{member.email}</p>
                                <div className="flex items-center gap-1 text-[11px] text-ink-3 font-mono">
                                  <span>{member.id}</span>
                                  <button
                                    type="button"
                                    onClick={() => copyIdToClipboard(member.id)}
                                    title="Copy User ID"
                                    className="hover:text-ink-2 p-0.5 rounded cursor-pointer"
                                  >
                                    {copiedId === member.id ? (
                                      <Check aria-hidden="true" className="w-3 h-3 text-emerald-400" />
                                    ) : (
                                      <Copy aria-hidden="true" className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            </td>

                            {/* Phone Column */}
                            <td className="py-2.5 px-4 text-ink-2">
                              {member.phone || member.phone_number || "—"}
                            </td>

                            {/* User Type Column */}
                            <td className="py-2.5 px-4">
                              <StatusPill tone={userTypeBadge === "ACCOUNT-ADMIN" ? "blue" : "neutral"} dot={false}>
                                {userTypeBadge === "ACCOUNT-ADMIN" ? "Account Admin" : "Account User"}
                              </StatusPill>
                              {isDisabled && <StatusPill tone="amber" className="ml-1.5">Disabled</StatusPill>}
                            </td>

                            {/* Action Column (Edit, Delete, Disable) */}
                            <td className="py-2.5 px-4 text-center">
                              <div className="flex items-center justify-center gap-2">
                                <button aria-label={isLocked ? "Agency owners are managed from the agency Team page" : "Edit User"}
                                  type="button"
                                  disabled={isLocked}
                                  onClick={() => handleOpenEditUser(member)}
                                  title={isLocked ? "Agency owners are managed from the agency Team page" : "Edit User"}
                                  className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <Edit2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label={isCurrent ? "You cannot remove yourself" : `Delete ${name} from this sub-account`}
                                  type="button"
                                  disabled={isCurrent || isLocked}
                                  onClick={() => setDeleteConfirmUser(member)}
                                  title={isCurrent ? "You cannot remove yourself" : `Delete ${name} from this sub-account`}
                                  className={cn(
                                    "p-1.5 rounded-lg transition-colors cursor-pointer",
                                    isCurrent || isLocked
                                      ? "text-ink-3 cursor-not-allowed opacity-40"
                                      : "text-ink-3 hover:text-rose-400 hover:bg-surface-3"
                                  )}
                                >
                                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                <button aria-label={isCurrent ? "You cannot disable yourself" : isDisabled ? "Re-activate User" : "Disable User"}
                                  type="button"
                                  disabled={isCurrent || isLocked}
                                  onClick={() => handleToggleUserStatus(member)}
                                  title={isCurrent ? "You cannot disable yourself" : isDisabled ? "Re-activate User" : "Disable User"}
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
                <span>Page {page} of {pageCount}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="h-7 px-2.5 border border-line rounded-md text-ink-2 transition-colors hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
                  >
                    Previous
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
                    Next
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
                      <th className="h-10 px-4 font-medium">Invitation Link / Token</th>
                      <th className="h-10 px-4 font-medium">Assigned Role</th>
                      <th className="h-10 px-4 font-medium">Uses</th>
                      <th className="h-10 px-4 font-medium">Expires</th>
                      <th className="h-10 px-4 font-medium">Created By</th>
                      <th className="h-10 px-4 font-medium">Status</th>
                      <th className="h-10 px-4 font-medium text-center w-28">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {loadingInvites ? (
                      <tr>
                        <td colSpan={7} className="text-center py-16 text-ink-3">
                          <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin mx-auto mb-2 text-ink-4" />
                          <p className="text-xs">Loading invitation links…</p>
                        </td>
                      </tr>
                    ) : invites.length === 0 ? (
                      <tr>
                        <td colSpan={7}>
                          <EmptyState
                            compact
                            icon={Link2}
                            title="No invitation links yet"
                            body="Create a link with a preset role and share it. Anyone who opens it can join this sub-account."
                            action={
                              <Button type="button" size="sm" onClick={handleOpenCreateInvite}>
                                <Plus aria-hidden="true" className="w-4 h-4" /> Create Invite Link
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
                          <StatusPill tone="red">Revoked</StatusPill>
                        ) : isExhausted ? (
                          <StatusPill tone="neutral">Max Uses Reached</StatusPill>
                        ) : isExpired ? (
                          <StatusPill tone="amber">Expired</StatusPill>
                        ) : (
                          <StatusPill tone="green">Active</StatusPill>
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
                                    title="Copy Full Link"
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
                                  <p className="text-[10px] text-amber-400 font-mono">Restricted: {inv.restrict_email}</p>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-4">
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium bg-surface-3 text-ink-2 border border-line-2">
                                <ShieldCheck aria-hidden="true" className="w-3 h-3" />
                                {inv.role === "sub_account_admin" ? "Sub-Account Admin" : inv.role === "viewer" ? "Viewer" : "Staff"}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-ink-2 font-medium">
                              {inv.used_count || 0} / {inv.max_uses > 0 ? inv.max_uses : "∞"}
                            </td>
                            <td className="py-2.5 px-4 text-ink-2">
                              {inv.expires_at ? (
                                <span className="flex items-center gap-1">
                                  <Clock aria-hidden="true" className="w-3 h-3 text-ink-3" />
                                  {new Date(inv.expires_at).toLocaleDateString()}
                                </span>
                              ) : (
                                <span className="text-ink-3">Never</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-ink-2">
                              {inv.created_by_name || "Admin"}
                            </td>
                            <td className="py-2.5 px-4">
                              {statusBadge}
                            </td>
                            <td className="py-2.5 px-4 text-center">
                              <div className="flex items-center justify-center gap-1.5">
                                <button aria-label="Copy Invitation Link"
                                  type="button"
                                  onClick={() => copyInviteUrl(url, inv.id)}
                                  className="p-1.5 hover:bg-surface-3 text-ink-3 hover:text-ink rounded-lg transition-colors cursor-pointer"
                                  title="Copy Invitation Link"
                                >
                                  <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                                </button>
                                {isActive && (
                                  <button aria-label="Revoke Link"
                                    type="button"
                                    onClick={() => handleRevokeInvite(inv.id)}
                                    className="p-1.5 hover:bg-rose-500/10 text-ink-3 hover:text-rose-400 rounded-lg transition-colors cursor-pointer"
                                    title="Revoke Link"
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
                      <ChevronLeft aria-hidden="true" className="h-4 w-4" /> Back to Staff List
                    </button>
                    <h2 className="text-[18px] font-semibold tracking-[-0.01em] text-ink">
                      {editingUserId ? `Edit ${[userForm.first_name, userForm.last_name].filter(Boolean).join(" ") || "team member"}` : "Add a team member"}
                    </h2>
                    <p className="mt-0.5 text-[13px] text-ink-3">
                      <span className="font-medium text-ink-2">Step {i + 1} of {EDITOR_STEPS.length}: {step.label}.</span> {step.hint}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {editorSubTab === "roles_permissions" && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setCopyPermModalOpen(true)}>
                        <Users aria-hidden="true" /> Copy From Another User
                      </Button>
                    )}
                    <Button type="button" variant="outline" size="sm" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser({ exit: true })}>
                      Save &amp; Exit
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
                staffActionLabel="Show setting"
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
                          <span>{tab.label}</span>
                          <span className="sr-only">{isActive ? "(current step)" : isDone ? "(saved)" : ""}</span>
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
                            <span className="truncate">Call Recordings</span>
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
                        title="Click to upload profile photo"
                      >
                        {userForm.avatar_url ? (
                          <img
                            src={userForm.avatar_url}
                            alt="Profile"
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
                        <h3 className="text-[13.5px] font-semibold text-ink">Profile Image</h3>
                        <p className="text-xs text-ink-3" aria-live="polite">
                          {avatarUploading ? "Uploading photo..." : "JPG, PNG or WebP, up to 10 MB. It is cropped to a square."}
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
                          First Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="staff-first-name"
                          autoComplete="given-name"
                          type="text"
                          value={userForm.first_name}
                          onChange={(e) => setUserForm(p => ({ ...p, first_name: e.target.value }))}
                          placeholder="First Name"
                          required
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>

                      <div>
                        <label htmlFor="staff-last-name" className="text-xs font-semibold text-ink-2 block mb-1">
                          Last Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="staff-last-name"
                          autoComplete="family-name"
                          type="text"
                          value={userForm.last_name}
                          onChange={(e) => setUserForm(p => ({ ...p, last_name: e.target.value }))}
                          placeholder="Last Name"
                          required
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>
                    </div>

                    {/* Email, Phone, Extension */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label htmlFor="staff-email" className="text-xs font-semibold text-ink-2 block mb-1">
                          Email <span className="text-red-500">*</span>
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
                          Phone
                        </label>
                        <PhoneInput
                          value={userForm.phone}
                          onChange={(e) => setUserForm(p => ({ ...p, phone: e.target.value }))}
                          placeholder="Phone"
                          size="sm"
                          defaultCountry={country.code}
                        />
                      </div>

                      <div>
                        <label htmlFor="staff-extension" className="text-xs font-semibold text-ink-2 block mb-1">
                          Extension
                        </label>
                        <input
                          id="staff-extension"
                          autoComplete="off"
                          type="text"
                          value={userForm.extension}
                          onChange={(e) => setUserForm(p => ({ ...p, extension: e.target.value }))}
                          placeholder="Extension"
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                        />
                      </div>
                    </div>

                    {/* Sign-in access */}
                    {editingUserId ? (
                      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
                        <p className="mr-auto text-[12.5px] text-ink-3">
                          Locked out, or never got the welcome email? Send them a fresh link.
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={handleForgotPassword}>
                          <Lock aria-hidden="true" /> Send Password Reset
                        </Button>
                        <Button type="button" variant="outline" size="sm" disabled={resendingInvite} onClick={() => resendInvite(editingUserId, userForm.email)}>
                          {resendingInvite ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />} Resend Invite
                        </Button>
                      </div>
                    ) : (
                      <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        When you save, we email {userForm.email || "this person"} a one-time link to set their own password. If they already have an account, they're given access here and notified.
                      </p>
                    )}

                    {/* Advanced Settings Collapsible */}
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedUserInfo(p => !p)}
                        className="text-xs font-semibold text-ink-2 hover:text-ink flex items-center gap-1 cursor-pointer"
                      >
                        <span>Advanced Settings</span>
                        <ChevronRight aria-hidden="true" className={cn("w-3.5 h-3.5 transition-transform", showAdvancedUserInfo && "rotate-90")} />
                      </button>

                      {showAdvancedUserInfo && (
                        <div className="mt-3 p-4 border border-line rounded-xl bg-surface-2/50 space-y-3 animate-in fade-in duration-150">
                          <div>
                            <label className="text-xs font-semibold text-ink-2 block mb-1">
                              Email Signature
                            </label>
                            <textarea
                              rows={3}
                              value={userForm.signature}
                              onChange={(e) => setUserForm(p => ({ ...p, signature: e.target.value }))}
                              placeholder="Best regards,&#10;Your Name&#10;Company"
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
                      <h3 className="text-[14px] font-semibold text-ink">Roles and Permissions</h3>
                    </div>

                    {/* User Role Dropdown (Admin vs User) */}
                    <div id="staff-role-field" className="scroll-mt-24">
                      <label htmlFor="staff-role-select" className="text-xs font-semibold text-ink-2 block mb-1">
                        User Role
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
                        <option value="staff">User</option>
                        <option value="viewer">Viewer (read only)</option>
                        <option value="sub_account_admin">Admin</option>
                      </select>
                      <p className="mt-1.5 text-[12px] text-ink-3">
                        {userForm.role === "sub_account_admin"
                          ? "Admins can use everything in this sub-account and manage its team and settings. The permissions below don't limit them."
                          : userForm.role === "viewer"
                            ? "Viewers can look but not change anything."
                            : "Users can only use what's switched on below."}
                      </p>
                    </div>

                    {/* "Only assigned data" (Users.restrict_assigned_data): also enforced by firestore.rules for opportunities. */}
                    <div className="flex items-start justify-between gap-4 rounded-xl border border-line bg-surface-1 p-4">
                      <div className="min-w-0">
                        <label htmlFor="restrict-assigned-data" className="text-xs font-semibold text-ink block cursor-pointer">
                          Only show this person the opportunities assigned to them
                        </label>
                        <p id="restrict-assigned-data-hint" className="mt-1 text-[12px] text-ink-3">
                          {userForm.role === "sub_account_admin"
                            ? "Admins always see everything, so this only takes effect if they stop being an admin."
                            : "When this is on, they only see opportunities they own or follow. Contacts and conversations aren't limited."}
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
                          <Mic aria-hidden="true" className="w-4 h-4 text-blue-400" /> Access Call Recordings
                        </label>
                        <p id="perm-call-recordings-hint" className="mt-1 text-[12px] text-ink-3">
                          {userForm.role === "sub_account_admin"
                            ? "Admins can always listen to and download call recordings."
                            : userForm.role === "viewer"
                              ? "Viewers can't open call recordings. Make them a User to turn this on."
                              : "Lets them open Call Recordings to listen to and download recordings and voicemails. Only admins can delete them."}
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
                        <p className="text-xs font-semibold text-ink-2 mb-1.5">Quick presets</p>
                        <div className="flex flex-wrap gap-1.5">
                          {[
                            { id: "standard", label: "Standard Staff" },
                            { id: "support", label: "Support Only" },
                            { id: "readonly", label: "Read-Only" },
                            { id: "full", label: "Everything" },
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
                                toast.success(`${preset.label} permissions applied`);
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
                        placeholder="Search permissions…"
                        className="w-full h-9 pl-9 pr-3 text-xs bg-surface-1 border border-line rounded-lg outline-none focus-visible:ring-1 focus-visible:ring-blue-600 text-ink placeholder:text-ink-4"
                      />
                    </div>

                    {/* Quick Jump Bar for Modules */}
                    <div className="pt-2 border-t border-line">
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-line scrollbar-none">
                        <span className="text-[11px] font-semibold text-ink-3 whitespace-nowrap mr-1 flex-shrink-0">Jump to:</span>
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
                          Call Recordings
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
                                {isMasterEnabled ? "Enabled" : "Disabled"}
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
                    <h3 className="text-[14px] font-semibold text-ink">Call & Voicemail Settings</h3>

                    {/* Inbound Number */}
                    <div>
                      <label className="text-xs font-semibold text-ink-2 block mb-1">
                        Inbound Number
                      </label>
                      <select
                        value={userForm.call_settings?.inbound_number || ""}
                        onChange={(e) => setUserForm(p => ({
                          ...p,
                          call_settings: { ...p.call_settings, inbound_number: e.target.value }
                        }))}
                        className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 focus:border-blue-600 outline-none bg-surface-1 text-ink"
                      >
                        <option value="">Select Phone Number</option>
                        {twilioNumbers.map(n => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                      <p className="text-[11px] text-ink-3 mt-1 leading-relaxed">
                        Optional. Calls to this number ring only this person (and anyone else it's assigned to). Leave empty to ring with the rest of the team.
                      </p>
                    </div>

                    {/* Forward Calls to (Checkboxes) */}
                    <div className="space-y-2">
                      <span className="text-xs font-semibold text-ink-2 block">Forward Calls to</span>
                      <div className="flex flex-wrap items-center gap-6">
                        {[
                          { id: "web_app", label: "Web App", hint: "Rings in the browser while they're signed in" },
                          { id: "my_phone", label: "My Phone Number", hint: "Also rings the phone number under User Info" },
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
                        Both can ring at the same time; whoever answers first takes the call. {(userForm.call_settings?.forward_calls_to || []).includes("my_phone") && !userForm.phone
                          ? "Add a phone number under User Info, or calls only ring in the browser."
                          : "Unanswered calls go to voicemail after 20 seconds."}
                      </p>
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 4: USER AVAILABILITY
                   ========================================================================= */}
                {editorSubTab === "availability" && (
                  <div className="space-y-5">
                    <h3 className="text-[14px] font-semibold text-ink">User Availability</h3>
                    <p className="text-xs text-ink-3">
                      The hours this person can be booked on calendars that use team members' schedules. The same hours are in{" "}
                      <a href={`/account/${accountId}/settings-account?tab=calendars`} className="font-medium text-blue-400 hover:underline">Settings &gt; Calendars</a>
                      {" "}(Availability), where you can also set split hours and days off.
                    </p>
                    {userForm.availability?.split ? (
                      <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                        <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        This person has different hours on different days, or split hours. Edit them in Settings &gt; Calendars &gt; Availability so they aren't flattened here.
                      </p>
                    ) : (
                    <>
                    {/* Days Selection */}
                    <div className="space-y-2">
                      <span className="text-xs font-semibold text-ink-2 block">Available Working Days</span>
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
                              {day.slice(0, 3)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Hours + time zone */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 max-w-xl">
                      <div>
                        <label htmlFor="avail-from" className="text-xs font-semibold text-ink-2 block mb-1">From</label>
                        <input
                          id="avail-from"
                          type="time"
                          value={userForm.availability?.start_time || "09:00"}
                          onChange={(e) => setAvail({ start_time: e.target.value })}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label htmlFor="avail-to" className="text-xs font-semibold text-ink-2 block mb-1">To</label>
                        <input
                          id="avail-to"
                          type="time"
                          value={userForm.availability?.end_time || "17:00"}
                          onChange={(e) => setAvail({ end_time: e.target.value })}
                          className="w-full border border-line rounded-lg px-3 py-2 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label htmlFor="avail-tz" className="text-xs font-semibold text-ink-2 block mb-1">Time zone</label>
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
                    <h3 className="text-[14px] font-semibold text-ink">Calendar Configuration</h3>
                    <p className="text-xs text-ink-3">
                      Which booking calendars this person takes appointments on.
                    </p>

                    <p className="flex items-start gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2.5 text-[12.5px] text-ink-3">
                      <Info aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Calendars are assigned per calendar: open{" "}
                        <a href={`/account/${accountId}/settings-account?tab=calendars`} className="font-medium text-blue-400 hover:underline">Settings &gt; Calendars</a>
                        , edit a calendar and pick this person under Team members.
                      </span>
                    </p>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 6: NOTIFICATION SETTINGS
                   ========================================================================= */}
                {editorSubTab === "notifications" && (
                  <div className="space-y-5">
                    <h3 className="text-[14px] font-semibold text-ink">Notification Settings</h3>
                    <p className="text-xs text-ink-3">
                      Notifications go to the team member a contact, opportunity or appointment is assigned to.
                    </p>

                    <div className="space-y-3">
                      {[
                        { key: "in_app", label: "In-app notifications (the bell in the top bar)" },
                        { key: "email", label: "Email notifications (master switch for the emails below)" },
                        { key: "new_lead", label: "Email when a contact is assigned to them" },
                        { key: "new_deal", label: "Email when an opportunity is assigned to them" },
                        { key: "appointment_booked", label: "Email when an appointment with them is booked or cancelled" },
                        { key: "email_tasks", label: "Email when a task is assigned to them" },
                        { key: "email_payments", label: "Email about payments and estimates (admins)" },
                        { key: "email_messages", label: "Email about new messages and missed calls", defaultOff: true },
                        { key: "email_forms", label: "Email about form submissions", defaultOff: true },
                        { key: "email_other", label: "Email about everything else" },
                        { key: "sms", label: "Text their phone when one of their contacts replies", defaultOff: true },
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
                            <ChevronLeft aria-hidden="true" /> Back
                          </Button>
                        ) : (
                          <Button type="button" variant="ghost" onClick={leaveEditor}>Cancel</Button>
                        )}
                        <span className="mr-auto" />
                        {next && (
                          <Button type="button" variant="outline" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser({ exit: true })}>
                            Save &amp; Exit
                          </Button>
                        )}
                        <Button type="button" disabled={savingUser || avatarUploading} onClick={() => handleSaveUser(next ? { advance: true } : { exit: true })}>
                          {savingUser && <Loader2 aria-hidden="true" className="animate-spin" />}
                          {next ? <>Save &amp; Next: {next.label} <ChevronRight aria-hidden="true" /></> : "Save & Finish"}
                        </Button>
                      </div>
                      {!editingUserId && i === 0 && (
                        <p className="mt-2 text-right text-[12px] text-ink-3">
                          Saving this step creates the account and emails the invite. You can adjust the rest afterwards.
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
                Copy Permissions
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-3">
                Clone access permissions from an existing staff member to this user.
              </DialogDescription>
            </DialogHeader>

            <div className="py-3 space-y-2">
              <label className="text-xs font-semibold text-ink-2 block">
                Select Team Member
              </label>
              <select
                value={copySourceUserId}
                onChange={(e) => setCopySourceUserId(e.target.value)}
                className="w-full border border-line rounded-lg px-3 py-2 text-xs focus-visible:ring-1 focus-visible:ring-blue-600 outline-none bg-surface-1 text-ink"
              >
                <option value="">-- Choose a team member --</option>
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
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCopyPermissions}
                disabled={!copySourceUserId}
                className="px-4 py-1.5 bg-primary hover:bg-[#3b76f6] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs disabled:opacity-50"
              >
                Copy Permissions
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
                Remove Staff Member
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-2 pt-1 leading-relaxed">
                Are you sure you want to remove{" "}
                <strong className="text-ink font-semibold">
                  {deleteConfirmUser?.full_name || deleteConfirmUser?.display_name || deleteConfirmUser?.email}
                </strong>{" "}
                from this sub-account? They will no longer have access to this location.
                Contacts, opportunities, tasks and messages they created stay here.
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
                  Also delete their login. They work only in this sub-account, so they could never sign in again: their profile,
                  connected mailbox and calendar are removed for good. Their records here are kept. This cannot be undone.
                </span>
              </label>
            )}
            {deletingLogin && (
              <div>
                <label htmlFor="delete-login-confirm" className="mb-1.5 block text-xs font-medium text-ink-3">
                  Type <span className="font-mono text-ink">{deleteLoginWord}</span> to confirm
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
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deletingUser || deleteLoginLocked}
                className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
              >
                {deletingUser && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                <span>{deleteLoginToo ? "Remove and Delete Login" : "Remove User"}</span>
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
                Create Sub-Account Invitation Link
              </DialogTitle>
              <DialogDescription className="text-xs text-ink-3 pt-0.5">
                Generate a secure invitation link that anyone can use to join this sub-account with predefined roles and permissions.
              </DialogDescription>
            </DialogHeader>

            {generatedInviteResult ? (
              <div className="space-y-4 py-2">
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 space-y-3">
                  <div className="flex items-center gap-2 text-emerald-300 font-semibold text-xs">
                    <CheckCircle2 aria-hidden="true" className="w-4 h-4 text-emerald-400" />
                    <span>Invitation Link Ready!</span>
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
                          <span>Copied!</span>
                        </>
                      ) : (
                        <>
                          <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                          <span>Copy Link</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] text-emerald-300">
                    Share this link with anyone you want to join this location. The link grants the pre-configured role ({generatedInviteResult.role}).
                  </p>
                </div>
              </div>
            ) : (
              <div className="space-y-4 py-2">
                {/* Role Pre-decision */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-ink-2 block">Pre-decided Role</label>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: "staff", label: "Staff", desc: "Custom module access" },
                      { id: "sub_account_admin", label: "Admin", desc: "Full location control" },
                      { id: "viewer", label: "Viewer", desc: "Read-only access" },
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
                      <label className="text-xs font-semibold text-ink-2">Permissions Preset</label>
                      <span className="text-[10px] text-ink-3">Quick configure</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        { id: "full", label: "Full Operations" },
                        { id: "standard", label: "Standard Staff" },
                        { id: "support", label: "Support Only" },
                        { id: "readonly", label: "Read-Only" },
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
                      <span className="text-[10px] font-semibold uppercase text-ink-3 tracking-wider block">Module Toggles</span>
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
                    <label className="text-xs font-semibold text-ink-2 block mb-1">Link Expiration</label>
                    <select
                      value={newInviteForm.expiresInDays}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, expiresInDays: Number(e.target.value) }))}
                      className="w-full h-9 border border-line rounded-lg px-2.5 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                    >
                      <option value={1}>24 Hours</option>
                      <option value={7}>7 Days (Recommended)</option>
                      <option value={30}>30 Days</option>
                      <option value={0}>Never Expires</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">Usage Limit</label>
                    <select
                      value={newInviteForm.maxUses}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, maxUses: Number(e.target.value) }))}
                      className="w-full h-9 border border-line rounded-lg px-2.5 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600"
                    >
                      <option value={1}>Single-Use (1 Person)</option>
                      <option value={5}>5 Uses</option>
                      <option value={10}>10 Uses</option>
                      <option value={0}>Unlimited Uses</option>
                    </select>
                  </div>
                </div>

                {/* Optional Email Restriction & Label */}
                <div className="grid grid-cols-2 gap-3 pt-1 border-t border-line">
                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">
                      Restrict to Email <span className="font-normal text-ink-3">(Optional)</span>
                    </label>
                    <input spellCheck={false}
                      type="email"
                      value={newInviteForm.restrictEmail}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, restrictEmail: e.target.value }))}
                      placeholder="Only this email can accept"
                      className="w-full h-9 border border-line rounded-lg px-3 text-xs bg-surface-1 text-ink outline-none focus-visible:ring-1 focus-visible:ring-blue-600 placeholder:text-ink-4"
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-ink-2 block mb-1">
                      Internal Label <span className="font-normal text-ink-3">(Optional)</span>
                    </label>
                    <input
                      type="text"
                      value={newInviteForm.label}
                      onChange={(e) => setNewInviteForm(p => ({ ...p, label: e.target.value }))}
                      placeholder="e.g. Sales Team Invite"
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
                Close
              </button>
              {!generatedInviteResult && (
                <button
                  type="button"
                  onClick={handleCreateInviteSubmit}
                  disabled={creatingInvite}
                  className="px-4 py-1.5 bg-primary hover:bg-[#3b76f6] text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  {creatingInvite && <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />}
                  <span>Generate Secure Link</span>
                </button>
              )}
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </div>
    </TooltipProvider>
  );
}
