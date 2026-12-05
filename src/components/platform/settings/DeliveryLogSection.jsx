import { useCallback, useEffect, useMemo, useState } from "react";
import { Inbox } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { LoadError, LoadingRows } from "./parts";
import { CHANNEL_LABELS, CHANNEL_ORDER, STATUS_LABELS, STATUS_TONES } from "@/lib/platformEventsModel";
import { deliveryLog } from "@/lib/platformEventsApi";

const fmt = (iso) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const SOURCES = { rule: "System workflow", broadcast: "Broadcast", test: "Test" };

/**
 * Platform Settings > Delivery Log: every message the platform sent on its own (System workflows, broadcasts, tests),
 * one row per person and channel: queued, sent, failed (with the reason), skipped (preferences / unsubscribed) or read.
 */
export default function DeliveryLogSection({ api = null }) {
  const io = useMemo(() => api || { deliveryLog }, [api]);
  const [filters, setFilters] = useState({ status: "", channel: "", source: "", q: "" });
  const [rows, setRows] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (more = null) => {
    setLoading(true);
    setError("");
    try {
      const r = await io.deliveryLog({ ...filters, cursor: more || undefined, limit: 50 });
      setRows((cur) => (more ? [...(cur || []), ...r.messages] : r.messages));
      setCursor(r.nextCursor || null);
    } catch (err) {
      setError(err?.message || "Could not load the delivery log.");
    } finally {
      setLoading(false);
    }
  }, [io, filters]);
  useEffect(() => {
    const t = setTimeout(() => load(), filters.q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, filters.q]);

  const set = (k) => (e) => setFilters((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Section title="Delivery Log" description="Who got which platform message, on which channel, and what happened to it." flush>
      <Toolbar className="px-5 pb-3">
        <SearchInput value={filters.q} onChange={(v) => setFilters((f) => ({ ...f, q: v }))} placeholder="Search email, name or title" aria-label="Search the delivery log" className="w-64" />
        <NativeSelect aria-label="Status" size="sm" value={filters.status} onChange={set("status")} className="w-36">
          <option value="">Any status</option>
          {Object.entries(STATUS_LABELS).map(([id, l]) => <option key={id} value={id}>{l}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Channel" size="sm" value={filters.channel} onChange={set("channel")} className="w-48">
          <option value="">Any channel</option>
          {CHANNEL_ORDER.map((c) => <option key={c} value={c}>{CHANNEL_LABELS[c]}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Source" size="sm" value={filters.source} onChange={set("source")} className="w-44">
          <option value="">Any source</option>
          {Object.entries(SOURCES).map(([id, l]) => <option key={id} value={id}>{l}</option>)}
        </NativeSelect>
      </Toolbar>
      {error ? <LoadError message={error} onRetry={() => load()} /> : !rows ? <LoadingRows /> : rows.length === 0 ? (
        <EmptyState icon={Inbox} title="Nothing here yet" body="Messages from System workflows and broadcasts show here as they are queued and sent." compact />
      ) : (
        <div className="overflow-x-auto border-t border-line">
          <table className="w-full text-[12.5px]" aria-label="Delivery log">
            <thead>
              <tr className="text-left text-ink-3">
                <th className="px-5 py-2 font-medium">When</th><th className="px-2 py-2 font-medium">To</th><th className="px-2 py-2 font-medium">Channel</th>
                <th className="px-2 py-2 font-medium">Message</th><th className="px-2 py-2 font-medium">From</th><th className="px-5 py-2 font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} className="border-t border-line align-top text-ink-2">
                  <td className="whitespace-nowrap px-5 py-2">{fmt(m.sent_at || m.send_at || m.created_at)}</td>
                  <td className="px-2 py-2"><span className="text-ink">{m.user_name || m.email || m.user_id}</span>{m.user_name && m.email ? <span className="block text-ink-3">{m.email}</span> : null}</td>
                  <td className="whitespace-nowrap px-2 py-2">{CHANNEL_LABELS[m.channel] || m.channel}</td>
                  <td className="max-w-[320px] px-2 py-2"><span className="line-clamp-2">{m.title}</span></td>
                  <td className="px-2 py-2">{m.rule_name || m.broadcast_title || SOURCES[m.source]}</td>
                  <td className="px-5 py-2">
                    <StatusPill tone={STATUS_TONES[m.status] || "neutral"}>{STATUS_LABELS[m.status] || m.status}</StatusPill>
                    {m.error && (m.status === "failed" || m.status === "skipped") ? <span className="mt-1 block max-w-[260px] text-[11.5px] text-ink-3">{m.error}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {cursor && (
            <div className="border-t border-line px-5 py-3">
              <Button type="button" variant="outline" size="sm" disabled={loading} onClick={() => load(cursor)}>Load More</Button>
            </div>
          )}
        </div>
      )}
    </Section>
  );
}
