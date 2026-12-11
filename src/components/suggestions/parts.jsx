import { BRAND } from "@/lib/brand";
import { BadgeCheck, ChevronUp, MessageSquare, Pin, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { categoryLabel, relativeTime, statusMeta } from "@/lib/suggestionModel";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";

export function SuggestionStatus({ status, className }) {
  const m = statusMeta(status);
  return <StatusPill tone={m.tone} className={className}>{m.label}</StatusPill>;
}

/** One vote per person: the arrow with the count. Pressing it again takes the vote back. */
export function VoteButton({ item, onToggle, disabled = false, size = "md" }) {
  const { t } = useTranslation("suggestions");
  const n = Number(item.votes) || 0;
  return (
    <button
      type="button"
      onClick={() => onToggle(item, !item.voted)}
      disabled={disabled}
      aria-pressed={Boolean(item.voted)}
      aria-label={item.voted ? t("shared.vote.remove", { title: item.title, count: n }) : t("shared.vote.add", { title: item.title, count: n })}
      className={cn(
        "flex flex-shrink-0 flex-col items-center rounded-lg border transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        size === "lg" ? "w-14 py-2" : "w-12 py-1.5",
        item.voted ? "border-primary/60 bg-primary/10 text-blue-300" : "border-line bg-surface-2 text-ink-3 hover:border-line-2 hover:text-ink"
      )}
    >
      <ChevronUp className="h-4 w-4" aria-hidden="true" />
      <span className="text-[12.5px] font-semibold tabular-nums">{n}</span>
    </button>
  );
}

/**
 * A keyword. With onClick it is a button (filter by it; `active` = the board is filtered by it), with onRemove it
 * carries a remove cross.
 */
export function TagChip({ tag, count, active = false, onClick, onRemove, className }) {
  const { t } = useTranslation("suggestions");
  const cls = cn(
    "inline-flex h-6 max-w-full items-center gap-1 rounded-full border px-2 text-[11.5px] font-medium leading-4",
    active ? "border-primary/40 bg-primary/15 text-ink" : "border-line-2 bg-surface-2 text-ink-3",
    onClick && !active && "transition-colors hover:bg-surface-3 hover:text-ink",
    className
  );
  const label = (
    <>
      <span className="truncate">{tag}</span>
      {count != null && <span className="tabular-nums text-ink-4">{count}</span>}
    </>
  );
  if (onClick) {
    return (
      <button type="button" aria-pressed={active} aria-label={active ? t("shared.tag.stop_filter", { tag }) : count != null ? t("shared.tag.show_count", { tag, number: count }) : t("shared.tag.show", { tag })} onClick={onClick} className={cls}>
        {label}
        {active && <X aria-hidden="true" className="h-3 w-3" />}
      </button>
    );
  }
  return (
    <span className={cls}>
      {label}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={t("shared.tag.remove", { tag })} className="-mr-1 grid h-4 w-4 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink">
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

export function TeamBadge({ className }) {
  const { t } = useTranslation("suggestions");
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-1.5 text-[11px] font-medium leading-[18px] text-blue-300", className)}>
      <BadgeCheck aria-hidden="true" className="h-3 w-3" /> {t("shared.team_badge", { brand: BRAND.name })}
    </span>
  );
}

/** "2 days ago" with the full date and time on hover. */
export function TimeAgo({ at }) {
  return at ? <time dateTime={at} title={formatDateTime(at)}>{relativeTime(at)}</time> : null;
}

/** "Contacts · Priya · 2 days ago". */
export function MetaLine({ item, className }) {
  const { t } = useTranslation("suggestions");
  return (
    <p className={cn("text-[12px] text-ink-3", className)}>
      {categoryLabel(item.category)} · {item.mine ? t("shared.you") : item.author}
      {item.created_at ? <> · <TimeAgo at={item.created_at} /></> : null}
    </p>
  );
}

/** One post in a list: vote, title (opens it), excerpt, keywords, status. */
export function SuggestionRow({ item, onVote, onOpen, onTag, activeTag, compact = false }) {
  const { t } = useTranslation("suggestions");
  return (
    <li className={cn("flex items-start gap-3 sm:gap-4", compact ? "py-2" : "px-4 py-3.5 sm:px-5")}>
      <VoteButton item={item} onToggle={onVote} disabled={item.hidden || item.merged} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="min-w-0 text-[13.5px] font-medium text-ink">
            <button type="button" onClick={() => onOpen(item)} className="break-words text-left hover:text-blue-300 focus-visible:text-blue-300">{item.title}</button>
          </h3>
          {item.pinned && <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-3"><Pin aria-hidden="true" className="h-3 w-3" /> {t("shared.row.pinned")}</span>}
          {item.hidden && <StatusPill tone="amber">{t("shared.row.hidden")}</StatusPill>}
        </div>
        {!compact && item.body && <p className="mt-0.5 line-clamp-2 whitespace-pre-line break-words text-[12.5px] text-ink-2">{item.body}</p>}
        <MetaLine item={item} className="mt-1" />
        {!compact && item.tags?.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {item.tags.map((tag) => <TagChip key={tag} tag={tag} active={tag === activeTag} onClick={() => onTag(tag)} />)}
          </div>
        )}
      </div>
      <div className="flex flex-shrink-0 flex-col items-end gap-1.5">
        <SuggestionStatus status={item.status} />
        {!compact && (
          <span className="inline-flex items-center gap-1.5 text-[12px] tabular-nums text-ink-3">
            {item.answered && <span className="inline-flex items-center text-blue-300" title={t("shared.row.team_replied", { brand: BRAND.name })}><BadgeCheck aria-hidden="true" className="h-3.5 w-3.5" /><span className="sr-only">{t("shared.row.team_replied", { brand: BRAND.name })}</span></span>}
            <MessageSquare aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /> {item.comment_count}
            <span className="sr-only">{t("shared.row.comments")}</span>
          </span>
        )}
      </div>
    </li>
  );
}

export function SkeletonRows({ count = 4 }) {
  const { t } = useTranslation("suggestions");
  return (
    <SkeletonGroup label={t("shared.loading")}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-start gap-3 border-b border-line px-4 py-3.5 last:border-b-0 sm:gap-4 sm:px-5">
          <Skeleton className="h-12 w-12 flex-shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2.5 pt-1">
            <Skeleton className={cn("h-3", ["w-1/2", "w-2/5", "w-3/5"][i % 3])} />
            <Skeleton className="h-2.5 w-11/12 opacity-60" />
            <Skeleton className="h-2.5 w-1/4 opacity-60" />
          </div>
          <Skeleton className="h-5 w-20 flex-shrink-0 rounded-full" />
        </div>
      ))}
    </SkeletonGroup>
  );
}
