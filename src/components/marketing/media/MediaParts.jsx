import { FileText, Film, Music, AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import { kindOf } from "./mediaApi";

const KIND_ICON = { video: Film, audio: Music, document: FileText };

/** Square-ish preview: the image itself, a muted video frame, or a neutral file icon. */
export function MediaThumb({ file, className = "" }) {
  const kind = kindOf(file.content_type || "");
  if (kind === "image" && file.url) {
    return <img src={file.url} alt="" loading="lazy" className={`h-full w-full object-cover ${className}`} />;
  }
  if (kind === "video" && file.url) {
    return <video src={`${file.url}#t=0.1`} muted preload="metadata" className={`h-full w-full object-cover ${className}`} aria-hidden="true" />;
  }
  const Icon = KIND_ICON[kind] || FileText;
  return (
    <span className={`grid h-full w-full place-items-center bg-surface-2 ${className}`}>
      <Icon aria-hidden="true" className="h-6 w-6 text-ink-4" />
    </span>
  );
}

/** Per-file progress rows for the upload queue. */
export function UploadList({ uploads, onClear }) {
  if (!uploads.length) return null;
  const finished = uploads.some((u) => u.status !== "uploading");
  return (
    <div className="rounded-xl border border-line bg-surface-1">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <span className="text-[12.5px] font-medium text-ink-3">Uploads</span>
        {finished && onClear ? (
          <button type="button" onClick={onClear} className="rounded text-[12px] text-ink-3 transition-colors hover:text-ink">
            Clear finished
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
              <span className="min-w-0 flex-1 truncate text-ink-2">{u.name}</span>
              <span className="tabular-nums text-[12px] text-ink-3">{u.status === "error" ? "Failed" : `${u.progress}%`}</span>
            </div>
            {u.status === "uploading" ? (
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuenow={u.progress} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${u.name}`}>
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
export const ACCEPT_ATTR = { image: "image/*", video: "video/*", any: undefined };
