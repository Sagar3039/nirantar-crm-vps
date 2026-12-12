import { forwardRef, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { revealAfter } from "@/lib/motion/reveal";

/*
 * Loading placeholders: grey shapes where the content will be, instead of a spinner or a "Loading…" line.
 *
 *   {loading ? <SkeletonTable rows={8} cols={5} /> : <Table … />}
 *
 * Each ready-made shape is one group: screen readers hear "Loading…" once, one quiet sheen runs over the whole group,
 * it stays invisible for the first moment (a fast answer never flashes grey), and when it goes away the content that
 * takes its place fades in (src/lib/motion/reveal.js). Pick the shape that looks like what is coming, with about as
 * many rows, so the page does not jump. A button that is saving keeps its small spinner: nothing new is coming there.
 */

/** One grey block. Give it a size: <Skeleton className="h-3 w-40" />. Use inside a <SkeletonGroup>. */
const Skeleton = forwardRef(function Skeleton({ className, ...props }, ref) {
  return <span ref={ref} aria-hidden="true" className={cn("skeleton block rounded-md", className)} {...props} />;
});

/** Wraps the blocks of one placeholder. `label` is what a screen reader says (default "Loading…"). */
function SkeletonGroup({ label, className, children, as: Tag = "div", ...props }) {
  const { t } = useTranslation("common");
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => revealAfter(el);
  }, []);
  return (
    <Tag ref={ref} role="status" aria-busy="true" className={cn("skeleton-group", className)} {...props}>
      {children}
      {/* last, so "divide-y" and "space-y" on the group start at the first visible row */}
      <span className="sr-only">{label || t("status.loading_plain")}</span>
    </Tag>
  );
}

const range = (n) => Array.from({ length: Math.max(0, n) }, (_, i) => i);
/** Uneven widths, the same ones every time, so rows look like text and not like bars. */
const W = ["w-[62%]", "w-[48%]", "w-[71%]", "w-[55%]", "w-[66%]", "w-[43%]", "w-[58%]"];
const w = (i) => W[i % W.length];

/** Lines of text. */
function SkeletonLines({ lines = 3, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("space-y-2.5", className)}>
      {range(lines).map((i) => <Skeleton key={i} className={cn("h-3", i === lines - 1 ? "w-2/5" : i % 2 ? "w-[92%]" : "w-full")} />)}
    </SkeletonGroup>
  );
}

/**
 * A short value inside a line or a tile: <SkeletonInline className="w-16" />. Takes the height of the text around it.
 * Not announced on its own (a row of number tiles would say "Loading" four times over).
 */
function SkeletonInline({ className, label }) {
  return (
    <SkeletonGroup as="span" role={undefined} label={label} className="inline-block align-middle">
      <Skeleton className={cn("h-[0.8em] w-14", className)} />
    </SkeletonGroup>
  );
}

/** Rows of people or things: picture, two lines, something at the end. `avatar`: "circle", "square" or false. */
function SkeletonList({ rows = 5, avatar = "circle", trailing = true, dense = false, divided = true, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn(divided && "divide-y divide-line", className)}>
      {range(rows).map((i) => (
        <div key={i} className={cn("flex items-center gap-3", dense ? "px-3 py-2.5" : "px-5 py-3.5")}>
          {avatar ? <Skeleton className={cn("h-8 w-8 flex-shrink-0", avatar === "circle" ? "rounded-full" : "rounded-lg")} /> : null}
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className={cn("h-3", w(i))} />
            <Skeleton className={cn("h-2.5", w(i + 3), "opacity-60")} />
          </div>
          {trailing ? <Skeleton className="h-3 w-12 flex-shrink-0" /> : null}
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** A table: header line and rows. Not inside a <table>; there, use <SkeletonTableRows>. */
function SkeletonTable({ rows = 8, cols = 5, header = true, checkbox = false, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("w-full", className)}>
      {header ? (
        <div className="flex h-9 items-center gap-6 border-b border-line px-5">
          {checkbox ? <Skeleton className="h-3.5 w-3.5 rounded" /> : null}
          {range(cols).map((c) => <Skeleton key={c} className={cn("h-2.5", c === 0 ? "w-32" : "hidden w-16 sm:block", c > 2 && "sm:hidden lg:block")} />)}
        </div>
      ) : null}
      <div className="divide-y divide-line">
        {range(rows).map((r) => (
          <div key={r} className="flex h-12 items-center gap-6 px-5">
            {checkbox ? <Skeleton className="h-3.5 w-3.5 flex-shrink-0 rounded" /> : null}
            <div className="min-w-0 flex-[2]"><Skeleton className={cn("h-3", w(r))} /></div>
            {range(cols - 1).map((c) => (
              <div key={c} className={cn("flex-1", c === 0 ? "hidden sm:block" : c < 2 ? "hidden md:block" : "hidden lg:block")}>
                <Skeleton className={cn("h-3", w(r + c + 2))} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}

/** Loading rows for the inside of a real <tbody>. `cols` is the number of columns of the table. */
function SkeletonTableRows({ rows = 6, cols = 5, label }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => revealAfter(el);
  }, []);
  return (
    <tr ref={ref}>
      <td colSpan={cols} className="p-0">
        <SkeletonTable rows={rows} cols={cols} header={false} label={label} />
      </td>
    </tr>
  );
}

/** A grid of cards. `media` adds a picture on top. Pass the same grid classes as the real cards in `grid`. */
function SkeletonCards({ count = 6, media = false, lines = 2, grid = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3", label, className }) {
  return (
    <SkeletonGroup label={label} className={cn(grid, className)}>
      {range(count).map((i) => (
        <div key={i} className="panel overflow-hidden">
          {media ? <Skeleton className="h-32 w-full rounded-none" /> : null}
          <div className="space-y-2.5 p-4">
            <Skeleton className={cn("h-3.5", w(i))} />
            {range(lines).map((l) => <Skeleton key={l} className={cn("h-2.5 opacity-60", l === lines - 1 ? "w-1/2" : "w-11/12")} />)}
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** A row of number tiles (StatGrid of StatCards). */
function SkeletonStats({ count = 4, grid = "grid grid-cols-2 gap-3 lg:grid-cols-4", label, className }) {
  return (
    <SkeletonGroup label={label} className={cn(grid, className)}>
      {range(count).map((i) => (
        <div key={i} className="panel p-4">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="mt-3.5 h-6 w-20" />
          <Skeleton className="mt-3 h-2.5 w-28 opacity-60" />
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** Labels with fields under them. */
function SkeletonForm({ fields = 4, cols = 1, button = true, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("grid gap-x-5 gap-y-4", cols === 2 && "sm:grid-cols-2", className)}>
      {range(fields).map((i) => (
        <div key={i} className="space-y-2">
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="h-9 w-full rounded-lg" />
        </div>
      ))}
      {button ? <Skeleton className={cn("mt-1 h-9 w-28 rounded-lg", cols === 2 && "sm:col-span-2")} /> : null}
    </SkeletonGroup>
  );
}

const BARS = ["h-[38%]", "h-[62%]", "h-[47%]", "h-[80%]", "h-[55%]", "h-[71%]", "h-[90%]", "h-[60%]", "h-[75%]", "h-[50%]", "h-[84%]", "h-[66%]"];
/** A bar chart. Give it the height of the real chart. */
function SkeletonChart({ bars = 12, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("flex h-56 w-full items-end gap-[2.5%]", className)}>
      {range(bars).map((i) => <Skeleton key={i} className={cn("flex-1 rounded-b-none rounded-t-md", BARS[i % BARS.length])} />)}
    </SkeletonGroup>
  );
}

const BUBBLES = [["", "h-12 w-[46%]"], ["", "h-9 w-[30%]"], ["ml-auto", "h-14 w-[52%]"], ["", "h-9 w-[38%]"], ["ml-auto", "h-9 w-[34%]"], ["ml-auto", "h-12 w-[44%]"]];
/** A conversation. */
function SkeletonThread({ bubbles = 5, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("flex flex-col gap-3 p-5", className)}>
      {range(bubbles).map((i) => { const [side, size] = BUBBLES[i % BUBBLES.length]; return <Skeleton key={i} className={cn("rounded-2xl", side, size)} />; })}
    </SkeletonGroup>
  );
}

/** Columns of cards (pipeline board). */
function SkeletonBoard({ columns = 4, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("flex gap-3 overflow-hidden", className)}>
      {range(columns).map((c) => (
        <div key={c} className="w-[280px] flex-shrink-0 space-y-2.5 rounded-xl border border-line bg-surface-1 p-3">
          <div className="flex items-center justify-between pb-1"><Skeleton className="h-3 w-24" /><Skeleton className="h-3 w-8" /></div>
          {range([4, 3, 2, 3][c % 4]).map((i) => (
            <div key={i} className="space-y-2.5 rounded-lg border border-line bg-surface-2 p-3">
              <Skeleton className={cn("h-3", w(i + c))} />
              <Skeleton className="h-2.5 w-1/3 opacity-60" />
              <div className="flex justify-between pt-1"><Skeleton className="h-5 w-5 rounded-full" /><Skeleton className="h-2.5 w-12" /></div>
            </div>
          ))}
        </div>
      ))}
    </SkeletonGroup>
  );
}

/** A month. */
function SkeletonCalendar({ weeks = 5, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("flex min-h-[420px] flex-col overflow-hidden rounded-xl border border-line bg-surface-1", className)}>
      <div className="grid grid-cols-7 border-b border-line">
        {range(7).map((d) => <div key={d} className="px-2 py-2.5"><Skeleton className="h-2.5 w-8" /></div>)}
      </div>
      <div className="grid flex-1 grid-cols-7">
        {range(weeks * 7).map((d) => (
          <div key={d} className="min-h-[72px] space-y-1.5 border-b border-r border-line p-2">
            <Skeleton className="h-2.5 w-4 opacity-60" />
            {[3, 8, 9, 16, 19, 22, 30].includes(d) ? <Skeleton className="h-4 w-full" /> : null}
            {[9, 22].includes(d) ? <Skeleton className="h-4 w-3/4" /> : null}
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}

/** One thing in detail: picture and name on top, facts under it. */
function SkeletonDetail({ rows = 6, avatar = true, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("space-y-5", className)}>
      <div className="flex items-center gap-3">
        {avatar ? <Skeleton className="h-11 w-11 flex-shrink-0 rounded-full" /> : null}
        <div className="flex-1 space-y-2"><Skeleton className="h-4 w-44 max-w-full" /><Skeleton className="h-2.5 w-28 opacity-60" /></div>
      </div>
      <div className="space-y-4">
        {range(rows).map((i) => (
          <div key={i} className="flex items-center gap-6"><Skeleton className="h-2.5 w-24 flex-shrink-0 opacity-60" /><Skeleton className={cn("h-3", w(i))} /></div>
        ))}
      </div>
    </SkeletonGroup>
  );
}

/** Small rounded chips in a row (tags, filters). */
function SkeletonChips({ count = 4, label, className }) {
  return (
    <SkeletonGroup label={label} className={cn("flex flex-wrap gap-2", className)}>
      {range(count).map((i) => <Skeleton key={i} className={cn("h-6 rounded-full", ["w-16", "w-24", "w-20", "w-14"][i % 4])} />)}
    </SkeletonGroup>
  );
}

export {
  Skeleton, SkeletonGroup, SkeletonLines, SkeletonInline, SkeletonList, SkeletonTable, SkeletonTableRows, SkeletonCards,
  SkeletonStats, SkeletonForm, SkeletonChart, SkeletonThread, SkeletonBoard, SkeletonCalendar, SkeletonDetail, SkeletonChips,
};
