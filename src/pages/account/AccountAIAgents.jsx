import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { collection, getDocs, limit, query, where } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { Bot, KeyRound, Loader2, Lock, MessageSquare, Plus, RefreshCw, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { db, functions } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/AuthContext";
import { useEntitlements } from "@/lib/EntitlementsContext";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Textarea } from "@/components/ui/textarea";
import {
  Page, PageHeader, PageTabs, Section, EmptyState, StatusPill, StatCard, StatGrid, FormDialog, Toolbar, NativeSelect,
} from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import AgentEditorDialog from "@/components/marketing/ai/AgentEditorDialog";
import AiSuggestionCard from "@/components/marketing/ai/AiSuggestionCard";
import { listsOnVps, loadAiAgents, loadAiSuggestions, loadAiUsage } from "@/lib/appsLists";
import { useLiveReload } from "@/lib/liveUpdates";
import AiAssistSettingsCard from "@/components/ai/AiAssistSettingsCard";
import { aiAssistFlag } from "@/components/ai/useAiAssist";

const call = (name, data) => httpsCallable(functions, name)(data).then((r) => r.data);

async function loadList(coll, accountId, max = 500) {
  const snap = await getDocs(query(collection(db, coll), where("sub_account_id", "==", accountId), limit(max)));
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

const CHANNEL_LABEL = { sms: "SMS", whatsapp: "WhatsApp", email: "Email" };
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

function KeyMissing({ status }) {
  return (
    <Section>
      <div className="flex items-start gap-3">
        <KeyRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-ink">Add your Anthropic API key to turn on AI replies</p>
          <p className="text-[13px] text-ink-3">
            Agents can be set up now, but no reply is drafted or sent until the platform admin stores the key as the{" "}
            <code className="font-mono text-[12px] text-ink-2">ANTHROPIC_API_KEY</code> Cloud Functions secret
            {status && status.keyPresent && !status.sdkInstalled ? " and installs the Anthropic SDK in Cloud Functions" : ""}.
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
  return (
    <Section>
      <div className="flex flex-wrap items-start gap-3">
        <Lock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-[14px] font-semibold text-ink">AI Agents isn&rsquo;t included in this account&rsquo;s plan</p>
          <p className="text-[13px] text-ink-3">
            {planName ? <>The <span className="font-medium text-ink-2">{planName}</span> plan</> : "The current plan"} doesn&rsquo;t include AI agents, so
            agents can&rsquo;t be created, changed, tested or turned on here. Existing agents, suggestions and usage stay visible.
          </p>
        </div>
        {canBuy ? (
          <Button size="sm" variant="outline" onClick={() => navigate("/settings?tab=billing")}>Compare Plans</Button>
        ) : (
          <RequestAccessButton accountId={accountId} kind="plan" requestKey="module:ai_agents" label="AI Agents" size="sm">Ask to upgrade</RequestAccessButton>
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

  useEffect(() => { if (open) { setHistory([]); setMessage(""); setMeta(null); } }, [open, agent?.id]);

  const send = async () => {
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const res = await call("aiAgentTest", { accountId, agentId: agent.id, message: text, history });
      setHistory((h) => [...h, { role: "user", content: text }, { role: "assistant", content: res.reply || (res.refused ? "(The model declined to answer this message.)" : "(No reply.)") }]);
      setMeta(res);
      setMessage("");
    } catch (err) {
      toast.error(err?.message || "The test failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={`Test ${agent?.name || "Agent"}`}
      description="Chat as a customer. Nothing is sent to anyone; each test reply counts toward usage."
      onSubmit={send}
      submitText="Send Test Message"
      submitting={busy}
      submitDisabled={!message.trim()}
      footerStart={meta ? (
        <p className="text-[12px] text-ink-3 tabular-nums">
          {meta.usage?.input_tokens ?? 0} in / {meta.usage?.output_tokens ?? 0} out tokens
          {meta.handoff ? " · would hand off to a person" : ""}
          {meta.withinHours === false ? " · outside business hours" : ""}
        </p>
      ) : null}
    >
      <div className="space-y-3">
        {history.length === 0 ? (
          <p className="text-[13px] text-ink-3">Try a question a customer would ask, such as “What are your hours?”.</p>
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
          aria-label="Test message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          placeholder="Type a customer message…"
        />
      </div>
    </FormDialog>
  );
}

export default function AccountAIAgents() {
  const { accountId } = useParams();
  const ent = useEntitlements();
  // Locked when the account's plan (as the server enforces it) lacks AI agents - also for platform admins.
  const planLocked = Boolean(ent.ready && ent.accountHasModule && !ent.accountHasModule("ai_agents"));
  const lockedTitle = "AI Agents isn't included in this account's plan";
  const newAgentButton = (variant = "default") => (planLocked ? (
    <LockedButton kind="plan" label="AI Agents" requestKey="module:ai_agents" accountId={accountId} icon={Plus} size="sm" variant={variant === "default" ? "outline" : variant}>
      New Agent
    </LockedButton>
  ) : (
    <Button size="sm" variant={variant} onClick={() => setEditing({})}><Plus aria-hidden="true" />New Agent</Button>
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
    if (listsOnVps("ai", accountId)) {
      // VPS (VITE_AI_BACKEND=postgres): the lists come from GET /v1/accounts/:a/ai-agents | ai-suggestions | ai-usage.
      const [a, s, u] = await Promise.all([
        loadAiAgents(accountId).catch(() => []),
        loadAiSuggestions(accountId).catch(() => []),
        loadAiUsage(accountId).catch(() => []),
      ]);
      setAgents(a);
      setSuggestions(s);
      setUsage(u);
      return;
    }
    const [a, s, u] = await Promise.all([
      loadList("AIAgent", accountId).catch(() => []),
      loadList("AISuggestion", accountId).catch(() => []),
      loadList("AIUsage", accountId, 2000).catch(() => []),
    ]);
    setAgents(a.filter((x) => !x.deleted_at).sort((x, y) => String(x.name).localeCompare(String(y.name))));
    setSuggestions(s.sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || ""))));
    setUsage(u.sort((x, y) => String(y.created_at || "").localeCompare(String(x.created_at || ""))));
  }, [accountId]);

  // VPS: agents, suggestions and usage follow the live-update stream (a Firestore page reloads by hand).
  useLiveReload(accountId, "ai", reload, { enabled: listsOnVps("ai", accountId) });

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
      if (failed.length) toast.warning(`${failed.length} knowledge page${failed.length > 1 ? "s" : ""} could not be read: ${failed[0].error}`);
    }
    toast.success(isEdit ? "Agent saved." : "Agent created.");
    setEditing(null);
    reload();
  };

  const toggle = async (agent) => {
    setBusyId(agent.id);
    try {
      await call("aiAgentSave", { accountId, agentId: agent.id, agent: { ...agent, status: agent.status === "active" ? "paused" : "active" } });
      reload();
    } catch (err) {
      toast.error(err?.message || "Could not update the agent.");
    } finally {
      setBusyId(null);
    }
  };

  const refreshPages = async (agent) => {
    setBusyId(agent.id);
    try {
      const r = await call("aiAgentRefreshKnowledge", { accountId, agentId: agent.id });
      const ok = r.results.filter((x) => !x.error).length;
      toast.success(`Read ${ok} of ${r.results.length} page${r.results.length === 1 ? "" : "s"}.`);
      reload();
    } catch (err) {
      toast.error(err?.message || "Could not refresh pages.");
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (agent) => {
    const ok = await confirmAction({
      title: `Delete ${agent.name}?`,
      description: "The agent stops replying right away. Past replies and usage stay. This cannot be undone.",
      confirmText: "Delete Agent",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await call("aiAgentDelete", { accountId, agentId: agent.id });
      toast.success("Agent deleted.");
      reload();
    } catch (err) {
      toast.error(err?.message || "Could not delete the agent.");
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

  const setTab = (t) => setParams((p) => { const n = new URLSearchParams(p); n.set("tab", t); return n; }, { replace: true });

  return (
    <Page>
      <PageHeader
        title="AI Agents"
        description="Conversation AI reads inbound SMS, WhatsApp and email, then drafts or sends replies from what you teach it."
        actions={newAgentButton()}
      >
        <PageTabs
          value={tab}
          onChange={setTab}
          items={[
            { key: "agents", label: "Agents", count: list.length },
            { key: "suggestions", label: "Suggestions", count: pending.length },
            { key: "usage", label: "Usage" },
            ...(aiAssistFlag() ? [{ key: "assistant", label: "AI Assistant" }] : []),
          ]}
        />
      </PageHeader>

      {planLocked ? <PlanLocked accountId={accountId} planName={ent.saasPlanName || ent.planName} /> : null}
      {!planLocked && status && !status.configured ? <KeyMissing status={status} /> : null}

      {tab === "assistant" ? <AiAssistSettingsCard accountId={accountId} /> : null}

      {tab === "agents" ? (
        <Section flush title="All Agents" description={`${list.length} agent${list.length === 1 ? "" : "s"} · ${list.filter((a) => a.status === "active").length} active`}>
          {agents === null ? (
            <p className="border-t border-line px-5 py-6 text-[13px] text-ink-3">Loading…</p>
          ) : list.length === 0 ? (
            <EmptyState
              className="border-t border-line"
              icon={Bot}
              title="No agents yet"
              body={planLocked
                ? "AI agents need a plan that includes them. Once the plan does, create an agent here and teach it your business information."
                : "Create an agent, teach it your business information and pick its channels. It starts paused until you turn it on."}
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
                        {(agent.channels || []).map((c) => CHANNEL_LABEL[c] || c).join(", ")} · {agent.mode === "auto" ? "Auto-reply" : "Suggest replies"}
                        {agent.business_hours?.enabled ? ` · ${agent.business_hours.start}–${agent.business_hours.end} ${agent.business_hours.timezone}` : ""}
                        {(agent.knowledge?.urls || []).length ? ` · ${snaps.length - pageErrors}/${agent.knowledge.urls.length} pages read` : ""}
                      </p>
                    </div>
                    <StatusPill tone={agent.status === "active" ? "green" : "neutral"}>{agent.status === "active" ? "Active" : "Paused"}</StatusPill>
                    <div className="flex flex-wrap gap-1.5">
                      <Button variant="ghost" size="sm" disabled={planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => setTesting(agent)}>
                        <MessageSquare aria-hidden="true" />Test
                      </Button>
                      <Button variant="ghost" size="sm" disabled={planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => setEditing(agent)}>Configure</Button>
                      {(agent.knowledge?.urls || []).length ? (
                        <Button variant="ghost" size="sm" disabled={busyId === agent.id} onClick={() => refreshPages(agent)}>
                          <RefreshCw aria-hidden="true" />Refresh Pages
                        </Button>
                      ) : null}
                      <Button variant="outline" size="sm" className={cn("w-[96px]", agent.status === "active" && "hover:text-red-300")} disabled={busyId === agent.id || planLocked} title={planLocked ? lockedTitle : undefined} onClick={() => toggle(agent)}>
                        {busyId === agent.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                        {agent.status === "active" ? "Pause" : "Activate"}
                      </Button>
                      <Button variant="ghost" size="sm" className="hover:text-red-300" onClick={() => remove(agent)}>Delete</Button>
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
          title="Suggested Replies"
          description="Replies the agents drafted but did not send. Send, edit or dismiss them; they also show in the conversation."
        >
          <Toolbar className="border-y border-line px-5 py-3">
            <div className="ml-auto w-40">
              <NativeSelect aria-label="Filter suggestions" size="sm" value={suggestionFilter} onChange={(e) => setSuggestionFilter(e.target.value)}>
                <option value="pending">Pending</option>
                <option value="sent">Sent</option>
                <option value="dismissed">Dismissed</option>
                <option value="all">All</option>
              </NativeSelect>
            </div>
          </Toolbar>
          {shownSuggestions.length === 0 ? (
            <EmptyState icon={Sparkles} title={suggestionFilter === "pending" ? "No replies waiting" : "No suggestions here"} body="When an agent drafts a reply that needs a person, it appears here." />
          ) : (
            <ul className="space-y-3 p-5">
              {shownSuggestions.slice(0, 100).map((s) => (
                <li key={s.id}>
                  <p className="mb-1.5 text-[12px] text-ink-3">
                    {s.contact_name || "Contact"} · {CHANNEL_LABEL[s.channel] || s.channel} · {fmtDate(s.created_at)}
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
            <StatCard label="Model Calls (30 days)" icon={Sparkles} value={usageStats.calls.toLocaleString()} />
            <StatCard label="Auto-replies Sent" icon={Send} value={usageStats.auto.toLocaleString()} />
            <StatCard label="Input Tokens" value={usageStats.input.toLocaleString()} />
            <StatCard label="Output Tokens" value={usageStats.output.toLocaleString()} />
          </StatGrid>
          <Section flush title="By Agent" description="Last 30 days. Usage is billed by Anthropic to the key owner.">
            {Object.keys(usageStats.byAgent).length === 0 ? (
              <EmptyState className="border-t border-line" icon={Sparkles} title="No usage yet" body="Usage appears once an agent drafts or sends its first reply, or after a test." />
            ) : (
              <div className="overflow-x-auto border-t border-line">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="text-left text-[12px] text-ink-3">
                      <th className="px-5 py-2 font-medium">Agent</th>
                      <th className="px-3 py-2 text-right font-medium">Calls</th>
                      <th className="px-3 py-2 text-right font-medium">Auto</th>
                      <th className="px-3 py-2 text-right font-medium">Suggested</th>
                      <th className="px-3 py-2 text-right font-medium">Tests</th>
                      <th className="px-3 py-2 text-right font-medium">Input tokens</th>
                      <th className="px-5 py-2 text-right font-medium">Output tokens</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {Object.entries(usageStats.byAgent).map(([id, u]) => (
                      <tr key={id} className="tabular-nums text-ink-2">
                        <td className="px-5 py-2.5 text-ink">{id === "__workflow" ? "Workflow AI steps" : agentName[id] || (id === "none" ? "No agent" : "Deleted agent")}</td>
                        <td className="px-3 py-2.5 text-right">{u.calls}</td>
                        <td className="px-3 py-2.5 text-right">{u.auto || 0}</td>
                        <td className="px-3 py-2.5 text-right">{u.suggest || 0}</td>
                        <td className="px-3 py-2.5 text-right">{u.test || 0}</td>
                        <td className="px-3 py-2.5 text-right">{u.input.toLocaleString()}</td>
                        <td className="px-5 py-2.5 text-right">{u.output.toLocaleString()}</td>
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
