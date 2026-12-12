import { cn } from "@/lib/utils";
import { pageShape, shellFor } from "@/lib/pageShapes";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { BrandMark } from "@/components/brand/BrandMark";

/*
 * The placeholder of a whole page (PageSkeleton) and of the whole CRM while it starts (ShellSkeleton). The shape comes
 * from the address (src/lib/pageShapes.js), on the same edges as components/app/kit.jsx Page and PageHeader.
 */

const range = (n) => Array.from({ length: n }, (_, i) => i);
const W = ["w-[62%]", "w-[48%]", "w-[71%]", "w-[55%]", "w-[66%]", "w-[43%]", "w-[58%]"];

const Head = ({ tabs = 0, button = true }) => (
  <div>
    <div className="flex items-end justify-between gap-6">
      <div className="min-w-0 flex-1 space-y-2.5">
        <Skeleton className="h-5 w-44" />
        <Skeleton className="h-3 w-72 max-w-full opacity-60" />
      </div>
      {button ? <Skeleton className="h-9 w-28 flex-shrink-0 rounded-lg" /> : null}
    </div>
    {tabs ? <div className="mt-6 flex gap-6 border-b border-line pb-3">{range(tabs).map((i) => <Skeleton key={i} className="h-3 w-16" />)}</div> : null}
  </div>
);

const Frame = ({ children, full = false }) => (
  <div className={cn("mx-auto flex w-full flex-col gap-6 px-5 py-6 lg:px-8 lg:py-8", full ? "max-w-none" : "max-w-[1360px]")}>{children}</div>
);

const Row = ({ i, avatar }) => (
  <div className="flex h-[52px] items-center gap-6 px-5">
    {avatar ? <Skeleton className="h-7 w-7 flex-shrink-0 rounded-full" /> : null}
    <div className="min-w-0 flex-[2]"><Skeleton className={cn("h-3", W[i % 7])} /></div>
    <div className="hidden flex-1 sm:block"><Skeleton className={cn("h-3", W[(i + 2) % 7])} /></div>
    <div className="hidden flex-1 md:block"><Skeleton className={cn("h-3", W[(i + 4) % 7])} /></div>
    <div className="hidden flex-1 lg:block"><Skeleton className={cn("h-3", W[(i + 5) % 7])} /></div>
  </div>
);

const SHAPE = {
  dashboard: () => (
    <Frame>
      <Head />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {range(4).map((i) => <div key={i} className="panel p-4"><Skeleton className="h-3 w-24" /><Skeleton className="mt-3.5 h-6 w-16" /><Skeleton className="mt-3 h-2.5 w-28 opacity-60" /></div>)}
      </div>
      <div className="grid gap-3 lg:grid-cols-[1.6fr_1fr]">
        <div className="panel p-5">
          <Skeleton className="h-3.5 w-32" />
          <div className="mt-6 flex h-48 items-end gap-[3%]">{["h-[38%]", "h-[62%]", "h-[47%]", "h-[80%]", "h-[55%]", "h-[71%]", "h-[90%]", "h-[60%]", "h-[75%]"].map((h) => <Skeleton key={h} className={cn("flex-1 rounded-b-none", h)} />)}</div>
        </div>
        <div className="panel p-5">
          <Skeleton className="h-3.5 w-28" />
          <div className="mt-5 space-y-4">{range(5).map((i) => <div key={i} className="flex items-center gap-3"><Skeleton className="h-8 w-8 flex-shrink-0 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className={cn("h-3", W[i])} /><Skeleton className="h-2.5 w-1/3 opacity-60" /></div></div>)}</div>
        </div>
      </div>
    </Frame>
  ),
  table: () => (
    <Frame>
      <Head tabs={4} />
      <div className="flex items-center gap-2"><Skeleton className="h-8 w-64 max-w-[60%] rounded-lg" /><Skeleton className="h-8 w-20 rounded-lg" /></div>
      <div className="panel divide-y divide-line overflow-hidden">{range(9).map((i) => <Row key={i} i={i} avatar />)}</div>
    </Frame>
  ),
  list: () => (
    <Frame>
      <Head />
      <div className="panel divide-y divide-line overflow-hidden">
        {range(7).map((i) => <div key={i} className="flex items-center gap-4 px-5 py-4"><Skeleton className="h-9 w-9 flex-shrink-0 rounded-lg" /><div className="flex-1 space-y-2"><Skeleton className={cn("h-3", W[i % 7])} /><Skeleton className="h-2.5 w-1/3 opacity-60" /></div><Skeleton className="h-3 w-14" /></div>)}
      </div>
    </Frame>
  ),
  cards: () => (
    <Frame>
      <Head tabs={3} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {range(6).map((i) => <div key={i} className="panel space-y-3 p-5"><Skeleton className="h-9 w-9 rounded-lg" /><Skeleton className={cn("h-3.5", W[i])} /><Skeleton className="h-2.5 w-11/12 opacity-60" /><Skeleton className="h-2.5 w-1/2 opacity-60" /></div>)}
      </div>
    </Frame>
  ),
  form: () => (
    <Frame>
      <Head button={false} />
      {range(2).map((p) => (
        <div key={p} className="panel p-5">
          <Skeleton className="h-3.5 w-36" />
          <div className="mt-5 grid gap-x-5 gap-y-5 sm:grid-cols-2">{range(4).map((i) => <div key={i} className="space-y-2"><Skeleton className="h-2.5 w-24" /><Skeleton className="h-9 w-full rounded-lg" /></div>)}</div>
        </div>
      ))}
    </Frame>
  ),
  board: () => (
    <Frame full>
      <Head />
      <div className="flex gap-3 overflow-hidden">
        {range(5).map((c) => (
          <div key={c} className="w-[280px] flex-shrink-0 space-y-2.5 rounded-xl border border-line bg-surface-1 p-3">
            <Skeleton className="mb-3 h-3 w-24" />
            {range([4, 3, 2, 3, 1][c]).map((i) => <div key={i} className="space-y-2.5 rounded-lg border border-line bg-surface-2 p-3"><Skeleton className={cn("h-3", W[(i + c) % 7])} /><Skeleton className="h-2.5 w-1/3 opacity-60" /></div>)}
          </div>
        ))}
      </div>
    </Frame>
  ),
  calendar: () => (
    <Frame full>
      <Head />
      <div className="grid grid-cols-7 overflow-hidden rounded-xl border border-line bg-surface-1">
        {range(35).map((d) => <div key={d} className="h-[104px] space-y-2 border-b border-r border-line p-2"><Skeleton className="h-2.5 w-4 opacity-60" />{[3, 8, 9, 16, 19, 22, 30].includes(d) ? <Skeleton className="h-4 w-full" /> : null}</div>)}
      </div>
    </Frame>
  ),
  inbox: () => (
    <div className="flex h-full min-h-[60vh]">
      <div className="w-full flex-shrink-0 space-y-1 border-r border-line p-3 md:w-[320px]">
        <Skeleton className="mb-4 h-8 w-full rounded-lg" />
        {range(8).map((i) => <div key={i} className="flex items-center gap-3 px-2 py-3"><Skeleton className="h-9 w-9 flex-shrink-0 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className={cn("h-3", W[i % 7])} /><Skeleton className="h-2.5 w-4/5 opacity-60" /></div></div>)}
      </div>
      <div className="hidden flex-1 flex-col md:flex">
        <div className="flex h-14 items-center gap-3 border-b border-line px-5"><Skeleton className="h-8 w-8 rounded-full" /><Skeleton className="h-3.5 w-36" /></div>
        <div className="flex flex-1 flex-col justify-end gap-3 p-5">
          <Skeleton className="h-12 w-[46%] rounded-2xl" /><Skeleton className="h-9 w-[30%] rounded-2xl" /><Skeleton className="ml-auto h-14 w-[50%] rounded-2xl" /><Skeleton className="h-9 w-[36%] rounded-2xl" /><Skeleton className="ml-auto h-9 w-[32%] rounded-2xl" />
          <Skeleton className="mt-3 h-20 w-full rounded-xl" />
        </div>
      </div>
    </div>
  ),
  detail: () => (
    <div className="flex h-full min-h-[60vh] flex-col lg:flex-row">
      <div className="flex-shrink-0 space-y-6 border-b border-line p-5 lg:w-[340px] lg:border-b-0 lg:border-r">
        <div className="flex items-center gap-3"><Skeleton className="h-12 w-12 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className="h-4 w-36" /><Skeleton className="h-2.5 w-24 opacity-60" /></div></div>
        {range(6).map((i) => <div key={i} className="space-y-2"><Skeleton className="h-2.5 w-20 opacity-60" /><Skeleton className={cn("h-3", W[i])} /></div>)}
      </div>
      <div className="flex-1 space-y-5 p-5 lg:p-8">
        <div className="flex gap-6 border-b border-line pb-3">{range(4).map((i) => <Skeleton key={i} className="h-3 w-16" />)}</div>
        {range(4).map((i) => <div key={i} className="flex gap-3"><Skeleton className="h-8 w-8 flex-shrink-0 rounded-full" /><div className="flex-1 space-y-2"><Skeleton className={cn("h-3", W[i])} /><Skeleton className="h-14 w-full rounded-lg opacity-60" /></div></div>)}
      </div>
    </div>
  ),
  editor: () => (
    <div className="flex h-full min-h-[60vh] flex-col">
      <div className="flex h-14 flex-shrink-0 items-center justify-between border-b border-line px-5"><Skeleton className="h-4 w-48" /><div className="flex gap-2"><Skeleton className="h-8 w-20 rounded-lg" /><Skeleton className="h-8 w-24 rounded-lg" /></div></div>
      <div className="flex flex-1 items-start justify-center gap-6 p-6">
        <div className="panel w-full max-w-[720px] space-y-4 p-8"><Skeleton className="h-5 w-1/2" />{range(6).map((i) => <Skeleton key={i} className={cn("h-3", i % 3 === 2 ? "w-2/3" : "w-full")} />)}<Skeleton className="h-32 w-full rounded-lg" /></div>
      </div>
    </div>
  ),
};

/** The page that is on its way. `path` is its address. */
export default function PageSkeleton({ path, label }) {
  const Shape = SHAPE[pageShape(path)] || SHAPE.cards;
  return <SkeletonGroup label={label} className="h-full"><Shape /></SkeletonGroup>;
}

/** The whole CRM while it starts: sidebar, top bar and the page. Outside the CRM (sign-in, public links): a small card. */
export function ShellSkeleton({ path, label }) {
  const shell = shellFor(path);
  if (!shell) {
    return (
      <SkeletonGroup label={label} className="fixed inset-0 flex items-center justify-center bg-canvas p-5">
        <div className="panel w-full max-w-[400px] space-y-5 p-7">
          <BrandMark className="h-7 w-7 opacity-40" />
          <Skeleton className="h-4 w-40" />
          <div className="space-y-2"><Skeleton className="h-2.5 w-16" /><Skeleton className="h-10 w-full rounded-lg" /></div>
          <div className="space-y-2"><Skeleton className="h-2.5 w-20" /><Skeleton className="h-10 w-full rounded-lg" /></div>
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </SkeletonGroup>
    );
  }
  const Shape = SHAPE[pageShape(path)] || SHAPE.cards;
  const settings = /settings/.test(path);
  return (
    <SkeletonGroup label={label} className="fixed inset-0 flex bg-canvas">
      <div className="hidden w-[248px] flex-shrink-0 flex-col border-r border-line bg-surface-1 px-3 md:flex">
        <div className="flex h-14 items-center gap-2.5 px-2"><BrandMark className="h-6 w-6 opacity-40" /><Skeleton className="h-3.5 w-24" /></div>
        {settings ? null : <Skeleton className="mb-4 h-10 w-full rounded-lg" />}
        <div className="space-y-1">
          {range(11).map((i) => <div key={i} className="flex h-8 items-center gap-2.5 px-2.5"><Skeleton className="h-4 w-4 flex-shrink-0 rounded" /><Skeleton className={cn("h-3", ["w-20", "w-28", "w-24", "w-16"][i % 4])} /></div>)}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 flex-shrink-0 items-center justify-between gap-4 border-b border-line px-4"><Skeleton className="h-8 w-64 max-w-[50%] rounded-lg" /><div className="flex gap-2"><Skeleton className="h-8 w-8 rounded-lg" /><Skeleton className="h-8 w-8 rounded-lg" /><Skeleton className="h-8 w-8 rounded-full" /></div></div>
        <div className="min-h-0 flex-1 overflow-hidden"><Shape /></div>
      </div>
    </SkeletonGroup>
  );
}
