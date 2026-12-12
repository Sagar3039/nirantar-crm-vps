import { useEffect, useMemo, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { vpsRequest } from "@/lib/vpsRecords";
import { Page, PageHeader, StatCard, Section, EmptyState } from "@/components/app/kit";
import { SkeletonInline } from "@/components/ui/skeleton";
import { lastVisibleMessage, messageRole } from "@/lib/conversationReadModel";
import { useTranslation } from "@/i18n/react";
import { formatNumber } from "@/i18n/format";
import ResponseTimeSection from "@/components/conversations/ResponseTimeSection";

/** Message totals counted by the server (nothing is downloaded), for sub-accounts whose messages are not all loaded. */
function useServerCounts(accountId, enabled) {
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    setCounts(null);
    if (!accountId || !enabled) return undefined;
    let alive = true;
    // the VPS counts them (server/src/records/conversationStats.js)
    vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/conversations/stats`)
      .then((r) => { if (alive) setCounts({ sent: r.sent, received: r.received, last7: r.last7 }); })
      .catch((err) => { console.warn("Conversation counts:", err?.code || err?.message); if (alive) setCounts({ sent: null, received: null, last7: null }); });
    return () => { alive = false; };
  }, [accountId, enabled]);
  return counts;
}

/** `partial`: `messages` are only the newest ones - totals come from the server, the rest says what it covers. */
export default function ConversationsAnalyticsView({ accountId, contacts = [], totalContacts = null, messages = {}, partial = false, members = [] }) {
  const { t } = useTranslation("conversations");
  const counts = useServerCounts(accountId, partial);
  const stats = useMemo(() => {
    const all = Object.values(messages).flat();
    const sent = all.filter(m => m.from === "me").length;
    // Internal notes (from "team") are neither sent nor received.
    const received = all.filter(m => m.from === "contact").length;
    const active = Object.values(messages).filter((thread) => thread.length > 0).length;
    // Same rule as the inbox "Unanswered" filter: the customer had the last word (notes and answered calls do not count).
    const awaiting = Object.values(messages).filter((thread) => messageRole(lastVisibleMessage(thread)) === "customer").length;
    const last7 = all.filter(m => new Date(m.timestamp).getTime() > Date.now() - 7 * 86400000).length;
    return { sent, received, active, awaiting, last7, loaded: all.length };
  }, [messages]);
  const total = (key) => (!partial ? stats[key] : counts ? counts[key] ?? "—" : <SkeletonInline className="w-16" />);

  const top = useMemo(() =>
    contacts
      .map(c => ({ name: `${c.first_name || ""} ${c.last_name || ""}`.trim(), count: (messages[c.id] || []).length }))
      .filter(r => r.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5),
    [contacts, messages]
  );

  return (
    <Page>
      <PageHeader as="h2" title={t("tools.analytics.title")} description={t("tools.analytics.description")} />

      {partial && (
        <p className="text-[12.5px] text-ink-3">
          {t("tools.analytics.partial_note", { n: formatNumber(stats.loaded) })}
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label={t("tools.analytics.messages_sent")} value={total("sent")} />
        <StatCard label={t("tools.analytics.messages_received")} value={total("received")} />
        <StatCard label={t("tools.analytics.active_conversations")} value={stats.active} />
        <StatCard label={t("tools.analytics.awaiting_reply")} value={stats.awaiting} />
        <StatCard label={t("tools.analytics.last_7_days")} value={total("last7")} />
        <StatCard label={t("tools.analytics.total_contacts")} value={totalContacts ?? contacts.length} />
      </div>

      <ResponseTimeSection accountId={accountId} members={members} />

      <Section title={t("tools.analytics.most_active")} description={t("tools.analytics.most_active_hint")} flush>
        {top.length === 0 ? (
          <EmptyState compact icon={MessagesSquare} title={t("tools.analytics.empty_title")} body={t("tools.analytics.empty_body")} />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {top.map((r, idx) => (
              <li key={r.name + "-" + idx} className="flex h-11 items-center justify-between px-5 text-[13px]">
                <span className="text-ink">{r.name || t("tools.analytics.unnamed_contact")}</span>
                <span className="text-ink-3 tabular-nums">{t("tools.analytics.message_count", { count: r.count })}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
