import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Loader2, RotateCcw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, SearchInput, Section, StatusPill, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { emptyRecycleBin, listRecycleBin, purgeContacts, restoreBulkDelete, restoreContacts } from "@/lib/recycleBinApi";
import { RETENTION_DAYS, deletedByLabel, recycleBinPath, restoreMessage, timeLeft } from "@/lib/recycleBinModel";
import { cn } from "@/lib/utils";

const PAGE = 50;
const when = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";
};
const count = (n, one, many) => `${Number(n || 0).toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/**
 * Contacts > Recycle Bin (also in Settings > Export & Delete Data). Deleted contacts are kept RETENTION_DAYS days:
 * restore one, the selected ones or everything a bulk delete removed (`bulkActionId`, from the Bulk Actions log), or -
 * admins only (`canPurge`) - delete them forever or empty the bin. The server checks every permission again.
 * `onRestored()`: contacts came back (the page reloads its list).
 * `embedded`: shown inside Settings (links to the Contacts page tab instead of filtering by bulk action).
 */
export default function RecycleBinView({ accountId, canPurge = false, bulkActionId = "", onClearBulk, onRestored, embedded = false }) {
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
  const [progress, setProgress] = useState("");
  const [reload, setReload] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(t);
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
      .catch((err) => { if (mine === seq.current) setError(err?.message || "The Recycle Bin could not be loaded."); })
      .finally(() => { if (mine === seq.current) setLoading(false); });
    return undefined;
  }, [accountId, q, bulkActionId, reload]);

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
      toast.error(err?.message || "More contacts could not be loaded.");
    } finally {
      setLoadingMore(false);
    }
  };

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const drop = (ids) => {
    const gone = new Set(ids);
    setRows((prev) => prev.filter((r) => !gone.has(r.id)));
    setSelected((prev) => new Set([...prev].filter((id) => !gone.has(id))));
    setTotal((t) => (Number.isFinite(t) ? Math.max(0, t - ids.length) : t));
  };

  const doRestore = async (ids, key) => {
    setBusy(key);
    setProgress("");
    try {
      const r = await restoreContacts(accountId, ids, (done, all) => { if (all > 100) setProgress(`${done.toLocaleString("en-IN")} of ${all.toLocaleString("en-IN")}`); });
      const m = restoreMessage(r);
      (m.ok ? toast.success : toast.error)(m.text);
      drop(ids);
      if (r.restored) onRestored?.();
    } catch (err) {
      toast.error(err?.message || "The contacts could not be restored.");
      refresh();
    } finally {
      setBusy("");
      setProgress("");
    }
  };

  const doPurge = async (ids, key) => {
    const one = ids.length === 1 ? rows.find((r) => r.id === ids[0]) : null;
    const ok = await confirmAction({
      title: one ? `Delete ${one.name} forever?` : `Delete ${count(ids.length, "contact", "contacts")} forever?`,
      description: "They are removed from the Recycle Bin and can never be restored. Their conversations, notes and opportunities stay, without a contact.",
      confirmText: "Delete Forever",
      tone: "danger",
    });
    if (!ok) return;
    setBusy(key);
    try {
      const r = await purgeContacts(accountId, ids, (done, all) => { if (all > 100) setProgress(`${done.toLocaleString("en-IN")} of ${all.toLocaleString("en-IN")}`); });
      toast.success(`Deleted ${count(r.deleted, "contact", "contacts")} forever.`);
      drop(ids);
    } catch (err) {
      toast.error(err?.message || "The contacts could not be deleted.");
      refresh();
    } finally {
      setBusy("");
      setProgress("");
    }
  };

  const doEmpty = async () => {
    const ok = await confirmAction({
      title: "Empty the Recycle Bin?",
      description: `Every contact in the Recycle Bin${Number.isFinite(total) ? ` (${count(total, "contact", "contacts")})` : ""} is deleted forever. This cannot be undone.`,
      confirmText: "Empty Recycle Bin",
      tone: "danger",
      typeToConfirm: "EMPTY",
    });
    if (!ok) return;
    setBusy("empty");
    try {
      const r = await emptyRecycleBin(accountId, (done) => setProgress(`${done.toLocaleString("en-IN")} deleted`));
      toast.success(`Emptied the Recycle Bin: ${count(r.deleted, "contact", "contacts")} deleted forever.`);
    } catch (err) {
      toast.error(err?.message || "The Recycle Bin could not be emptied.");
    } finally {
      setBusy("");
      setProgress("");
      refresh();
    }
  };

  const doRestoreBulk = async () => {
    const ok = await confirmAction({
      title: "Restore every contact from this bulk delete?",
      description: "All contacts this bulk action deleted that are still in the Recycle Bin come back, with their conversations, notes, tasks and opportunities. Workflows that start on new contacts do not run for them.",
      confirmText: "Restore All",
      tone: "default",
    });
    if (!ok) return;
    setBusy("bulk");
    try {
      const r = await restoreBulkDelete(accountId, bulkActionId, (done) => setProgress(`${done.toLocaleString("en-IN")} restored`));
      const m = restoreMessage(r);
      (m.ok ? toast.success : toast.error)(m.text);
      if (r.restored) onRestored?.();
    } catch (err) {
      toast.error(err?.message || "The contacts could not be restored.");
    } finally {
      setBusy("");
      setProgress("");
      refresh();
    }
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
  const working = Boolean(busy);
  const bulkTitle = bulkActionId ? rows.find((r) => r.bulk_action_title)?.bulk_action_title || "" : "";

  const description = bulkActionId
    ? `Contacts deleted by ${bulkTitle ? `"${bulkTitle}"` : "this bulk action"} that are still in the Recycle Bin.`
    : `Deleted contacts stay here for ${RETENTION_DAYS} days. Restoring one brings back its conversations, notes, tasks and opportunities.`;

  return (
    <Section
      flush
      title={embedded ? "Recycle Bin" : bulkActionId ? "Recycle Bin: Bulk Delete" : "Recycle Bin"}
      description={description}
      actions={(
        <div className="flex flex-wrap items-center gap-2">
          {embedded && <Button asChild variant="outline" size="sm"><Link to={recycleBinPath(accountId)}>Open in Contacts</Link></Button>}
          {canPurge && !bulkActionId && (
            <Button variant="outline" size="sm" className="text-red-300" disabled={working || !rows.length} onClick={doEmpty}>
              {busy === "empty" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
              {busy === "empty" ? `Emptying… ${progress}` : "Empty Recycle Bin"}
            </Button>
          )}
        </div>
      )}
    >
      <div className="border-t border-line px-5 py-3">
        <Toolbar className="justify-between">
          {bulkActionId ? (
            <div className="flex flex-wrap items-center gap-2">
              <StatusPill tone="blue">{bulkTitle ? `Bulk action "${bulkTitle}"` : "One bulk delete"}</StatusPill>
              {onClearBulk && (
                <Button variant="ghost" size="sm" onClick={onClearBulk}><X aria-hidden="true" /> Show Everything</Button>
              )}
            </div>
          ) : (
            <SearchInput value={search} onChange={setSearch} placeholder="Search name, email or phone…" className="w-full max-w-[320px]" />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {Number.isFinite(total) && <span className="text-[12.5px] text-ink-3 tabular-nums">{count(total, "contact", "contacts")}</span>}
            {bulkActionId && rows.length > 0 && (
              <Button size="sm" disabled={working} onClick={doRestoreBulk}>
                {busy === "bulk" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
                {busy === "bulk" ? `Restoring… ${progress}` : `Restore All${Number.isFinite(total) ? ` ${total.toLocaleString("en-IN")}` : ""}`}
              </Button>
            )}
          </div>
        </Toolbar>
        {chosen.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2" role="region" aria-label="Selected contacts">
            <span className="text-[12.5px] font-medium text-ink">{count(chosen.length, "contact", "contacts")} selected</span>
            <Button size="sm" disabled={working} onClick={() => doRestore(chosen, "restore")}>
              {busy === "restore" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />}
              {busy === "restore" ? `Restoring… ${progress}` : "Restore Selected"}
            </Button>
            {canPurge && (
              <Button variant="outline" size="sm" className="text-red-300" disabled={working} onClick={() => doPurge(chosen, "purge")}>
                {busy === "purge" ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Trash2 aria-hidden="true" />}
                {busy === "purge" ? `Deleting… ${progress}` : "Delete Forever"}
              </Button>
            )}
            <Button variant="ghost" size="sm" disabled={working} onClick={() => setSelected(new Set())}>Clear</Button>
          </div>
        )}
      </div>

      {error ? (
        <div className="border-t border-line">
          <EmptyState icon={Trash2} title="The Recycle Bin could not be loaded" body={error} action={<Button variant="outline" size="sm" onClick={refresh}>Try Again</Button>} />
        </div>
      ) : loading && !rows.length ? (
        <p className="flex items-center justify-center gap-2 border-t border-line px-5 py-12 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Loading the Recycle Bin…
        </p>
      ) : rows.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState
            icon={Trash2}
            title={q ? "No Deleted Contacts Match" : bulkActionId ? "Nothing Left to Restore" : "The Recycle Bin Is Empty"}
            body={q
              ? "Search looks at the start of the name, the email address or the phone number."
              : bulkActionId
                ? "None of the contacts this bulk action deleted are in the Recycle Bin: they were restored, deleted forever, are older than 30 days, or were deleted before the Recycle Bin existed."
                : `Contacts you delete stay here for ${RETENTION_DAYS} days, so you can bring them back.`}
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
                      aria-label={allSelected ? "Unselect all shown contacts" : "Select all shown contacts"}
                      disabled={working}
                    />
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">Contact</th>
                  <th scope="col" className="px-3 py-2 font-medium">Deleted By</th>
                  <th scope="col" className="px-3 py-2 font-medium">Deleted</th>
                  <th scope="col" className="px-3 py-2 font-medium">Time Left</th>
                  <th scope="col" className="px-3 py-2 text-right font-medium"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => {
                  const left = timeLeft(r.days_left);
                  return (
                    <tr key={r.id} className={cn("align-top", selected.has(r.id) && "bg-primary/5")}>
                      <td className="px-4 py-3">
                        <Checkbox checked={selected.has(r.id)} onCheckedChange={() => toggle(r.id)} aria-label={`Select ${r.name}`} disabled={working} />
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
                          <Button variant="outline" size="sm" disabled={working} onClick={() => doRestore([r.id], `restore:${r.id}`)} aria-label={`Restore ${r.name}`}>
                            {busy === `restore:${r.id}` ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RotateCcw aria-hidden="true" />} Restore
                          </Button>
                          {canPurge && (
                            <Button variant="ghost" size="sm" className="text-red-300" disabled={working} onClick={() => doPurge([r.id], `purge:${r.id}`)} aria-label={`Delete ${r.name} forever`}>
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
                {loadingMore && <Loader2 aria-hidden="true" className="animate-spin" />} Load More
              </Button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}
