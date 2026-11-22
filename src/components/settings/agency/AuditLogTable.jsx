import { useCallback, useEffect, useState } from "react";
import { ScrollText, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Section, EmptyState, StatusPill, Toolbar, SearchInput, NativeSelect } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { listAuditLogs } from "@/lib/agencyApi";

export const AUDIT_CATEGORIES = [
  { value: "", label: "All categories" },
  { value: "team", label: "Team" },
  { value: "security", label: "Security" },
  { value: "auth", label: "Sign-in" },
  { value: "billing", label: "Billing" },
  { value: "snapshot", label: "Snapshots" },
  { value: "subaccount", label: "Sub-accounts" },
  { value: "settings", label: "Settings" },
  { value: "bulk", label: "Bulk actions" },
  { value: "other", label: "Other" },
];

const TONE = { team: "neutral", security: "amber", auth: "neutral", billing: "blue", snapshot: "blue", subaccount: "green", settings: "neutral", other: "neutral" };
const PAGE_SIZE = 25;

function fmtWhen(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Real audit trail (AuditLog docs written by Cloud Functions) with category filter, search and
 * cursor pagination. scope: "agency" (needs agencyId) or "sub_account" (needs accountId).
 */
export default function AuditLogTable({ scope = "agency", agencyId, accountId, title = "Events" }) {
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [cursors, setCursors] = useState([null]); // cursor for each page already visited
  const [pageIndex, setPageIndex] = useState(0);
  const [data, setData] = useState({ items: [], nextCursor: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const ready = scope === "agency" ? Boolean(agencyId) : Boolean(accountId);

  const load = useCallback(async (cursor) => {
    if (!ready) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const res = await listAuditLogs({
        scope,
        agencyId: scope === "agency" ? agencyId : undefined,
        accountId: scope === "sub_account" ? accountId : undefined,
        category: category || undefined,
        search: appliedSearch || undefined,
        pageSize: PAGE_SIZE,
        cursor: cursor || undefined,
      });
      setData({ items: Array.isArray(res?.items) ? res.items : [], nextCursor: res?.nextCursor || null });
    } catch (err) {
      setError(err.message || "Could not load the audit log.");
      setData({ items: [], nextCursor: null });
    } finally {
      setLoading(false);
    }
  }, [ready, scope, agencyId, accountId, category, appliedSearch]);

  // Filters changed: back to page 1.
  useEffect(() => {
    setCursors([null]);
    setPageIndex(0);
    load(null);
  }, [load]);

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => setAppliedSearch(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const goNext = () => {
    if (!data.nextCursor) return;
    const next = [...cursors.slice(0, pageIndex + 1), data.nextCursor];
    setCursors(next);
    setPageIndex(pageIndex + 1);
    load(data.nextCursor);
  };
  const goPrev = () => {
    if (pageIndex === 0) return;
    const idx = pageIndex - 1;
    setPageIndex(idx);
    load(cursors[idx]);
  };

  return (
    <Section flush title={title}>
      <Toolbar className="border-t border-b border-line px-5 py-3">
        <SearchInput value={search} onChange={setSearch} placeholder="Search events or people" size="sm" className="min-w-[200px] flex-1" />
        <label htmlFor={`audit-cat-${scope}`} className="sr-only">Category</label>
        <NativeSelect id={`audit-cat-${scope}`} size="sm" className="w-[170px]" value={category} onChange={(e) => setCategory(e.target.value)}>
          {AUDIT_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </NativeSelect>
        <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Refresh" onClick={() => load(cursors[pageIndex])}>
          <RefreshCw aria-hidden="true" className={loading ? "animate-spin" : undefined} />
        </Button>
      </Toolbar>

      {error ? (
        <EmptyState compact icon={ScrollText} title="Could not load the audit log" body={error} action={<Button size="sm" variant="outline" onClick={() => load(cursors[pageIndex])}>Try Again</Button>} />
      ) : loading ? (
        <div>
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex h-11 items-center gap-3 border-b border-line px-5 last:border-0">
              <div className="h-3 w-56 animate-pulse rounded bg-surface-3" />
              <div className="ml-auto h-3 w-24 animate-pulse rounded bg-surface-3" />
            </div>
          ))}
          <span className="sr-only">Loading audit log…</span>
        </div>
      ) : data.items.length === 0 ? (
        <EmptyState
          compact
          icon={ScrollText}
          title={category || appliedSearch ? "No events match these filters" : "No events recorded yet"}
          body={category || appliedSearch ? "Clear the search or pick another category." : "Team changes, invites, API keys, billing actions, snapshot deploys and settings saves are recorded here as they happen."}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Event</th>
                <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Category</th>
                <th scope="col" className="hidden px-3 py-2.5 text-[12px] font-medium text-ink-3 sm:table-cell">By</th>
                <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3">When</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((log) => (
                <tr key={log.id} className="border-b border-line last:border-0 hover:bg-surface-2">
                  <td className="px-5 py-2.5 align-top">
                    <p className="text-[13px] text-ink">{log.summary || log.action}</p>
                    <p className="mt-0.5 font-mono text-[11.5px] text-ink-4">{log.action}{log.target_id ? ` · ${log.target_type || "target"} ${log.target_id}` : ""}</p>
                  </td>
                  <td className="px-3 py-2.5 align-top">
                    <StatusPill tone={TONE[log.category] || "neutral"} dot={false} className="capitalize">{log.category || "other"}</StatusPill>
                  </td>
                  <td className="hidden px-3 py-2.5 align-top text-[12.5px] text-ink-3 sm:table-cell">{log.actor_email || (log.actor_uid ? <span title={log.actor_uid}>Team member</span> : "System")}</td>
                  <td className="whitespace-nowrap px-5 py-2.5 text-right align-top text-[12.5px] tabular-nums text-ink-3">{fmtWhen(log.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[12.5px] text-ink-3">
        <span className="tabular-nums">Page {pageIndex + 1}</span>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Previous page" disabled={loading || pageIndex === 0} onClick={goPrev}>
            <ChevronLeft aria-hidden="true" />
          </Button>
          <Button variant="outline" size="icon" className="h-8 w-8" aria-label="Next page" disabled={loading || !data.nextCursor} onClick={goNext}>
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
      </div>
    </Section>
  );
}
