import { useState, useEffect, useMemo } from "react";
import CampaignEditorDialog, { EDITABLE_STATUSES } from "./CampaignEditorDialog";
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
  Pencil,
  Copy,
  Eye,
  CheckCircle,
  XCircle,
  AlertCircle,
  Loader2,
  Layers,
  Sparkles,
  BarChart3,
} from "lucide-react";
import CampaignStatsDialog from "./CampaignStatsDialog";
import { campaignRowMetrics } from "./marketingConstants";
import { campaignProblem } from "@/lib/campaignStatsModel";
import { auth } from "@/lib/firebase";
import { pgCampaignAudience, pgCreateCampaign, pgDeleteCampaign, pgDispatchCampaign, pgListCampaigns, pgListEmailTemplates, pgSendCampaignTest, pgUpdateCampaign } from "@/lib/marketingApi";
import { Button } from "@/components/ui/button";
import { Section, StatGrid, StatCard, EmptyState, StatusPill, Toolbar, Segmented } from "@/components/app/kit";
import { SkeletonInline, SkeletonTable } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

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
  const { t } = useTranslation("marketing");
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
  const [audience, setAudience] = useState(null); // { total, eligible }: how many people Send now reaches
  useEffect(() => {
    setAudience(null);
    if (!selectedCampaign?.id) return undefined;
    let alive = true;
    pgCampaignAudience(accountId, selectedCampaign.id).then((a) => alive && setAudience(a), () => {}); // only a hint
    return () => { alive = false; };
  }, [accountId, selectedCampaign?.id]);

  const [editorCampaign, setEditorCampaign] = useState(null); // null = new campaign

  useEffect(() => {
    if (initialOpenCreate) {
      setEditorCampaign(null);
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
      setCampaigns(await pgListCampaigns(accountId));
    } catch (err) {
      console.error("Error loading campaigns:", err);
    } finally {
      setLoading(false);
    }
  };

  // While one is going out, its numbers move on their own.
  const sendingNow = campaigns.some((c) => c.status === "sending");
  useEffect(() => {
    if (!accountId || !sendingNow) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") pgListCampaigns(accountId).then(setCampaigns, () => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [accountId, sendingNow]);

  const loadTemplates = async () => {
    try {
      setTemplates(await pgListEmailTemplates(accountId));
    } catch (err) {
      console.warn("CampaignsManagementView: failed to load email templates:", err);
    }
  };

  const openEditor = (camp) => {
    setEditorCampaign(camp || null);
    setShowCreateModal(true);
  };

  const handleSaved = (saved, isNew) => {
    setCampaigns((prev) => (isNew ? [saved, ...prev] : prev.map((c) => (c.id === saved.id ? { ...c, ...saved } : c))));
  };

  const handleDuplicate = async (camp) => {
    const copy = {
      sub_account_id: accountId,
      name: `${camp.name || "Campaign"} (Copy)`,
      type: camp.type || "email",
      subject: camp.subject || "",
      preview_text: camp.preview_text || "",
      from_name: camp.from_name || "",
      from_email: camp.from_email || "",
      editor: camp.editor || "html",
      content: camp.content || "",
      content_blocks: camp.content_blocks || [],
      design: camp.design || null,
      target: camp.target || { mode: "all" },
      ab_test: camp.ab_test?.enabled ? { enabled: true, subject_b: camp.ab_test.subject_b || "", split_percent: camp.ab_test.split_percent || 20, winner_after_hours: camp.ab_test.winner_after_hours || 4, metric: "opens", status: "pending" } : { enabled: false },
      status: "draft",
      scheduled_at: null,
      owner_uid: auth.currentUser?.uid || null,
      sent_count: 0, delivered_count: 0, open_count: 0, click_count: 0, unsubscribe_count: 0, bounce_count: 0, spam_count: 0, failed_count: 0, total_recipients: 0,
      created_at: new Date().toISOString(),
      created_date: new Date().toISOString(),
    };
    try {
      const saved = await pgCreateCampaign(accountId, copy);
      setCampaigns((prev) => [saved, ...prev]);
      toast.success(t("campaigns.list.toasts.duplicated", { name: copy.name }));
    } catch (err) {
      console.error(err);
      toast.error(t("campaigns.list.toasts.duplicateFailed"));
    }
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
      // POST /v1/accounts/:a/campaigns/:id/send on the VPS (Firebase-zero: no dispatchCampaign function)
      const result = { data: await pgDispatchCampaign(accountId, selectedCampaign.id) };

      const data = result.data;
      setDispatchProgress({
        phase: "complete",
        sent: data.sent,
        failed: data.failed,
        skipped: data.skipped || 0,
        total: data.total,
        continuing: Boolean(data.continuing),
        message: data.stopped ? data.message : "",
      });
      if (data.stopped) toast.error(data.message);
      else if (data.continuing) toast.success(t("campaigns.list.toasts.sentSoFar", { sent: data.sent }));
      else {
        toast.success(
          data.skipped ? t("campaigns.list.toasts.sentResultSkipped", { sent: data.sent, failed: data.failed, skipped: data.skipped }) : t("campaigns.list.toasts.sentResult", { sent: data.sent, failed: data.failed })
        );
      }
      await loadCampaigns();
    } catch (err) {
      console.error("Dispatch failed:", err);
      setDispatchProgress({ phase: "error", error: err.message || t("common:status.unknown") });
      toast.error(t("campaigns.list.toasts.dispatchFailed", { message: err.message }));
    } finally {
      setDispatching(false);
    }
  };

  // Pause / resume only make sense for scheduled campaigns: a paused one is ignored by the scheduler.
  const handleToggleStatus = async (camp) => {
    const nextStatus = camp.status === "scheduled" ? "paused" : camp.scheduled_at ? "scheduled" : "draft";
    try {
      await pgUpdateCampaign(accountId, camp.id, { status: nextStatus });
      toast.success(nextStatus === "paused" ? t("campaigns.list.toasts.paused") : nextStatus === "scheduled" ? t("campaigns.list.toasts.resumed") : t("campaigns.list.toasts.draftAgain"));
      setCampaigns((prev) => prev.map((c) => (c.id === camp.id ? { ...c, status: nextStatus } : c)));
    } catch (err) {
      console.error(err);
      toast.error(t("campaigns.list.toasts.statusFailed"));
    }
  };

  const handleSendTest = async (camp) => {
    try {
      const res = { data: await pgSendCampaignTest(accountId, camp.id) }; // the VPS (no sendCampaignTest function)
      toast.success(t("campaigns.list.toasts.testSent", { to: res.data?.to }));
    } catch (err) {
      toast.error(err?.message || t("campaigns.list.toasts.testFailed"));
    }
  };

  const handleDeleteCampaign = async (id) => {
    try {
      await pgDeleteCampaign(accountId, id);
      toast.success(t("campaigns.list.toasts.deleted"));
      setCampaigns((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      console.error(err);
      toast.error(t("campaigns.list.toasts.deleteFailed"));
    }
  };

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
  // delivered_count is real (SendGrid event webhook / mailbox acceptance). Without delivery events it stays 0 while
  // opens come in, so fall back to sent - bounced (campaignRowMetrics) instead of a 0 / over-100% rate.
  const totalDelivered = displayCampaigns.reduce((s, c) => s + campaignRowMetrics(c).delivered, 0);
  const totalOpened = displayCampaigns.reduce((s, c) => s + (c.open_count || 0), 0);
  const totalClicked = displayCampaigns.reduce((s, c) => s + (c.click_count || 0), 0);
  const avgOpenRate = totalDelivered > 0 ? ((totalOpened / totalDelivered) * 100).toFixed(1) : "0.0";
  const avgClickRate = totalDelivered > 0 ? ((totalClicked / totalDelivered) * 100).toFixed(1) : "0.0";

  const tile = (value) => (loading && !displayCampaigns.length ? <SkeletonInline className="w-16" /> : value);

  return (
    <div className="flex flex-col gap-6">
      <StatGrid>
        <StatCard label={t("campaigns.list.stats.campaigns")} icon={Layers} value={tile(displayCampaigns.length)} />
        <StatCard label={t("campaigns.list.stats.sent")} icon={Send} value={tile(formatNumber(totalSent))} />
        <StatCard label={t("campaigns.list.stats.openRate")} icon={Mail} value={tile(t("campaigns.list.percent", { value: formatNumber(Number(avgOpenRate), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }))} />
        <StatCard label={t("campaigns.list.stats.clickRate")} icon={Sparkles} value={tile(t("campaigns.list.percent", { value: formatNumber(Number(avgClickRate), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) }))} />
      </StatGrid>

      <Section flush className="overflow-hidden">
        <Toolbar className="border-b border-line px-4 py-3">
          <Segmented
            className="max-w-full overflow-x-auto"
            items={["all", "draft", "scheduled", "paused", "sending", "completed", "failed"].map((st) => ({
              key: st,
              label: t(`campaigns.status.${st}`),
            }))}
            value={statusFilter}
            onChange={setStatusFilter}
          />
          <div className="relative w-full sm:w-60">
            <Search aria-hidden="true" className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
            <input
              type="search"
              aria-label={t("campaigns.list.search")}
              autoComplete="off"
              placeholder={t("campaigns.list.searchPlaceholder")}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            />
          </div>
          <div className="ml-auto">
            <Button size="sm" onClick={() => openEditor(null)}>
              <Plus aria-hidden="true" /> {t("campaigns.list.create")}
            </Button>
          </div>
        </Toolbar>

        {/* Campaign Table */}
        <div className="overflow-x-auto">
          {loading ? (
            <SkeletonTable rows={6} cols={6} label={t("campaigns.list.loading")} />
          ) : filteredCampaigns.length === 0 ? (
            <EmptyState
              icon={Send}
              title={searchQuery || statusFilter !== "all" ? t("campaigns.list.empty.noMatch") : t("campaigns.list.empty.none")}
              body={
                searchQuery || statusFilter !== "all"
                  ? t("campaigns.list.empty.noMatchBody")
                  : t("campaigns.list.empty.noneBody")
              }
              action={
                !(searchQuery || statusFilter !== "all") && (
                  <Button size="sm" variant="outline" onClick={() => openEditor(null)}>
                    <Plus aria-hidden="true" /> {t("campaigns.list.create")}
                  </Button>
                )
              }
            />
          ) : (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="border-b border-line text-[12px] text-ink-3">
                  <th scope="col" className="h-9 px-5 font-medium">{t("campaigns.list.columns.campaign")}</th>
                  <th scope="col" className="h-9 px-4 font-medium">{t("campaigns.list.columns.type")}</th>
                  <th scope="col" className="h-9 px-4 font-medium">{t("campaigns.list.columns.status")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("campaigns.list.columns.sent")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("campaigns.list.columns.opens")}</th>
                  <th scope="col" className="h-9 px-4 text-right font-medium">{t("campaigns.list.columns.clicks")}</th>
                  <th scope="col" className="h-9 px-5"><span className="sr-only">{t("campaigns.list.columns.actions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredCampaigns.map((camp) => {
                  const sent = camp.sent_count || 0;
                  const opened = camp.open_count || 0;
                  const clicked = camp.click_count || 0;
                  const openPct = sent > 0 ? ((opened / sent) * 100).toFixed(1) : "0.0";
                  const clickPct = sent > 0 ? ((clicked / sent) * 100).toFixed(1) : "0.0";
                  const isSms = camp.type === "sms"; // made before the option was removed: it opens, but is never sent
                  const problem = !isSms && ["failed", "draft", "scheduled", "paused"].includes(camp.status) ? campaignProblem(camp) : null;
                  const problemText = problem && (problem.code ? t("campaigns.list.notSent", { reason: t(`campaigns.reasons.${problem.code}`) }) : problem.text);
                  const hasResults = sent > 0 || camp.failed_count > 0 || (camp.status === "failed" && camp.skipped_count > 0);

                  return (
                    <tr key={camp.id} className="hover:bg-surface-2 transition-colors">
                      <td className="px-5 py-2.5">
                        <p className="font-medium text-ink line-clamp-1">{camp.name}</p>
                        {camp.subject && (
                          <p className="text-[12px] text-ink-3 line-clamp-1">{camp.subject}</p>
                        )}
                        {camp.status === "scheduled" && camp.scheduled_at && (
                          <p className="text-[12px] text-blue-400">{t("campaigns.list.sendsAt", { when: formatDateTime(camp.scheduled_at) })}</p>
                        )}
                        {problemText && (
                          <p className="text-[12px] text-red-400 line-clamp-2" title={problemText}>{problemText}</p>
                        )}
                        {isSms && sent === 0 && (
                          <p className="text-[12px] text-amber-300">{t("campaigns.list.smsNote")}</p>
                        )}
                        {camp.ab_test?.enabled && (
                          <p className="text-[12px] text-ink-3">
                            {camp.ab_test.winner ? t("campaigns.list.ab.won", { variant: camp.ab_test.winner }) : camp.ab_status === "testing" ? (camp.ab_decide_at ? t("campaigns.list.ab.pickedAt", { when: formatDateTime(camp.ab_decide_at) }) : t("campaigns.list.ab.pickedSoon")) : t("campaigns.list.ab.title")}
                          </p>
                        )}
                        {camp.skipped_count > 0 && (
                          <p className="text-[12px] text-ink-3">{t("campaigns.list.skipped", { count: camp.skipped_count })}</p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 capitalize">
                        <span className="flex items-center gap-1 text-ink-3">
                          {camp.type === "sms" ? (
                            <MessageSquare aria-hidden="true" className="w-3.5 h-3.5" />
                          ) : (
                            <Mail aria-hidden="true" className="w-3.5 h-3.5" />
                          )}
                          <span>{t(`campaigns.types.${camp.type === "sms" ? "sms" : "email"}`)}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        <StatusPill tone={STATUS_TONES[camp.status] || "neutral"} className="capitalize">{t(`campaigns.status.${camp.status || "draft"}`, { defaultValue: camp.status || "draft" })}</StatusPill>
                      </td>
                      <td className="px-4 py-2.5 text-right tabular-nums text-ink-2 whitespace-nowrap">
                        {formatNumber(sent)}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <span className="tabular-nums text-ink-2">{formatNumber(opened)}</span>{" "}
                        <span className="text-[12px] text-ink-3">{t("campaigns.list.percentParen", { value: formatNumber(Number(openPct), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        <span className="tabular-nums text-ink-2">{formatNumber(clicked)}</span>{" "}
                        <span className="text-[12px] text-ink-3">{t("campaigns.list.percentParen", { value: formatNumber(Number(clickPct), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}</span>
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {hasResults && (
                            <Button variant="outline" size="sm" onClick={() => setStatsCampaign(camp)} className="h-7 px-2 text-[12px] gap-1" title={t("campaigns.list.actions.resultsHint")}>
                              <BarChart3 aria-hidden="true" className="!size-3" /> {t("campaigns.list.actions.results")}
                            </Button>
                          )}
                          {EDITABLE_STATUSES.includes(camp.status || "draft") ? (
                            <Button variant="outline" size="sm" onClick={() => openEditor(camp)} className="h-7 px-2 text-[12px] gap-1" title={t("campaigns.list.actions.editHint")}>
                              <Pencil aria-hidden="true" className="!size-3" /> {t("common:actions.edit")}
                            </Button>
                          ) : camp.status !== "sending" ? (
                            <button type="button" onClick={() => openEditor(camp)} aria-label={t("campaigns.list.actions.view")} title={t("campaigns.list.actions.view")} className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-md transition-colors">
                              <Eye aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          ) : null}
                          {!isSms && (
                            <button type="button" onClick={() => handleDuplicate(camp)} aria-label={t("campaigns.list.actions.duplicate")} title={t("campaigns.list.actions.duplicate")} className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-md transition-colors">
                              <Copy aria-hidden="true" className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {!isSms && ["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => handleSendTest(camp)} className="h-7 px-2 text-[12px] gap-1" title={t("campaigns.list.actions.testHint")}>
                              <Mail aria-hidden="true" className="!size-3" /> {t("campaigns.list.actions.test")}
                            </Button>
                          )}
                          {!isSms && ["draft", "scheduled", "paused", "failed"].includes(camp.status || "draft") && (
                            <Button variant="outline" size="sm" onClick={() => openDispatch(camp)} className="h-7 px-2 text-[12px] gap-1" title={camp.status === "failed" ? t("campaigns.list.actions.retryHint") : t("campaigns.list.actions.sendHint")}>
                              <Play aria-hidden="true" className="!size-3" /> {camp.status === "failed" ? t("common:actions.retry") : t("common:actions.send")}
                            </Button>
                          )}
                          {!isSms && (camp.status === "scheduled" || camp.status === "paused") && (
                            <button type="button" onClick={() => handleToggleStatus(camp)} aria-label={camp.status === "scheduled" ? t("campaigns.list.actions.pause") : t("campaigns.list.actions.resume")} className="p-1.5 text-ink-3 hover:text-ink hover:bg-surface-3 rounded-md transition-colors" title={camp.status === "scheduled" ? t("campaigns.list.actions.pause") : t("campaigns.list.actions.resume")}>
                              {camp.status === "scheduled" ? <Pause aria-hidden="true" className="w-3.5 h-3.5" /> : <Play aria-hidden="true" className="w-3.5 h-3.5" />}
                            </button>
                          )}
                          <button aria-label={t("campaigns.list.actions.delete")}
                            type="button"
                            onClick={async () => { if (camp.status === "sending") { toast.error(t("campaigns.list.toasts.sendingNow")); return; } if (await confirmAction({ title: t("campaigns.list.confirmDelete.title", { name: camp.name }), description: t("campaigns.list.confirmDelete.body"), confirmText: t("campaigns.list.actions.delete") })) handleDeleteCampaign(camp.id); }}
                            className="p-1.5 text-ink-3 hover:text-red-300 hover:bg-red-500/10 rounded-md transition-colors"
                            title={t("campaigns.list.actions.delete")}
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

      <CampaignEditorDialog
        open={showCreateModal}
        onOpenChange={setShowCreateModal}
        accountId={accountId}
        campaign={editorCampaign}
        templates={templates}
        onSaved={handleSaved}
        onNavigateToTemplates={onNavigateToTemplates}
      />

      {/* Dispatch Confirmation Modal */}
      {showDispatchModal && selectedCampaign && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface-1 w-full max-w-md rounded-xl p-6 border border-line">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-[15px] font-semibold text-ink">{t("campaigns.dispatch.title")}</h3>
              <button aria-label={t("common:actions.close")}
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
                {t("campaigns.dispatch.type")} <span className="capitalize">{t(`campaigns.types.${selectedCampaign.type === "sms" ? "sms" : "email"}`)}</span>
              </p>
              <p className="text-xs text-ink-3 truncate">
                {t("campaigns.dispatch.subject", { subject: selectedCampaign.subject || selectedCampaign.name })}
              </p>
              <p className="text-xs text-ink-3">
                {selectedCampaign.target?.mode === "tagged"
                  ? t("campaigns.dispatch.recipientsTagged", { tag: selectedCampaign.target.tag })
                  : selectedCampaign.target?.mode === "ids"
                  ? t("campaigns.dispatch.recipientsSelected", { count: selectedCampaign.target.contactIds?.length || 0 })
                  : t("campaigns.dispatch.recipientsAll")}
              </p>
              {audience && !dispatchProgress && (
                <p className="text-xs font-medium text-ink">{t("campaigns.dispatch.reach", { count: audience.eligible, n: formatNumber(audience.eligible), total: formatNumber(audience.total) })}</p>
              )}
            </div>

            {/* Progress / Result */}
            {!dispatchProgress && !dispatching && (
              <div className="flex items-start gap-3 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 mb-4">
                <AlertCircle aria-hidden="true" className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-amber-300">{t("campaigns.dispatch.ready")}</p>
                  <p className="text-[11px] text-amber-300 mt-0.5">
                    {t("campaigns.dispatch.readyBody")}
                    {selectedCampaign.ab_test?.enabled ? ` ${t("campaigns.dispatch.abNote", { percent: selectedCampaign.ab_test.split_percent, hours: selectedCampaign.ab_test.winner_after_hours })}` : ""}
                  </p>
                </div>
              </div>
            )}

            {dispatching && (
              <div className="flex items-center gap-3 mb-4">
                <Loader2 aria-hidden="true" className="w-5 h-5 animate-spin text-primary" />
                <span className="text-sm text-ink">
                  {dispatchProgress?.phase === "preparing"
                    ? t("campaigns.dispatch.preparing")
                    : t("common:status.sending")}
                </span>
              </div>
            )}

            {dispatchProgress?.phase === "complete" && (
              <div className="space-y-2 mb-4">
                <div className={`flex items-center gap-2 ${dispatchProgress.message ? "text-red-300" : "text-emerald-300"}`}>
                  {dispatchProgress.message ? <XCircle aria-hidden="true" className="w-5 h-5" /> : <CheckCircle aria-hidden="true" className="w-5 h-5" />}
                  <span className="text-sm font-semibold">{dispatchProgress.message ? t("campaigns.dispatch.stopped") : dispatchProgress.continuing ? t("campaigns.dispatch.background") : t("campaigns.dispatch.complete")}</span>
                </div>
                {dispatchProgress.message && <p role="alert" className="text-[12px] text-red-300">{dispatchProgress.message}</p>}
                {dispatchProgress.continuing && <p className="text-[12px] text-ink-3">{t("campaigns.dispatch.firstResults")}</p>}
                <div className="grid grid-cols-4 gap-2">
                  <div className="bg-emerald-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-emerald-300">{dispatchProgress.sent}</p>
                    <p className="text-[10px] text-emerald-400">{t("campaigns.dispatch.sent")}</p>
                  </div>
                  <div className="bg-red-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-red-300">{dispatchProgress.failed}</p>
                    <p className="text-[10px] text-red-400">{t("campaigns.dispatch.failed")}</p>
                  </div>
                  <div className="bg-amber-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-amber-300">{dispatchProgress.skipped || 0}</p>
                    <p className="text-[10px] text-amber-400">{t("campaigns.dispatch.skipped")}</p>
                  </div>
                  <div className="bg-blue-500/10 rounded-lg p-2 text-center">
                    <p className="text-lg font-semibold text-blue-300">{dispatchProgress.total}</p>
                    <p className="text-[10px] text-blue-400">{t("campaigns.dispatch.total")}</p>
                  </div>
                </div>
              </div>
            )}

            {dispatchProgress?.phase === "error" && (
              <div className="flex items-start gap-3 bg-red-500/10 border border-red-500/30 rounded-xl p-3 mb-4">
                <XCircle aria-hidden="true" className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-semibold text-red-300">{t("campaigns.dispatch.failedTitle")}</p>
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
                {dispatchProgress?.phase === "complete" || dispatchProgress?.phase === "error" ? t("common:actions.close") : t("common:actions.cancel")}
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
                      {t("campaigns.dispatch.dispatching")}
                    </>
                  ) : (
                    <>
                      <Play aria-hidden="true" className="w-3.5 h-3.5" />
                      {t("campaigns.dispatch.now")}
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
