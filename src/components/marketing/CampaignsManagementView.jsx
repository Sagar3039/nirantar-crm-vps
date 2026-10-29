import { useState, useEffect, useMemo } from "react";
import AsyncContactPicker from "./AsyncContactPicker";
import {
  Send,
  Plus,
  Mail,
  MessageSquare,
  Search,
  Trash2,
  Play,
  Pause,
  X,
  Users,
  CheckCircle,
  XCircle,
  AlertCircle,
  Loader2,
  Layers,
  Sparkles,
} from "lucide-react";
import {
  collection,
  query,
  where,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
} from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { auth, db, functions } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

const STATUS_BADGES = {
  draft: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  scheduled: "bg-blue-100 text-blue-700 dark:bg-blue-900/50 dark:text-blue-300",
  active: "bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300",
  paused: "bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300",
  sending: "bg-sky-100 text-sky-700 dark:bg-sky-900/50 dark:text-sky-300",
  failed: "bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300",
  completed: "bg-purple-100 text-purple-700 dark:bg-purple-900/50 dark:text-purple-300",
};

export default function CampaignsManagementView({
  accountId,
  initialOpenCreate = false,
  onNavigateToTemplates,
}) {
  const [campaigns, setCampaigns] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showCreateModal, setShowCreateModal] = useState(initialOpenCreate);
  const [showDispatchModal, setShowDispatchModal] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchProgress, setDispatchProgress] = useState(null);
  const [selectedCampaign, setSelectedCampaign] = useState(null);

  // Form State
  const [formName, setFormName] = useState("");
  const [formType, setFormType] = useState("email");
  const [formSubject, setFormSubject] = useState("");
  const [formFromName, setFormFromName] = useState("");
  const [formFromEmail, setFormFromEmail] = useState("");
  const [formContent, setFormContent] = useState("");
  const [formScheduledAt, setFormScheduledAt] = useState("");
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Recipient targeting
  const [targetMode, setTargetMode] = useState("all"); // all | tagged | ids
  const [targetTag, setTargetTag] = useState("");
  const [targetContacts, setTargetContacts] = useState([]);
  const [contactSearch, setContactSearch] = useState("");
  const [showContactPicker, setShowContactPicker] = useState(false);
  const [contactMatches, setContactMatches] = useState([]);

  useEffect(() => {
    if (initialOpenCreate) {
      setShowCreateModal(true);
    }
  }, [initialOpenCreate]);

  useEffect(() => {
    if (!accountId) return;
    loadCampaigns();
    loadTemplates();
  }, [accountId]);

  const loadCampaigns = async () => {
    setLoading(true);
    try {
      const q = query(
        collection(db, "Campaign"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      const items = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      setCampaigns(items);
    } catch (err) {
      console.error("Error loading campaigns:", err);
    } finally {
      setLoading(false);
    }
  };

  const loadTemplates = async () => {
    try {
      const q = query(
        collection(db, "EmailTemplate"),
        where("sub_account_id", "==", accountId)
      );
      const snap = await getDocs(q);
      setTemplates(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
    } catch {
      // templates error ignored
    }
  };

  const handleSelectTemplate = (tmplId) => {
    setSelectedTemplateId(tmplId);
    const tmpl = templates.find((t) => t.id === tmplId);
    if (tmpl) {
      if (tmpl.subject) setFormSubject(tmpl.subject);
      if (tmpl.body || tmpl.content) setFormContent(tmpl.body || tmpl.content);
      toast.info(`Loaded template: ${tmpl.name}`);
    }
  };

  const handleCreateCampaign = async (e) => {
    e.preventDefault();
    if (!formName.trim()) {
      toast.error("Please enter a campaign name");
      return;
    }
    setSubmitting(true);
    try {
      const isScheduled = !!formScheduledAt;
      let scheduledIso = null;
      if (isScheduled) {
        const when = new Date(formScheduledAt); // datetime-local is in the browser's time zone
        if (Number.isNaN(when.getTime()) || when.getTime() < Date.now() + 60000) {
          toast.error("Pick a send time at least a minute in the future, or clear it to save a draft.");
          setSubmitting(false);
          return;
        }
        scheduledIso = when.toISOString();
      }
      const target = buildTarget();
      const newCamp = {
        sub_account_id: accountId,
        name: formName.trim(),
        type: formType,
        subject: formSubject.trim() || formName.trim(),
        from_name: formFromName.trim(),
        from_email: formFromEmail.trim(),
        content: formContent.trim(),
        status: isScheduled ? "scheduled" : "draft",
        scheduled_at: scheduledIso,
        owner_uid: auth.currentUser?.uid || null,
        sent_count: 0,
        delivered_count: 0,
        open_count: 0,
        click_count: 0,
        unsubscribe_count: 0,
        failed_count: 0,
        total_recipients: 0,
        target,
        created_at: new Date().toISOString(),
        created_date: new Date().toISOString(),
      };
      const docRef = await addDoc(collection(db, "Campaign"), newCamp);
      toast.success("Campaign created successfully");
      setCampaigns((prev) => [{ id: docRef.id, ...newCamp }, ...prev]);
      resetForm();
      setShowCreateModal(false);
    } catch (err) {
      console.error("Failed to create campaign:", err);
      toast.error("Could not create campaign");
    } finally {
      setSubmitting(false);
    }
  };

  const buildTarget = () => {
    if (targetMode === "tagged") {
      return { mode: "tagged", tag: targetTag };
    }
    if (targetMode === "ids") {
      return { mode: "ids", contactIds: targetContacts.map((c) => c.id) };
    }
    return { mode: "all" };
  };

  const resetForm = () => {
    setFormName("");
    setFormType("email");
    setFormSubject("");
    setFormFromName("");
    setFormFromEmail("");
    setFormContent("");
    setFormScheduledAt("");
    setSelectedTemplateId("");
    setTargetMode("all");
    setTargetTag("");
    setTargetContacts([]);
    setContactSearch("");
  };

  const openDispatch = (camp) => {
    setSelectedCampaign(camp);
    setShowDispatchModal(true);
    setDispatchProgress(null);
  };

  const handleDispatch = async () => {
    if (!selectedCampaign) return;
    setDispatching(true);
    setDispatchProgress({ phase: "preparing", sent: 0, failed: 0, total: 0 });

    try {
      const invokeFn = httpsCallable(functions, "dispatchCampaign");
      const result = await invokeFn({
        campaignId: selectedCampaign.id,
        accountId,
      });

      const data = result.data;
      setDispatchProgress({
        phase: "complete",
        sent: data.sent,
        failed: data.failed,
        skipped: data.skipped || 0,
        total: data.total,
      });
      toast.success(
        `${data.sent} sent, ${data.failed} failed${data.skipped ? `, ${data.skipped} skipped (no address, unsubscribed or Do Not Disturb)` : ""}`
      );
      await loadCampaigns();
    } catch (err) {
      console.error("Dispatch failed:", err);
      setDispatchProgress({ phase: "error", error: err.message || "Unknown error" });
      toast.error(`Dispatch failed: ${err.message}`);
    } finally {
      setDispatching(false);
    }
  };

  // Pause / resume only make sense for scheduled campaigns: a paused one is ignored by the scheduler.
  const handleToggleStatus = async (camp) => {
    const nextStatus = camp.status === "scheduled" ? "paused" : camp.scheduled_at ? "scheduled" : "draft";
    try {
      await updateDoc(doc(db, "Campaign", camp.id), { status: nextStatus });
      toast.success(nextStatus === "paused" ? "Schedule paused" : nextStatus === "scheduled" ? "Schedule resumed" : "Campaign is a draft again");
      setCampaigns((prev) => prev.map((c) => (c.id === camp.id ? { ...c, status: nextStatus } : c)));
    } catch (err) {
      console.error(err);
      toast.error("Could not update status");
    }
  };

  const handleSendTest = async (camp) => {
    try {
      const res = await httpsCallable(functions, "sendCampaignTest")({ campaignId: camp.id, accountId });
      toast.success(`Test email sent to ${res.data?.to}`);
    } catch (err) {
      toast.error(err?.message || "Could not send the test email.");
    }
  };

  const handleDeleteCampaign = async (id) => {
    try {
      await deleteDoc(doc(db, "Campaign", id));
      toast.success("Campaign deleted");
      setCampaigns((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      console.error(err);
      toast.error("Could not delete campaign");
    }
  };

  const toggleContactSelection = (contact) => {
    setTargetContacts((prev) =>
      prev.find((c) => c.id === contact.id)
        ? prev.filter((c) => c.id !== contact.id)
        : [...prev, contact]
    );
  };

  const filteredContactResults = useMemo(() => {
    if (!contactSearch.trim()) return [];
    const q = contactSearch.toLowerCase();
    // Lazy-load contacts from Firestore when searching
    return []; // populated via on-demand fetch below
  }, [contactSearch, accountId]);

  // social posts share the Campaign collection but are not email / SMS campaigns
  const displayCampaigns = campaigns.filter((c) => c.type !== "social");

  const filteredCampaigns = useMemo(() => {
    return displayCampaigns.filter((c) => {
      const matchStatus = statusFilter === "all" || c.status === statusFilter;
      const matchSearch =
        !searchQuery ||
        (c.name || "").toLowerCase().includes(searchQuery.toLowerCase()) ||
        (c.subject || "").toLowerCase().includes(searchQuery.toLowerCase());
      return matchStatus && matchSearch;
    });
  }, [displayCampaigns, statusFilter, searchQuery]);

  // Summary Metrics
  const totalSent = displayCampaigns.reduce((s, c) => s + (c.sent_count || 0), 0);
  const totalDelivered = displayCampaigns.reduce(
    (s, c) => s + (c.delivered_count || c.sent_count || 0),
    0
  );
  const totalOpened = displayCampaigns.reduce((s, c) => s + (c.open_count || 0), 0);
  const totalClicked = displayCampaigns.reduce((s, c) => s + (c.click_count || 0), 0);
  const avgOpenRate = totalDelivered > 0 ? ((totalOpened / totalDelivered) * 100).toFixed(1) : "0.0";
  const avgClickRate = totalDelivered > 0 ? ((totalClicked / totalDelivered) * 100).toFixed(1) : "0.0";

  // Estimate recipient count for preview
  const estimatedRecipients = useMemo(() => {
    if (targetMode === "all") return null; // unknown until dispatched
    if (targetMode === "tagged") return null;
    return targetContacts.length;
  }, [targetMode, targetContacts]);

  return (
    <div className="space-y-6">
      {/* Header & New Campaign Button */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-foreground flex items-center gap-2">
            <Send className="w-4 h-4 text-primary" /> Campaigns Management
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            Create, schedule, dispatch, and track performance of multi-channel marketing campaigns
          </p>
        </div>
        <Button
          onClick={() => setShowCreateModal(true)}
          size="sm"
          className="rounded-xl text-xs font-medium gap-1.5 self-start sm:self-auto"
        >
          <Plus className="w-3.5 h-3.5" /> Create Campaign
        </Button>
      </div>

      {/* KPI Stat Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-blue-600" /> Total Campaigns
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{displayCampaigns.length}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Send className="w-3.5 h-3.5 text-indigo-600" /> Total Dispatched
          </p>
          <p className="text-2xl font-bold text-foreground mt-1">{totalSent.toLocaleString()}</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Mail className="w-3.5 h-3.5 text-emerald-600" /> Avg Open Rate
          </p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{avgOpenRate}%</p>
        </div>
        <div className="bg-card border border-border rounded-2xl p-4">
          <p className="text-xs text-muted-foreground font-medium flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-amber-600" /> Avg Click Rate
          </p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{avgClickRate}%</p>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="bg-card border border-border rounded-2xl p-4 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Status Tabs */}
          <div className="flex items-center gap-1 p-1 bg-muted rounded-xl border border-border overflow-x-auto scrollbar-none">
            {["all", "draft", "scheduled", "paused", "sending", "completed", "failed"].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize whitespace-nowrap transition-all ${
                  statusFilter === st
                    ? "bg-card text-foreground shadow-xs font-semibold"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {/* Search Box */}
          <div className="relative w-full sm:w-64">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search campaigns..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full text-xs bg-background border border-border rounded-xl pl-9 pr-3 py-1.5 focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
            />
          </div>
        </div>

        {/* Campaign Table */}
        <div className="overflow-x-auto pt-2">
          {loading ? (
            <p className="text-center py-12 text-xs text-muted-foreground">Loading campaigns...</p>
          ) : filteredCampaigns.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Send className="w-10 h-10 mx-auto opacity-20 mb-2" />
              <p className="text-xs font-medium">No campaigns found</p>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border text-muted-foreground font-medium">
                  <th className="pb-3 pl-1">Campaign Name</th>
                  <th className="pb-3">Type</th>
                  <th className="pb-3">Status</th>
                  <th className="pb-3 text-right">Sent</th>
                  <th className="pb-3 text-right">Opens</th>
                  <th className="pb-3 text-right">Clicks</th>
                  <th className="pb-3 text-right pr-1">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {filteredCampaigns.map((camp) => {
                  const sent = camp.sent_count || 0;
                  const opened = camp.open_count || 0;
                  const clicked = camp.click_count || 0;
                  const openPct = sent > 0 ? ((opened / sent) * 100).toFixed(1) : "0.0";
                  const clickPct = sent > 0 ? ((clicked / sent) * 100).toFixed(1) : "0.0";

                  return (
                    <tr key={camp.id} className="hover:bg-muted/30 transition-colors">
                      <td className="py-3 pl-1">
                        <p className="font-semibold text-foreground line-clamp-1">{camp.name}</p>
                        {camp.subject && (
                          <p className="text-[11px] text-muted-foreground line-clamp-1">{camp.subject}</p>
                        )}
                        {camp.status === "scheduled" && camp.scheduled_at && (
                          <p className="text-[11px] text-blue-600">Sends {new Date(camp.scheduled_at).toLocaleString()}</p>
                        )}
                        {camp.last_error && (camp.status === "failed" || camp.status === "draft" || camp.status === "scheduled") && (
                          <p className="text-[11px] text-red-600 line-clamp-2" title={camp.last_error}>{camp.last_error}</p>
                        )}
                        {camp.skipped_count > 0 && (
                          <p className="text-[11px] text-muted-foreground">{camp.skipped_count} skipped (no address / unsubscribed / DND)</p>
                        )}
                      </td>
                      <td className="py-3 capitalize">
                        <span className="flex items-center gap-1 text-muted-foreground">
                          {camp.type === "sms" ? (
                            <MessageSquare className="w-3.5 h-3.5" />
                          ) : (
                            <Mail className="w-3.5 h-3.5" />
                          )}
                          <span>{camp.type || "email"}</span>
                        </span>
                      </td>
                      <td className="py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                            STATUS_BADGES[camp.status] || "bg-muted text-muted-foreground"
                          }`}
                        >
                          {camp.status || "draft"}
                        </span>
                      </td>
                      <td className="py-3 text-right font-semibold text-foreground whitespace-nowrap">
                        {sent.toLocaleString()}
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <span className="font-semibold text-blue-600">{opened.toLocaleString()}</span>{" "}
                        <span className="text-[10px] text-muted-foreground">({openPct}%)</span>
                      </td>
                      <td className="py-3 text-right whitespace-nowrap">
                        <span className="font-semibold text-emerald-600">{clicked.toLocaleString()}</span>{" "}
                        <span className="text-[10px] text-muted-foreground">({clickPct}%)</span>
                      </td>
                      <td className="py-3 text-right pr-1">
                        <div className="flex items-center justify-end gap-1">
                          {camp.type !== "sms" && ["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => handleSendTest(camp)} className="rounded-lg h-7 px-2 text-[11px] gap-1" title="Send a test email to yourself">
                              <Mail className="w-3 h-3" /> Test
                            </Button>
                          )}
                          {["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => openDispatch(camp)} className="rounded-lg h-7 px-2 text-[11px] gap-1" title={camp.status === "failed" ? "Try sending again" : "Send campaign now"}>
                              <Play className="w-3 h-3 text-emerald-600" /> {camp.status === "failed" ? "Retry" : "Send"}
                            </Button>
                          )}
                          {(camp.status === "scheduled" || camp.status === "paused") && (
                            <button type="button" onClick={() => handleToggleStatus(camp)} className="p-1.5 text-muted-foreground hover:text-amber-600 rounded-lg" title={camp.status === "scheduled" ? "Pause schedule" : "Resume schedule"}>
                              {camp.status === "scheduled" ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => { if (camp.status === "sending") { toast.error("This campaign is being sent right now."); return; } if (window.confirm(`Delete campaign "${camp.name}"? Its statistics are removed from the totals.`)) handleDeleteCampaign(camp.id); }}
                            className="p-1.5 text-muted-foreground hover:text-destructive rounded-lg"
                            title="Delete Campaign"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Create Campaign Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-lg rounded-2xl p-6 shadow-xl border border-border animate-in fade-in zoom-in-95 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground flex items-center gap-2">
                <Send className="w-4 h-4 text-primary" /> Create New Campaign
              </h3>
              <button
                onClick={() => { setShowCreateModal(false); resetForm(); }}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCampaign} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-foreground mb-1">Campaign Name</label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                  placeholder="e.g. Autumn Feature Release Announcement"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-foreground mb-1">Channel Type</label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value)}
                    className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                  >
                    <option value="email">Email</option>
                    <option value="sms">SMS Text</option>
                  </select>
                </div>
                {templates.length > 0 && formType === "email" && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-foreground">Import Template</label>
                      {onNavigateToTemplates && (
                        <button
                          type="button"
                          onClick={onNavigateToTemplates}
                          className="text-[10px] text-primary hover:underline"
                        >
                          View all
                        </button>
                      )}
                    </div>
                    <select
                      value={selectedTemplateId}
                      onChange={(e) => handleSelectTemplate(e.target.value)}
                      className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                    >
                      <option value="">-- Choose template --</option>
                      {templates.map((t) => (
                        <option key={t.id} value={t.id}>{t.name}</option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {formType === "email" && (
                <>
                  <div>
                    <label className="block text-xs font-medium text-foreground mb-1">Subject Line</label>
                    <input
                      type="text"
                      value={formSubject}
                      onChange={(e) => setFormSubject(e.target.value)}
                      className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                      placeholder="e.g. Exclusive Product Update Inside"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-foreground mb-1">Sender Name</label>
                      <input
                        type="text"
                        value={formFromName}
                        onChange={(e) => setFormFromName(e.target.value)}
                        className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                        placeholder="Nirantar Team"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-foreground mb-1">Sender Email</label>
                      <input
                        type="email"
                        value={formFromEmail}
                        onChange={(e) => setFormFromEmail(e.target.value)}
                        className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                        placeholder="updates@yourdomain.com"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-foreground mb-1">
                  {formType === "sms" ? "Message Body" : "Campaign Message Content"}
                </label>
                <textarea
                  rows={4}
                  value={formContent}
                  onChange={(e) => setFormContent(e.target.value)}
                  className="w-full border border-border rounded-xl px-3 py-2 text-sm bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                  placeholder={formType === "sms"
                    ? "Enter SMS message (max 1600 chars). Use {{first_name}}, {{full_name}}..."
                    : "Enter message body or HTML content. Merge tags like {{first_name}} and {{company}} are supported..."
                  }
                />
              </div>

              {/* Recipient Targeting */}
              <div className="border border-border rounded-xl p-3 space-y-2">
                <label className="block text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Recipients
                </label>
                <select
                  value={targetMode}
                  onChange={(e) => setTargetMode(e.target.value)}
                  className="w-full border border-border rounded-lg px-3 py-1.5 text-xs bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                >
                  <option value="all">All Contacts</option>
                  <option value="tagged">By Tag</option>
                  <option value="ids">Select Specific Contacts</option>
                </select>
                {targetMode === "tagged" && (
                  <input
                    type="text"
                    value={targetTag}
                    onChange={(e) => setTargetTag(e.target.value)}
                    placeholder="Enter tag name (e.g. lead, customer)"
                    className="w-full border border-border rounded-lg px-3 py-1.5 text-xs bg-background focus:outline-hidden focus:ring-2 focus:ring-primary/50 text-foreground"
                  />
                )}
                {targetMode === "ids" && (
                  <AsyncContactPicker
                    accountId={accountId}
                    selected={targetContacts}
                    onChange={setTargetContacts}
                  />
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setShowCreateModal(false); resetForm(); }}
                  className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90 disabled:opacity-50"
                >
                  {submitting ? "Creating..." : "Create Campaign"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dispatch Confirmation Modal */}
      {showDispatchModal && selectedCampaign && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4">
          <div className="bg-card w-full max-w-md rounded-2xl p-6 shadow-xl border border-border">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-semibold text-foreground">Dispatch Campaign</h3>
              <button
                onClick={() => { setShowDispatchModal(false); setSelectedCampaign(null); }}
                disabled={dispatching}
                className="text-muted-foreground hover:text-foreground p-1 rounded-lg disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Campaign Summary */}
            <div className="bg-muted/50 rounded-xl p-3 space-y-1 mb-4">
              <p className="text-sm font-semibold text-foreground">{selectedCampaign.name}</p>
              <p className="text-xs text-muted-foreground">
                Type: <span className="capitalize">{selectedCampaign.type || "email"}</span>
              </p>
              <p className="text-xs text-muted-foreground truncate">
                Subject: {selectedCampaign.subject || selectedCampaign.name}
              </p>
              <p className="text-xs text-muted-foreground">
                Recipients:{" "}
                {selectedCampaign.target?.mode === "tagged"
                  ? `Contacts tagged "${selectedCampaign.target.tag}"`
                  : selectedCampaign.target?.mode === "ids"
                  ? `${selectedCampaign.target.contactIds?.length || 0} selected contacts`
                  : "All contacts"}
              </p>
            </div>

            {/* Progress / Result */}
            {!dispatchProgress && !dispatching && (
              <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-amber-800">Ready to dispatch</p>
                  <p className="text-[11px] text-amber-700 mt-0.5">
                    Sends to every matching contact except people with no address, anyone who unsubscribed or has Do Not Disturb on,
                    and duplicate addresses. Emails include an unsubscribe link and track opens and clicks. A campaign can only be sent once.
                  </p>
                </div>
              </div>
            )}

            {dispatching && (
              <div className="flex items-center gap-3 mb-4">
                <Loader2 className="w-5 h-5 animate-spin text-primary" />
                <span className="text-sm text-foreground">
                  {dispatchProgress?.phase === "preparing"
                    ? "Preparing to dispatch..."
                    : "Sending..."}
                </span>
              </div>
            )}

            {dispatchProgress?.phase === "complete" && (
              <div className="space-y-2 mb-4">
                <div className="flex items-center gap-2 text-emerald-700">
                  <CheckCircle className="w-5 h-5" />
                  <span className="text-sm font-semibold">Dispatch complete</span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div className="bg-emerald-50 rounded-lg p-2 text-center">
                    <p className="text-lg font-bold text-emerald-700">{dispatchProgress.sent}</p>
                    <p className="text-[10px] text-emerald-600">Sent</p>
                  </div>
                  <div className="bg-red-50 rounded-lg p-2 text-center">
                    <p className="text-lg font-bold text-red-700">{dispatchProgress.failed}</p>
                    <p className="text-[10px] text-red-600">Failed</p>
                  </div>
                  <div className="bg-amber-50 rounded-lg p-2 text-center">
                    <p className="text-lg font-bold text-amber-700">{dispatchProgress.skipped || 0}</p>
                    <p className="text-[10px] text-amber-600">Skipped</p>
                  </div>
                  <div className="bg-blue-50 rounded-lg p-2 text-center">
                    <p className="text-lg font-bold text-blue-700">{dispatchProgress.total}</p>
                    <p className="text-[10px] text-blue-600">Total</p>
                  </div>
                </div>
              </div>
            )}

            {dispatchProgress?.phase === "error" && (
              <div className="flex items-start gap-3 bg-red-50 border border-red-200 rounded-xl p-3 mb-4">
                <XCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-red-800">Dispatch failed</p>
                  <p className="text-[11px] text-red-700 mt-0.5">{dispatchProgress.error}</p>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => { setShowDispatchModal(false); setSelectedCampaign(null); setDispatchProgress(null); }}
                disabled={dispatching}
                className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted disabled:opacity-50"
              >
                {dispatchProgress?.phase === "complete" || dispatchProgress?.phase === "error" ? "Close" : "Cancel"}
              </button>
              {!dispatchProgress && (
                <button
                  type="button"
                  onClick={handleDispatch}
                  disabled={dispatching}
                  className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90 disabled:opacity-50 flex items-center gap-1.5"
                >
                  {dispatching ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Dispatching...
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      Dispatch Now
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
