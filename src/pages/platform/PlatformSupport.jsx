import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Download, Inbox, LifeBuoy, Loader2, RotateCcw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { toCsv } from "@/lib/csv";
import { downloadCsvFile } from "@/utils/csvHelper";
import { appendPage, labelOf } from "@/lib/suggestionModel";
import { STATUSES, TOPICS, statusMeta, supportCsvRows, topicLabel } from "@/lib/supportModel";
import { team } from "@/lib/supportApi";
import { RequestStatus, SkeletonRows, UnreadDot, When } from "@/components/support/parts";
import TeamSupportDrawer from "@/components/support/team/TeamSupportDrawer";

const EMPTY = { search: "", status: "open", topic: "", assignee: "" };
const PRIORITY_TONE = { urgent: "red", high: "amber", medium: "neutral", low: "neutral" };

const payloadOf = (f, cursor = null) => ({ ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...(cursor ? { cursor } : {}) });

/**
 * The platform admins' support inbox (the server checks every call): status tabs with counts, search by subject and
 * requester, filters, CSV export. Opening a row shows the conversation. The opened request is in the address bar (?r=).
 */
export default function PlatformSupport() {
  const [params, setParams] = useSearchParams();
  const openId = params.get("r") || null;
  const [filters, setFilters] = useState(EMPTY);
  const [typed, setTyped] = useState("");
  const [state, setState] = useState({ items: [], cursor: null, loading: true, error: null });
  const [loadingMore, setLoadingMore] = useState(false);
  const [counts, setCounts] = useState(null);
  const [people, setPeople] = useState([]);
  const [exporting, setExporting] = useState(false);
  const requestNo = useRef(0);

  const loadCounts = useCallback(() => { team.counts().then(setCounts, () => {}); }, []);
  const load = useCallback(async () => {
    const n = ++requestNo.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await team.list(payloadOf(filters));
      if (n === requestNo.current) setState({ items: res.items || [], cursor: res.nextCursor || null, loading: false, error: null });
    } catch (err) {
      if (n === requestNo.current) setState({ items: [], cursor: null, loading: false, error: err });
    }
  }, [filters]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    loadCounts();
    team.people().then((r) => setPeople(r.people || []), () => {});
  }, [loadCounts]);
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.search === typed.trim() ? f : { ...f, search: typed.trim() })), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const open = (id) => setParams((p) => { const next = new URLSearchParams(p); if (id) next.set("r", id); else next.delete("r"); return next; }, { replace: !id });

  const loadMore = async () => {
    const n = requestNo.current;
    setLoadingMore(true);
    try {
      const res = await team.list(payloadOf(filters, state.cursor));
      if (n === requestNo.current) setState((s) => ({ ...s, items: appendPage(s.items, res.items || []), cursor: res.nextCursor || null }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };

  /** A changed row stays where it is until the next load; one that moved to another tab leaves this one. */
  const rowSaved = useCallback((row) => {
    setState((s) => ({
      ...s,
      items: row.status && filters.status && row.status !== filters.status ? s.items.filter((i) => i.id !== row.id) : s.items.map((i) => (i.id === row.id ? { ...i, ...row } : i)),
    }));
    if (row.status) loadCounts();
  }, [filters.status, loadCounts]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const res = await team.exportRows(payloadOf(filters));
      downloadCsvFile(`﻿${toCsv(supportCsvRows(res.items))}`, `support-requests-${new Date().toISOString().slice(0, 10)}.csv`);
      toast.success(`${res.items.length} ${res.items.length === 1 ? "request" : "requests"} exported.${res.truncated ? " Only the newest ones: narrow the filters to get the rest." : ""}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setExporting(false);
    }
  };

  const tabs = [...STATUSES.map((s) => ({ key: s, label: statusMeta(s).label, count: counts?.statuses[s] })), { key: "", label: "All", count: counts?.all }];
  const filtered = Boolean(filters.search || filters.topic || filters.assignee);

  return (
    <Page>
      <PageHeader
        title="Support"
        description="Requests people send from Customer Support. Each one is private to its sender and the platform admins."
        actions={(
          <>
            <Button asChild size="sm"><Link to="/platform/support-desk"><Inbox aria-hidden="true" /> Open Support Desk</Link></Button>
            <Button asChild size="sm" variant="outline"><Link to="/platform/settings?section=support"><Settings2 aria-hidden="true" /> Contact Details</Link></Button>
            <Button size="sm" variant="outline" onClick={exportCsv} disabled={exporting}>{exporting ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Download aria-hidden="true" />} Export CSV</Button>
          </>
        )}
      >
        <PageTabs items={tabs} value={filters.status} onChange={(status) => set({ status })} />
      </PageHeader>

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3 sm:px-5">
          <SearchInput value={typed} onChange={setTyped} placeholder="Search subject or requester…" className="w-full sm:w-72" maxLength={120} />
          <NativeSelect size="sm" aria-label="Topic" className="w-[190px]" value={filters.topic} onChange={(e) => set({ topic: e.target.value })}>
            <option value="">Any topic</option>
            {TOPICS.map((t) => <option key={t} value={t}>{topicLabel(t)}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label="Assignee" className="w-[170px]" value={filters.assignee} onChange={(e) => set({ assignee: e.target.value })}>
            <option value="">Anyone</option>
            <option value="none">Nobody yet</option>
            {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
          </NativeSelect>
        </Toolbar>

        <div aria-busy={state.loading}>
          {state.loading && state.items.length === 0 ? (
            <SkeletonRows count={4} label="Loading requests…" />
          ) : state.error ? (
            <EmptyState icon={LifeBuoy} title="Could not load requests" body={state.error.message} action={<Button size="sm" variant="outline" onClick={load}><RotateCcw aria-hidden="true" /> Try Again</Button>} />
          ) : state.items.length === 0 ? (
            <EmptyState
              icon={LifeBuoy}
              title={filtered ? "No requests match" : filters.status === "open" ? "No open requests" : "No requests here"}
              body={filtered ? "Change or clear the filters." : "Requests people send show up here."}
              action={filtered ? <Button size="sm" variant="outline" onClick={() => { setTyped(""); setFilters({ ...EMPTY, status: filters.status }); }}>Clear Filters</Button> : null}
            />
          ) : (
            <div className={cn("overflow-x-auto transition-opacity", state.loading && "opacity-60")}>
              <table className="w-full min-w-[900px] border-collapse text-left text-[13px]">
                <caption className="sr-only">Support requests</caption>
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-ink-3">
                    <th scope="col" className="px-5 py-2.5 font-medium">Request</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">From</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Priority</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Assignee</th>
                    <th scope="col" className="px-5 py-2.5 font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {state.items.map((i) => (
                    <tr key={i.id} className="hover:bg-surface-2">
                      <td className="max-w-[320px] px-5 py-2.5">
                        <div className="flex items-center gap-2">
                          {i.unread && <UnreadDot label="New message" />}
                          <button type="button" onClick={() => open(i.id)} className={cn("truncate text-left text-ink hover:text-blue-300", i.unread ? "font-semibold" : "font-medium")}>{i.subject}</button>
                        </div>
                        <p className="truncate text-[12px] text-ink-3">{topicLabel(i.topic)} · {i.ref} · {i.message_count === 1 ? "1 message" : `${i.message_count} messages`}</p>
                      </td>
                      <td className="max-w-[240px] px-3">
                        <p className="truncate text-ink-2">{i.requester.name || i.requester.email || "No name"}</p>
                        <p className="truncate text-[12px] text-ink-3">{[i.sub_account_name, i.agency_name].filter(Boolean).join(" · ") || labelOf(i.requester.role)}</p>
                      </td>
                      <td className="px-3"><RequestStatus status={i.status} /></td>
                      <td className="px-3">{i.priority ? <StatusPill tone={PRIORITY_TONE[i.priority]} dot={false}>{labelOf(i.priority)}</StatusPill> : <span className="text-ink-4">None</span>}</td>
                      <td className="max-w-[140px] truncate px-3 text-ink-2">{i.assignee_name || <span className="text-ink-4">Nobody</span>}</td>
                      <td className="whitespace-nowrap px-5 text-ink-3"><When at={i.updated_at} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {state.cursor && !state.error && (
          <div className="border-t border-line px-5 py-3 text-center">
            <Button size="sm" variant="outline" onClick={loadMore} disabled={loadingMore || state.loading}>{loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} Load More</Button>
          </div>
        )}
      </Section>

      <TeamSupportDrawer requestId={openId} people={people} onClose={() => open(null)} onSaved={rowSaved} />
    </Page>
  );
}
