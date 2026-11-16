import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Activity, ArrowUpRight, Play, Plus, RotateCcw, Share2, Users, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Page, PageHeader, Section, StatCard, StatGrid, EmptyState, Toolbar, SearchInput, NativeSelect, Pagination, FormDialog, Field,
} from "@/components/app/kit";
import { StatusPill, formatDateTime } from "@/components/automation/ui";
import { TRIGGER_CATALOG, isPublished } from "@/components/automation/workflowModel";
import { auth } from "@/lib/firebase";
import { useAuth } from "@/lib/AuthContext";
import { listScoped } from "@/lib/tenantScope";
import { hasUnpublishedChanges, matchesSearch, sortWorkflows, triggerSummary, triggersOf, workflowCounts } from "@/components/automation/list/workflowListModel";
import { NumCell, RowMenu, SortTh, TableSkeleton, thClass } from "@/components/automation/list/ListUi";
import { CopyToAccountsDialog } from "@/components/automation/list/TransferDialogs";

/**
 * Agency view of every workflow in every sub-account the person can see. Workflows are built inside a sub-account;
 * from here they open in that sub-account's builder. Agency owners can copy workflows into other sub-accounts.
 */
export default function Automations() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canCopy = Boolean(user?.isAgencyOwner || user?.isPlatformAdmin);

  const [items, setItems] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [triggerFilter, setTriggerFilter] = useState("");
  const [sort, setSort] = useState({ key: "updated_at", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selected, setSelected] = useState(new Set());
  const [copyItems, setCopyItems] = useState(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [target, setTarget] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [subs, docs] = await Promise.all([listScoped("SubAccount"), listScoped("Automation")]);
      const liveAccounts = subs.filter((s) => !s.deletion_requested_at && s.lifecycle_status !== "deleted");
      const ids = new Set(liveAccounts.map((a) => a.id));
      setAccounts(liveAccounts.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
      setItems(docs.filter((w) => !w.deleted_at && ids.has(w.sub_account_id)));
    } catch (err) {
      setError(err?.message || "Could not load workflows.");
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const accountName = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a.name || "Untitled sub-account"])), [accounts]);
  const nameOf = useCallback((w) => accountName[w.sub_account_id] || "Unknown sub-account", [accountName]);

  const rows = useMemo(() => {
    let list = items;
    if (accountFilter !== "all") list = list.filter((w) => w.sub_account_id === accountFilter);
    if (statusFilter === "published") list = list.filter(isPublished);
    else if (statusFilter === "draft") list = list.filter((w) => !isPublished(w));
    else if (statusFilter === "changes") list = list.filter(hasUnpublishedChanges);
    if (triggerFilter) list = list.filter((w) => triggersOf(w).some((t) => t.type === triggerFilter));
    if (search.trim()) list = list.filter((w) => matchesSearch(w, search, { folderLabel: nameOf(w) }));
    // "folder" sorts by sub-account name here
    return sortWorkflows(list, sort, { folderLabel: nameOf });
  }, [items, accountFilter, statusFilter, triggerFilter, search, sort, nameOf]);

  useEffect(() => { setPage(1); setSelected(new Set()); }, [search, accountFilter, statusFilter, triggerFilter, pageSize]);
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);
  const allOnPage = pageRows.length > 0 && pageRows.every((w) => selected.has(w.id));
  const toggleSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: ["name", "trigger", "folder"].includes(key) ? "asc" : "desc" }));
  const toggleRow = (id) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const totals = useMemo(() => items.reduce((t, w) => {
    const c = workflowCounts(w);
    t.active += c.active; t.enrolled += c.enrolled;
    if (isPublished(w)) t.published += 1;
    return t;
  }, { active: 0, enrolled: 0, published: 0 }), [items]);

  const openCreate = () => { setTarget(accountFilter !== "all" ? accountFilter : accounts[0]?.id || ""); setCreateOpen(true); };
  const startCopy = (list) => setCopyItems(list.map((w) => ({ workflow: w, sourceAccountId: w.sub_account_id })));
  const copySources = new Set((copyItems || []).map((i) => i.sourceAccountId));
  const filtersOn = accountFilter !== "all" || statusFilter !== "all" || triggerFilter || search.trim();

  return (
    <Page>
      <PageHeader
        title="Automations"
        description="Workflows across all your sub-accounts. Open one to edit it in its sub-account's builder."
        actions={<Button size="sm" onClick={openCreate} disabled={loading || accounts.length === 0}><Plus aria-hidden="true" /> Create Workflow</Button>}
      />

      {!loading && !error && (
        <StatGrid>
          <StatCard label="Workflows" value={items.length} icon={Zap} />
          <StatCard label="Published" value={totals.published} icon={Play} />
          <StatCard label="Contacts in Workflows Now" value={totals.active.toLocaleString()} hint={`${totals.enrolled.toLocaleString()} enrolled all time`} icon={Users} />
          <StatCard label="Sub-accounts Using Workflows" value={new Set(items.map((w) => w.sub_account_id)).size} icon={Activity} />
        </StatGrid>
      )}

      <Section flush>
        <Toolbar className="border-b border-line px-4 py-3">
          <SearchInput value={search} onChange={setSearch} placeholder="Search workflows, triggers or sub-accounts…" size="sm" className="w-full sm:w-80" />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <label htmlFor="agency-wf-account" className="sr-only">Sub-account</label>
            <NativeSelect id="agency-wf-account" size="sm" className="w-48" value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
              <option value="all">All sub-accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
            </NativeSelect>
            <label htmlFor="agency-wf-status" className="sr-only">Status</label>
            <NativeSelect id="agency-wf-status" size="sm" className="w-44" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All Statuses</option>
              <option value="published">Published</option>
              <option value="draft">Draft</option>
              <option value="changes">Unpublished Changes</option>
            </NativeSelect>
            <label htmlFor="agency-wf-trigger" className="sr-only">Trigger</label>
            <NativeSelect id="agency-wf-trigger" size="sm" className="w-48" value={triggerFilter} onChange={(e) => setTriggerFilter(e.target.value)}>
              <option value="">Any trigger</option>
              {TRIGGER_CATALOG.map((g) => <optgroup key={g.group} label={g.group}>{g.items.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}</optgroup>)}
            </NativeSelect>
          </div>
        </Toolbar>

        {canCopy && selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-5 py-2 text-[13px] text-ink-2" role="region" aria-label="Bulk actions">
            <span className="mr-2 font-medium tabular-nums text-ink">{selected.size} selected</span>
            <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => startCopy(items.filter((w) => selected.has(w.id)))}><Share2 aria-hidden="true" className="!size-3.5" /> Copy to Sub-accounts</Button>
            <Button variant="ghost" size="sm" className="ml-auto h-7 px-2" onClick={() => setSelected(new Set())}>Clear Selection</Button>
          </div>
        )}

        {loading ? (
          <TableSkeleton />
        ) : error ? (
          <EmptyState icon={Zap} title="Couldn't load workflows" body={`${error} Check your connection, then try again.`} action={<Button variant="outline" size="sm" onClick={load}><RotateCcw aria-hidden="true" className="!size-3.5" /> Try Again</Button>} />
        ) : accounts.length === 0 ? (
          <EmptyState icon={Zap} title="No sub-accounts yet" body="Workflows live inside sub-accounts. Create a sub-account first." action={<Button asChild size="sm" variant="outline"><Link to="/sub-accounts">Open Sub-Accounts</Link></Button>} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Zap}
            title={items.length === 0 ? "No workflows yet" : "No workflows match"}
            body={items.length === 0 ? "Pick a sub-account and build your first workflow there - or start from a recipe." : "Clear the search or filters."}
            action={items.length === 0 ? <Button size="sm" variant="outline" onClick={openCreate}><Plus aria-hidden="true" /> Create Workflow</Button> : filtersOn ? (
              <Button size="sm" variant="ghost" onClick={() => { setSearch(""); setAccountFilter("all"); setStatusFilter("all"); setTriggerFilter(""); }}>Clear Filters</Button>
            ) : null}
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1100px] text-[13px]">
                <thead className="border-b border-line">
                  <tr>
                    {canCopy && (
                      <th scope="col" className="h-9 w-10 pl-5 pr-2 text-left">
                        <input type="checkbox" className="accent-[#2563eb]" aria-label="Select all on this page" checked={allOnPage} onChange={() => setSelected(allOnPage ? new Set() : new Set(pageRows.map((w) => w.id)))} />
                      </th>
                    )}
                    <SortTh label="Name" k="name" sort={sort} onSort={toggleSort} className={canCopy ? "" : "pl-5"} />
                    <SortTh label="Sub-account" k="folder" sort={sort} onSort={toggleSort} />
                    <SortTh label="Status" k="status" sort={sort} onSort={toggleSort} />
                    <SortTh label="Trigger" k="trigger" sort={sort} onSort={toggleSort} />
                    <SortTh label="Enrolled" k="enrolled" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Active" k="active" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Completed" k="completed" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Goal" k="goal" sort={sort} onSort={toggleSort} align="right" />
                    <SortTh label="Last Updated" k="updated_at" sort={sort} onSort={toggleSort} />
                    <th scope="col" className={`${thClass} w-12 pr-3`}><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {pageRows.map((w) => {
                    const c = workflowCounts(w);
                    const path = `/account/${w.sub_account_id}/automation/${w.id}`;
                    return (
                      <tr key={w.id} className="transition-colors hover:bg-surface-2">
                        {canCopy && <td className="pl-5 pr-2"><input type="checkbox" className="accent-[#2563eb]" aria-label={`Select ${w.name || "workflow"}`} checked={selected.has(w.id)} onChange={() => toggleRow(w.id)} /></td>}
                        <td className={`max-w-[300px] px-3 py-2.5 ${canCopy ? "" : "pl-5"}`}>
                          <Link to={path} className="block truncate font-medium text-ink underline-offset-2 hover:underline">{w.name || "Untitled workflow"}</Link>
                          {w.description ? <span className="block truncate text-[12px] text-ink-3">{w.description}</span> : null}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-2.5"><Link to={`/account/${w.sub_account_id}/automation`} className="text-ink-2 underline-offset-2 hover:underline">{nameOf(w)}</Link></td>
                        <td className="whitespace-nowrap px-3 py-2.5">
                          <StatusPill status={isPublished(w) ? "published" : "draft"}>{isPublished(w) ? "Published" : "Draft"}</StatusPill>
                          {hasUnpublishedChanges(w) && <span className="mt-1 block text-[11.5px] font-medium text-amber-300">Unpublished changes</span>}
                        </td>
                        <td className="max-w-[200px] truncate px-3 py-2.5 text-ink-2" title={triggerSummary(w)}>{triggerSummary(w)}</td>
                        <NumCell value={c.enrolled} />
                        <NumCell value={c.active} />
                        <NumCell value={c.completed} />
                        <NumCell value={c.goal} tone="green" />
                        <td className="whitespace-nowrap px-3 py-2.5 tabular-nums text-ink-3">{formatDateTime(w.updated_at || w.created_at)}</td>
                        <td className="pr-3 text-right">
                          <RowMenu
                            label={`Actions for ${w.name || "workflow"}`}
                            items={[
                              { label: "Open in Builder", icon: ArrowUpRight, onSelect: () => navigate(path) },
                              { label: "Open Sub-account's Workflows", icon: Zap, onSelect: () => navigate(`/account/${w.sub_account_id}/automation`) },
                              { separator: true, hidden: !canCopy },
                              { label: "Copy to Sub-accounts…", icon: Share2, onSelect: () => startCopy([w]), hidden: !canCopy },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
          </>
        )}
      </Section>

      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="Create Workflow"
        description="Every workflow belongs to one sub-account. Pick it and you will continue in that sub-account's Workflows page, where you can start from scratch or from a recipe."
        submitText="Continue"
        submitDisabled={!target}
        onSubmit={() => { setCreateOpen(false); navigate(`/account/${target}/automation`); }}
        size="sm"
      >
        <Field label="Sub-account" required>
          <NativeSelect value={target} onChange={(e) => setTarget(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
          </NativeSelect>
        </Field>
      </FormDialog>

      {copyItems && (
        <CopyToAccountsDialog
          open
          onOpenChange={(v) => !v && setCopyItems(null)}
          items={copyItems}
          excludeAccountId={copySources.size === 1 ? [...copySources][0] : null}
          ownerUid={auth.currentUser?.uid || null}
          onDone={() => { setSelected(new Set()); load(); }}
        />
      )}
    </Page>
  );
}
