import { useMemo } from "react";

function Stat({ label, value }) {
  return (
    <div className="border border-border rounded-xl bg-white p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold text-foreground mt-1">{value}</p>
    </div>
  );
}

export default function ConversationsAnalyticsView({ contacts = [], messages = {} }) {
  const stats = useMemo(() => {
    const all = Object.values(messages).flat();
    const sent = all.filter(m => m.from === "me").length;
    const received = all.length - sent;
    const active = Object.values(messages).filter(t => t.length > 0).length;
    const awaiting = Object.values(messages).filter(t => t.slice(-1)[0]?.from === "contact").length;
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
    <div className="flex-1 overflow-auto p-6 space-y-4">
      <h2 className="text-base font-bold text-foreground">Conversation Analytics</h2>

      <div className="grid gap-3 sm:grid-cols-3 max-w-4xl">
        <Stat label="Messages sent" value={stats.sent} />
        <Stat label="Messages received" value={stats.received} />
        <Stat label="Active conversations" value={stats.active} />
        <Stat label="Awaiting your reply" value={stats.awaiting} />
        <Stat label="Messages last 7 days" value={stats.last7} />
        <Stat label="Total contacts" value={stats.contacts} />
      </div>

      <div className="border border-border rounded-xl bg-white p-4 max-w-2xl">
        <p className="text-sm font-semibold text-foreground mb-2">Most active contacts</p>
        {top.length === 0 ? (
          <p className="text-xs text-muted-foreground">No message activity yet.</p>
        ) : (
          <div className="divide-y divide-border/60">
            {top.map((r, idx) => (
              <div key={r.name + '-' + idx} className="flex items-center justify-between py-2 text-sm">
                <span className="text-foreground">{r.name || "Unnamed"}</span>
                <span className="text-xs font-semibold text-muted-foreground">{r.count} messages</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}