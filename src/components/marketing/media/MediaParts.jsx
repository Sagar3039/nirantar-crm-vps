import { FileText, Film, Music, AlertCircle, CheckCircle2, Loader2, FileArchive, File as FileIcon, Folder } from "lucide-react";
import { fileType, usageView, formatBytes } from "./mediaModel";
import { useTranslation } from "@/i18n/react";
import { formatPercent } from "@/i18n/format";

const KIND_ICON = { video: Film, audio: Music, document: FileText, other: FileArchive };

/** Preview tile content: the picture, a video's still frame (or first frame), or an icon for everything else. */
export function MediaThumb({ file, className = "", iconClassName = "h-6 w-6" }) {
  const kind = fileType(file);
  if ((kind === "image" || kind === "gif") && file.url) {
    return <img src={file.url} alt="" loading="lazy" draggable={false} className={`h-full w-full object-cover ${className}`} />;
  }
  if (kind === "video" && file.poster_url) {
    return <img src={file.poster_url} alt="" loading="lazy" draggable={false} className={`h-full w-full object-cover ${className}`} />;
  }
  if (kind === "video" && file.url) {
    return <video src={`${file.url}#t=0.1`} muted preload="metadata" className={`h-full w-full object-cover ${className}`} aria-hidden="true" />;
  }
  const Icon = KIND_ICON[kind] || FileIcon;
  return (
    <span className={`grid h-full w-full place-items-center bg-surface-2 ${className}`}>
      <Icon aria-hidden="true" className={`${iconClassName} text-ink-4`} />
    </span>
  );
}

export function FolderGlyph({ className = "h-8 w-8" }) {
  return <Folder aria-hidden="true" className={`${className} fill-amber-400/25 text-amber-400`} />;
}

/** Per-file progress rows for the upload queue. */
export function UploadList({ uploads, onClear }) {
  const { t } = useTranslation("marketing");
  if (!uploads.length) return null;
  const finished = uploads.some((u) => u.status !== "uploading");
  const active = uploads.filter((u) => u.status === "uploading").length;
  return (
    <div className="rounded-xl border border-line bg-surface-1" aria-live="polite">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <span className="text-[12.5px] font-medium text-ink-3">{active ? t("media.uploads.active", { count: active }) : t("media.uploads.title")}</span>
        {finished && onClear ? (
          <button type="button" onClick={onClear} className="rounded text-[12px] text-ink-3 transition-colors hover:text-ink">
            {t("media.uploads.clear")}
          </button>
        ) : null}
      </div>
      <ul className="max-h-48 divide-y divide-line overflow-y-auto">
        {uploads.map((u) => (
          <li key={u.key} className="px-4 py-2">
            <div className="flex items-center gap-2 text-[13px]">
              {u.status === "uploading" ? (
                <Loader2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 animate-spin text-ink-4" />
              ) : u.status === "done" ? (
                <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              ) : (
                <AlertCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-red-400" />
              )}
              <span className="min-w-0 flex-1 truncate text-ink-2" title={u.name}>{u.name}</span>
              <span className="tabular-nums text-[12px] text-ink-3">{u.status === "error" ? t("media.uploads.failed") : formatPercent(u.progress, { fromPercent: true })}</span>
            </div>
            {u.status === "uploading" ? (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100} aria-label={t("media.uploads.one", { name: u.name })}>
                <div className="h-full bg-primary transition-[width]" style={{ width: `${u.progress}%` }} />
              </div>
            ) : null}
            {u.error ? <p className="mt-1 text-[12px] text-red-300">{u.error}</p> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Accept attribute for <input type="file"> per picker mode. */
export const ACCEPT_ATTR = { image: "image/*", video: "video/*", audio: "audio/*", any: undefined };

/** Storage used, with a bar when the plan has a limit. */
export function UsageMeter({ usedBytes, limitBytes, className = "" }) {
  const { t } = useTranslation("marketing");
  const u = usageView(usedBytes, limitBytes);
  const bar = u.tone === "full" ? "bg-red-500" : u.tone === "warn" ? "bg-amber-400" : "bg-primary";
  return (
    <div className={`min-w-[180px] ${className}`}>
      <p className="text-[12px] tabular-nums text-ink-3">
        {u.unlimited ? t("media.meter.used", { used: formatBytes(usedBytes) }) : t("media.meter.usedOf", { used: formatBytes(usedBytes), limit: formatBytes(limitBytes) })}
        {u.unlimited ? t("media.meter.noLimit") : ` · ${formatPercent(u.percent, { fromPercent: true })}`}
      </p>
      {!u.unlimited ? (
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label={t("media.meter.label")} aria-valuenow={u.percent} aria-valuemin={0} aria-valuemax={100}>
          <div className={`h-full rounded-full ${bar}`} style={{ width: `${Math.max(1, u.percent)}%` }} />
        </div>
      ) : null}
    </div>
  );
}

/** Google Drive mark (three-colour triangle). */
export function DriveMark({ className = "h-4 w-4" }) {
  return (
    <svg viewBox="0 0 87.3 78" className={className} aria-hidden="true">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0 -1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>
  );
}

/** Canva mark: a round badge with a "C". */
export function CanvaMark({ className = "h-4 w-4" }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="canva-mark" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stopColor="#00c4cc" />
          <stop offset="0.5" stopColor="#5a32fa" />
          <stop offset="1" stopColor="#7d2ae8" />
        </linearGradient>
      </defs>
      <circle cx="16" cy="16" r="16" fill="url(#canva-mark)" />
      <path d="M20.6 19.4c-.9 1.3-2.3 2.3-4 2.3-2.4 0-3.9-2-3.5-4.9.4-3.3 2.9-5.6 5.2-5.6 1.2 0 1.9.7 1.8 1.6-.1 1-1 1.6-1.4 1.1-.3-.4.6-.9.2-1.4-.5-.5-2.6.6-3 3.9-.3 2.3.7 3.4 2 3.4 1.2 0 2.1-.7 2.7-1.3z" fill="#fff" />
    </svg>
  );
}

/** "No media files found" artwork: an empty folder with a beam of light (our own, not GoHighLevel's). */
export function EmptyArt({ className = "h-40 w-auto" }) {
  return (
    <svg viewBox="0 0 240 170" className={className} aria-hidden="true">
      <ellipse cx="120" cy="156" rx="78" ry="8" className="fill-surface-3" />
      <path d="M92 18h56l26 118H66z" fill="#facc15" opacity="0.28" />
      <rect x="58" y="64" width="124" height="80" rx="10" className="fill-surface-2 stroke-line-2" strokeWidth="2" />
      <path d="M58 76c0-6.6 5.4-12 12-12h30l10 10h60c6.6 0 12 5.4 12 12v6H58z" fill="#fbbf24" opacity="0.85" />
      <rect x="80" y="96" width="34" height="26" rx="4" className="fill-surface-3 stroke-line-2" strokeWidth="2" />
      <circle cx="90" cy="105" r="3.5" fill="#60a5fa" />
      <path d="m82 120 10-10 7 6 6-5 9 9z" fill="#60a5fa" opacity="0.8" />
      <rect x="124" y="96" width="36" height="5" rx="2.5" className="fill-surface-3" />
      <rect x="124" y="107" width="26" height="5" rx="2.5" className="fill-surface-3" />
      <ellipse cx="120" cy="18" rx="34" ry="9" className="fill-ink-4" opacity="0.5" />
      <ellipse cx="120" cy="14" rx="16" ry="8" className="fill-ink-3" opacity="0.6" />
    </svg>
  );
}
