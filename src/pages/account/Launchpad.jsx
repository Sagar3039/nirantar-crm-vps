import React, { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate, Link } from "react-router-dom";
import {
  CheckCircle2,
  Circle,
  MessageSquare,
  Plus,
  ArrowRight,
  PhoneCall,
  Mail,
  Users,
  Zap,
  RefreshCw,
  Building2,
  TrendingUp,
  ShieldCheck,
  Copy,
  Loader2,
  Lock,
} from "lucide-react";
import PhoneInput from "@/components/ui/phone-input";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  addDoc,
  getCountFromServer,
} from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { db, functions } from "@/lib/firebase";
import { MODULE_PERMISSIONS_CONFIG, isSubAccountAdminRole } from "@/lib/permissions";
import { getEmailStatus } from "@/lib/emailService";
import { CONVERSATION_ACTIVITY_TYPES } from "@/lib/conversationChannels";
import { useAuth } from "@/lib/AuthContext";
import { isRestrictedUser } from "@/lib/pipelineOps";
import { loadAccountDeals } from "@/components/pipeline/forecast/dealReads";
import { listAssignees } from "@/lib/crmApi";
import { getTwilioNumbers } from "@/lib/twilioCredentialsService";
import { accountOnVps, vpsAdd, vpsRequest } from "@/lib/vpsRecords";
import { loadDashboard } from "@/lib/appsLists";
import { listLiveWorkflows } from "@/lib/workflowsStore";
import LockedButton from "@/components/access/LockedButton";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Page, PageHeader, Section, Segmented, EmptyState, StatusPill } from "@/components/app/kit";

/**
 * Same presets My Staff (SubAccountStaffManager) uses for new people: Staff gets the "standard"
 * modules, a Sub-Account Admin gets everything.
 */
const STANDARD_MODULES = new Set(["contacts", "conversations", "calendars", "opportunities"]);
function permissionsForRole(role) {
  const out = {};
  for (const m of MODULE_PERMISSIONS_CONFIG) {
    const on = role === "sub_account_admin" || STANDARD_MODULES.has(m.id);
    out[m.id] = { enabled: on };
    for (const sp of m.subPermissions) out[m.id][sp.id] = on;
  }
  return out;
}

/** Count matching docs without downloading them (0 if the query is not allowed). */
const countOf = (q) => getCountFromServer(q).then((s) => s.data().count).catch(() => 0);

/**
 * Effective admin of this sub-account (mirrors the server's requireSubAccountAdmin, which guards
 * inviteSubAccountStaff / assignSubAccountStaff): platform admin, a scoped admin/owner role (or, with no
 * scoped role, a global one), the sub-account's owner, or the owner of the agency it belongs to.
 */
function isAccountAdmin(user, accountId, acc) {
  if (!user) return false;
  if (user.isPlatformAdmin) return true;
  const scopedRole = user.subaccount_access?.[accountId]?.role;
  if (scopedRole ? isSubAccountAdminRole(scopedRole) : user.isSubAccountAdmin) return true;
  if (acc?.owner_uid && acc.owner_uid === user.uid) return true;
  return Boolean(user.isAgencyOwner && acc?.agency_id && acc.agency_id === user.agency_id);
}

/** Agency-wide roles (and their legacy spellings, see guard.js): they can open every sub-account without an invite. */
const AGENCY_WIDE_ROLES = new Set(["platform_admin", "platformAdmin", "agency_owner", "agency_admin", "admin", "owner"]);

/** Read-only member of this sub-account (the rules refuse their writes, e.g. new tasks). */
function isAccountViewer(user, accountId) {
  const scopedRole = user?.subaccount_access?.[accountId]?.role;
  return scopedRole ? scopedRole === "viewer" : Boolean(user?.isViewer);
}

/** Other people's Users docs are readable only by platform admins and the agency's own owner (firestore.rules). */
function canListAgencyTeam(user, acc) {
  if (user?.isPlatformAdmin) return true;
  return Boolean(user?.isAgencyOwner && acc?.agency_id && acc.agency_id === user.agency_id);
}

const getChecklistTemplate = (accId) => [
  {
    id: "business_profile",
    title: "Complete your business profile",
    description: "Add the company name, email, phone, address and timezone used for bookings and messages.",
    category: "Account",
    icon: Building2,
    actionText: "Edit Profile",
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=business-profile`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "twilio_phone",
    title: "Assign a phone number",
    description: "Use a Twilio number to make and receive browser calls and send 2-way SMS.",
    category: "Voice & SMS",
    icon: PhoneCall,
    actionText: "Set Up Phone",
    actionType: "route",
    route: `/account/${accId}/phone-system`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_contact",
    title: "Add your first contact",
    description: "Create a contact or import a CSV with tags and custom fields.",
    category: "Contacts",
    icon: Users,
    actionText: "Add Contacts",
    actionType: "route",
    route: `/account/${accId}/contacts`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_opportunity",
    title: "Create an opportunity",
    description: "Track a deal on the pipeline board with its value and close date.",
    category: "Pipeline",
    icon: TrendingUp,
    actionText: "Open Pipeline",
    actionType: "route",
    route: `/account/${accId}/opportunities`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_conversation",
    title: "Send a message or place a call",
    description: "Send an SMS or WhatsApp message, or call from the browser, to check that conversations are logged.",
    category: "Conversations",
    icon: MessageSquare,
    actionText: "Open Conversations",
    actionType: "route",
    route: `/account/${accId}/conversations`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "automation_workflow",
    title: "Set up a follow-up workflow",
    description: "Reply to new leads automatically and move them between pipeline stages.",
    category: "Automation",
    icon: Zap,
    actionText: "Create Workflow",
    actionType: "route",
    route: `/account/${accId}/automation`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "email_settings",
    title: "Verify an email sender",
    description: "Set the verified sender address used for notifications and email campaigns.",
    category: "Email",
    icon: Mail,
    actionText: "Set Up Email",
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=email-services`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "team_staff",
    title: "Add a team member",
    description: "Invite staff or assign an agency teammate so leads can be shared out.",
    category: "Team",
    icon: ShieldCheck,
    actionText: "Assign Staff",
    actionType: "invite_modal",
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
];

export default function Launchpad() {
  const { accountId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [account, setAccount] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState("all"); // 'all' | 'pending' | 'completed'

  // Real Database Metrics
  const [conversationsCount, setConversationsCount] = useState(0);
  const [tasksDueCount, setTasksDueCount] = useState(0);
  const [contactsCount, setContactsCount] = useState(0);
  const [dealsCount, setDealsCount] = useState(0);
  const [assignedPhoneNumbers, setAssignedPhoneNumbers] = useState([]);
  const [staffCount, setStaffCount] = useState(0);
  const [automationsCount, setAutomationsCount] = useState(0);

  // Modals state
  const [showTaskModal, setShowTaskModal] = useState(false);
  const [showInviteModal, setShowInviteModal] = useState(false);
  const [newTaskForm, setNewTaskForm] = useState({
    title: "",
    due_date: "",
    priority: "medium",
  });

  // Staff modal sub-state
  const [staffModalMode, setStaffModalMode] = useState("invite"); // "invite" | "assign"
  const [inviteFirstName, setInviteFirstName] = useState("");
  const [inviteLastName, setInviteLastName] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [invitePhone, setInvitePhone] = useState("");
  const [inviteRole, setInviteRole] = useState("staff");
  const [sendingInvite, setSendingInvite] = useState(false);
  const [createdMemberResult, setCreatedMemberResult] = useState(null);

  // Existing agency team members state
  const [agencyTeamMembers, setAgencyTeamMembers] = useState([]);
  const [selectedExistingMemberId, setSelectedExistingMemberId] = useState("");
  const [assigningExisting, setAssigningExisting] = useState(false);

  // Step definition template with automatic detection handlers
  const [checklist, setChecklist] = useState(() => getChecklistTemplate(accountId));

  // Main evaluation function to scan the real database and update step completion
  const evaluateSteps = useCallback(async () => {
    if (!accountId) return;
    try {
      // Every read below is independent, so they all start at once: one after another they took about 13 s on a new
      // sub-account (each Cloud Function call waits on its own cold start), and the page showed "Loading…" all that time.
      const byAccount = (coll, ...extra) => query(collection(db, coll), where("sub_account_id", "==", accountId), ...extra);
      const accountRead = getDoc(doc(db, "SubAccount", accountId));
      // Assigned Twilio numbers (the default first).
      // routed to the VPS for a sub-account there (src/lib/twilioCredentialsService.js)
      const twilioRead = getTwilioNumbers(accountId)
        .then((data) => {
          const rawAssigned = data?.assigned || [];
          const def = data?.defaultNumber;
          return def && rawAssigned.includes(def) ? [def, ...rawAssigned.filter((n) => n !== def)] : rawAssigned;
        })
        .catch((twErr) => {
          console.warn("Notice checking callable Twilio numbers:", twErr.message);
          return [];
        });
      // Counts (aggregation queries: nothing is downloaded)
      // A sub-account on the VPS: the same numbers from the VPS API (dashboard totals, conversations, workflows).
      const onVps = accountOnVps(accountId);
      const vpsDash = onVps ? loadDashboard(accountId).catch(() => null) : null;
      const countsRead = onVps ? Promise.all([
        vpsDash.then((d) => d?.numbers?.total ?? 0),
        isRestrictedUser(user, accountId)
          ? loadAccountDeals(user, accountId).then((list) => list.length).catch(() => 0)
          : vpsDash.then((d) => d?.totals?.deals?.dealCount ?? 0),
        vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/conversations`, { query: { limit: 1 } }).then((r) => (r.conversations || []).length).catch(() => 0),
        vpsDash.then((d) => d?.numbers?.pendingTasks ?? 0),
        listLiveWorkflows(accountId).then((l) => l.length).catch(() => 0),
        getEmailStatus(accountId).catch(() => null),
      ]) : Promise.all([
        countOf(byAccount("Contact")),
        // Staff limited to "only assigned data" may not count every deal: count the ones they own or follow.
        isRestrictedUser(user, accountId)
          ? loadAccountDeals(user, accountId).then((list) => list.length).catch(() => 0)
          : countOf(byAccount("Deal")),
        // Every messaging channel the app writes (WhatsApp, website chat, Facebook, Instagram ...); the old list had "voice"
        // and "message", which nothing writes, so a WhatsApp-only account never finished "Send a message".
        countOf(byAccount("Activity", where("type", "in", CONVERSATION_ACTIVITY_TYPES))),
        // Open tasks only (completed tasks keep type "task"); same count as the dashboard's.
        countOf(byAccount("Activity", where("type", "==", "task"), where("status", "==", "pending"))),
        countOf(byAccount("Automation")),
        getEmailStatus(accountId).catch(() => null),
      ]);
      // Staff: people invited to this sub-account (filtered below once the sub-account is read). crmListAssignees works
      // for any member; the Users collection does not.
      const teamRead = listAssignees(accountId).catch(() => []);

      const accSnap = await accountRead;
      const accData = accSnap.exists() ? accSnap.data() : null;
      if (accData) {
        setAccount({ id: accSnap.id, ...accData });
      }

      // Agency team for "Existing Member" in the Assign Staff dialog (agency owners / platform admins only)
      const targetAgencyId = accData?.agency_id || user?.agency_id;
      const agencyTeamRead = !canListAgencyTeam(user, accData) || !targetAgencyId
        ? Promise.resolve([])
        : getDocs(query(collection(db, "Users"), where("agency_id", "==", targetAgencyId)))
          .then((snap) => (snap.docs || []).map((d) => ({ id: d.id, ...d.data() })))
          .catch((agencyTeamErr) => {
            console.warn("Could not load agency team members:", agencyTeamErr.message);
            return [];
          });

      const [assignedNums, [numContacts, numDeals, numConvs, numTasks, numAutos, emailStatus], team, agencyTeam] =
        await Promise.all([twilioRead, countsRead, teamRead, agencyTeamRead]);

      if (assignedNums.length === 0) {
        if (accData?.twilio_phone_number) assignedNums.push(accData.twilio_phone_number);
        if (accData?.phone_number && !assignedNums.includes(accData.phone_number)) {
          assignedNums.push(accData.phone_number);
        }
      }
      setAssignedPhoneNumbers(assignedNums);
      setContactsCount(numContacts);
      setDealsCount(numDeals);
      setConversationsCount(numConvs);
      setTasksDueCount(numTasks);
      setAutomationsCount(numAutos);

      // Not the person looking at the page, not its owner and not agency-wide roles (agency owners / platform admins can
      // open every sub-account anyway), so "Invite your team" isn't ticked before anyone was invited.
      const numStaff = (Array.isArray(team) ? team : []).filter(
        (m) => m?.id && m.id !== user?.uid && m.id !== accData?.owner_uid && !AGENCY_WIDE_ROLES.has(m.role)
      ).length;
      setStaffCount(numStaff);
      setAgencyTeamMembers(agencyTeam);

      // Evaluate live completion conditions
      const hasBusinessProfile = Boolean(
        accData?.name &&
          (accData?.address ||
            accData?.city ||
            accData?.email ||
            accData?.phone ||
            accData?.phone_number ||
            accData?.timezone)
      );
      const hasPhoneAssigned =
        assignedNums.length > 0 ||
        Boolean(accData?.phone_number || accData?.twilio_phone_number);
      const hasContacts = numContacts > 0;
      const hasOpportunities = numDeals > 0;
      const hasConversations = numConvs > 0;
      const hasAutomations = numAutos > 0;
      // A sender is set up in Settings > Email Services (the business email alone does not count).
      const senderEmail = (emailStatus?.connected && (emailStatus?.effective_from || emailStatus?.from_email)) || accData?.sender_email || "";
      const hasEmailSettings = Boolean(senderEmail);
      const hasStaff = numStaff > 0;

      // Completion is derived from real data only (steps can't be ticked by hand).
      setChecklist(
        getChecklistTemplate(accountId).map((step) => {
          if (step.id === "business_profile") {
            return {
              ...step,
              done: hasBusinessProfile,
              autoDetected: hasBusinessProfile,
              detailBadge: hasBusinessProfile ? "Profile complete" : "Profile incomplete",
            };
          }
          if (step.id === "twilio_phone") {
            return {
              ...step,
              done: hasPhoneAssigned,
              autoDetected: hasPhoneAssigned,
              detailBadge: hasPhoneAssigned
                ? `${assignedNums[0] || "Active Number"}`
                : "No number yet",
            };
          }
          if (step.id === "first_contact") {
            return {
              ...step,
              done: hasContacts,
              autoDetected: hasContacts,
              detailBadge: hasContacts
                ? `${numContacts} contact${numContacts === 1 ? "" : "s"}`
                : "No contacts yet",
            };
          }
          if (step.id === "first_opportunity") {
            return {
              ...step,
              done: hasOpportunities,
              autoDetected: hasOpportunities,
              detailBadge: hasOpportunities
                ? `${numDeals} opportunit${numDeals === 1 ? "y" : "ies"}`
                : "No opportunities yet",
            };
          }
          if (step.id === "first_conversation") {
            return {
              ...step,
              done: hasConversations,
              autoDetected: hasConversations,
              detailBadge: hasConversations
                ? `${numConvs} conversation${numConvs === 1 ? "" : "s"} logged`
                : "Nothing logged yet",
            };
          }
          if (step.id === "automation_workflow") {
            return {
              ...step,
              done: hasAutomations,
              autoDetected: hasAutomations,
              detailBadge: hasAutomations ? "Workflow set up" : "No workflow yet",
            };
          }
          if (step.id === "email_settings") {
            return {
              ...step,
              done: hasEmailSettings,
              autoDetected: hasEmailSettings,
              detailBadge: hasEmailSettings ? senderEmail : "No sender yet",
            };
          }
          if (step.id === "team_staff") {
            return {
              ...step,
              done: hasStaff,
              autoDetected: hasStaff,
              detailBadge: hasStaff ? `${numStaff} team member${numStaff === 1 ? "" : "s"}` : "No team members yet",
            };
          }
          return step;
        })
      );
    } catch (err) {
      console.warn("Error evaluating launchpad progress:", err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [accountId, user]);

  useEffect(() => {
    evaluateSteps();
  }, [evaluateSteps]);

  // Manual refresh trigger
  const handleManualRefresh = async () => {
    setRefreshing(true);
    await evaluateSteps();
    toast.success("Checklist updated");
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (!newTaskForm.title.trim()) {
      toast.error("Please enter a task title");
      return;
    }

    try {
      const task = {
        sub_account_id: accountId,
        type: "task",
        status: "pending",
        title: newTaskForm.title.trim(),
        priority: newTaskForm.priority,
        due_date: newTaskForm.due_date || null,
        created_date: new Date().toISOString(),
        created_at: new Date().toISOString(),
      };
      // VPS: POST /v1/accounts/:a/activities (src/lib/vpsRecords.js)
      if (accountOnVps(accountId)) await vpsAdd(accountId, "Activity", task);
      else await addDoc(collection(db, "Activity"), task);
      toast.success("Task created successfully!");
      setShowTaskModal(false);
      setNewTaskForm({ title: "", due_date: "", priority: "medium" });
      setTasksDueCount((prev) => prev + 1);
    } catch (err) {
      console.error("Error creating task:", err);
      toast.error("Failed to create task");
    }
  };

  // Invite new staff with the same callable My Staff uses (inviteSubAccountStaff): it creates or
  // reuses the user, assigns them here and emails a set-password link.
  const handleInviteNewStaff = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!inviteEmail.trim()) {
      toast.error("Please enter an email address");
      return;
    }

    setSendingInvite(true);
    try {
      const rawInvitePhone = (invitePhone || "").trim();
      const cleanInvitePhone = rawInvitePhone
        ? (rawInvitePhone.startsWith("+")
            ? `+${rawInvitePhone.slice(1).replace(/\D/g, "")}`
            : `+91${rawInvitePhone.replace(/\D/g, "")}`)
        : null;
      const email = inviteEmail.trim().toLowerCase();

      const res = await httpsCallable(functions, "inviteSubAccountStaff")({
        accountId,
        email,
        phoneNumber: cleanInvitePhone,
        role: inviteRole,
        firstName: inviteFirstName.trim(),
        lastName: inviteLastName.trim(),
        permissions: permissionsForRole(inviteRole),
      });

      if (res.data?.success) {
        if (res.data?.emailSent === false) {
          toast.warning(`${email} was added, but the invite email couldn't be sent. Resend it from My Staff.`);
        } else {
          toast.success(res.data?.isNew ? `Invite sent to ${email}` : `${email} now has access to this account`);
        }
        setCreatedMemberResult({ email, isNew: Boolean(res.data?.isNew), emailSent: res.data?.emailSent !== false });
        evaluateSteps();
      } else {
        throw new Error(res.data?.message || "Failed to invite staff member");
      }
    } catch (err) {
      console.error("Error inviting staff:", err);
      toast.error(err.message || "Failed to invite staff member");
    } finally {
      setSendingInvite(false);
    }
  };

  // Assign existing agency member to this sub-account
  const handleAssignExistingStaff = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedExistingMemberId) {
      toast.error("Please select a team member");
      return;
    }

    setAssigningExisting(true);
    try {
      // Server-side: checks the person is in this agency and updates their
      // assignments (the browser may not edit other users' profiles).
      await httpsCallable(functions, "assignSubAccountStaff")({
        accountId,
        uid: selectedExistingMemberId,
      });

      toast.success("Team member assigned to this workspace successfully!");
      setShowInviteModal(false);
      setSelectedExistingMemberId("");
      evaluateSteps();
    } catch (err) {
      console.error("Error assigning staff:", err);
      toast.error(err?.message || "Failed to assign team member");
    } finally {
      setAssigningExisting(false);
    }
  };

  const copyToClipboard = (text, fieldName) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success(`${fieldName} copied to clipboard!`);
  };

  // Who may do what here: inviting / assigning staff is admin-only on the server, and viewers can't
  // create tasks (Activity writes). Those actions stay visible but locked, with a way to ask for access.
  const accountAdmin = isAccountAdmin(user, accountId, account);
  const accountViewer = !accountAdmin && isAccountViewer(user, accountId);
  const agencyTeamVisible = canListAgencyTeam(user, account);

  const handleActionClick = (step) => {
    if (step.actionType === "route") {
      navigate(step.route);
    } else if (step.actionType === "invite_modal" && accountAdmin) {
      setShowInviteModal(true);
    }
  };

  const completedCount = checklist.filter((s) => s.done).length;
  const progressPercent = Math.round((completedCount / checklist.length) * 100);

  const filteredSteps = checklist.filter((s) => {
    if (filter === "pending") return !s.done;
    if (filter === "completed") return s.done;
    return true;
  });

  if (loading) {
    return (
      <Page width="narrow">
        <PageHeader title="Launchpad" description="Loading…" />
        <div className="panel h-[120px] animate-pulse" />
        <div className="panel h-[420px] animate-pulse" />
      </Page>
    );
  }

  const nextStepId = checklist.find((s) => !s.done)?.id;
  const filterItems = [
    { key: "all", label: `All ${checklist.length}` },
    { key: "pending", label: `To Do ${checklist.length - completedCount}` },
    { key: "completed", label: `Done ${completedCount}` },
  ];
  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const selectCls =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

  return (
    <Page width="narrow">
      <PageHeader
        eyebrow={account?.name || undefined}
        title="Launchpad"
        description="Finish these steps to get this account ready. Steps tick themselves off once the setup is detected."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleManualRefresh} disabled={refreshing}>
              <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
              {refreshing ? "Checking…" : "Check Again"}
            </Button>
            {accountViewer ? (
              <LockedButton
                size="sm"
                variant="default"
                icon={Plus}
                label="Create tasks"
                requestKey="contacts:edit_contacts"
                accountId={accountId}
                reason="Viewers can look but not change anything."
              >
                New Task
              </LockedButton>
            ) : (
              <Button size="sm" onClick={() => setShowTaskModal(true)}>
                <Plus aria-hidden="true" />
                New Task
              </Button>
            )}
          </>
        }
      />

      <Section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[12.5px] font-medium text-ink-3">Setup progress</p>
            <p className="mt-1 text-[22px] font-semibold leading-7 tabular-nums text-ink">
              {completedCount} of {checklist.length} steps done
            </p>
          </div>
          <p className="text-[13px] font-medium tabular-nums text-ink-2">{progressPercent}%</p>
        </div>
        <div
          className="mt-4 flex gap-1"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={checklist.length}
          aria-valuenow={completedCount}
          aria-label="Setup progress"
        >
          {checklist.map((s) => (
            <span
              key={s.id}
              className={cn("h-1.5 flex-1 rounded-full transition-colors", s.done ? "bg-primary" : "bg-surface-4")}
            />
          ))}
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
          {[
            { label: "Conversations", value: conversationsCount, to: `/account/${accountId}/conversations` },
            { label: "Tasks", value: tasksDueCount },
            { label: "Contacts", value: contactsCount, to: `/account/${accountId}/contacts` },
            { label: "Opportunities", value: dealsCount, to: `/account/${accountId}/opportunities` },
          ].map((m) => {
            const inner = (
              <>
                <dt className="text-[12px] text-ink-3">{m.label}</dt>
                <dd className="mt-0.5 flex items-center justify-between text-[16px] font-semibold tabular-nums text-ink">
                  {m.value}
                  {m.to && <ArrowRight aria-hidden="true" className="h-3.5 w-3.5 text-ink-4 transition-colors group-hover:text-ink-2" />}
                </dd>
              </>
            );
            return m.to ? (
              <Link key={m.label} to={m.to} className="group block bg-surface-1 px-4 py-3 transition-colors hover:bg-surface-2">
                {inner}
              </Link>
            ) : (
              <div key={m.label} className="bg-surface-1 px-4 py-3">{inner}</div>
            );
          })}
        </dl>
      </Section>

      <Section
        flush
        title="Setup Steps"
        description="Click the circle to mark a step done yourself."
        actions={<Segmented items={filterItems} value={filter} onChange={setFilter} />}
      >
        {filteredSteps.length === 0 ? (
          <EmptyState
            compact
            className="border-t border-line"
            icon={CheckCircle2}
            title={filter === "completed" ? "No steps done yet" : "Every step is done"}
            body={filter === "completed" ? "Steps you finish show up here." : "This account is set up. You can still revisit any step."}
            action={
              <Button variant="outline" size="sm" onClick={() => setFilter("all")}>
                Show All Steps
              </Button>
            }
          />
        ) : (
          <ol className="divide-y divide-line border-t border-line">
            {filteredSteps.map((step) => {
              const isNext = step.id === nextStepId;
              const StepIcon = step.icon;
              return (
                <li
                  key={step.id}
                  className={cn(
                    "flex flex-col gap-3 px-5 py-4 transition-colors hover:bg-surface-2 sm:flex-row sm:items-center sm:gap-4",
                    isNext && "bg-surface-2/60"
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {/* Status only: a step completes when the setup is detected, not by clicking. */}
                    <span
                      role="img"
                      aria-label={step.done ? "Done" : "Not done yet"}
                      title={step.done ? "Done" : "Not done yet"}
                      className="mt-0.5 shrink-0"
                    >
                      {step.done ? (
                        <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-emerald-400" />
                      ) : (
                        <Circle aria-hidden="true" className="h-5 w-5 text-ink-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h3 className={cn("text-[14px] font-medium", step.done ? "text-ink-3" : "text-ink")}>{step.title}</h3>
                        {isNext && <StatusPill tone="blue" dot={false}>Next</StatusPill>}
                      </div>
                      <p className="mt-0.5 text-[13px] leading-5 text-ink-3">{step.description}</p>
                      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[12px] text-ink-4">
                        <StepIcon aria-hidden="true" className="h-3.5 w-3.5" />
                        <span>{step.category}</span>
                        {step.detailBadge && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className={cn(step.done ? "text-ink-3" : "text-ink-4")}>{step.detailBadge}</span>
                          </>
                        )}
                        {step.autoDetected && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-emerald-400">Detected</span>
                          </>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="shrink-0 pl-[34px] sm:pl-0">
                    {step.actionType === "invite_modal" && !accountAdmin ? (
                      <LockedButton
                        size="sm"
                        variant={isNext ? "default" : step.done ? "ghost" : "outline"}
                        label="Invite team members"
                        requestKey="settings:my-staff"
                        accountId={accountId}
                        help="Only account admins can invite and manage staff."
                      >
                        {step.actionText}
                      </LockedButton>
                    ) : (
                      <Button
                        size="sm"
                        variant={isNext ? "default" : step.done ? "ghost" : "outline"}
                        onClick={() => {
                          if (step.actionType === "invite_modal") setCreatedMemberResult(null);
                          handleActionClick(step);
                        }}
                      >
                        {step.actionText}
                        <ArrowRight aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Section>

      {/* Create task */}
      <Dialog open={showTaskModal} onOpenChange={setShowTaskModal}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>New Task</DialogTitle>
            <DialogDescription>Add a to-do for this account.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTask} className="space-y-4">
            <div>
              <label htmlFor="lp-task-title" className={fieldLabel}>Title</label>
              <Input
                id="lp-task-title"
                type="text"
                required
                autoComplete="off"
                placeholder="Follow up on the proposal…"
                value={newTaskForm.title}
                onChange={(e) => setNewTaskForm({ ...newTaskForm, title: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="lp-task-due" className={fieldLabel}>Due Date</label>
                <Input
                  id="lp-task-due"
                  type="date"
                  value={newTaskForm.due_date}
                  onChange={(e) => setNewTaskForm({ ...newTaskForm, due_date: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="lp-task-priority" className={fieldLabel}>Priority</label>
                <select
                  id="lp-task-priority"
                  value={newTaskForm.priority}
                  onChange={(e) => setNewTaskForm({ ...newTaskForm, priority: e.target.value })}
                  className={selectCls}
                >
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>
              </div>
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setShowTaskModal(false)}>
                Cancel
              </Button>
              <Button type="submit">Create Task</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Assign / invite team member */}
      <Dialog
        open={showInviteModal}
        onOpenChange={(open) => {
          setShowInviteModal(open);
          if (!open) setCreatedMemberResult(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Assign Staff</DialogTitle>
            <DialogDescription>Invite someone new or give an agency teammate access to this account.</DialogDescription>
          </DialogHeader>

          {createdMemberResult ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-4">
                <p className="flex items-center gap-2 text-[13px] font-medium text-emerald-300">
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                  {createdMemberResult.isNew ? "Member added and invited" : "Member now has access"}
                </p>
                <p className="mt-1 text-[12.5px] text-ink-3">
                  {createdMemberResult.emailSent
                    ? createdMemberResult.isNew
                      ? `We emailed ${createdMemberResult.email} a link to set their password.`
                      : `We let ${createdMemberResult.email} know by email.`
                    : `The email to ${createdMemberResult.email} couldn't be sent. Resend it from My Staff.`}
                </p>
                <dl className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface-1 text-[13px]">
                  <div className="flex items-center justify-between gap-3 px-3 py-2">
                    <dt className="text-ink-3">Email</dt>
                    <dd className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-ink">{createdMemberResult.email}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label="Copy email"
                        onClick={() => copyToClipboard(createdMemberResult.email, "Email")}
                      >
                        <Copy aria-hidden="true" />
                      </Button>
                    </dd>
                  </div>
                  {createdMemberResult.temporaryPassword && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2">
                      <dt className="text-ink-3">Temporary password</dt>
                      <dd className="flex items-center gap-1">
                        <code className="font-mono text-[12.5px] text-ink">{createdMemberResult.temporaryPassword}</code>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label="Copy temporary password"
                          onClick={() => copyToClipboard(createdMemberResult.temporaryPassword, "Password")}
                        >
                          <Copy aria-hidden="true" />
                        </Button>
                      </dd>
                    </div>
                  )}
                </dl>
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  onClick={() => {
                    setShowInviteModal(false);
                    setCreatedMemberResult(null);
                  }}
                >
                  Done
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <Segmented
                className="w-full [&>button]:flex-1"
                items={[
                  { key: "invite", label: "Invite New" },
                  { key: "assign", label: agencyTeamVisible ? `Existing Member (${agencyTeamMembers.length})` : "Existing Member" },
                ]}
                value={staffModalMode}
                onChange={setStaffModalMode}
              />

              {staffModalMode === "invite" ? (
                <form onSubmit={handleInviteNewStaff} className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="lp-first" className={fieldLabel}>First Name</label>
                      <Input id="lp-first" type="text" autoComplete="off" placeholder="Alex" value={inviteFirstName} onChange={(e) => setInviteFirstName(e.target.value)} />
                    </div>
                    <div>
                      <label htmlFor="lp-last" className={fieldLabel}>Last Name</label>
                      <Input id="lp-last" type="text" autoComplete="off" placeholder="Taylor" value={inviteLastName} onChange={(e) => setInviteLastName(e.target.value)} />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="lp-email" className={fieldLabel}>Work Email</label>
                    <Input
                      id="lp-email"
                      type="email"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="alex@agency.com"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <span className={fieldLabel}>Mobile (optional)</span>
                      <PhoneInput
                        value={invitePhone}
                        onChange={(e) => setInvitePhone(e.target.value)}
                        placeholder="9876543210"
                        size="sm"
                        defaultCountry="IN"
                        className="h-9 rounded-lg"
                      />
                    </div>
                    <div>
                      <label htmlFor="lp-role" className={fieldLabel}>Role</label>
                      <select id="lp-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} className={selectCls}>
                        <option value="staff">Sales Rep</option>
                        <option value="sub_account_admin">Manager</option>
                      </select>
                    </div>
                  </div>
                  <DialogFooter className="gap-2 pt-2">
                    <Button type="button" variant="ghost" onClick={() => setShowInviteModal(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={sendingInvite}>
                      {sendingInvite && <Loader2 aria-hidden="true" className="animate-spin" />}
                      {sendingInvite ? "Sending…" : "Send Invite"}
                    </Button>
                  </DialogFooter>
                </form>
              ) : (
                <form onSubmit={handleAssignExistingStaff} className="space-y-4">
                  {!agencyTeamVisible ? (
                    <EmptyState
                      compact
                      className="rounded-lg border border-line"
                      icon={Lock}
                      title="Only the agency owner can see the agency's team"
                      body="Ask the agency owner to assign an existing teammate here, or switch to Invite New."
                    />
                  ) : agencyTeamMembers.length === 0 ? (
                    <EmptyState
                      compact
                      className="rounded-lg border border-line"
                      icon={Users}
                      title="No other agency members"
                      body="Switch to Invite New to add a colleague."
                    />
                  ) : (
                    <div>
                      <label htmlFor="lp-member" className={fieldLabel}>Team Member</label>
                      <select
                        id="lp-member"
                        value={selectedExistingMemberId}
                        onChange={(e) => setSelectedExistingMemberId(e.target.value)}
                        className={selectCls}
                      >
                        <option value="">Select a team member…</option>
                        {agencyTeamMembers.map((m) => {
                          const isAssigned = Array.isArray(m.assigned_subaccounts) && m.assigned_subaccounts.includes(accountId);
                          return (
                            <option key={m.id} value={m.id}>
                              {m.display_name || m.email} ({m.role || "staff"}){isAssigned ? " · already assigned" : ""}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  )}
                  <DialogFooter className="gap-2 pt-2">
                    <Button type="button" variant="ghost" onClick={() => setShowInviteModal(false)}>
                      Cancel
                    </Button>
                    <Button type="submit" disabled={assigningExisting || !selectedExistingMemberId}>
                      {assigningExisting && <Loader2 aria-hidden="true" className="animate-spin" />}
                      {assigningExisting ? "Assigning…" : "Assign Member"}
                    </Button>
                  </DialogFooter>
                </form>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
