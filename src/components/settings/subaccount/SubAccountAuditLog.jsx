import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ScrollText, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, EmptyState, StatusPill, Toolbar, SearchInput, NativeSelect } from "@/components/app/kit";
import { bulkActionUrl } from "@/lib/bulkActionModel";
import { listSubAccountAuditLogs, errorText, isPermissionDenied } from "./api";

const CATEGORIES = [
  { value: "", label: "All Events" },
  { value: "team", label: "Team" },
  { value: "security", label: "Security" },
  { value: "settings", label: "Settings" },
  { value: "billing", label: "Billing" },
  { value: "snapshot", label: "Snapshots" },
  { value: "subaccount", label: "Sub-Account" },
  { value: "bulk", label: "Bulk Actions" },
  { value: "auth", label: "Sign-In" },
];
const TONE = { team: "neutral", security: "amber", settings: "blue", billing: "blue", snapshot: "neutral", subaccount: "green", bulk: "blue", auth: "neutral" };

/**
 * Security-relevant events for one sub-account (AuditLog docs written by Cloud Functions).
 * Cursor pagination: "Load More" appends the next page.
 * Only account admins may read the log (listAuditLogs + the AuditLog rule); Settings normally locks the tab for
 * everyone else, and if a non-admin still gets here the refusal is shown as a plain note, not an error.
 */
export default function SubAccountAuditLog({ accountId }) {
  // ?audit_search=<id> (Bulk Actions > "View in Audit Log") opens the log filtered to that bulk action's entries.
  const initialSearch = () => new URLSearchParams(window.location.search).get("audit_search") || "";
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState(initialSearch);
  const [query, setQuery] = useState(initialSearch);
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState(null);
  const [denied, setDenied] = useState(false);

  // Debounce the search box so typing does not fire one request per key.
  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 350);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDenied(false);
    try {
      const res = await listSubAccountAuditLogs({ accountId, category, search: query });
      setItems(res?.items || []);
      setCursor(res?.nextCursor || null);
    } catch (err) {
      setItems([]);
      setCursor(null);
      if (isPermissionDenied(err)) setDenied(true);
      else setError(errorText(err, "Could not load audit logs."));
    } finally {
      setLoading(false);
    }
  }, [accountId, category, query]);

  useEffect(() => { load(); }, [load]);

  const loadMore = async () => {
    if (!cursor) return;
    setLoadingMore(true);
    try {
      const res = await listSubAccountAuditLogs({ accountId, category, search: query, cursor });
      setItems((prev) => [...prev, ...(res?.items || [])]);
      setCursor(res?.nextCursor || null);
    } catch (err) {
      if (isPermissionDenied(err)) setDenied(true);
      else setError(errorText(err, "Could not load more events."));
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <Section flush title="Security Events" description="Team, role, settings and API changes, and every bulk action (start and result), recorded by the server. These cannot be edited.">
      {!denied && <Toolbar className="border-b border-line px-5 py-3">
        <SearchInput size="sm" value={search} onChange={setSearch} placeholder="Search by event or person" className="w-full sm:w-64" />
        <label className="flex items-center gap-2 text-[12.5px] text-ink-3">
          <span className="sr-only">Event type</span>
          <NativeSelect size="sm" className="w-40" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </NativeSelect>
        </label>
      </Toolbar>}
      {loading ? (
        <p className="px-5 py-6 text-[13px] text-ink-3">Loading…</p>
      ) : denied ? (
        <EmptyState
          icon={Lock}
          title="Only account admins can see security events"
          body="Ask an admin of this account if you need something looked up."
        />
      ) : error ? (
        <div className="flex items-center justify-between gap-4 px-5 py-5">
          <p role="alert" className="text-[13px] text-red-300">{error}</p>
          <Button variant="outline" size="sm" onClick={load}>Try Again</Button>
        </div>
      ) : items.length === 0 ? (
        <EmptyState icon={ScrollText} title="No security events yet" body={query ? "Nothing matches this search. Clear it to see every event." : "Staff changes, role changes, settings saves and bulk actions in this sub-account will be listed here."} />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Event</th>
                  <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Type</th>
                  <th scope="col" className="hidden px-3 py-2.5 text-[12px] font-medium text-ink-3 sm:table-cell">By</th>
                  <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3">When</th>
                </tr>
              </thead>
              <tbody>
                {items.map((log) => (
                  <tr key={log.id} className="border-b border-line last:border-0 hover:bg-surface-2">
                    <td className="px-5 py-2.5">
                      <p className="text-[13px] text-ink">{log.summary || log.action}</p>
                      {log.summary && <p className="font-mono text-[11.5px] text-ink-4">{log.action}</p>}
                      {log.target_type === "bulk_action" && log.target_id && (
                        <Link
                          to={bulkActionUrl(accountId, { id: log.target_id, module: log.metadata?.module || (String(log.metadata?.type || "").startsWith("opportunities_") && log.metadata?.type !== "opportunities_create" ? "opportunities" : "contacts") })}
                          className="text-[12px] font-medium text-blue-400 hover:text-blue-300 hover:underline"
                        >
                          View bulk action
                        </Link>
                      )}
                    </td>
                    <td className="px-3"><StatusPill tone={TONE[log.category] || "neutral"} dot={false} className="capitalize">{log.category || "other"}</StatusPill></td>
                    <td className="hidden px-3 text-[12.5px] text-ink-3 sm:table-cell">{log.actor_email || (log.actor_uid ? "Team member" : "System")}</td>
                    <td className="whitespace-nowrap px-5 text-right text-[12.5px] tabular-nums text-ink-3">
                      {log.created_at ? new Date(log.created_at).toLocaleString() : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cursor && (
            <div className="flex justify-center border-t border-line px-5 py-3">
              <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />}
                {loadingMore ? "Loading…" : "Load More"}
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
