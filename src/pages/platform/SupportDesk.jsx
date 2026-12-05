import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Headset, Inbox, Loader2, RotateCcw, Siren } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, NativeSelect, Page, PageHeader, PageTabs, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { appendPage } from "@/lib/suggestionModel";
import { desk } from "@/lib/supportApi";
import {
  CLOSE_REASONS, MODULES, MODULE_LABELS, SEVERITIES, STATES, STATE_LABELS, TIERS, TIER_LABELS, VIEWS, severityTone, slaCountdown, stateMeta,
} from "@/lib/supportDeskModel";
import { SkeletonRows, When } from "@/components/support/parts";
import CasePanel from "@/components/support/desk/CasePanel";
import DeskReports from "@/components/support/desk/DeskReports";
import DeskSettings from "@/components/support/desk/DeskSettings";
import KnowledgeBase from "@/components/support/desk/KnowledgeBase";

const EMPTY = { search: "", severity: "", tier: "", module: "", assignee: "" };
const CLOSE_LABELS = { merged: "Merged", duplicate: "Duplicate", spam: "Spam", no_response: "No response", confirmed: "Customer confirmed", auto: "Auto" };
const payloadOf = (view, f, cursor = null) => ({ view, ...Object.fromEntries(Object.entries(f).filter(([, v]) => v)), ...(cursor ? { cursor } : {}) });

/** The SLA column: the next clock of the case, counting down (refreshed every 30 s). */
function SlaCell({ sla, now }) {
  const c = slaCountdown(sla, now);
  if (!c) return <span className="text-ink-4">None</span>;
  return (
    <div>
      <StatusPill tone={c.tone} dot={false}>{c.text}</StatusPill>
      <p className="mt-0.5 text-[11px] text-ink-4">{c.label}</p>
    </div>
  );
}

function BulkBar({ ids, people, onDone, onClear }) {
  const [busy, setBusy] = useState(false);
  const run = async (op, value) => {
    if (!value && op !== "assign") return;
    setBusy(true);
    try {
      const r = await desk.bulk(ids, op, value || null);
      if (r.failed.length) toast.warning(`${r.done} changed, ${r.failed.length} not: ${r.failed[0].message}`);
      else toast.success(`${r.done} ${r.done === 1 ? "case" : "cases"} changed.`);
      onDone();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="region" aria-label="Bulk actions" className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-5 py-2 text-[12.5px]">
      <span className="font-medium text-ink">{ids.length} selected</span>
      <NativeSelect size="sm" aria-label="Assign selected" className="w-[160px]" value="" disabled={busy} onChange={(e) => run("assign", e.target.value === "none" ? "" : e.target.value)}>
        <option value="" disabled>Assign to…</option>
        <option value="none">Nobody</option>
        {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
      </NativeSelect>
      <NativeSelect size="sm" aria-label="Move selected" className="w-[170px]" value="" disabled={busy} onChange={(e) => run("status", e.target.value)}>
        <option value="" disabled>Move to…</option>
        {STATES.filter((s) => !["closed", "reopened", "new"].includes(s)).map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}
      </NativeSelect>
      <NativeSelect size="sm" aria-label="Set severity of selected" className="w-[130px]" value="" disabled={busy} onChange={(e) => run("severity", e.target.value)}>
        <option value="" disabled>Severity…</option>
        {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
      </NativeSelect>
      <NativeSelect size="sm" aria-label="Close selected" className="w-[170px]" value="" disabled={busy} onChange={(e) => run("close", e.target.value)}>
        <option value="" disabled>Close as…</option>
        {CLOSE_REASONS.filter((r) => !["merged", "auto"].includes(r)).map((r) => <option key={r} value={r}>{CLOSE_LABELS[r]}</option>)}
      </NativeSelect>
      {busy && <Loader2 aria-hidden="true" className="size-4 animate-spin" />}
      <Button size="sm" variant="ghost" onClick={onClear}>Clear</Button>
    </div>
  );
}

function Queue({ people, macros }) {
  const [params, setParams] = useSearchParams();
  const openId = params.get("case") || null;
  const [view, setView] = useState("open");
  const [filters, setFilters] = useState(EMPTY);
  const [typed, setTyped] = useState("");
  const [state, setState] = useState({ items: [], cursor: null, loading: true, error: null });
  const [counts, setCounts] = useState(null);
  const [selected, setSelected] = useState([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const requestNo = useRef(0);

  const loadCounts = useCallback(() => { desk.counts().then(setCounts, () => {}); }, []);
  const load = useCallback(async () => {
    const n = ++requestNo.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const res = await desk.queue(payloadOf(view, filters));
      if (n === requestNo.current) { setState({ items: res.items || [], cursor: res.nextCursor ?? null, loading: false, error: null }); setSelected([]); }
    } catch (err) {
      if (n === requestNo.current) setState({ items: [], cursor: null, loading: false, error: err });
    }
  }, [view, filters]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { loadCounts(); }, [loadCounts]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const t = setTimeout(() => setFilters((f) => (f.search === typed.trim() ? f : { ...f, search: typed.trim() })), 350);
    return () => clearTimeout(t);
  }, [typed]);

  const set = (patch) => setFilters((f) => ({ ...f, ...patch }));
  const open = (id) => setParams((p) => { const next = new URLSearchParams(p); if (id) next.set("case", id); else next.delete("case"); return next; }, { replace: !id });
  const loadMore = async () => {
    const n = requestNo.current;
    setLoadingMore(true);
    try {
      const res = await desk.queue(payloadOf(view, filters, state.cursor));
      if (n === requestNo.current) setState((s) => ({ ...s, items: appendPage(s.items, res.items || []), cursor: res.nextCursor ?? null }));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setLoadingMore(false);
    }
  };
  const refresh = () => { load(); loadCounts(); };
  const setPresence = async (presence) => {
    try { await desk.presence(presence); setCounts((c) => ({ ...c, presence })); toast.success(`You are ${presence}.`); } catch (err) { toast.error(err.message); }
  };

  const toggle = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const allOn = state.items.length > 0 && selected.length === state.items.length;
  const filtered = Boolean(filters.search || filters.severity || filters.tier || filters.module || filters.assignee);
  const tabs = VIEWS.map((v) => ({ key: v.key, label: v.label, count: counts?.[v.key] }));

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PageTabs items={tabs} value={view} onChange={setView} />
        <NativeSelect size="sm" aria-label="My presence" className="w-[150px]" value={counts?.presence || ""} onChange={(e) => setPresence(e.target.value)}>
          {!counts?.presence && <option value="">Not on the team</option>}
          <option value="online">Online</option>
          <option value="away">Away</option>
          <option value="offline">Offline</option>
        </NativeSelect>
      </div>
      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3 sm:px-5">
          <SearchInput value={typed} onChange={setTyped} placeholder="Search #case, subject or requester…" className="w-full sm:w-72" maxLength={120} />
          <NativeSelect size="sm" aria-label="Severity" className="w-[130px]" value={filters.severity} onChange={(e) => set({ severity: e.target.value })}>
            <option value="">Any severity</option>
            {SEVERITIES.map((s) => <option key={s} value={s}>{s}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label="Plan" className="w-[130px]" value={filters.tier} onChange={(e) => set({ tier: e.target.value })}>
            <option value="">Any plan</option>
            {TIERS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label="Product module" className="w-[170px]" value={filters.module} onChange={(e) => set({ module: e.target.value })}>
            <option value="">Any module</option>
            {MODULES.map((m) => <option key={m} value={m}>{MODULE_LABELS[m]}</option>)}
          </NativeSelect>
          <NativeSelect size="sm" aria-label="Assignee" className="w-[160px]" value={filters.assignee} onChange={(e) => set({ assignee: e.target.value })}>
            <option value="">Anyone</option>
            <option value="none">Nobody yet</option>
            {people.map((p) => <option key={p.uid} value={p.uid}>{p.name}</option>)}
          </NativeSelect>
          <Button size="sm" variant="ghost" onClick={refresh} aria-label="Refresh"><RotateCcw aria-hidden="true" /></Button>
        </Toolbar>
        {selected.length > 0 && <BulkBar ids={selected} people={people} onDone={refresh} onClear={() => setSelected([])} />}
        <div aria-busy={state.loading}>
          {state.loading && state.items.length === 0 ? (
            <SkeletonRows count={4} label="Loading cases…" />
          ) : state.error ? (
            <EmptyState icon={Inbox} title="Could not load cases" body={state.error.message} action={<Button size="sm" variant="outline" onClick={load}><RotateCcw aria-hidden="true" /> Try Again</Button>} />
          ) : state.items.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title={filtered ? "No cases match" : "No cases here"}
              body={filtered ? "Change or clear the filters." : "Cases customers open show up here."}
              action={filtered ? <Button size="sm" variant="outline" onClick={() => { setTyped(""); setFilters(EMPTY); }}>Clear Filters</Button> : null}
            />
          ) : (
            <div className={cn("overflow-x-auto transition-opacity", state.loading && "opacity-60")}>
              <table className="w-full min-w-[1000px] border-collapse text-left text-[13px]">
                <caption className="sr-only">Support cases</caption>
                <thead>
                  <tr className="border-b border-line text-[12px] text-ink-3">
                    <th scope="col" className="w-10 px-5 py-2.5"><input type="checkbox" aria-label="Select all cases" checked={allOn} onChange={() => setSelected(allOn ? [] : state.items.map((i) => i.id))} /></th>
                    <th scope="col" className="px-2 py-2.5 font-medium">Case</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Customer</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Severity</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">SLA</th>
                    <th scope="col" className="px-3 py-2.5 font-medium">Assignee</th>
                    <th scope="col" className="px-5 py-2.5 font-medium">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {state.items.map((i) => {
                    const st = stateMeta(i.status);
                    return (
                      <tr key={i.id} className={cn("hover:bg-surface-2", selected.includes(i.id) && "bg-surface-2")}>
                        <td className="px-5"><input type="checkbox" aria-label={`Select case #${i.number}`} checked={selected.includes(i.id)} onChange={() => toggle(i.id)} /></td>
                        <td className="max-w-[320px] px-2 py-2.5">
                          <button type="button" onClick={() => open(i.id)} className="flex max-w-full items-center gap-1.5 text-left font-medium text-ink hover:text-blue-300">
                            {i.war_room && <Siren aria-label="War room" className="size-3.5 shrink-0 text-red-400" />}
                            <span className="truncate">#{i.number} {i.subject}</span>
                          </button>
                          <p className="truncate text-[12px] text-ink-3">{MODULE_LABELS[i.product_module] || i.product_module} · {i.level}{i.migrated ? " · from the old inbox" : ""}</p>
                        </td>
                        <td className="max-w-[220px] px-3">
                          <p className="truncate text-ink-2">{i.requester_name || i.requester_email || "No name"}</p>
                          <p className="truncate text-[12px] text-ink-3">{[i.sub_account_name, i.agency_name].filter(Boolean).join(" · ") || i.requester_email}</p>
                        </td>
                        <td className="px-3">
                          <StatusPill tone={severityTone(i.severity)} dot={false}>{i.severity}</StatusPill>
                          <span className="ml-1 text-[11.5px] text-ink-3">{TIER_LABELS[i.tier]}</span>
                        </td>
                        <td className="px-3"><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                        <td className="px-3"><SlaCell sla={i.sla} now={now} /></td>
                        <td className="max-w-[140px] truncate px-3 text-ink-2">{i.assignee_name || <span className="text-ink-4">Nobody</span>}</td>
                        <td className="whitespace-nowrap px-5 text-ink-3"><When at={i.updated_at} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {state.cursor !== null && !state.error && (
          <div className="border-t border-line px-5 py-3 text-center">
            <Button size="sm" variant="outline" onClick={loadMore} disabled={loadingMore || state.loading}>{loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} Load More</Button>
          </div>
        )}
      </Section>
      <CasePanel caseId={openId} people={people} macros={macros} onClose={() => open(null)} onSaved={refresh} />
    </>
  );
}

/**
 * The support desk console (platform admins; the server checks every call): queue views with counts, filters, SLA
 * countdowns, bulk actions, the case panel (?case=), reports and settings.
 */
export default function SupportDesk() {
  const [params] = useSearchParams();
  const articleParam = params.get("article");
  const [tab, setTab] = useState(() => (articleParam ? "kb" : "queue"));
  // ?article= (an editor link, "Create Article" on a case) opens the Knowledge Base tab.
  useEffect(() => { if (articleParam) setTab("kb"); }, [articleParam]);
  const [people, setPeople] = useState([]);
  const [macros, setMacros] = useState([]);
  useEffect(() => {
    desk.agents().then((r) => setPeople(r.people || []), () => {});
    desk.macros().then((r) => setMacros(r.items || []), () => {});
  }, [tab]);
  return (
    <Page>
      <PageHeader
        title="Support Desk"
        description="Cases from the in-app widget, the assistant, e-mail and the web form, with SLA clocks, routing and escalation, and the help center's articles."
        actions={<Button asChild size="sm" variant="outline"><Link to="/platform/support"><Headset aria-hidden="true" /> Old Inbox</Link></Button>}
      >
        <PageTabs items={[{ key: "queue", label: "Queue" }, { key: "kb", label: "Knowledge Base" }, { key: "reports", label: "Reports" }, { key: "settings", label: "Settings" }]} value={tab} onChange={setTab} />
      </PageHeader>
      {tab === "queue" && <Queue people={people} macros={macros} />}
      {tab === "kb" && <KnowledgeBase />}
      {tab === "reports" && <DeskReports />}
      {tab === "settings" && <DeskSettings />}
    </Page>
  );
}
