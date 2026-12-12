import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { httpsCallable } from "@/lib/callable";
import { Bot, KeyRound, Loader2, Lock, MessageSquare, Plus, RefreshCw, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { functions } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { Button } from "@/components/ui/button";
import { SkeletonInline, SkeletonList } from "@/components/ui/skeleton";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Textarea } from "@/components/ui/textarea";
import {
  Page, PageHeader, PageTabs, Section, EmptyState, StatusPill, StatCard, StatGrid, FormDialog, Toolbar, NativeSelect,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import AgentEditorDialog from "@/components/marketing/ai/AgentEditorDialog";
import AiCampaignsTab from "@/components/aiCampaigns/AiCampaignsTab";
import AiSuggestionCard from "@/components/marketing/ai/AiSuggestionCard";
import { loadAiAgents, loadAiSuggestions, loadAiUsage } from "@/lib/appsLists";
import { useLiveReload } from "@/lib/liveUpdates";
import AiAssistSettingsCard from "@/components/ai/AiAssistSettingsCard";
import { aiAssistFlag } from "@/components/ai/useAiAssist";
import { useTranslation, Trans } from "@/i18n/react";
import { formatDateTime, formatNumber } from "@/i18n/format";

const call = (name, data) => httpsCallable(functions, name)(data).then((r) => r.data);

// Channel labels: ai:agents.channels.<id> (SMS, WhatsApp, Email).
const CHANNELS = ["sms", "whatsapp", "email"];
const fmtDate = (iso) => (iso ? formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" }) : "");

function KeyMissing({ status }) {
  const { t } = useTranslation("ai");
  return (
    <Section>
      <div className="flex items-start gap-3">
        <KeyRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-ink">{t("agents.key_missing.title")}</p>
          <p className="text-[13px] text-ink-3">
            <Trans
              t={t}
              i18nKey={status && status.keyPresent && !status.sdkInstalled ? "agents.key_missing.body_sdk" : "agents.key_missing.body"}
              components={{ code: <code className="font-mono text-[12px] text-ink-2" /> }}
            />
          </p>
        </div>
      </div>
    </Section>
  );
}

/**
 * This sub-account's plan doesn't include AI agents. The server refuses creating, saving, turning on and testing
 * agents (aiAgentSave / aiAgentTest check the plan), so say so before anyone fills in the form. Existing agents,
 * suggestions and usage stay visible.
 */
function PlanLocked({ accountId, planName }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canBuy = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);
  const { t } = useTranslation("ai");
  return (
    <Section>
      <div className="flex flex-wrap items-start gap-3">
        <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[14px] font-semibold text-ink">{t("agents.plan_locked.title")}</p>
          <p className="text-[13px] text-ink-3">
            {planName
              ? <Trans t={t} i18nKey="agents.plan_locked.body_named" values={{ plan: planName }} components={{ b: <span className="font-medium text-ink-2" /> }} />
              : t("agents.plan_locked.body_current")}
          </p>
        </div>
        {canBuy ? (
          <Button size="sm" variant="outline" onClick={() => navigate("/settings?tab=billing")}>{t("agents.plan_locked.compare")}</Button>
        ) : (
          <RequestAccessButton accountId={accountId} kind="plan" requestKey="module:ai_agents" label={t("agents.title")} size="sm">{t("agents.plan_locked.ask_upgrade")}</RequestAccessButton>
        )}
      </div>
    </Section>
  );
}

function Playground({ open, onOpenChange, agent, accountId }) {
  const [history, setHistory] = useState([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState(null);
  const { t } = useTranslation("ai");

  useEffect(() => { if (open) { setHistory([]); setMessage(""); setMeta(null); } }, [open, agent?.id]);

  const send = async () => {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const res = await call("aiAgentTest", { accountId, agentId: agent.id, message: text, history });
      setHistory((h) => [...h, { role: "user", content: text }, { role: "assistant", content: res.reply || (res.refused ? t("agents.test.declined") : t("agents.test.no_reply")) }]);
      setMeta(res);
      setMessage("");
    } catch (err) {
      toast.error(err?.message || t("agents.test.failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={t("agents.test.title", { name: agent?.name || t("agents.test.agent_fallback") })}
      description={t("agents.test.description")}
      onSubmit={send}
      submitText={t("agents.test.submit")}
      submitting={busy}
      submitDisabled={!message.trim()}
      footerStart={meta ? (
        <p className="text-[12px] text-ink-3 tabular-nums">
          {t("agents.test.tokens", { input: meta.usage?.input_tokens ?? 0, output: meta.usage?.output_tokens ?? 0 })}
          {meta.handoff ? ` · ${t("agents.test.handoff")}` : ""}
          {meta.withinHours === false ? ` · ${t("agents.test.outside_hours")}` : ""}
        </p>
      ) : null}
    >
      <div className="space-y-3">
        {history.length === 0 ? (
          <p className="text-[13px] text-ink-3">{t("agents.test.hint")}</p>
        ) : (
          <ul className="space-y-2">
            {history.map((m, i) => (
              <li key={i} className={cn("max-w-[85%] rounded-xl px-3 py-2 text-[13.5px] whitespace-pre-wrap", m.role === "user" ? "ml-auto bg-primary/15 text-ink" : "bg-surface-3 text-ink-2")}>
                {m.content}
              </li>
            ))}
          </ul>
        )}
        <Textarea
          aria-label={t("agents.test.message_label")}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder={t("agents.test.message_placeholder")}
        />
      </div>
    </FormDialog>
  );
}

export default function AccountAIAgents() {
  const { accountId } = useParams();
  const { t } = useTranslation("ai");
  const channelLabel = (c) => (CHANNELS.includes(c) ? t(`agents.channels.${c}`) : c);
  const ent = useEntitlements();
  // Locked when the account's plan (as the server enforces it) lacks AI agents - also for platform admins.
  const planLocked = Boolean(ent.ready && ent.accountHasModule && !ent.accountHasModule("ai_agents"));
  const lockedTitle = t("agents.locked_title");
  const newAgentButton = (variant = "default") => (planLocked ? (
    <LockedButton kind="plan" label={t("agents.title")} requestKey="module:ai_agents" accountId={accountId} icon={Plus} size="sm" variant={variant === "default" ? "outline" : variant}>
      {t("agents.new_agent")}
    </LockedButton>
  ) : (
    <Button size="sm" variant={variant} onClick={() => setEditing({})}><Plus aria-hidden="true" />{t("agents.new_agent")}</Button>
  ));
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "agents";
  const [agents, setAgents] = useState(null);
  const [suggestions, setSuggestions] = useState([]);
  const [usage, setUsage] = useState([]);
  const [status, setStatus] = useState(null);
  const [editing, setEditing] = useState(null); // null = closed, {} = new, agent = edit
  const [testing, setTesting] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [suggestionFilter, setSuggestionFilter] = useState("pending");

  const reload = useCallback(async () => {
    // GET /v1/accounts/:a/ai-agents | ai-suggestions | ai-usage
    const [a, s, u] = await Promise.all([
      loadAiAgents(accountId).catch(() => []),
      loadAiSuggestions(accountId).catch(() => []),
      loadAiUsage(accountId).catch(() => []),
    ]);
    setAgents(a);
    setSuggestions(s);
    setUsage(u);
  }, [accountId]);

  // agents, suggestions and usage follow the live-update stream
  useLiveReload(accountId, "ai", reload);

  useEffect(() => {
    reload();
    call("aiAgentStatus", { accountId }).then(setStatus).catch(() => setStatus({ configured: false }));
  }, [accountId, reload]);

  const saveAgent = async (payload) => {
    const isEdit = Boolean(editing?.id);
    const res = await call("aiAgentSave", { accountId, agentId: isEdit ? editing.id : undefined, agent: payload });
    const urlsChanged = JSON.stringify(payload.knowledge.urls) !== JSON.stringify(editing?.knowledge?.urls || []);
    if (payload.knowledge.urls.length && (urlsChanged || !isEdit)) {
      const r = await call("aiAgentRefreshKnowledge", { accountId, agentId: res.agentId }).catch(() => null);
      const failed = (r?.results || []).filter((x) => x.error);
      if (failed.length) toast.warning(t("agents.toast.pages_unreadable", { count: failed.length, error: failed[0].error }));
    }
    toast.success(isEdit ? t("agents.toast.saved") : t("agents.toast.created"));
    setEditing(null);
    reload();
  };

  const toggle = async (agent) => {
    setBusyId(agent.id);
    try {
      await call("aiAgentSave", { accountId, agentId: agent.id, agent: { ...agent, status: agent.status === "active" ? "paused" : "active" } });
      reload();
    } catch (err) {
      toast.error(err?.message || t("agents.toast.update_failed"));
    } finally {
      setBusyId(null);
    }
  };

  const refreshPages = async (agent) => {
    setBusyId(agent.id);
    try {
      const r = await call("aiAgentRefreshKnowledge", { accountId, agentId: agent.id });
      const ok = r.results.filter((x) => !x.error).length;
      toast.success(t("agents.toast.pages_read", { ok, count: r.results.length }));
      reload();
    } catch (err) {
      toast.error(err?.message || t("agents.toast.refresh_failed"));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (agent) => {
    const ok = await confirmAction({
      title: t("agents.delete.title", { name: agent.name }),
      description: t("agents.delete.description"),
      confirmText: t("agents.delete.confirm"),
      tone: "danger",
    });
    if (!ok) return;
    try {
      await call("aiAgentDelete", { accountId, agentId: agent.id });
      toast.success(t("agents.toast.deleted"));
      reload();
    } catch (err) {
      toast.error(err?.message || t("agents.toast.delete_failed"));
    }
  };

  const list = agents || [];
  const pending = suggestions.filter((s) => s.status === "pending");
  const shownSuggestions = suggestionFilter === "all" ? suggestions : suggestions.filter((s) => s.status === suggestionFilter);
  const agentName = useMemo(() => Object.fromEntries(list.map((a) => [a.id, a.name])), [list]);

  const usageStats = useMemo(() => {
    const since = Date.now() - 30 * 86400000;
    const recent = usage.filter((u) => Date.parse(u.created_at || 0) >= since);
    const sum = (k) => recent.reduce((s, u) => s + (Number(u[k]) || 0), 0);
    const byAgent = {};
    for (const u of recent) {
      // Workflow "AI" steps log usage with agent_id null and kind "workflow" (automation/actions/ai.js).
      const k = u.agent_id || (u.kind === "workflow" ? "__workflow" : "none");
      byAgent[k] = byAgent[k] || { calls: 0, input: 0, output: 0, auto: 0, suggest: 0, test: 0 };
      byAgent[k].calls += 1;
      byAgent[k].input += Number(u.input_tokens) || 0;
      byAgent[k].output += Number(u.output_tokens) || 0;
      byAgent[k][u.kind] = (byAgent[k][u.kind] || 0) + 1;
    }
    return { calls: recent.length, input: sum("input_tokens"), output: sum("output_tokens"), auto: recent.filter((u) => u.kind === "auto").length, byAgent };
  }, [usage]);

  const setTab = (next) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", next); return n; }, { replace: true });

  return (
    <Page>
      <PageHeader
        title={t("agents.title")}
        description={t("agents.description")}
        actions={newAgentButton()}
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "agents", label: t("agents.tabs.agents"), count: list.length },
            { key: "campaigns", label: t("agents.tabs.campaigns") },
            { key: "suggestions", label: t("agents.tabs.suggestions"), count: pending.length },
            { key: "usage", label: t("agents.tabs.usage") },
            ...(aiAssistFlag() ? [{ key: "assistant", label: t("agents.tabs.assistant") }] : []),
          ]}
        />
      </PageHeader>

      {planLocked ? <PlanLocked accountId={accountId} planName={ent.saasPlanName || ent.planName} /> : null}
      {!planLocked && status && !status.configured ? <KeyMissing status={status} /> : null}

      {tab === "campaigns" ? <AiCampaignsTab accountId={accountId} agents={list} /> : null}

      {tab === "assistant" ? <AiAssistSettingsCard accountId={accountId} /> : null}

      {tab === "agents" ? (
        <Section flush title={t("agents.list.title")} description={agents === null ? <SkeletonInline className="w-32" /> : t("agents.list.summary", { count: list.length, active: list.filter((a) => a.status === "active").length })}>
          {agents === null ? (
            <SkeletonList rows={3} avatar="square" label={t("common:status.loading")} className="border-t border-line" />
          ) : list.length === 0 ? (
            <EmptyState
              className="border-t border-line"
              icon={Bot}
              title={t("agents.list.empty_title")}
              body={planLocked
                ? t("agents.list.empty_body_locked")
                : t("agents.list.empty_body")}
              action={newAgentButton("outline")}
            />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {list.map((agent) => {
                const snaps = agent.knowledge?.url_snapshots || [];
                const pageErrors = snaps.filter((s) => s.error).length;
                return (
                  <li key={agent.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 transition-colors hover:bg-surface-2">
                    <Bot aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-ink">{agent.name}</p>
                      <p className="text-[12px] text-ink-3">
                        {(agent.channels || []).map(channelLabel).join(", ")} · {agent.mode === "auto" ? t("agents.list.mode_auto") : t("agents.list.mode_suggest")}
                        {agent.business_hours?.enabled ? ` · ${agent.business_hours.start}–${agent.business_hours.end} ${agent.business_hours.timezone}` : ""}
                        {(agent.knowledge?.urls || []).length ? ` · ${t("agents.list.pages_read", { read: snaps.length - pageErrors, total: agent.knowledge.urls.length })}` : ""}
                      </p>
                    </div>
                    <StatusPill tone={agent.status === "active" ? "green" : "neutral"}>{agent.status === "active" ? t("agents.list.active") : t("agents.list.paused")}</StatusPill>
                    <div className="flex flex-wrap gap-1.5">
                      <Button variant="ghost" size="sm" disabled={planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => setTesting(agent)}>
                        <MessageSquare aria-hidden="true" />{t("agents.list.test")}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => setEditing(agent)}>{t("agents.list.configure")}</Button>
                      {(agent.knowledge?.urls || []).length ? (
                        <Button variant="ghost" size="sm" disabled={busyId === agent.id} onClick={() => refreshPages(agent)}>
                          <RefreshCw aria-hidden="true" />{t("agents.list.refresh_pages")}
                        </Button>
                      ) : null}
                      <Button variant="outline" size="sm" className={cn("w-[96px]", agent.status === "active" && "hover:text-red-300")} disabled={busyId === agent.id || planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => toggle(agent)}>
                        {busyId === agent.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                        {agent.status === "active" ? t("agents.list.pause") : t("agents.list.activate")}
                      </Button>
                      <Button variant="ghost" size="sm" className="hover:text-red-300" onClick={() => remove(agent)}>{t("common:actions.delete")}</Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
      ) : null}

      {tab === "suggestions" ? (
        <Section
          flush
          title={t("agents.suggestions.title")}
          description={t("agents.suggestions.description")}
        >
          <Toolbar className="border-y border-line px-5 py-3">
            <div className="ml-auto w-40">
              <NativeSelect aria-label={t("agents.suggestions.filter")} size="sm" value={suggestionFilter} onChange={(e) => setSuggestionFilter(e.target.value)}>
                <option value="pending">{t("agents.suggestions.pending")}</option>
                <option value="sent">{t("agents.suggestions.sent")}</option>
                <option value="dismissed">{t("agents.suggestions.dismissed")}</option>
                <option value="all">{t("agents.suggestions.all")}</option>
              </NativeSelect>
            </div>
          </Toolbar>
          {shownSuggestions.length === 0 ? (
            <EmptyState icon={Sparkles} title={suggestionFilter === "pending" ? t("agents.suggestions.empty_pending") : t("agents.suggestions.empty_filtered")} body={t("agents.suggestions.empty_body")} />
          ) : (
            <ul className="space-y-3 p-5">
              {shownSuggestions.slice(0, 100).map((s) => (
                <li key={s.id}>
                  <p className="mb-1.5 text-[12px] text-ink-3">
                    {s.contact_name || t("agents.suggestions.contact")} · {channelLabel(s.channel)} · {fmtDate(s.created_at)}
                  </p>
                  <AiSuggestionCard accountId={accountId} suggestion={{ ...s, agent_name: s.agent_name || agentName[s.agent_id] }} onDone={reload} />
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      {tab === "usage" ? (
        <>
          <StatGrid>
            <StatCard label={t("agents.usage.calls_30d")} icon={Sparkles} value={formatNumber(usageStats.calls)} />
            <StatCard label={t("agents.usage.auto_sent")} icon={Send} value={formatNumber(usageStats.auto)} />
            <StatCard label={t("agents.usage.input_tokens_stat")} value={formatNumber(usageStats.input)} />
            <StatCard label={t("agents.usage.output_tokens_stat")} value={formatNumber(usageStats.output)} />
          </StatGrid>
          <Section flush title={t("agents.usage.by_agent")} description={t("agents.usage.by_agent_description")}>
            {Object.keys(usageStats.byAgent).length === 0 ? (
              <EmptyState className="border-t border-line" icon={Sparkles} title={t("agents.usage.empty_title")} body={t("agents.usage.empty_body")} />
            ) : (
              <div className="overflow-x-auto border-t border-line">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-left text-[12px] text-ink-3">
                      <th className="px-5 py-2 font-medium">{t("agents.usage.agent")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("agents.usage.calls")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("agents.usage.auto")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("agents.usage.suggested")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("agents.usage.tests")}</th>
                      <th className="px-3 py-2 text-right font-medium">{t("agents.usage.input_tokens")}</th>
                      <th className="px-5 py-2 text-right font-medium">{t("agents.usage.output_tokens")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {Object.entries(usageStats.byAgent).map(([id, u]) => (
                      <tr key={id} className="tabular-nums text-ink-2">
                        <td className="px-5 py-2.5 text-ink">{id === "__workflow" ? t("agents.usage.workflow_steps") : agentName[id] || (id === "none" ? t("agents.usage.no_agent") : t("agents.usage.deleted_agent"))}</td>
                        <td className="px-3 py-2.5 text-right">{u.calls}</td>
                        <td className="px-3 py-2.5 text-right">{u.auto || 0}</td>
                        <td className="px-3 py-2.5 text-right">{u.suggest || 0}</td>
                        <td className="px-3 py-2.5 text-right">{u.test || 0}</td>
                        <td className="px-3 py-2.5 text-right">{formatNumber(u.input)}</td>
                        <td className="px-5 py-2.5 text-right">{formatNumber(u.output)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      ) : null}

      <AgentEditorDialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} agent={editing?.id ? editing : null} onSave={saveAgent} />
      <Playground open={Boolean(testing)} onOpenChange={(o) => !o && setTesting(null)} agent={testing} accountId={accountId} />
    </Page>
  );
}
