import { BRAND } from "@/lib/brand";
import { BadgeCheck, ChevronUp, MessageSquare, Pin, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import { labelOf, relativeTime, statusMeta } from "@/lib/suggestionModel";

export function SuggestionStatus({ status, className }) {
  const m = statusMeta(status);
  return <StatusPill tone={m.tone} className={className}>{m.label}</StatusPill>;
}

/** One vote per person: the arrow with the count. Pressing it again takes the vote back. */
export function VoteButton({ item, onToggle, disabled = false, size = "md" }) {
  const n = Number(item.votes) || 0;
  return (
    <button
      type="button"
      onClick={() => onToggle(item, !item.voted)}
      disabled={disabled}
      aria-pressed={Boolean(item.voted)}
      aria-label={`${item.voted ? "Remove your vote for" : "Vote for"} ${item.title}, ${n} vote${n === 1 ? "" : "s"}`}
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
      <button type="button" aria-pressed={active} aria-label={active ? `Stop filtering by ${tag}` : `Show suggestions about ${tag}${count != null ? `, ${count}` : ""}`} onClick={onClick} className={cls}>
        {label}
        {active && <X aria-hidden="true" className="h-3 w-3" />}
      </button>
    );
  }
  return (
    <span className={cls}>
      {label}
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove keyword ${tag}`} className="-mr-1 grid h-4 w-4 place-items-center rounded-full text-ink-4 hover:bg-surface-4 hover:text-ink">
          <X aria-hidden="true" className="h-3 w-3" />
        </button>
      )}
    </span>
  );
}

export function TeamBadge({ className }) {
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/10 px-1.5 text-[11px] font-medium leading-[18px] text-blue-300", className)}>
      <BadgeCheck aria-hidden="true" className="h-3 w-3" /> {BRAND.name} team
    </span>
  );
}

/** "Contacts · Priya · 2 days ago". */
export function MetaLine({ item, className }) {
  return (
    <p className={cn("text-[12px] text-ink-3", className)}>
      {labelOf(item.category)} · {item.mine ? "You" : item.author}
      {item.created_at ? <> · <time dateTime={item.created_at} title={new Date(item.created_at).toLocaleString()}>{relativeTime(item.created_at)}</time></> : null}
    </p>
  );
}

/** One post in a list: vote, title (opens it), excerpt, keywords, status. */
export function SuggestionRow({ item, onVote, onOpen, onTag, activeTag, compact = false }) {
  return (
    <li className={cn("flex items-start gap-3 sm:gap-4", compact ? "py-2" : "px-4 py-3.5 sm:px-5")}>
      <VoteButton item={item} onToggle={onVote} disabled={item.hidden || item.merged} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="min-w-0 text-[13.5px] font-medium text-ink">
            <button type="button" onClick={() => onOpen(item)} className="break-words text-left hover:text-blue-300 focus-visible:text-blue-300">{item.title}</button>
          </h3>
          {item.pinned && <span className="inline-flex items-center gap-1 text-[11.5px] text-ink-3"><Pin aria-hidden="true" className="h-3 w-3" /> Pinned</span>}
          {item.hidden && <StatusPill tone="amber">Hidden by the team</StatusPill>}
        </div>
        {!compact && item.body && <p className="mt-0.5 line-clamp-2 whitespace-pre-line break-words text-[12.5px] text-ink-2">{item.body}</p>}
        <MetaLine item={item} className="mt-1" />
        {!compact && item.tags?.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {item.tags.map((t) => <TagChip key={t} tag={t} active={t === activeTag} onClick={() => onTag(t)} />)}
          </div>
        )}
      </div>
      <div className="flex flex-shrink-0 flex-col items-end gap-1.5">
        <SuggestionStatus status={item.status} />
        {!compact && (
          <span className="inline-flex items-center gap-1.5 text-[12px] tabular-nums text-ink-3">
            {item.answered && <span className="inline-flex items-center text-blue-300" title={`The ${BRAND.name} team replied`}><BadgeCheck aria-hidden="true" className="h-3.5 w-3.5" /><span className="sr-only">The {BRAND.name} team replied</span></span>}
            <MessageSquare aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" /> {item.comment_count}
            <span className="sr-only">comments</span>
          </span>
        )}
      </div>
    </li>
  );
}

export function SkeletonRows({ count = 4 }) {
  return (
    <div className="divide-y divide-line" role="status" aria-label="Loading suggestions…">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-4">
          <div className="h-12 w-12 animate-pulse rounded-lg bg-surface-3" />
          <div className="flex-1 space-y-2">
            <div className="h-3 w-2/3 animate-pulse rounded bg-surface-3" />
            <div className="h-3 w-1/3 animate-pulse rounded bg-surface-3" />
          </div>
        </div>
      ))}
    </div>
  );
}
