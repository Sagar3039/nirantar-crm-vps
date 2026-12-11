import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/AuthContext";
import { Trans, useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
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
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { vpsCallable } from "@/lib/vpsCallable";
import { listAgencyDocs, listSubAccountDocs } from "@/lib/tenancyApi";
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
    icon: PhoneCall,
    color: "text-emerald-300 bg-emerald-500/10 border-emerald-500/30",
    permissions: [
      // One switch for both directions: the server checks the same permission to place a call and to ring this
      // person's browser (twilioVoice / voiceWebhooks). "Receive Inbound Calls" was never read and was removed.
      { key: "make_calls" },
      { key: "recordings" },
    ],
  },
  {
    id: "conversations",
    icon: MessageSquare,
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
    permissions: [
      { key: "view" },
      { key: "send" },
      { key: "delete" },
    ],
  },
  {
    id: "contacts",
    icon: Users,
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
    permissions: [
      { key: "view" },
      { key: "create" },
      { key: "edit" },
      { key: "delete" },
      { key: "export_import" },
    ],
  },
  {
    id: "calendars",
    icon: Calendar,
    color: "text-amber-300 bg-amber-500/10 border-amber-500/30",
    permissions: [
      { key: "view" },
      { key: "book" },
      { key: "delete" },
    ],
  },
  {
    id: "opportunities",
    icon: TrendingUp,
    color: "text-blue-300 bg-blue-500/10 border-blue-500/30",
    permissions: [
      { key: "view" },
      { key: "edit" },
      { key: "delete" },
    ],
  },
  {
    id: "marketing",
    icon: Zap,
    color: "text-rose-300 bg-rose-500/10 border-rose-500/30",
    permissions: [
      { key: "view" },
      { key: "edit" },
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
  { code: "91", flag: "🇮🇳", id: "in" },
  { code: "1", flag: "🇺🇸", id: "us" },
  { code: "44", flag: "🇬🇧", id: "uk" },
  { code: "971", flag: "🇦🇪", id: "uae" },
  { code: "61", flag: "🇦🇺", id: "au" },
  { code: "1", flag: "🇨🇦", id: "ca" },
];

// Copy-to-clipboard field names (also the copiedField state) and their labels.
const COPY_LABEL = { Email: "team.copy.email", Password: "team.copy.password", "Login URL": "team.copy.login_url" };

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

// Text lives in pages/team.json under team.guide.<id> (summary, can.a…, cannot.a…).
const ROLE_GUIDE = [
  { id: "platform_admin", icon: Shield, can: ["a", "b", "c", "d"], cannot: [] },
  { id: "agency_owner", icon: Building2, can: ["a", "b", "c"], cannot: ["a"] },
  { id: "sub_account_admin", icon: UserCheck, can: ["a", "b", "c"], cannot: ["a"] },
  { id: "staff", icon: Users, can: ["a", "b"], cannot: ["a", "b"] },
  { id: "viewer", icon: Eye, can: ["a"], cannot: ["a", "b"] },
];
const ROLE_IDS = new Set(["platform_admin", "agency_owner", "sub_account_admin", "sub_account_owner", "staff", "viewer"]);

export default function Team({ inSettings = false }) {
  const { user, activeAgencyId, setActiveAgencyId } = useAuth();
  const { t } = useTranslation("pages");
  const roleLabel = (role) => (ROLE_IDS.has(role) ? t(`team.roles.${role}`) : role);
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
    ? ["platform_admin", "agency_owner", "sub_account_admin", "staff", "viewer"].map((value) => ({ value, label: roleLabel(value) }))
    : [
        // GHL "Agency Admin": an owner can add co-owners to their own agency.
        { value: "agency_owner", label: t("team.roles.agency_owner_co") },
        ...["sub_account_admin", "staff", "viewer"].map((value) => ({ value, label: roleLabel(value) })),
      ];
  const ROLE_META = Object.fromEntries([...ROLE_IDS].map((id) => [id, { label: roleLabel(id) }]));

  const load = async () => {
    if (!isAdmin) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      if (user?.isPlatformAdmin) {
        const agList = await listAgencyDocs().catch(() => []);
        setAgencies(agList);
        if (agList.length > 0 && !inviteAgencyId) {
          // Default to the agency the platform admin is currently looking at, not just the first one.
          setInviteAgencyId(activeAgencyId && agList.some((a) => a.id === activeAgencyId) ? activeAgencyId : agList[0].id);
        }
      }

      const res = await vpsCallable("listUsers")({});
      const usersList = res.data?.users || [];

      const accs = await listSubAccountDocs(!user?.isPlatformAdmin && user?.agency_id ? { agencyId: user.agency_id } : {}).catch(() => []);

      setMembers(usersList.map((u) => ({ ...u, raw_role: u.role, role: normalizeRole(u.role) })));
      setSubAccounts(accs);
    } catch (err) {
      console.error("Error loading team data:", err);
      setError(err.message || t("team.toasts.load_failed"));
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
      title: t("team.delete_login.title", { name: memberName }),
      description: [
        t("team.delete_login.line1"),
        t("team.delete_login.line2"),
        t("team.delete_login.line3"),
        "",
        t("team.delete_login.line4"),
      ].join("\n"),
      confirmText: t("team.delete_login.confirm"),
      typeToConfirm: m.email || memberName,
    });
    if (!ok) return;
    setWorking(m.id);
    try {
      const res = await deleteStaffLogin(m.id);
      toast.success(t("team.toasts.deleted", { name: memberName }), {
        description: res?.login === "kept_member_login"
          ? t("team.toasts.deleted_kept")
          : t("team.toasts.deleted_records"),
      });
      load();
    } catch (err) {
      toast.error(err?.message || t("team.toasts.delete_failed"));
    } finally {
      setWorking(null);
    }
  };

  const updateStatus = async (uid, patch) => {
    setWorking(uid);
    setError("");

    setMembers(prev => prev.map(m => m.id === uid ? { ...m, ...patch } : m));

    try {
      await vpsCallable("setUserStatus")({ uid, ...patch });
      toast.success(t("team.toasts.updated"));
      load();
    } catch (err) {
      console.error("Failed to update member status:", err);
      setError(err.message || t("team.toasts.update_failed"));
      toast.error(err.message || t("team.toasts.update_failed"));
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
      await vpsCallable("setUserStatus")({ uid: member.id, assigned_subaccounts: newAssignments });
      toast.success(t(isCurrentlyAssigned ? "team.toasts.matrix_removed" : "team.toasts.matrix_assigned", { name: member.display_name || member.email }));
    } catch (err) {
      console.error("Failed matrix update:", err);
      toast.error(t("team.toasts.matrix_failed"));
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
      await vpsCallable("setUserStatus")({
        uid: targetUid,
        assigned_subaccounts: newAssignments,
      });

      toast.success(t("team.toasts.subs_updated", { n: formatNumber(newAssignments.length) }));
      setAssignModalUser(null);
      load();
    } catch (err) {
      console.error("Failed to save sub-account assignments:", err);
      setError(err.message || t("team.toasts.subs_failed"));
      toast.error(err.message || t("team.toasts.subs_failed"));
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
    toast.success(t("team.toasts.link_copied"));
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
      toast.info(loading ? t("team.toasts.list_loading") : (req.requester_name || req.requester_email) ? t("team.toasts.not_on_team", { name: req.requester_name || req.requester_email }) : t("team.toasts.not_on_team_anon"));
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
    toast.info(t("team.toasts.preset_applied", { role: ROLE_META[roleKey]?.label || roleKey }));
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
      await vpsCallable("setUserStatus")({
        uid: targetUid,
        permissions: memberPermissions,
      });
      setMembers((prev) =>
        prev.map((m) => (m.id === targetUid ? { ...m, permissions: memberPermissions } : m))
      );
      toast.success(t("team.toasts.perms_updated", { name: permModalUser.display_name || permModalUser.email }));
      setPermModalUser(null);
    } catch (err) {
      console.error("Failed to save permissions:", err);
      toast.error(err.message || t("team.toasts.perms_failed"));
    } finally {
      setSavingPermissions(false);
    }
  };

  const handleCreateTeamMember = async (e) => {
    e.preventDefault();
    if (!inviteEmail) {
      toast.error(t("team.toasts.email_required"));
      return;
    }
    if (!autoGeneratePassword && (!customPassword || customPassword.length < 6)) {
      toast.error(t("team.toasts.password_short"));
      return;
    }

    setSendingInvite(true);
    try {
      const rawDigits = invitePhone.replace(/\D/g, "");
      let cleanPhone = null;
      if (rawDigits.length > 0) {
        if (rawDigits.length < 7) {
          toast.error(t("team.toasts.phone_short"));
          setSendingInvite(false);
          return;
        }
        cleanPhone = `+${inviteCountryCode}${rawDigits}`;
      }

      const res = await vpsCallable("addTeamMember")({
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
        toast.success(t("team.toasts.member_created", { email: inviteEmail }));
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
        throw new Error(res.data?.message || t("team.toasts.add_failed"));
      }
    } catch (err) {
      console.error("Failed to add team member:", err);
      toast.error(err.message || t("team.toasts.add_member_failed"));
    } finally {
      setSendingInvite(false);
    }
  };

  const copyToClipboard = (text, fieldName) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldName);
    toast.success(t("team.toasts.copied", { label: COPY_LABEL[fieldName] ? t(COPY_LABEL[fieldName]) : fieldName }));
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
    { key: "roster", label: t("team.tabs.members"), count: agencyMembers.length },
    { key: "matrix", label: t("team.tabs.matrix"), count: agencySubAccounts.length },
    { key: "roles", label: t("team.tabs.roles") },
  ];

  const openInvite = () => {
    setInviteSubAccounts(subAccounts.map((a) => a.id));
    setInviteModalOpen(true);
  };

  if (!isAdmin) {
    return (
      <Page width="wide">
        <PageHeader title={t("team.title")} description={t("team.desc_locked")} />
        <Section>
          <EmptyState
            icon={Lock}
            title={t("team.locked.title")}
            body={t("team.locked.body")}
          />
        </Section>
      </Page>
    );
  }

  const waiting = loading && members.length === 0; // nothing has come yet: grey instead of zeros

  return (
    <Page width="wide">
      <PageHeader
        title={t("team.title")}
        description={t("team.desc")}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
              {t("common:actions.refresh")}
            </Button>
            <Button size="sm" onClick={openInvite}>
              <UserPlus aria-hidden="true" />
              {t("team.invite_member")}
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
        <StatCard label={t("team.stats.members")} value={waiting ? <SkeletonInline /> : agencyMembers.length} hint={waiting ? <SkeletonInline className="w-20" /> : t("team.stats.admins", { count: adminCount })} icon={Users} />
        <StatCard
          label={t("team.stats.active")}
          value={waiting ? <SkeletonInline /> : activeCount}
          hint={waiting ? <SkeletonInline className="w-28" /> : t("team.stats.active_pct", { pct: formatNumber(agencyMembers.length ? Math.round((activeCount / agencyMembers.length) * 100) : 0) })}
          icon={ShieldCheck}
        />
        <StatCard label={t("team.stats.pending")} value={waiting ? <SkeletonInline /> : pendingCount} hint={waiting ? <SkeletonInline className="w-20" /> : pendingCount > 0 ? t("team.stats.needs_review") : t("team.stats.all_approved")} icon={Clock} />
        <StatCard label={t("team.stats.sub_accounts")} value={waiting ? <SkeletonInline /> : agencySubAccounts.length} hint={t("team.stats.available")} icon={Building2} />
      </StatGrid>

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-500/25 bg-red-500/10 px-4 py-2.5 text-[13px] text-red-300">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={() => setError("")} className="h-7 text-red-300 hover:text-red-200">{t("team.dismiss")}</Button>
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
                aria-label={t("team.roster.search_aria")}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t("team.roster.search_ph")}
                className="h-8 pl-9 text-[13px]"
              />
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {user?.isPlatformAdmin && agencies.length > 0 && (
                <select
                  aria-label={t("team.roster.agency_filter_aria")}
                  value={selectedAgencyFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedAgencyFilter(val);
                    if (val !== "all") setActiveAgencyId(val);
                    else setActiveAgencyId(null);
                  }}
                  className={selectCls}
                >
                  <option value="all">{t("team.roster.all_agencies", { n: formatNumber(members.length) })}</option>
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
                  { key: "all", label: t("team.filter.all") },
                  { key: "active", label: t("team.filter.active") },
                  { key: "pending", label: pendingCount ? t("team.filter.pending_n", { n: formatNumber(pendingCount) }) : t("team.filter.pending") },
                  { key: "suspended", label: t("team.filter.suspended") },
                ]}
                value={statusFilter}
                onChange={setStatusFilter}
              />
              <select
                aria-label={t("team.roster.role_filter_aria")}
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                className={selectCls}
              >
                <option value="all">{t("team.roster.all_roles")}</option>
                {[...(canGrantOwnerRoles ? ["platform_admin"] : []), "agency_owner", "sub_account_admin", "staff", "viewer"].map((r) => (
                  <option key={r} value={r}>{roleLabel(r)}</option>
                ))}
              </select>
            </div>
          </Toolbar>

          {loading ? (
            <SkeletonTable rows={5} cols={5} label={t("team.roster.loading_aria")} />
          ) : filteredMembers.length === 0 ? (
            agencyMembers.length === 0 ? (
              <EmptyState
                icon={Users}
                title={t("team.roster.empty_title")}
                body={t("team.roster.empty_body")}
                action={
                  <Button size="sm" onClick={openInvite}>
                    <UserPlus aria-hidden="true" /> {t("team.invite_member")}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={Search}
                title={t("team.roster.no_match_title")}
                body={t("team.roster.no_match_body")}
                action={
                  <Button variant="outline" size="sm" onClick={() => { setSearchQuery(""); setStatusFilter("all"); setRoleFilter("all"); }}>
                    {t("team.roster.clear_filters")}
                  </Button>
                }
              />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] text-ink-3">
                    <th scope="col" className="h-9 px-4 font-medium">{t("team.roster.col_member")}</th>
                    {user?.isPlatformAdmin && <th scope="col" className="h-9 px-4 font-medium">{t("team.roster.col_agency")}</th>}
                    <th scope="col" className="h-9 px-4 font-medium">{t("team.roster.col_role")}</th>
                    <th scope="col" className="h-9 px-4 font-medium">{t("team.roster.col_status")}</th>
                    <th scope="col" className="h-9 px-4 font-medium">{t("team.roster.col_access")}</th>
                    <th scope="col" className="h-9 px-4 text-right font-medium"><span className="sr-only">{t("team.roster.col_actions")}</span></th>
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
                                {isSelf && <span className="text-[11.5px] text-ink-4">{t("team.roster.you")}</span>}
                              </div>
                              <p className="truncate text-[12px] text-ink-3">{m.email}</p>
                            </div>
                          </div>
                        </td>

                        {user?.isPlatformAdmin && (
                          <td className="px-4 py-2 text-ink-2">
                            {agencies.find((ag) => ag.id === m.agency_id)?.name || m.agency_id || t("team.roster.global")}
                          </td>
                        )}

                        <td className="px-4 py-2">
                          {canEditRole && !isSelf ? (
                            <select
                              aria-label={t("team.roster.role_for_aria", { name: memberName })}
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
                          {m.status === "active" && <StatusPill tone="green">{t("team.status.active")}</StatusPill>}
                          {m.status === "pending" && <StatusPill tone="amber">{t("team.status.pending")}</StatusPill>}
                          {m.status === "suspended" && <StatusPill tone="red">{t("team.status.suspended")}</StatusPill>}
                          <ResetReadiness verification={m.contact_verification} />
                        </td>

                        <td className="px-4 py-2">
                          {isMemberAdmin ? (
                            <span className="text-ink-3">{t("team.roster.all_sub_accounts")}</span>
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
                                aria-label={t("team.roster.edit_subs_aria", { name: memberName })}
                                className="rounded px-1 text-[12px] font-medium text-blue-400 hover:text-blue-300 hover:underline"
                              >
                                {t("common:actions.edit")}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <StatusPill tone="amber">{t("team.roster.none_assigned")}</StatusPill>
                              {m.status !== "pending" && (
                                <button
                                  type="button"
                                  onClick={() => openAssignModal(m)}
                                  className="rounded px-1 text-[12px] font-medium text-blue-400 hover:text-blue-300 hover:underline"
                                >
                                  {t("team.roster.assign")}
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
                              {t("team.roster.permissions")}
                            </Button>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button aria-label={t("team.roster.more_aria", { name: memberName })} variant="ghost" size="icon" className="h-7 w-7">
                                  <MoreVertical className="text-ink-3" aria-hidden="true" />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end" className="w-56">
                                <DropdownMenuLabel className="text-[11.5px] font-medium text-ink-3">{memberName}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={() => openPermissionsModal(m)} className="cursor-pointer">
                                  <Shield className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                  {t("team.roster.edit_permissions")}
                                </DropdownMenuItem>
                                {m.status === "pending" && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "active" })} className="cursor-pointer">
                                    <UserCheck className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    {t("team.roster.approve")}
                                  </DropdownMenuItem>
                                )}
                                {!isMemberAdmin && m.status !== "pending" && (
                                  <DropdownMenuItem onClick={() => openAssignModal(m)} className="cursor-pointer">
                                    <Building2 className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    {t("team.roster.assign_subs", { n: formatNumber(assignedCount) })}
                                  </DropdownMenuItem>
                                )}
                                {!isSelf && m.email && m.status !== "pending" && (
                                  <DropdownMenuItem onClick={() => sendResetLink(m.email)} className="cursor-pointer">
                                    <KeyRound className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    {t("team.roster.send_reset")}
                                  </DropdownMenuItem>
                                )}
                                {((m.status === "active" && !isSelf) || m.status === "suspended") && <DropdownMenuSeparator />}
                                {m.status === "active" && !isSelf && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "suspended" })} className="cursor-pointer text-red-400 focus:bg-red-500/10 focus:text-red-300">
                                    <UserX className="mr-2 h-4 w-4" aria-hidden="true" />
                                    {t("team.roster.suspend")}
                                  </DropdownMenuItem>
                                )}
                                {m.status === "suspended" && (
                                  <DropdownMenuItem onClick={() => updateStatus(m.id, { status: "active" })} className="cursor-pointer">
                                    <CheckCircle2 className="mr-2 h-4 w-4 text-ink-3" aria-hidden="true" />
                                    {t("team.roster.reinstate")}
                                  </DropdownMenuItem>
                                )}
                                {!isSelf && m.role !== "platform_admin" && (
                                  <DropdownMenuItem onClick={() => handleDeleteLogin(m, memberName)} className="cursor-pointer text-red-400 focus:bg-red-500/10 focus:text-red-300">
                                    <Trash2 className="mr-2 h-4 w-4" aria-hidden="true" />
                                    {t("team.roster.delete_login")}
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
          title={t("team.matrix.title")}
          description={t("team.matrix.desc")}
        >
          {agencySubAccounts.length === 0 ? (
            <EmptyState
              icon={Building2}
              title={t("team.matrix.empty_title")}
              body={t("team.matrix.empty_body")}
              className="border-t border-line"
            />
          ) : (
            <div className="overflow-x-auto border-t border-line">
              <table className="w-full min-w-[700px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line text-[12px] text-ink-3">
                    <th scope="col" className="sticky left-0 z-10 h-9 min-w-[220px] border-r border-line bg-surface-1 px-4 font-medium">
                      {t("team.matrix.member")}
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
                            {isMemberAdmin && <span className="text-[11.5px] font-normal text-ink-4">{t("team.matrix.admin")}</span>}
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
                                <span className="text-[12px] text-ink-4">{t("team.matrix.full_access")}</span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleMatrixAssignment(m, acc.id)}
                                  aria-pressed={isAssigned}
                                  aria-label={t(isAssigned ? "team.matrix.remove_aria" : "team.matrix.grant_aria", { name: memberName, account: acc.name })}
                                  title={t(isAssigned ? "team.matrix.remove_title" : "team.matrix.grant_title", { account: acc.name })}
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
            <section key={r.id} className="panel p-5">
              <div className="flex items-center gap-2">
                <r.icon className="h-4 w-4 text-ink-4" aria-hidden="true" />
                <h3 className="text-[14px] font-semibold text-ink">{roleLabel(r.id)}</h3>
              </div>
              <p className="mt-1 text-[12.5px] text-ink-3">{t(`team.guide.${r.id}.summary`)}</p>
              <ul className="mt-4 space-y-2 border-t border-line pt-4 text-[13px]">
                {r.can.map((k) => (
                  <li key={k} className="flex items-start gap-2 text-ink-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-emerald-400" aria-hidden="true" /> {t(`team.guide.${r.id}.can.${k}`)}
                  </li>
                ))}
                {r.cannot.map((k) => (
                  <li key={k} className="flex items-start gap-2 text-ink-3">
                    <Lock className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-ink-4" aria-hidden="true" /> {t(`team.guide.${r.id}.cannot.${k}`)}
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
            <DialogTitle>{t("team.invite.title")}</DialogTitle>
            <DialogDescription>
              {t("team.invite.desc")}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateTeamMember} className="space-y-5 pt-1">
            {user?.isPlatformAdmin && agencies.length > 0 && (
              <div className="space-y-1.5">
                <label htmlFor="invite-agency" className={fieldLabel}>{t("team.invite.agency")}</label>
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
                <label htmlFor="invite-first-name" className={fieldLabel}>{t("team.invite.first_name")}</label>
                <Input
                  id="invite-first-name"
                  type="text"
                  autoComplete="off"
                  placeholder={t("team.invite.first_ph")}
                  value={inviteFirstName}
                  onChange={(e) => setInviteFirstName(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="invite-last-name" className={fieldLabel}>{t("team.invite.last_name")}</label>
                <Input
                  id="invite-last-name"
                  type="text"
                  autoComplete="off"
                  placeholder={t("team.invite.last_ph")}
                  value={inviteLastName}
                  onChange={(e) => setInviteLastName(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="invite-email" className={fieldLabel}>
                  {t("team.invite.email")} <span className="text-ink-4">{t("team.invite.required")}</span>
                </label>
                <Input
                  id="invite-email"
                  required
                  type="email"
                  placeholder={t("team.invite.email_ph")}
                  name="invite-email"
                  autoComplete="off"
                  spellCheck={false}
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="invite-phone" className={fieldLabel}>{t("team.invite.phone")} <span className="text-ink-4">{t("team.invite.phone_hint")}</span></label>
                <div className="flex gap-2">
                  <select
                    aria-label={t("team.invite.country_aria")}
                    value={inviteCountryCode}
                    onChange={(e) => setInviteCountryCode(e.target.value)}
                    className={cn(selectCls, "h-9 w-24")}
                  >
                    {COUNTRY_CODES.map((c) => (
                      <option key={c.id} value={c.code}>{c.flag} +{c.code}</option>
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
              <legend className={cn(fieldLabel, "mb-1.5")}>{t("team.invite.role")}</legend>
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
                  <legend className={fieldLabel}>{t("team.invite.access")}</legend>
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
                    {inviteSubAccounts.length === subAccounts.length ? t("team.invite.clear_all") : t("team.invite.select_all")}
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
                {t("team.invite.gen_password")} <span className="text-ink-4">{t("team.invite.recommended")}</span>
              </label>
              {!autoGeneratePassword && (
                <div className="space-y-1.5">
                  <label htmlFor="invite-password" className={fieldLabel}>{t("team.invite.temp_password")}</label>
                  <Input
                    id="invite-password"
                    type="text"
                    autoComplete="new-password"
                    spellCheck={false}
                    placeholder={t("team.invite.password_ph")}
                    value={customPassword}
                    onChange={(e) => setCustomPassword(e.target.value)}
                    aria-describedby="invite-password-hint"
                  />
                  <p id="invite-password-hint" className="text-[12px] text-ink-3">{t("team.invite.password_hint")}</p>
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
                  <p className="text-[13px] font-medium text-ink">{t("team.invite.perms")}</p>
                  <p className="truncate text-[12px] text-ink-3">{t("team.invite.perms_preset", { role: ROLE_META[inviteRole]?.label || inviteRole })}</p>
                </div>
                {showInvitePerms ? <ChevronUp className="h-4 w-4 flex-shrink-0 text-ink-3" aria-hidden="true" /> : <ChevronDown className="h-4 w-4 flex-shrink-0 text-ink-3" aria-hidden="true" />}
              </button>

              {showInvitePerms && (
                <div className="max-h-72 space-y-3 overflow-y-auto border-t border-line p-3">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[12px] text-ink-3">{t("team.invite.preset_hint")}</p>
                    <div className="flex items-center gap-1.5">
                      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-[12px]" onClick={() => applyPresetToInvite("sub_account_admin")}>
                        {t("team.invite.grant_all")}
                      </Button>
                      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-[12px]" onClick={() => applyPresetToInvite("viewer")}>
                        {t("team.invite.read_only")}
                      </Button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    {PERMISSION_CATEGORIES.map((cat) => (
                      <div key={cat.id} className="rounded-lg border border-line bg-surface-2 p-3">
                        <h4 className="text-[12.5px] font-semibold text-ink">{t(`team.perm.${cat.id}.title`)}</h4>
                        <div className="mt-2 space-y-1">
                          {cat.permissions.map((perm) => {
                            const isEnabled = Boolean(invitePermissions?.[cat.id]?.[perm.key]);
                            return (
                              <label
                                key={perm.key}
                                title={t(`team.perm.${cat.id}.${perm.key}.description`)}
                                className="flex cursor-pointer select-none items-center justify-between gap-2 rounded-md px-1.5 py-1 text-[12.5px] text-ink-2 transition-colors hover:bg-surface-3"
                              >
                                {t(`team.perm.${cat.id}.${perm.key}.label`)}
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
              {t("team.invite.welcome_note")}
            </p>

            <DialogFooter className="gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setInviteModalOpen(false)}>
                {t("common:actions.cancel")}
              </Button>
              <Button type="submit" disabled={sendingInvite}>
                {sendingInvite ? (
                  <>
                    <RefreshCw className="animate-spin" aria-hidden="true" />
                    {t("team.invite.sending")}
                  </>
                ) : (
                  t("team.invite.send")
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
            <DialogTitle>{t("team.created.title")}</DialogTitle>
            <DialogDescription asChild>
              <div>
                {createdMemberResult?.emailSent ? (
                  <p>
                    <Trans t={t} i18nKey="team.created.emailed" values={{ email: createdMemberResult?.member?.email }} components={{ b: <span className="font-medium text-ink-2" /> }} />
                  </p>
                ) : (
                  <p className="mt-1 rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-left text-[12.5px] text-amber-300">
                    {createdMemberResult?.emailError
                      ? t("team.created.not_sent_reason", { reason: createdMemberResult.emailError.replace(/\.+$/, "") })
                      : t("team.created.not_sent")}
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>

          <div className="divide-y divide-line rounded-lg border border-line bg-surface-2">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[12px] text-ink-3">{t("team.created.role")}</span>
              <span className={roleChipCls}>{ROLE_META[createdMemberResult?.member?.role]?.label || createdMemberResult?.member?.role || roleLabel("staff")}</span>
            </div>
            <CredentialRow
              label={t("team.created.signin_email")}
              copyLabel={t("team.copy.email")}
              value={createdMemberResult?.member?.email}
              copied={copiedField === "Email"}
              onCopy={() => copyToClipboard(createdMemberResult?.member?.email, "Email")}
            />
            {createdMemberResult?.tempPassword ? (
              <CredentialRow
                label={t("team.created.temp_password")}
                copyLabel={t("team.copy.password")}
                value={createdMemberResult?.tempPassword}
                copied={copiedField === "Password"}
                onCopy={() => copyToClipboard(createdMemberResult?.tempPassword, "Password")}
              />
            ) : (
              <p className="px-3 py-2 text-[12.5px] text-ink-3">
                {createdMemberResult?.isNew ? t("team.created.set_link") : t("team.created.existing")}
              </p>
            )}
            <CredentialRow
              label={t("team.created.signin_url")}
              copyLabel={t("team.copy.login_url")}
              value={`${window.location.origin}/login`}
              copied={copiedField === "Login URL"}
              onCopy={() => copyToClipboard(`${window.location.origin}/login`, "Login URL")}
            />
          </div>
          <p className="text-[12.5px] text-ink-3">
            {t("team.created.signin_note")}
          </p>

          <DialogFooter>
            <Button onClick={() => setCreatedMemberResult(null)} className="w-full sm:w-auto">
              {t("common:actions.done")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Sub-Account Assignment Dialog */}
      <Dialog open={Boolean(assignModalUser)} onOpenChange={(isOpen) => !isOpen && setAssignModalUser(null)}>
        <DialogContent className="flex max-h-[85vh] max-w-xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-line px-5 pb-4 pt-5">
            <DialogTitle>{t("team.assign.title")}</DialogTitle>
            <DialogDescription>
              <Trans t={t} i18nKey="team.assign.desc" values={{ name: assignModalUser?.display_name || assignModalUser?.email }} components={{ b: <span className="font-medium text-ink-2" /> }} />
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-1 flex-col gap-3 overflow-hidden p-5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-4" aria-hidden="true" />
                <Input
                  type="search"
                  aria-label={t("team.assign.search_aria")}
                  value={subAccountSearch}
                  onChange={(e) => setSubAccountSearch(e.target.value)}
                  placeholder={t("team.assign.search_ph")}
                  className="h-8 pl-9 text-[13px]"
                />
              </div>
              <Button type="button" size="sm" variant="outline" onClick={selectAllSubAccounts}>{t("team.assign.select_all")}</Button>
              <Button type="button" size="sm" variant="ghost" onClick={deselectAllSubAccounts}>{t("common:actions.clear")}</Button>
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
                <EmptyState compact icon={Search} title={t("team.assign.no_match_title")} body={t("team.assign.no_match_body", { q: subAccountSearch })} />
              )}
            </div>
          </div>

          <DialogFooter className="flex items-center gap-2 border-t border-line px-5 py-3 sm:justify-between">
            <p className="text-[12.5px] tabular-nums text-ink-3">
              {t("team.assign.selected", { selected: formatNumber(selectedSubAccountIds.length), total: formatNumber(subAccounts.length) })}
              {selectedSubAccountIds.length === 0 && <span className="text-amber-300"> · {t("team.assign.no_access")}</span>}
            </p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setAssignModalUser(null)}>{t("common:actions.cancel")}</Button>
              <Button size="sm" onClick={handleSaveAssignments} disabled={savingAssignments}>
                {savingAssignments ? t("common:status.saving") : t("team.assign.save")}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Member Feature Permissions Dialog */}
      <Dialog open={Boolean(permModalUser)} onOpenChange={(isOpen) => !isOpen && setPermModalUser(null)}>
        <DialogContent className="flex max-h-[90vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="border-b border-line px-5 pb-4 pt-5">
            <DialogTitle>{t("team.perms.title")}</DialogTitle>
            <DialogDescription>
              <Trans t={t} i18nKey="team.perms.desc" values={{ name: permModalUser?.display_name || permModalUser?.email, role: ROLE_META[permModalUser?.role]?.label || permModalUser?.role }} components={{ b: <span className="font-medium text-ink-2" /> }} />
              {" "}{t("team.perms.desc_more")}
            </DialogDescription>
            <div className="flex flex-wrap items-center gap-2 pt-3">
              <span className="text-[12px] text-ink-3">{t("team.perms.apply_preset")}</span>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("sub_account_admin")}>
                {t("team.perms.full_access")}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("staff")}>
                {t("team.perms.standard")}
              </Button>
              <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-[12.5px]" onClick={() => applyPresetToMember("viewer")}>
                {t("team.perms.read_only")}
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
                      <h4 className="text-[13px] font-semibold text-ink">{t(`team.perm.${cat.id}.title`)}</h4>
                      <p className="text-[12px] text-ink-3">{t(`team.perm.${cat.id}.description`)}</p>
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
                            <p className={cn("text-[13px] font-medium", isChecked ? "text-ink" : "text-ink-3")}>{t(`team.perm.${cat.id}.${perm.key}.label`)}</p>
                            <p className="text-[12px] leading-snug text-ink-4">{t(`team.perm.${cat.id}.${perm.key}.description`)}</p>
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
            <p className="text-[12.5px] text-ink-3">{t("team.perms.footer")}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setPermModalUser(null)}>{t("common:actions.cancel")}</Button>
              <Button size="sm" onClick={handleSavePermissions} disabled={savingPermissions}>
                {savingPermissions ? (
                  <>
                    <RefreshCw className="animate-spin" aria-hidden="true" />
                    {t("common:status.saving")}
                  </>
                ) : (
                  t("team.perms.save")
                )}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}

function CredentialRow({ label, copyLabel, value, copied, onCopy }) {
  const { t } = useTranslation("pages");
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2">
      <div className="min-w-0">
        <p className="text-[12px] text-ink-3">{label}</p>
        <p className="truncate font-mono text-[12.5px] text-ink">{value}</p>
      </div>
      <Button type="button" size="sm" variant="ghost" onClick={onCopy} className="h-7 px-2 text-[12px]" aria-label={t("team.copy.aria", { label: copyLabel || label })}>
        {copied ? <Check className="text-emerald-400" aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied ? t("team.copy.copied") : t("common:actions.copy")}
      </Button>
    </div>
  );
}
