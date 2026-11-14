import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Page, PageHeader, Section, StatCard, StatGrid, EmptyState, StatusPill, Toolbar, SearchInput,
  NativeSelect, Pagination, FormDialog, Field,
} from "@/components/app/kit";
import { listScoped } from "@/lib/tenantScope";

/**
 * Agency-level overview of one tenant collection across every sub-account the caller can see.
 * Nothing is created at agency level: records always live in a sub-account, so "Create" asks which
 * sub-account and opens that sub-account's real builder.
 *
 * props:
 *   collection    Firestore collection (e.g. "Automation")
 *   title, description, noun ("workflow"), icon
 *   createLabel   button text ("Create Workflow")
 *   builderPath(accountId)        where Create goes
 *   itemPath(item)                where a row opens
 *   status(item) -> { label, tone }
 *   meta(item)  -> string         secondary line
 *   stats(items) -> [{label, value, icon}]
 *   filterItem(item) -> bool      drop soft-deleted etc.
 */
export default function CrossAccountList({
  collection: coll, title, description, noun, icon: Icon, createLabel, builderPath, itemPath,
  status, meta, stats, filterItem = () => true,
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [search, setSearch] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [createOpen, setCreateOpen] = useState(false);
  const [target, setTarget] = useState("");

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const [subs, docs] = await Promise.all([listScoped("SubAccount"), listScoped(coll)]);
        if (!alive) return;
        const live = subs.filter((s) => !s.deletion_requested_at && s.lifecycle_status !== "deleted");
        setAccounts(live.sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""))));
        setItems(docs.filter(filterItem));
      } catch (err) {
        if (alive) setError(err?.message || "Could not load the list.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
    // filterItem is a stable module-level function in callers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coll]);

  const accountName = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a.name || "Untitled sub-account"])), [accounts]);

  const rows = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return items
      .filter((i) => accountFilter === "all" || i.sub_account_id === accountFilter)
      .filter((i) => !needle || String(i.name || "").toLowerCase().includes(needle) || String(accountName[i.sub_account_id] || "").toLowerCase().includes(needle))
      .sort((a, b) => String(b.updated_at || b.created_at || b.created_date || "").localeCompare(String(a.updated_at || a.created_at || a.created_date || "")));
  }, [items, search, accountFilter, accountName]);

  useEffect(() => { setPage(1); }, [search, accountFilter, pageSize]);
  const pageRows = rows.slice((page - 1) * pageSize, page * pageSize);

  const openCreate = () => {
    setTarget(accountFilter !== "all" ? accountFilter : accounts[0]?.id || "");
    setCreateOpen(true);
  };

  return (
    <Page>
      <PageHeader
        title={title}
        description={description}
        actions={
          <Button size="sm" onClick={openCreate} disabled={loading || accounts.length === 0}>
            <Plus aria-hidden="true" /> {createLabel}
          </Button>
        }
      />

      {stats && !loading && !error && (
        <StatGrid className="lg:grid-cols-3">
          {stats(items).map((s) => <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} />)}
        </StatGrid>
      )}

      <Section flush>
        <Toolbar className="border-b border-line px-5 py-3">
          <SearchInput value={search} onChange={setSearch} placeholder={`Search ${noun}s or sub-accounts…`} size="sm" className="w-full sm:w-72" />
          <div className="ml-auto">
            <label htmlFor="cal-account-filter" className="sr-only">Sub-account</label>
            <NativeSelect id="cal-account-filter" size="sm" value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)}>
              <option value="all">All sub-accounts</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
            </NativeSelect>
          </div>
        </Toolbar>

        {loading ? (
          <div className="divide-y divide-line" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex h-12 items-center px-5"><div className="h-3 w-56 animate-pulse rounded bg-surface-3" /></div>
            ))}
          </div>
        ) : error ? (
          <EmptyState icon={Icon} title={`Could not load ${noun}s`} body={`${error} Refresh the page to try again.`} />
        ) : accounts.length === 0 ? (
          <EmptyState
            icon={Icon}
            title="No sub-accounts yet"
            body={`${title} live inside sub-accounts. Create a sub-account first.`}
            action={<Button asChild size="sm" variant="outline"><Link to="/sub-accounts">Open Sub-Accounts</Link></Button>}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={Icon}
            title={items.length === 0 ? `No ${noun}s yet` : `No ${noun}s match`}
            body={items.length === 0 ? `Pick a sub-account and build your first ${noun} there.` : "Clear the search or pick another sub-account."}
            action={items.length === 0 ? <Button size="sm" variant="outline" onClick={openCreate}><Plus aria-hidden="true" /> {createLabel}</Button> : null}
          />
        ) : (
          <>
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-2.5 text-[12px] font-medium text-ink-3">Name</th>
                  <th scope="col" className="hidden px-3 py-2.5 text-[12px] font-medium text-ink-3 md:table-cell">Sub-account</th>
                  <th scope="col" className="px-3 py-2.5 text-[12px] font-medium text-ink-3">Status</th>
                  <th scope="col" className="px-5 py-2.5 text-right text-[12px] font-medium text-ink-3"><span className="sr-only">Open</span></th>
                </tr>
              </thead>
              <tbody>
                {pageRows.map((item) => {
                  const st = status(item);
                  return (
                    <tr key={item.id} className="h-12 border-b border-line last:border-0 hover:bg-surface-2">
                      <td className="max-w-0 px-5">
                        <Link to={itemPath(item)} className="block truncate text-[13.5px] font-medium text-ink underline-offset-2 hover:underline">
                          {item.name || `Untitled ${noun}`}
                        </Link>
                        {meta && <p className="truncate text-[12px] text-ink-3">{meta(item)}</p>}
                      </td>
                      <td className="hidden px-3 text-[12.5px] text-ink-2 md:table-cell">{accountName[item.sub_account_id] || "Unknown sub-account"}</td>
                      <td className="px-3"><StatusPill tone={st.tone}>{st.label}</StatusPill></td>
                      <td className="px-5 text-right">
                        <Button asChild variant="ghost" size="sm">
                          <Link to={itemPath(item)} aria-label={`Open ${item.name || noun}`}>Open <ArrowUpRight aria-hidden="true" /></Link>
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
          </>
        )}
      </Section>

      <FormDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title={createLabel}
        description={`Every ${noun} belongs to one sub-account. Pick it and you will continue in that sub-account's builder.`}
        submitText="Continue"
        submitDisabled={!target}
        onSubmit={() => { setCreateOpen(false); navigate(builderPath(target)); }}
        size="sm"
      >
        <Field label="Sub-account" required>
          <NativeSelect value={target} onChange={(e) => setTarget(e.target.value)}>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
          </NativeSelect>
        </Field>
      </FormDialog>
    </Page>
  );
}
