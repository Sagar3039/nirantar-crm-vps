import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRightLeft, CircleDot, History, Plus, Trophy, XCircle, PencilLine } from "lucide-react";
import { EmptyState } from "@/components/app/kit";
import { sortNewestFirst } from "./opportunityForm";
import { pgDealActivity } from "@/lib/opportunitiesApi";
import { SkeletonList } from "@/components/ui/skeleton";
import { TabError, formatWhen, errorText } from "./shared";
import { useTranslation } from "@/i18n/react";

const iconFor = (a) => {
  const t = String(a.title || "").toLowerCase();
  if (a._created || t.startsWith("new opportunity")) return Plus;
  if (t.includes("moved")) return ArrowRightLeft;
  if (t.includes("won")) return Trophy;
  if (t.includes("lost") || t.includes("abandon")) return XCircle;
  if (t.includes("updated") || t.includes("edited")) return PencilLine;
  return CircleDot;
};

/**
 * What happened to this opportunity, newest first: the Activity entries logged with its deal_id (created, moved,
 * won / lost, edited) plus a "created" line from the deal itself when no entry recorded it.
 */
export default function ActivityTab({ accountId, deal }) {
  const { t } = useTranslation("pipeline");
  const dealId = deal?.id || null;
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!dealId || !accountId) return;
    setError("");
    setItems(null);
    try {
      setItems(await pgDealActivity(accountId, dealId));
    } catch (err) {
      setItems([]);
      setError(errorText(err, "Activity could not be loaded."));
    }
  }, [dealId, accountId]);

  useEffect(() => { load(); }, [load]);

  const list = useMemo(() => {
    if (!items) return null;
    const out = [...items];
    const createdAt = deal?.created_at || deal?.created_date;
    if (createdAt && !out.some((a) => String(a.title || "").toLowerCase().startsWith("new opportunity"))) {
      out.push({ id: "__created", _created: true, title: t("modal.activity.created"), description: deal?.created_by_name ? t("modal.activity.by", { name: deal.created_by_name }) : "", created_date: createdAt });
    }
    return sortNewestFirst(out);
  }, [items, deal, t]);

  if (error && !list?.length) return <TabError message={error} onRetry={load} />;
  if (list === null) return <SkeletonList rows={4} dense divided={false} label={t("modal.activity.loading")} className="-mx-3" />;
  if (list.length === 0) {
    return <EmptyState compact icon={History} title={t("modal.activity.empty_title")} body={t("modal.activity.empty_body")} />;
  }

  return (
    <div className="space-y-3">
      {error && <TabError message={error} onRetry={load} />}
      <ol className="relative" aria-label={t("modal.activity.list_label")}>
        {list.map((a, i) => {
          const Icon = iconFor(a);
          const last = i === list.length - 1;
          return (
            <li key={a.id} className="relative flex gap-3 pb-4">
              {!last && <span aria-hidden="true" className="absolute bottom-0 left-[13px] top-8 w-px bg-line" />}
              <span aria-hidden="true" className="relative z-[1] grid h-7 w-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-2">
                <Icon className="h-3.5 w-3.5 text-ink-3" />
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <p className="text-[13px] font-medium text-ink">{a.title || t("modal.activity.update")}</p>
                  <time className="shrink-0 text-[12px] tabular-nums text-ink-3" dateTime={a.created_date || undefined}>{formatWhen(a.created_date)}</time>
                </div>
                {a.description && <p className="mt-0.5 whitespace-pre-wrap text-[12.5px] leading-5 text-ink-2">{a.description}</p>}
                {(a.owner_name || a.owner_email) && <p className="mt-0.5 text-[12px] text-ink-4">{t("modal.activity.by", { name: a.owner_name || a.owner_email })}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
