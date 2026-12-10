import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Copy, GitMerge, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Section, EmptyState, Segmented, StatusPill, Pagination } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { findDuplicateGroups, defaultFieldChoices } from "@/lib/crmModel";
import { mergeContacts } from "@/lib/contactsWrite";
import { queryDuplicates } from "@/lib/contactsServer";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";

const nameOf = (c, t) => `${c.first_name || ""} ${c.last_name || ""}`.trim() || t("duplicates.unnamed");
const SHORT_DATE = { year: "numeric", month: "numeric", day: "numeric" };

/**
 * "Possible duplicates": contacts sharing an email or a normalised phone number. Review opens the
 * side-by-side merge dialog; Merge keeps the oldest record with its values (filling blanks from the
 * others) after one confirmation.
 * `large`: the sub-account has too many contacts for the browser; the server finds the groups (the largest 200).
 */
export default function DuplicatesView({ accountId, contacts = [], onReview, onMerged, large = false, version = 0 }) {
  const { t } = useTranslation("contacts");
  const [by, setBy] = useState("any"); // what makes two contacts the same: any (email or phone) | email | phone | name
  const local = useMemo(() => (large ? [] : findDuplicateGroups(contacts, by)), [large, contacts, by]);
  const [remote, setRemote] = useState({ groups: [], total: 0, loading: large, error: "" });
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!large || !accountId) return undefined;
    let alive = true;
    setRemote((p) => ({ ...p, groups: [], loading: true, error: "" }));
    queryDuplicates(accountId, { limit: 200, fresh: reload > 0, by })
      .then((r) => { if (alive) setRemote({ groups: r.groups || [], total: r.total || 0, loading: false, error: "" }); })
      .catch((err) => { if (alive) setRemote((p) => ({ ...p, loading: false, error: err?.message || t("duplicates.lookup_failed") })); });
    return () => { alive = false; };
  }, [large, accountId, version, reload, by]);
  const groups = large ? remote.groups : local;
  const [busyKey, setBusyKey] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const quickMerge = async (group) => {
    const [primary, ...rest] = group.contacts;
    const ok = await confirmAction({
      title: t("duplicates.merge_confirm.title", { count: group.contacts.length, name: nameOf(primary, t) }),
      description: t("duplicates.merge_confirm.body", { count: rest.length, name: nameOf(primary, t) }),
      confirmText: t("duplicates.merge_confirm.confirm"),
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
      toast.success(t("duplicates.merged", { count: group.contacts.length, name: nameOf(primary, t) }));
      if (large) setReload((n) => n + 1);
      onMerged?.();
    } catch (err) {
      console.error("Quick merge failed:", err);
      toast.error(err?.message || t("duplicates.merge_failed"));
    } finally {
      setBusyKey("");
    }
  };

  const visible = groups.slice((page - 1) * pageSize, page * pageSize);

  return (
    <Section
      flush
      title={t("duplicates.title")}
      description={large && remote.total > groups.length
        ? t("duplicates.description_large", { shown: formatNumber(groups.length), total: formatNumber(remote.total) })
        : t("duplicates.description")}
    >
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-2.5">
        <span className="text-[12.5px] text-ink-3">{t("duplicates.find_by")}</span>
        <Segmented
          value={by}
          onChange={(v) => { setBy(v); setPage(1); }}
          items={["any", "email", "phone", "name"].map((key) => ({ key, label: t(`duplicates.by.${key}`) }))}
        />
      </div>
      {large && remote.error ? (
        <div className="border-t border-line">
          <EmptyState icon={Copy} title={t("duplicates.error_title")} body={remote.error} action={<Button variant="outline" size="sm" onClick={() => setReload((n) => n + 1)}>{t("duplicates.try_again")}</Button>} />
        </div>
      ) : large && remote.loading && !groups.length ? (
        <p className="flex items-center justify-center gap-2 border-t border-line px-5 py-12 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("duplicates.comparing")}
        </p>
      ) : groups.length === 0 ? (
        <div className="border-t border-line">
          <EmptyState icon={Copy} title={t("duplicates.empty.title")} body={t(`duplicates.empty.${by === "any" ? "body" : `body_${by}`}`)} />
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line border-t border-line">
            {visible.map((g) => (
              <li key={g.key} className="flex flex-wrap items-start gap-4 px-5 py-3.5">
                <div className="min-w-0 flex-1">
                  <div className="mb-2 flex items-center gap-2">
                    <StatusPill tone="amber">{g.reason}</StatusPill>
                    <span className="text-[12.5px] text-ink-3 tabular-nums">{t("duplicates.group_size", { count: g.size || g.contacts.length, formatted: formatNumber(g.size || g.contacts.length) })}</span>
                  </div>
                  <ul className="space-y-1">
                    {g.contacts.map((c, i) => (
                      <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px]">
                        <span className="font-medium text-ink">{nameOf(c, t)}</span>
                        {i === 0 && <span className="text-[11.5px] text-ink-4">{t("duplicates.oldest")}</span>}
                        {c.email && <span className="text-ink-3">{c.email}</span>}
                        {c.phone && <span className="text-ink-3 tabular-nums">{c.phone}</span>}
                        {c.created_date && <span className="text-[12px] text-ink-4 tabular-nums">{t("duplicates.added", { date: formatDate(c.created_date, SHORT_DATE) })}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => onReview?.(g.contacts)} disabled={busyKey === g.key}>
                    {t("duplicates.review")}
                  </Button>
                  <Button size="sm" onClick={() => quickMerge(g)} disabled={Boolean(busyKey)}>
                    {busyKey === g.key ? <Loader2 aria-hidden="true" className="animate-spin" /> : <GitMerge aria-hidden="true" />}
                    {busyKey === g.key ? t("duplicates.merging") : t("duplicates.merge")}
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
