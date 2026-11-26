import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import {
  Users, UserCheck, Eye, Search, Check, Shield, Building2,
  RefreshCw, MoreVertical, UserPlus, AlertCircle,
  ShieldCheck, Clock, UserX, Copy, CheckCircle2, Lock, KeyRound,
  Mail, PhoneCall, MessageSquare, Calendar, TrendingUp, Zap, ChevronDown, ChevronUp, Trash2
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
import { Page, PageHeader, PageTabs, Segmented, Section, StatCard, StatGrid, EmptyState, StatusPill, Toolbar } from "@/components/app/kit";
import { functions, db } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";
import { collection, getDocs, query, where } from "firebase/firestore";
import { toast } from "sonner";
import AccessRequestsPanel from "@/components/access/AccessRequestsPanel";
import { confirmAction } from "@/components/app/confirm";
import { deleteStaffLogin } from "@/lib/dataRightsApi";
import { sendResetLink } from "@/components/auth/sendResetLink";
import ResetReadiness from "@/components/auth/ResetReadiness";

// Keyboard activation for non-button clickable containers (Enter / Space).
const onKeyActivate = (handler) => (e) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    handler(e);
  }
};

const PERMISSION_CATEGORIES = [
  {
    id: "calling",
    title: "Calling & Phone System",
    description: "In-browser VoIP calling, incoming ring, and call recordings",
    icon: PhoneCall,
    color: "text-emerald-300 bg-emerald-500/10 border-emerald-500/30",
    permissions: [
      // One switch for both directions: the server checks the same permission to place a call and to ring this
      // person's browser (twilioVoice / voiceWebhooks). "Receive Inbound Calls" was never read and was removed.
      { key: "make_calls", label: "Make & Receive Calls", description: "Place browser calls via the dialer and ring this person's browser on incoming calls" },
      { key: "recordings", label: "Access Call Recordings", description: "Open the Call Recordings page to listen to and download recordings and voicemails (only admins can delete)" },
    ],
  },
  {
    id: "conversations",
    title: "Messaging & 2-Way Inbox",
    description: "SMS, WhatsApp, and 2-way conversation threads",
    icon: MessageSquare,
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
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
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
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
    color: "text-amber-300 bg-amber-500/10 border-amber-500/30",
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
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
    permissions: [
      { key: "view", label: "View Pipelines", description: "View opportunity boards and deal stages" },
      { key: "edit", label: "Create & Update Deals", description: "Move deal stages and change deal values" },
      { key: "delete", label: "Delete Deals", description: "Remove deals from sales pipelines" },
    ],
  },
  {
    id: "marketing",
    title: "Marketing",
    description: "Campaigns, email templates, and other marketing tools (workflows are set per sub-account in My Staff)",
    icon: Zap,
    color: "text-rose-300 bg-rose-500/10 border-rose-500/30",
    permissions: [
      { key: "view", label: "View Marketing", description: "Open the Marketing pages" },
      { key: "edit", label: "Edit & Send Campaigns", description: "Create, change and send campaigns" },
    ],
  },
];

const DEFAULT_PERMISSIONS_BY_ROLE = {
  platform_admin: {
    calling: { make_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  agency_owner: {
    calling: { make_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  sub_account_admin: {
    calling: { make_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
  staff: {
    calling: { make_calls: true, recordings: false },
    conversations: { view: true, send: true, delete: false },
    contacts: { view: true, create: true, edit: true, delete: false, export_import: true },
    calendars: { view: true, book: true, delete: false },
    opportunities: { view: true, edit: true, delete: false },
    marketing: { view: true, edit: false },
  },
  viewer: {
    calling: { make_calls: false, recordings: false },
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

const selectCls =
  "h-8 cursor-pointer rounded-lg border border-line-2 bg-surface-3 px-2.5 text-[12.5px] text-ink-2 transition-colors hover:border-line-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:opacity-50";
/**
 * The agency co-owner role is "agency_owner" everywhere the backend checks it (functions/src/lib/guard.js,
 * firestore.rules). Older docs carry "agency_admin" / "admin" / "owner", which guard.js still accepts;
 * show and treat those as Agency Owner here too.
 */
const OWNER_ROLE_ALIASES = new Set(["agency_owner", "agency_admin", "admin", "owner"]);
const normalizeRole = (role) => (OWNER_ROLE_ALIASES.has(role) ? "agency_owner" : role || "staff");

const roleChipCls =
  "inline-flex items-center gap-1 rounded-md border border-line-2 bg-surface-3 px-2 py-0.5 text-[12px] font-medium text-ink-2";
const fieldLabel = "block text-[12.5px] font-medium text-ink-2";
const checkboxCls = "h-4 w-4 flex-shrink-0 cursor-pointer rounded border-line-2 bg-surface-3 accent-[#2563eb]";

const ROLE_GUIDE = [
  {
    title: "Platform Admin",
    icon: Shield,
    summary: "The whole platform. The only role that crosses agency boundaries.",
    can: ["Create, suspend and delete agencies", "Full access to every agency's data", "Manage platform users and roles", "Platform settings and audit logs"],
    cannot: [],
  },
  {
    title: "Agency Owner",
    icon: Building2,
    summary: "Full control of their own agency, never another agency's data.",
    can: ["Full access to all sub-accounts in their agency", "Invite members, assign roles, suspend members", "Manage agency billing and settings"],
    cannot: ["No access to other agencies"],
  },
  {
    title: "Sub-Account Admin",
    icon: UserCheck,
    summary: "Full admin of their assigned sub-accounts only.",
    can: ["Invite and remove staff on assigned sub-accounts", "Assign roles and permissions in the sub-account", "Full CRM access on assigned sub-accounts"],
    cannot: ["Cannot create sub-accounts or manage the agency"],
  },
  {
    title: "Staff",
    icon: Users,
    summary: "Permission-based access to assigned sub-accounts.",
    can: ["Create and edit contacts, conversations, opportunities", "Two-way conversations and the dialer"],
    cannot: ["No delete access unless granted", "No team, billing or settings access"],
  },
  {
    title: "Viewer",
    icon: Eye,
    summary: "Read-only access to assigned sub-accounts.",
    can: ["View dashboard, contacts, conversations, opportunities and reports"],
    cannot: ["Cannot create, edit, delete or send", "No staff or settings management"],
  },
];

export default function Team({ inSettings = false }) {
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const navigate = useNavigate();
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
        // GHL "Agency Admin": an owner can add co-owners to their own agency.
        { value: "agency_owner", label: "Agency Owner (co-admin)" },
        { value: "sub_account_admin", label: "Sub-Account Admin" },
        { value: "staff", label: "Staff" },
        { value: "viewer", label: "Viewer" },
      ];
  const ROLE_META = {
    platform_admin: { label: "Platform Admin", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
    agency_owner: { label: "Agency Owner", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
    sub_account_admin: { label: "Sub-Account Admin", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
    sub_account_owner: { label: "Sub-Account Owner", style: "text-blue-300 bg-blue-500/10 border-blue-500/30" },
    staff: { label: "Staff", style: "text-ink-2 bg-surface-3 border-line" },
    viewer: { label: "Viewer", style: "text-amber-300 bg-amber-500/10 border-amber-500/30" },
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
          // Default to the agency the platform admin is currently looking at, not just the first one.
          setInviteAgencyId(activeAgencyId && agList.some((a) => a.id === activeAgencyId) ? activeAgencyId : agList[0].id);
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

      setMembers(usersList.map((u) => ({ ...u, raw_role: u.role, role: normalizeRole(u.role) })));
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

  // Deletes the person's sign-in and profile (server: accountDeletion "delete_login"); their records stay.
  const handleDeleteLogin = async (m, memberName) => {
    const ok = await confirmAction({
      title: `Delete the login of ${memberName}?`,
      description: [
        "They can no longer sign in, and their profile and connected mailbox and calendar are removed.",
        "Everything they created or were assigned (contacts, opportunities, tasks, notes, messages, workflows) stays in the sub-accounts exactly as it is.",
        "This cannot be undone. To block access but keep the login, use Suspend Member instead.",
        "",
        "Type their email address to confirm.",
      ].join("\n"),
      confirmText: "Delete Login",
      typeToConfirm: m.email || memberName,
    });
    if (!ok) return;
    setWorking(m.id);
    try {
      const res = await deleteStaffLogin(m.id);
      toast.success(`Deleted the login of ${memberName}`, {
        description: res?.login === "kept_member_login"
          ? "They are also a member of a course portal, so that sign-in was kept; their team access is gone."
          : "Their records were kept.",
      });
      load();
    } catch (err) {
      toast.error(err?.message || "Could not delete the login");
    } finally {
      setWorking(null);
    }
  };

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

  // Access requests: a sub-account ask is changed in that sub-account's My Staff (opened on the person); an
  // agency-level ask in this page's Feature Permissions for the person.
  const openStaffForRequest = (req) => {
    if (req.sub_account_id) {
      navigate(`/account/${encodeURIComponent(req.sub_account_id)}/settings-account?tab=my-staff&request=${encodeURIComponent(req.id)}&open=staff`);
      return true;
    }
    const member = members.find((m) => m.id === req.requester_uid);
    if (!member) {
      toast.info(loading ? "The team list is still loading. Try again in a moment." : `${req.requester_name || req.requester_email || "This person"} isn't on your team list.`);
      return false;
    }
    setActiveTab("roster");
    openPermissionsModal(member);
    return true;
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
        // Exactly what was ticked. (Ticking nothing used to grant EVERY sub-account.)
        assignedSubaccounts: inviteSubAccounts,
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

  const viewTabs = [
    { key: "roster", label: "Members", count: agencyMembers.length },
    { key: "matrix", label: "Sub-Account Access", count: agencySubAccounts.length },
    { key: "roles", label: "Roles & Permissions" },
  ];

  const openInvite = () => {
    setInviteSubAccounts(subAccounts.map((a) => a.id));
    setInviteModalOpen(true);
  };

  if (!isAdmin) {
    return (
      <Page width="wide">
        <PageHeader title="Team" description="Manage who can access your agency and its sub-accounts." />
        <Section>
          <EmptyState
            icon={Lock}
            title="Admin access required"
            body="Only agency admins can view and manage team access. Ask an agency owner to change your role."
          />
        </Section>
      </Page>
    );
  }

  return (
    <Page width="wide">
      <PageHeader
        title="Team"
        description="Manage member roles, feature permissions and which sub-accounts each person can open."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
              Refresh
            </Button>
            <Button size="sm" onClick={openInvite}>
              <UserPlus aria-hidden="true" />
              Invite Member
            </Button>
          </>
        }
      >
        <PageTabs items={viewTabs} value={activeTab} onChange={setActiveTab} />
      </PageHeader>

      {/* Pending access / upgrade asks sent to me, across the agency (renders nothing when there are none). */}
      <AccessRequestsPanel
        onOpenStaff={openStaffForRequest}
        staffReady={!loading}
        onResolved={(req, { granted }) => {
          if (granted && !req.sub_account_id) load();
        }}
      />

      <StatGrid>
        <StatCard label="Members" value={agencyMembers.length} hint={`${adminCount} admin${adminCount === 1 ? "" : "s"}`} icon={Users} />
        <StatCard
          label="Active"
          value={activeCount}
          hint={`${agencyMembers.length ? Math.round((activeCount / agencyMembers.length) * 100) : 0}% of members`}
          icon={ShieldCheck}
        />
        <StatCard label="Pending Approval" value={pendingCount} hint={pendingCount > 0 ? "Needs review" : "All approved"} icon={Clock} />
        <StatCard label="Sub-Accounts" value={agencySubAccounts.length} hint="Available to assign" icon={Building2} />
      </StatGrid>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-2.5 text-[13px] text-red-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setError("")} className="h-7 text-red-300 hover:text-red-200">Dismiss</Button>
        </div>
      )}

      {/* ================= MEMBERS ================= */}
      {activeTab === "roster" && (
        <Section flush>
          <Toolbar className="border-b border-line px-4 py-3">
            <div className="relative w-full sm:w-72">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" aria-hidden="true" />
              <Input
                type="search"
                aria-label="Search members"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by name, email or role…"
                className="h-8 pl-9 text-[13px]"
              />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {user?.isPlatformAdmin && agencies.length > 0 && (
                <select
                  aria-label="Filter by agency"
                  value={selectedAgencyFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedAgencyFilter(val);
                    if (val !== "all") setActiveAgencyId(val);
                    else setActiveAgencyId(null);
                  }}
                  className={selectCls}
                >
                  <option value="all">All agencies ({members.length})</option>
                  {agencies.map((ag) => {
                    const agCount = members.filter(m => m.agency_id === ag.id).length;
                    return (
                      <option key={ag.id} value={ag.id}>
                        {ag.name} ({agCount})
                      </option>
                    );
                  })}
                </select>
              )}
              <Segmented
                items={[
                  { key: "all", label: "All" },
                  { key: "active", label: "Active" },
                  { key: "pending", label: `Pending${pendingCount ? ` ${pendingCount}` : ""}` },
                  { key: "suspended", label: "Suspended" },
                ]}
                value={statusFilter}
                onChange={setStatusFilter}
              />
              <select
                aria-label="Filter by role"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className={selectCls}
              >
                <option value="all">All roles</option>
                <option value="platform_admin">Platform Admin</option>
                <option value="agency_owner">Agency Owner</option>
                <option value="sub_account_admin">Sub-Account Admin</option>
                <option value="staff">Staff</option>
                <option value="viewer">Viewer</option>
              </select>
            </div>
          </Toolbar>

          {loading ? (
            <div className="divide-y divide-line" aria-busy="true" aria-label="Loading members…">
              {[0, 1, 2].map((i) => (
                <div key={i} className="flex h-11 items-center gap-3 px-4">
                  <div className="h-7 w-7 rounded-full bg-surface-3" />
                  <div className="h-3 w-40 rounded bg-surface-3" />
                  <div className="ml-auto h-3 w-24 rounded bg-surface-3" />
                </div>
              ))}
            </div>
          ) : filteredMembers.length === 0 ? (
            agencyMembers.length === 0 ? (
              <EmptyState
                icon={Users}
                title="No team members yet"
                body="Invite a colleague to give them access to your agency and its sub-accounts."
                action={
                  <Button size="sm" onClick={openInvite}>
                    <UserPlus aria-hidden="true" /> Invite Member
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Search}
                title="No members match these filters"
                body="Change the search or filters to see more members."
                action={
                  <Button variant="outline" size="sm" onClick={() => { setSearchQuery(""); setStatusFilter("all"); setRoleFilter("all"); }}>
                    Clear Filters
                  </Button>
                }
              />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] text-ink-3">
                    <th scope="col" className="h-9 px-4 font-medium">Member</th>
                    {user?.isPlatformAdmin && <th scope="col" className="h-9 px-4 font-medium">Agency</th>}
                    <th scope="col" className="h-9 px-4 font-medium">Role</th>
                    <th scope="col" className="h-9 px-4 font-medium">Status</th>
                    <th scope="col" className="h-9 px-4 font-medium">Sub-Account Access</th>
                    <th scope="col" className="h-9 px-4 text-right font-medium"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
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
                    const memberName = m.display_name || m.email?.split("@")[0];

                    return (
                      <tr key={m.id} className="transition-colors hover:bg-surface-2">
                        <td className="px-4 py-2">
                          <div className="flex items-center gap-2.5">
                            <div aria-hidden="true" className="grid h-7 w-7 flex-shrink-0 place-items-center rounded-full border border-line-2 bg-surface-3 text-[12px] font-semibold text-ink-2">
                              {initials}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate font-medium text-ink">{memberName}</span>
                                {isSelf && <span className="text-[11.5px] text-ink-4">(you)</span>}
                              </div>
                              <p className="truncate text-[12px] text-ink-3">{m.email}</p>
                            </div>
                          </div>
                        </td>

                        {user?.isPlatformAdmin && (
                          <td className="px-4 py-2 text-ink-2">
                            {agencies.find((ag) => ag.id === m.agency_id)?.name || m.agency_id || "Global"}
                          </td>
                        )}

                        <td className="px-4 py-2">
                          {canEditRole && !isSelf ? (
                            <select
                              aria-label={`Role for ${memberName}`}
                              value={m.role}
                              disabled={working === m.id}
                              onChange={(e) => updateStatus(m.id, { role: e.target.value })}
                              className={cn(selectCls, "h-7")}
                            >
                              {/* setUserStatus only lets a platform admin grant Agency Owner; owners add co-owners via Invite. */}
                              {ROLE_OPTIONS.filter((opt) => canGrantOwnerRoles || opt.value !== "agency_owner").map((opt) => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          ) : (
                            <span className={roleChipCls}>
                              {isMemberAdmin && <Shield className="h-3 w-3 text-ink-3" aria-hidden="true" />}
                              {roleMeta.label}
                            </span>
                          )}
                        </td>

                        <td className="px-4 py-2">
                          {m.status === "active" && <StatusPill tone="green">Active</StatusPill>}
                          {m.status === "pending" && <StatusPill tone="amber">Pending</StatusPill>}
                          {m.status === "suspended" && <StatusPill tone="red">Suspended</StatusPill>}
                          <ResetReadiness verification={m.contact_verification} />
                        </td>

                        <td className="px-4 py-2">
                          {isMemberAdmin ? (
                            <span className="text-ink-3">All sub-accounts</span>
                          ) : assignedCount > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {effectiveAssigned.slice(0, 2).map((accId) => (
                                <span key={accId} className="max-w-[140px] truncate rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[12px] text-ink-2">
                                  {subAccountLookup[accId] || accId}
                                </span>
                              ))}
                              {assignedCount > 2 && (
                                <span className="text-[12px] tabular-nums text-ink-3">+{assignedCount - 2}</span>
                              )}
                              <button
                                type="button"
                                onClick={() => openAssignModal(m)}
                                aria-label={`Edit sub-accounts for ${memberName}`}
                                className="rounded px-1 text-[12px] font-medium text-blue-400 hover:text-blue-300 hover:underline"
                              >
                                Edit
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <StatusPill tone="amber">None assigned</StatusPill>
                              {m.status !== "pending" && (
                                <button
                                  type="button"
                                  onClick={() => openAssignModal(m)}
                                  className="rounded px-1 text-[12px] font-medium text-blue-400 hover:text-blue-300 hover:underline"
                                >
                                  Assign
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="whitespace-nowrap px-4 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openPermissionsModal(m)}
                              className="h-7 px-2 text-[12.5px]"
                            >
                              <Shield className="text-ink-3" aria-hidden="true" />
                              Permissions
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button aria-label={`More actions for ${memberName}`} variant="ghost" size="icon" className="h-7 w-7">
                                  <MoreVertical className="text-ink-3" aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-56">
                                <DropdownMenuLabel className="text-[11.5px] font-medium text-ink-3">{memberName}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => openPermissionsModal(m)} className="cursor-pointer">
                                  <Shield className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                  Edit Permissions
                                </DropdownMenuItem>
                                {m.status === "pending" && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "active" })} className="cursor-pointer">
                                    <UserCheck className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    Approve Member
                                  </DropdownMenuItem>
                                )}
                                {!isMemberAdmin && m.status !== "pending" && (
                                  <DropdownMenuItem onClick={() => openAssignModal(m)} className="cursor-pointer">
                                    <Building2 className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    Assign Sub-Accounts ({assignedCount})
                                  </DropdownMenuItem>
                                )}
                                {!isSelf && m.email && m.status !== "pending" && (
                                  <DropdownMenuItem onClick={() => sendResetLink(m.email)} className="cursor-pointer">
                                    <KeyRound className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    Send Password Reset
                                  </DropdownMenuItem>
                                )}
                                {((m.status === "active" && !isSelf) || m.status === "suspended") && <DropdownMenuSeparator />}
                                {m.status === "active" && !isSelf && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "suspended" })} className="cursor-pointer text-red-400 focus:bg-red-500/10 focus:text-red-300">
                                    <UserX className="mr-2 h-4 w-4" aria-hidden="true" />
                                    Suspend Member
                                  </DropdownMenuItem>
                                )}
                                {m.status === "suspended" && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "active" })} className="cursor-pointer">
                                    <CheckCircle2 className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    Reinstate Member
                                  </DropdownMenuItem>
                                )}
                                {!isSelf && m.role !== "platform_admin" && (
                                  <DropdownMenuItem onClick={() => handleDeleteLogin(m, memberName)} className="cursor-pointer text-red-400 focus:bg-red-500/10 focus:text-red-300">
                                    <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                                    Delete Login…
                                  </DropdownMenuItem>
                                )}
                              </DropdownMenuContent>
                            </DropdownMenu>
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

      {/* ================= SUB-ACCOUNT ACCESS MATRIX ================= */}
      {activeTab === "matrix" && (
        <Section
          flush
          title="Sub-Account Access"
          description="Select a cell to grant or remove a member's access to a sub-account. Changes save right away. Admins can open every sub-account."
        >
          {agencySubAccounts.length === 0 ? (
            <EmptyState
              icon={Building2}
              title="No sub-accounts to assign"
              body="Create a sub-account first, then come back to choose who can open it."
              className="border-t border-line"
            />
          ) : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full min-w-[700px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] text-ink-3">
                    <th scope="col" className="sticky left-0 z-10 h-9 min-w-[220px] border-r border-line bg-surface-1 px-4 font-medium">
                      Member
                    </th>
                    {agencySubAccounts.map((acc) => (
                      <th scope="col" key={acc.id} className="h-9 min-w-[130px] max-w-[180px] truncate px-3 text-center font-medium">
                        {acc.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {agencyMembers.map((m) => {
                    const isMemberAdmin = m.role === "platform_admin" || m.role === "agency_owner";
                    const memberName = m.display_name || m.email;
                    return (
                      <tr key={m.id} className="group transition-colors hover:bg-surface-2">
                        <th scope="row" className="sticky left-0 z-10 h-11 truncate border-r border-line bg-surface-1 px-4 text-left font-medium text-ink transition-colors group-hover:bg-surface-2">
                          <div className="flex items-center gap-2">
                            <span className="truncate">{memberName}</span>
                            {isMemberAdmin && <span className="text-[11.5px] font-normal text-ink-4">Admin</span>}
                          </div>
                        </th>
                        {agencySubAccounts.map((acc) => {
                          const isOwnerOfThis =
                            acc.owner_uid === m.id ||
                            (acc.owner_email && m.email && acc.owner_email.toLowerCase() === m.email.toLowerCase()) ||
                            (acc.email && m.email && acc.email.toLowerCase() === m.email.toLowerCase());
                          const isAssigned = isMemberAdmin || isOwnerOfThis || (m.assigned_subaccounts || []).includes(acc.id);

                          return (
                            <td key={acc.id} className="px-3 text-center">
                              {isMemberAdmin ? (
                                <span className="text-[12px] text-ink-4">Full access</span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleMatrixAssignment(m, acc.id)}
                                  aria-pressed={isAssigned}
                                  aria-label={`${isAssigned ? "Remove" : "Grant"} ${memberName} access to ${acc.name}`}
                                  title={isAssigned ? `Remove access to ${acc.name}` : `Grant access to ${acc.name}`}
                                  className={cn(
                                    "inline-grid h-7 w-7 place-items-center rounded-md border transition-colors",
                                    isAssigned
                                      ? "border-primary bg-primary text-white hover:bg-[#3b76f6]"
                                      : "border-line-2 bg-surface-3 text-ink-4 hover:border-line-3 hover:text-ink-2"
                                  )}
                                >
                                  {isAssigned ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <span aria-hidden="true" className="h-px w-2.5 bg-current" />}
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
        </Section>
      )}

      {/* ================= ROLES ================= */}
      {activeTab === "roles" && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {ROLE_GUIDE.map((r) => (
            <section key={r.title} className="panel p-5">
              <div className="flex items-center gap-2">
                <r.icon className="h-4 w-4 text-ink-4" aria-hidden="true" />
                <h3 className="text-[14px] font-semibold text-ink">{r.title}</h3>
              </div>
              <p className="mt-1 text-[12.5px] text-ink-3">{r.summary}</p>
              <ul className="mt-4 space-y-2 border-t border-line pt-4 text-[13px]">
                {r.can.map((t) => (
                  <li key={t} className="flex items-start gap-2 text-ink-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400" aria-hidden="true" /> {t}
                  </li>
                ))}
                {r.cannot.map((t) => (
                  <li key={t} className="flex items-start gap-2 text-ink-3">
                    <Lock className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" /> {t}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {/* Invite Member Dialog */}
      <Dialog open={inviteModalOpen} onOpenChange={setInviteModalOpen}>
        <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Invite Team Member</DialogTitle>
            <DialogDescription>
              We create their account and email them how to sign in.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateTeamMember} className="space-y-5 pt-1">
            {user?.isPlatformAdmin && agencies.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor="invite-agency" className={fieldLabel}>Agency</label>
                <select
                  id="invite-agency"
                  value={inviteAgencyId}
                  onChange={(e) => setInviteAgencyId(e.target.value)}
                  className={cn(selectCls, "h-9 w-full")}
                >
                  {agencies.map((ag) => (
                    <option key={ag.id} value={ag.id}>{ag.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="invite-first-name" className={fieldLabel}>First name</label>
                <Input
                  id="invite-first-name"
                  type="text"
                  autoComplete="off"
                  placeholder="Jane"
                  value={inviteFirstName}
                  onChange={(e) => setInviteFirstName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="invite-last-name" className={fieldLabel}>Last name</label>
                <Input
                  id="invite-last-name"
                  type="text"
                  autoComplete="off"
                  placeholder="Doe"
                  value={inviteLastName}
                  onChange={(e) => setInviteLastName(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="invite-email" className={fieldLabel}>
                  Email <span className="text-ink-4">(required)</span>
                </label>
                <Input
                  id="invite-email"
                  required
                  type="email"
                  placeholder="colleague@company.com"
                  name="invite-email"
                  autoComplete="off"
                  spellCheck={false}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="invite-phone" className={fieldLabel}>Phone <span className="text-ink-4">(for code sign-in)</span></label>
                <div className="flex gap-2">
                  <select
                    aria-label="Country code"
                    value={inviteCountryCode}
                    onChange={(e) => setInviteCountryCode(e.target.value)}
                    className={cn(selectCls, "h-9 w-24")}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.label} value={c.code}>{c.flag} +{c.code}</option>
                    ))}
                  </select>
                  <Input
                    id="invite-phone"
                    type="tel"
                    inputMode="tel"
                    placeholder="9876543210"
                    name="invite-phone"
                    autoComplete="off"
                    value={invitePhone}
                    onChange={(e) => setInvitePhone(e.target.value)}
                    className="flex-1"
                  />
                </div>
              </div>
            </div>

            <fieldset>
              <legend className={cn(fieldLabel, "mb-1.5")}>Role</legend>
              <div className="grid grid-cols-2 gap-2">
                {ROLE_OPTIONS.map((opt) => {
                  const selected = inviteRole === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setInviteRole(opt.value);
                        applyPresetToInvite(opt.value);
                      }}
                      className={cn(
                        "flex h-9 items-center justify-between rounded-lg border px-3 text-left text-[13px] font-medium transition-colors",
                        selected
                          ? "border-primary/60 bg-surface-3 text-ink"
                          : "border-line bg-surface-1 text-ink-2 hover:border-line-2 hover:bg-surface-2"
                      )}
                    >
                      {opt.label}
                      {selected && <Check className="h-3.5 w-3.5 text-blue-400" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {subAccounts.length > 0 && (
              <fieldset>
                <div className="mb-1.5 flex items-center justify-between">
                  <legend className={fieldLabel}>Sub-account access</legend>
                  <button
                    type="button"
                    onClick={() => {
                      if (inviteSubAccounts.length === subAccounts.length) {
                        setInviteSubAccounts([]);
                      } else {
                        setInviteSubAccounts(subAccounts.map((a) => a.id));
                      }
                    }}
                    className="rounded px-1 text-[12px] font-medium text-blue-400 hover:text-blue-300"
                  >
                    {inviteSubAccounts.length === subAccounts.length ? "Clear All" : "Select All"}
                  </button>
                </div>
                <div className="max-h-36 divide-y divide-line overflow-y-auto rounded-lg border border-line">
                  {subAccounts.map((acc) => {
                    const isChecked = inviteSubAccounts.includes(acc.id);
                    return (
                      <label
                        key={acc.id}
                        className="flex h-9 cursor-pointer select-none items-center gap-2.5 px-3 text-[13px] transition-colors hover:bg-surface-2"
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => {
                            setInviteSubAccounts((prev) =>
                              isChecked ? prev.filter((id) => id !== acc.id) : [...prev, acc.id]
                            );
                          }}
                          className={checkboxCls}
                        />
                        <span className="truncate text-ink">{acc.name}</span>
                        {acc.city && <span className="text-[12px] text-ink-4">{acc.city}</span>}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <div className="space-y-2.5 rounded-lg border border-line bg-surface-2 p-3">
              <label className="flex cursor-pointer select-none items-center gap-2 text-[13px] text-ink">
                <input
                  type="checkbox"
                  checked={autoGeneratePassword}
                  onChange={(e) => setAutoGeneratePassword(e.target.checked)}
                  className={checkboxCls}
                />
                Generate a temporary password <span className="text-ink-4">(recommended)</span>
              </label>
              {!autoGeneratePassword && (
                <div className="space-y-1.5">
                  <label htmlFor="invite-password" className={fieldLabel}>Temporary password</label>
                  <Input
                    id="invite-password"
                    type="text"
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder="At least 6 characters"
                    value={customPassword}
                    onChange={(e) => setCustomPassword(e.target.value)}
                    aria-describedby="invite-password-hint"
                  />
                  <p id="invite-password-hint" className="text-[12px] text-ink-3">Use at least 6 characters. They can change it after signing in.</p>
                </div>
              )}
            </div>

            <div className="overflow-hidden rounded-lg border border-line">
              <button
                type="button"
                aria-expanded={showInvitePerms}
                onClick={() => setShowInvitePerms(!showInvitePerms)}
                className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-surface-2"
              >
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-ink">Feature permissions</p>
                  <p className="truncate text-[12px] text-ink-3">Using the {ROLE_META[inviteRole]?.label || inviteRole} preset. Expand to fine-tune.</p>
                </div>
                {showInvitePerms ? <ChevronUp className="h-4 w-4 flex-shrink-0 text-ink-3" aria-hidden="true" /> : <ChevronDown className="h-4 w-4 flex-shrink-0 text-ink-3" aria-hidden="true" />}
              </button>

              {showInvitePerms && (
                <div className="max-h-72 space-y-3 overflow-y-auto border-t border-line p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] text-ink-3">Apply a preset, then adjust single permissions.</p>
                    <div className="flex items-center gap-1.5">
                      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-[12px]" onClick={() => applyPresetToInvite("sub_account_admin")}>
                        Grant All
                      </Button>
                      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-[12px]" onClick={() => applyPresetToInvite("viewer")}>
                        Read Only
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {PERMISSION_CATEGORIES.map((cat) => (
                      <div key={cat.id} className="rounded-lg border border-line bg-surface-2 p-3">
                        <h4 className="text-[12.5px] font-semibold text-ink">{cat.title}</h4>
                        <div className="mt-2 space-y-1">
                          {cat.permissions.map((perm) => {
                            const isEnabled = Boolean(invitePermissions?.[cat.id]?.[perm.key]);
                            return (
                              <label
                                key={perm.key}
                                title={perm.description}
                                className="flex cursor-pointer select-none items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[12.5px] text-ink-2 transition-colors hover:bg-surface-3"
                              >
                                {perm.label}
                                <input
                                  type="checkbox"
                                  checked={isEnabled}
                                  onChange={() => handleToggleInvitePerm(cat.id, perm.key)}
                                  className={checkboxCls}
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <p className="flex items-start gap-2 text-[12.5px] text-ink-3">
              <Mail className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" />
              They get a welcome email with their sign-in email, a password or set-password link, and how to sign in with a code.
            </p>

            <DialogFooter className="gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setInviteModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={sendingInvite}>
                {sendingInvite ? (
                  <>
                    <RefreshCw className="animate-spin" aria-hidden="true" />
                    Sending Invite…
                  </>
                ) : (
                  "Send Invite"
                )}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Created Member Credentials Dialog */}
      <Dialog
        open={Boolean(createdMemberResult)}
        onOpenChange={(open) => !open && setCreatedMemberResult(null)}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Member added</DialogTitle>
            <DialogDescription asChild>
              <div>
                {createdMemberResult?.emailSent ? (
                  <p>
                    We emailed the sign-in details to{" "}
                    <span className="font-medium text-ink-2">{createdMemberResult?.member?.email}</span>.
                  </p>
                ) : (
                  <p className="mt-1 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-left text-[12.5px] text-amber-300">
                    The account is ready, but the welcome email was not sent{createdMemberResult?.emailError ? ` (${createdMemberResult.emailError.replace(/\.+$/, "")})` : ""}. Share the details below with them.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>

          <div className="divide-y divide-line rounded-lg border border-line bg-surface-2">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[12px] text-ink-3">Role</span>
              <span className={roleChipCls}>{ROLE_META[createdMemberResult?.member?.role]?.label || createdMemberResult?.member?.role || "Staff"}</span>
            </div>
            <CredentialRow
              label="Sign-in email"
              value={createdMemberResult?.member?.email}
              copied={copiedField === "Email"}
              onCopy={() => copyToClipboard(createdMemberResult?.member?.email, "Email")}
            />
            {createdMemberResult?.tempPassword ? (
              <CredentialRow
                label="Temporary password"
                value={createdMemberResult?.tempPassword}
                copied={copiedField === "Password"}
                onCopy={() => copyToClipboard(createdMemberResult?.tempPassword, "Password")}
              />
            ) : (
              <p className="px-3 py-2 text-[12.5px] text-ink-3">
                {createdMemberResult?.isNew ? "We emailed them a link to set their password." : "They already had an account and keep their own password."}
              </p>
            )}
            <CredentialRow
              label="Sign-in URL"
              value={`${window.location.origin}/login`}
              copied={copiedField === "Login URL"}
              onCopy={() => copyToClipboard(`${window.location.origin}/login`, "Login URL")}
            />
          </div>
          <p className="text-[12.5px] text-ink-3">
            They can sign in now with the password, or with a one-time code sent to their phone or email.
          </p>

          <DialogFooter>
            <Button onClick={() => setCreatedMemberResult(null)} className="w-full sm:w-auto">
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sub-Account Assignment Dialog */}
      <Dialog open={Boolean(assignModalUser)} onOpenChange={(isOpen) => !isOpen && setAssignModalUser(null)}>
        <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-line px-5 pb-4 pt-5">
            <DialogTitle>Assign Sub-Accounts</DialogTitle>
            <DialogDescription>
              Choose which sub-accounts <span className="font-medium text-ink-2">{assignModalUser?.display_name || assignModalUser?.email}</span> can open.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-1 flex-col gap-3 overflow-hidden p-5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" aria-hidden="true" />
                <Input
                  type="search"
                  aria-label="Search sub-accounts"
                  value={subAccountSearch}
                  onChange={(e) => setSubAccountSearch(e.target.value)}
                  placeholder="Search sub-accounts…"
                  className="h-8 pl-9 text-[13px]"
                />
              </div>
              <Button type="button" size="sm" variant="outline" onClick={selectAllSubAccounts}>Select All</Button>
              <Button type="button" size="sm" variant="ghost" onClick={deselectAllSubAccounts}>Clear</Button>
            </div>

            <div className="max-h-72 flex-1 divide-y divide-line overflow-y-auto rounded-lg border border-line">
              {filteredSubAccountsInModal.map((acc) => {
                const isSelected = selectedSubAccountIds.includes(acc.id);
                return (
                  <div
                    key={acc.id}
                    onClick={() => toggleSubAccountSelection(acc.id)}
                    role="checkbox"
                    aria-checked={isSelected}
                    tabIndex={0}
                    onKeyDown={onKeyActivate(() => toggleSubAccountSelection(acc.id))}
                    className={cn(
                      "flex h-11 cursor-pointer select-none items-center gap-3 px-3 text-[13px] transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60",
                      isSelected && "bg-surface-2"
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "grid h-4 w-4 flex-shrink-0 place-items-center rounded border transition-colors",
                        isSelected ? "border-primary bg-primary text-white" : "border-line-2 bg-surface-3"
                      )}
                    >
                      {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                    </span>
                    <p className="min-w-0 flex-1 truncate font-medium text-ink">{acc.name}</p>
                    <span className="truncate text-[12px] text-ink-4">
                      {[acc.city, acc.business_type].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                );
              })}
              {filteredSubAccountsInModal.length === 0 && (
                <EmptyState compact icon={Search} title="No matching sub-accounts" body={`Nothing matches "${subAccountSearch}". Try another name or city.`} />
              )}
            </div>
          </div>

          <DialogFooter className="flex items-center gap-2 border-t border-line px-5 py-3 sm:justify-between">
            <p className="text-[12.5px] tabular-nums text-ink-3">
              {selectedSubAccountIds.length} of {subAccounts.length} selected
              {selectedSubAccountIds.length === 0 && <span className="text-amber-300"> · no access</span>}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setAssignModalUser(null)}>Cancel</Button>
              <Button size="sm" onClick={handleSaveAssignments} disabled={savingAssignments}>
                {savingAssignments ? "Saving…" : "Save Access"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Member Feature Permissions Dialog */}
      <Dialog open={Boolean(permModalUser)} onOpenChange={(isOpen) => !isOpen && setPermModalUser(null)}>
        <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-line px-5 pb-4 pt-5">
            <DialogTitle>Feature Permissions</DialogTitle>
            <DialogDescription>
              Choose what <span className="font-medium text-ink-2">{permModalUser?.display_name || permModalUser?.email}</span>
              {" "}({ROLE_META[permModalUser?.role]?.label || permModalUser?.role}) can do in their sub-accounts.
              {" "}Admins and owners always have full access. Where a sub-account sets this person's permissions in
              {" "}Settings &gt; My Staff, those settings win for that area.
            </DialogDescription>
            <div className="flex flex-wrap items-center gap-2 pt-3">
              <span className="text-[12px] text-ink-3">Apply preset</span>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("sub_account_admin")}>
                Full Access
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("staff")}>
                Standard Staff
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("viewer")}>
                Read Only
              </Button>
            </div>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto p-5">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {PERMISSION_CATEGORIES.map((cat) => (
                <div key={cat.id} className="rounded-xl border border-line bg-surface-2">
                  <div className="flex items-start gap-2.5 border-b border-line px-4 py-3">
                    <cat.icon className="mt-0.5 h-4 w-4 flex-shrink-0 text-ink-4" aria-hidden="true" />
                    <div>
                      <h4 className="text-[13px] font-semibold text-ink">{cat.title}</h4>
                      <p className="text-[12px] text-ink-3">{cat.description}</p>
                    </div>
                  </div>
                  <div className="p-1.5">
                    {cat.permissions.map((perm) => {
                      const isChecked = Boolean(memberPermissions?.[cat.id]?.[perm.key]);
                      return (
                        <div
                          key={perm.key}
                          onClick={() => handleToggleMemberPerm(cat.id, perm.key)}
                          role="checkbox"
                          aria-checked={isChecked}
                          tabIndex={0}
                          onKeyDown={onKeyActivate(() => handleToggleMemberPerm(cat.id, perm.key))}
                          className="flex cursor-pointer select-none items-center justify-between gap-3 rounded-lg px-2.5 py-2 transition-colors hover:bg-surface-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                        >
                          <div className="min-w-0">
                            <p className={cn("text-[13px] font-medium", isChecked ? "text-ink" : "text-ink-3")}>{perm.label}</p>
                            <p className="text-[12px] leading-snug text-ink-4">{perm.description}</p>
                          </div>
                          <span
                            aria-hidden="true"
                            className={cn(
                              "grid h-4 w-4 flex-shrink-0 place-items-center rounded border transition-colors",
                              isChecked ? "border-primary bg-primary text-white" : "border-line-2 bg-surface-3"
                            )}
                          >
                            {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <DialogFooter className="flex items-center gap-2 border-t border-line px-5 py-3 sm:justify-between">
            <p className="text-[12.5px] text-ink-3">Changes apply as soon as you save.</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setPermModalUser(null)}>Cancel</Button>
              <Button size="sm" onClick={handleSavePermissions} disabled={savingPermissions}>
                {savingPermissions ? (
                  <>
                    <RefreshCw className="animate-spin" aria-hidden="true" />
                    Saving…
                  </>
                ) : (
                  "Save Permissions"
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function CredentialRow({ label, value, copied, onCopy }) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2">
      <div className="min-w-0">
        <p className="text-[12px] text-ink-3">{label}</p>
        <p className="truncate font-mono text-[12.5px] text-ink">{value}</p>
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={onCopy} className="h-7 px-2 text-[12px]" aria-label={`Copy ${label.toLowerCase()}`}>
        {copied ? <Check className="text-emerald-400" aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
