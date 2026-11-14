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
  BarChart3,
} from "lucide-react";
import CampaignStatsDialog from "./CampaignStatsDialog";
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
import { Section, StatGrid, StatCard, EmptyState, StatusPill, Toolbar, Segmented } from "@/components/app/kit";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";

const STATUS_TONES = {
  draft: "neutral",
  scheduled: "blue",
  active: "green",
  paused: "amber",
  sending: "blue",
  failed: "red",
  completed: "green",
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
  const [statsCampaign, setStatsCampaign] = useState(null);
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
    } catch (err) {
      console.warn("CampaignsManagementView: failed to load email templates:", err);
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
    <div className="flex flex-col gap-6">
      <StatGrid>
        <StatCard label="Campaigns" icon={Layers} value={displayCampaigns.length} />
        <StatCard label="Messages Sent" icon={Send} value={totalSent.toLocaleString()} />
        <StatCard label="Avg. Open Rate" icon={Mail} value={`${avgOpenRate}%`} />
        <StatCard label="Avg. Click Rate" icon={Sparkles} value={`${avgClickRate}%`} />
      </StatGrid>

      <Section flush className="overflow-hidden">
        <Toolbar className="border-b border-line px-4 py-3">
          <Segmented
            className="max-w-full overflow-x-auto"
            items={["all", "draft", "scheduled", "paused", "sending", "completed", "failed"].map((st) => ({
              key: st,
              label: st.charAt(0).toUpperCase() + st.slice(1),
            }))}
            value={statusFilter}
            onChange={setStatusFilter}
          />
          <div className="relative w-full sm:w-60">
            <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              aria-label="Search campaigns"
              autoComplete="off"
              placeholder="Search campaigns…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
          <div className="ml-auto">
            <Button size="sm" onClick={() => setShowCreateModal(true)}>
              <Plus aria-hidden="true" /> Create Campaign
            </Button>
          </div>
        </Toolbar>

        {/* Campaign Table */}
        <div className="overflow-x-auto">
          {loading ? (
            <p className="py-12 text-center text-[13px] text-ink-3">Loading campaigns…</p>
          ) : filteredCampaigns.length === 0 ? (
            <EmptyState
              icon={Send}
              title={searchQuery || statusFilter !== "all" ? "No campaigns match" : "No campaigns yet"}
              body={
                searchQuery || statusFilter !== "all"
                  ? "Try another status or search term."
                  : "Create a campaign to email or text a group of contacts."
              }
              action={
                !(searchQuery || statusFilter !== "all") && (
                  <Button size="sm" variant="outline" onClick={() => setShowCreateModal(true)}>
                    <Plus aria-hidden="true" /> Create Campaign
                  </Button>
                )
              }
            />
          ) : (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-5 font-medium">Campaign</th>
                  <th scope="col" className="h-9 px-4 font-medium">Type</th>
                  <th scope="col" className="h-9 px-4 font-medium">Status</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">Sent</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">Opens</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">Clicks</th>
                  <th scope="col" className="h-9 px-5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredCampaigns.map((camp) => {
                  const sent = camp.sent_count || 0;
                  const opened = camp.open_count || 0;
                  const clicked = camp.click_count || 0;
                  const openPct = sent > 0 ? ((opened / sent) * 100).toFixed(1) : "0.0";
                  const clickPct = sent > 0 ? ((clicked / sent) * 100).toFixed(1) : "0.0";

                  return (
                    <tr key={camp.id} className="hover:bg-surface-2 transition-colors">
                      <td className="px-5 py-2.5">
                        <p className="font-medium text-ink line-clamp-1">{camp.name}</p>
                        {camp.subject && (
                          <p className="text-[12px] text-ink-3 line-clamp-1">{camp.subject}</p>
                        )}
                        {camp.status === "scheduled" && camp.scheduled_at && (
                          <p className="text-[12px] text-blue-400">Sends {new Date(camp.scheduled_at).toLocaleString()}</p>
                        )}
                        {camp.last_error && (camp.status === "failed" || camp.status === "draft" || camp.status === "scheduled") && (
                          <p className="text-[12px] text-red-400 line-clamp-2" title={camp.last_error}>{camp.last_error}</p>
                        )}
                        {camp.skipped_count > 0 && (
                          <p className="text-[12px] text-ink-3">{camp.skipped_count} skipped (no address / unsubscribed / DND)</p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 capitalize">
                        <span className="flex items-center gap-1 text-ink-3">
                          {camp.type === "sms" ? (
                            <MessageSquare aria-hidden="true" className="w-3.5 h-3.5" />
                          ) : (
                            <Mail aria-hidden="true" className="w-3.5 h-3.5" />
                          )}
                          <span>{camp.type || "email"}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusPill tone={STATUS_TONES[camp.status] || "neutral"} className="capitalize">{camp.status || "draft"}</StatusPill>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-ink-2 whitespace-nowrap">
                        {sent.toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <span className="tabular-nums text-ink-2">{opened.toLocaleString()}</span>{" "}
                        <span className="text-[12px] text-ink-3">({openPct}%)</span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <span className="tabular-nums text-ink-2">{clicked.toLocaleString()}</span>{" "}
                        <span className="text-[12px] text-ink-3">({clickPct}%)</span>
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {sent > 0 && (
                            <Button variant="outline" size="sm" onClick={() => setStatsCampaign(camp)} className="h-7 px-2 text-[12px] gap-1" title="See delivery, opens, clicks and problems">
                              <BarChart3 aria-hidden="true" className="!size-3" /> Results
                            </Button>
                          )}
                          {camp.type !== "sms" && ["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => handleSendTest(camp)} className="h-7 px-2 text-[12px] gap-1" title="Send a test email to yourself">
                              <Mail aria-hidden="true" className="!size-3" /> Test
                            </Button>
                          )}
                          {["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => openDispatch(camp)} className="h-7 px-2 text-[12px] gap-1" title={camp.status === "failed" ? "Try sending again" : "Send campaign now"}>
                              <Play aria-hidden="true" className="!size-3" /> {camp.status === "failed" ? "Retry" : "Send"}
                            </Button>
                          )}
                          {(camp.status === "scheduled" || camp.status === "paused") && (
                            <button type="button" onClick={() => handleToggleStatus(camp)} aria-label={camp.status === "scheduled" ? "Pause schedule" : "Resume schedule"} className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-md transition-colors" title={camp.status === "scheduled" ? "Pause schedule" : "Resume schedule"}>
                              {camp.status === "scheduled" ? <Pause aria-hidden="true" className="w-3.5 h-3.5" /> : <Play aria-hidden="true" className="w-3.5 h-3.5" />}
                            </button>
                          )}
                          <button aria-label="Delete Campaign"
                            type="button"
                            onClick={async () => { if (camp.status === "sending") { toast.error("This campaign is being sent right now."); return; } if (await confirmAction({ title: `Delete campaign "${camp.name}"?`, description: "The campaign is deleted and its statistics are removed from the totals.", confirmText: "Delete Campaign" })) handleDeleteCampaign(camp.id); }}
                            className="p-1.5 text-ink-3 hover:text-red-300 hover:bg-red-500/10 rounded-md transition-colors"
                            title="Delete Campaign"
                          >
                            <Trash2 aria-hidden="true" className="w-3.5 h-3.5" />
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
      </Section>

      {/* Create Campaign Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-lg rounded-xl p-6 border border-line animate-in fade-in zoom-in-95 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink flex items-center gap-2">
                <Send aria-hidden="true" className="w-4 h-4 text-primary" /> Create New Campaign
              </h3>
              <button aria-label="Close"
                onClick={() => { setShowCreateModal(false); resetForm(); }}
                className="text-ink-3 hover:text-ink p-1 rounded-lg"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCampaign} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-ink mb-1">Campaign Name</label>
                <input
                  type="text"
                  required
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                  placeholder="e.g. Autumn Feature Release Announcement"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-ink mb-1">Channel Type</label>
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value)}
                    className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                  >
                    <option value="email">Email</option>
                    <option value="sms">SMS Text</option>
                  </select>
                </div>
                {templates.length > 0 && formType === "email" && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-medium text-ink">Import Template</label>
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
                      className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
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
                    <label className="block text-xs font-medium text-ink mb-1">Subject Line</label>
                    <input
                      type="text"
                      value={formSubject}
                      onChange={(e) => setFormSubject(e.target.value)}
                      className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                      placeholder="e.g. Exclusive Product Update Inside"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">Sender Name</label>
                      <input
                        type="text"
                        value={formFromName}
                        onChange={(e) => setFormFromName(e.target.value)}
                        className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                        placeholder="Nirantar Team"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-ink mb-1">Sender Email</label>
                      <input spellCheck={false}
                        type="email"
                        value={formFromEmail}
                        onChange={(e) => setFormFromEmail(e.target.value)}
                        className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                        placeholder="updates@yourdomain.com"
                      />
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-xs font-medium text-ink mb-1">
                  {formType === "sms" ? "Message Body" : "Campaign Message Content"}
                </label>
                <textarea
                  rows={4}
                  value={formContent}
                  onChange={(e) => setFormContent(e.target.value)}
                  className="w-full border border-line rounded-xl px-3 py-2 text-sm bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
                  placeholder={formType === "sms"
                    ? "Enter SMS message (max 1600 chars). Use {{first_name}}, {{full_name}}…"
                    : "Enter message body or HTML content. Merge tags like {{first_name}} and {{company}} are supported…"
                  }
                />
              </div>

              {/* Recipient Targeting */}
              <div className="border border-line rounded-xl p-3 space-y-2">
                <label className="block text-xs font-semibold text-ink flex items-center gap-1.5">
                  <Users aria-hidden="true" className="w-3.5 h-3.5" /> Recipients
                </label>
                <select
                  value={targetMode}
                  onChange={(e) => setTargetMode(e.target.value)}
                  className="w-full border border-line rounded-lg px-3 py-1.5 text-xs bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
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
                    className="w-full border border-line rounded-lg px-3 py-1.5 text-xs bg-canvas focus:outline-hidden focus-visible:ring-2 focus-visible:ring-primary/50 text-ink"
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
                  className="px-3.5 py-1.5 text-sm font-medium border border-line rounded-lg hover:bg-surface-3"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90 disabled:opacity-50"
                >
                  {submitting ? "Creating…" : "Create Campaign"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dispatch Confirmation Modal */}
      {showDispatchModal && selectedCampaign && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">Dispatch Campaign</h3>
              <button aria-label="Close"
                onClick={() => { setShowDispatchModal(false); setSelectedCampaign(null); }}
                disabled={dispatching}
                className="text-ink-3 hover:text-ink p-1 rounded-lg disabled:opacity-50"
              >
                <X aria-hidden="true" className="w-4 h-4" />
              </button>
            </div>

            {/* Campaign Summary */}
            <div className="bg-surface-2 rounded-xl p-3 space-y-1 mb-4">
              <p className="text-sm font-semibold text-ink">{selectedCampaign.name}</p>
              <p className="text-xs text-ink-3">
                Type: <span className="capitalize">{selectedCampaign.type || "email"}</span>
              </p>
              <p className="text-xs text-ink-3 truncate">
                Subject: {selectedCampaign.subject || selectedCampaign.name}
              </p>
              <p className="text-xs text-ink-3">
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
              <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 mb-4">
                <AlertCircle aria-hidden="true" className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-amber-300">Ready to dispatch</p>
                  <p className="text-[11px] text-amber-300 mt-0.5">
                    Sends to every matching contact except people with no address, anyone who unsubscribed or has Do Not Disturb on,
                    and duplicate addresses. Emails include an unsubscribe link and track opens and clicks. A campaign can only be sent once.
                  </p>
                </div>
              </div>
            )}

            {dispatching && (
              <div className="flex items-center gap-3 mb-4">
                <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-primary" />
                <span className="text-sm text-ink">
                  {dispatchProgress?.phase === "preparing"
                    ? "Preparing to dispatch…"
                    : "Sending…"}
                </span>
              </div>
            )}

            {dispatchProgress?.phase === "complete" && (
              <div className="space-y-2 mb-4">
                <div className="flex items-center gap-2 text-emerald-300">
                  <CheckCircle aria-hidden="true" className="w-5 h-5" />
                  <span className="text-sm font-semibold">Dispatch complete</span>
                </div>
                <div className="grid grid-cols-4 gap-2">
                  <div className="bg-emerald-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-emerald-300">{dispatchProgress.sent}</p>
                    <p className="text-[10px] text-emerald-400">Sent</p>
                  </div>
                  <div className="bg-red-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-red-300">{dispatchProgress.failed}</p>
                    <p className="text-[10px] text-red-400">Failed</p>
                  </div>
                  <div className="bg-amber-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-amber-300">{dispatchProgress.skipped || 0}</p>
                    <p className="text-[10px] text-amber-400">Skipped</p>
                  </div>
                  <div className="bg-blue-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-blue-300">{dispatchProgress.total}</p>
                    <p className="text-[10px] text-blue-400">Total</p>
                  </div>
                </div>
              </div>
            )}

            {dispatchProgress?.phase === "error" && (
              <div className="flex items-start gap-3 bg-red-500/10 border border-red-500/30 rounded-xl p-3 mb-4">
                <XCircle aria-hidden="true" className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-red-300">Dispatch failed</p>
                  <p className="text-[11px] text-red-300 mt-0.5">{dispatchProgress.error}</p>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => { setShowDispatchModal(false); setSelectedCampaign(null); setDispatchProgress(null); }}
                disabled={dispatching}
                className="px-3.5 py-1.5 text-sm font-medium border border-line rounded-lg hover:bg-surface-3 disabled:opacity-50"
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
                      <Loader2 aria-hidden="true" className="w-3.5 h-3.5 animate-spin" />
                      Dispatching…
                    </>
                  ) : (
                    <>
                      <Play aria-hidden="true" className="w-3.5 h-3.5" />
                      Dispatch Now
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
      <CampaignStatsDialog campaign={statsCampaign} accountId={accountId} onClose={() => setStatsCampaign(null)} />
    </div>
  );
}
