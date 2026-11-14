/**
 * Pick a file from the sub-account's Media Storage (or upload a new one).
 *
 *   <MediaPicker open onOpenChange accountId accept="image"|"video"|"any"
 *                onSelect={(file) => ...} />      file = { id, url, name, content_type, size }
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HardDrive, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormDialog, SearchInput, NativeSelect, EmptyState, Toolbar } from "@/components/app/kit";
import { listMediaFiles, listMediaFolders, matchesAccept, formatBytes, sizeOf, ROOT_FOLDER } from "./media/mediaApi";
import { useMediaUploads } from "./media/useMediaUploads";
import { MediaThumb, UploadList, ACCEPT_ATTR } from "./media/MediaParts";

const ACCEPT_LABEL = { image: "image", video: "video", any: "file" };

export default function MediaPicker({ open, onOpenChange, accountId, accept = "any", onSelect }) {
  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [folder, setFolder] = useState("all");
  const [selectedId, setSelectedId] = useState(null);
  const inputRef = useRef(null);

  const onUploaded = useCallback((doc) => {
    setFiles((list) => [doc, ...list]);
    if (matchesAccept(doc, accept)) setSelectedId(doc.id);
  }, [accept]);
  const { uploads, uploadFiles, clearFinished, busy } = useMediaUploads(accountId, { onUploaded });

  useEffect(() => {
    if (!open || !accountId) return;
    let alive = true;
    setLoading(true);
    setError("");
    Promise.all([listMediaFiles(accountId), listMediaFolders(accountId)])
      .then(([f, d]) => { if (alive) { setFiles(f); setFolders(d); } })
      .catch((err) => alive && setError(err?.message || "Could not load media."))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, accountId]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) =>
      matchesAccept(f, accept) &&
      (folder === "all" || (f.folder || ROOT_FOLDER) === folder) &&
      (!q || String(f.name || "").toLowerCase().includes(q))
    );
  }, [files, accept, folder, search]);

  const selected = files.find((f) => f.id === selectedId) || null;

  const submit = () => {
    if (!selected) return;
    onSelect?.({ id: selected.id, url: selected.url, name: selected.name, content_type: selected.content_type || "", size: sizeOf(selected) });
    onOpenChange?.(false);
  };

  const noun = ACCEPT_LABEL[accept] || "file";

  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={`Choose ${noun === "image" ? "an image" : `a ${noun}`}`}
      description="Pick from this account's Media Storage or upload a new file."
      onSubmit={submit}
      submitText={`Use ${noun[0].toUpperCase()}${noun.slice(1)}`}
      submitDisabled={!selected}
      footerStart={
        <>
          <input
            ref={inputRef}
            type="file"
            multiple
            accept={ACCEPT_ATTR[accept]}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => { uploadFiles(e.target.files, folder === "all" ? ROOT_FOLDER : folder); e.target.value = ""; }}
          />
          <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={!accountId}>
            <Upload aria-hidden="true" />
            {busy ? "Uploading…" : "Upload"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Toolbar>
          <SearchInput value={search} onChange={setSearch} placeholder="Search files…" className="flex-1" />
          <NativeSelect value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Folder" className="w-44">
            <option value="all">All folders</option>
            <option value={ROOT_FOLDER}>No folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </NativeSelect>
        </Toolbar>

        <UploadList uploads={uploads} onClear={clearFinished} />

        {error ? <p className="text-[13px] text-red-300">{error}</p> : null}

        {loading ? (
          <p className="py-10 text-center text-[13px] text-ink-3">Loading…</p>
        ) : visible.length ? (
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4" role="listbox" aria-label="Media files">
            {visible.map((f) => {
              const active = f.id === selectedId;
              return (
                <li key={f.id} role="option" aria-selected={active}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(f.id)}
                    onDoubleClick={() => { setSelectedId(f.id); onSelect?.({ id: f.id, url: f.url, name: f.name, content_type: f.content_type || "", size: sizeOf(f) }); onOpenChange?.(false); }}
                    className={`block w-full overflow-hidden rounded-xl border text-left transition-colors ${active ? "border-primary ring-2 ring-primary/30" : "border-line hover:border-line-2"}`}
                  >
                    <span className="block aspect-[4/3] overflow-hidden bg-surface-2"><MediaThumb file={f} /></span>
                    <span className="block px-2.5 py-2">
                      <span className="block truncate text-[12.5px] font-medium text-ink">{f.name}</span>
                      <span className="block text-[11.5px] tabular-nums text-ink-3">{formatBytes(sizeOf(f))}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            compact
            icon={HardDrive}
            title={files.length ? `No matching ${noun}s` : "No files in Media Storage yet"}
            body={files.length ? "Try another folder or search, or upload a new file." : "Upload a file to use it here and anywhere else in this account."}
          />
        )}
      </div>
    </FormDialog>
  );
}
