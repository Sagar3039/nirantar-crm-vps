import { useState, useEffect, useMemo } from "react";
import { useAuth } from "@/lib/AuthContext";
import {
  Users, UserCheck, Eye, Search, Check, Shield, Building2,
  RefreshCw, MoreVertical, UserPlus, AlertCircle,
  ShieldCheck, Clock, UserX, Copy, CheckCircle2, Sparkles, Lock, Grid, CheckSquare, Square,
  Mail, Key, Phone, PhoneCall, MessageSquare, Calendar, TrendingUp, Zap, Sliders, ChevronDown, ChevronUp
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { functions, db } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";

const PERMISSION_CATEGORIES = [
  {
    id: "calling",
    title: "Calling & Phone System",
    description: "In-browser VoIP calling, incoming ring, and call recordings",
    icon: PhoneCall,
    color: "text-emerald-700 bg-emerald-50 border-emerald-200",
    permissions: [
      { key: "make_calls", label: "Make Outbound Calls", description: "Allow user to place browser calls via Twilio dialer" },
      { key: "receive_calls", label: "Receive Inbound Calls", description: "Ring browser device on incoming customer calls" },
      { key: "recordings", label: "Access Call Recordings", description: "Open the Call Recordings page to listen to and download recordings and voicemails (only admins can delete)" },
    ],
  },
  {
    id: "conversations",
    title: "Messaging & 2-Way Inbox",
    description: "SMS, WhatsApp, and 2-way conversation threads",
    icon: MessageSquare,
    color: "text-blue-700 bg-blue-50 border-blue-200",
    permissions: [
      { key: "view", label: "View Conversations", description: "Access inbox threads and message history" },
      { key: "send", label: "Send SMS & WhatsApp", description: "Compose and dispatch outbound messages" },
      { key: "delete", label: "Delete Conversations", description: "Delete messages or conversation threads" },
    ],
  },
  {
    id: "contacts",
    title: "Contacts & Leads",
    description: "Customer database, contact editing, and CSV export",
    icon: Users,
    color: "text-indigo-700 bg-indigo-50 border-indigo-200",
    permissions: [
      { key: "view", label: "View Contacts", description: "Browse contacts, smart lists, and contact details" },
      { key: "create", label: "Create Contacts", description: "Add new contacts manually or through import" },
      { key: "edit", label: "Edit Contacts", description: "Update names, tags, notes, and custom fields" },
      { key: "delete", label: "Delete Contacts", description: "Permanently delete contact records" },
      { key: "export_import", label: "Export / Bulk Actions", description: "Export contacts to CSV and run bulk actions" },
    ],
  },
  {
    id: "calendars",
    title: "Calendars & Appointments",
    description: "Booking, appointment management, and schedules",
    icon: Calendar,
    color: "text-amber-700 bg-amber-50 border-amber-200",
    permissions: [
      { key: "view", label: "View Calendars", description: "View schedule and team booking calendars" },
      { key: "book", label: "Book Appointments", description: "Schedule appointments with contacts" },
      { key: "delete", label: "Cancel Appointments", description: "Cancel or remove existing bookings" },
    ],
  },
  {
    id: "opportunities",
    title: "Opportunities & Pipelines",
    description: "Sales pipelines, deal stages, and revenue tracking",
    icon: TrendingUp,
    color: "text-purple-700 bg-purple-50 border-purple-200",
    permissions: [
      { key: "view", label: "View Pipelines", description: "View opportunity boards and deal stages" },
      { key: "edit", label: "Create & Update Deals", description: "Move deal stages and change deal values" },
      { key: "delete", label: "Delete Deals", description: "Remove deals from sales pipelines" },
    ],
  },
  {
    id: "marketing",
    title: "Automations & Marketing",
    description: "Workflows, triggers, and automated marketing campaigns",
    icon: Zap,
    color: "text-rose-700 bg-rose-50 border-rose-200",
    permissions: [
      { key: "view", label: "View Automations", description: "View active workflow triggers and campaigns" },
      { key: "edit", label: "Edit & Trigger Campaigns", description: "Publish or modify workflows and campaigns" },
    ],
  },
];

const DEFAULT_PERMISSIONS_BY_ROLE = {
  platform_admin: {
    calling: { make_calls: true, receive_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  agency_owner: {
    calling: { make_calls: true, receive_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  sub_account_admin: {
    calling: { make_calls: true, receive_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  staff: {
    calling: { make_calls: true, receive_calls: true, recordings: false },
    conversations: { view: true, send: true, delete: false },
    contacts: { view: true, create: true, edit: true, delete: false, export_import: true },
    calendars: { view: true, book: true, delete: false },
    opportunities: { view: true, edit: true, delete: false },
    marketing: { view: true, edit: false },
  },
  viewer: {
    calling: { make_calls: false, receive_calls: false, recordings: false },
    conversations: { view: true, send: false, delete: false },
    contacts: { view: true, create: false, edit: false, delete: false, export_import: false },
    calendars: { view: true, book: false, delete: false },
    opportunities: { view: true, edit: false, delete: false },
    marketing: { view: true, edit: false },
  },
};

const COUNTRY_CODES = [
  { code: "91", flag: "🇮🇳", label: "+91 (IN)" },
  { code: "1", flag: "🇺🇸", label: "+1 (US)" },
  { code: "44", flag: "🇬🇧", label: "+44 (UK)" },
  { code: "971", flag: "🇦🇪", label: "+971 (UAE)" },
  { code: "61", flag: "🇦🇺", label: "+61 (AU)" },
  { code: "1", flag: "🇨🇦", label: "+1 (CA)" },
];

export default function Team({ inSettings = false }) {
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const [members, setMembers] = useState([]);
  const [subAccounts, setSubAccounts] = useState([]);
  const [agencies, setAgencies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(null);

  // Active view tab: 'roster' | 'matrix' | 'roles'
  const [activeTab, setActiveTab] = useState("roster");

  // Search & Filters
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [roleFilter, setRoleFilter] = useState("all");
  const [selectedAgencyFilter, setSelectedAgencyFilter] = useState(activeAgencyId || "all");

  useEffect(() => {
    if (activeAgencyId) {
      setSelectedAgencyFilter(activeAgencyId);
    }
  }, [activeAgencyId]);

  // Invite / Add Member modal state
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteCountryCode, setInviteCountryCode] = useState("91");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteRole, setInviteRole] = useState("staff");
  const [inviteAgencyId, setInviteAgencyId] = useState("");
  const [inviteSubAccounts, setInviteSubAccounts] = useState([]);
  const [autoGeneratePassword, setAutoGeneratePassword] = useState(true);
  const [customPassword, setCustomPassword] = useState("");
  const [createdMemberResult, setCreatedMemberResult] = useState(null);
  const [copiedField, setCopiedField] = useState("");
  const [_copiedLink, setCopiedLink] = useState(false);
  const [sendingInvite, setSendingInvite] = useState(false);

  // Subaccount assignment modal state
  const [assignModalUser, setAssignModalUser] = useState(null);
  const [selectedSubAccountIds, setSelectedSubAccountIds] = useState([]);
  const [subAccountSearch, setSubAccountSearch] = useState("");
  const [savingAssignments, setSavingAssignments] = useState(false);

  // Dedicated Member Permissions modal state
  const [permModalUser, setPermModalUser] = useState(null);
  const [memberPermissions, setMemberPermissions] = useState({});
  const [savingPermissions, setSavingPermissions] = useState(false);

  // Invite modal permissions accordion
  const [invitePermissions, setInvitePermissions] = useState(DEFAULT_PERMISSIONS_BY_ROLE.sub_account_admin);
  const [showInvitePerms, setShowInvitePerms] = useState(false);

  // Team management requires agency-wide access: Platform Admin (sees
  // every agency) or Agency Owner (sees/manages only their own agency's
  // members, enforced server-side by listUsers/setUserStatus).
  const isAdmin = Boolean(user?.hasAgencyAccess);
  const canGrantOwnerRoles = Boolean(user?.isPlatformAdmin);
  const ROLE_OPTIONS = canGrantOwnerRoles
    ? [
        { value: "platform_admin", label: "Platform Admin" },
        { value: "agency_owner", label: "Agency Owner" },
        { value: "sub_account_admin", label: "Sub-Account Admin" },
        { value: "staff", label: "Staff" },
        { value: "viewer", label: "Viewer" },
      ]
    : [
        { value: "sub_account_admin", label: "Sub-Account Admin" },
        { value: "staff", label: "Staff" },
        { value: "viewer", label: "Viewer" },
      ];
  const ROLE_META = {
    platform_admin: { label: "Platform Admin", style: "text-purple-700 bg-purple-50 border-purple-200" },
    agency_owner: { label: "Agency Owner", style: "text-indigo-700 bg-indigo-50 border-indigo-200" },
    sub_account_admin: { label: "Sub-Account Admin", style: "text-blue-700 bg-blue-50 border-blue-200" },
    sub_account_owner: { label: "Sub-Account Owner", style: "text-blue-700 bg-blue-50 border-blue-200" },
    staff: { label: "Staff", style: "text-slate-700 bg-slate-100 border-slate-200" },
    viewer: { label: "Viewer", style: "text-amber-700 bg-amber-50 border-amber-200" },
  };

  const load = async () => {
    if (!isAdmin) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      if (user?.isPlatformAdmin) {
        const agSnap = await getDocs(collection(db, "Agency")).catch(() => ({ docs: [] }));
        const agList = (agSnap.docs || []).map((d) => ({ id: d.id, ...d.data() }));
        setAgencies(agList);
        if (agList.length > 0 && !inviteAgencyId) {
          setInviteAgencyId(agList[0].id);
        }
      }

      const res = await httpsCallable(functions, "listUsers")({});
      const usersList = res.data?.users || [];

      let subAccQ = collection(db, "SubAccount");
      if (!user?.isPlatformAdmin && user?.agency_id) {
        subAccQ = query(collection(db, "SubAccount"), where("agency_id", "==", user.agency_id));
      }
      const subAccSnap = await getDocs(subAccQ).catch(() => ({ docs: [] }));
      const accs = (subAccSnap.docs || []).map(d => ({ id: d.id, ...d.data() }));

      setMembers(usersList);
      setSubAccounts(accs);
    } catch (err) {
      console.error("Error loading team data:", err);
      setError(err.message || "Failed to load team data");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [isAdmin, user?.isPlatformAdmin]);

  const updateStatus = async (uid, patch) => {
    setWorking(uid);
    setError("");

    setMembers(prev => prev.map(m => m.id === uid ? { ...m, ...patch } : m));

    try {
      await httpsCallable(functions, "setUserStatus")({ uid, ...patch });
      toast.success("Team member permissions updated");
      load();
    } catch (err) {
      console.error("Failed to update member status:", err);
      setError(err.message || "Failed to update team member");
      toast.error(err.message || "Failed to update team member");
      load();
    } finally {
      setWorking(null);
    }
  };

  // Matrix inline sub-account toggle
  const toggleMatrixAssignment = async (member, subAccountId) => {
    const acc = agencySubAccounts.find((a) => a.id === subAccountId);
    const isOwnerOfThis = acc && (
      acc.owner_uid === member.id ||
      (acc.owner_email && member.email && acc.owner_email.toLowerCase() === member.email.toLowerCase()) ||
      (acc.email && member.email && acc.email.toLowerCase() === member.email.toLowerCase())
    );
    const isCurrentlyAssigned = (member.assigned_subaccounts || []).includes(subAccountId) || Boolean(isOwnerOfThis);
    const currentList = Array.isArray(member.assigned_subaccounts) ? member.assigned_subaccounts : [];
    const newAssignments = isCurrentlyAssigned
      ? currentList.filter(id => id !== subAccountId)
      : Array.from(new Set([...currentList, subAccountId]));

    setMembers(prev => prev.map(m => m.id === member.id ? { ...m, assigned_subaccounts: newAssignments } : m));

    try {
      await httpsCallable(functions, "setUserStatus")({ uid: member.id, assigned_subaccounts: newAssignments });
      toast.success(`${isCurrentlyAssigned ? "Removed" : "Assigned"} sub-account for ${member.display_name || member.email}`);
    } catch (err) {
      console.error("Failed matrix update:", err);
      toast.error("Failed to update sub-account assignment");
      load();
    }
  };

  const openAssignModal = (member) => {
    setAssignModalUser(member);
    const ownedAccIds = agencySubAccounts.filter((acc) =>
      acc.owner_uid === member.id ||
      (acc.owner_email && member.email && acc.owner_email.toLowerCase() === member.email.toLowerCase()) ||
      (acc.email && member.email && acc.email.toLowerCase() === member.email.toLowerCase())
    ).map((acc) => acc.id);
    const combined = Array.from(new Set([...(member.assigned_subaccounts || []), ...ownedAccIds]));
    setSelectedSubAccountIds(combined);
    setSubAccountSearch("");
  };

  const handleSaveAssignments = async () => {
    if (!assignModalUser) return;
    setSavingAssignments(true);
    setError("");
    const targetUid = assignModalUser.id;
    const newAssignments = [...selectedSubAccountIds];

    setMembers(prev => prev.map(m => m.id === targetUid ? { ...m, assigned_subaccounts: newAssignments } : m));

    try {
      await httpsCallable(functions, "setUserStatus")({
        uid: targetUid,
        assigned_subaccounts: newAssignments,
      });

      toast.success(`Sub-accounts updated (${newAssignments.length} assigned)`);
      setAssignModalUser(null);
      load();
    } catch (err) {
      console.error("Failed to save sub-account assignments:", err);
      setError(err.message || "Failed to save sub-account assignments");
      toast.error(err.message || "Failed to save sub-account assignments");
      load();
    } finally {
      setSavingAssignments(false);
    }
  };

  const toggleSubAccountSelection = (accId) => {
    setSelectedSubAccountIds(prev =>
      prev.includes(accId) ? prev.filter(id => id !== accId) : [...prev, accId]
    );
  };

  const selectAllSubAccounts = () => {
    setSelectedSubAccountIds(subAccounts.map(a => a.id));
  };

  const deselectAllSubAccounts = () => {
    setSelectedSubAccountIds([]);
  };

  const _copyInviteLink = () => {
    const link = `${window.location.origin}/login`;
    navigator.clipboard.writeText(link);
    setCopiedLink(true);
    toast.success("Registration link copied to clipboard!");
    setTimeout(() => setCopiedLink(false), 2500);
  };

  // Dedicated member permissions modal handlers
  const openPermissionsModal = (member) => {
    setPermModalUser(member);
    const roleDefaults = DEFAULT_PERMISSIONS_BY_ROLE[member.role] || DEFAULT_PERMISSIONS_BY_ROLE.staff;
    const existingPerms = member.permissions || {};

    const merged = {};
    PERMISSION_CATEGORIES.forEach((cat) => {
      merged[cat.id] = {};
      cat.permissions.forEach((p) => {
        if (existingPerms[cat.id]?.[p.key] !== undefined) {
          merged[cat.id][p.key] = Boolean(existingPerms[cat.id][p.key]);
        } else if (roleDefaults[cat.id]?.[p.key] !== undefined) {
          merged[cat.id][p.key] = Boolean(roleDefaults[cat.id][p.key]);
        } else {
          merged[cat.id][p.key] = true;
        }
      });
    });
    setMemberPermissions(merged);
  };

  const handleToggleMemberPerm = (categoryId, permKey) => {
    setMemberPermissions((prev) => ({
      ...prev,
      [categoryId]: {
        ...(prev[categoryId] || {}),
        [permKey]: !prev[categoryId]?.[permKey],
      },
    }));
  };

  const handleToggleInvitePerm = (categoryId, permKey) => {
    setInvitePermissions((prev) => ({
      ...prev,
      [categoryId]: {
        ...(prev[categoryId] || {}),
        [permKey]: !prev[categoryId]?.[permKey],
      },
    }));
  };

  const applyPresetToMember = (roleKey) => {
    const template = DEFAULT_PERMISSIONS_BY_ROLE[roleKey] || DEFAULT_PERMISSIONS_BY_ROLE.staff;
    setMemberPermissions(JSON.parse(JSON.stringify(template)));
    toast.info(`Applied ${ROLE_META[roleKey]?.label || roleKey} permission preset`);
  };

  const applyPresetToInvite = (roleKey) => {
    const template = DEFAULT_PERMISSIONS_BY_ROLE[roleKey] || DEFAULT_PERMISSIONS_BY_ROLE.staff;
    setInvitePermissions(JSON.parse(JSON.stringify(template)));
  };

  const handleSavePermissions = async () => {
    if (!permModalUser) return;
    setSavingPermissions(true);
    const targetUid = permModalUser.id;
    try {
      await httpsCallable(functions, "setUserStatus")({
        uid: targetUid,
        permissions: memberPermissions,
      });
      setMembers((prev) =>
        prev.map((m) => (m.id === targetUid ? { ...m, permissions: memberPermissions } : m))
      );
      toast.success(`Permissions updated for ${permModalUser.display_name || permModalUser.email}`);
      setPermModalUser(null);
    } catch (err) {
      console.error("Failed to save permissions:", err);
      toast.error(err.message || "Failed to save permissions");
    } finally {
      setSavingPermissions(false);
    }
  };

  const handleCreateTeamMember = async (e) => {
    e.preventDefault();
    if (!inviteEmail) {
      toast.error("Email is required");
      return;
    }
    if (!autoGeneratePassword && (!customPassword || customPassword.length < 6)) {
      toast.error("Password must be at least 6 characters");
      return;
    }

    setSendingInvite(true);
    try {
      const rawDigits = invitePhone.replace(/\D/g, "");
      let cleanPhone = null;
      if (rawDigits.length > 0) {
        if (rawDigits.length < 7) {
          toast.error("Phone number is too short. Please enter a valid number (at least 7 digits) or leave it blank.");
          setSendingInvite(false);
          return;
        }
        cleanPhone = `+${inviteCountryCode}${rawDigits}`;
      }

      const res = await httpsCallable(functions, "addTeamMember")({
        firstName: inviteFirstName.trim(),
        lastName: inviteLastName.trim(),
        email: inviteEmail.trim(),
        phoneNumber: cleanPhone,
        role: inviteRole,
        agencyId: user?.isPlatformAdmin ? (inviteAgencyId || activeAgencyId) : (user?.agency_id || null),
        assignedSubaccounts: inviteSubAccounts.length > 0 ? inviteSubAccounts : subAccounts.map((a) => a.id),
        permissions: invitePermissions,
        password: autoGeneratePassword ? undefined : customPassword.trim(),
      });

      if (res.data?.success) {
        toast.success(`Team member ${inviteEmail} created successfully!`);
        setCreatedMemberResult(res.data);
        setInviteModalOpen(false);
        // Reset form
        setInviteFirstName("");
        setInviteLastName("");
        setInviteEmail("");
        setInvitePhone("");
        setInviteSubAccounts([]);
        setCustomPassword("");
        setAutoGeneratePassword(true);
        setInvitePermissions(DEFAULT_PERMISSIONS_BY_ROLE.staff);
        setShowInvitePerms(false);
        load();
      } else {
        throw new Error(res.data?.message || "Failed to add member");
      }
    } catch (err) {
      console.error("Failed to add team member:", err);
      toast.error(err.message || "Failed to add team member");
    } finally {
      setSendingInvite(false);
    }
  };

  const copyToClipboard = (text, fieldName) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldName);
    toast.success(`${fieldName} copied to clipboard!`);
    setTimeout(() => setCopiedField(""), 2000);
  };

  // Target agency for this view
  const currentAgencyId = useMemo(() => {
    if (!user?.isPlatformAdmin) {
      return user?.agency_id || null;
    }
    if (selectedAgencyFilter && selectedAgencyFilter !== "all") {
      return selectedAgencyFilter;
    }
    return activeAgencyId || (agencies.length > 0 ? agencies[0].id : null);
  }, [user?.isPlatformAdmin, user?.agency_id, selectedAgencyFilter, activeAgencyId, agencies]);

  // Members scoped to this specific agency (unless platform admin explicitly selects "all")
  const agencyMembers = useMemo(() => {
    if (!currentAgencyId || (user?.isPlatformAdmin && selectedAgencyFilter === "all")) {
      return members;
    }
    return members.filter((m) => m.agency_id === currentAgencyId);
  }, [members, currentAgencyId, user?.isPlatformAdmin, selectedAgencyFilter]);

  // Sub-accounts scoped to this specific agency
  const agencySubAccounts = useMemo(() => {
    if (!currentAgencyId || (user?.isPlatformAdmin && selectedAgencyFilter === "all")) {
      return subAccounts;
    }
    return subAccounts.filter((a) => a.agency_id === currentAgencyId);
  }, [subAccounts, currentAgencyId, user?.isPlatformAdmin, selectedAgencyFilter]);

  const subAccountLookup = useMemo(() => {
    return agencySubAccounts.reduce((acc, curr) => {
      acc[curr.id] = curr.name || curr.id;
      return acc;
    }, {});
  }, [agencySubAccounts]);

  const filteredSubAccountsInModal = useMemo(() => {
    return agencySubAccounts.filter(acc => {
      const q = subAccountSearch.toLowerCase().trim();
      if (!q) return true;
      return (
        acc.name?.toLowerCase().includes(q) ||
        acc.city?.toLowerCase().includes(q) ||
        acc.business_type?.toLowerCase().includes(q)
      );
    });
  }, [agencySubAccounts, subAccountSearch]);

  // Filter members list
  const filteredMembers = useMemo(() => {
    return agencyMembers.filter((m) => {
      const matchesStatus =
        statusFilter === "all" ||
        (statusFilter === "active" && m.status === "active") ||
        (statusFilter === "pending" && m.status === "pending") ||
        (statusFilter === "suspended" && m.status === "suspended");

      const matchesRole = roleFilter === "all" || m.role === roleFilter;

      const q = searchQuery.toLowerCase().trim();
      const matchesSearch =
        !q ||
        m.display_name?.toLowerCase().includes(q) ||
        m.email?.toLowerCase().includes(q) ||
        m.role?.toLowerCase().includes(q);

      return matchesStatus && matchesRole && matchesSearch;
    });
  }, [agencyMembers, statusFilter, roleFilter, searchQuery]);

  const pendingCount = useMemo(() => agencyMembers.filter((m) => m.status === "pending").length, [agencyMembers]);
  const activeCount = useMemo(() => agencyMembers.filter((m) => m.status === "active").length, [agencyMembers]);
  const adminCount = useMemo(
    () => agencyMembers.filter((m) => m.role === "platform_admin" || m.role === "agency_owner").length,
    [agencyMembers]
  );

  if (!isAdmin) {
    return (
      <div className={cn("max-w-7xl mx-auto space-y-6", inSettings ? "pb-12" : "p-6")}>
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-8 text-center text-white shadow-2xl relative overflow-hidden">
          <div className="absolute -top-24 -right-24 w-64 h-64 bg-blue-600/20 rounded-full blur-3xl"></div>
          <AlertCircle className="w-12 h-12 text-amber-400 mx-auto mb-4" />
          <h2 className="text-2xl font-bold tracking-tight">Admin Access Required</h2>
          <p className="text-sm text-slate-400 mt-2 max-w-md mx-auto">
            You are logged in with staff permissions. Only agency administrators can view and manage team member access control.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("max-w-7xl mx-auto space-y-6", inSettings ? "pb-12" : "p-6")}>
      {/* Hero Header Banner */}
      <div className="relative overflow-hidden bg-slate-900 text-white rounded-3xl p-6 md:p-8 shadow-xl border border-slate-800">
        {/* Subtle background glow circles */}
        <div className="absolute -top-16 -right-16 w-64 h-64 bg-blue-600/20 rounded-full blur-3xl pointer-events-none"></div>
        <div className="absolute -bottom-16 -left-16 w-64 h-64 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none"></div>

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-1.5 max-w-2xl">
            <div className="flex items-center gap-2">
              <span className="bg-blue-500/20 text-blue-300 border border-blue-400/30 text-[10px] font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-blue-400" />
                Agency Governance
              </span>
              {pendingCount > 0 && (
                <span className="bg-amber-500/20 text-amber-300 border border-amber-400/30 text-[10px] font-bold px-2.5 py-0.5 rounded-full animate-pulse flex items-center gap-1">
                  <Clock className="w-3 h-3 text-amber-400" />
                  {pendingCount} Pending Approval
                </span>
              )}
            </div>
            <h1 className="text-2xl md:text-3xl font-extrabold tracking-tight text-white">
              Team & Permission Management
            </h1>
            <p className="text-xs md:text-sm text-slate-300 leading-relaxed">
              Control member roles, delegate agency-level view permissions, and assign targeted sub-accounts across your organization.
            </p>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-3 flex-shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={load}
              disabled={loading}
              className="rounded-xl text-xs gap-1.5 h-10 bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700 hover:text-white transition-all"
            >
              <RefreshCw className={cn("w-3.5 h-3.5 text-slate-400", loading && "animate-spin")} />
              Refresh
            </Button>
            <Button
              size="sm"
              onClick={() => {
                setInviteSubAccounts(subAccounts.map((a) => a.id));
                setInviteModalOpen(true);
              }}
              className="rounded-xl text-xs gap-2 h-10 px-5 bg-blue-600 hover:bg-blue-700 text-white shadow-lg font-semibold transition-all border border-blue-500"
            >
              <UserPlus className="w-4 h-4" />
              Invite Team Member
            </Button>
          </div>
        </div>

        {/* View Navigation Tabs */}
        <div className="relative z-10 flex items-center gap-2 mt-8 pt-4 border-t border-slate-800/80 overflow-x-auto">
          {[
            { id: "roster", label: "Team Members Roster", icon: Users, badge: agencyMembers.length },
            { id: "matrix", label: "Sub-Account Access Matrix", icon: Grid, badge: `${agencySubAccounts.length} Accs` },
            { id: "roles", label: "Roles & Permissions", icon: ShieldCheck },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "px-4 py-2.5 rounded-xl text-xs font-semibold transition-all flex items-center gap-2 whitespace-nowrap",
                activeTab === tab.id
                  ? "bg-white/10 text-white shadow-xs border border-white/20"
                  : "text-slate-400 hover:text-slate-200 hover:bg-white/5"
              )}
            >
              <tab.icon className={cn("w-4 h-4", activeTab === tab.id ? "text-blue-400" : "text-slate-400")} />
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span className={cn(
                  "text-[10px] px-2 py-0.2 rounded-full font-bold",
                  activeTab === tab.id ? "bg-blue-500/30 text-blue-200" : "bg-slate-800 text-slate-400"
                )}>
                  {tab.badge}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* Analytics Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs relative overflow-hidden group hover:border-blue-300 transition-all">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total Members</span>
            <div className="w-8 h-8 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">{agencyMembers.length}</span>
            <span className="text-[11px] text-slate-500 font-medium">({adminCount} Admins)</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs relative overflow-hidden group hover:border-emerald-300 transition-all">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Active Status</span>
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">{activeCount}</span>
            <span className="text-[11px] font-semibold text-emerald-600">
              {agencyMembers.length ? Math.round((activeCount / agencyMembers.length) * 100) : 0}% Active
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs relative overflow-hidden group hover:border-amber-300 transition-all">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Pending Approval</span>
            <div className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">{pendingCount}</span>
            {pendingCount > 0 ? (
              <span className="text-[11px] font-bold text-amber-600 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                Needs Review
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">All Approved</span>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200/80 rounded-2xl p-4 shadow-xs relative overflow-hidden group hover:border-indigo-300 transition-all">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Client Accounts</span>
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Building2 className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">{agencySubAccounts.length}</span>
            <span className="text-[11px] text-slate-500">Available</span>
          </div>
        </div>
      </div>

      {/* ERROR MESSAGE IF ANY */}
      {error && (
        <div className="p-4 bg-red-50 border border-red-200 rounded-2xl text-xs text-red-700 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-500 flex-shrink-0" />
            <span>{error}</span>
          </div>
          <Button variant="ghost" size="xs" onClick={() => setError("")} className="text-red-700">Dismiss</Button>
        </div>
      )}

      {/* ================= TAB 1: MEMBERS ROSTER ================= */}
      {activeTab === "roster" && (
        <div className="bg-white border border-slate-200 rounded-3xl shadow-sm overflow-hidden">
          {/* Roster Controls & Filters */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/60 flex flex-col md:flex-row md:items-center justify-between gap-3">
            {/* Search Input */}
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search team by name, email, or role..."
                className="pl-10 text-xs h-10 rounded-xl bg-white border-slate-200 shadow-2xs focus:bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-3 top-3 text-xs text-slate-400 hover:text-slate-600"
                >
                  Clear
                </button>
              )}
            </div>

            {/* Filter Pills */}
            <div className="flex items-center gap-2 flex-wrap">
              {/* Platform Admin Agency Filter */}
              {user?.isPlatformAdmin && agencies.length > 0 && (
                <div className="flex items-center gap-1.5 bg-purple-50 dark:bg-purple-950/40 border border-purple-200 dark:border-purple-800/60 px-2.5 py-1 rounded-xl text-xs">
                  <Shield className="w-3.5 h-3.5 text-purple-600 flex-shrink-0" />
                  <select
                    value={selectedAgencyFilter}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedAgencyFilter(val);
                      if (val !== "all") setActiveAgencyId(val);
                      else setActiveAgencyId(null);
                    }}
                    className="bg-transparent text-xs font-semibold text-purple-900 dark:text-purple-200 outline-none cursor-pointer"
                  >
                    <option value="all">All Agencies ({members.length})</option>
                    {agencies.map((ag) => {
                      const agCount = members.filter(m => m.agency_id === ag.id).length;
                      return (
                        <option key={ag.id} value={ag.id}>
                          🏢 {ag.name} ({agCount})
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              {/* Status filter */}
              <div className="flex items-center bg-slate-200/60 p-1 rounded-xl">
                {[
                  { id: "all", label: "All Status" },
                  { id: "active", label: "Active" },
                  { id: "pending", label: `Pending (${pendingCount})` },
                  { id: "suspended", label: "Suspended" },
                ].map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setStatusFilter(st.id)}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-semibold transition-all",
                      statusFilter === st.id
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-500 hover:text-slate-800"
                    )}
                  >
                    {st.label}
                  </button>
                ))}
              </div>

              {/* Role filter */}
              <div className="flex items-center bg-slate-200/60 p-1 rounded-xl">
                {[
                  { id: "all", label: "All Roles" },
                  { id: "platform_admin", label: "Platform Admin" },
                  { id: "agency_owner", label: "Agency Owner" },
                  { id: "sub_account_admin", label: "Sub-Acct Admin" },
                  { id: "staff", label: "Staff" },
                  { id: "viewer", label: "Viewer" },
                ].map((rf) => (
                  <button
                    key={rf.id}
                    type="button"
                    onClick={() => setRoleFilter(rf.id)}
                    className={cn(
                      "px-2.5 py-1 rounded-lg text-xs font-semibold transition-all",
                      roleFilter === rf.id
                        ? "bg-white text-slate-900 shadow-2xs"
                        : "text-slate-500 hover:text-slate-800"
                    )}
                  >
                    {rf.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Members Data Table */}
          {loading ? (
            <div className="py-24 text-center text-xs text-slate-400 flex flex-col items-center gap-3">
              <RefreshCw className="w-8 h-8 animate-spin text-blue-600" />
              <p className="font-semibold text-slate-600">Loading team members...</p>
            </div>
          ) : filteredMembers.length === 0 ? (
            <div className="py-20 text-center text-xs text-slate-500 space-y-2">
              <Users className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="font-bold text-slate-700 text-sm">No team members match criteria</p>
              <p className="text-slate-400 max-w-sm mx-auto">
                Try adjusting your search terms or filter selections.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100/50 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                    <th className="py-3.5 px-4">Member Info</th>
                    {user?.isPlatformAdmin && <th className="py-3.5 px-4">Agency</th>}
                    <th className="py-3.5 px-4">Role</th>
                    <th className="py-3.5 px-4">Status</th>
                    <th className="py-3.5 px-4">Sub-Account Access</th>
                    <th className="py-3.5 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {filteredMembers.map((m) => {
                    const isSelf = m.id === user?.uid;
                    const isMemberAdmin = m.role === "platform_admin" || m.role === "agency_owner";
                    const roleMeta = ROLE_META[m.role] || ROLE_META.staff;
                    const canEditRole = canGrantOwnerRoles || (!isMemberAdmin && m.role !== "platform_admin");
                    const ownedAccIds = agencySubAccounts.filter((acc) =>
                      acc.owner_uid === m.id ||
                      (acc.owner_email && m.email && acc.owner_email.toLowerCase() === m.email.toLowerCase()) ||
                      (acc.email && m.email && acc.email.toLowerCase() === m.email.toLowerCase())
                    ).map((acc) => acc.id);
                    const effectiveAssigned = Array.from(new Set([...(m.assigned_subaccounts || []), ...ownedAccIds]));
                    const assignedCount = effectiveAssigned.length;
                    const initials = (m.display_name || m.email || "?")[0]?.toUpperCase();

                    return (
                      <tr key={m.id} className="hover:bg-slate-50/90 transition-colors group">
                        {/* Member Info */}
                        <td className="py-4 px-4">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded-2xl bg-blue-600 text-white font-bold text-sm flex items-center justify-center shadow-xs flex-shrink-0">
                              {initials}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-slate-900 text-sm truncate">
                                  {m.display_name || m.email?.split("@")[0]}
                                </span>
                                {isSelf && (
                                  <span className="text-[10px] font-bold bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">
                                    You
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-500 truncate mt-0.5">{m.email}</p>
                            </div>
                          </div>
                        </td>

                        {/* Agency (for Platform Admin) */}
                        {user?.isPlatformAdmin && (
                          <td className="py-4 px-4">
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-purple-100 dark:bg-purple-950/60 text-purple-700 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                              🏢 {agencies.find((ag) => ag.id === m.agency_id)?.name || m.agency_id || "Global"}
                            </span>
                          </td>
                        )}

                        {/* Role */}
                        <td className="py-4 px-4">
                          {canEditRole && !isSelf ? (
                            <select
                              value={m.role}
                              disabled={working === m.id}
                              onChange={(e) => updateStatus(m.id, { role: e.target.value })}
                              className={cn(
                                "text-xs font-bold px-2.5 py-1.5 rounded-xl border outline-none cursor-pointer",
                                roleMeta.style
                              )}
                            >
                              {ROLE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          ) : (
                            <span className={cn(
                              "inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1 rounded-xl border",
                              roleMeta.style
                            )}>
                              {isMemberAdmin && <Shield className="w-3.5 h-3.5" />}
                              {roleMeta.label}
                            </span>
                          )}
                        </td>

                        {/* Status */}
                        <td className="py-4 px-4">
                          {m.status === "active" && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2.5 py-1 rounded-full">
                              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                              Active
                            </span>
                          )}
                          {m.status === "pending" && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-800 bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-full">
                              <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping"></span>
                              Pending Approval
                            </span>
                          )}
                          {m.status === "suspended" && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 px-2.5 py-1 rounded-full">
                              <span className="w-2 h-2 rounded-full bg-red-500"></span>
                              Suspended
                            </span>
                          )}
                        </td>

                        {/* Sub-account Access */}
                        <td className="py-4 px-4">
                          {isMemberAdmin ? (
                            <span className="text-xs font-semibold text-purple-700 bg-purple-50 px-2.5 py-1 rounded-lg border border-purple-200">
                              All Sub-Accounts (Admin Access)
                            </span>
                          ) : assignedCount > 0 ? (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {effectiveAssigned.slice(0, 2).map((accId) => (
                                <span key={accId} className="bg-slate-100 text-slate-700 border border-slate-200 px-2 py-0.5 rounded-md text-xs font-medium truncate max-w-[120px]">
                                  {subAccountLookup[accId] || accId}
                                </span>
                              ))}
                              {assignedCount > 2 && (
                                <span className="text-[10px] font-bold text-slate-600 bg-slate-200 px-1.5 py-0.5 rounded-md">
                                  +{assignedCount - 2} more
                                </span>
                              )}
                              <button
                                type="button"
                                onClick={() => openAssignModal(m)}
                                className="text-xs text-blue-600 hover:text-blue-800 font-bold ml-1 hover:underline"
                              >
                                Edit
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                                Zero Assigned
                              </span>
                              {m.status !== "pending" && (
                                <Button
                                  size="xs"
                                  variant="outline"
                                  onClick={() => openAssignModal(m)}
                                  className="h-7 text-xs text-blue-600 border-blue-200 hover:bg-blue-50 font-semibold px-2 rounded-lg"
                                >
                                  + Assign
                                </Button>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Action Menu */}
                        <td className="py-4 px-4 text-right whitespace-nowrap">
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => openPermissionsModal(m)}
                            className="h-8 px-2.5 text-xs text-indigo-700 bg-indigo-50/60 hover:bg-indigo-100/80 border-indigo-200 rounded-xl font-semibold gap-1 inline-flex mr-1.5 transition-colors"
                          >
                            <Shield className="w-3.5 h-3.5 text-indigo-600" />
                            Permissions
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="sm" className="h-8 w-8 p-0 rounded-xl hover:bg-slate-200/80">
                                <MoreVertical className="w-4 h-4 text-slate-500" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56 p-1.5 rounded-2xl text-xs shadow-xl border-slate-200">
                              <DropdownMenuLabel className="font-bold text-[10px] text-slate-400 uppercase tracking-wider px-2 py-1">
                                User Governance
                              </DropdownMenuLabel>
                              <DropdownMenuSeparator />

                              {/* Feature Permissions */}
                              <DropdownMenuItem
                                onClick={() => openPermissionsModal(m)}
                                className="cursor-pointer text-indigo-700 font-semibold focus:bg-indigo-50 rounded-xl py-2"
                              >
                                <Shield className="w-4 h-4 mr-2 text-indigo-600" />
                                Feature Permissions
                              </DropdownMenuItem>

                              {/* Approve */}
                              {m.status === "pending" && (
                                <DropdownMenuItem
                                  onClick={() => updateStatus(m.id, { status: "active" })}
                                  className="cursor-pointer text-emerald-700 font-bold focus:bg-emerald-50 rounded-xl py-2"
                                >
                                  <UserCheck className="w-4 h-4 mr-2 text-emerald-600" />
                                  Approve Member Account
                                </DropdownMenuItem>
                              )}

                              {/* Assign Subaccounts */}
                              {!isMemberAdmin && m.status !== "pending" && (
                                <DropdownMenuItem
                                  onClick={() => openAssignModal(m)}
                                  className="cursor-pointer text-blue-700 font-semibold focus:bg-blue-50 rounded-xl py-2"
                                >
                                  <Building2 className="w-4 h-4 mr-2 text-blue-600" />
                                  Assign Sub-Accounts ({assignedCount})
                                </DropdownMenuItem>
                              )}

                              <DropdownMenuSeparator />

                              {/* Suspend / Reinstate */}
                              {m.status === "active" && !isSelf && (
                                <DropdownMenuItem
                                  onClick={() => updateStatus(m.id, { status: "suspended" })}
                                  className="cursor-pointer text-red-600 font-medium focus:bg-red-50 rounded-xl py-2"
                                >
                                  <UserX className="w-4 h-4 mr-2" />
                                  Suspend Account Access
                                </DropdownMenuItem>
                              )}

                              {m.status === "suspended" && (
                                <DropdownMenuItem
                                  onClick={() => updateStatus(m.id, { status: "active" })}
                                  className="cursor-pointer text-emerald-600 font-medium focus:bg-emerald-50 rounded-xl py-2"
                                >
                                  <CheckCircle2 className="w-4 h-4 mr-2" />
                                  Reinstate Member
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 2: SUB-ACCOUNT MATRIX ================= */}
      {activeTab === "matrix" && (
        <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-slate-200 pb-4">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Grid className="w-4 h-4 text-blue-600" />
                Sub-Account Permission Matrix
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Click any cell to grant or revoke specific sub-account access for staff members in real time.
              </p>
            </div>
          </div>

          {agencySubAccounts.length === 0 ? (
            <p className="text-xs text-slate-400 py-12 text-center">No sub-accounts exist to assign.</p>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-2xl">
              <table className="w-full text-left border-collapse min-w-[700px]">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                    <th className="py-3 px-4 min-w-[200px] sticky left-0 bg-slate-50 z-10 border-r border-slate-200">
                      Team Member
                    </th>
                    {agencySubAccounts.map((acc) => (
                      <th key={acc.id} className="py-3 px-4 text-center min-w-[140px] truncate">
                        {acc.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {agencyMembers.map((m) => {
                    const isMemberAdmin = m.role === "platform_admin" || m.role === "agency_owner";
                    return (
                      <tr key={m.id} className="hover:bg-slate-50/60">
                        {/* Member Column */}
                        <td className="py-3 px-4 font-bold text-slate-900 sticky left-0 bg-white group-hover:bg-slate-50/60 z-10 border-r border-slate-200 truncate">
                          <div className="flex items-center gap-2">
                            <span className="truncate">{m.display_name || m.email}</span>
                            {isMemberAdmin && (
                              <span className="text-[10px] bg-purple-100 text-purple-700 px-1.5 py-0.2 rounded font-bold">
                                Admin
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Sub-account matrix cells */}
                        {agencySubAccounts.map((acc) => {
                          const isOwnerOfThis =
                            acc.owner_uid === m.id ||
                            (acc.owner_email && m.email && acc.owner_email.toLowerCase() === m.email.toLowerCase()) ||
                            (acc.email && m.email && acc.email.toLowerCase() === m.email.toLowerCase());
                          const isAssigned = isMemberAdmin || isOwnerOfThis || (m.assigned_subaccounts || []).includes(acc.id);

                          return (
                            <td key={acc.id} className="py-3 px-4 text-center">
                              {isMemberAdmin ? (
                                <span className="text-[10px] text-purple-600 font-bold bg-purple-50 px-2 py-1 rounded-md border border-purple-200">
                                  Full (Admin)
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleMatrixAssignment(m, acc.id)}
                                  className={cn(
                                    "p-1.5 rounded-lg border transition-all inline-flex items-center gap-1 text-xs font-semibold",
                                    isAssigned
                                      ? "bg-blue-600 text-white border-blue-600 shadow-2xs hover:bg-blue-700"
                                      : "bg-slate-50 text-slate-400 border-slate-200 hover:border-slate-400 hover:text-slate-600"
                                  )}
                                  title={isAssigned ? `Click to revoke access to ${acc.name}` : `Click to assign access to ${acc.name}`}
                                >
                                  {isAssigned ? (
                                    <>
                                      <CheckSquare className="w-4 h-4 text-white" />
                                      <span>Assigned</span>
                                    </>
                                  ) : (
                                    <>
                                      <Square className="w-4 h-4 text-slate-400" />
                                      <span>No Access</span>
                                    </>
                                  )}
                                </button>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ================= TAB 3: ROLES & GOVERNANCE ================= */}
      {activeTab === "roles" && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-purple-100 text-purple-700 flex items-center justify-center">
              <Shield className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Platform Admin</h3>
              <p className="text-xs text-slate-500 mt-1">Entire platform. The only role that crosses agency boundaries.</p>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-purple-600" /> Create, suspend, delete agencies</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-purple-600" /> Full access to every agency's data</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-purple-600" /> Manage platform users & roles</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-purple-600" /> Platform settings & audit logs</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
              <Building2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Agency Owner</h3>
              <p className="text-xs text-slate-500 mt-1">Full control of their own agency only - never another agency's data.</p>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-indigo-600" /> Full access to all sub-accounts in their agency</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-indigo-600" /> Invite, assign roles, suspend agency members</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-indigo-600" /> Manage agency billing & settings</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> Blocked from every other agency</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Sub-Account Admin</h3>
              <p className="text-xs text-slate-500 mt-1">Full admin of only their assigned sub-account(s).</p>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-blue-600" /> Invite/remove staff on assigned sub-accounts</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-blue-600" /> Assign roles & permissions within the sub-account</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-blue-600" /> Full CRM access on assigned sub-accounts</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> Cannot create sub-accounts or manage the agency</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-slate-100 text-slate-700 flex items-center justify-center">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Staff</h3>
              <p className="text-xs text-slate-500 mt-1">Permission-based access to assigned sub-account(s), not full-admin.</p>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-slate-700" /> Create & edit contacts, conversations, opportunities</li>
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-slate-700" /> 2-way conversations & dialer</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> No delete access unless explicitly granted</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> No team, billing, or settings access</li>
            </ul>
          </div>

          <div className="bg-white border border-slate-200 rounded-3xl p-6 shadow-sm space-y-4">
            <div className="w-10 h-10 rounded-2xl bg-amber-100 text-amber-700 flex items-center justify-center">
              <Eye className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900">Viewer</h3>
              <p className="text-xs text-slate-500 mt-1">Simple read-only role for assigned sub-account(s).</p>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 pt-2 border-t border-slate-100">
              <li className="flex items-center gap-2"><Check className="w-4 h-4 text-amber-600" /> View dashboard, contacts, conversations, opportunities, reports</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> No create, edit, delete, or send</li>
              <li className="flex items-center gap-2 text-slate-400"><Lock className="w-3.5 h-3.5" /> No staff or settings management</li>
            </ul>
          </div>
        </div>
      )}


      {/* Add Team Member Dialog */}
      <Dialog open={inviteModalOpen} onOpenChange={setInviteModalOpen}>
        <DialogContent className="max-w-xl rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-extrabold text-slate-900 flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center">
                <UserPlus className="w-5 h-5" />
              </div>
              Add New Team Member
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Create an account with instant credentials and automatically email them their login details.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateTeamMember} className="space-y-4 py-2">
            {user?.isPlatformAdmin && agencies.length > 0 && (
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Assign to Agency *</label>
                <select
                  value={inviteAgencyId}
                  onChange={(e) => setInviteAgencyId(e.target.value)}
                  className="w-full h-10 px-3 text-xs rounded-xl border border-slate-200 bg-white"
                >
                  {agencies.map((ag) => (
                    <option key={ag.id} value={ag.id}>
                      {ag.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Name Fields */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">First Name</label>
                <Input
                  type="text"
                  placeholder="Jane"
                  value={inviteFirstName}
                  onChange={(e) => setInviteFirstName(e.target.value)}
                  className="text-xs rounded-xl h-10 border-slate-200"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700">Last Name</label>
                <Input
                  type="text"
                  placeholder="Doe"
                  value={inviteLastName}
                  onChange={(e) => setInviteLastName(e.target.value)}
                  className="text-xs rounded-xl h-10 border-slate-200"
                />
              </div>
            </div>

            {/* Email & Phone */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                  <Mail className="w-3.5 h-3.5 text-slate-400" />
                  Email Address *
                </label>
                <Input
                  required
                  type="email"
                  placeholder="colleague@company.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="text-xs rounded-xl h-10 border-slate-200"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  Phone (for OTP Login)
                </label>
                <div className="flex gap-2">
                  <select
                    value={inviteCountryCode}
                    onChange={(e) => setInviteCountryCode(e.target.value)}
                    className="w-24 h-10 px-2 text-xs rounded-xl border border-slate-200 bg-white"
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.flag} +{c.code}
                      </option>
                    ))}
                  </select>
                  <Input
                    type="tel"
                    placeholder="9876543210"
                    value={invitePhone}
                    onChange={(e) => setInvitePhone(e.target.value)}
                    className="text-xs rounded-xl h-10 border-slate-200 flex-1"
                  />
                </div>
              </div>
            </div>

            {/* Role Selection */}
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                <Shield className="w-3.5 h-3.5 text-slate-400" />
                Team Role *
              </label>
              <div className="grid grid-cols-2 gap-2">
                {ROLE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setInviteRole(opt.value);
                      applyPresetToInvite(opt.value);
                    }}
                    className={cn(
                      "p-3 rounded-xl border text-left transition-all",
                      inviteRole === opt.value
                        ? "border-blue-600 bg-blue-50/60 ring-2 ring-blue-500/20"
                        : "border-slate-200 hover:bg-slate-50"
                    )}
                  >
                    <p className="text-xs font-bold text-slate-900">{opt.label}</p>
                    <p className="text-[10px] text-slate-500 mt-0.5">{(ROLE_META[opt.value] || {}).hint || ""}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Sub-Account Assignments */}
            {subAccounts.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-slate-700 flex items-center gap-1">
                    <Building2 className="w-3.5 h-3.5 text-slate-400" />
                    Sub-Account Access
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      if (inviteSubAccounts.length === subAccounts.length) {
                        setInviteSubAccounts([]);
                      } else {
                        setInviteSubAccounts(subAccounts.map((a) => a.id));
                      }
                    }}
                    className="text-[11px] text-blue-600 font-bold hover:underline"
                  >
                    {inviteSubAccounts.length === subAccounts.length ? "Deselect All" : "Select All"}
                  </button>
                </div>
                <div className="max-h-32 overflow-y-auto border border-slate-200 rounded-xl p-2 divide-y divide-slate-100">
                  {subAccounts.map((acc) => {
                    const isChecked = inviteSubAccounts.includes(acc.id);
                    return (
                      <label
                        key={acc.id}
                        className="flex items-center gap-2.5 p-2 text-xs hover:bg-slate-50 rounded-lg cursor-pointer select-none"
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            setInviteSubAccounts((prev) =>
                              isChecked ? prev.filter((id) => id !== acc.id) : [...prev, acc.id]
                            );
                          }}
                          className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500"
                        />
                        <span className="font-medium text-slate-800 truncate">{acc.name}</span>
                        {acc.city && <span className="text-[10px] text-slate-400">({acc.city})</span>}
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Password Configuration */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2.5">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoGeneratePassword}
                  onChange={(e) => setAutoGeneratePassword(e.target.checked)}
                  className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500"
                />
                <span>Auto-generate secure temporary password (Recommended)</span>
              </label>

              {!autoGeneratePassword && (
                <div className="space-y-1 pt-1">
                  <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1">
                    <Key className="w-3 h-3 text-slate-400" />
                    Custom Password (min 6 characters) *
                  </label>
                  <Input
                    type="text"
                    placeholder="Enter temporary password"
                    value={customPassword}
                    onChange={(e) => setCustomPassword(e.target.value)}
                    className="text-xs rounded-xl h-9 border-slate-300 bg-white"
                  />
                </div>
              )}
            </div>

            {/* Expandable Feature Permissions Accordion */}
            <div className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/50">
              <button
                type="button"
                onClick={() => setShowInvitePerms(!showInvitePerms)}
                className="w-full p-3.5 flex items-center justify-between text-left hover:bg-slate-100/70 transition-colors"
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center">
                    <Sliders className="w-4 h-4" />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-slate-900">Custom Feature Permissions (Optional)</p>
                    <p className="text-[10px] text-slate-500">
                      Calling, Messaging, Contacts, Appointments, Deals & Automations
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-100 text-blue-700">
                    Preset: {ROLE_META[inviteRole]?.label || inviteRole}
                  </span>
                  {showInvitePerms ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
                </div>
              </button>

              {showInvitePerms && (
                <div className="p-4 pt-2 border-t border-slate-200 bg-white space-y-4 max-h-72 overflow-y-auto">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                    <p className="text-[11px] text-slate-500">
                      Fine-tune individual permissions for this member:
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => applyPresetToInvite("sub_account_admin")}
                        className="text-[10px] font-semibold text-blue-600 hover:text-blue-800 bg-blue-50 px-2 py-0.5 rounded"
                      >
                        Grant All
                      </button>
                      <button
                        type="button"
                        onClick={() => applyPresetToInvite("viewer")}
                        className="text-[10px] font-semibold text-slate-600 hover:text-slate-800 bg-slate-100 px-2 py-0.5 rounded"
                      >
                        Read Only
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {PERMISSION_CATEGORIES.map((cat) => {
                      const Icon = cat.icon;
                      return (
                        <div key={cat.id} className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2">
                          <div className="flex items-center gap-2">
                            <div className={cn("w-6 h-6 rounded-lg flex items-center justify-center border", cat.color)}>
                              <Icon className="w-3.5 h-3.5" />
                            </div>
                            <div>
                              <h4 className="text-xs font-bold text-slate-900">{cat.title}</h4>
                              <p className="text-[9px] text-slate-500 leading-tight">{cat.description}</p>
                            </div>
                          </div>

                          <div className="space-y-1.5 pt-1 border-t border-slate-100">
                            {cat.permissions.map((perm) => {
                              const isEnabled = Boolean(invitePermissions?.[cat.id]?.[perm.key]);
                              return (
                                <label
                                  key={perm.key}
                                  className="flex items-center justify-between p-1.5 rounded-lg hover:bg-white text-xs cursor-pointer select-none transition-colors"
                                >
                                  <div className="pr-2">
                                    <p className="text-[11px] font-semibold text-slate-800">{perm.label}</p>
                                    <p className="text-[9px] text-slate-400">{perm.description}</p>
                                  </div>
                                  <input
                                    type="checkbox"
                                    checked={isEnabled}
                                    onChange={() => handleToggleInvitePerm(cat.id, perm.key)}
                                    className="w-4 h-4 rounded text-blue-600 border-slate-300 focus:ring-blue-500 shrink-0"
                                  />
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3 bg-blue-50/70 border border-blue-200/80 rounded-2xl flex items-start gap-2 text-[11px] text-blue-800">
              <Sparkles className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
              <span>
                A branded welcome email containing their login email, password, and instructions for password/OTP login will be automatically dispatched to their inbox.
              </span>
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setInviteModalOpen(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={sendingInvite}
                className="rounded-xl text-xs bg-blue-600 hover:bg-blue-700 text-white font-semibold gap-1.5 shadow-sm"
              >
                {sendingInvite ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Adding Member...
                  </>
                ) : (
                  <>
                    <UserPlus className="w-4 h-4" />
                    Add Member & Send Credentials
                  </>
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Created Member Credentials Modal */}
      <Dialog
        open={Boolean(createdMemberResult)}
        onOpenChange={(open) => !open && setCreatedMemberResult(null)}
      >
        <DialogContent className="max-w-md rounded-3xl p-6 shadow-2xl">
          <DialogHeader>
            <div className="w-12 h-12 rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto mb-2">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <DialogTitle className="text-xl font-extrabold text-slate-900 text-center">
              Team Member Added!
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 text-center mt-1">
              {createdMemberResult?.emailSent ? (
                <span className="text-emerald-700 font-medium">
                  A welcome email with login credentials has been sent to{" "}
                  <strong>{createdMemberResult?.member?.email}</strong>.
                </span>
              ) : (
                <span className="text-amber-800 font-medium leading-relaxed block bg-amber-50 border border-amber-200 rounded-xl p-3 text-left">
                  <strong>Account created successfully!</strong>
                  <br />
                  <span className="text-amber-700">
                    {/verified Sender Identity/i.test(createdMemberResult?.emailError || "")
                      ? "Note: The welcome email could not be delivered because your SendGrid 'From' email is not yet verified in SendGrid. Please share the credentials below directly with the user, and verify your sender email in SendGrid & Settings → Email Services."
                      : `Note: Email delivery notice (${createdMemberResult?.emailError || "Email service pending"}). Please share the credentials below directly with the user.`}
                  </span>
                </span>
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 my-3">
            {/* Credentials Card */}
            <div className="p-4 bg-slate-900 text-white rounded-2xl space-y-3 border border-slate-800">
              <div className="flex items-center justify-between pb-2 border-b border-slate-800">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Account Login Credentials
                </span>
                <span className="text-[10px] bg-blue-500/20 text-blue-300 font-bold px-2 py-0.5 rounded-full border border-blue-400/30 uppercase">
                  {createdMemberResult?.member?.role || "Staff"}
                </span>
              </div>

              {/* Email */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] text-slate-400">Login Email</p>
                  <p className="text-xs font-mono font-bold text-white truncate max-w-[220px]">
                    {createdMemberResult?.member?.email}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(createdMemberResult?.member?.email, "Email")}
                  className="h-8 px-2.5 text-xs rounded-xl bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                >
                  {copiedField === "Email" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span className="ml-1 text-[11px]">{copiedField === "Email" ? "Copied" : "Copy"}</span>
                </Button>
              </div>

              {/* Password */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] text-slate-400">Temporary Password</p>
                  <p className="text-xs font-mono font-bold text-blue-400">
                    {createdMemberResult?.tempPassword}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(createdMemberResult?.tempPassword, "Password")}
                  className="h-8 px-2.5 text-xs rounded-xl bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                >
                  {copiedField === "Password" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span className="ml-1 text-[11px]">{copiedField === "Password" ? "Copied" : "Copy"}</span>
                </Button>
              </div>

              {/* Login URL */}
              <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-800/80">
                <div>
                  <p className="text-[10px] text-slate-400">Login URL</p>
                  <p className="text-xs text-slate-300 font-mono">
                    {window.location.origin}/login
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(`${window.location.origin}/login`, "Login URL")}
                  className="h-8 px-2.5 text-xs rounded-xl bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700"
                >
                  {copiedField === "Login URL" ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  <span className="ml-1 text-[11px]">{copiedField === "Login URL" ? "Copied" : "Copy"}</span>
                </Button>
              </div>
            </div>

            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600 space-y-1">
              <p className="font-bold text-slate-800">Login Support:</p>
              <p>The user can log in immediately using the <strong>Password</strong> above, or via <strong>OTP</strong> using their registered phone/email.</p>
            </div>
          </div>

          <DialogFooter className="pt-1">
            <Button
              onClick={() => setCreatedMemberResult(null)}
              className="w-full rounded-xl text-xs bg-slate-900 hover:bg-slate-800 text-white font-bold h-10"
            >
              Done & View Roster
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sub-Account Assignment Modal */}
      <Dialog open={Boolean(assignModalUser)} onOpenChange={(isOpen) => !isOpen && setAssignModalUser(null)}>
        <DialogContent className="max-w-xl rounded-3xl max-h-[85vh] flex flex-col p-0 overflow-hidden shadow-2xl">
          <DialogHeader className="p-6 pb-4 border-b border-slate-200 bg-slate-50">
            <DialogTitle className="text-base font-bold flex items-center gap-2.5 text-slate-900">
              <div className="w-8 h-8 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center">
                <Building2 className="w-4 h-4" />
              </div>
              Assign Sub-Accounts
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500 mt-1">
              Select which sub-accounts <strong className="text-slate-900">{assignModalUser?.display_name || assignModalUser?.email}</strong> can access.
            </DialogDescription>
          </DialogHeader>

          <div className="p-5 space-y-4 flex-1 overflow-hidden flex flex-col">
            {/* Search & Bulk Select Controls */}
            <div className="flex items-center justify-between gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
                <Input
                  value={subAccountSearch}
                  onChange={(e) => setSubAccountSearch(e.target.value)}
                  placeholder="Search sub-accounts..."
                  className="pl-9 text-xs h-9 rounded-xl border-slate-200"
                />
              </div>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <Button type="button" size="sm" variant="outline" onClick={selectAllSubAccounts} className="text-xs h-9 rounded-xl">
                  Select All
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={deselectAllSubAccounts} className="text-xs h-9 rounded-xl">
                  Clear
                </Button>
              </div>
            </div>

            {/* Selected Count Indicator */}
            <div className="flex items-center justify-between text-xs text-slate-500 px-1">
              <span className="font-medium">{selectedSubAccountIds.length} of {subAccounts.length} locations assigned</span>
              {selectedSubAccountIds.length === 0 && (
                <span className="text-amber-600 font-bold bg-amber-50 px-2 py-0.5 rounded border border-amber-200">Zero access</span>
              )}
            </div>

            {/* Accounts Checklist */}
            <div className="flex-1 overflow-y-auto border border-slate-200 rounded-2xl divide-y divide-slate-100 max-h-72">
              {filteredSubAccountsInModal.map((acc) => {
                const isSelected = selectedSubAccountIds.includes(acc.id);
                return (
                  <div
                    key={acc.id}
                    onClick={() => toggleSubAccountSelection(acc.id)}
                    className={cn(
                      "flex items-center gap-3.5 p-3.5 text-xs cursor-pointer transition-colors hover:bg-slate-50 select-none",
                      isSelected ? "bg-blue-50/80" : ""
                    )}
                  >
                    <div className={cn(
                      "w-5 h-5 rounded-lg border flex items-center justify-center transition-colors flex-shrink-0",
                      isSelected ? "bg-blue-600 border-blue-600 text-white shadow-2xs" : "border-slate-300 bg-white"
                    )}>
                      {isSelected && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                    </div>
                    <div className="w-8 h-8 bg-blue-100 rounded-xl flex items-center justify-center font-bold text-blue-700 uppercase text-xs flex-shrink-0">
                      {acc.name?.[0] || "A"}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-slate-900 truncate">{acc.name}</p>
                      <p className="text-[11px] text-slate-400 truncate">
                        {[acc.city, acc.business_type].filter(Boolean).join(" • ") || "Sub Account Location"}
                      </p>
                    </div>
                    {isSelected && (
                      <span className="text-[10px] bg-blue-600 text-white font-bold px-2.5 py-0.5 rounded-full">
                        Assigned
                      </span>
                    )}
                  </div>
                );
              })}

              {filteredSubAccountsInModal.length === 0 && (
                <div className="p-8 text-center text-xs text-slate-400">
                  No sub-accounts match "{subAccountSearch}"
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="p-4 border-t border-slate-200 bg-slate-50 flex sm:justify-between items-center gap-2">
            <p className="text-xs font-medium text-slate-500">
              {selectedSubAccountIds.length} location{selectedSubAccountIds.length !== 1 ? "s" : ""} selected
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setAssignModalUser(null)} className="rounded-xl text-xs">
                Cancel
              </Button>
              <Button size="sm" onClick={handleSaveAssignments} disabled={savingAssignments} className="rounded-xl text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-xs">
                {savingAssignments ? "Saving..." : "Save Assignments"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dedicated Member Permissions Modal */}
      <Dialog open={Boolean(permModalUser)} onOpenChange={(isOpen) => !isOpen && setPermModalUser(null)}>
        <DialogContent className="max-w-3xl rounded-3xl max-h-[90vh] flex flex-col p-0 overflow-hidden shadow-2xl">
          <DialogHeader className="p-6 pb-4 border-b border-slate-200 bg-slate-50">
            <div className="flex items-center justify-between">
              <DialogTitle className="text-base font-bold flex items-center gap-2.5 text-slate-900">
                <div className="w-9 h-9 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <span>Feature Permissions</span>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="text-xs font-medium text-slate-600">
                      {permModalUser?.display_name || permModalUser?.email}
                    </span>
                    <span className={cn(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full border",
                      ROLE_META[permModalUser?.role]?.style || "bg-slate-100 text-slate-700"
                    )}>
                      {ROLE_META[permModalUser?.role]?.label || permModalUser?.role}
                    </span>
                  </div>
                </div>
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-slate-500 mt-2">
              Enable or disable specific features (browser calling, 2-way messaging, contact editing, calendar booking, deal pipelines, and automations) for this user.
            </DialogDescription>

            {/* Quick Presets Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-200">
              <span className="text-xs font-bold text-slate-600 flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                Quick Role Presets:
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => applyPresetToMember("sub_account_admin")}
                  className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 hover:bg-indigo-100 transition-colors border border-indigo-200"
                >
                  Full Access (Admin)
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetToMember("staff")}
                  className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 hover:bg-slate-200 transition-colors border border-slate-200"
                >
                  Standard Staff
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetToMember("viewer")}
                  className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 hover:bg-amber-100 transition-colors border border-amber-200"
                >
                  Read-Only (Viewer)
                </button>
              </div>
            </div>
          </DialogHeader>

          {/* Category Cards Grid */}
          <div className="p-6 space-y-4 flex-1 overflow-y-auto">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {PERMISSION_CATEGORIES.map((cat) => {
                const Icon = cat.icon;
                return (
                  <div
                    key={cat.id}
                    className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50 hover:bg-slate-50 transition-colors space-y-3"
                  >
                    <div className="flex items-center gap-2.5">
                      <div className={cn("w-8 h-8 rounded-xl flex items-center justify-center border shadow-2xs", cat.color)}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="text-xs font-bold text-slate-900">{cat.title}</h4>
                        <p className="text-[10px] text-slate-500">{cat.description}</p>
                      </div>
                    </div>

                    <div className="space-y-2 pt-2 border-t border-slate-200">
                      {cat.permissions.map((perm) => {
                        const isChecked = Boolean(memberPermissions?.[cat.id]?.[perm.key]);
                        return (
                          <div
                            key={perm.key}
                            onClick={() => handleToggleMemberPerm(cat.id, perm.key)}
                            className={cn(
                              "flex items-center justify-between p-2.5 rounded-xl border transition-all cursor-pointer select-none",
                              isChecked
                                ? "bg-white border-blue-300 shadow-2xs"
                                : "bg-white/60 border-slate-200/60 opacity-60 hover:opacity-100"
                            )}
                          >
                            <div className="pr-3">
                              <p className={cn("text-xs font-bold", isChecked ? "text-slate-900" : "text-slate-500")}>
                                {perm.label}
                              </p>
                              <p className="text-[10px] text-slate-400 leading-snug">{perm.description}</p>
                            </div>
                            <div className={cn(
                              "w-5 h-5 rounded-md border flex items-center justify-center transition-colors flex-shrink-0",
                              isChecked ? "bg-blue-600 border-blue-600 text-white shadow-2xs" : "border-slate-300 bg-white"
                            )}>
                              {isChecked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <DialogFooter className="p-4 border-t border-slate-200 bg-slate-50 flex sm:justify-between items-center gap-2">
            <p className="text-xs text-slate-500">
              Permissions take effect immediately for this member.
            </p>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPermModalUser(null)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSavePermissions}
                disabled={savingPermissions}
                className="rounded-xl text-xs gap-1.5 bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-xs"
              >
                {savingPermissions ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    Saving...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    Save Permissions
                  </>
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
