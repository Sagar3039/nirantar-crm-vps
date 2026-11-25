import { StatusPill } from "@/components/app/kit";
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

export function SkeletonRows({ count = 3, label = "Loading…" }) {
  return (
    <div className="divide-y divide-line" role="status" aria-label={label}>
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-2 px-5 py-4">
          <div className="h-3 w-2/3 animate-pulse rounded bg-surface-3" />
          <div className="h-3 w-1/3 animate-pulse rounded bg-surface-3" />
        </div>
      ))}
    </div>
  );
}

export function FormError({ children }) {
  return children ? <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">{children}</p> : null;
}
