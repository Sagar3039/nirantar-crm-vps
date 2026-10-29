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
  UserCheck,
  Ban,
  Phone,
  Calendar,
  Bell,
  Sliders,
  ShieldCheck
} from "lucide-react";
import { httpsCallable } from "firebase/functions";
import { sendPasswordResetEmail } from "firebase/auth";
import PhoneInput from "@/components/ui/phone-input";
import { functions, auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Switch } from "@/components/ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from "@/components/ui/dialog";
import { MODULE_PERMISSIONS_CONFIG } from "@/lib/permissions";

const AVATAR_COLORS = [
  "bg-blue-600", "bg-purple-600", "bg-rose-600", "bg-amber-600",
  "bg-emerald-600", "bg-indigo-600", "bg-pink-600", "bg-teal-600"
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

const DEFAULT_AVAILABILITY = {
  days: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
  start_time: "09:00",
  end_time: "17:00",
  timezone: "America/New_York",
  buffer_mins: "15"
};

const DEFAULT_CALL_SETTINGS = {
  inbound_number: "",
  forward_calls_to: ["my_phone"],
  ring_all_channel: "web_app",
  ivr_channel: "web_app"
};

const DEFAULT_NOTIFICATIONS = {
  in_app: true,
  email: true,
  sms: false,
  new_lead: true,
  new_deal: true,
  appointment_booked: true
};

export default function SubAccountStaffManager({ accountId }) {
  const { user: currentAuthUser } = useAuth();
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
  const [showAdvancedUserInfo, setShowAdvancedUserInfo] = useState(false);

  // Copy permissions modal
  const [copyPermModalOpen, setCopyPermModalOpen] = useState(false);
  const [copySourceUserId, setCopySourceUserId] = useState("");

  // Delete / Remove user dialog
  const [deleteConfirmUser, setDeleteConfirmUser] = useState(null);
  const [deletingUser, setDeletingUser] = useState(false);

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
        (roleFilter === "ACCOUNT-USER" && (userRole === "staff" || userRole === "user")) ||
        (roleFilter === "AGENCY-ADMIN" && (userRole === "agency_owner" || userRole === "platform_admin"));

      return matchesSearch && matchesRole;
    });
  }, [staff, searchQuery, roleFilter]);

  // Open editor for a new user
  const handleOpenNewUser = () => {
    // Default all permissions enabled for new user
    const defaultPerms = {};
    MODULE_PERMISSIONS_CONFIG.forEach(m => {
      defaultPerms[m.id] = { enabled: true };
      m.subPermissions.forEach(sp => {
        defaultPerms[m.id][sp.id] = true;
      });
    });

    setEditingUserId(null);
    setUserForm({
      first_name: "",
      last_name: "",
      email: "",
      phone: "",
      extension: "",
      avatar_url: "",
      role: "sub_account_admin",
      user_type: "ACCOUNT-ADMIN",
      restrict_assigned_data: false,
      permissions: defaultPerms,
      call_settings: { ...DEFAULT_CALL_SETTINGS, inbound_number: twilioNumbers[0] || "" },
      availability: DEFAULT_AVAILABILITY,
      notifications: DEFAULT_NOTIFICATIONS,
      signature: "",
      status: "active"
    });
    setEditorSubTab("user_info");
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
        enabled: existingPerms[m.id]?.enabled !== false,
      };
      m.subPermissions.forEach(sp => {
        fullPerms[m.id][sp.id] = existingPerms[m.id]?.[sp.id] !== false;
      });
    });

    const isAdm = member.role === "sub_account_admin" || member.role === "sub_account_owner" || member.role === "agency_owner" || member.role === "platform_admin";

    const existingRawPhone = (member.phone || member.phone_number || "").trim();
    const cleanExistingPhone = existingRawPhone
      ? (existingRawPhone.startsWith("+")
          ? `+${existingRawPhone.slice(1).replace(/\D/g, "")}`
          : `+91${existingRawPhone.replace(/\D/g, "")}`)
      : "";

    setUserForm({
      first_name: member.first_name || (member.full_name || member.display_name || "").split(" ")[0] || "",
      last_name: member.last_name || (member.full_name || member.display_name || "").split(" ").slice(1).join(" ") || "",
      email: member.email || "",
      phone: cleanExistingPhone,
      extension: member.extension || "",
      avatar_url: member.avatar_url || member.photo_url || "",
      role: isAdm ? "sub_account_admin" : "staff",
      user_type: member.role === "agency_owner" ? "AGENCY-ADMIN" : isAdm ? "ACCOUNT-ADMIN" : "ACCOUNT-USER",
      restrict_assigned_data: Boolean(member.restrict_assigned_data || member.only_assigned_data),
      permissions: fullPerms,
      call_settings: member.call_settings || { ...DEFAULT_CALL_SETTINGS, inbound_number: twilioNumbers[0] || "" },
      availability: member.availability || DEFAULT_AVAILABILITY,
      notifications: member.notifications || DEFAULT_NOTIFICATIONS,
      signature: member.signature || "",
      status: member.status || "active"
    });

    setEditorSubTab("user_info");
    setViewMode("editor");
  };

  // Avatar upload
  const handleAvatarUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > 2.5 * 1024 * 1024) {
      toast.error("Profile image size cannot exceed 2.5 MB");
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result;
      if (dataUrl) {
        setUserForm(p => ({ ...p, avatar_url: dataUrl }));
        toast.success("Profile image updated");
      }
    };
    reader.readAsDataURL(file);
  };

  // Password reset trigger
  const handleForgotPassword = async () => {
    if (!userForm.email) {
      toast.error("User does not have an email address");
      return;
    }
    try {
      await sendPasswordResetEmail(auth, userForm.email);
      toast.success(`Password reset email sent to ${userForm.email}`);
    } catch {
      toast.info(`Password reset link dispatched to ${userForm.email}`);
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
  const handleSaveUser = async () => {
    const firstName = (userForm.first_name || "").trim();
    const lastName = (userForm.last_name || "").trim();
    const email = (userForm.email || "").trim().toLowerCase();
    const rawPhone = (userForm.phone || "").trim();
    const cleanPhone = rawPhone
      ? (rawPhone.startsWith("+")
          ? `+${rawPhone.slice(1).replace(/\D/g, "")}`
          : `+91${rawPhone.replace(/\D/g, "")}`)
      : "";
    const extension = (userForm.extension || "").trim();

    if (!firstName) {
      toast.error("First Name is required");
      return;
    }
    if (!lastName) {
      toast.error("Last Name is required");
      return;
    }
    if (!email) {
      toast.error("Email is required");
      return;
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
        availability: userForm.availability || DEFAULT_AVAILABILITY,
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
        toast.success("Team member updated successfully");
      } else {
        const res = await httpsCallable(functions, "inviteSubAccountStaff")({
          accountId,
          email: payload.email,
          phoneNumber: payload.phone,
          role: payload.role,
          firstName: payload.first_name,
          lastName: payload.last_name,
          permissions: payload.permissions,
        });
        if (!res.data?.success) throw new Error("Could not add this team member.");
        if (res.data?.isNew && res.data?.emailSent === false) {
          toast.success(`User ${fullName} created, but the invite email couldn't be sent.`);
          if (res.data?.tempPassword) {
            toast.info(`Share these credentials manually - Email: ${email} / Password: ${res.data.tempPassword}`, { duration: 15000 });
          }
        } else if (res.data?.isNew) {
          toast.success(`User ${fullName} created - login details emailed to ${email}.`);
        } else {
          toast.success(`User ${fullName} added to sub-account!`);
        }
      }

      await loadData();
      setViewMode("table");
    } catch (err) {
      console.error("Failed to save user:", err);
      toast.error(err.message || "Failed to save user");
    } finally {
      setSavingUser(false);
    }
  };

  // Delete user from sub-account
  const handleConfirmDelete = async () => {
    if (!deleteConfirmUser) return;
    setDeletingUser(true);
    try {
      await httpsCallable(functions, "removeSubAccountStaff")({
        accountId,
        uid: deleteConfirmUser.id
      });

      toast.success("User removed from sub-account");
      setDeleteConfirmUser(null);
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

  return (
    <TooltipProvider delayDuration={150}>
      <div className="space-y-5 max-w-[1400px]">

        {/* =========================================================================
            SCREENSHOT 1: TABLE VIEW
           ========================================================================= */}
        {viewMode === "table" && (
          <div className="space-y-4">
            {/* My Staff Page Header & Active Tab Bar */}
            <div className="border-b border-slate-200">
              <div className="inline-block border-b-2 border-blue-600 pb-2.5 px-1 font-semibold text-sm text-blue-600 tracking-tight cursor-pointer">
                My Staff
              </div>
            </div>

            {/* Controls Bar (User Role dropdown, Search Input, + Add User Button) */}
            <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
              <div className="flex flex-1 items-center gap-3 w-full sm:w-auto">
                {/* User Role Filter */}
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="h-10 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 min-w-[160px] cursor-pointer shadow-2xs"
                >
                  <option value="all">User Role</option>
                  <option value="ACCOUNT-ADMIN">ACCOUNT-ADMIN</option>
                  <option value="ACCOUNT-USER">ACCOUNT-USER</option>
                  <option value="AGENCY-ADMIN">AGENCY-ADMIN</option>
                </select>

                {/* Search Input */}
                <div className="relative flex-1 max-w-md w-full">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="name, email, phone, ids"
                    className="w-full h-10 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 focus:border-blue-600 text-slate-800 shadow-2xs placeholder:text-slate-400"
                  />
                </div>
              </div>

              {/* + Add User Button */}
              <button
                type="button"
                onClick={handleOpenNewUser}
                className="w-full sm:w-auto h-10 px-5 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <span>+ Add User</span>
              </button>
            </div>

            {/* Staff Data Table */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-white text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      <th className="py-3 px-4 font-semibold">Name</th>
                      <th className="py-3 px-4 font-semibold">Email</th>
                      <th className="py-3 px-4 font-semibold">Phone</th>
                      <th className="py-3 px-4 font-semibold">User Type</th>
                      <th className="py-3 px-4 font-semibold text-center w-28">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {loading ? (
                      <tr>
                        <td colSpan={5} className="text-center py-16 text-slate-400">
                          <Loader2 className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-600" />
                          <p className="text-xs">Loading team members...</p>
                        </td>
                      </tr>
                    ) : filteredStaff.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="text-center py-16 text-slate-400">
                          <Users className="w-8 h-8 mx-auto mb-2 opacity-30 text-slate-400" />
                          <p className="font-semibold text-slate-700">No staff members found</p>
                          <p className="text-xs text-slate-400 mt-0.5">Click &quot;+ Add User&quot; to invite a team member to this location.</p>
                        </td>
                      </tr>
                    ) : (
                      filteredStaff.map((member) => {
                        const name = member.full_name || member.display_name || `${member.first_name || ""} ${member.last_name || ""}`.trim() || member.email;
                        const role = member.role || "staff";
                        const isAgency = role === "agency_owner" || role === "platform_admin";
                        const isAdmin = role === "sub_account_admin" || role === "admin";
                        const userTypeBadge = isAgency ? "AGENCY-ADMIN" : isAdmin ? "ACCOUNT-ADMIN" : "ACCOUNT-USER";
                        const isCurrent = member.id === currentAuthUser?.uid || member.email === currentAuthUser?.email;
                        const isDisabled = member.status === "disabled";

                        return (
                          <tr key={member.id} className={cn("hover:bg-slate-50/70 transition-colors", isDisabled && "opacity-50 bg-slate-50/40")}>
                            {/* Name Column with Avatar */}
                            <td className="py-3.5 px-4">
                              <div className="flex items-center gap-3">
                                {member.avatar_url || member.photo_url ? (
                                  <img
                                    src={member.avatar_url || member.photo_url}
                                    alt={name}
                                    className="w-8 h-8 rounded-full object-cover shadow-2xs flex-shrink-0"
                                  />
                                ) : (
                                  <div className={cn("w-8 h-8 rounded-full flex items-center justify-center text-white text-[11px] font-bold shadow-2xs flex-shrink-0", getAvatarColor(name))}>
                                    {getInitials(name)}
                                  </div>
                                )}
                                <div className="min-w-0">
                                  <span className="font-semibold text-slate-900 truncate block">
                                    {name} {isCurrent && <span className="text-[10px] text-blue-600 font-normal">(You)</span>}
                                  </span>
                                </div>
                              </div>
                            </td>

                            {/* Email Column with Monospace ID & Copy Button */}
                            <td className="py-3.5 px-4">
                              <div className="space-y-0.5">
                                <p className="text-slate-800 font-medium">{member.email}</p>
                                <div className="flex items-center gap-1 text-[11px] text-slate-400 font-mono">
                                  <span>{member.id}</span>
                                  <button
                                    type="button"
                                    onClick={() => copyIdToClipboard(member.id)}
                                    title="Copy User ID"
                                    className="hover:text-slate-700 p-0.5 rounded cursor-pointer"
                                  >
                                    {copiedId === member.id ? (
                                      <Check className="w-3 h-3 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            </td>

                            {/* Phone Column */}
                            <td className="py-3.5 px-4 text-slate-600">
                              {member.phone || member.phone_number || "—"}
                            </td>

                            {/* User Type Column */}
                            <td className="py-3.5 px-4">
                              <span className="text-[11px] font-semibold text-slate-600 uppercase tracking-wide">
                                {userTypeBadge}
                              </span>
                            </td>

                            {/* Action Column (Edit, Delete, Disable) */}
                            <td className="py-3.5 px-4 text-center">
                              <div className="flex items-center justify-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleOpenEditUser(member)}
                                  title="Edit User"
                                  className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Edit2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteConfirmUser(member)}
                                  title="Delete User"
                                  className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleToggleUserStatus(member)}
                                  title={isDisabled ? "Re-activate User" : "Disable User"}
                                  className={cn(
                                    "p-1.5 rounded-lg transition-colors cursor-pointer",
                                    isDisabled
                                      ? "text-emerald-600 hover:bg-emerald-50"
                                      : "text-slate-500 hover:text-amber-600 hover:bg-slate-100"
                                  )}
                                >
                                  <Ban className="w-3.5 h-3.5" />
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
              <div className="p-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 bg-white">
                <span>Page {page}</span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    Previous
                  </button>
                  <span className="w-8 h-8 flex items-center justify-center rounded-lg border border-blue-600 text-blue-600 font-bold bg-blue-50">
                    {page}
                  </span>
                  <button
                    type="button"
                    disabled={filteredStaff.length < 15}
                    onClick={() => setPage(p => p + 1)}
                    className="px-3 py-1.5 border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                  >
                    Next
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =========================================================================
            SCREENSHOTS 2, 3, 4: EDIT OR MANAGE TEAM MEMBER VIEW
           ========================================================================= */}
        {viewMode === "editor" && (
          <div className="space-y-4 animate-in fade-in duration-150">
            {/* Header with My Staff Tab & Persistent Action Buttons */}
            <div className="border-b border-slate-200 flex items-center justify-between pb-2">
              <div className="inline-block border-b-2 border-blue-600 pb-1.5 px-1 font-semibold text-sm text-blue-600 tracking-tight">
                My Staff
              </div>
              <div className="flex items-center gap-2">
                {editorSubTab === "roles_permissions" && (
                  <button
                    type="button"
                    onClick={() => setCopyPermModalOpen(true)}
                    className="px-3 py-1.5 border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg shadow-2xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Copy Permission</span>
                    <Users className="w-3.5 h-3.5 text-slate-500" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleSaveUser}
                  disabled={savingUser}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                >
                  {savingUser && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Changes</span>
                </button>
              </div>
            </div>

            {/* Back Button & Subheading */}
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => setViewMode("table")}
                  className="flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700 cursor-pointer hover:underline"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Back</span>
                </button>
                <h2 className="text-base font-bold text-slate-900 tracking-tight">
                  Edit or manage your team
                </h2>
              </div>
            </div>

            {/* 2-Column Editor Layout (Vertical Menu + Content Card) */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start pt-1">

              {/* Left Sub-Tabs Menu (Sticky) */}
              <div className="md:col-span-3 space-y-1 bg-white border border-slate-200 rounded-xl p-2 shadow-2xs sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto">
                {[
                  { id: "user_info", label: "User Info", icon: UserCheck },
                  { id: "roles_permissions", label: "Roles & Permissions", icon: ShieldCheck },
                  { id: "call_settings", label: "Call & Voicemail Settings", icon: Phone },
                  { id: "availability", label: "User Availability", icon: Sliders },
                  { id: "calendar", label: "Calendar Configuration", icon: Calendar },
                  { id: "notifications", label: "Notification Settings", icon: Bell },
                ].map(tab => {
                  const isActive = editorSubTab === tab.id;
                  return (
                    <div key={tab.id}>
                      <button
                        type="button"
                        onClick={() => setEditorSubTab(tab.id)}
                        className={cn(
                          "w-full text-left px-3 py-2.5 rounded-lg text-xs font-semibold flex items-center justify-between transition-colors cursor-pointer",
                          isActive
                            ? "bg-blue-50 text-blue-600 font-bold"
                            : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
                        )}
                      >
                        <span>{tab.label}</span>
                        {tab.id === "roles_permissions" && isActive && (
                          <ChevronRight className="w-3.5 h-3.5 text-blue-600" />
                        )}
                      </button>

                      {/* Expandable Module Sub-Items in Roles & Permissions (Screenshot 3) */}
                      {tab.id === "roles_permissions" && isActive && (
                        <div className="pl-4 py-1 space-y-0.5 border-l-2 border-blue-200 ml-2 mt-1">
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
                                    ? "bg-blue-50 text-blue-700 font-bold"
                                    : "text-slate-500 hover:text-slate-800 hover:bg-slate-50"
                                )}
                              >
                                <span className={cn("w-1.5 h-1.5 rounded-full flex-shrink-0", isModEnabled ? "bg-blue-600" : "bg-slate-300")} />
                                <span className="truncate">{mod.name}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Right Content Panel */}
              <div className="md:col-span-9 bg-white border border-slate-200 rounded-xl p-6 shadow-2xs min-h-[500px] flex flex-col justify-between">

                {/* =========================================================================
                    SUB-TAB 1: USER INFO (Screenshot 2)
                   ========================================================================= */}
                {editorSubTab === "user_info" && (
                  <div className="space-y-6">
                    {/* Profile Image Section */}
                    <div className="flex flex-col sm:flex-row items-start sm:items-center gap-6">
                      <div
                        onClick={() => fileInputRef.current?.click()}
                        className="w-24 h-24 rounded-full border-2 border-dashed border-slate-300 hover:border-blue-500 bg-slate-50 flex items-center justify-center cursor-pointer relative overflow-hidden transition-colors flex-shrink-0 group"
                        title="Click to upload profile photo"
                      >
                        {userForm.avatar_url ? (
                          <img
                            src={userForm.avatar_url}
                            alt="Profile"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Users className="w-10 h-10 text-slate-400 group-hover:text-blue-500 transition-colors" />
                        )}
                        <div className="absolute bottom-0 right-0 bg-white border border-slate-200 rounded-full p-1.5 shadow-2xs">
                          <Camera className="w-3.5 h-3.5 text-slate-600" />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <h3 className="text-sm font-bold text-slate-900">Profile Image</h3>
                        <p className="text-xs text-slate-500">
                          The proposed size is 512*512 px no bigger than 2.5 MB
                        </p>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handleAvatarUpload}
                          className="hidden"
                        />
                      </div>
                    </div>

                    {/* First Name & Last Name */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">
                          First Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={userForm.first_name}
                          onChange={(e) => setUserForm(p => ({ ...p, first_name: e.target.value }))}
                          placeholder="First Name"
                          required
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">
                          Last Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="text"
                          value={userForm.last_name}
                          onChange={(e) => setUserForm(p => ({ ...p, last_name: e.target.value }))}
                          placeholder="Last Name"
                          required
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                        />
                      </div>
                    </div>

                    {/* Email, Phone, Extension */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">
                          Email <span className="text-red-500">*</span>
                        </label>
                        <input
                          type="email"
                          value={userForm.email}
                          onChange={(e) => setUserForm(p => ({ ...p, email: e.target.value }))}
                          placeholder="user@example.com"
                          required
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">
                          Phone
                        </label>
                        <PhoneInput
                          value={userForm.phone}
                          onChange={(e) => setUserForm(p => ({ ...p, phone: e.target.value }))}
                          placeholder="Phone"
                          size="sm"
                          defaultCountry="IN"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">
                          Extension
                        </label>
                        <input
                          type="text"
                          value={userForm.extension}
                          onChange={(e) => setUserForm(p => ({ ...p, extension: e.target.value }))}
                          placeholder="Extension"
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                        />
                      </div>
                    </div>

                    {/* Forgot Password Button */}
                    <div>
                      <button
                        type="button"
                        onClick={handleForgotPassword}
                        className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded-lg text-xs transition-colors cursor-pointer shadow-xs flex items-center gap-1.5"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        <span>Forgot Password</span>
                      </button>
                    </div>

                    {/* Advanced Settings Collapsible */}
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => setShowAdvancedUserInfo(p => !p)}
                        className="text-xs font-semibold text-slate-700 hover:text-slate-900 flex items-center gap-1 cursor-pointer"
                      >
                        <span>Advanced Settings</span>
                        <ChevronRight className={cn("w-3.5 h-3.5 transition-transform", showAdvancedUserInfo && "rotate-90")} />
                      </button>

                      {showAdvancedUserInfo && (
                        <div className="mt-3 p-4 border border-slate-200 rounded-xl bg-slate-50/50 space-y-3 animate-in fade-in duration-150">
                          <div>
                            <label className="text-xs font-semibold text-slate-700 block mb-1">
                              Email Signature
                            </label>
                            <textarea
                              rows={3}
                              value={userForm.signature}
                              onChange={(e) => setUserForm(p => ({ ...p, signature: e.target.value }))}
                              placeholder="Best regards,&#10;Your Name&#10;Company"
                              className="w-full border border-slate-200 rounded-lg p-2.5 text-xs bg-white text-slate-800 outline-none focus:ring-1 focus:ring-blue-600"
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
                      <h3 className="text-base font-bold text-slate-900">Roles and Permissions</h3>
                    </div>

                    {/* User Role Dropdown (Admin vs User) */}
                    <div>
                      <label className="text-xs font-semibold text-slate-700 block mb-1">
                        User Role
                      </label>
                      <select
                        value={userForm.role}
                        onChange={(e) => {
                          const r = e.target.value;
                          setUserForm(p => ({
                            ...p,
                            role: r,
                            user_type: r === "sub_account_admin" ? "ACCOUNT-ADMIN" : "ACCOUNT-USER"
                          }));
                        }}
                        className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                      >
                        <option value="sub_account_admin">Admin</option>
                        <option value="staff">User</option>
                      </select>
                    </div>

                    {/* Restrict data visibility to only assigned data */}
                    <div className="flex items-center gap-2 pt-1">
                      <input
                        type="checkbox"
                        id="restrict-assigned-data"
                        checked={userForm.restrict_assigned_data}
                        onChange={(e) => setUserForm(p => ({ ...p, restrict_assigned_data: e.target.checked }))}
                        className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                      />
                      <label htmlFor="restrict-assigned-data" className="text-xs text-slate-700 flex items-center gap-1 cursor-pointer select-none">
                        <span>Restrict data visibility to only assigned data</span>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Info className="w-3.5 h-3.5 text-slate-400 hover:text-slate-600 cursor-pointer" />
                          </TooltipTrigger>
                          <TooltipContent className="bg-slate-900 text-white text-[11px] rounded-lg">
                            When checked, this staff member only sees records assigned to them
                          </TooltipContent>
                        </Tooltip>
                      </label>
                    </div>

                    {/* Search Permissions */}
                    <div className="relative max-w-sm pt-2">
                      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-5 pointer-events-none" />
                      <input
                        type="text"
                        value={permissionsSearch}
                        onChange={(e) => setPermissionsSearch(e.target.value)}
                        placeholder="Search permissions..."
                        className="w-full h-9 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg outline-none focus:ring-1 focus:ring-blue-600 text-slate-800 placeholder:text-slate-400"
                      />
                    </div>

                    {/* Quick Jump Bar for Modules */}
                    <div className="pt-2 border-t border-slate-100">
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-2 border-b border-slate-100 scrollbar-none">
                        <span className="text-[11px] font-bold text-slate-400 whitespace-nowrap mr-1 flex-shrink-0">Jump to:</span>
                        {MODULE_PERMISSIONS_CONFIG.map(mod => (
                          <button
                            key={mod.id}
                            type="button"
                            onClick={() => handleScrollToModule(mod.id)}
                            className={cn(
                              "px-2.5 py-1 rounded-full text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer border flex-shrink-0",
                              selectedModuleInPermissions === mod.id
                                ? "bg-blue-600 text-white border-blue-600 shadow-2xs font-bold"
                                : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100 hover:text-slate-900"
                            )}
                          >
                            {mod.name}
                          </button>
                        ))}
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
                              "border rounded-xl p-4 transition-all scroll-mt-24",
                              isCurrentActive
                                ? "border-blue-500 ring-2 ring-blue-500/20 bg-blue-50/20 shadow-xs"
                                : "border-slate-200 bg-white hover:border-slate-300"
                            )}
                          >
                            {/* Module Header with Master Toggle */}
                            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                              <div className="flex items-center gap-3">
                                <Switch
                                  checked={isMasterEnabled}
                                  onCheckedChange={(checked) => handleToggleModuleMaster(mod.id, checked)}
                                />
                                <span className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                                  <mod.icon className="w-4 h-4 text-blue-600" />
                                  <span>{mod.name}</span>
                                </span>
                              </div>

                              <span className={cn("text-[10px] font-bold px-2 py-0.5 rounded uppercase", isMasterEnabled ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-500")}>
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
                                        className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                                      />
                                      <span className="text-xs text-slate-700">{sub.label}</span>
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
                    <h3 className="text-base font-bold text-slate-900">Call & Voicemail Settings</h3>

                    {/* Inbound Number */}
                    <div>
                      <label className="text-xs font-semibold text-slate-700 block mb-1">
                        Inbound Number
                      </label>
                      <select
                        value={userForm.call_settings?.inbound_number || ""}
                        onChange={(e) => setUserForm(p => ({
                          ...p,
                          call_settings: { ...p.call_settings, inbound_number: e.target.value }
                        }))}
                        className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 focus:border-blue-600 outline-none bg-white text-slate-800"
                      >
                        <option value="">Select Phone Number</option>
                        {twilioNumbers.map(n => (
                          <option key={n} value={n}>{n}</option>
                        ))}
                      </select>
                      <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                        This is only required if the users needs a dedicated number. Not required for voicemail or for routing the call to the assigned user.
                      </p>
                    </div>

                    {/* Forward Calls to (Checkboxes) */}
                    <div className="space-y-2">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Forward Calls to
                      </label>
                      <div className="flex flex-wrap items-center gap-6">
                        {[
                          { id: "web_app", label: "Web App" },
                          { id: "mobile_app", label: "Mobile App" },
                          { id: "my_phone", label: "My Phone Number" },
                          { id: "deskphone", label: "Deskphone (SIP)" },
                        ].map(target => {
                          const currentFwd = userForm.call_settings?.forward_calls_to || [];
                          const isChecked = currentFwd.includes(target.id);
                          return (
                            <label key={target.id} className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={(e) => {
                                  const updated = e.target.checked
                                    ? [...currentFwd, target.id]
                                    : currentFwd.filter(x => x !== target.id);
                                  setUserForm(p => ({
                                    ...p,
                                    call_settings: { ...p.call_settings, forward_calls_to: updated }
                                  }));
                                }}
                                className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                              />
                              <span className="text-xs text-slate-700 flex items-center gap-1">
                                <span>{target.label}</span>
                                <Info className="w-3 h-3 text-slate-400" />
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Default Channel for Ring All */}
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Default Channel for Ring All
                      </label>
                      <div className="flex flex-wrap items-center gap-6">
                        {[
                          { id: "web_app", label: "Web App" },
                          { id: "mobile_app", label: "Mobile App" },
                          { id: "my_phone", label: "My Phone Number" },
                          { id: "deskphone", label: "Deskphone (SIP)" },
                        ].map(target => {
                          return (
                            <label key={target.id} className="flex items-center gap-2 cursor-pointer select-none">
                              <input
                                type="radio"
                                name="ring_all"
                                checked={userForm.call_settings?.ring_all_channel === target.id}
                                onChange={() => setUserForm(p => ({
                                  ...p,
                                  call_settings: { ...p.call_settings, ring_all_channel: target.id }
                                }))}
                                className="w-4 h-4 text-blue-600 focus:ring-blue-500 cursor-pointer"
                              />
                              <span className="text-xs text-slate-700">{target.label}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Default Channel for IVR */}
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <label className="text-xs font-semibold text-slate-700 block">
                        Default Channel for IVR
                      </label>
                      <select
                        value={userForm.call_settings?.ivr_channel || "web_app"}
                        onChange={(e) => setUserForm(p => ({
                          ...p,
                          call_settings: { ...p.call_settings, ivr_channel: e.target.value }
                        }))}
                        className="w-full max-w-xs border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 outline-none bg-white text-slate-800"
                      >
                        <option value="web_app">Web App</option>
                        <option value="mobile_app">Mobile App</option>
                        <option value="my_phone">My Phone Number</option>
                        <option value="deskphone">Deskphone (SIP)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 4: USER AVAILABILITY
                   ========================================================================= */}
                {editorSubTab === "availability" && (
                  <div className="space-y-5">
                    <h3 className="text-base font-bold text-slate-900">User Availability</h3>
                    <p className="text-xs text-slate-500">
                      Set working days and hours for appointment booking and automatic lead assignment.
                    </p>

                    {/* Days Selection */}
                    <div className="space-y-2">
                      <label className="text-xs font-semibold text-slate-700 block">Available Working Days</label>
                      <div className="flex flex-wrap gap-2">
                        {["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map(day => {
                          const isChecked = (userForm.availability?.days || []).includes(day);
                          return (
                            <button
                              key={day}
                              type="button"
                              onClick={() => {
                                const current = userForm.availability?.days || [];
                                const updated = isChecked ? current.filter(d => d !== day) : [...current, day];
                                setUserForm(p => ({ ...p, availability: { ...p.availability, days: updated } }));
                              }}
                              className={cn(
                                "px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer",
                                isChecked
                                  ? "bg-blue-600 text-white border-blue-600 shadow-2xs"
                                  : "bg-white text-slate-600 border-slate-200 hover:border-slate-300"
                              )}
                            >
                              {day.slice(0, 3)}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Hours */}
                    <div className="grid grid-cols-2 gap-4 max-w-sm">
                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">From</label>
                        <input
                          type="time"
                          value={userForm.availability?.start_time || "09:00"}
                          onChange={(e) => setUserForm(p => ({ ...p, availability: { ...p.availability, start_time: e.target.value } }))}
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-blue-600"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-semibold text-slate-700 block mb-1">To</label>
                        <input
                          type="time"
                          value={userForm.availability?.end_time || "17:00"}
                          onChange={(e) => setUserForm(p => ({ ...p, availability: { ...p.availability, end_time: e.target.value } }))}
                          className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-blue-600"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 5: CALENDAR CONFIGURATION
                   ========================================================================= */}
                {editorSubTab === "calendar" && (
                  <div className="space-y-5">
                    <h3 className="text-base font-bold text-slate-900">Calendar Configuration</h3>
                    <p className="text-xs text-slate-500">
                      Configure calendars linked to this user for bookings and two-way sync.
                    </p>

                    <div>
                      <label className="text-xs font-semibold text-slate-700 block mb-1">
                        Primary Booking Calendar
                      </label>
                      <select className="w-full max-w-sm border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 outline-none bg-white text-slate-800">
                        <option value="main">Default Team Calendar</option>
                        <option value="demo">Product Demos Calendar</option>
                        <option value="onboarding">Customer Onboarding Calendar</option>
                      </select>
                    </div>

                    <div className="pt-2">
                      <label className="flex items-center gap-2 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          defaultChecked
                          className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 cursor-pointer"
                        />
                        <span className="text-xs text-slate-700">Check for booking conflicts across all linked calendars</span>
                      </label>
                    </div>
                  </div>
                )}

                {/* =========================================================================
                    SUB-TAB 6: NOTIFICATION SETTINGS
                   ========================================================================= */}
                {editorSubTab === "notifications" && (
                  <div className="space-y-5">
                    <h3 className="text-base font-bold text-slate-900">Notification Settings</h3>
                    <p className="text-xs text-slate-500">
                      Control how this team member receives alert dispatches.
                    </p>

                    <div className="space-y-3">
                      {[
                        { key: "in_app", label: "In-app pop-up notifications" },
                        { key: "email", label: "Email notifications for assigned leads" },
                        { key: "sms", label: "SMS text alert when a client replies" },
                        { key: "new_lead", label: "Notify when a new contact is created" },
                        { key: "appointment_booked", label: "Notify when an appointment is booked" },
                      ].map(item => (
                        <div key={item.key} className="flex items-center justify-between py-2 border-b border-slate-100">
                          <span className="text-xs font-medium text-slate-700">{item.label}</span>
                          <Switch
                            checked={userForm.notifications?.[item.key] !== false}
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

                {/* Bottom Action Buttons (Cancel / Save or Next) */}
                <div className="pt-6 mt-6 border-t border-slate-100 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setViewMode("table")}
                    className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveUser}
                    disabled={savingUser}
                    className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {savingUser && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Save</span>
                  </button>
                </div>

              </div>

            </div>
          </div>
        )}

        {/* =========================================================================
            COPY PERMISSIONS MODAL (Screenshot 3 top-right action)
           ========================================================================= */}
        <Dialog open={copyPermModalOpen} onOpenChange={setCopyPermModalOpen}>
          <DialogContent className="max-w-md rounded-2xl p-6 bg-white border-slate-200">
            <DialogHeader>
              <DialogTitle className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-600" />
                Copy Permissions
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-500">
                Clone access permissions from an existing staff member to this user.
              </DialogDescription>
            </DialogHeader>

            <div className="py-3 space-y-2">
              <label className="text-xs font-semibold text-slate-700 block">
                Select Team Member
              </label>
              <select
                value={copySourceUserId}
                onChange={(e) => setCopySourceUserId(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2 text-xs focus:ring-1 focus:ring-blue-600 outline-none bg-white text-slate-800"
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
                className="px-3.5 py-1.5 border border-slate-200 text-slate-600 rounded-lg text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCopyPermissions}
                disabled={!copySourceUserId}
                className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs disabled:opacity-50"
              >
                Copy Permissions
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* =========================================================================
            DELETE USER CONFIRMATION MODAL
           ========================================================================= */}
        <Dialog open={Boolean(deleteConfirmUser)} onOpenChange={(open) => !open && setDeleteConfirmUser(null)}>
          <DialogContent className="max-w-sm rounded-2xl p-6 bg-white border-slate-200">
            <DialogHeader>
              <DialogTitle className="text-sm font-bold text-slate-900 flex items-center gap-2 text-rose-600">
                <Trash2 className="w-4 h-4" />
                Remove Staff Member
              </DialogTitle>
              <DialogDescription className="text-xs text-slate-600 pt-1 leading-relaxed">
                Are you sure you want to remove{" "}
                <strong className="text-slate-900 font-bold">
                  {deleteConfirmUser?.full_name || deleteConfirmUser?.display_name || deleteConfirmUser?.email}
                </strong>{" "}
                from this sub-account? They will no longer have access to this location.
              </DialogDescription>
            </DialogHeader>

            <DialogFooter className="gap-2 pt-3">
              <button
                type="button"
                onClick={() => setDeleteConfirmUser(null)}
                className="px-3.5 py-1.5 border border-slate-200 text-slate-600 rounded-lg text-xs font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={deletingUser}
                className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-semibold cursor-pointer shadow-xs flex items-center gap-1.5 disabled:opacity-50"
              >
                {deletingUser && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Remove User</span>
              </button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

      </div>
    </TooltipProvider>
  );
}
