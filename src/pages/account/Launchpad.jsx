import React, { useState, useEffect, useCallback } from "react";
import { useParams, useNavigate } from "react-router-dom";
import {
  Rocket,
  CheckCircle2,
  Circle,
  MessageSquare,
  CheckSquare,
  Plus,
  ArrowRight,
  PhoneCall,
  Mail,
  Sparkles,
  Users,
  Check,
  Zap,
  X,
  RefreshCw,
  Building2,
  TrendingUp,
  ShieldCheck,
  Copy,
  Key,
  Shield,
  UserCheck,
  Loader2,
  SlidersHorizontal,
} from "lucide-react";
import PhoneInput from "@/components/ui/phone-input";
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  addDoc,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { toast } from "sonner";
import { cn } from "@/lib/utils";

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
    title: "Complete Business Profile & Location Details",
    description:
      "Set your sub-account company name, business email, phone number, address, and timezone for proper appointment scheduling.",
    category: "Account Setup",
    icon: Building2,
    color: "text-blue-600 bg-blue-50 border-blue-200 dark:bg-blue-950/50 dark:border-blue-800",
    actionText: "Edit Business Profile",
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=business-profile`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "twilio_phone",
    title: "Assign a Dedicated Twilio Phone Number",
    description:
      "Assign a verified Twilio number to place WebRTC browser calls, receive incoming calls, and send 2-way SMS.",
    category: "Voice & SMS",
    icon: PhoneCall,
    color: "text-emerald-600 bg-emerald-50 border-emerald-200 dark:bg-emerald-950/50 dark:border-emerald-800",
    actionText: "Configure Phone System",
    actionType: "route",
    route: `/account/${accId}/phone-system`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_contact",
    title: "Add or Import Your First Contact",
    description:
      "Create a customer record or import a CSV contact list with tags and custom fields to start managing leads.",
    category: "Database",
    icon: Users,
    color: "text-indigo-600 bg-indigo-50 border-indigo-200 dark:bg-indigo-950/50 dark:border-indigo-800",
    actionText: "Manage Contacts",
    actionType: "route",
    route: `/account/${accId}/contacts`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_opportunity",
    title: "Create a Pipeline Deal / Opportunity",
    description:
      "Track active deals in the visual Kanban sales pipeline with deal values, close dates, and probability weighting.",
    category: "Sales Pipeline",
    icon: TrendingUp,
    color: "text-purple-600 bg-purple-50 border-purple-200 dark:bg-purple-950/50 dark:border-purple-800",
    actionText: "View Pipeline",
    actionType: "route",
    route: `/account/${accId}/opportunities`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "first_conversation",
    title: "Send a Message or Place a Phone Call",
    description:
      "Test outbound 2-way SMS, WhatsApp, or browser WebRTC click-to-dial to verify real-time communication logging.",
    category: "Conversations",
    icon: MessageSquare,
    color: "text-blue-600 bg-blue-50 border-blue-200 dark:bg-blue-950/50 dark:border-blue-800",
    actionText: "Open Conversations",
    actionType: "route",
    route: `/account/${accId}/conversations`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "automation_workflow",
    title: "Configure an Automated Speed-to-Lead Workflow",
    description:
      "Build or activate a multi-step automation workflow with instant SMS auto-responders and pipeline stage triggers.",
    category: "Automation",
    icon: Zap,
    color: "text-amber-600 bg-amber-50 border-amber-200 dark:bg-amber-950/50 dark:border-amber-800",
    actionText: "Create Workflow",
    actionType: "route",
    route: `/account/${accId}/automation`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "email_settings",
    title: "Configure Verified SendGrid Email Sender",
    description:
      "Set up your verified company sender address to dispatch transactional notifications and broadcast marketing campaigns.",
    category: "Email Services",
    icon: Mail,
    color: "text-rose-600 bg-rose-50 border-rose-200 dark:bg-rose-950/50 dark:border-rose-800",
    actionText: "Configure Email",
    actionType: "route",
    route: `/account/${accId}/settings-account?tab=email-services`,
    done: false,
    autoDetected: false,
    detailBadge: "",
  },
  {
    id: "team_staff",
    title: "Assign a Team Staff Member or Sales Rep",
    description:
      "Invite team members or assign staff users to this sub-account to distribute lead queues and monitor performance.",
    category: "Team & Permissions",
    icon: ShieldCheck,
    color: "text-cyan-600 bg-cyan-50 border-cyan-200 dark:bg-cyan-950/50 dark:border-cyan-800",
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
              detailBadge: hasBusinessProfile ? "Profile Active" : "Incomplete",
            };
          }
          if (step.id === "twilio_phone") {
            return {
              ...step,
              done: hasPhoneAssigned || Boolean(manualSteps.twilio_phone),
              autoDetected: hasPhoneAssigned,
              detailBadge: hasPhoneAssigned
                ? `${assignedNums[0] || "Active Number"}`
                : "No Number Assigned",
            };
          }
          if (step.id === "first_contact") {
            return {
              ...step,
              done: hasContacts || Boolean(manualSteps.first_contact),
              autoDetected: hasContacts,
              detailBadge: hasContacts
                ? `${numContacts} Contact${numContacts === 1 ? "" : "s"} Live`
                : "0 Contacts",
            };
          }
          if (step.id === "first_opportunity") {
            return {
              ...step,
              done: hasOpportunities || Boolean(manualSteps.first_opportunity),
              autoDetected: hasOpportunities,
              detailBadge: hasOpportunities
                ? `${numDeals} Deal${numDeals === 1 ? "" : "s"} in Board`
                : "0 Deals",
            };
          }
          if (step.id === "first_conversation") {
            return {
              ...step,
              done: hasConversations || Boolean(manualSteps.first_conversation),
              autoDetected: hasConversations,
              detailBadge: hasConversations
                ? `${numConvs} Communication${numConvs === 1 ? "" : "s"}`
                : "0 Activities",
            };
          }
          if (step.id === "automation_workflow") {
            return {
              ...step,
              done: hasAutomations || Boolean(manualSteps.automation_workflow),
              autoDetected: hasAutomations,
              detailBadge: hasAutomations ? "Active Workflows" : "Not Configured",
            };
          }
          if (step.id === "email_settings") {
            return {
              ...step,
              done: hasEmailSettings || Boolean(manualSteps.email_settings),
              autoDetected: hasEmailSettings,
              detailBadge: hasEmailSettings
                ? accData?.sender_email || "Sender Configured"
                : "Not Configured",
            };
          }
          if (step.id === "team_staff") {
            return {
              ...step,
              done: hasStaff || Boolean(manualSteps.team_staff),
              autoDetected: hasStaff,
              detailBadge: hasStaff ? `${numStaff} Staff Assigned` : "0 Staff",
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
    toast.success("Launchpad status synchronized with live database!");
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
      toast.success("Step status updated!");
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
      <div className="flex flex-col items-center justify-center min-h-[400px] gap-3">
        <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <p className="text-xs text-muted-foreground font-medium animate-pulse">
          Loading Workspace Launchpad...
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto py-6 sm:py-8 px-4 sm:px-6 lg:px-8 space-y-6 sm:space-y-8 animate-in fade-in-0 duration-200">
      
      {/* Top Welcome & Launch Progress Header Banner */}
      <div className="rounded-3xl bg-card border border-border p-6 sm:p-8 shadow-xs relative overflow-hidden flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div className="space-y-2.5 max-w-xl">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center gap-1.5 px-3 py-0.5 rounded-full bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300 text-xs font-bold border border-blue-200/60 dark:border-blue-800">
              <Rocket className="w-3.5 h-3.5" />
              <span>Sub-Account Launchpad</span>
            </div>
            {account?.name && (
              <span className="text-xs font-bold text-muted-foreground">
                • {account.name}
              </span>
            )}
          </div>

          <h1 className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
            Account Setup Checklist
          </h1>

          <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed">
            Steps below automatically mark as complete in real-time as you configure phone numbers, import leads, launch deals, and send communications.
          </p>

          {/* Progress Bar */}
          <div className="pt-2 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-foreground">Workspace Readiness</span>
              <span className="text-primary font-mono">
                {completedCount} of {checklist.length} Completed ({progressPercent}%)
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-500 rounded-full"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 flex-shrink-0">
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={refreshing}
            className="px-4 py-2.5 rounded-2xl border border-border bg-background hover:bg-muted text-xs font-bold text-foreground flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
            title="Scan database for live completions"
          >
            <RefreshCw
              className={cn(
                "w-3.5 h-3.5 text-muted-foreground",
                refreshing && "animate-spin text-primary"
              )}
            />
            <span>{refreshing ? "Scanning DB..." : "Scan & Verify"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCreatedMemberResult(null);
              setShowInviteModal(true);
            }}
            className="px-4 py-2.5 rounded-2xl border border-border bg-background hover:bg-muted text-xs font-bold text-foreground flex items-center gap-1.5 transition-colors shadow-2xs cursor-pointer"
          >
            <Users className="w-3.5 h-3.5 text-muted-foreground" />
            <span>Assign Staff</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTaskModal(true)}
            className="px-4 py-2.5 rounded-2xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>New Task</span>
          </button>
        </div>
      </div>

      {/* Live Workspace Metrics KPI Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        {/* Metric 1: Logged Activities */}
        <div
          onClick={() => navigate(`/account/${accountId}/conversations`)}
          className="p-5 rounded-3xl bg-card border border-border hover:border-blue-400/50 hover:shadow-xs transition-all cursor-pointer group flex items-center justify-between"
        >
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground font-semibold">Logged Activities</span>
            <p className="text-2xl font-black text-foreground font-mono">{conversationsCount}</p>
            <span className="text-[11px] text-blue-600 dark:text-blue-400 flex items-center gap-1 font-bold group-hover:underline">
              Open Inbox <ArrowRight className="w-3 h-3" />
            </span>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-blue-50 text-blue-600 dark:bg-blue-950/60 dark:text-blue-400 flex items-center justify-center">
            <MessageSquare className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 2: Pending Tasks */}
        <div
          onClick={() => setShowTaskModal(true)}
          className="p-5 rounded-3xl bg-card border border-border hover:border-amber-400/50 hover:shadow-xs transition-all cursor-pointer group flex items-center justify-between"
        >
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground font-semibold">Pending Tasks</span>
            <p className="text-2xl font-black text-foreground font-mono">{tasksDueCount}</p>
            <span className="text-[11px] text-amber-600 dark:text-amber-400 flex items-center gap-1 font-bold group-hover:underline">
              Add Task <Plus className="w-3 h-3" />
            </span>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400 flex items-center justify-center">
            <CheckSquare className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 3: Active Contacts */}
        <div
          onClick={() => navigate(`/account/${accountId}/contacts`)}
          className="p-5 rounded-3xl bg-card border border-border hover:border-emerald-400/50 hover:shadow-xs transition-all cursor-pointer group flex items-center justify-between"
        >
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground font-semibold">Total Contacts</span>
            <p className="text-2xl font-black text-foreground font-mono">{contactsCount}</p>
            <span className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 font-bold group-hover:underline">
              View Contacts <ArrowRight className="w-3 h-3" />
            </span>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400 flex items-center justify-center">
            <Users className="w-5 h-5" />
          </div>
        </div>

        {/* Metric 4: Pipeline Deals */}
        <div
          onClick={() => navigate(`/account/${accountId}/opportunities`)}
          className="p-5 rounded-3xl bg-card border border-border hover:border-purple-400/50 hover:shadow-xs transition-all cursor-pointer group flex items-center justify-between"
        >
          <div className="space-y-1">
            <span className="text-xs text-muted-foreground font-semibold">Pipeline Deals</span>
            <p className="text-2xl font-black text-foreground font-mono">{dealsCount}</p>
            <span className="text-[11px] text-purple-600 dark:text-purple-400 flex items-center gap-1 font-bold group-hover:underline">
              View Pipeline <ArrowRight className="w-3 h-3" />
            </span>
          </div>
          <div className="w-11 h-11 rounded-2xl bg-purple-50 text-purple-600 dark:bg-purple-950/60 dark:text-purple-400 flex items-center justify-center">
            <TrendingUp className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Recommended Real Necessary Steps Section */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-1">
          <div>
            <h2 className="text-lg font-black text-foreground tracking-tight">
              Required Setup Steps
            </h2>
            <p className="text-xs text-muted-foreground">
              Real-time verification: Steps complete automatically once configured in the database.
            </p>
          </div>

          {/* Filter tabs */}
          <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-2xl border border-border">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={cn(
                "px-3 py-1 text-xs font-bold rounded-xl transition-all cursor-pointer",
                filter === "all"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              All ({checklist.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("pending")}
              className={cn(
                "px-3 py-1 text-xs font-bold rounded-xl transition-all cursor-pointer",
                filter === "pending"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Pending ({checklist.length - completedCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter("completed")}
              className={cn(
                "px-3 py-1 text-xs font-bold rounded-xl transition-all cursor-pointer",
                filter === "completed"
                  ? "bg-card text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              Completed ({completedCount})
            </button>
          </div>
        </div>

        {/* Checklist Container */}
        <div className="bg-card border border-border rounded-3xl shadow-xs overflow-hidden divide-y divide-border">
          {filteredSteps.map((step) => (
            <div
              key={step.id}
              className={cn(
                "p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors hover:bg-muted/30",
                step.done ? "bg-muted/10" : ""
              )}
            >
              <div className="flex items-start gap-4 flex-1 min-w-0">
                {/* Completion Toggle */}
                <button
                  type="button"
                  onClick={() => toggleStepDone(step.id)}
                  title={step.done ? "Mark as incomplete" : "Mark as complete"}
                  className="mt-1 flex-shrink-0 cursor-pointer focus:outline-none transition-transform active:scale-90"
                >
                  {step.done ? (
                    <CheckCircle2 className="w-5 h-5 text-emerald-600 fill-emerald-50 dark:fill-emerald-950" />
                  ) : (
                    <Circle className="w-5 h-5 text-muted-foreground/40 hover:text-primary transition-colors" />
                  )}
                </button>

                {/* Step Icon */}
                <div
                  className={cn(
                    "w-10 h-10 rounded-2xl flex items-center justify-center border flex-shrink-0",
                    step.color
                  )}
                >
                  <step.icon className="w-4 h-4" />
                </div>

                {/* Text description */}
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3
                      className={cn(
                        "text-xs sm:text-sm font-bold text-foreground",
                        step.done && "line-through text-muted-foreground font-normal"
                      )}
                    >
                      {step.title}
                    </h3>
                    <span className="text-[10px] font-bold px-2.5 py-0.5 rounded-full bg-muted text-muted-foreground uppercase tracking-wider">
                      {step.category}
                    </span>
                    {step.detailBadge && (
                      <span
                        className={cn(
                          "text-[10px] font-mono font-bold px-2 py-0.5 rounded-md",
                          step.done
                            ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
                            : "bg-muted text-muted-foreground border border-border"
                        )}
                      >
                        {step.detailBadge}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {step.description}
                  </p>
                </div>
              </div>

              {/* Action Button & Live Status Badge */}
              <div className="flex items-center gap-2.5 pl-9 sm:pl-0 flex-shrink-0">
                {step.autoDetected && (
                  <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/80 px-2.5 py-1 rounded-xl border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Verified Live</span>
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => handleActionClick(step)}
                  className={cn(
                    "px-4 py-2 text-xs font-bold rounded-2xl transition-all shadow-2xs flex items-center gap-1.5 cursor-pointer active:scale-95",
                    step.done
                      ? "bg-background hover:bg-muted text-foreground border border-border"
                      : "bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-xs"
                  )}
                >
                  <span>{step.actionText}</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}

          {filteredSteps.length === 0 && (
            <div className="text-center py-12 px-4 space-y-2">
              <Sparkles className="w-8 h-8 text-muted-foreground mx-auto" />
              <p className="text-xs sm:text-sm font-bold text-foreground">
                No steps match this filter
              </p>
              <button
                type="button"
                onClick={() => setFilter("all")}
                className="text-xs text-primary font-bold hover:underline cursor-pointer"
              >
                View all steps
              </button>
            </div>
          )}
        </div>
      </div>

      {/* MODAL 1: Create New Task */}
      {showTaskModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-3xl p-6 w-full max-w-md shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2">
                <CheckSquare className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-black text-foreground">Create Workspace Task</h3>
              </div>
              <button
                onClick={() => setShowTaskModal(false)}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreateTask} className="space-y-4">
              <div>
                <label className="text-xs font-bold text-foreground block mb-1">
                  Task Title *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Follow up on proposal or check campaign numbers"
                  value={newTaskForm.title}
                  onChange={(e) =>
                    setNewTaskForm({ ...newTaskForm, title: e.target.value })
                  }
                  className="w-full bg-background border border-input rounded-2xl px-3.5 py-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-bold text-foreground block mb-1">Due Date</label>
                  <input
                    type="date"
                    value={newTaskForm.due_date}
                    onChange={(e) =>
                      setNewTaskForm({ ...newTaskForm, due_date: e.target.value })
                    }
                    className="w-full bg-background border border-input rounded-2xl px-3.5 py-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-foreground block mb-1">Priority</label>
                  <select
                    value={newTaskForm.priority}
                    onChange={(e) =>
                      setNewTaskForm({ ...newTaskForm, priority: e.target.value })
                    }
                    className="w-full bg-background border border-input rounded-2xl px-3.5 py-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                  >
                    <option value="low">Low Priority</option>
                    <option value="medium">Medium Priority</option>
                    <option value="high">High Priority</option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowTaskModal(false)}
                  className="px-4 py-2 text-xs font-bold rounded-2xl border border-border hover:bg-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-xs font-bold rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white cursor-pointer shadow-xs active:scale-95"
                >
                  Save Task
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: Assign / Invite Team Member */}
      {showInviteModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-3xl p-6 w-full max-w-lg shadow-2xl space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-black text-foreground">
                  Assign Staff to Workspace
                </h3>
              </div>
              <button
                onClick={() => {
                  setShowInviteModal(false);
                  setCreatedMemberResult(null);
                }}
                className="text-muted-foreground hover:text-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Generated Member Result Card */}
            {createdMemberResult ? (
              <div className="space-y-4 py-2 animate-in fade-in duration-200">
                <div className="p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 space-y-2">
                  <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300 font-bold text-xs">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Member Created & Assigned!</span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Account credentials generated for{" "}
                    <strong>{createdMemberResult.email}</strong>:
                  </p>

                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between bg-card p-2.5 rounded-xl border border-border text-xs">
                      <span className="text-muted-foreground">Login Email:</span>
                      <div className="flex items-center gap-2">
                        <code className="font-mono font-bold text-foreground">
                          {createdMemberResult.email}
                        </code>
                        <button
                          type="button"
                          onClick={() => copyToClipboard(createdMemberResult.email, "Email")}
                          className="hover:text-primary cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {createdMemberResult.temporaryPassword && (
                      <div className="flex items-center justify-between bg-card p-2.5 rounded-xl border border-border text-xs">
                        <span className="text-muted-foreground">Temp Password:</span>
                        <div className="flex items-center gap-2">
                          <code className="font-mono font-bold text-primary">
                            {createdMemberResult.temporaryPassword}
                          </code>
                          <button
                            type="button"
                            onClick={() =>
                              copyToClipboard(createdMemberResult.temporaryPassword, "Password")
                            }
                            className="hover:text-primary cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowInviteModal(false);
                      setCreatedMemberResult(null);
                    }}
                    className="px-5 py-2 text-xs font-bold rounded-2xl bg-primary text-primary-foreground hover:bg-primary/90 cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Switch between inviting new staff and assigning existing agency staff */}
                <div className="flex items-center gap-1 bg-muted/60 p-1 rounded-2xl border border-border">
                  <button
                    type="button"
                    onClick={() => setStaffModalMode("invite")}
                    className={cn(
                      "flex-1 py-1.5 text-xs font-bold rounded-xl transition-all cursor-pointer text-center",
                      staffModalMode === "invite"
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Invite New Staff Member
                  </button>
                  <button
                    type="button"
                    onClick={() => setStaffModalMode("assign")}
                    className={cn(
                      "flex-1 py-1.5 text-xs font-bold rounded-xl transition-all cursor-pointer text-center",
                      staffModalMode === "assign"
                        ? "bg-card text-foreground shadow-2xs"
                        : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    Assign Existing Member ({agencyTeamMembers.length})
                  </button>
                </div>

                {staffModalMode === "invite" ? (
                  <form onSubmit={handleInviteNewStaff} className="space-y-3.5">
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-bold text-foreground block mb-1">
                          First Name
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. Alex"
                          value={inviteFirstName}
                          onChange={(e) => setInviteFirstName(e.target.value)}
                          className="w-full bg-background border border-input rounded-2xl px-3.5 py-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="text-xs font-bold text-foreground block mb-1">
                          Last Name
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. Taylor"
                          value={inviteLastName}
                          onChange={(e) => setInviteLastName(e.target.value)}
                          className="w-full bg-background border border-input rounded-2xl px-3.5 py-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="text-xs font-bold text-foreground block mb-1">
                        Staff Work Email *
                      </label>
                      <input
                        type="email"
                        required
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="alex@agency.com"
                        className="w-full bg-background border border-input rounded-2xl px-3.5 py-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="text-xs font-bold text-foreground block mb-1">
                          Mobile Phone (Optional)
                        </label>
                        <PhoneInput
                          value={invitePhone}
                          onChange={(e) => setInvitePhone(e.target.value)}
                          placeholder="9876543210"
                          size="sm"
                          defaultCountry="IN"
                          className="rounded-2xl"
                        />
                      </div>

                      <div>
                        <label className="text-xs font-bold text-foreground block mb-1">
                          Sub-Account Role
                        </label>
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value)}
                          className="w-full bg-background border border-input rounded-2xl px-3.5 py-2 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        >
                          <option value="staff">Sales Rep (Contacts & Dialer)</option>
                          <option value="sub_account_admin">Manager (Sub-Account Admin)</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setShowInviteModal(false)}
                        className="px-4 py-2 text-xs font-bold rounded-2xl border border-border hover:bg-muted cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={sendingInvite}
                        className="px-5 py-2 text-xs font-bold rounded-2xl bg-blue-600 hover:bg-blue-700 text-white cursor-pointer shadow-xs active:scale-95 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {sendingInvite ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Creating...</span>
                          </>
                        ) : (
                          <span>Send Invite</span>
                        )}
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleAssignExistingStaff} className="space-y-4">
                    <div>
                      <label className="text-xs font-bold text-foreground block mb-1.5">
                        Choose Existing Agency Team Member
                      </label>
                      {agencyTeamMembers.length === 0 ? (
                        <div className="p-4 rounded-2xl border border-border bg-muted/20 text-center text-xs text-muted-foreground">
                          No additional agency members found. Use "Invite New Staff Member" to add colleagues.
                        </div>
                      ) : (
                        <select
                          value={selectedExistingMemberId}
                          onChange={(e) => setSelectedExistingMemberId(e.target.value)}
                          className="w-full bg-background border border-input rounded-2xl px-3.5 py-2.5 text-xs text-foreground outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                        >
                          <option value="">Select a team member...</option>
                          {agencyTeamMembers.map((m) => {
                            const isAssigned = Array.isArray(m.assigned_subaccounts) && m.assigned_subaccounts.includes(accountId);
                            return (
                              <option key={m.id} value={m.id}>
                                {m.display_name || m.email} ({m.role || "staff"}) {isAssigned ? "• Already Assigned" : ""}
                              </option>
                            );
                          })}
                        </select>
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
                      <button
                        type="button"
                        onClick={() => setShowInviteModal(false)}
                        className="px-4 py-2 text-xs font-bold rounded-2xl border border-border hover:bg-muted cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={assigningExisting || !selectedExistingMemberId}
                        className="px-5 py-2 text-xs font-bold rounded-2xl bg-blue-600 hover:bg-blue-700 text-white cursor-pointer shadow-xs active:scale-95 disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {assigningExisting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Assigning...</span>
                          </>
                        ) : (
                          <span>Confirm & Assign</span>
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}