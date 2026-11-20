/** Small shared pieces of the Documents & Contracts screens: status pills, progress, dates, template thumbnails, preview. */
import { Suspense, Component } from "react";
import { Cloud, CloudOff, Loader2, AlertTriangle, PenLine, Table2, Receipt, Image as ImageIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { StatusPill } from "@/components/app/kit";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { DOCUMENT_KINDS } from "../documentModel";
import {
  STATUS_TONE, statusLabel, statusOf, RECIPIENT_STATUS_LABEL, RECIPIENT_STATUS_TONE, recipientProgress, toMillis, stripHtml,
  pricingSummary, formatMoney,
} from "./manageModel";
import { DocumentView } from "./external";
import { reportBoundaryError } from "@/lib/errorReporting";

export const KIND_LABEL = Object.fromEntries(DOCUMENT_KINDS.map((k) => [k.value, k.label]));

export function DocStatusPill({ status, className }) {
  const s = statusOf({ status });
  return <StatusPill tone={STATUS_TONE[s] || "neutral"} className={className}>{statusLabel(s)}</StatusPill>;
}

export function RecipientStatusPill({ status }) {
  const s = RECIPIENT_STATUS_LABEL[status] ? status : "pending";
  return <StatusPill tone={RECIPIENT_STATUS_TONE[s]}>{RECIPIENT_STATUS_LABEL[s]}</StatusPill>;
}

/** "2/3 signed" with a thin bar. */
export function ProgressCell({ doc }) {
  const { signed, total, label } = recipientProgress(doc);
  if (!total) return <span className="text-[12.5px] text-ink-4">No recipients</span>;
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
  return ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}

export function fmtDateTime(v) {
  const ms = toMillis(v);
  return ms ? new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", else the date. */
export function fmtRelative(v, now = Date.now()) {
  const ms = toMillis(v);
  if (!ms) return "";
  const s = Math.round((now - ms) / 1000);
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 7 * 86400) { const d = Math.round(s / 86400); return `${d} day${d === 1 ? "" : "s"} ago`; }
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
      const t = stripHtml(b.html);
      if (t) shown.push({ k: b.id, el: <p className="line-clamp-2 text-[8.5px] leading-[11px] text-zinc-500">{t}</p> });
    } else if (b.type === "pricing") {
      const s = pricingSummary([b]);
      shown.push({ k: b.id, el: <p className="flex items-center gap-1 rounded bg-zinc-100 px-1 py-0.5 text-[8.5px] text-zinc-600"><Receipt aria-hidden="true" className="h-2.5 w-2.5" />Pricing · {formatMoney(s.total, s.currency)}</p> });
    } else if (b.type === "table") shown.push({ k: b.id, el: <p className="flex items-center gap-1 text-[8.5px] text-zinc-500"><Table2 aria-hidden="true" className="h-2.5 w-2.5" />Table</p> });
    else if (b.type === "image") shown.push({ k: b.id, el: <p className="flex items-center gap-1 text-[8.5px] text-zinc-500"><ImageIcon aria-hidden="true" className="h-2.5 w-2.5" />Image</p> });
    else if (b.type === "field" && b.field) {
      shown.push({ k: b.id, el: <p className="flex items-center gap-1 rounded border border-dashed border-amber-400/80 bg-amber-50 px-1 py-0.5 text-[8.5px] text-amber-700"><PenLine aria-hidden="true" className="h-2.5 w-2.5" />{b.field.label || "Field"}</p> });
    }
  }
  return (
    <div aria-hidden="true" className={cn("flex h-full flex-col gap-1 overflow-hidden rounded-md bg-white p-3 shadow-sm", className)}>
      {shown.length ? shown.map((x) => <div key={x.k}>{x.el}</div>) : <p className="m-auto text-[9px] text-zinc-400">Blank page</p>}
    </div>
  );
}

export function SaveIndicator({ state, onRetry }) {
  const map = {
    saved: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: "Saved", tone: "text-ink-3" },
    saving: { icon: <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />, text: "Saving…", tone: "text-ink-3" },
    dirty: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: "Unsaved changes", tone: "text-ink-3" },
    error: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: "Not saved. Retry", tone: "text-red-300" },
    denied: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: "No permission to save", tone: "text-red-300" },
    locked: { icon: <AlertTriangle aria-hidden="true" className="h-4 w-4" />, text: "Locked: already sent", tone: "text-amber-300" },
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
    if (this.state.failed) return <p className="py-10 text-center text-[13px] text-ink-3">The preview isn't available right now.</p>;
    return this.props.children;
  }
}

export function DocumentPreview({ doc, values }) {
  return (
    <RenderBoundary>
      <Suspense fallback={<div className="flex items-center justify-center py-16" role="status" aria-label="Loading preview"><Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-ink-3" /></div>}>
        <DocumentView doc={doc} values={values || {}} />
      </Suspense>
    </RenderBoundary>
  );
}

/** Full-height dialog showing a document as the recipient sees it. */
export function PreviewDialog({ open, onOpenChange, title = "Preview", description, doc, values }) {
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
