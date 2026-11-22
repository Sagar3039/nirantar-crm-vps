/**
 * The planner's main view: Month / Week / List of the sub-account's posts in its time zone, with the Drafts /
 * Scheduled / Published / Failed tabs, and the post detail panel (status per account with links and reasons, retry,
 * edit, duplicate, delete). Recurring series show their upcoming occurrences on the calendar (marked "Recurring").
 */
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, RefreshCw, Pencil, Copy, Trash2, Repeat, Clock, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { EmptyState, StatusPill, Segmented } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { NetworkGlyph, AccountAvatar } from "./NetworkIcon";
import {
  RULES, STATUS_META, TARGET_META, TABS, postsForTab, tabCounts, postTime, groupByDay, monthGrid, weekDays, zonedParts,
  zonedTimeToUtc, recurringGhosts, postNetworks, postTitle, formatWhen, formatTime, zoneLabel, describeRecurrence, mediaKind,
} from "./socialModel";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function PostChip({ post, tz, onOpen, compact }) {
  const meta = STATUS_META[post.status] || STATUS_META.draft;
  const t = postTime(post);
  const dot = { neutral: "bg-ink-4", blue: "bg-blue-400", green: "bg-emerald-400", amber: "bg-amber-400", red: "bg-red-400" }[meta.tone];
  return (
    <button
      type="button"
      onClick={() => onOpen(post)}
      title={`${postTitle(post)} (${post.ghost ? "Recurring" : meta.label})`}
      className={cn("flex w-full min-w-0 items-center gap-1.5 rounded-md border border-line-2 bg-surface-3 px-1.5 py-[3px] text-left text-[11.5px] text-ink-2 transition-colors hover:bg-surface-4", post.ghost && "border-dashed opacity-80")}
    >
      <span aria-hidden="true" className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} />
      {t !== null && <span className="shrink-0 tabular-nums text-ink-3">{formatTime(t, tz)}</span>}
      {!compact && (
        <span className="flex shrink-0 items-center gap-0.5">
          {postNetworks(post).slice(0, 3).map((n) => <NetworkGlyph key={n} network={n} className="h-3 w-3" />)}
        </span>
      )}
      <span className="min-w-0 truncate">{postTitle(post)}</span>
      {post.ghost && <Repeat aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-4" />}
    </button>
  );
}

export function PostDetail({ post, tz, accounts, can, onClose, onEdit, onDuplicate, onDelete, onRetry, busy }) {
  if (!post) return null;
  const meta = STATUS_META[post.status] || STATUS_META.draft;
  const targets = Object.entries(post.targets || {});
  const failed = targets.filter(([, t]) => t.status === "failed");
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const editable = ["draft", "scheduled", "failed", "queued", "recurring", "used"].includes(post.status) && !post.ghost;
  const t = postTime(post);
  return (
    <Sheet open={Boolean(post)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-[520px]">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2 pr-6">
            <StatusPill tone={post.ghost ? "blue" : meta.tone}>{post.ghost ? "Recurring" : meta.label}</StatusPill>
            <span className="truncate text-[15px]">{post.ghost ? "Upcoming occurrence" : "Post"}</span>
          </SheetTitle>
          <SheetDescription>
            {t !== null ? `${post.status === "published" || post.status === "partial" ? "Published" : post.status === "draft" ? "Planned for" : post.status === "failed" ? "Was due" : "Goes out"} ${formatWhen(t, tz)} ${zoneLabel(tz, t)}` : "Not scheduled"}
            {post.source && post.source !== "composer" ? ` · from ${{ csv: "a CSV import", evergreen: "the Evergreen queue", recurring: "a Recurring Post", rss: "an RSS feed" }[post.source] || post.source}` : ""}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-4">
          {post.recurrence && (
            <p className="flex items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-[12.5px] text-ink-2">
              <Repeat aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" />{describeRecurrence(post.recurrence)} ({zoneLabel(tz)})
            </p>
          )}
          {post.draft_note && <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">{post.draft_note}</p>}
          {post.text && <p className="whitespace-pre-wrap break-words text-[13.5px] leading-6 text-ink-2">{post.text}</p>}
          {post.media?.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {post.media.map((m, i) => (
                <div key={`${m.url}-${i}`} className="aspect-square overflow-hidden rounded-lg border border-line bg-surface-3">
                  {mediaKind(m) === "video" ? <video src={m.url} muted preload="metadata" className="h-full w-full object-cover" /> : <img src={m.url} alt={m.alt || ""} className="h-full w-full object-cover" />}
                </div>
              ))}
            </div>
          )}
          {post.link && <a href={post.link} target="_blank" rel="noreferrer" className="block truncate text-[12.5px] text-blue-300 hover:underline">{post.link}</a>}

          {targets.length > 0 && (
            <div>
              <p className="mb-2 text-[12.5px] font-medium text-ink-2">Accounts</p>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {targets.map(([id, tg]) => {
                  const tm = TARGET_META[tg.status] || TARGET_META.pending;
                  const acc = byId.get(id) || { name: tg.account_name, network: tg.network, avatar_url: tg.avatar_url };
                  return (
                    <li key={id} className="px-3 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <AccountAvatar account={acc} size={28} />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-ink">{acc.name || tg.account_name}</p>
                          <p className="text-[11.5px] text-ink-3">{RULES[tg.network]?.label}</p>
                        </div>
                        <StatusPill tone={tm.tone}>{tm.label}</StatusPill>
                      </div>
                      {tg.status === "published" && tg.permalink && (
                        <a href={tg.permalink} target="_blank" rel="noreferrer" className="mt-1.5 inline-flex items-center gap-1 text-[12px] text-blue-300 hover:underline">
                          <ExternalLink aria-hidden="true" className="h-3 w-3" />View on {RULES[tg.network]?.label}
                        </a>
                      )}
                      {tg.note && <p className="mt-1.5 text-[12px] text-amber-200">{tg.note}</p>}
                      {tg.comment_status === "failed" && <p className="mt-1.5 text-[12px] text-amber-200">First comment not posted: {tg.comment_error}</p>}
                      {(tg.status === "failed" || tg.status === "retrying") && tg.error && (
                        <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-5 text-red-300">
                          <TriangleAlert aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />{tg.error}
                        </p>
                      )}
                      {tg.status === "retrying" && tg.next_ms && <p className="mt-1 flex items-center gap-1 text-[11.5px] text-ink-3"><Clock aria-hidden="true" className="h-3 w-3" />Next try {formatWhen(tg.next_ms, tz, { year: false })}</p>}
                      {tg.status === "processing" && <p className="mt-1 text-[11.5px] text-ink-3">{RULES[tg.network]?.label} is processing the upload.</p>}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-line pt-4">
            {failed.length > 0 && can.edit && (
              <Button type="button" size="sm" disabled={busy} onClick={() => onRetry(post)}><RefreshCw aria-hidden="true" />Retry Failed ({failed.length})</Button>
            )}
            {editable && can.edit && <Button type="button" size="sm" variant="outline" onClick={() => onEdit(post)}><Pencil aria-hidden="true" />Edit</Button>}
            {can.create && <Button type="button" size="sm" variant="outline" onClick={() => onDuplicate(post.ghost ? { ...post, id: post.series_id } : post)}><Copy aria-hidden="true" />Duplicate</Button>}
            {can.delete && !post.ghost && post.status !== "publishing" && (
              <Button type="button" size="sm" variant="ghost" className="text-red-300 hover:text-red-200" disabled={busy} onClick={() => onDelete(post)}><Trash2 aria-hidden="true" />Delete</Button>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default function SocialCalendar({ posts, tz, onOpen, onCreateAt, canCreate, now = Date.now() }) {
  const [view, setView] = useState("month");
  const [tab, setTab] = useState("all");
  const start = zonedParts(now, tz);
  const [anchor, setAnchor] = useState({ year: start.year, month: start.month, day: start.day });

  const counts = useMemo(() => tabCounts(posts), [posts]);
  const visible = useMemo(() => postsForTab(posts, tab), [posts, tab]);

  const range = useMemo(() => {
    if (view === "week") {
      const days = weekDays(zonedTimeToUtc(anchor.year, anchor.month, anchor.day, 12, 0, tz), tz, now);
      const from = zonedTimeToUtc(days[0].year, days[0].month, days[0].day, 0, 0, tz);
      return { days, from, to: from + 7 * 86400000 };
    }
    const grid = monthGrid(anchor.year, anchor.month, tz, now);
    const [fy, fm, fd] = grid[0].key.split("-").map(Number);
    const from = zonedTimeToUtc(fy, fm, fd, 0, 0, tz);
    return { grid, from, to: from + grid.length * 86400000 };
  }, [view, anchor, tz, now]);

  const withGhosts = useMemo(() => {
    if (view === "list" || !["all", "scheduled"].includes(tab)) return visible;
    return [...visible, ...recurringGhosts(posts, range.from, range.to, tz)];
  }, [view, tab, visible, posts, range, tz]);
  const byDay = useMemo(() => groupByDay(withGhosts.filter((p) => p.status !== "recurring" && p.status !== "ended"), tz), [withGhosts, tz]);

  const shift = (dir) => setAnchor((a) => {
    if (view === "week") {
      const d = new Date(Date.UTC(a.year, a.month - 1, a.day + dir * 7));
      return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
    }
    const d = new Date(Date.UTC(a.year, a.month - 1 + dir, 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: 1 };
  });
  const title = view === "week" && range.days
    ? `${MONTHS[range.days[0].month - 1].slice(0, 3)} ${range.days[0].day} – ${MONTHS[range.days[6].month - 1].slice(0, 3)} ${range.days[6].day}, ${range.days[6].year}`
    : `${MONTHS[anchor.month - 1]} ${anchor.year}`;

  const listRows = useMemo(() => {
    const rows = [...visible].sort((a, b) => (postTime(b) ?? 0) - (postTime(a) ?? 0));
    if (tab === "scheduled") rows.reverse();
    return rows;
  }, [visible, tab]);

  return (
    <section className="panel overflow-hidden" aria-label="Social posts">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <nav role="tablist" aria-label="Post status" className="flex flex-wrap items-center gap-1">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              className={cn("h-8 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors", tab === t.key ? "bg-surface-4 text-ink" : "text-ink-3 hover:text-ink")}
            >
              {t.label}
              <span className="ml-1.5 tabular-nums text-ink-4">{counts[t.key]}</span>
            </button>
          ))}
        </nav>
        <div className="ml-auto">
          <Segmented aria-label="Calendar view" items={[{ key: "month", label: "Month" }, { key: "week", label: "Week" }, { key: "list", label: "List" }]} value={view} onChange={setView} />
        </div>
      </div>

      {view !== "list" && (
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={view === "week" ? "Previous week" : "Previous month"} onClick={() => shift(-1)}><ChevronLeft aria-hidden="true" /></Button>
          <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={view === "week" ? "Next week" : "Next month"} onClick={() => shift(1)}><ChevronRight aria-hidden="true" /></Button>
          <h3 className="text-[14px] font-semibold text-ink" aria-live="polite">{title}</h3>
          <span className="text-[12px] text-ink-3">{zoneLabel(tz)}</span>
          <Button variant="outline" size="sm" className="ml-auto h-7" onClick={() => setAnchor({ year: start.year, month: start.month, day: start.day })}>Today</Button>
        </div>
      )}

      {view === "month" && (
        <div className="overflow-x-auto">
          <div className="min-w-[700px]">
            <div className="grid grid-cols-7 border-b border-line py-2 text-[12px] font-medium text-ink-3">
              {DOW.map((d) => <span key={d} className="px-2.5">{d}</span>)}
            </div>
            <div className="grid grid-cols-7">
              {range.grid.map((cell, idx) => {
                const list = byDay.get(cell.key) || [];
                const [y, m, d] = cell.key.split("-").map(Number);
                const label = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
                return (
                  <div key={cell.key} data-day={cell.key} className={cn("group flex min-h-[104px] min-w-0 flex-col gap-1 p-1.5", (idx + 1) % 7 !== 0 && "border-r border-line", idx < range.grid.length - 7 && "border-b border-line", !cell.inMonth && "bg-canvas/50")}>
                    <div className="flex items-center justify-between">
                      <span className={cn("grid h-6 min-w-6 place-items-center rounded-full px-1 text-[12px] tabular-nums", cell.isToday ? "bg-primary font-semibold text-white" : cell.inMonth ? "text-ink-3" : "text-ink-4/70")}>{cell.day}</span>
                      {canCreate && (
                        <button type="button" aria-label={`Create a post on ${label}`} onClick={() => onCreateAt(cell.key)} className="grid h-6 w-6 place-items-center rounded-md text-[15px] text-ink-4 opacity-0 transition-opacity hover:bg-surface-3 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100">+</button>
                      )}
                    </div>
                    {list.slice(0, 3).map((p) => <PostChip key={p.id} post={p} tz={tz} onOpen={onOpen} compact />)}
                    {list.length > 3 && <span className="px-1.5 text-[11px] text-ink-3">{list.length - 3} more</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {view === "week" && (
        <div className="overflow-x-auto">
          <div className="grid min-w-[840px] grid-cols-7">
            {range.days.map((d, idx) => {
              const list = byDay.get(d.key) || [];
              return (
                <div key={d.key} data-day={d.key} className={cn("flex min-h-[320px] min-w-0 flex-col gap-1.5 p-2", idx < 6 && "border-r border-line")}>
                  <div className="mb-1 flex items-center justify-between">
                    <span className={cn("text-[12px] font-medium", d.isToday ? "text-blue-300" : "text-ink-3")}>{DOW[d.weekday]} {d.day}</span>
                    {canCreate && <button type="button" aria-label={`Create a post on ${d.key}`} onClick={() => onCreateAt(d.key)} className="grid h-6 w-6 place-items-center rounded-md text-[15px] text-ink-4 hover:bg-surface-3 hover:text-ink">+</button>}
                  </div>
                  {list.map((p) => <PostChip key={p.id} post={p} tz={tz} onOpen={onOpen} />)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {view === "list" && (
        listRows.length ? (
          <ul className="divide-y divide-line" aria-label="Posts">
            {listRows.map((p) => {
              const meta = STATUS_META[p.status] || STATUS_META.draft;
              const t = postTime(p);
              const failedN = Object.values(p.targets || {}).filter((x) => x.status === "failed").length;
              return (
                <li key={p.id}>
                  <button type="button" onClick={() => onOpen(p)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2">
                    <span className="w-[150px] shrink-0 text-[12px] tabular-nums text-ink-3">{t !== null ? formatWhen(t, tz, { year: false }) : "—"}</span>
                    <span className="flex w-[84px] shrink-0 items-center gap-1">{postNetworks(p).map((n) => <NetworkGlyph key={n} network={n} className="h-3.5 w-3.5" />)}</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-ink-2">{postTitle(p)}</span>
                    {p.recurrence && <Repeat aria-label="Recurring" className="h-3.5 w-3.5 shrink-0 text-ink-3" />}
                    {failedN > 0 && p.status === "partial" && <span className="shrink-0 text-[11.5px] text-red-300">{failedN} failed</span>}
                    <StatusPill tone={meta.tone}>{meta.label}</StatusPill>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState compact title={tab === "all" ? "No posts yet" : `No ${TABS.find((t) => t.key === tab)?.label.toLowerCase()} posts`} body="Create a post, import a CSV or set up a feed to fill the calendar." />
        )
      )}
    </section>
  );
}
