import { useParams } from "react-router-dom";
import { useEffect, useState, useMemo } from "react";
import {
  Zap, Play, Pause, Edit2, X, Plus, Trash2, Copy, Search,
  ArrowRight, CheckCircle2, AlertCircle, Clock, Filter,
  Mail, MessageSquare, Tag, UserCheck, Layers, ChevronRight,
  Loader2, Sparkles, RefreshCw, Send, History, Check, Info
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import {
  collection, query, where, getDocs, doc, deleteDoc,
  updateDoc, addDoc, orderBy, limit
} from "firebase/firestore";
import { db, functions, auth } from "@/lib/firebase";
import { httpsCallable } from "firebase/functions";
import { renderTemplate } from "@/lib/templateRender";

const TRIGGER_OPTIONS = [
  { value: "contact_created", label: "Contact Created", category: "Contacts", desc: "Fires when a new contact is created in this sub-account" },
  { value: "contact_updated", label: "Contact Updated", category: "Contacts", desc: "Fires when any field of an existing contact is updated" },
  { value: "contact_status_changed", label: "Contact Status Changed", category: "Contacts", desc: "Fires when contact lifecycle status changes (e.g. Lead -> Customer)" },
  { value: "tag_added", label: "Tag Added", category: "Contacts", desc: "Fires when a tag is applied to a contact" },
  { value: "tag_removed", label: "Tag Removed", category: "Contacts", desc: "Fires when a tag is removed from a contact" },
  { value: "opportunity_created", label: "Opportunity Created", category: "Pipeline", desc: "Fires when a deal or opportunity is added to a pipeline" },
  { value: "opportunity_stage_changed", label: "Opportunity Stage Changed", category: "Pipeline", desc: "Fires when an opportunity moves to a different pipeline stage" },
  { value: "opportunity_status_changed", label: "Opportunity Status Changed", category: "Pipeline", desc: "Fires when an opportunity is marked Won, Lost, or Abandoned" },
  { value: "appointment_created", label: "Appointment Scheduled", category: "Calendar", desc: "Fires when an appointment or meeting is scheduled" },
  { value: "appointment_status_changed", label: "Appointment Status Changed", category: "Calendar", desc: "Fires when an appointment is completed, cancelled, or rescheduled" },
  { value: "inbound_message_received", label: "Inbound Message Received", category: "Conversations", desc: "Fires when an inbound SMS or WhatsApp is received from a contact" },
];

const CONDITION_FIELDS = [
  { value: "contact.status", label: "Contact Status" },
  { value: "contact.tags", label: "Contact Tags" },
  { value: "contact.first_name", label: "First Name" },
  { value: "contact.last_name", label: "Last Name" },
  { value: "contact.email", label: "Email" },
  { value: "contact.phone", label: "Phone" },
  { value: "contact.company", label: "Company" },
  { value: "contact.job_title", label: "Job Title" },
  { value: "contact.source", label: "Lead Source" },
];

const CONDITION_OPERATORS = [
  { value: "equals", label: "Equals" },
  { value: "not_equals", label: "Does Not Equal" },
  { value: "contains", label: "Contains" },
  { value: "not_contains", label: "Does Not Contain" },
  { value: "starts_with", label: "Starts With" },
  { value: "has_tag", label: "Has Tag" },
  { value: "not_has_tag", label: "Does Not Have Tag" },
  { value: "is_not_empty", label: "Is Set (Not Empty)" },
  { value: "is_empty", label: "Is Empty" },
];

const ACTION_OPTIONS = [
  { value: "send_email", label: "Send Email Template", icon: Mail, desc: "Broadcast an email from the owner's mailbox using a saved Email Template" },
  { value: "send_sms", label: "Send SMS Template", icon: MessageSquare, desc: "Send an SMS message using a saved SMS Template" },
  { value: "add_tag", label: "Add Tag", icon: Tag, desc: "Apply a tag to the triggering contact" },
  { value: "remove_tag", label: "Remove Tag", icon: Tag, desc: "Remove a tag from the triggering contact" },
  { value: "update_contact_field", label: "Update Contact Field", icon: UserCheck, desc: "Change a field on the contact (status, company, etc.)" },
];

const STATUS_VALUES = ["lead", "prospect", "customer", "churned", "unqualified"];

export default function AccountAutomation() {
  const { accountId } = useParams();
  const [activeTab, setActiveTab] = useState("workflows"); // 'workflows' | 'history'
  const [automations, setAutomations] = useState([]);
  const [runs, setRuns] = useState([]);
  const [emailTemplates, setEmailTemplates] = useState([]);
  const [smsTemplates, setSmsTemplates] = useState([]);
  const [contacts, setContacts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [search, setSearch] = useState("");

  // Builder Modal State
  const [isBuilderOpen, setIsBuilderOpen] = useState(false);
  const [editingWorkflow, setEditingWorkflow] = useState(null);
  const [workflowForm, setWorkflowForm] = useState({
    name: "",
    description: "",
    status: "active",
    trigger: { type: "contact_created", config: {} },
    conditions: [],
    condition_match: "all",
    actions: [],
  });
  const [saving, setSaving] = useState(false);

  // Test Run Modal State
  const [testingWorkflow, setTestingWorkflow] = useState(null);
  const [testContactId, setTestContactId] = useState("");
  const [runningTest, setRunningTest] = useState(false);
  const [testResult, setTestResult] = useState(null);

  // Delete Confirm Modal State
  const [deletingWorkflow, setDeletingWorkflow] = useState(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    fetchAutomations();
    fetchTemplates();
    fetchContacts();
  }, [accountId]);

  useEffect(() => {
    if (activeTab === "history") {
      fetchRuns();
    }
  }, [accountId, activeTab]);

  const fetchAutomations = async () => {
    if (!accountId) return;
    setLoading(true);
    try {
      const q = query(
        collection(db, "Automation"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      list.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
      setAutomations(list);
    } catch (err) {
      console.error("Failed to load automations:", err);
      toast.error("Failed to load workflows.");
    } finally {
      setLoading(false);
    }
  };

  const fetchTemplates = async () => {
    if (!accountId) return;
    try {
      const [emailSnap, smsSnap, snippetSnap] = await Promise.all([
        getDocs(query(collection(db, "EmailTemplate"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "SmsTemplate"), where("sub_account_id", "==", accountId))),
        getDocs(query(collection(db, "Snippet"), where("sub_account_id", "==", accountId))),
      ]);
      setEmailTemplates(emailSnap.docs.map((d) => ({ id: d.id, ...d.data() })));
      const rawSms = smsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      const rawSnippets = snippetSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((s) => s.type !== "email");
      const map = new Map();
      rawSms.forEach((t) => map.set(t.id, t));
      rawSnippets.forEach((t) => map.set(t.id, t));
      setSmsTemplates(Array.from(map.values()));
    } catch (err) {
      console.warn("Could not load templates/snippets for workflow builder:", err);
    }
  };

  const fetchContacts = async () => {
    if (!accountId) return;
    try {
      const q = query(
        collection(db, "Contact"),
        where("sub_account_id", "==", accountId),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setContacts(list);
      if (list.length > 0 && !testContactId) {
        setTestContactId(list[0].id);
      }
    } catch (err) {
      console.warn("Could not load sample contacts:", err);
    }
  };

  const fetchRuns = async () => {
    if (!accountId) return;
    setLoadingRuns(true);
    try {
      const q = query(
        collection(db, "AutomationRun"),
        where("sub_account_id", "==", accountId),
        orderBy("created_at", "desc"),
        limit(50)
      );
      const snap = await getDocs(q);
      setRuns(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch (err) {
      // Fallback without orderBy if index is still propagating
      try {
        const fallbackQ = query(
          collection(db, "AutomationRun"),
          where("sub_account_id", "==", accountId),
          limit(50)
        );
        const snap = await getDocs(fallbackQ);
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        list.sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
        setRuns(list);
      } catch (e) {
        console.error("Failed to load run history:", e);
      }
    } finally {
      setLoadingRuns(false);
    }
  };

  const filteredAutomations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return automations;
    return automations.filter(
      (a) =>
        (a.name || "").toLowerCase().includes(q) ||
        (a.trigger?.type || "").toLowerCase().includes(q)
    );
  }, [automations, search]);

  const toggleStatus = async (workflow) => {
    const newStatus = workflow.status === "active" ? "inactive" : "active";
    try {
      await updateDoc(doc(db, "Automation", workflow.id), {
        status: newStatus,
        updated_at: new Date().toISOString(),
      });
      setAutomations((prev) =>
        prev.map((a) => (a.id === workflow.id ? { ...a, status: newStatus } : a))
      );
      toast.success(`Workflow "${workflow.name}" is now ${newStatus}`);
    } catch (err) {
      console.error("Failed to toggle status:", err);
      toast.error("Failed to update status.");
    }
  };

  const handleOpenCreate = () => {
    setEditingWorkflow(null);
    setWorkflowForm({
      name: "",
      description: "",
      status: "active",
      trigger: { type: "contact_created", config: {} },
      conditions: [],
      condition_match: "all",
      actions: [],
    });
    setIsBuilderOpen(true);
  };

  const handleOpenEdit = (workflow) => {
    setEditingWorkflow(workflow);
    setWorkflowForm({
      name: workflow.name || "",
      description: workflow.description || "",
      status: workflow.status || "active",
      trigger: workflow.trigger || { type: "contact_created", config: {} },
      conditions: workflow.conditions || [],
      condition_match: workflow.condition_match || "all",
      actions: workflow.actions || [],
    });
    setIsBuilderOpen(true);
  };

  const handleDuplicate = async (workflow) => {
    try {
      const copyName = `${workflow.name || "Workflow"} (Copy)`;
      await addDoc(collection(db, "Automation"), {
        ...workflow,
        id: undefined,
        name: copyName,
        status: "inactive",
        run_count: 0,
        last_run_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      toast.success(`Duplicated "${copyName}"`);
      fetchAutomations();
    } catch (err) {
      console.error("Failed to duplicate workflow:", err);
      toast.error("Failed to duplicate workflow.");
    }
  };

  const handleDelete = async () => {
    if (!deletingWorkflow) return;
    setDeleting(true);
    try {
      await deleteDoc(doc(db, "Automation", deletingWorkflow.id));
      toast.success(`Deleted workflow "${deletingWorkflow.name}"`);
      setDeletingWorkflow(null);
      fetchAutomations();
    } catch (err) {
      console.error("Failed to delete workflow:", err);
      toast.error("Failed to delete workflow.");
    } finally {
      setDeleting(false);
    }
  };

  const handleSaveWorkflow = async (e) => {
    e.preventDefault();
    if (!workflowForm.name.trim()) {
      toast.error("Please provide a name for this workflow.");
      return;
    }
    if (!workflowForm.actions || workflowForm.actions.length === 0) {
      toast.error("Please add at least one action to execute.");
      return;
    }

    setSaving(true);
    try {
      const payload = {
        sub_account_id: accountId,
        name: workflowForm.name.trim(),
        description: workflowForm.description.trim(),
        status: workflowForm.status,
        trigger: workflowForm.trigger,
        conditions: workflowForm.conditions,
        condition_match: workflowForm.condition_match,
        actions: workflowForm.actions,
        owner_uid: auth.currentUser?.uid || null,
        updated_at: new Date().toISOString(),
      };

      if (editingWorkflow) {
        await updateDoc(doc(db, "Automation", editingWorkflow.id), payload);
        toast.success("Workflow updated successfully!");
      } else {
        await addDoc(collection(db, "Automation"), {
          ...payload,
          run_count: 0,
          created_at: new Date().toISOString(),
        });
        toast.success("Workflow created successfully!");
      }
      setIsBuilderOpen(false);
      fetchAutomations();
    } catch (err) {
      console.error("Failed to save workflow:", err);
      toast.error("Failed to save workflow.");
    } finally {
      setSaving(false);
    }
  };

  // Conditions helpers
  const addCondition = () => {
    setWorkflowForm((prev) => ({
      ...prev,
      conditions: [
        ...prev.conditions,
        { field: "contact.status", operator: "equals", value: "lead" },
      ],
    }));
  };

  const removeCondition = (index) => {
    setWorkflowForm((prev) => ({
      ...prev,
      conditions: prev.conditions.filter((_, i) => i !== index),
    }));
  };

  const updateCondition = (index, updates) => {
    setWorkflowForm((prev) => ({
      ...prev,
      conditions: prev.conditions.map((c, i) => (i === index ? { ...c, ...updates } : c)),
    }));
  };

  // Actions helpers
  const addAction = (type = "send_email") => {
    let initialConfig = {};
    if (type === "send_email") {
      initialConfig = { template_id: emailTemplates[0]?.id || "" };
    } else if (type === "send_sms") {
      initialConfig = { template_id: smsTemplates[0]?.id || "" };
    } else if (type === "add_tag" || type === "remove_tag") {
      initialConfig = { tag: "" };
    } else if (type === "update_contact_field") {
      initialConfig = { field: "status", value: "customer" };
    }

    setWorkflowForm((prev) => ({
      ...prev,
      actions: [...prev.actions, { type, config: initialConfig }],
    }));
  };

  const removeAction = (index) => {
    setWorkflowForm((prev) => ({
      ...prev,
      actions: prev.actions.filter((_, i) => i !== index),
    }));
  };

  const updateActionConfig = (index, updates) => {
    setWorkflowForm((prev) => ({
      ...prev,
      actions: prev.actions.map((a, i) =>
        i === index ? { ...a, config: { ...(a.config || {}), ...updates } } : a
      ),
    }));
  };

  const changeActionType = (index, newType) => {
    let initialConfig = {};
    if (newType === "send_email") {
      initialConfig = { template_id: emailTemplates[0]?.id || "" };
    } else if (newType === "send_sms") {
      initialConfig = { template_id: smsTemplates[0]?.id || "" };
    } else if (newType === "add_tag" || newType === "remove_tag") {
      initialConfig = { tag: "" };
    } else if (newType === "update_contact_field") {
      initialConfig = { field: "status", value: "customer" };
    }

    setWorkflowForm((prev) => ({
      ...prev,
      actions: prev.actions.map((a, i) =>
        i === index ? { type: newType, config: initialConfig } : a
      ),
    }));
  };

  // Run Test Workflow Live
  const handleOpenTest = (workflow) => {
    setTestingWorkflow(workflow);
    setTestResult(null);
    if (contacts.length > 0 && !testContactId) {
      setTestContactId(contacts[0].id);
    }
  };

  const handleRunLiveTest = async () => {
    if (!testingWorkflow || !testContactId) {
      toast.error("Please select a sample contact.");
      return;
    }

    setRunningTest(true);
    setTestResult(null);
    try {
      const res = await httpsCallable(functions, "testWorkflow")({
        accountId,
        automationId: testingWorkflow.id,
        contactId: testContactId,
      });

      setTestResult(res.data);
      if (res.data?.status === "success") {
        toast.success("Workflow executed successfully!");
      } else {
        toast.warning(`Workflow test completed with status: ${res.data?.status}`);
      }
      fetchAutomations();
    } catch (err) {
      console.error("Test workflow execution failed:", err);
      toast.error(err.message || "Test execution failed.");
      setTestResult({ status: "failed", error: err.message, steps: [] });
    } finally {
      setRunningTest(false);
    }
  };

  return (
    <div className="p-6 space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Zap className="w-5 h-5 text-amber-500" />
            Workflows & Automations
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Event-driven triggers, conditional filtering, and automated email/SMS workflows
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={handleOpenCreate}
            className="rounded-xl text-xs gap-1.5 bg-primary text-primary-foreground font-semibold px-4"
          >
            <Plus className="w-4 h-4" /> Create Workflow
          </Button>
        </div>
      </div>

      {/* Main Tabs */}
      <div className="flex border-b border-border">
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "workflows"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => setActiveTab("workflows")}
        >
          <span className="flex items-center gap-2">
            <Layers className="w-4 h-4" /> All Workflows ({automations.length})
          </span>
        </button>
        <button
          className={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
            activeTab === "history"
              ? "border-primary text-primary"
              : "border-transparent text-muted-foreground hover:text-foreground"
          }`}
          onClick={() => setActiveTab("history")}
        >
          <span className="flex items-center gap-2">
            <History className="w-4 h-4" /> Execution History
          </span>
        </button>
      </div>

      {/* TAB 1: WORKFLOWS LIST */}
      {activeTab === "workflows" && (
        <div className="space-y-4">
          {/* Search bar */}
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 absolute left-3 top-2.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search workflows by name or trigger..."
              className="pl-9 rounded-xl text-xs"
            />
          </div>

          {loading ? (
            <div className="text-center py-16 text-muted-foreground text-sm flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin mr-2 text-primary" /> Loading workflows...
            </div>
          ) : filteredAutomations.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground bg-card border border-border rounded-2xl p-8">
              <Zap className="w-12 h-12 mx-auto opacity-20 mb-3" />
              <p className="font-semibold text-foreground text-sm">
                {search ? "No workflows match your search" : "No workflows configured yet"}
              </p>
              <p className="text-xs text-muted-foreground mt-1 max-w-md mx-auto">
                Set up automated responses when contacts are created, status changes, tags are added, or deals progress.
              </p>
              {!search && (
                <Button
                  onClick={handleOpenCreate}
                  variant="outline"
                  className="mt-4 rounded-xl text-xs gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Create First Workflow
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredAutomations.map((a) => {
                const triggerMeta = TRIGGER_OPTIONS.find((t) => t.value === a.trigger?.type) || {
                  label: a.trigger?.type || "Custom Event",
                };
                const actionCount = (a.actions || []).length;
                const condCount = (a.conditions || []).length;

                return (
                  <div
                    key={a.id}
                    className="bg-card border border-border rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:shadow-sm transition-all"
                  >
                    <div className="flex items-start gap-3.5 flex-1">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 ${
                          a.status === "active"
                            ? "bg-amber-100 text-amber-600 dark:bg-amber-950 dark:text-amber-400"
                            : "bg-muted text-muted-foreground"
                        }`}
                      >
                        <Zap className="w-5 h-5" />
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-bold text-sm text-foreground">{a.name}</h3>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase tracking-wider ${
                              a.status === "active"
                                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                                : "bg-muted text-muted-foreground"
                            }`}
                          >
                            {a.status}
                          </span>
                        </div>

                        {a.description && (
                          <p className="text-xs text-muted-foreground line-clamp-1">{a.description}</p>
                        )}

                        <div className="flex items-center gap-2 pt-1 flex-wrap text-[11px] text-muted-foreground">
                          {/* Trigger pill */}
                          <span className="bg-muted px-2 py-0.5 rounded-md font-medium text-foreground flex items-center gap-1">
                            <Sparkles className="w-3 h-3 text-amber-500" />
                            Trigger: {triggerMeta.label}
                          </span>

                          {/* Conditions count */}
                          {condCount > 0 && (
                            <span className="bg-muted/70 px-2 py-0.5 rounded-md font-medium">
                              <Filter className="w-3 h-3 inline mr-1 text-blue-500" />
                              {condCount} condition{condCount !== 1 ? "s" : ""}
                            </span>
                          )}

                          {/* Actions count */}
                          <span className="bg-muted/70 px-2 py-0.5 rounded-md font-medium">
                            <ArrowRight className="w-3 h-3 inline mr-1 text-emerald-500" />
                            {actionCount} action{actionCount !== 1 ? "s" : ""}
                          </span>

                          {/* Runs count */}
                          <span className="text-[10px]">
                            • {a.run_count || 0} run{a.run_count !== 1 ? "s" : ""}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Action buttons */}
                    <div className="flex items-center gap-2 self-end md:self-center">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleOpenTest(a)}
                        className="rounded-xl text-xs gap-1.5 hover:bg-muted"
                        title="Test run against a contact"
                      >
                        <Play className="w-3.5 h-3.5 text-amber-600" /> Test Run
                      </Button>

                      <button
                        onClick={() => toggleStatus(a)}
                        className={`p-2 rounded-xl border border-border transition-colors ${
                          a.status === "active"
                            ? "bg-emerald-50 text-emerald-600 hover:bg-emerald-100 dark:bg-emerald-950"
                            : "bg-muted text-muted-foreground hover:bg-muted/80"
                        }`}
                        title={a.status === "active" ? "Pause Workflow" : "Activate Workflow"}
                      >
                        {a.status === "active" ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                      </button>

                      <button
                        onClick={() => handleDuplicate(a)}
                        className="p-2 rounded-xl border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                        title="Duplicate Workflow"
                      >
                        <Copy className="w-4 h-4" />
                      </button>

                      <button
                        onClick={() => handleOpenEdit(a)}
                        className="p-2 rounded-xl border border-border text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                        title="Edit Workflow"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>

                      <button
                        onClick={() => setDeletingWorkflow(a)}
                        className="p-2 rounded-xl border border-border text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
                        title="Delete Workflow"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: EXECUTION HISTORY */}
      {activeTab === "history" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground">
              Recent automation executions triggered by CRM document events or manual testing
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={fetchRuns}
              className="rounded-xl text-xs gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingRuns ? "animate-spin" : ""}`} /> Refresh
            </Button>
          </div>

          {loadingRuns ? (
            <div className="text-center py-16 text-muted-foreground text-sm flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin mr-2 text-primary" /> Loading history...
            </div>
          ) : runs.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground bg-card border border-border rounded-2xl p-8">
              <History className="w-12 h-12 mx-auto opacity-20 mb-3" />
              <p className="font-semibold text-foreground text-sm">No execution history yet</p>
              <p className="text-xs text-muted-foreground mt-1 max-w-sm mx-auto">
                Trigger an event or run a live test from the Workflows tab to view step-by-step logs here.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {runs.map((r) => (
                <div key={r.id} className="bg-card border border-border rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={`w-2.5 h-2.5 rounded-full ${
                          r.status === "success"
                            ? "bg-emerald-500"
                            : r.status === "partial"
                            ? "bg-amber-500"
                            : "bg-rose-500"
                        }`}
                      />
                      <span className="font-bold text-foreground">{r.automation_name || "Workflow"}</span>
                      {r.is_test && (
                        <span className="bg-blue-100 text-blue-800 text-[10px] font-semibold px-2 py-0.5 rounded-full">
                          Manual Test
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 text-muted-foreground text-[11px]">
                      <span>Contact: <strong>{r.contact_name || "Linked Record"}</strong></span>
                      <span>Trigger: <code className="bg-muted px-1.5 py-0.5 rounded">{r.trigger_type}</code></span>
                      <span>{new Date(r.created_at).toLocaleString()}</span>
                    </div>
                  </div>

                  {/* Steps details */}
                  {Array.isArray(r.steps) && r.steps.length > 0 && (
                    <div className="bg-muted/40 rounded-xl p-3 space-y-2 border border-border/50 text-xs">
                      {r.steps.map((st, i) => (
                        <div key={i} className="flex items-start gap-2">
                          {st.status === "success" ? (
                            <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-4 h-4 text-destructive flex-shrink-0 mt-0.5" />
                          )}
                          <div className="flex-1">
                            <span className="font-semibold uppercase tracking-wider text-[10px] text-muted-foreground mr-2">
                              Step {i + 1} ({st.type}):
                            </span>
                            <span className="text-foreground">{st.message || "Executed"}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* WORKFLOW BUILDER MODAL */}
      {isBuilderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-3xl shadow-2xl border border-border flex flex-col max-h-[92vh] overflow-hidden animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/40">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-100 dark:bg-amber-950 text-amber-600 flex items-center justify-center">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold">
                    {editingWorkflow ? "Edit Workflow" : "Create New Workflow"}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Define Trigger → Conditions → Actions
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsBuilderOpen(false)}
                className="p-1.5 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Form Body */}
            <form onSubmit={handleSaveWorkflow} className="flex-1 overflow-y-auto p-6 space-y-6">
              {/* Section 1: Basic Info */}
              <div className="space-y-3 bg-muted/20 p-4 rounded-xl border border-border/70">
                <h3 className="font-bold text-xs uppercase tracking-wider text-muted-foreground">
                  1. Workflow Information
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <Label className="text-xs font-semibold block mb-1">Workflow Name *</Label>
                    <Input
                      value={workflowForm.name}
                      onChange={(e) => setWorkflowForm({ ...workflowForm, name: e.target.value })}
                      placeholder="e.g. New Lead Welcome & Tagging"
                      className="rounded-xl text-xs"
                      required
                    />
                  </div>
                  <div>
                    <Label className="text-xs font-semibold block mb-1">Description (Optional)</Label>
                    <Input
                      value={workflowForm.description}
                      onChange={(e) => setWorkflowForm({ ...workflowForm, description: e.target.value })}
                      placeholder="e.g. Automatically sends welcome email and tags contact"
                      className="rounded-xl text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Section 2: Trigger Selection */}
              <div className="space-y-3 bg-muted/20 p-4 rounded-xl border border-border/70">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" /> 2. Trigger (When this happens)
                  </h3>
                </div>

                <div className="space-y-2">
                  <select
                    value={workflowForm.trigger?.type}
                    onChange={(e) =>
                      setWorkflowForm({
                        ...workflowForm,
                        trigger: { type: e.target.value, config: {} },
                      })
                    }
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background text-foreground outline-none focus:ring-1 focus:ring-primary font-medium"
                  >
                    {TRIGGER_OPTIONS.map((t) => (
                      <option key={t.value} value={t.value}>
                        [{t.category}] {t.label}
                      </option>
                    ))}
                  </select>

                  <p className="text-[11px] text-muted-foreground">
                    {TRIGGER_OPTIONS.find((t) => t.value === workflowForm.trigger?.type)?.desc}
                  </p>

                  {/* Trigger Specific Config */}
                  {workflowForm.trigger?.type === "contact_status_changed" && (
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-border/60">
                      <div>
                        <Label className="text-[11px] text-muted-foreground block mb-1">From Status (Optional)</Label>
                        <select
                          value={workflowForm.trigger?.config?.from || ""}
                          onChange={(e) =>
                            setWorkflowForm({
                              ...workflowForm,
                              trigger: {
                                ...workflowForm.trigger,
                                config: { ...workflowForm.trigger.config, from: e.target.value },
                              },
                            })
                          }
                          className="w-full border border-input rounded-xl px-3 py-1.5 text-xs bg-background outline-none"
                        >
                          <option value="">Any Status</option>
                          {STATUS_VALUES.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <Label className="text-[11px] text-muted-foreground block mb-1">To Status (Optional)</Label>
                        <select
                          value={workflowForm.trigger?.config?.to || ""}
                          onChange={(e) =>
                            setWorkflowForm({
                              ...workflowForm,
                              trigger: {
                                ...workflowForm.trigger,
                                config: { ...workflowForm.trigger.config, to: e.target.value },
                              },
                            })
                          }
                          className="w-full border border-input rounded-xl px-3 py-1.5 text-xs bg-background outline-none"
                        >
                          <option value="">Any Status</option>
                          {STATUS_VALUES.map((s) => (
                            <option key={s} value={s}>{s}</option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}

                  {(workflowForm.trigger?.type === "tag_added" || workflowForm.trigger?.type === "tag_removed") && (
                    <div className="pt-2 border-t border-border/60">
                      <Label className="text-[11px] text-muted-foreground block mb-1">Specific Tag (Optional - leave empty for any tag)</Label>
                      <Input
                        value={workflowForm.trigger?.config?.tag || ""}
                        onChange={(e) =>
                          setWorkflowForm({
                            ...workflowForm,
                            trigger: {
                              ...workflowForm.trigger,
                              config: { ...workflowForm.trigger.config, tag: e.target.value },
                            },
                          })
                        }
                        placeholder="e.g. VIP Member"
                        className="rounded-xl text-xs"
                      />
                    </div>
                  )}

                  {workflowForm.trigger?.type === "opportunity_status_changed" && (
                    <div className="pt-2 border-t border-border/60">
                      <Label className="text-[11px] text-muted-foreground block mb-1">Target Status</Label>
                      <select
                        value={workflowForm.trigger?.config?.status || ""}
                        onChange={(e) =>
                          setWorkflowForm({
                            ...workflowForm,
                            trigger: {
                              ...workflowForm.trigger,
                              config: { ...workflowForm.trigger.config, status: e.target.value },
                            },
                          })
                        }
                        className="w-full border border-input rounded-xl px-3 py-1.5 text-xs bg-background outline-none"
                      >
                        <option value="">Any (Won, Lost, or Abandoned)</option>
                        <option value="won">Won</option>
                        <option value="lost">Lost</option>
                        <option value="abandoned">Abandoned</option>
                      </select>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 3: Conditions (Filters) */}
              <div className="space-y-3 bg-muted/20 p-4 rounded-xl border border-border/70">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <Filter className="w-3.5 h-3.5 text-blue-500" /> 3. Conditions (Only continue if...)
                    </h3>
                    <p className="text-[11px] text-muted-foreground">Optional filter criteria</p>
                  </div>

                  <div className="flex items-center gap-2">
                    {workflowForm.conditions.length > 1 && (
                      <select
                        value={workflowForm.condition_match}
                        onChange={(e) =>
                          setWorkflowForm({ ...workflowForm, condition_match: e.target.value })
                        }
                        className="border border-input rounded-lg px-2 py-1 text-[11px] bg-background outline-none font-semibold"
                      >
                        <option value="all">Match ALL (AND)</option>
                        <option value="any">Match ANY (OR)</option>
                      </select>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={addCondition}
                      className="rounded-xl text-xs gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add Condition
                    </Button>
                  </div>
                </div>

                {workflowForm.conditions.length === 0 ? (
                  <div className="text-center py-4 text-xs text-muted-foreground bg-background/50 rounded-xl border border-dashed border-border">
                    No conditions added. The workflow will always execute when the trigger fires.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {workflowForm.conditions.map((cond, i) => (
                      <div key={i} className="flex items-center gap-2 bg-background p-2.5 rounded-xl border border-border">
                        <select
                          value={cond.field}
                          onChange={(e) => updateCondition(i, { field: e.target.value })}
                          className="flex-1 border border-input rounded-lg px-2 py-1 text-xs bg-background outline-none"
                        >
                          {CONDITION_FIELDS.map((cf) => (
                            <option key={cf.value} value={cf.value}>{cf.label}</option>
                          ))}
                        </select>

                        <select
                          value={cond.operator}
                          onChange={(e) => updateCondition(i, { operator: e.target.value })}
                          className="w-36 border border-input rounded-lg px-2 py-1 text-xs bg-background outline-none"
                        >
                          {CONDITION_OPERATORS.map((op) => (
                            <option key={op.value} value={op.value}>{op.label}</option>
                          ))}
                        </select>

                        {cond.operator !== "is_empty" && cond.operator !== "is_not_empty" && (
                          <Input
                            value={cond.value || ""}
                            onChange={(e) => updateCondition(i, { value: e.target.value })}
                            placeholder="Value..."
                            className="flex-1 rounded-lg text-xs h-8"
                          />
                        )}

                        <button
                          type="button"
                          onClick={() => removeCondition(i)}
                          className="p-1 text-muted-foreground hover:text-destructive transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Section 4: Actions Builder */}
              <div className="space-y-3 bg-muted/20 p-4 rounded-xl border border-border/70">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-xs uppercase tracking-wider text-muted-foreground flex items-center gap-1.5">
                      <ArrowRight className="w-3.5 h-3.5 text-emerald-500" /> 4. Actions (Do this next)
                    </h3>
                    <p className="text-[11px] text-muted-foreground">
                      Sequential actions executed when trigger and conditions match
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => addAction("send_email")}
                      className="rounded-xl text-xs gap-1"
                    >
                      <Mail className="w-3.5 h-3.5 text-blue-600" /> + Email
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => addAction("send_sms")}
                      className="rounded-xl text-xs gap-1"
                    >
                      <MessageSquare className="w-3.5 h-3.5 text-emerald-600" /> + SMS
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => addAction("add_tag")}
                      className="rounded-xl text-xs gap-1"
                    >
                      <Tag className="w-3.5 h-3.5 text-amber-600" /> + Tag
                    </Button>
                  </div>
                </div>

                {workflowForm.actions.length === 0 ? (
                  <div className="text-center py-6 text-xs text-muted-foreground bg-background/50 rounded-xl border border-dashed border-border">
                    No actions added yet. Add an action above to complete your workflow.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {workflowForm.actions.map((act, i) => {
                      const selectedEmailTemplate = emailTemplates.find(
                        (t) => t.id === act.config?.template_id
                      );
                      const selectedSmsTemplate = smsTemplates.find(
                        (t) => t.id === act.config?.template_id
                      );

                      return (
                        <div key={i} className="bg-background rounded-xl p-3.5 border border-border space-y-3">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <span className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-[10px]">
                                {i + 1}
                              </span>
                              <select
                                value={act.type}
                                onChange={(e) => changeActionType(i, e.target.value)}
                                className="border border-input rounded-lg px-2.5 py-1 text-xs bg-background font-semibold outline-none"
                              >
                                {ACTION_OPTIONS.map((ao) => (
                                  <option key={ao.value} value={ao.value}>{ao.label}</option>
                                ))}
                              </select>
                            </div>

                            <button
                              type="button"
                              onClick={() => removeAction(i)}
                              className="text-muted-foreground hover:text-destructive p-1 rounded-md transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* ACTION 1: SEND EMAIL */}
                          {act.type === "send_email" && (
                            <div className="space-y-2 pt-1 border-t border-border/50">
                              <Label className="text-[11px] font-semibold block">Select Email Template *</Label>
                              {emailTemplates.length === 0 ? (
                                <p className="text-xs text-amber-600 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                                  No email templates found in this sub-account. Create one in Marketing → Email Templates first.
                                </p>
                              ) : (
                                <>
                                  <select
                                    value={act.config?.template_id || ""}
                                    onChange={(e) => updateActionConfig(i, { template_id: e.target.value })}
                                    className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background outline-none font-medium"
                                    required
                                  >
                                    <option value="">-- Choose Email Template --</option>
                                    {emailTemplates.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name} (Sub: {t.subject})
                                      </option>
                                    ))}
                                  </select>

                                  {selectedEmailTemplate && (
                                    <div className="p-3 bg-muted/40 rounded-xl border border-border/60 text-xs space-y-1">
                                      <p className="font-semibold text-foreground">
                                        Subject: {selectedEmailTemplate.subject}
                                      </p>
                                      <p className="text-muted-foreground line-clamp-2 font-mono text-[11px]">
                                        {selectedEmailTemplate.body}
                                      </p>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}

                          {/* ACTION 2: SEND SMS */}
                          {act.type === "send_sms" && (
                            <div className="space-y-2 pt-1 border-t border-border/50">
                              <Label className="text-[11px] font-semibold block">Select Snippet / SMS Template *</Label>
                              {smsTemplates.length === 0 ? (
                                <p className="text-xs text-amber-600 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                                  No snippets found in this sub-account. Create one in Marketing → Snippets first.
                                </p>
                              ) : (
                                <>
                                  <select
                                    value={act.config?.template_id || ""}
                                    onChange={(e) => updateActionConfig(i, { template_id: e.target.value })}
                                    className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background outline-none font-medium"
                                    required
                                  >
                                    <option value="">-- Choose Snippet / Template --</option>
                                    {smsTemplates.map((t) => (
                                      <option key={t.id} value={t.id}>
                                        {t.name}
                                      </option>
                                    ))}
                                  </select>

                                  {selectedSmsTemplate && (
                                    <div className="p-3 bg-muted/40 rounded-xl border border-border/60 text-xs">
                                      <p className="text-foreground line-clamp-2">
                                        {selectedSmsTemplate.body}
                                      </p>
                                    </div>
                                  )}
                                </>
                              )}
                            </div>
                          )}

                          {/* ACTION 3: ADD/REMOVE TAG */}
                          {(act.type === "add_tag" || act.type === "remove_tag") && (
                            <div className="pt-1 border-t border-border/50">
                              <Label className="text-[11px] font-semibold block mb-1">
                                {act.type === "add_tag" ? "Tag Name to Add *" : "Tag Name to Remove *"}
                              </Label>
                              <Input
                                value={act.config?.tag || ""}
                                onChange={(e) => updateActionConfig(i, { tag: e.target.value })}
                                placeholder="e.g. VIP Member"
                                className="rounded-xl text-xs"
                                required
                              />
                            </div>
                          )}

                          {/* ACTION 4: UPDATE FIELD */}
                          {act.type === "update_contact_field" && (
                            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border/50">
                              <div>
                                <Label className="text-[11px] font-semibold block mb-1">Contact Field</Label>
                                <select
                                  value={act.config?.field || "status"}
                                  onChange={(e) => updateActionConfig(i, { field: e.target.value })}
                                  className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background outline-none font-medium"
                                >
                                  <option value="status">Lifecycle Status</option>
                                  <option value="company">Company</option>
                                  <option value="job_title">Job Title</option>
                                  <option value="source">Lead Source</option>
                                </select>
                              </div>

                              <div>
                                <Label className="text-[11px] font-semibold block mb-1">New Value</Label>
                                {act.config?.field === "status" ? (
                                  <select
                                    value={act.config?.value || "customer"}
                                    onChange={(e) => updateActionConfig(i, { value: e.target.value })}
                                    className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background outline-none font-medium"
                                  >
                                    {STATUS_VALUES.map((s) => (
                                      <option key={s} value={s}>{s}</option>
                                    ))}
                                  </select>
                                ) : (
                                  <Input
                                    value={act.config?.value || ""}
                                    onChange={(e) => updateActionConfig(i, { value: e.target.value })}
                                    placeholder="Enter new value..."
                                    className="rounded-xl text-xs"
                                  />
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </form>

            {/* Modal Footer */}
            <div className="flex items-center justify-between px-6 py-3.5 border-t border-border bg-muted/30">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsBuilderOpen(false)}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                onClick={handleSaveWorkflow}
                disabled={saving}
                className="rounded-xl text-xs gap-1.5 font-semibold px-5"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {editingWorkflow ? "Save Changes" : "Create Workflow"}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* LIVE TEST WORKFLOW MODAL */}
      {testingWorkflow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-lg shadow-2xl border border-border p-6 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center">
                  <Play className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-bold text-sm">Test Workflow Execution</h3>
                  <p className="text-xs text-muted-foreground">{testingWorkflow.name}</p>
                </div>
              </div>
              <button
                onClick={() => setTestingWorkflow(null)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <p className="text-muted-foreground">
                Run this workflow against a selected contact from your sub-account. Real actions (email sending, tag updates) will be performed and logged.
              </p>

              <div>
                <Label className="text-xs font-semibold block mb-1">Select Contact to Test With *</Label>
                {contacts.length === 0 ? (
                  <p className="p-2.5 rounded-xl border border-amber-200 bg-amber-50 text-amber-800">
                    No contacts found in this sub-account. Add a contact in the Contacts tab first.
                  </p>
                ) : (
                  <select
                    value={testContactId}
                    onChange={(e) => setTestContactId(e.target.value)}
                    disabled={runningTest}
                    className="w-full border border-input rounded-xl px-3 py-2 text-xs bg-background outline-none font-medium"
                  >
                    {contacts.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.first_name || ""} {c.last_name || ""} ({c.email || c.phone || "No direct email"})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Execution Result Log */}
              {testResult && (
                <div className="p-3 bg-muted/40 border border-border rounded-xl space-y-2">
                  <div className="flex items-center justify-between font-bold">
                    <span>Execution Result:</span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full uppercase font-bold ${
                        testResult.status === "success"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-destructive/10 text-destructive"
                      }`}
                    >
                      {testResult.status}
                    </span>
                  </div>

                  {Array.isArray(testResult.steps) && (
                    <div className="space-y-1.5 pt-1">
                      {testResult.steps.map((st, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-[11px]">
                          {st.status === "success" ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 text-destructive flex-shrink-0 mt-0.5" />
                          )}
                          <div>
                            <span className="font-semibold uppercase mr-1">Step {i + 1}:</span>
                            <span>{st.message}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <Button
                variant="outline"
                onClick={() => setTestingWorkflow(null)}
                className="rounded-xl text-xs"
              >
                Close
              </Button>
              <Button
                onClick={handleRunLiveTest}
                disabled={runningTest || contacts.length === 0}
                className="rounded-xl text-xs gap-1.5 bg-amber-600 hover:bg-amber-700 text-white font-semibold"
              >
                {runningTest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                Run Test Now
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* DELETE CONFIRM MODAL */}
      {deletingWorkflow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4">
          <div className="bg-card text-foreground rounded-2xl w-full max-w-sm shadow-2xl border border-border p-5 space-y-4 animate-in zoom-in-95 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center flex-shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-sm">Delete Workflow?</h3>
                <p className="text-xs text-muted-foreground">
                  Are you sure you want to delete &quot;{deletingWorkflow.name}&quot;? All automated actions for this workflow will stop.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setDeletingWorkflow(null)}
                disabled={deleting}
                className="rounded-xl text-xs"
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleDelete}
                disabled={deleting}
                className="rounded-xl text-xs gap-1.5"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Delete
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}