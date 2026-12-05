import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Loader2, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { RECYCLE_BIN_JOB_TYPES } from "@/lib/recycleBinApi";
import { listRecycleBin, purgeContacts, restoreContacts, startRecycleBinJob } from "@/lib/contactsWrite";
import { RETENTION_DAYS, binJobMessage, deletedByLabel, recycleBinPath, restoreMessage, timeLeft } from "@/lib/recycleBinModel";
import { useBulkActionTray } from "@/lib/bulkActions";
import { bulkActionUrl, runningProgressLine } from "@/lib/bulkActionModel";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import i18n, { currentLanguage } from "@/i18n";
import { formatDateTime, formatNumber } from "@/i18n/format";

const PAGE = 50;
// English keeps the Indian style it always had (4 Dec 2026, 09:41 pm; 1,00,000); other languages use their own.
const binLocale = () => (currentLanguage().startsWith("en") ? "en-IN" : currentLanguage());
const when = (iso) => {
  const ms = Date.parse(iso || "");
  return Number.isFinite(ms) ? formatDateTime(ms, { locale: binLocale(), day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
};
const num = (n) => formatNumber(Number(n || 0), { locale: binLocale() });
/** "12 contacts" / "12 contactos" */
const count = (n) => i18n.t("contacts:recycleBin.n_contacts", { count: Number(n || 0), formatted: num(n) });

/**
 * Contacts > Recycle Bin (also in Settings > Export & Delete Data). Deleted contacts are kept RETENTION_DAYS days:
 * restore one, the selected ones or everything a bulk delete removed (`bulkActionId`, from the Bulk Actions log), or -
 * admins only (`canPurge`) - delete them forever or empty the bin. The server checks every permission again.
 * `onRestored()`: contacts came back (the page reloads its list).
 * `embedded`: shown inside Settings (links to the Contacts page tab instead of filtering by bulk action).
 *
 * One row's Restore / Delete forever is one call. Selections, Empty and Restore All are server bulk jobs
 * (src/lib/recycleBinApi.js): the page follows their BulkAction records (useBulkActionTray), shows the progress and
 * reloads the list when one ends - also one started before this page was opened, or in another tab.
 */
export default function RecycleBinView({ accountId, canPurge = false, bulkActionId = "", onClearBulk, onRestored, embedded = false }) {
  const { t } = useTranslation("contacts");
  const [rows, setRows] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [more, setMore] = useState(false);
  const [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  const [busy, setBusy] = useState(""); // "restore:<id>" | "purge:<id>" | "restore" | "purge" | "empty" | "bulk"
  const [reload, setReload] = useState(0);
  const [job, setJob] = useState(null); // { id, key }: the server job this page started and waits for
  const seq = useRef(0);
  const tray = useBulkActionTray(accountId);
  const binJobs = useMemo(() => tray.items.filter((v) => RECYCLE_BIN_JOB_TYPES.includes(v.type)), [tray.items]);
  const runningJobs = useMemo(() => binJobs.filter((v) => v.running), [binJobs]);
  const mine = job ? binJobs.find((v) => v.id === job.id) || null : null;

  useEffect(() => {
    const timer = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!accountId) return undefined;
    const mine = ++seq.current;
    setLoading(true);
    setError("");
    listRecycleBin({ accountId, q: bulkActionId ? "" : q, bulkActionId, limit: PAGE })
      .then((r) => {
        if (mine !== seq.current) return;
        setRows(r.items || []);
        setCursor(r.cursor || null);
        setMore(Boolean(r.more));
        setTotal(Number.isFinite(r.total) ? r.total : null);
        setSelected(new Set());
      })
      .catch((err) => { if (mine === seq.current) setError(err?.message || t("recycleBin.load_failed")); })
      .finally(() => { if (mine === seq.current) setLoading(false); });
    return undefined;
  }, [accountId, q, bulkActionId, reload, t]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await listRecycleBin({ accountId, q: bulkActionId ? "" : q, bulkActionId, cursor, limit: PAGE });
      setRows((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...(r.items || []).filter((x) => !seen.has(x.id))];
      });
      setCursor(r.cursor || null);
      setMore(Boolean(r.more));
    } catch (err) {
      toast.error(err?.message || t("recycleBin.more_failed"));
    } finally {
      setLoadingMore(false);
    }
  };

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const drop = (ids) => {
    const gone = new Set(ids);
    setRows((prev) => prev.filter((r) => !gone.has(r.id)));
    setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id))));
    setTotal((n) => (Number.isFinite(n) ? Math.max(0, n - ids.length) : n));
  };

  // The job this page started has ended: say how it went, reload.
  useEffect(() => {
    if (!job || !mine?.final) return;
    const m = binJobMessage(mine);
    (m.ok ? toast.success : toast.error)(m.text);
    if (mine.type === "contacts_restore" && Number(mine.stats?.succeeded) > 0) onRestored?.();
    setJob(null);
    setBusy("");
    setSelected(new Set());
    refresh();
  }, [job, mine, onRestored, refresh]);

  // Any Recycle Bin job that ends (another tab, another person, one started before this page opened): reload.
  const runningKey = runningJobs.map((v) => v.id).sort().join(",");
  const lastRunning = useRef("");
  useEffect(() => {
    const before = lastRunning.current ? lastRunning.current.split(",") : [];
    lastRunning.current = runningKey;
    const still = new Set(runningKey ? runningKey.split(",") : []);
    if (before.some((id) => !still.has(id) && id !== job?.id)) refresh();
  }, [runningKey, job, refresh]);

  /** Starts a server job; the page then waits for its record. */
  const startJob = async (key, request, errorText) => {
    setBusy(key);
    try {
      const r = await startRecycleBinJob({ accountId, ...request });
      if (!r?.actionId) {
        toast.success(request.op === "empty" ? t("recycleBin.already_empty") : t("recycleBin.nothing_to_do"));
        setBusy("");
        refresh();
        return;
      }
      setJob({ id: r.actionId, key });
      toast.info(t("recycleBin.job_started", { title: r.title || t("recycleBin.job_default_title") }));
    } catch (err) {
      toast.error(err?.message || errorText);
      setBusy("");
      refresh();
    }
  };

  const doRestore = async (ids, key) => {
    if (ids.length > 1) {
      await startJob(key, { op: "restore", ids }, t("recycleBin.restore_failed"));
      return;
    }
    setBusy(key);
    try {
      const r = await restoreContacts(accountId, ids);
      const m = restoreMessage(r);
      (m.ok ? toast.success : toast.error)(m.text);
      drop(ids);
      if (r.restored) onRestored?.();
    } catch (err) {
      toast.error(err?.message || t("recycleBin.restore_failed"));
      refresh();
    } finally {
      setBusy("");
    }
  };

  const doPurge = async (ids, key) => {
    const one = ids.length === 1 ? rows.find((r) => r.id === ids[0]) : null;
    const ok = await confirmAction({
      title: t("recycleBin.purge_title", { what: one ? one.name : count(ids.length) }),
      description: t("recycleBin.purge_body"),
      confirmText: t("recycleBin.delete_forever"),
      tone: "danger",
    });
    if (!ok) return;
    if (ids.length > 1) {
      await startJob(key, { op: "purge", ids }, t("recycleBin.purge_failed"));
      return;
    }
    setBusy(key);
    try {
      const r = await purgeContacts(accountId, ids);
      toast.success(t("recycleBin.purged", { what: count(r.deleted) }));
      drop(ids);
    } catch (err) {
      toast.error(err?.message || t("recycleBin.purge_failed"));
      refresh();
    } finally {
      setBusy("");
    }
  };

  const doEmpty = async () => {
    const ok = await confirmAction({
      title: t("recycleBin.empty_title"),
      description: Number.isFinite(total) ? t("recycleBin.empty_body_n", { what: count(total) }) : t("recycleBin.empty_body"),
      confirmText: t("recycleBin.empty_bin"),
      tone: "danger",
      typeToConfirm: "EMPTY",
    });
    if (!ok) return;
    await startJob("empty", { op: "empty" }, t("recycleBin.empty_failed"));
  };

  const doRestoreBulk = async () => {
    const ok = await confirmAction({
      title: t("recycleBin.restore_bulk_title"),
      description: t("recycleBin.restore_bulk_body"),
      confirmText: t("recycleBin.restore_all"),
      tone: "default",
    });
    if (!ok) return;
    await startJob("bulk", { op: "restore_bulk_action", bulkActionId }, t("recycleBin.restore_failed"));
  };

  const ids = useMemo(() => rows.map((r) => r.id), [rows]);
  const allSelected = ids.length > 0 && ids.every((id) => selected.has(id));
  const someSelected = !allSelected && ids.some((id) => selected.has(id));
  const toggle = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(ids));
  const chosen = [...selected];
  const working = Boolean(busy) || Boolean(job);
  const progress = mine ? runningProgressLine(mine) : "";
  const others = runningJobs.filter((v) => v.id !== job?.id);
  const bulkTitle = bulkActionId ? rows.find((r) => r.bulk_action_title)?.bulk_action_title || "" : "";

  const description = bulkActionId
    ? (bulkTitle ? t("recycleBin.description_bulk_named", { title: bulkTitle }) : t("recycleBin.description_bulk"))
    : t("recycleBin.description", { days: RETENTION_DAYS });

  return (
    <Section
      flush
      title={embedded ? t("recycleBin.title") : bulkActionId ? t("recycleBin.title_bulk") : t("recycleBin.title")}
      description={description}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          {embedded && <Button asChild variant="outline" size="sm"><Link to={recycleBinPath(accountId)}>{t("recycleBin.open_in_contacts")}</Link></Button>}
          {canPurge && !bulkActionId && (
            <Button variant="outline" size="sm" className="text-red-300" disabled={working || !rows.length} onClick={doEmpty}>
              {busy === "empty" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
              {busy === "empty" ? t("recycleBin.emptying", { progress }).trim() : t("recycleBin.empty_bin")}
            </Button>
          )}
        </div>
      )}
    >
      <div className="border-t border-line px-5 py-3">
        <Toolbar className="justify-between">
          {bulkActionId ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="blue">{bulkTitle ? t("recycleBin.bulk_action_named", { title: bulkTitle }) : t("recycleBin.one_bulk_delete")}</StatusPill>
              {onClearBulk && (
                <Button variant="ghost" size="sm" onClick={onClearBulk}><X aria-hidden="true" /> {t("recycleBin.show_everything")}</Button>
              )}
            </div>
          ) : (
            <SearchInput value={search} onChange={setSearch} placeholder={t("recycleBin.search_placeholder")} className="w-full max-w-[320px]" />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {Number.isFinite(total) && <span className="text-[12.5px] text-ink-3 tabular-nums">{count(total)}</span>}
            {bulkActionId && rows.length > 0 && (
              <Button size="sm" disabled={working} onClick={doRestoreBulk}>
                {busy === "bulk" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
                {busy === "bulk" ? t("recycleBin.restoring", { progress }).trim() : Number.isFinite(total) ? t("recycleBin.restore_all_n", { n: num(total) }) : t("recycleBin.restore_all")}
              </Button>
            )}
          </div>
        </Toolbar>
        {(mine || others.length > 0) && (
          <div className="mt-3 space-y-1 rounded-lg border border-blue-500/30 bg-blue-500/5 px-3 py-2 text-[12.5px] text-ink-2" role="status" data-bin-jobs>
            {[...(mine ? [mine] : []), ...others].map((v) => (
              <p key={v.id} className="flex flex-wrap items-center gap-x-2">
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-blue-400" />
                <span className="font-medium text-ink">{v.title}</span>
                <span className="tabular-nums">{runningProgressLine(v)}</span>
                <Link to={bulkActionUrl(accountId, v)} className="text-primary hover:underline">{t("recycleBin.details")}</Link>
              </p>
            ))}
            <p className="text-[11.5px] text-ink-3">{t("recycleBin.runs_on_server")}</p>
          </div>
        )}
        {chosen.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2" role="region" aria-label={t("recycleBin.selected_region")}>
            <span className="text-[12.5px] font-medium text-ink">{t("recycleBin.n_selected", { what: count(chosen.length) })}</span>
            <Button size="sm" disabled={working} onClick={() => doRestore(chosen, "restore")}>
              {busy === "restore" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
              {busy === "restore" ? t("recycleBin.restoring", { progress }).trim() : t("recycleBin.restore_selected")}
            </Button>
            {canPurge && (
              <Button variant="outline" size="sm" className="text-red-300" disabled={working} onClick={() => doPurge(chosen, "purge")}>
                {busy === "purge" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                {busy === "purge" ? t("recycleBin.deleting", { progress }).trim() : t("recycleBin.delete_forever")}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={working} onClick={() => setSelected(new Set())}>{t("common:actions.clear")}</Button>
          </div>
        )}
      </div>

      {error ? (
        <div className="border-t border-line">
          <EmptyState icon={Trash2} title={t("recycleBin.load_failed_title")} body={error} action={<Button variant="outline" size="sm" onClick={refresh}>{t("recycleBin.try_again")}</Button>} />
        </div>
      ) : loading && !rows.length ? (
        <p className="flex items-center justify-center gap-2 border-t border-line px-5 py-12 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("recycleBin.loading")}
        </p>
      ) : rows.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState
            icon={Trash2}
            title={q ? t("recycleBin.empty_state.no_match") : bulkActionId ? t("recycleBin.empty_state.nothing_left") : t("recycleBin.empty_state.empty")}
            body={q
              ? t("recycleBin.empty_state.search_hint")
              : bulkActionId
                ? t("recycleBin.empty_state.bulk_none")
                : t("recycleBin.empty_state.body", { days: RETENTION_DAYS })}
          />
        </div>
      ) : (
        <>
          <div className="overflow-x-auto border-t border-line">
            <table className="w-full min-w-[720px] text-left text-[13px]">
              <thead className="bg-surface-2 text-[11.5px] uppercase tracking-wide text-ink-3">
                <tr>
                  <th scope="col" className="w-10 px-4 py-2">
                    <Checkbox
                      checked={allSelected ? true : someSelected ? "indeterminate" : false}
                      onCheckedChange={toggleAll}
                      aria-label={allSelected ? t("recycleBin.unselect_all") : t("recycleBin.select_all")}
                      disabled={working}
                    />
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">{t("recycleBin.col.contact")}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t("recycleBin.col.deleted_by")}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t("recycleBin.col.deleted")}</th>
                  <th scope="col" className="px-3 py-2 font-medium">{t("recycleBin.col.time_left")}</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium"><span className="sr-only">{t("recycleBin.col.actions")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const left = timeLeft(r.days_left);
                  return (
                    <tr key={r.id} className={cn("align-top", selected.has(r.id) && "bg-primary/5")}>
                      <td className="px-4 py-3">
                        <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={t("recycleBin.select_contact", { name: r.name })} disabled={working} />
                      </td>
                      <td className="min-w-0 px-3 py-3">
                        <p className="font-medium text-ink">{r.name}</p>
                        <p className="mt-0.5 flex flex-wrap gap-x-3 text-[12.5px] text-ink-3">
                          {r.email && <span>{r.email}</span>}
                          {r.phone && <span className="tabular-nums">{r.phone}</span>}
                          {r.company && <span>{r.company}</span>}
                        </p>
                      </td>
                      <td className="px-3 py-3 text-ink-2">{deletedByLabel(r)}</td>
                      <td className="whitespace-nowrap px-3 py-3 tabular-nums text-ink-3">{when(r.deleted_at)}</td>
                      <td className="whitespace-nowrap px-3 py-3"><StatusPill tone={left.tone}>{left.text}</StatusPill></td>
                      <td className="whitespace-nowrap px-3 py-3 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Button variant="outline" size="sm" disabled={working} onClick={() => doRestore([r.id], `restore:${r.id}`)} aria-label={t("recycleBin.restore_contact", { name: r.name })}>
                            {busy === `restore:${r.id}` ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />} {t("recycleBin.restore")}
                          </Button>
                          {canPurge && (
                            <Button variant="ghost" size="sm" className="text-red-300" disabled={working} onClick={() => doPurge([r.id], `purge:${r.id}`)} aria-label={t("recycleBin.purge_contact", { name: r.name })}>
                              {busy === `purge:${r.id}` ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {more && (
            <div className="flex justify-center border-t border-line px-5 py-2.5">
              <Button variant="ghost" size="sm" onClick={loadMore} disabled={loadingMore}>
                {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} {t("recycleBin.load_more")}
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
