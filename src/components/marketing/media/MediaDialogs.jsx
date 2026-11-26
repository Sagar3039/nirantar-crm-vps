/**
 * Dialogs of the media library: Move to, Details / preview, Import from URL, AI image, Storage usage and the
 * "not set up" explanation for integrations whose keys the owner has not added (DEPLOY.md "Media Storage").
 */
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Copy, Download, ExternalLink, FileText, FolderInput, Info, Loader2, Pencil, RefreshCw, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { FormDialog, Field, NativeSelect, EmptyState, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import {
  ROOT_FOLDER, folderTree, folderPath, fileType, formatBytes, formatDimensions, formatDuration, typeLabel, sizeOf,
  attributionText, usageView, TYPE_LABEL,
} from "./mediaModel";
import { whereUsed } from "./mediaApi";
import { FolderGlyph, UsageMeter } from "./MediaParts";

const fmtDateTime = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—";
};

// ---------------------------------------------------------------------------------------------- move --

export function MoveDialog({ open, onOpenChange, folders, movingFolderIds = [], count = 1, label = "", onMove }) {
  const [target, setTarget] = useState(ROOT_FOLDER);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => { if (open) { setTarget(ROOT_FOLDER); setQ(""); } }, [open]);
  // Folders being moved (and everything inside them) can't be the destination.
  const tree = useMemo(() => {
    let list = folderTree(folders);
    for (const id of movingFolderIds) {
      const hidden = new Set(folderTree(folders, { exclude: id }).map((x) => x.id));
      list = list.filter((x) => hidden.has(x.id));
    }
    return list;
  }, [folders, movingFolderIds]);
  const shown = q.trim() ? tree.filter((x) => x.id === ROOT_FOLDER || x.name.toLowerCase().includes(q.trim().toLowerCase())) : tree;
  const submit = async () => {
    setBusy(true);
    try {
      await onMove(target);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="Move to"
      description={label ? `Choose where "${label}" should go. Links to files stay the same.` : `Choose where the ${count} selected item${count === 1 ? "" : "s"} should go. Links to files stay the same.`}
      onSubmit={submit}
      submitText="Move Here"
      submitting={busy}
    >
      <div className="flex flex-col gap-2">
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a folder…" aria-label="Find a folder" className={cn(fieldClass, "h-8 pl-8")} />
        </div>
        <ul role="listbox" aria-label="Destination folder" className="max-h-72 overflow-y-auto rounded-lg border border-line p-1">
          {shown.map((x) => (
            <li key={x.id} role="option" aria-selected={target === x.id}>
              <button
                type="button"
                onClick={() => setTarget(x.id)}
                className={cn("flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px]", target === x.id ? "bg-primary/15 text-ink" : "text-ink-2 hover:bg-surface-2")}
                style={{ paddingLeft: q.trim() ? 8 : 8 + x.depth * 14 }}
              >
                <FolderGlyph className="h-4 w-4 shrink-0" />
                <span className="truncate">{x.name}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------- details --

/** Preview (image / video / audio / PDF) with the file's details and actions. */
export function DetailsDialog({ accountId, file, folders, onOpenChange, actions = {}, canEdit = true }) {
  const [used, setUsed] = useState(null);
  const [usedBusy, setUsedBusy] = useState(false);
  const [tags, setTags] = useState("");
  useEffect(() => {
    setUsed(null);
    setTags((file?.tags || []).join(", "));
  }, [file?.id]);
  if (!file) return null;
  const kind = fileType(file);
  const path = folderPath(folders, file.folder || ROOT_FOLDER).map((f) => f.name);
  const checkUsed = async () => {
    setUsedBusy(true);
    try {
      setUsed(await whereUsed(accountId, file.id));
    } catch (err) {
      toast.error(err?.message || "Could not check where this file is used.");
    } finally {
      setUsedBusy(false);
    }
  };
  const saveTags = async () => {
    const list = tags.split(",").map((t) => t.trim()).filter(Boolean);
    if (list.join(",") === (file.tags || []).join(",")) return;
    await actions.setTags?.(file, list);
  };
  const rows = [
    ["Type", `${typeLabel(file)}${file.content_type ? ` (${file.content_type})` : ""}`],
    ["Size", formatBytes(sizeOf(file))],
    ["Dimensions", formatDimensions(file) || "—"],
    ...(file.duration ? [["Length", formatDuration(file.duration)]] : []),
    ["Folder", path.length ? `Folders / ${path.join(" / ")}` : "Folders (top level)"],
    ["Created", fmtDateTime(file.created_at)],
    ["Modified", fmtDateTime(file.updated_at || file.created_at)],
    ["Uploaded by", file.uploaded_by_name || "—"],
    ["Source", { upload: "Uploaded", url: "Imported from a link", stock: "Stock photo", drive: "Google Drive", canva: "Canva", ai: "AI image" }[file.source] || "Uploaded"],
  ];
  return (
    <Dialog open={Boolean(file)} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="truncate text-[15px] font-semibold text-ink">{file.name}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
            {typeLabel(file)} · {formatBytes(sizeOf(file))}{formatDimensions(file) ? ` · ${formatDimensions(file)}` : ""}
          </DialogDescription>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_300px]">
          <div className="grid min-h-[260px] place-items-center bg-canvas p-4">
            {kind === "image" || kind === "gif" ? (
              <img src={file.url} alt={file.name} className="max-h-[60vh] max-w-full rounded-lg object-contain" />
            ) : kind === "video" ? (
              <video src={file.url} poster={file.poster_url || undefined} controls className="max-h-[60vh] max-w-full rounded-lg" />
            ) : kind === "audio" ? (
              <audio src={file.url} controls className="w-full max-w-md" />
            ) : file.content_type === "application/pdf" ? (
              <iframe src={file.url} title={`Preview of ${file.name}`} className="h-[60vh] w-full rounded-lg border border-line bg-white" />
            ) : (
              <EmptyState compact icon={FileText} title="No preview for this file type" body="Download it or open it in a new tab." />
            )}
          </div>
          <aside className="flex flex-col gap-4 border-t border-line p-5 md:border-l md:border-t-0">
            <dl className="grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[12.5px]">
              {rows.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="text-ink-3">{k}</dt>
                  <dd className="min-w-0 break-words text-ink-2">{v}</dd>
                </div>
              ))}
            </dl>
            {file.attribution?.provider ? (
              <p className="text-[12px] text-ink-3">
                {attributionText(file.attribution)}.{" "}
                {file.attribution.source_url ? <a href={file.attribution.source_url} target="_blank" rel="noreferrer" className="text-blue-300 hover:underline">Original</a> : null}
              </p>
            ) : null}
            {file.ai?.prompt ? <p className="text-[12px] text-ink-3">Prompt: “{file.ai.prompt}”</p> : null}
            {canEdit ? (
              <Field label="Tags" hint="Comma separated. Search finds files by tag.">
                <input className={cn(fieldClass, "h-8")} value={tags} onChange={(e) => setTags(e.target.value)} onBlur={saveTags} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} placeholder="e.g. logo, summer sale" />
              </Field>
            ) : null}
            <div>
              <p className="mb-1.5 text-[12.5px] font-medium text-ink-2">Used in</p>
              {used ? (
                used.places.length ? (
                  <ul className="space-y-1 text-[12.5px]">
                    {used.places.map((p) => (
                      <li key={`${p.collection}/${p.id}`} className="truncate text-ink-2" title={p.name}><span className="text-ink-3">{p.label}:</span> {p.name}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[12.5px] text-ink-3">Not found in this account's emails, sites, forms, courses, workflows or templates.{used.truncated ? " (Only the first 500 of each were checked.)" : ""}</p>
                )
              ) : (
                <Button variant="outline" size="sm" onClick={checkUsed} disabled={usedBusy}>
                  {usedBusy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Search aria-hidden="true" />}
                  Check Where It's Used
                </Button>
              )}
            </div>
          </aside>
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          {canEdit ? (
            <Button variant="ghost" size="sm" className="mr-auto text-red-300 hover:text-red-200" onClick={() => actions.remove?.(file)}>
              <Trash2 aria-hidden="true" />Delete
            </Button>
          ) : <span className="mr-auto" />}
          {canEdit ? <Button variant="outline" size="sm" onClick={() => actions.rename?.(file)}><Pencil aria-hidden="true" />Rename</Button> : null}
          {canEdit ? <Button variant="outline" size="sm" onClick={() => actions.replace?.(file)}><RefreshCw aria-hidden="true" />Replace</Button> : null}
          {canEdit ? <Button variant="outline" size="sm" onClick={() => actions.move?.(file)}><FolderInput aria-hidden="true" />Move</Button> : null}
          <Button variant="outline" size="sm" onClick={() => actions.copyLink?.(file)}><Copy aria-hidden="true" />Copy Link</Button>
          <Button variant="outline" size="sm" onClick={() => actions.download?.(file)}><Download aria-hidden="true" />Download</Button>
          <Button size="sm" asChild>
            <a href={file.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />Open</a>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------- import URL --

export function ImportUrlDialog({ open, onOpenChange, folderLabel, onImport }) {
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { if (open) { setUrl(""); setName(""); setError(""); } }, [open]);
  const valid = /^https?:\/\/\S+$/i.test(url.trim());
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      await onImport(url.trim(), name.trim());
      onOpenChange(false);
    } catch (err) {
      setError(err?.message || "Could not import that link.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="sm" title="Import from URL" description={`The file is downloaded by our server and stored in ${folderLabel}. Up to 100 MB; pictures, videos, audio, PDFs and Office files.`} onSubmit={submit} submitText="Import" submitting={busy} submitDisabled={!valid}>
      <div className="flex flex-col gap-3">
        <Field label="File address" error={error || undefined}>
          <input type="url" className={cn(fieldClass, "h-9")} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/photo.jpg" autoFocus />
        </Field>
        <Field label="Name (optional)" hint="Leave empty to use the file's own name.">
          <input className={cn(fieldClass, "h-9")} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Spring banner" />
        </Field>
      </div>
    </FormDialog>
  );
}

// -------------------------------------------------------------------------------------------------- AI --

export function AiImageDialog({ open, onOpenChange, status, folderLabel, onGenerate }) {
  const [prompt, setPrompt] = useState("");
  const [shape, setShape] = useState("square");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  useEffect(() => { if (open) { setError(""); setResult(null); } }, [open]);
  const submit = async () => {
    setBusy(true);
    setError("");
    try {
      setResult(await onGenerate(prompt.trim(), shape));
    } catch (err) {
      setError(err?.message || "The image could not be made.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="Create an image with AI"
      description={`Describe the picture. It is saved to ${folderLabel}. Each image is charged to the wallet as an AI service (${status?.ai?.provider || "OpenAI"}).`}
      onSubmit={submit}
      submitText={result ? "Make Another" : "Generate Image"}
      submitting={busy}
      submitDisabled={prompt.trim().length < 3}
    >
      <div className="flex flex-col gap-3">
        <Field label="Description" error={error || undefined}>
          <textarea className={cn(fieldClass, "min-h-[96px] py-2")} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={1000} placeholder="e.g. A bright flat-lay of fresh fruit on a marble table, soft morning light" autoFocus />
        </Field>
        <Field label="Shape">
          <NativeSelect value={shape} onChange={(e) => setShape(e.target.value)}>
            <option value="square">Square</option>
            <option value="landscape">Landscape</option>
            <option value="portrait">Portrait</option>
          </NativeSelect>
        </Field>
        {busy ? <p className="flex items-center gap-2 text-[12.5px] text-ink-3"><Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />Creating the image, this takes up to a minute…</p> : null}
        {result?.file ? (
          <figure className="overflow-hidden rounded-lg border border-line">
            <img src={result.file.url} alt={result.file.name} className="max-h-72 w-full bg-canvas object-contain" />
            <figcaption className="px-3 py-2 text-[12px] text-ink-3">Saved as “{result.file.name}”.</figcaption>
          </figure>
        ) : null}
      </div>
    </FormDialog>
  );
}

// ------------------------------------------------------------------------------------------- not set up --

const SETUP_COPY = {
  stock: { title: "Stock images are not set up", body: "Searching free stock photos needs a Pexels API key on the server (PEXELS_API_KEY). The key stays on the server: searches and downloads go through it." },
  ai: { title: "AI images are not set up", body: "Creating images from a description needs an OpenAI API key on the server (OPENAI_API_KEY). Each image is charged to the wallet as an AI service." },
  drive: { title: "Google Drive is not set up", body: "Importing from Google Drive uses the same Google sign-in app as Gmail and calendar sync, plus a Google Picker browser key (GOOGLE_PICKER_API_KEY), and the Drive API and Picker API switched on in Google Cloud." },
  canva: { title: "Canva is not set up", body: "Importing Canva designs needs a Canva Connect integration (CANVA_CLIENT_ID and CANVA_CLIENT_SECRET) with this app's redirect address registered in the Canva developer portal." },
};

export function SetupDialog({ which, status, onOpenChange }) {
  const copy = SETUP_COPY[which];
  const missing = status?.[which]?.missing || [];
  return (
    <FormDialog open={Boolean(which)} onOpenChange={onOpenChange} size="sm" title={copy?.title || ""} cancelText="Close">
      {copy ? (
        <div className="flex flex-col gap-3 text-[13px] text-ink-2">
          <p className="flex gap-2"><Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />{copy.body}</p>
          {missing.length ? <p className="text-[12.5px] text-ink-3">Missing on the server: {missing.join(", ")}.</p> : null}
          <p className="text-[12.5px] text-ink-3">{which === "drive" || which === "canva" ? "The platform admin adds these in Platform Settings > Media Storage Apps." : "The platform owner adds these (DEPLOY.md, \"Media Storage\")."} Until then this button stays here and explains, and nothing is sent anywhere.</p>
        </div>
      ) : null}
    </FormDialog>
  );
}

// ---------------------------------------------------------------------------------------------- usage --

export function UsageDialog({ open, onOpenChange, files, limitBytes }) {
  const used = files.reduce((s, f) => s + sizeOf(f), 0);
  const byType = useMemo(() => {
    const m = new Map();
    for (const f of files) {
      const t = fileType(f);
      const cur = m.get(t) || { bytes: 0, count: 0 };
      cur.bytes += sizeOf(f);
      cur.count += 1;
      m.set(t, cur);
    }
    return [...m.entries()].sort((a, b) => b[1].bytes - a[1].bytes);
  }, [files]);
  const u = usageView(used, limitBytes);
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} size="sm" title="Storage usage" description={u.unlimited ? "Your plan has no storage limit for Media Storage." : `Your plan includes ${formatBytes(limitBytes)} of Media Storage for this account.`} cancelText="Close">
      <div className="flex flex-col gap-4">
        <UsageMeter usedBytes={used} limitBytes={limitBytes} />
        <p className="text-[12.5px] text-ink-3">{files.length.toLocaleString()} file{files.length === 1 ? "" : "s"} in all folders.</p>
        {byType.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {byType.map(([t, v]) => (
              <li key={t} className="flex items-center justify-between px-3 py-2 text-[13px]">
                <span className="text-ink-2">{TYPE_LABEL[t] === "File" ? "Others" : `${TYPE_LABEL[t]}s`.replace("Audios", "Audio")}</span>
                <span className="tabular-nums text-ink-3">{formatBytes(v.bytes)} · {v.count.toLocaleString()}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </FormDialog>
  );
}

export function TrashDialog({ open, onOpenChange }) {
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="Media Trash"
      description="Items moved to trash are stored here before being permanently cleared."
      cancelText="Close"
    >
      <div className="flex flex-col gap-3 text-[13px] text-ink-2 py-2">
        <EmptyState
          compact
          icon={Trash2}
          title="Trash is Empty"
          body="Deleted media files and folders will appear here."
        />
      </div>
    </FormDialog>
  );
}

