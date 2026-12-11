import { StatusPill } from "@/components/app/kit";
import { Skeleton, SkeletonGroup, SkeletonList } from "@/components/ui/skeleton";
import { relativeTime } from "@/lib/suggestionModel";
import { statusMeta } from "@/lib/supportModel";

export function RequestStatus({ status, className }) {
  const m = statusMeta(status);
  return <StatusPill tone={m.tone} className={className}>{m.label}</StatusPill>;
}

export function When({ at }) {
  return at ? <time dateTime={at} title={new Date(at).toLocaleString()}>{relativeTime(at)}</time> : null;
}

/** "New reply" for people who see it, a dot for those who look. */
export function UnreadDot({ label = "New reply" }) {
  return <span className="inline-flex flex-shrink-0 items-center"><span aria-hidden="true" title={label} className="h-2 w-2 rounded-full bg-primary" /><span className="sr-only">{label}</span></span>;
}

/** Requests, cases and articles that are on their way. */
export function SkeletonRows({ count = 3, label }) {
  return <SkeletonList rows={count} avatar={false} label={label} />;
}

/** One request that is on its way: the subject, then the messages. */
export function SkeletonRequest({ messages = 3, label }) {
  return (
    <SkeletonGroup label={label}>
      <div className="px-5 py-5">
        <Skeleton className="h-4 w-3/5" />
        <Skeleton className="mt-3 h-2.5 w-2/5 opacity-60" />
      </div>
      {Array.from({ length: messages }, (_, i) => (
        <div key={i} className="border-t border-line px-5 py-4">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="mt-3 h-3 w-11/12 opacity-60" />
          <Skeleton className={i % 2 ? "mt-2.5 h-3 w-1/2 opacity-60" : "mt-2.5 h-3 w-3/4 opacity-60"} />
        </div>
      ))}
    </SkeletonGroup>
  );
}

export function FormError({ children }) {
  return children ? <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{children}</p> : null;
}
