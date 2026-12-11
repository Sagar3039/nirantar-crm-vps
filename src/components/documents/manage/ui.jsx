/** Small shared pieces of the Documents & Contracts screens: status pills, progress, dates, template thumbnails, preview. */
import { Suspense, Component } from "react";
import { Cloud, CloudOff, Loader2, AlertTriangle, PenLine, Table2, Receipt, Image as ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { DOCUMENT_KINDS } from "../documentModel";
import {
  STATUS_TONE, statusLabel, statusOf, RECIPIENT_STATUS_LABEL, RECIPIENT_STATUS_TONE, recipientProgress, toMillis, stripHtml,
  pricingSummary, formatMoney,
} from "./manageModel";
import { DocumentView } from "./external";
import { reportBoundaryError } from "@/lib/errorReporting";
import { t as tr } from "@/i18n";
import { formatDate, formatDateTime, formatRelative } from "@/i18n/format";

/** Document kind -> label in the person's language (read while rendering). */
export const KIND_LABEL = Object.defineProperties({}, Object.fromEntries(DOCUMENT_KINDS.map((k) => [k.value, { enumerable: true, get: () => tr(`documents:model.kind.${k.value}`, { defaultValue: k.label }) }])));
/** Document status ("draft", "sent", ...) in the person's language. */
export const docStatusLabel = (s) => tr(`documents:model.status.${s}`, { defaultValue: statusLabel(s) });
/** Recipient status in the person's language. */
export const recipientStatusLabel = (s) => tr(`documents:model.recipientStatus.${s}`, { defaultValue: RECIPIENT_STATUS_LABEL[s] || s });
/** List bucket tab ("all", "drafts", ...). */
export const bucketLabel = (key, fallback) => tr(`documents:model.bucket.${key}`, { defaultValue: fallback || key });
/** A role's name: the built-in Client / Company roles in the person's language; renamed roles as typed. */
export const roleLabel = (role, fallback = "") => {
  if (!role) return fallback;
  if ((role.id === "client" && role.label === "Client") || (role.id === "company" && role.label === "Company")) return tr(`documents:model.role.${role.id}`, { defaultValue: role.label });
  return role.label || fallback;
};
/** "2/3 signed" / "No recipients". */
export const progressLabel = ({ signed, total }) => (total ? tr("documents:model.progress", { signed, total }) : tr("documents:model.noRecipients"));
/** Activity row title (describeEvent(ev).title) in the person's language. */
export const eventTitle = (d, ev) => (d.type === "paid" && ev?.detail && typeof ev.detail === "object" && ev.detail.amount != null
  ? tr("documents:model.event.paidAmount", { amount: formatMoney(ev.detail.amount, ev.detail.currency || "USD") })
  : tr(`documents:model.event.${d.type}`, { defaultValue: d.title }));

export function DocStatusPill({ status, className }) {
  const s = statusOf({ status });
  return <StatusPill tone={STATUS_TONE[s] || "neutral"} className={className}>{docStatusLabel(s)}</StatusPill>;
}

export function RecipientStatusPill({ status }) {
  const s = RECIPIENT_STATUS_LABEL[status] ? status : "pending";
  return <StatusPill tone={RECIPIENT_STATUS_TONE[s]}>{recipientStatusLabel(s)}</StatusPill>;
}

/** "2/3 signed" with a thin bar. */
export function ProgressCell({ doc }) {
  const { signed, total } = recipientProgress(doc);
  const label = progressLabel({ signed, total });
  if (!total) return <span className="text-[12.5px] text-ink-4">{label}</span>;
  const pct = Math.round((signed / total) * 100);
  return (
    <div className="flex min-w-[88px] flex-col gap-1">
      <span className="text-[12.5px] tabular-nums text-ink-2">{label}</span>
      <div className="h-1 w-20 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={signed}>
        <div className={cn("h-full rounded-full", signed === total ? "bg-emerald-400" : "bg-primary")} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function fmtDate(v) {
  const ms = toMillis(v);
  return ms ? formatDate(ms, { month: "short", day: "numeric", year: "numeric" }) : "";
}

export function fmtDateTime(v) {
  const ms = toMillis(v);
  return ms ? formatDateTime(ms, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date. */
export function fmtRelative(v, now = Date.now()) {
  const ms = toMillis(v);
  if (!ms) return "";
  const s = Math.round((now - ms) / 1000);
  if (s < 45) return tr("documents:manage.justNow");
  if (s < 7 * 86400) return formatRelative(ms, { now, style: "short" });
  return fmtDate(ms);
}

export function RoleDot({ color, className }) {
  return <span aria-hidden="true" className={cn("inline-block h-2 w-2 shrink-0 rounded-full", className)} style={{ background: color || "#71717a" }} />;
}

/** A small "sheet of paper" showing the first blocks of a template or document. */
export function TemplateThumb({ blocks = [], className, lines = 9 }) {
  const shown = [];
  for (const b of blocks || []) {
    if (shown.length >= lines) break;
    if (b.type === "heading") shown.push({ k: b.id, el: <p className={cn("truncate font-semibold text-zinc-900", b.level === 1 ? "text-[11px]" : "text-[9.5px]")}>{b.text}</p> });
    else if (b.type === "text") {
      const plain = stripHtml(b.html);
      if (plain) shown.push({ k: b.id, el: <p className="line-clamp-2 text-[8.5px] leading-[11px] text-zinc-500">{plain}</p> });
    } else if (b.type === "pricing") {
      const s = pricingSummary([b]);
      shown.push({ k: b.id, el: <p className="flex items-center gap-1 rounded bg-zinc-100 px-1 py-0.5 text-[8.5px] text-zinc-600"><Receipt aria-hidden="true" className="h-2.5 w-2.5" />{tr("documents:manage.thumb.pricing", { total: formatMoney(s.total, s.currency) })}</p> });
    } else if (b.type === "table") shown.push({ k: b.id, el: <p className="flex items-center gap-1 text-[8.5px] text-zinc-500"><Table2 aria-hidden="true" className="h-2.5 w-2.5" />{tr("documents:manage.thumb.table")}</p> });
    else if (b.type === "image") shown.push({ k: b.id, el: <p className="flex items-center gap-1 text-[8.5px] text-zinc-500"><ImageIcon aria-hidden="true" className="h-2.5 w-2.5" />{tr("documents:manage.thumb.image")}</p> });
    else if (b.type === "field" && b.field) {
      shown.push({ k: b.id, el: <p className="flex items-center gap-1 rounded border border-dashed border-amber-400/80 bg-amber-50 px-1 py-0.5 text-[8.5px] text-amber-700"><PenLine aria-hidden="true" className="h-2.5 w-2.5" />{b.field.label || tr("documents:manage.thumb.field")}</p> });
    }
  }
  return (
    <div aria-hidden="true" className={cn("flex h-full flex-col gap-1 overflow-hidden rounded-md bg-white p-3 shadow-sm", className)}>
      {shown.length ? shown.map((x) => <div key={x.k}>{x.el}</div>) : <p className="m-auto text-[9px] text-zinc-400">{tr("documents:manage.thumb.blank")}</p>}
    </div>
  );
}

export function SaveIndicator({ state, onRetry }) {
  const map = {
    saved: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: tr("documents:manage.save.saved"), tone: "text-ink-3" },
    saving: { icon: <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />, text: tr("documents:manage.save.saving"), tone: "text-ink-3" },
    dirty: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: tr("documents:manage.save.dirty"), tone: "text-ink-3" },
    error: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: tr("documents:manage.save.error"), tone: "text-red-300" },
    denied: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: tr("documents:manage.save.denied"), tone: "text-red-300" },
    locked: { icon: <AlertTriangle aria-hidden="true" className="h-4 w-4" />, text: tr("documents:manage.save.locked"), tone: "text-amber-300" },
  }[state] || { icon: null, text: "", tone: "" };
  return (
    <button type="button" disabled={state !== "error"} onClick={onRetry} aria-live="polite" className={cn("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-[12.5px] disabled:cursor-default", map.tone)}>
      {map.icon} <span className="max-sm:sr-only">{map.text}</span>
    </button>
  );
}

/** Keeps a missing / broken renderer from blanking the screen around it. */
class RenderBoundary extends Component {
  constructor(props) { super(props); this.state = { failed: false }; }
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err, info) { console.warn("Document preview failed:", err); reportBoundaryError(err, info?.componentStack); }
  render() {
    if (this.state.failed) return <p className="py-10 text-center text-[13px] text-ink-3">{tr("documents:manage.previewFailed")}</p>;
    return this.props.children;
  }
}

/** Where a document is about to be: a sheet of paper (white in the dark theme too) with grey lines. */
export function PaperSkeleton({ label }) {
  return (
    <SkeletonGroup label={label} data-theme="light" className="mx-auto w-full max-w-[816px] rounded-md bg-white px-5 py-10 sm:px-12">
      <Skeleton className="h-6 w-1/2" />
      {["w-full", "w-11/12", "w-4/5", "w-full", "w-10/12", "w-2/3", "w-full", "w-3/4"].map((w, i) => <Skeleton key={i} className={cn("h-3", w, i % 3 === 0 ? "mt-8" : "mt-3")} />)}
      <div className="mt-12 flex gap-8"><Skeleton className="h-12 w-40" /><Skeleton className="h-12 w-40" /></div>
    </SkeletonGroup>
  );
}

export function DocumentPreview({ doc, values }) {
  return (
    <RenderBoundary>
      <Suspense fallback={<PaperSkeleton label={tr("documents:manage.previewLoading")} />}>
        <DocumentView doc={doc} values={values || {}} />
      </Suspense>
    </RenderBoundary>
  );
}

/** Full-height dialog showing a document as the recipient sees it. */
export function PreviewDialog({ open, onOpenChange, title: titleProp, description, doc, values }) {
  const title = titleProp || tr("documents:manage.preview");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[92vh] max-w-4xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-3.5 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{title}</DialogTitle>
          <DialogDescription className={description ? "mt-0.5 text-[12.5px] text-ink-3" : "sr-only"}>{description || title}</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto bg-surface-2 p-3 sm:p-6">
          {open && doc ? <DocumentPreview doc={doc} values={values} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
