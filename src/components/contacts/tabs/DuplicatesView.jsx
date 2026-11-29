import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Copy, GitMerge, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, EmptyState, StatusPill, Pagination } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { findDuplicateGroups, defaultFieldChoices } from "@/lib/crmModel";
import { mergeContacts } from "@/lib/contactsWrite";
import { queryDuplicates } from "@/lib/contactsServer";

const nameOf = (c) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || "Unnamed contact";

/**
 * "Possible duplicates": contacts sharing an email or a normalised phone number. Review opens the
 * side-by-side merge dialog; Merge keeps the oldest record with its values (filling blanks from the
 * others) after one confirmation.
 * `large`: the sub-account has too many contacts for the browser; the server finds the groups (the largest 200).
 */
export default function DuplicatesView({ accountId, contacts = [], onReview, onMerged, large = false, version = 0 }) {
  const local = useMemo(() => (large ? [] : findDuplicateGroups(contacts)), [large, contacts]);
  const [remote, setRemote] = useState({ groups: [], total: 0, loading: large, error: "" });
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!large || !accountId) return undefined;
    let alive = true;
    setRemote((p) => ({ ...p, loading: true, error: "" }));
    queryDuplicates(accountId, { limit: 200, fresh: reload > 0 })
      .then((r) => { if (alive) setRemote({ groups: r.groups || [], total: r.total || 0, loading: false, error: "" }); })
      .catch((err) => { if (alive) setRemote((p) => ({ ...p, loading: false, error: err?.message || "The duplicates could not be looked up." })); });
    return () => { alive = false; };
  }, [large, accountId, version, reload]);
  const groups = large ? remote.groups : local;
  const [busyKey, setBusyKey] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const quickMerge = async (group) => {
    const [primary, ...rest] = group.contacts;
    const ok = await confirmAction({
      title: `Merge ${group.contacts.length} contacts into ${nameOf(primary)}?`,
      description: `${nameOf(primary)} (the oldest record) is kept. Empty fields are filled from the others, tags are combined and all history moves to it. The other ${rest.length === 1 ? "record is" : `${rest.length} records are`} deleted. This cannot be undone.`,
      confirmText: "Merge Contacts",
      tone: "default"
    });
    if (!ok) return;
    setBusyKey(group.key);
    try {
      const customKeys = Array.from(new Set(group.contacts.flatMap((c) => Object.keys(c.custom_fields || {}))));
      await mergeContacts({
        accountId,
        primaryId: primary.id,
        duplicateIds: rest.map((c) => c.id),
        fieldChoices: defaultFieldChoices(group.contacts, primary.id, customKeys)
      });
      toast.success(`Merged ${group.contacts.length} contacts into ${nameOf(primary)}`);
      if (large) setReload((n) => n + 1);
      onMerged?.();
    } catch (err) {
      console.error("Quick merge failed:", err);
      toast.error(err?.message || "Could not merge the contacts.");
    } finally {
      setBusyKey("");
    }
  };

  const visible = groups.slice((page - 1) * pageSize, page * pageSize);

  return (
    <Section
      flush
      title="Possible Duplicates"
      description={large && remote.total > groups.length
        ? `Contacts that share an email address or phone number. The ${groups.length.toLocaleString()} largest of ${remote.total.toLocaleString()} groups are listed; merge these to see more.`
        : "Contacts that share an email address or phone number. Review a group to choose which values to keep."}
    >
      {large && remote.error ? (
        <div className="border-t border-line">
          <EmptyState icon={Copy} title="Duplicates could not be looked up" body={remote.error} action={<Button variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>Try Again</Button>} />
        </div>
      ) : large && remote.loading && !groups.length ? (
        <p className="flex items-center justify-center gap-2 border-t border-line px-5 py-12 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> Comparing every contact…
        </p>
      ) : groups.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState icon={Copy} title="No Duplicates Found" body="No two contacts in this sub-account share an email address or phone number." />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line border-t border-line">
            {visible.map((g) => (
              <li key={g.key} className="flex flex-wrap items-start gap-4 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex items-center gap-2">
                    <StatusPill tone="amber">{g.reason}</StatusPill>
                    <span className="text-[12.5px] text-ink-3 tabular-nums">{(g.size || g.contacts.length).toLocaleString()} contacts</span>
                  </div>
                  <ul className="space-y-1">
                    {g.contacts.map((c, i) => (
                      <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px]">
                        <span className="font-medium text-ink">{nameOf(c)}</span>
                        {i === 0 && <span className="text-[11.5px] text-ink-4">oldest</span>}
                        {c.email && <span className="text-ink-3">{c.email}</span>}
                        {c.phone && <span className="text-ink-3 tabular-nums">{c.phone}</span>}
                        {c.created_date && <span className="text-[12px] text-ink-4 tabular-nums">Added {new Date(c.created_date).toLocaleDateString()}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => onReview?.(g.contacts)} disabled={busyKey === g.key}>
                    Review
                  </Button>
                  <Button size="sm" onClick={() => quickMerge(g)} disabled={Boolean(busyKey)}>
                    {busyKey === g.key ? <Loader2 aria-hidden="true" className="animate-spin" /> : <GitMerge aria-hidden="true" />}
                    {busyKey === g.key ? "Merging…" : "Merge"}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <Pagination
            className="border-t border-line px-5 py-2.5"
            page={page}
            pageSize={pageSize}
            total={groups.length}
            onPageChange={setPage}
            onPageSizeChange={(n) => { setPageSize(n); setPage(1); }}
          />
        </>
      )}
    </Section>
  );
}
