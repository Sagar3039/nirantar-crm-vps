/**
 * The Documents tab: status buckets (All, Drafts, Waiting for others, Completed, Declined/voided/expired), search,
 * filters (status, type, date range), sortable table (cards on phones), pagination and the row menu.
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  FileSignature, Plus, Pencil, Eye, Send, BellRing, Link2, Download, Copy, FilePlus2, Ban, Trash2, SlidersHorizontal, X, AlertTriangle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { PageTabs, Toolbar, SearchInput, NativeSelect, EmptyState, Pagination } from "@/components/app/kit";
import { RowMenu, SortTh, thClass } from "@/components/automation/list/ListUi";
import { DOCUMENT_KINDS, STATUSES } from "../documentModel";
import {
  DOC_BUCKETS, bucketCounts, filterDocuments, sortDocuments, contactNameOf, documentValue, formatMoney, isDraft, isWaiting,
  canDeleteDocument, canVoidDocument, lastActivityAt, statusLabel, toMillis,
} from "./manageModel";
import { remindAction, copyLinkAction, downloadAction, voidAction, deleteAction, duplicateAction, saveAsTemplateAction } from "./documentActions";
import { DocStatusPill, ProgressCell, fmtDate, fmtRelative, fmtDateTime, KIND_LABEL } from "./ui";

const PAGE_SIZES = [25, 50, 100];

export default function DocumentsList({
  accountId, docs, loading, error, onRetry, contactsById, canEdit, canCreate, uid, onNew, onOpen, onDetails, onSend, onCreated,
}) {
  const [bucket, setBucket] = useState("all");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sort, setSort] = useState({ key: "activity", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const contactName = useMemo(() => (d) => contactNameOf(d, contactsById), [contactsById]);
  const counts = useMemo(() => bucketCounts(docs), [docs]);
  const rows = useMemo(
    () => sortDocuments(filterDocuments(docs, { bucket, q, status, kind, from, to, contactName }), sort, { contactName }),
    [docs, bucket, q, status, kind, from, to, contactName, sort]
  );
  useEffect(() => { setPage(1); }, [bucket, q, status, kind, from, to, pageSize]);
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);
  const slice = rows.slice((page - 1) * pageSize, page * pageSize);

  const filtersActive = Boolean(status || kind || from || to);
  const clearFilters = () => { setStatus(""); setKind(""); setFrom(""); setTo(""); setQ(""); };
  const onSort = (key) => setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" || key === "contact" ? "asc" : "desc" }));

  const menuFor = (d) => {
    const waiting = isWaiting(d);
    return [
      { label: isDraft(d) && canEdit ? "Edit" : "Open", icon: isDraft(d) && canEdit ? Pencil : Eye, onSelect: () => onOpen(d) },
      { label: "Details and activity", icon: Eye, hidden: isDraft(d), onSelect: () => onDetails(d) },
      { label: "Send", icon: Send, hidden: !isDraft(d), locked: !canEdit && "Send documents", onSelect: () => onSend(d) },
      { label: "Resend reminder", icon: BellRing, hidden: !waiting || !canEdit, onSelect: () => remindAction({ accountId, doc: d }) },
      {
        label: "Copy signing link", icon: Link2, hidden: !waiting || !canEdit,
        onSelect: async () => {
          const r = await copyLinkAction({ accountId, doc: d });
          if (r === "pick") { toast.info("Several people can sign now. Pick whose link to copy."); onDetails(d); }
        },
      },
      { label: "Download PDF", icon: Download, onSelect: () => downloadAction({ accountId, doc: d }) },
      { label: "Duplicate", icon: Copy, hidden: !canCreate, onSelect: async () => { const id = await duplicateAction({ doc: d, uid }); if (id) onCreated?.(id); } },
      { label: "Save as template", icon: FilePlus2, hidden: !canEdit, onSelect: () => saveAsTemplateAction({ doc: d, uid }) },
      { separator: true, hidden: !canVoidDocument(d) && !canDeleteDocument(d) },
      { label: "Void", icon: Ban, danger: true, hidden: !canVoidDocument(d), locked: !canEdit && "Void documents", onSelect: () => voidAction({ accountId, doc: d }) },
      { label: "Delete", icon: Trash2, danger: true, hidden: !canDeleteDocument(d), locked: !canEdit && "Delete documents", onSelect: () => deleteAction({ doc: d }) },
    ];
  };

  const bucketTabs = DOC_BUCKETS.map((b) => ({ ...b, label: b.key === "closed" ? "Declined / Voided / Expired" : b.label, count: counts[b.key] }));

  let body;
  if (loading) {
    body = <ListSkeleton />;
  } else if (error) {
    body = (
      <EmptyState
        icon={AlertTriangle}
        title={error === "denied" ? "You don't have access to documents here" : "Documents couldn't be loaded"}
        body={error === "denied" ? "Ask a sub-account admin to give you access to Payments." : "Check your connection and try again."}
        action={error === "denied"
          ? <RequestAccessButton accountId={accountId} requestKey="payments" label="Documents & Contracts" />
          : <Button variant="outline" onClick={onRetry}>Try again</Button>}
      />
    );
  } else if (!docs.length) {
    body = (
      <EmptyState
        icon={FileSignature}
        title="No documents yet"
        body="Create a proposal or contract, send it for e-signature, and follow every view and signature here."
        action={canCreate
          ? <Button onClick={onNew}><Plus aria-hidden="true" /> New document</Button>
          : <LockedButton variant="default" icon={Plus} label="Create documents" requestKey="payments" accountId={accountId} reason="Viewers can look but not change anything.">New document</LockedButton>}
      />
    );
  } else if (!rows.length) {
    body = (
      <EmptyState
        compact
        icon={FileSignature}
        title={bucket !== "all" && !q && !filtersActive ? `No ${DOC_BUCKETS.find((b) => b.key === bucket)?.label.toLowerCase()} documents` : "No documents match"}
        body={q || filtersActive ? "Try another search or clear the filters." : "Documents show up here as their status changes."}
        action={q || filtersActive ? <Button variant="outline" onClick={clearFilters}>Clear filters</Button> : null}
      />
    );
  } else {
    body = (
      <>
        {/* table (tablet and up) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[860px] text-[13px]">
            <caption className="sr-only">Documents, sorted by {sort.key} {sort.dir === "asc" ? "ascending" : "descending"}</caption>
            <thead className="border-b border-line">
              <tr>
                <SortTh label="Name" k="name" sort={sort} onSort={onSort} className="pl-5" />
                <SortTh label="Contact" k="contact" sort={sort} onSort={onSort} />
                <SortTh label="Status" k="status" sort={sort} onSort={onSort} />
                <th scope="col" className={thClass}>Recipients</th>
                <SortTh label="Value" k="value" sort={sort} onSort={onSort} align="right" />
                <SortTh label="Sent" k="sent" sort={sort} onSort={onSort} />
                <SortTh label="Last activity" k="activity" sort={sort} onSort={onSort} />
                <th scope="col" className={cn(thClass, "w-12 pr-4")}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {slice.map((d) => {
                const v = documentValue(d);
                const activity = lastActivityAt(d);
                return (
                  <tr key={d.id} className="cursor-pointer transition-colors hover:bg-surface-2" onClick={(e) => { if (!e.target.closest("button,a,[role=menu]")) onOpen(d, { row: true }); }}>
                    <td className="max-w-[300px] py-2.5 pl-5 pr-3">
                      <button type="button" onClick={() => onOpen(d, { row: true })} className="block max-w-full truncate text-left font-medium text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded">
                        {d.name || "Untitled document"}
                      </button>
                      <span className="text-[12px] text-ink-3">{KIND_LABEL[d.kind] || "Other"}</span>
                    </td>
                    <td className="max-w-[200px] truncate px-3 py-2.5 text-ink-2">{contactName(d) || <span className="text-ink-4">No contact</span>}</td>
                    <td className="px-3 py-2.5"><DocStatusPill status={d.status} /></td>
                    <td className="px-3 py-2.5"><ProgressCell doc={d} /></td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink-2">{v.hasPricing ? formatMoney(v.total, v.currency) : <span className="text-ink-4">–</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-2">{toMillis(d.sent_at) ? fmtDate(d.sent_at) : <span className="text-ink-4">Not sent</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-3" title={fmtDateTime(activity)}>{fmtRelative(activity)}</td>
                    <td className="py-2.5 pl-1 pr-4 text-right"><RowMenu label={`Actions for ${d.name || "document"}`} items={menuFor(d)} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* cards (phones) */}
        <ul className="divide-y divide-line md:hidden">
          {slice.map((d) => {
            const v = documentValue(d);
            return (
              <li key={d.id} className="flex items-start gap-2 px-4 py-3">
                <button type="button" onClick={() => onOpen(d, { row: true })} className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 rounded">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium text-ink">{d.name || "Untitled document"}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[12.5px] text-ink-3">
                    {[contactName(d), v.hasPricing && formatMoney(v.total, v.currency), toMillis(d.sent_at) ? `Sent ${fmtDate(d.sent_at)}` : null].filter(Boolean).join(" · ") || KIND_LABEL[d.kind]}
                  </span>
                  <span className="mt-2 flex flex-wrap items-center gap-3">
                    <DocStatusPill status={d.status} />
                    {!isDraft(d) && <ProgressCell doc={d} />}
                  </span>
                </button>
                <RowMenu label={`Actions for ${d.name || "document"}`} items={menuFor(d)} />
              </li>
            );
          })}
        </ul>
        {rows.length > PAGE_SIZES[0] && (
          <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} pageSizes={PAGE_SIZES} />
        )}
      </>
    );
  }

  return (
    <section className="panel overflow-hidden" aria-label="Documents">
      <div className="px-3 pt-1 sm:px-4">
        <PageTabs size="sm" items={bucketTabs} value={bucket} onChange={setBucket} />
      </div>
      <Toolbar className="border-b border-line px-4 py-3">
        <SearchInput value={q} onChange={setQ} placeholder="Search name, contact or recipient…" className="min-w-[200px] flex-1 sm:max-w-sm" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn("h-8", filtersActive && "border-primary/50 text-ink")}
          aria-expanded={filtersOpen}
          aria-controls="doc-filters"
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <SlidersHorizontal aria-hidden="true" /> Filters{filtersActive ? ` (${[status, kind, from || to].filter(Boolean).length})` : ""}
        </Button>
        {(filtersActive || q) && (
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={clearFilters}><X aria-hidden="true" /> Clear</Button>
        )}
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3" aria-live="polite">{loading ? "" : `${rows.length} document${rows.length === 1 ? "" : "s"}`}</p>
      </Toolbar>
      {filtersOpen && (
        <div id="doc-filters" className="grid gap-3 border-b border-line bg-surface-2/40 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>Status</span>
            <NativeSelect size="sm" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any status</option>
              {STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
            </NativeSelect>
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>Type</span>
            <NativeSelect size="sm" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">Any type</option>
              {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </NativeSelect>
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>Sent or created from</span>
            <Input type="date" className="h-8" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>To</span>
            <Input type="date" className="h-8" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      {body}
    </section>
  );
}

function ListSkeleton() {
  return (
    <div className="divide-y divide-line" aria-busy="true" aria-label="Loading documents">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex h-14 items-center gap-6 px-5">
          <div className="h-3 w-56 animate-pulse rounded bg-surface-3" />
          <div className="hidden h-3 w-28 animate-pulse rounded bg-surface-3 md:block" />
          <div className="h-4 w-16 animate-pulse rounded-full bg-surface-3" />
          <div className="hidden h-3 w-20 animate-pulse rounded bg-surface-3 md:block" />
          <div className="hidden h-3 w-14 animate-pulse rounded bg-surface-3 lg:block" />
        </div>
      ))}
    </div>
  );
}
