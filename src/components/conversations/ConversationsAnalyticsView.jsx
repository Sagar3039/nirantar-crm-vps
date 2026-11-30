import { useEffect, useMemo, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { collection, getCountFromServer, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { accountOnVps, vpsRequest } from "@/lib/vpsRecords";
import { INBOX_MESSAGE_TYPES } from "@/lib/conversationChannels";
import { Page, PageHeader, StatCard, Section, EmptyState } from "@/components/app/kit";
import { lastVisibleMessage, messageRole } from "@/lib/conversationReadModel";

const SENT_OR_RECEIVED = INBOX_MESSAGE_TYPES.filter((t) => t !== "note");

/** Message totals counted by the server (nothing is downloaded), for sub-accounts whose messages are not all loaded. */
function useServerCounts(accountId, enabled) {
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    setCounts(null);
    if (!accountId || !enabled) return undefined;
    let alive = true;
    if (accountOnVps(accountId)) {
      // the VPS counts them (server/src/records/conversationStats.js)
      vpsRequest("GET", `/v1/accounts/${encodeURIComponent(accountId)}/conversations/stats`)
        .then((r) => { if (alive) setCounts({ sent: r.sent, received: r.received, last7: r.last7 }); })
        .catch((err) => { console.warn("Conversation counts:", err?.code || err?.message); if (alive) setCounts({ sent: null, received: null, last7: null }); });
      return () => { alive = false; };
    }
    const count = (types, ...conds) => getCountFromServer(query(collection(db, "Activity"), where("sub_account_id", "==", accountId), where("type", "in", types), ...conds))
      .then((snap) => Number(snap.data().count) || 0)
      .catch((err) => { console.warn("Conversation counts:", err?.code || err?.message); return null; });
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
    Promise.all([
      count(SENT_OR_RECEIVED),
      count(SENT_OR_RECEIVED, where("direction", "==", "inbound")),
      count(INBOX_MESSAGE_TYPES, where("created_date", ">=", weekAgo), orderBy("created_date", "desc")),
    ]).then(([all, received, last7]) => {
      if (alive) setCounts({ sent: all === null || received === null ? null : all - received, received, last7 });
    });
    return () => { alive = false; };
  }, [accountId, enabled]);
  return counts;
}

/** `partial`: `messages` are only the newest ones - totals come from the server, the rest says what it covers. */
export default function ConversationsAnalyticsView({ accountId, contacts = [], totalContacts = null, messages = {}, partial = false }) {
  const counts = useServerCounts(accountId, partial);
  const stats = useMemo(() => {
    const all = Object.values(messages).flat();
    const sent = all.filter(m => m.from === "me").length;
    // Internal notes (from "team") are neither sent nor received.
    const received = all.filter(m => m.from === "contact").length;
    const active = Object.values(messages).filter(t => t.length > 0).length;
    // Same rule as the inbox "Unanswered" filter: the customer had the last word (notes and answered calls do not count).
    const awaiting = Object.values(messages).filter(t => messageRole(lastVisibleMessage(t)) === "customer").length;
    const last7 = all.filter(m => new Date(m.timestamp).getTime() > Date.now() - 7 * 86400000).length;
    return { sent, received, active, awaiting, last7, loaded: all.length };
  }, [messages]);
  const total = (key) => (!partial ? stats[key] : counts ? counts[key] ?? "—" : "…");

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

      {partial && (
        <p className="text-[12.5px] text-ink-3">
          Active conversations, awaiting your reply and most active contacts cover the newest {stats.loaded.toLocaleString()} messages.
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatCard label="Messages Sent" value={total("sent")} />
        <StatCard label="Messages Received" value={total("received")} />
        <StatCard label="Active Conversations" value={stats.active} />
        <StatCard label="Awaiting Your Reply" value={stats.awaiting} />
        <StatCard label="Messages, Last 7 Days" value={total("last7")} />
        <StatCard label="Total Contacts" value={totalContacts ?? contacts.length} />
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
