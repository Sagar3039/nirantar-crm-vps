import { useMemo } from "react";
import { MessagesSquare } from "lucide-react";
import { Page, PageHeader, StatCard, Section, EmptyState } from "@/components/app/kit";
import { lastVisibleMessage, messageRole } from "@/lib/conversationReadModel";

export default function ConversationsAnalyticsView({ contacts = [], messages = {} }) {
  const stats = useMemo(() => {
    const all = Object.values(messages).flat();
    const sent = all.filter(m => m.from === "me").length;
    // Internal notes (from "team") are neither sent nor received.
    const received = all.filter(m => m.from === "contact").length;
    const active = Object.values(messages).filter(t => t.length > 0).length;
    // Same rule as the inbox "Unanswered" filter: the customer had the last word (notes and answered calls do not count).
    const awaiting = Object.values(messages).filter(t => messageRole(lastVisibleMessage(t)) === "customer").length;
    const last7 = all.filter(m => new Date(m.timestamp).getTime() > Date.now() - 7 * 86400000).length;
    return { sent, received, active, awaiting, last7, contacts: contacts.length };
  }, [messages, contacts]);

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
      <PageHeader as="h2" title="Conversation Analytics" description="Message volume and response load across all your conversations." />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label="Messages Sent" value={stats.sent} />
        <StatCard label="Messages Received" value={stats.received} />
        <StatCard label="Active Conversations" value={stats.active} />
        <StatCard label="Awaiting Your Reply" value={stats.awaiting} />
        <StatCard label="Messages, Last 7 Days" value={stats.last7} />
        <StatCard label="Total Contacts" value={stats.contacts} />
      </div>

      <Section title="Most Active Contacts" description="Contacts with the most messages in either direction." flush>
        {top.length === 0 ? (
          <EmptyState compact icon={MessagesSquare} title="No Message Activity Yet" body="Once you and your contacts exchange messages, the busiest threads show up here." />
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {top.map((r, idx) => (
              <li key={r.name + "-" + idx} className="flex h-11 items-center justify-between px-5 text-[13px]">
                <span className="text-ink">{r.name || "Unnamed Contact"}</span>
                <span className="text-ink-3 tabular-nums">{r.count} messages</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </Page>
  );
}
