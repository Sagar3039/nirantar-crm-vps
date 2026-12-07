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
  canDeleteDocument, canVoidDocument, lastActivityAt, toMillis,
} from "./manageModel";
import { remindAction, copyLinkAction, downloadAction, voidAction, deleteAction, duplicateAction, saveAsTemplateAction } from "./documentActions";
import { DocStatusPill, ProgressCell, fmtDate, fmtRelative, fmtDateTime, KIND_LABEL, bucketLabel, docStatusLabel } from "./ui";
import { useTranslation } from "@/i18n/react";

const PAGE_SIZES = [25, 50, 100];

export default function DocumentsList({
  accountId, docs, loading, error, onRetry, contactsById, canEdit, canCreate, uid, onNew, onOpen, onDetails, onSend, onCreated,
}) {
  const { t } = useTranslation("documents");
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
      { label: isDraft(d) && canEdit ? t("common:actions.edit") : t("manage.open"), icon: isDraft(d) && canEdit ? Pencil : Eye, onSelect: () => onOpen(d) },
      { label: t("manage.list.details"), icon: Eye, hidden: isDraft(d), onSelect: () => onDetails(d) },
      { label: t("manage.list.send"), icon: Send, hidden: !isDraft(d), locked: !canEdit && t("manage.perm.send"), onSelect: () => onSend(d) },
      { label: t("manage.list.remind"), icon: BellRing, hidden: !waiting || !canEdit, onSelect: () => remindAction({ accountId, doc: d }) },
      {
        label: t("manage.list.copyLink"), icon: Link2, hidden: !waiting || !canEdit,
        onSelect: async () => {
          const r = await copyLinkAction({ accountId, doc: d });
          if (r === "pick") { toast.info(t("manage.list.pickSigner")); onDetails(d); }
        },
      },
      { label: t("manage.list.pdf"), icon: Download, onSelect: () => downloadAction({ accountId, doc: d }) },
      { label: t("manage.duplicate"), icon: Copy, hidden: !canCreate, onSelect: async () => { const id = await duplicateAction({ doc: d, uid }); if (id) onCreated?.(id); } },
      { label: t("manage.list.saveTemplate"), icon: FilePlus2, hidden: !canEdit, onSelect: () => saveAsTemplateAction({ doc: d, uid }) },
      { separator: true, hidden: !canVoidDocument(d) && !canDeleteDocument(d) },
      { label: t("manage.list.void"), icon: Ban, danger: true, hidden: !canVoidDocument(d), locked: !canEdit && t("manage.perm.void"), onSelect: () => voidAction({ accountId, doc: d }) },
      { label: t("common:actions.delete"), icon: Trash2, danger: true, hidden: !canDeleteDocument(d), locked: !canEdit && t("manage.perm.deleteDocs"), onSelect: () => deleteAction({ doc: d }) },
    ];
  };

  const bucketTabs = DOC_BUCKETS.map((b) => ({ ...b, label: bucketLabel(b.key, b.label), count: counts[b.key] }));

  let body;
  if (loading) {
    body = <ListSkeleton />;
  } else if (error) {
    body = (
      <EmptyState
        icon={AlertTriangle}
        title={error === "denied" ? t("manage.list.denied") : t("manage.list.loadFailed")}
        body={error === "denied" ? t("manage.deniedBody") : t("manage.checkConnection")}
        action={error === "denied"
          ? <RequestAccessButton accountId={accountId} requestKey="payments" label={t("manage.moduleName")} />
          : <Button variant="outline" onClick={onRetry}>{t("common:actions.try_again")}</Button>}
      />
    );
  } else if (!docs.length) {
    body = (
      <EmptyState
        icon={FileSignature}
        title={t("manage.list.emptyTitle")}
        body={t("manage.list.emptyBody")}
        action={canCreate
          ? <Button onClick={onNew}><Plus aria-hidden="true" /> {t("manage.new.title")}</Button>
          : <LockedButton variant="default" icon={Plus} label={t("manage.perm.createDocs")} requestKey="payments" accountId={accountId} reason={t("manage.perm.viewers")}>{t("manage.new.title")}</LockedButton>}
      />
    );
  } else if (!rows.length) {
    body = (
      <EmptyState
        compact
        icon={FileSignature}
        title={bucket !== "all" && !q && !filtersActive ? t(`manage.list.emptyBucket.${bucket}`, { defaultValue: t("manage.list.noMatch") }) : t("manage.list.noMatch")}
        body={q || filtersActive ? t("manage.list.noMatchBody") : t("manage.list.bucketBody")}
        action={q || filtersActive ? <Button variant="outline" onClick={clearFilters}>{t("manage.list.clearFilters")}</Button> : null}
      />
    );
  } else {
    body = (
      <>
        {/* table (tablet and up) */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[860px] text-[13px]">
            <caption className="sr-only">{t(sort.dir === "asc" ? "manage.list.captionAsc" : "manage.list.captionDesc", { key: t(`manage.list.col.${sort.key}`, { defaultValue: sort.key }) })}</caption>
            <thead className="border-b border-line">
              <tr>
                <SortTh label={t("manage.list.col.name")} k="name" sort={sort} onSort={onSort} className="pl-5" />
                <SortTh label={t("manage.list.col.contact")} k="contact" sort={sort} onSort={onSort} />
                <SortTh label={t("manage.list.col.status")} k="status" sort={sort} onSort={onSort} />
                <th scope="col" className={thClass}>{t("manage.list.col.recipients")}</th>
                <SortTh label={t("manage.list.col.value")} k="value" sort={sort} onSort={onSort} align="right" />
                <SortTh label={t("manage.list.col.sent")} k="sent" sort={sort} onSort={onSort} />
                <SortTh label={t("manage.list.col.activity")} k="activity" sort={sort} onSort={onSort} />
                <th scope="col" className={cn(thClass, "w-12 pr-4")}><span className="sr-only">{t("manage.list.col.actions")}</span></th>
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
                        {d.name || t("manage.untitled")}
                      </button>
                      <span className="text-[12px] text-ink-3">{KIND_LABEL[d.kind] || KIND_LABEL.other}</span>
                    </td>
                    <td className="max-w-[200px] truncate px-3 py-2.5 text-ink-2">{contactName(d) || <span className="text-ink-4">{t("manage.list.noContact")}</span>}</td>
                    <td className="px-3 py-2.5"><DocStatusPill status={d.status} /></td>
                    <td className="px-3 py-2.5"><ProgressCell doc={d} /></td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right tabular-nums text-ink-2">{v.hasPricing ? formatMoney(v.total, v.currency) : <span className="text-ink-4">–</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-2">{toMillis(d.sent_at) ? fmtDate(d.sent_at) : <span className="text-ink-4">{t("manage.list.notSent")}</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-ink-3" title={fmtDateTime(activity)}>{fmtRelative(activity)}</td>
                    <td className="py-2.5 pl-1 pr-4 text-right"><RowMenu label={t("manage.templates.actionsFor", { name: d.name || t("manage.list.document") })} items={menuFor(d)} /></td>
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
                    <span className="truncate text-[13.5px] font-medium text-ink">{d.name || t("manage.untitled")}</span>
                  </span>
                  <span className="mt-0.5 block truncate text-[12.5px] text-ink-3">
                    {[contactName(d), v.hasPricing && formatMoney(v.total, v.currency), toMillis(d.sent_at) ? t("manage.sentOn", { date: fmtDate(d.sent_at) }) : null].filter(Boolean).join(" · ") || KIND_LABEL[d.kind]}
                  </span>
                  <span className="mt-2 flex flex-wrap items-center gap-3">
                    <DocStatusPill status={d.status} />
                    {!isDraft(d) && <ProgressCell doc={d} />}
                  </span>
                </button>
                <RowMenu label={t("manage.templates.actionsFor", { name: d.name || t("manage.list.document") })} items={menuFor(d)} />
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
    <section className="panel overflow-hidden" aria-label={t("manage.list.title")}>
      <div className="px-3 pt-1 sm:px-4">
        <PageTabs size="sm" items={bucketTabs} value={bucket} onChange={setBucket} />
      </div>
      <Toolbar className="border-b border-line px-4 py-3">
        <SearchInput value={q} onChange={setQ} placeholder={t("manage.list.search")} className="min-w-[200px] flex-1 sm:max-w-sm" />
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn("h-8", filtersActive && "border-primary/50 text-ink")}
          aria-expanded={filtersOpen}
          aria-controls="doc-filters"
          onClick={() => setFiltersOpen((v) => !v)}
        >
          <SlidersHorizontal aria-hidden="true" /> {t("manage.list.filters")}{filtersActive ? ` (${[status, kind, from || to].filter(Boolean).length})` : ""}
        </Button>
        {(filtersActive || q) && (
          <Button type="button" variant="ghost" size="sm" className="h-8" onClick={clearFilters}><X aria-hidden="true" /> {t("common:actions.clear")}</Button>
        )}
        <p className="ml-auto text-[12.5px] tabular-nums text-ink-3" aria-live="polite">{loading ? "" : t("manage.list.count", { count: rows.length })}</p>
      </Toolbar>
      {filtersOpen && (
        <div id="doc-filters" className="grid gap-3 border-b border-line bg-surface-2/40 px-4 py-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>{t("manage.list.col.status")}</span>
            <NativeSelect size="sm" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t("manage.list.anyStatus")}</option>
              {STATUSES.map((s) => <option key={s} value={s}>{docStatusLabel(s)}</option>)}
            </NativeSelect>
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>{t("manage.new.type")}</span>
            <NativeSelect size="sm" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">{t("manage.list.anyType")}</option>
              {DOCUMENT_KINDS.map((k) => <option key={k.value} value={k.value}>{KIND_LABEL[k.value]}</option>)}
            </NativeSelect>
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>{t("manage.list.from")}</span>
            <Input type="date" className="h-8" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="space-y-1 text-[12.5px] font-medium text-ink-2">
            <span>{t("manage.list.to")}</span>
            <Input type="date" className="h-8" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
        </div>
      )}
      {body}
    </section>
  );
}

function ListSkeleton() {
  const { t } = useTranslation("documents");
  return (
    <div className="divide-y divide-line" aria-busy="true" aria-label={t("manage.list.loading")}>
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
