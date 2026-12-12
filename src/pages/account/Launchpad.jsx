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
import { httpsCallable } from "@/lib/callable";
import { functions } from "@/lib/firebase";
import { getSubAccountDoc, listUserDocs } from "@/lib/tenancyApi";
import { MODULE_PERMISSIONS_CONFIG, isSubAccountAdminRole } from "@/lib/permissions";
import { getEmailStatus } from "@/lib/emailService";
import { emailStatus as readEmailStatus, activeOption } from "@/lib/emailModel";
import { listMailboxConnections } from "@/lib/mailboxService";
import { useAuth } from "@/lib/AuthContext";
import { isRestrictedUser } from "@/lib/pipelineOps";
import { loadAccountDeals } from "@/components/pipeline/forecast/dealReads";
import { listAssignees } from "@/lib/crmApi";
import { getTwilioNumbers } from "@/lib/twilioCredentialsService";
import { vpsAdd, vpsRequest } from "@/lib/vpsRecords";
import { loadDashboard } from "@/lib/appsLists";
import { listLiveWorkflows } from "@/lib/workflowsStore";
import LockedButton from "@/components/access/LockedButton";
import { toast } from "sonner";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";
import { formatNumber } from "@/i18n/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonGroup, SkeletonList } from "@/components/ui/skeleton";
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
    title: tr("onboarding:launchpad.steps.business_profile.title"),
    description: tr("onboarding:launchpad.steps.business_profile.description"),
    category: tr("onboarding:launchpad.steps.business_profile.category"),
    icon: Building2,
    actionText: tr("onboarding:launchpad.steps.business_profile.action"),
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=business-profile`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_contact",
    title: tr("onboarding:launchpad.steps.first_contact.title"),
    description: tr("onboarding:launchpad.steps.first_contact.description"),
    category: tr("onboarding:launchpad.steps.first_contact.category"),
    icon: Users,
    actionText: tr("onboarding:launchpad.steps.first_contact.action"),
    actionType: "route",
    route: `/account/${accId}/contacts`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_opportunity",
    title: tr("onboarding:launchpad.steps.first_opportunity.title"),
    description: tr("onboarding:launchpad.steps.first_opportunity.description"),
    category: tr("onboarding:launchpad.steps.first_opportunity.category"),
    icon: TrendingUp,
    actionText: tr("onboarding:launchpad.steps.first_opportunity.action"),
    actionType: "route",
    route: `/account/${accId}/opportunities`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "automation_workflow",
    title: tr("onboarding:launchpad.steps.automation_workflow.title"),
    description: tr("onboarding:launchpad.steps.automation_workflow.description"),
    category: tr("onboarding:launchpad.steps.automation_workflow.category"),
    icon: Zap,
    actionText: tr("onboarding:launchpad.steps.automation_workflow.action"),
    actionType: "route",
    route: `/account/${accId}/automation`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "twilio_phone",
    title: tr("onboarding:launchpad.steps.twilio_phone.title"),
    description: tr("onboarding:launchpad.steps.twilio_phone.description"),
    category: tr("onboarding:launchpad.steps.twilio_phone.category"),
    icon: PhoneCall,
    actionText: tr("onboarding:launchpad.steps.twilio_phone.action"),
    actionType: "route",
    route: `/account/${accId}/phone-system`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_conversation",
    title: tr("onboarding:launchpad.steps.first_conversation.title"),
    description: tr("onboarding:launchpad.steps.first_conversation.description"),
    category: tr("onboarding:launchpad.steps.first_conversation.category"),
    icon: MessageSquare,
    actionText: tr("onboarding:launchpad.steps.first_conversation.action"),
    actionType: "route",
    route: `/account/${accId}/conversations`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "email_settings",
    title: tr("onboarding:launchpad.steps.email_settings.title"),
    description: tr("onboarding:launchpad.steps.email_settings.description"),
    category: tr("onboarding:launchpad.steps.email_settings.category"),
    icon: Mail,
    actionText: tr("onboarding:launchpad.steps.email_settings.action"),
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=email-services`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "team_staff",
    title: tr("onboarding:launchpad.steps.team_staff.title"),
    description: tr("onboarding:launchpad.steps.team_staff.description"),
    category: tr("onboarding:launchpad.steps.team_staff.category"),
    icon: ShieldCheck,
    actionText: tr("onboarding:launchpad.steps.team_staff.action"),
    actionType: "invite_modal",
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
];

export default function Launchpad() {
  const { t } = useTranslation("onboarding");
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
      const accountRead = getSubAccountDoc(accountId).catch(() => null);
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
      // Counts from the VPS API (dashboard totals, conversations, workflows): nothing is downloaded.
      const vpsDash = loadDashboard(accountId).catch(() => null);
      const countsRead = Promise.all([
        vpsDash.then((d) => d?.numbers?.total ?? 0),
        // Staff limited to "only assigned data" may not count every deal: count the ones they own or follow.
        isRestrictedUser(user, accountId)
          ? loadAccountDeals(user, accountId).then((list) => list.length).catch(() => 0)
          : vpsDash.then((d) => d?.totals?.deals?.dealCount ?? 0),
        vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/conversations`, { query: { limit: 1 } }).then((r) => (r.conversations || []).length).catch(() => 0),
        vpsDash.then((d) => d?.numbers?.pendingTasks ?? 0),
        listLiveWorkflows(accountId).then((l) => l.length).catch(() => 0),
        getEmailStatus(accountId).catch(() => null),
      ]);
      // The signed-in person's own Gmail / Outlook, if connected.
      const mailboxRead = listMailboxConnections().then((r) => (r?.connections || []).filter((c) => c.status !== "needs_reauth")).catch(() => []);
      // Staff: people invited to this sub-account (filtered below once the sub-account is read). crmListAssignees works
      // for any member; the Users collection does not.
      const teamRead = listAssignees(accountId).catch(() => []);

      const accData = await accountRead;
      if (accData) {
        setAccount({ ...accData, id: accData.id || accountId });
      }

      // Agency team for "Existing Member" in the Assign Staff dialog (agency owners / platform admins only)
      const targetAgencyId = accData?.agency_id || user?.agency_id;
      const agencyTeamRead = !canListAgencyTeam(user, accData) || !targetAgencyId
        ? Promise.resolve([])
        : listUserDocs({ agencyId: targetAgencyId })
          .catch((agencyTeamErr) => {
            console.warn("Could not load agency team members:", agencyTeamErr.message);
            return [];
          });

      const [assignedNums, [numContacts, numDeals, numConvs, numTasks, numAutos, emailAnswer], team, agencyTeam] =
        await Promise.all([twilioRead, countsRead, teamRead, agencyTeamRead]);
      const mailboxes = await mailboxRead;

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
      // Ticked only for the customer's own sender: their verified domain, their own AWS / SendGrid account or their connected
      // mailbox. Emails go out from our address until then, so the step is optional, not missing.
      const mail = emailAnswer ? readEmailStatus(emailAnswer) : null;
      const mailbox = mailboxes.find((c) => c.is_default) || mailboxes[0];
      const ownSender = Boolean(mail && !mail.problem && (mail.domain?.verified || activeOption(mail) !== "platform"));
      const hasEmailSettings = ownSender || Boolean(mailbox);
      const senderEmail = (ownSender && mail.effective_from) || mailbox?.email || "";
      const usingOurAddress = !hasEmailSettings && Boolean(mail?.effective_from);
      const hasStaff = numStaff > 0;

      // Completion is derived from real data only (steps can't be ticked by hand).
      setChecklist(
        getChecklistTemplate(accountId).map((step) => {
          if (step.id === "business_profile") {
            return {
              ...step,
              done: hasBusinessProfile,
              autoDetected: hasBusinessProfile,
              detailBadge: hasBusinessProfile ? tr("onboarding:launchpad.badge.profileComplete") : tr("onboarding:launchpad.badge.profileIncomplete"),
            };
          }
          if (step.id === "twilio_phone") {
            return {
              ...step,
              done: hasPhoneAssigned,
              autoDetected: hasPhoneAssigned,
              detailBadge: hasPhoneAssigned
                ? `${assignedNums[0] || tr("onboarding:launchpad.badge.activeNumber")}`
                : tr("onboarding:launchpad.badge.noNumber"),
            };
          }
          if (step.id === "first_contact") {
            return {
              ...step,
              done: hasContacts,
              autoDetected: hasContacts,
              detailBadge: hasContacts
                ? tr("onboarding:launchpad.badge.contacts", { count: numContacts, n: formatNumber(numContacts) })
                : tr("onboarding:launchpad.badge.noContacts"),
            };
          }
          if (step.id === "first_opportunity") {
            return {
              ...step,
              done: hasOpportunities,
              autoDetected: hasOpportunities,
              detailBadge: hasOpportunities
                ? tr("onboarding:launchpad.badge.opportunities", { count: numDeals, n: formatNumber(numDeals) })
                : tr("onboarding:launchpad.badge.noOpportunities"),
            };
          }
          if (step.id === "first_conversation") {
            return {
              ...step,
              done: hasConversations,
              autoDetected: hasConversations,
              detailBadge: hasConversations
                ? tr("onboarding:launchpad.badge.conversations", { count: numConvs, n: formatNumber(numConvs) })
                : tr("onboarding:launchpad.badge.noConversations"),
            };
          }
          if (step.id === "automation_workflow") {
            return {
              ...step,
              done: hasAutomations,
              autoDetected: hasAutomations,
              detailBadge: hasAutomations ? tr("onboarding:launchpad.badge.workflow") : tr("onboarding:launchpad.badge.noWorkflow"),
            };
          }
          if (step.id === "email_settings") {
            return {
              ...step,
              done: hasEmailSettings,
              autoDetected: hasEmailSettings,
              optional: usingOurAddress,
              detailBadge: hasEmailSettings ? senderEmail : usingOurAddress ? tr("onboarding:launchpad.badge.ourSender") : tr("onboarding:launchpad.badge.noSender"),
            };
          }
          if (step.id === "team_staff") {
            return {
              ...step,
              done: hasStaff,
              autoDetected: hasStaff,
              detailBadge: hasStaff ? tr("onboarding:launchpad.badge.team", { count: numStaff, n: formatNumber(numStaff) }) : tr("onboarding:launchpad.badge.noTeam"),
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
    toast.success(t("launchpad.updated"));
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (!newTaskForm.title.trim()) {
      toast.error(t("launchpad.task.needTitle"));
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
      await vpsAdd(accountId, "Activity", task);
      toast.success(t("launchpad.task.created"));
      setShowTaskModal(false);
      setNewTaskForm({ title: "", due_date: "", priority: "medium" });
      setTasksDueCount((prev) => prev + 1);
    } catch (err) {
      console.error("Error creating task:", err);
      toast.error(t("launchpad.task.failed"));
    }
  };

  // Invite new staff with the same callable My Staff uses (inviteSubAccountStaff): it creates or
  // reuses the user, assigns them here and emails a set-password link.
  const handleInviteNewStaff = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!inviteEmail.trim()) {
      toast.error(t("launchpad.invite.needEmail"));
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
          toast.warning(t("launchpad.invite.addedNoEmail", { email }));
        } else {
          toast.success(res.data?.isNew ? t("launchpad.invite.sent", { email }) : t("launchpad.invite.access", { email }));
        }
        setCreatedMemberResult({ email, isNew: Boolean(res.data?.isNew), emailSent: res.data?.emailSent !== false });
        evaluateSteps();
      } else {
        throw new Error(res.data?.message || t("launchpad.invite.failed"));
      }
    } catch (err) {
      console.error("Error inviting staff:", err);
      toast.error(err.message || t("launchpad.invite.failed"));
    } finally {
      setSendingInvite(false);
    }
  };

  // Assign existing agency member to this sub-account
  const handleAssignExistingStaff = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedExistingMemberId) {
      toast.error(t("launchpad.assign.needMember"));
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

      toast.success(t("launchpad.assign.done"));
      setShowInviteModal(false);
      setSelectedExistingMemberId("");
      evaluateSteps();
    } catch (err) {
      console.error("Error assigning staff:", err);
      toast.error(err?.message || t("launchpad.assign.failed"));
    } finally {
      setAssigningExisting(false);
    }
  };

  const copyToClipboard = (text, fieldName) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    toast.success(t("launchpad.copied", { field: fieldName }));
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
  // An optional step that is not done does not hold the progress back.
  const countedSteps = checklist.filter((s) => s.done || !s.optional);
  const progressPercent = Math.round((completedCount / countedSteps.length) * 100);

  const filteredSteps = checklist.filter((s) => {
    if (filter === "pending") return !s.done;
    if (filter === "completed") return s.done;
    return true;
  });

  if (loading) {
    return (
      <Page width="narrow">
        <PageHeader title={t("launchpad.title")} description={t("launchpad.description")} />
        <Section>
          <SkeletonGroup label={t("common:status.loading")}>
            <Skeleton className="h-3 w-24" />
            <Skeleton className="mt-3 h-6 w-48" />
            <Skeleton className="mt-5 h-1.5 w-full rounded-full" />
            <div className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
              {["w-20", "w-14", "w-16", "w-24"].map((w) => (
                <div key={w} className="space-y-2.5 bg-surface-1 px-4 py-3.5"><Skeleton className={`h-2.5 ${w}`} /><Skeleton className="h-4 w-10" /></div>
              ))}
            </div>
          </SkeletonGroup>
        </Section>
        <Section flush title={t("launchpad.stepsTitle")}>
          <SkeletonList rows={8} className="border-t border-line" />
        </Section>
      </Page>
    );
  }

  const nextStepId = countedSteps.find((s) => !s.done)?.id;
  const filterItems = [
    { key: "all", label: t("launchpad.filter.all", { n: checklist.length }) },
    { key: "pending", label: t("launchpad.filter.pending", { n: checklist.length - completedCount }) },
    { key: "completed", label: t("launchpad.filter.done", { n: completedCount }) },
  ];
  const fieldLabel = "mb-1.5 block text-[12.5px] font-medium text-ink-2";
  const selectCls =
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

  return (
    <Page width="narrow">
      <PageHeader
        eyebrow={account?.name || undefined}
        title={t("launchpad.title")}
        description={t("launchpad.description")}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={handleManualRefresh} disabled={refreshing}>
              <RefreshCw aria-hidden="true" className={cn(refreshing && "animate-spin")} />
              {refreshing ? t("launchpad.checking") : t("launchpad.checkAgain")}
            </Button>
            {accountViewer ? (
              <LockedButton
                size="sm"
                variant="default"
                icon={Plus}
                label={t("launchpad.perm.tasks")}
                requestKey="contacts:edit_contacts"
                accountId={accountId}
                reason={t("launchpad.perm.viewer")}
              >
                {t("launchpad.task.new")}
              </LockedButton>
            ) : (
              <Button size="sm" onClick={() => setShowTaskModal(true)}>
                <Plus aria-hidden="true" />
                {t("launchpad.task.new")}
              </Button>
            )}
          </>
        }
      />

      <Section>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[12.5px] font-medium text-ink-3">{t("launchpad.progress")}</p>
            <p className="mt-1 text-[22px] font-semibold leading-7 tabular-nums text-ink">
              {t("launchpad.stepsDone", { done: completedCount, count: countedSteps.length })}
            </p>
          </div>
          <p className="text-[13px] font-medium tabular-nums text-ink-2">{t("launchpad.percent", { n: progressPercent })}</p>
        </div>
        <div
          className="mt-4 flex gap-1"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={countedSteps.length}
          aria-valuenow={completedCount}
          aria-label={t("launchpad.progress")}
        >
          {countedSteps.map((s) => (
            <span
              key={s.id}
              className={cn("h-1.5 flex-1 rounded-full transition-colors", s.done ? "bg-primary" : "bg-surface-4")}
            />
          ))}
        </div>
        <dl className="mt-5 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-4">
          {[
            { key: "conversations", label: t("launchpad.count.conversations"), value: conversationsCount, to: `/account/${accountId}/conversations` },
            { key: "tasks", label: t("launchpad.count.tasks"), value: tasksDueCount },
            { key: "contacts", label: t("launchpad.count.contacts"), value: contactsCount, to: `/account/${accountId}/contacts` },
            { key: "opportunities", label: t("launchpad.count.opportunities"), value: dealsCount, to: `/account/${accountId}/opportunities` },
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
              <Link key={m.key} to={m.to} className="group block bg-surface-1 px-4 py-3 transition-colors hover:bg-surface-2">
                {inner}
              </Link>
            ) : (
              <div key={m.key} className="bg-surface-1 px-4 py-3">{inner}</div>
            );
          })}
        </dl>
      </Section>

      <Section
        flush
        title={t("launchpad.stepsTitle")}
        actions={<Segmented items={filterItems} value={filter} onChange={setFilter} />}
      >
        {filteredSteps.length === 0 ? (
          <EmptyState
            compact
            className="border-t border-line"
            icon={CheckCircle2}
            title={filter === "completed" ? t("launchpad.empty.noneDone") : t("launchpad.empty.allDone")}
            body={filter === "completed" ? t("launchpad.empty.noneDoneBody") : t("launchpad.empty.allDoneBody")}
            action={
              <Button variant="outline" size="sm" onClick={() => setFilter("all")}>
                {t("launchpad.showAll")}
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
                      aria-label={step.done ? t("launchpad.done") : t("launchpad.notDone")}
                      title={step.done ? t("launchpad.done") : t("launchpad.notDone")}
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
                        {isNext && <StatusPill tone="blue" dot={false}>{t("launchpad.next")}</StatusPill>}
                        {step.optional && <StatusPill tone="neutral" dot={false}>{t("launchpad.optional")}</StatusPill>}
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
                            <span className="text-emerald-400">{t("launchpad.detected")}</span>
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
                        label={t("launchpad.perm.invite")}
                        requestKey="settings:my-staff"
                        accountId={accountId}
                        help={t("launchpad.perm.inviteHelp")}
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
            <DialogTitle>{t("launchpad.task.new")}</DialogTitle>
            <DialogDescription>{t("launchpad.task.intro")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateTask} className="space-y-4">
            <div>
              <label htmlFor="lp-task-title" className={fieldLabel}>{t("launchpad.task.title")}</label>
              <Input
                id="lp-task-title"
                type="text"
                required
                autoComplete="off"
                placeholder={t("launchpad.task.placeholder")}
                value={newTaskForm.title}
                onChange={(e) => setNewTaskForm({ ...newTaskForm, title: e.target.value })}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="lp-task-due" className={fieldLabel}>{t("launchpad.task.due")}</label>
                <Input
                  id="lp-task-due"
                  type="date"
                  value={newTaskForm.due_date}
                  onChange={(e) => setNewTaskForm({ ...newTaskForm, due_date: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="lp-task-priority" className={fieldLabel}>{t("launchpad.task.priority")}</label>
                <select
                  id="lp-task-priority"
                  value={newTaskForm.priority}
                  onChange={(e) => setNewTaskForm({ ...newTaskForm, priority: e.target.value })}
                  className={selectCls}
                >
                  <option value="low">{t("launchpad.task.low")}</option>
                  <option value="medium">{t("launchpad.task.medium")}</option>
                  <option value="high">{t("launchpad.task.high")}</option>
                </select>
              </div>
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setShowTaskModal(false)}>
                {t("common:actions.cancel")}
              </Button>
              <Button type="submit">{t("launchpad.task.create")}</Button>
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
            <DialogTitle>{t("launchpad.invite.title")}</DialogTitle>
            <DialogDescription>{t("launchpad.invite.intro")}</DialogDescription>
          </DialogHeader>

          {createdMemberResult ? (
            <div className="space-y-4">
              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-4">
                <p className="flex items-center gap-2 text-[13px] font-medium text-emerald-300">
                  <CheckCircle2 aria-hidden="true" className="h-4 w-4" />
                  {createdMemberResult.isNew ? t("launchpad.invite.addedTitle") : t("launchpad.invite.accessTitle")}
                </p>
                <p className="mt-1 text-[12.5px] text-ink-3">
                  {createdMemberResult.emailSent
                    ? createdMemberResult.isNew
                      ? t("launchpad.invite.emailedNew", { email: createdMemberResult.email })
                      : t("launchpad.invite.emailedExisting", { email: createdMemberResult.email })
                    : t("launchpad.invite.emailFailed", { email: createdMemberResult.email })}
                </p>
                <dl className="mt-3 divide-y divide-line rounded-lg border border-line bg-surface-1 text-[13px]">
                  <div className="flex items-center justify-between gap-3 px-3 py-2">
                    <dt className="text-ink-3">{t("launchpad.invite.email")}</dt>
                    <dd className="flex min-w-0 items-center gap-1">
                      <span className="truncate text-ink">{createdMemberResult.email}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        aria-label={t("launchpad.invite.copyEmail")}
                        onClick={() => copyToClipboard(createdMemberResult.email, t("launchpad.invite.email"))}
                      >
                        <Copy aria-hidden="true" />
                      </Button>
                    </dd>
                  </div>
                  {createdMemberResult.temporaryPassword && (
                    <div className="flex items-center justify-between gap-3 px-3 py-2">
                      <dt className="text-ink-3">{t("launchpad.invite.tempPassword")}</dt>
                      <dd className="flex items-center gap-1">
                        <code className="font-mono text-[12.5px] text-ink">{createdMemberResult.temporaryPassword}</code>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("launchpad.invite.copyPassword")}
                          onClick={() => copyToClipboard(createdMemberResult.temporaryPassword, t("launchpad.invite.password"))}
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
                  {t("common:actions.done")}
                </Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="space-y-4">
              <Segmented
                className="w-full [&>button]:flex-1"
                items={[
                  { key: "invite", label: t("launchpad.invite.new") },
                  { key: "assign", label: agencyTeamVisible ? t("launchpad.invite.existingN", { n: agencyTeamMembers.length }) : t("launchpad.invite.existing") },
                ]}
                value={staffModalMode}
                onChange={setStaffModalMode}
              />

              {staffModalMode === "invite" ? (
                <form onSubmit={handleInviteNewStaff} className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="lp-first" className={fieldLabel}>{t("launchpad.invite.first")}</label>
                      <Input id="lp-first" type="text" autoComplete="off" placeholder="Alex" /* i18n-ignore: sample name */ value={inviteFirstName} onChange={(e) => setInviteFirstName(e.target.value)} />
                    </div>
                    <div>
                      <label htmlFor="lp-last" className={fieldLabel}>{t("launchpad.invite.last")}</label>
                      <Input id="lp-last" type="text" autoComplete="off" placeholder="Taylor" /* i18n-ignore: sample name */ value={inviteLastName} onChange={(e) => setInviteLastName(e.target.value)} />
                    </div>
                  </div>
                  <div>
                    <label htmlFor="lp-email" className={fieldLabel}>{t("launchpad.invite.workEmail")}</label>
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
                      <span className={fieldLabel}>{t("launchpad.invite.mobile")}</span>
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
                      <label htmlFor="lp-role" className={fieldLabel}>{t("launchpad.invite.role")}</label>
                      <select id="lp-role" value={inviteRole} onChange={(e) => setInviteRole(e.target.value)} className={selectCls}>
                        <option value="staff">{t("launchpad.invite.salesRep")}</option>
                        <option value="sub_account_admin">{t("launchpad.invite.manager")}</option>
                      </select>
                    </div>
                  </div>
                  <DialogFooter className="gap-2 pt-2">
                    <Button type="button" variant="ghost" onClick={() => setShowInviteModal(false)}>
                      {t("common:actions.cancel")}
                    </Button>
                    <Button type="submit" disabled={sendingInvite}>
                      {sendingInvite && <Loader2 aria-hidden="true" className="animate-spin" />}
                      {sendingInvite ? t("launchpad.invite.sending") : t("launchpad.invite.send")}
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
                      title={t("launchpad.assign.ownerOnly")}
                      body={t("launchpad.assign.ownerOnlyBody")}
                    />
                  ) : agencyTeamMembers.length === 0 ? (
                    <EmptyState
                      compact
                      className="rounded-lg border border-line"
                      icon={Users}
                      title={t("launchpad.assign.none")}
                      body={t("launchpad.assign.noneBody")}
                    />
                  ) : (
                    <div>
                      <label htmlFor="lp-member" className={fieldLabel}>{t("launchpad.assign.member")}</label>
                      <select
                        id="lp-member"
                        value={selectedExistingMemberId}
                        onChange={(e) => setSelectedExistingMemberId(e.target.value)}
                        className={selectCls}
                      >
                        <option value="">{t("launchpad.assign.pick")}</option>
                        {agencyTeamMembers.map((m) => {
                          const isAssigned = Array.isArray(m.assigned_subaccounts) && m.assigned_subaccounts.includes(accountId);
                          return (
                            <option key={m.id} value={m.id}>
                              {m.display_name || m.email} ({m.role || "staff"}){isAssigned ? ` · ${t("launchpad.assign.already")}` : ""}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  )}
                  <DialogFooter className="gap-2 pt-2">
                    <Button type="button" variant="ghost" onClick={() => setShowInviteModal(false)}>
                      {t("common:actions.cancel")}
                    </Button>
                    <Button type="submit" disabled={assigningExisting || !selectedExistingMemberId}>
                      {assigningExisting && <Loader2 aria-hidden="true" className="animate-spin" />}
                      {assigningExisting ? t("launchpad.assign.assigning") : t("launchpad.assign.submit")}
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
