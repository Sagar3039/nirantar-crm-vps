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
} from "lucide-react";
import PhoneInput from "@/components/ui/phone-input";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  updateDoc,
  addDoc,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Page, PageHeader, Section, Segmented, EmptyState, StatusPill } from "@/components/app/kit";

const DEFAULT_PERMISSIONS_BY_ROLE = {
  staff: {
    calling: { make_calls: true, receive_calls: true, recordings: false },
    conversations: { view: true, send: true, delete: false },
    contacts: { view: true, create: true, edit: true, delete: false, export_import: false },
    calendars: { view: true, book: true, delete: false },
    opportunities: { view: true, edit: true, delete: false },
    marketing: { view: false, edit: false },
  },
  sub_account_admin: {
    calling: { make_calls: true, receive_calls: true, recordings: true },
    conversations: { view: true, send: true, delete: true },
    contacts: { view: true, create: true, edit: true, delete: true, export_import: true },
    calendars: { view: true, book: true, delete: true },
    opportunities: { view: true, edit: true, delete: true },
    marketing: { view: true, edit: true },
  },
};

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
      // 1. Fetch SubAccount doc
      const accSnap = await getDoc(doc(db, "SubAccount", accountId));
      const accData = accSnap.exists() ? accSnap.data() : null;
      if (accData) {
        setAccount({ id: accSnap.id, ...accData });
      }

      // 2. Fetch Assigned Twilio Phone Numbers
      let assignedNums = [];
      try {
        const twilioRes = await httpsCallable(functions, "getTwilioNumbers")({ accountId });
        const rawAssigned = twilioRes.data?.assigned || [];
        const def = twilioRes.data?.defaultNumber;
        assignedNums = def && rawAssigned.includes(def) ? [def, ...rawAssigned.filter((n) => n !== def)] : rawAssigned;
      } catch (twErr) {
        console.warn("Notice checking callable Twilio numbers:", twErr.message);
      }
      if (assignedNums.length === 0) {
        if (accData?.twilio_phone_number) assignedNums.push(accData.twilio_phone_number);
        if (accData?.phone_number && !assignedNums.includes(accData.phone_number)) {
          assignedNums.push(accData.phone_number);
        }
      }
      setAssignedPhoneNumbers(assignedNums);

      // 3. Fetch Contacts
      const contactsSnap = await getDocs(
        query(collection(db, "Contact"), where("sub_account_id", "==", accountId))
      ).catch(() => ({ docs: [] }));
      const numContacts = contactsSnap.docs?.length || 0;
      setContactsCount(numContacts);

      // 4. Fetch Opportunities
      const dealsSnap = await getDocs(
        query(collection(db, "Opportunity"), where("sub_account_id", "==", accountId))
      ).catch(() => ({ docs: [] }));
      const numDeals = dealsSnap.docs?.length || 0;
      setDealsCount(numDeals);

      // 5. Fetch Activities (Conversations, Calls, Tasks)
      const [convsSnap, tasksSnap] = await Promise.all([
        getDocs(
          query(
            collection(db, "Activity"),
            where("sub_account_id", "==", accountId),
            where("type", "in", ["sms", "call", "voice", "email", "message"])
          )
        ).catch(() => ({ docs: [] })),
        getDocs(
          query(
            collection(db, "Activity"),
            where("sub_account_id", "==", accountId),
            where("type", "==", "task")
          )
        ).catch(() => ({ docs: [] })),
      ]);
      const numConvs = convsSnap.docs?.length || 0;
      const numTasks = tasksSnap.docs?.length || 0;
      setConversationsCount(numConvs);
      setTasksDueCount(numTasks);

      // 6. Fetch Automations
      const autoSnap = await getDocs(
        query(collection(db, "Automation"), where("sub_account_id", "==", accountId))
      ).catch(() => ({ docs: [] }));
      const numAutos = autoSnap.docs?.length || 0;
      setAutomationsCount(numAutos);

      // 7. Fetch Staff / Assigned Users
      let numStaff = 0;
      try {
        const usersSnap = await getDocs(
          query(
            collection(db, "Users"),
            where("assigned_subaccounts", "array-contains", accountId)
          )
        ).catch(() => ({ docs: [] }));
        numStaff = usersSnap.docs?.length || (accData?.owner_uid || accData?.owner_email ? 1 : 0);
      } catch (uErr) {
        numStaff = accData?.owner_uid || accData?.owner_email ? 1 : 0;
      }
      setStaffCount(numStaff);

      // Fetch Agency Team Members for Assignment Modal
      const targetAgencyId = accData?.agency_id || user?.agency_id;
      if (targetAgencyId) {
        try {
          const agencyUsersSnap = await getDocs(
            query(collection(db, "Users"), where("agency_id", "==", targetAgencyId))
          ).catch(() => ({ docs: [] }));
          const memberList = (agencyUsersSnap.docs || []).map((d) => ({
            id: d.id,
            ...d.data(),
          }));
          setAgencyTeamMembers(memberList);
        } catch (agencyTeamErr) {
          console.warn("Could not load agency team members:", agencyTeamErr.message);
        }
      }

      // Evaluate live completion conditions
      const hasBusinessProfile = Boolean(
        accData?.name &&
          (accData?.address ||
            accData?.city ||
            accData?.email ||
            accData?.phone_number ||
            accData?.timezone)
      );
      const hasPhoneAssigned =
        assignedNums.length > 0 ||
        Boolean(accData?.phone_number || accData?.twilio_phone_number);
      const hasContacts = numContacts > 0;
      const hasOpportunities = numDeals > 0;
      const hasConversations = numConvs > 0;
      const hasAutomations =
        numAutos > 0 || Boolean(accData?.launchpad_steps?.automation_workflow);
      const hasEmailSettings = Boolean(
        accData?.sender_email || accData?.email || accData?.launchpad_steps?.email_settings
      );
      const hasStaff = numStaff > 0 || Boolean(accData?.owner_uid || accData?.owner_email) || Boolean(accData?.launchpad_steps?.team_staff);

      const manualSteps = accData?.launchpad_steps || {};

      // Update state with live verification
      setChecklist(
        getChecklistTemplate(accountId).map((step) => {
          if (step.id === "business_profile") {
            return {
              ...step,
              done: hasBusinessProfile || Boolean(manualSteps.business_profile),
              autoDetected: hasBusinessProfile,
              detailBadge: hasBusinessProfile ? "Profile complete" : "Profile incomplete",
            };
          }
          if (step.id === "twilio_phone") {
            return {
              ...step,
              done: hasPhoneAssigned || Boolean(manualSteps.twilio_phone),
              autoDetected: hasPhoneAssigned,
              detailBadge: hasPhoneAssigned
                ? `${assignedNums[0] || "Active Number"}`
                : "No number yet",
            };
          }
          if (step.id === "first_contact") {
            return {
              ...step,
              done: hasContacts || Boolean(manualSteps.first_contact),
              autoDetected: hasContacts,
              detailBadge: hasContacts
                ? `${numContacts} contact${numContacts === 1 ? "" : "s"}`
                : "No contacts yet",
            };
          }
          if (step.id === "first_opportunity") {
            return {
              ...step,
              done: hasOpportunities || Boolean(manualSteps.first_opportunity),
              autoDetected: hasOpportunities,
              detailBadge: hasOpportunities
                ? `${numDeals} opportunit${numDeals === 1 ? "y" : "ies"}`
                : "No opportunities yet",
            };
          }
          if (step.id === "first_conversation") {
            return {
              ...step,
              done: hasConversations || Boolean(manualSteps.first_conversation),
              autoDetected: hasConversations,
              detailBadge: hasConversations
                ? `${numConvs} conversation${numConvs === 1 ? "" : "s"} logged`
                : "Nothing logged yet",
            };
          }
          if (step.id === "automation_workflow") {
            return {
              ...step,
              done: hasAutomations || Boolean(manualSteps.automation_workflow),
              autoDetected: hasAutomations,
              detailBadge: hasAutomations ? "Workflow set up" : "No workflow yet",
            };
          }
          if (step.id === "email_settings") {
            return {
              ...step,
              done: hasEmailSettings || Boolean(manualSteps.email_settings),
              autoDetected: hasEmailSettings,
              detailBadge: hasEmailSettings
                ? accData?.sender_email || "Sender set up"
                : "No sender yet",
            };
          }
          if (step.id === "team_staff") {
            return {
              ...step,
              done: hasStaff || Boolean(manualSteps.team_staff),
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

  // Toggle step completion manually and persist in Firestore
  const toggleStepDone = async (stepId) => {
    const updated = checklist.map((s) =>
      s.id === stepId ? { ...s, done: !s.done } : s
    );
    setChecklist(updated);

    const stepsMap = {};
    updated.forEach((s) => {
      stepsMap[s.id] = s.done;
    });

    try {
      await updateDoc(doc(db, "SubAccount", accountId), {
        launchpad_steps: stepsMap,
        updated_at: new Date().toISOString(),
      });
      toast.success("Step updated");
    } catch (err) {
      console.warn("Error updating launchpad step:", err);
    }
  };

  const handleCreateTask = async (e) => {
    e.preventDefault();
    if (!newTaskForm.title.trim()) {
      toast.error("Please enter a task title");
      return;
    }

    try {
      await addDoc(collection(db, "Activity"), {
        sub_account_id: accountId,
        type: "task",
        status: "pending",
        title: newTaskForm.title.trim(),
        priority: newTaskForm.priority,
        due_date: newTaskForm.due_date || null,
        created_date: new Date().toISOString(),
        created_at: new Date().toISOString(),
      });
      toast.success("Task created successfully!");
      setShowTaskModal(false);
      setNewTaskForm({ title: "", due_date: "", priority: "medium" });
      setTasksDueCount((prev) => prev + 1);
    } catch (err) {
      console.error("Error creating task:", err);
      toast.error("Failed to create task");
    }
  };

  // Invite new staff member via cloud function addTeamMember
  const handleInviteNewStaff = async (e) => {
    e.preventDefault();
    if (!inviteEmail.trim()) {
      toast.error("Please enter an email address");
      return;
    }

    setSendingInvite(true);
    try {
      const targetAgencyId = account?.agency_id || user?.agency_id || null;
      const rawInvitePhone = (invitePhone || "").trim();
      const cleanInvitePhone = rawInvitePhone
        ? (rawInvitePhone.startsWith("+")
            ? `+${rawInvitePhone.slice(1).replace(/\D/g, "")}`
            : `+91${rawInvitePhone.replace(/\D/g, "")}`)
        : null;

      const res = await httpsCallable(
        functions,
        "addTeamMember"
      )({
        firstName: inviteFirstName.trim() || "Staff",
        lastName: inviteLastName.trim() || "Member",
        email: inviteEmail.trim().toLowerCase(),
        phoneNumber: cleanInvitePhone,
        role: inviteRole,
        agencyId: targetAgencyId,
        assignedSubaccounts: [accountId],
        permissions: DEFAULT_PERMISSIONS_BY_ROLE[inviteRole] || {},
      });

      if (res.data?.success) {
        toast.success(`Staff member ${inviteEmail} invited successfully!`);
        setCreatedMemberResult(res.data);
        await toggleStepDone("team_staff");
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
      await toggleStepDone("team_staff");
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

  const handleActionClick = (step) => {
    if (step.actionType === "route") {
      navigate(step.route);
    } else if (step.actionType === "invite_modal") {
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
    "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-sm text-ink transition-[border-color,box-shadow] hover:border-[#3e3e44] focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25";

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
            <Button size="sm" onClick={() => setShowTaskModal(true)}>
              <Plus aria-hidden="true" />
              New Task
            </Button>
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
                    <button
                      type="button"
                      onClick={() => toggleStepDone(step.id)}
                      aria-pressed={step.done}
                      aria-label={step.done ? `Mark "${step.title}" as not done` : `Mark "${step.title}" as done`}
                      className="mt-0.5 shrink-0 rounded-full transition-transform active:scale-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    >
                      {step.done ? (
                        <CheckCircle2 aria-hidden="true" className="h-5 w-5 text-emerald-400" />
                      ) : (
                        <Circle aria-hidden="true" className="h-5 w-5 text-ink-4 transition-colors hover:text-ink-2" />
                      )}
                    </button>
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
                  Member created and assigned
                </p>
                <p className="mt-1 text-[12.5px] text-ink-3">Share these sign-in details with {createdMemberResult.email}.</p>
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
                  { key: "assign", label: `Existing Member (${agencyTeamMembers.length})` },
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
                  {agencyTeamMembers.length === 0 ? (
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
