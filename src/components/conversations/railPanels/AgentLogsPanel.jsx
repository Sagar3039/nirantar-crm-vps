/**
 * Conversations right rail: what the AI agents (Conversation AI) did for the open contact (GHL "Agent logs"):
 * replies an agent sent, and drafts it left for a person (sent, dismissed or waiting), newest first, with Refresh.
 * Read for this contact only: GET /contacts/:id/activities (messages with ai_generated) and
 * GET /ai-suggestions?contact_id= (server/src/aiAgents/index.js).
 */
import { Bot } from "lucide-react";
import { StatusPill } from "@/components/app/kit";
import { vpsRequest } from "@/lib/vpsRecords";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, usePanelList } from "./PanelShell";

const enc = encodeURIComponent;
const at = (x) => Date.parse(x.at || "") || 0;
const SUGGESTION_TONE = { pending: "amber", sent: "green", dismissed: "neutral" };

/** -> [{ id, kind: "reply" | "suggestion", at, agent, channel, text, status, reason }] newest first. */
export async function contactAgentLogs(accountId, contactId, limit = 50) {
  const [acts, sugg] = await Promise.all([
    vpsRequest("GET", `/v1/accounts/${enc(accountId)}/contacts/${enc(contactId)}/activities`, { query: { limit: Math.min(limit * 4, 1000) } }).then((r) => r.activities || []),
    vpsRequest("GET", `/v1/accounts/${enc(accountId)}/ai-suggestions`, { query: { contact_id: contactId } }).then((r) => r.items || []).catch((err) => (err?.code === "permission-denied" ? [] : Promise.reject(err))),
  ]);
  const replies = acts.filter((a) => a.ai_generated === true).map((a) => ({
    id: `r_${a.id}`, kind: "reply", at: a.created_date || a.created_at, agent: String(a.sender_name || a.owner_name || "").replace(/^AI: /, ""), // i18n-ignore: stored sender label
    channel: a.type, text: a.description || a.body || "", status: "sent", reason: "",
  }));
  const drafts = sugg.filter((s) => s.contact_id === contactId).map((s) => ({
    id: `s_${s.id}`, kind: "suggestion", at: s.created_at, agent: s.agent_name || "", channel: s.channel, text: s.sent_text || s.text || "", status: s.status || "pending", reason: s.reason || "",
  }));
  return [...replies, ...drafts].sort((a, b) => at(b) - at(a)).slice(0, limit);
}

export default function AgentLogsPanel({ accountId, contactId }) {
  const { t } = useTranslation("conversations");
  const list = usePanelList((limit) => contactAgentLogs(accountId, contactId, limit), [accountId, contactId], { entities: ["message", "activity", "ai_suggestion"], errorText: t("rail.agent_logs.load_failed") });
  const channel = (c) => t(`rail.agent_logs.channel.${c}`, { defaultValue: c || "" });
  return (
    <PanelShell
      title={t("rail.agent_logs.title")}
      onRefresh={list.reload}
      loading={list.loading}
      error={list.error}
      onRetry={list.reload}
      more={list.hasMore ? list.more : null}
      loadingMore={list.loadingMore}
      count={list.loading ? null : list.rows.length}
      empty={!list.rows.length && <PanelEmpty icon={Bot} title={t("rail.agent_logs.empty")} body={t("rail.agent_logs.empty_body")} />}
    >
      <ul className="space-y-2" aria-label={t("rail.agent_logs.title")}>
        {list.rows.map((x) => (
          <PanelRow key={x.id}>
            <div className="flex items-center gap-2">
              <Bot aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3" />
              <p className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
                {x.kind === "reply" ? t("rail.agent_logs.replied", { channel: channel(x.channel) }) : t("rail.agent_logs.drafted", { channel: channel(x.channel) })}
              </p>
              <StatusPill tone={x.kind === "reply" ? "green" : SUGGESTION_TONE[x.status] || "neutral"}>{t(`rail.agent_logs.status.${x.kind === "reply" ? "auto" : x.status}`, { defaultValue: x.status })}</StatusPill>
            </div>
            {x.text && <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap break-words text-[12.5px] text-ink-2">{x.text}</p>}
            <p className="mt-1 text-[11.5px] text-ink-3">{[x.agent, x.at ? formatDateTime(x.at) : ""].filter(Boolean).join(" · ")}</p>
          </PanelRow>
        ))}
      </ul>
    </PanelShell>
  );
}
