/**
 * Media Storage: real files in Firebase Storage (accounts/{accountId}/media/...) with a MediaFile doc each.
 * Folders are MediaFolder docs. Rename / move change only the doc, so a file's public URL never changes.
 */
import { useParams } from "react-router-dom";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  HardDrive, Upload, FileText, Trash2, FolderPlus, Folder, FolderOpen, MoreHorizontal, Copy, Pencil, FolderInput, ExternalLink, Image as ImageIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Page, PageHeader, Section, StatCard, StatGrid, EmptyState, Toolbar, SearchInput, Segmented, NativeSelect, FormDialog, Field, Pagination,
} from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import {
  listMediaFiles, listMediaFolders, createMediaFolder, renameMediaFolder, deleteMediaFolder,
  renameMediaFile, moveMediaFile, deleteMediaFile, kindOf, formatBytes, sizeOf, ROOT_FOLDER, MAX_FILE_BYTES,
} from "@/components/marketing/media/mediaApi";
import { useMediaUploads } from "@/components/marketing/media/useMediaUploads";
import { MediaThumb, UploadList } from "@/components/marketing/media/MediaParts";

const TYPE_FILTERS = [
  { key: "all", label: "All types" },
  { key: "image", label: "Images" },
  { key: "video", label: "Videos" },
  { key: "audio", label: "Audio" },
  { key: "document", label: "Documents" },
];

const fmtDate = (iso) => {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—";
};

export default function AccountMediaStorage() {
  const { accountId } = useParams();
  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [folder, setFolder] = useState("all");
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [view, setView] = useState("grid");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(48);
  const [preview, setPreview] = useState(null);
  const [moving, setMoving] = useState(null);
  const [moveTarget, setMoveTarget] = useState(ROOT_FOLDER);
  const [movingBusy, setMovingBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const dragDepth = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [f, d] = await Promise.all([listMediaFiles(accountId), listMediaFolders(accountId)]);
      setFiles(f);
      setFolders(d);
    } catch (err) {
      setLoadError(err?.message || "Could not load media.");
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => { load(); }, [load]);

  const onUploaded = useCallback((doc) => setFiles((list) => [doc, ...list]), []);
  const { uploads, uploadFiles, clearFinished, busy } = useMediaUploads(accountId, { onUploaded });

  const uploadFolder = folder === "all" ? ROOT_FOLDER : folder;
  const startUpload = (list) => {
    const arr = Array.from(list || []);
    const tooBig = arr.filter((f) => f.size > MAX_FILE_BYTES);
    if (tooBig.length) toast.error(`${tooBig.length} file${tooBig.length > 1 ? "s are" : " is"} over ${formatBytes(MAX_FILE_BYTES)} and won't upload.`);
    uploadFiles(arr, uploadFolder);
  };

  const folderName = (id) => (!id || id === ROOT_FOLDER ? "No folder" : folders.find((f) => f.id === id)?.name || "Unknown folder");
  const countIn = (id) => files.filter((f) => (f.folder || ROOT_FOLDER) === id).length;

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return files.filter((f) =>
      (folder === "all" || (f.folder || ROOT_FOLDER) === folder) &&
      (type === "all" || kindOf(f.content_type || "") === type) &&
      (!q || String(f.name || "").toLowerCase().includes(q))
    );
  }, [files, folder, type, search]);

  useEffect(() => { setPage(1); }, [folder, type, search]);
  const paged = visible.slice((page - 1) * pageSize, page * pageSize);

  const totalBytes = files.reduce((s, f) => s + sizeOf(f), 0);
  const imageCount = files.filter((f) => kindOf(f.content_type || "") === "image").length;

  // ---- folder actions ----
  const addFolder = async () => {
    const name = await promptText({ title: "New Folder", label: "Folder name", placeholder: "e.g. Product photos", confirmText: "Create Folder" });
    if (!name) return;
    try {
      const created = await createMediaFolder(accountId, name);
      setFolders((list) => [...list, created].sort((a, b) => a.name.localeCompare(b.name)));
      setFolder(created.id);
    } catch (err) {
      toast.error(err?.message || "Could not create the folder.");
    }
  };

  const renameFolder = async (f) => {
    const name = await promptText({ title: "Rename Folder", label: "Folder name", defaultValue: f.name, confirmText: "Rename Folder" });
    if (!name || name === f.name) return;
    try {
      await renameMediaFolder(f.id, name);
      setFolders((list) => list.map((x) => (x.id === f.id ? { ...x, name } : x)));
    } catch (err) {
      toast.error(err?.message || "Could not rename the folder.");
    }
  };

  const removeFolder = async (f) => {
    const inside = files.filter((x) => x.folder === f.id);
    const ok = await confirmAction({
      title: `Delete folder "${f.name}"?`,
      description: inside.length
        ? `The folder and the ${inside.length} file${inside.length > 1 ? "s" : ""} in it are permanently deleted. Emails, pages and funnels that use them will show broken images or links. This can't be undone.`
        : "The empty folder is deleted.",
      confirmText: inside.length ? `Delete Folder and ${inside.length} File${inside.length > 1 ? "s" : ""}` : "Delete Folder",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteMediaFolder(f, inside);
      setFiles((list) => list.filter((x) => x.folder !== f.id));
      setFolders((list) => list.filter((x) => x.id !== f.id));
      if (folder === f.id) setFolder("all");
      toast.success("Folder deleted.");
    } catch (err) {
      toast.error(err?.message || "Could not delete the folder.");
      load();
    }
  };

  // ---- file actions ----
  const copyUrl = async (f) => {
    try {
      await navigator.clipboard.writeText(f.url);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy. Open the file and copy the address instead.");
    }
  };

  const renameFile = async (f) => {
    const name = await promptText({ title: "Rename File", label: "File name", defaultValue: f.name, confirmText: "Rename File" });
    if (!name || name === f.name) return;
    try {
      await renameMediaFile(f.id, name);
      setFiles((list) => list.map((x) => (x.id === f.id ? { ...x, name } : x)));
      if (preview?.id === f.id) setPreview({ ...preview, name });
    } catch (err) {
      toast.error(err?.message || "Could not rename the file.");
    }
  };

  const openMove = (f) => { setMoving(f); setMoveTarget(f.folder || ROOT_FOLDER); };
  const submitMove = async () => {
    if (!moving) return;
    setMovingBusy(true);
    try {
      await moveMediaFile(moving.id, moveTarget);
      setFiles((list) => list.map((x) => (x.id === moving.id ? { ...x, folder: moveTarget } : x)));
      toast.success(`Moved to ${folderName(moveTarget)}.`);
      setMoving(null);
    } catch (err) {
      toast.error(err?.message || "Could not move the file.");
    } finally {
      setMovingBusy(false);
    }
  };

  const removeFile = async (f) => {
    const ok = await confirmAction({
      title: `Delete "${f.name}"?`,
      description: "The file is permanently deleted from storage. Anything that links to it will show a broken image or link. This can't be undone.",
      confirmText: "Delete File",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteMediaFile(f);
      setFiles((list) => list.filter((x) => x.id !== f.id));
      if (preview?.id === f.id) setPreview(null);
      toast.success("File deleted.");
    } catch (err) {
      toast.error(err?.message || "Could not delete the file.");
    }
  };

  // ---- drag and drop ----
  const dropProps = {
    onDragEnter: (e) => { if (!e.dataTransfer?.types?.includes("Files")) return; e.preventDefault(); dragDepth.current++; setDragging(true); },
    onDragOver: (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); },
    onDragLeave: () => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); },
    onDrop: (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      startUpload(e.dataTransfer.files);
    },
  };

  const FileMenu = ({ f }) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Actions for ${f.name}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => setPreview(f)}><ExternalLink aria-hidden="true" className="mr-2 h-4 w-4" />Preview</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copyUrl(f)}><Copy aria-hidden="true" className="mr-2 h-4 w-4" />Copy Link</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => renameFile(f)}><Pencil aria-hidden="true" className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openMove(f)}><FolderInput aria-hidden="true" className="mr-2 h-4 w-4" />Move to Folder</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => removeFile(f)} className="text-red-300 focus:text-red-200"><Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />Delete</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );

  const folderButton = (id, label, count, Icon) => {
    const active = folder === id;
    return (
      <button
        type="button"
        onClick={() => setFolder(id)}
        aria-current={active ? "true" : undefined}
        className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition-colors ${active ? "bg-surface-3 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"}`}
      >
        <Icon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="tabular-nums text-[12px] text-ink-3">{count}</span>
      </button>
    );
  };

  const currentFolderLabel = folder === "all" ? "All Files" : folderName(folder);
  const kindLabel = (f) => ({ image: "Image", video: "Video", audio: "Audio", document: "Document" }[kindOf(f.content_type || "")]);

  return (
    <Page>
      <PageHeader
        title="Media Storage"
        description="Images, videos and documents you can use in emails, sites, funnels and courses."
        actions={
          <>
            <Button size="sm" variant="outline" onClick={addFolder}>
              <FolderPlus aria-hidden="true" />
              New Folder
            </Button>
            <Button size="sm" onClick={() => inputRef.current?.click()}>
              <Upload aria-hidden="true" />
              {busy ? "Uploading…" : "Upload Files"}
            </Button>
          </>
        }
      />
      <input
        ref={inputRef}
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => { startUpload(e.target.files); e.target.value = ""; }}
      />

      <StatGrid className="lg:grid-cols-4">
        <StatCard label="Files" icon={FileText} value={files.length.toLocaleString()} />
        <StatCard label="Storage Used" icon={HardDrive} value={formatBytes(totalBytes)} hint={`Up to ${formatBytes(MAX_FILE_BYTES)} per file`} />
        <StatCard label="Images" icon={ImageIcon} value={imageCount.toLocaleString()} />
        <StatCard label="Folders" icon={Folder} value={folders.length.toLocaleString()} />
      </StatGrid>

      <UploadList uploads={uploads} onClear={clearFinished} />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)]">
        <Section title="Folders" bodyClassName="px-2 pb-3">
          <nav aria-label="Media folders" className="flex flex-col gap-0.5">
            {folderButton("all", "All Files", files.length, HardDrive)}
            {folderButton(ROOT_FOLDER, "No folder", countIn(ROOT_FOLDER), Folder)}
            {folders.map((f) => (
              <div key={f.id} className="group flex items-center gap-1">
                <div className="min-w-0 flex-1">{folderButton(f.id, f.name, countIn(f.id), folder === f.id ? FolderOpen : Folder)}</div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-7 w-7 shrink-0" aria-label={`Actions for folder ${f.name}`}>
                      <MoreHorizontal aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => renameFolder(f)}><Pencil aria-hidden="true" className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => removeFolder(f)} className="text-red-300 focus:text-red-200"><Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />Delete</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            ))}
          </nav>
        </Section>

        <section
          className={`panel relative transition-colors ${dragging ? "border-primary/70" : ""}`}
          aria-label={currentFolderLabel}
          {...dropProps}
        >
          <div className="flex items-start justify-between gap-4 px-5 pt-4 pb-3">
            <div className="min-w-0">
              <h2 className="text-[14px] font-semibold text-ink">{currentFolderLabel}</h2>
              <p className="mt-0.5 text-[12.5px] text-ink-3">
                {visible.length} file{visible.length === 1 ? "" : "s"} · Drop files here to upload{folder !== "all" ? ` to ${currentFolderLabel}` : ""}
              </p>
            </div>
          </div>
          <Toolbar className="border-y border-line px-5 py-3">
            <SearchInput value={search} onChange={setSearch} placeholder="Search files…" className="flex-1" />
            <NativeSelect value={type} onChange={(e) => setType(e.target.value)} aria-label="File type" className="w-36">
              {TYPE_FILTERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
            </NativeSelect>
            <Segmented aria-label="View" items={[{ key: "grid", label: "Grid" }, { key: "list", label: "List" }]} value={view} onChange={setView} />
          </Toolbar>

          {dragging ? (
            <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl bg-canvas/80">
              <p className="flex items-center gap-2 text-[14px] font-medium text-ink"><Upload aria-hidden="true" className="h-4 w-4" />Drop to upload</p>
            </div>
          ) : null}

          {loading ? (
            <p className="px-5 py-12 text-center text-[13px] text-ink-3">Loading…</p>
          ) : loadError ? (
            <EmptyState icon={HardDrive} title="Couldn't load your media" body={loadError} action={<Button size="sm" variant="outline" onClick={load}>Try Again</Button>} />
          ) : !visible.length ? (
            <EmptyState
              icon={HardDrive}
              title={files.length ? "No files match" : "No files yet"}
              body={files.length ? "Change the folder, type or search, or drop files here to upload." : "Upload images, videos and documents, or drag them onto this panel."}
              action={
                <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
                  <Upload aria-hidden="true" />
                  Upload Files
                </Button>
              }
            />
          ) : view === "grid" ? (
            <ul className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-3 xl:grid-cols-5">
              {paged.map((f) => (
                <li key={f.id} className="overflow-hidden rounded-xl border border-line bg-surface-1 transition-colors hover:border-line-2">
                  <button type="button" onClick={() => setPreview(f)} className="block aspect-[4/3] w-full overflow-hidden bg-surface-2" aria-label={`Preview ${f.name}`}>
                    <MediaThumb file={f} />
                  </button>
                  <div className="flex items-center gap-1 py-1.5 pl-3 pr-1">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-medium text-ink" title={f.name}>{f.name}</p>
                      <p className="text-[11.5px] tabular-nums text-ink-3">{formatBytes(sizeOf(f))}</p>
                    </div>
                    <FileMenu f={f} />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div>
              <div className="hidden grid-cols-[minmax(0,1fr)_100px_140px_100px_110px_40px] gap-4 border-b border-line px-5 py-2 text-[12px] font-medium text-ink-3 md:grid">
                <span>Name</span><span>Type</span><span>Folder</span><span className="text-right">Size</span><span>Added</span><span className="sr-only">Actions</span>
              </div>
              <ul className="divide-y divide-line">
                {paged.map((f) => (
                  <li key={f.id} className="grid grid-cols-[minmax(0,1fr)_auto_40px] items-center gap-4 px-5 py-2 transition-colors hover:bg-surface-2 md:grid-cols-[minmax(0,1fr)_100px_140px_100px_110px_40px]">
                    <button type="button" onClick={() => setPreview(f)} className="flex min-w-0 items-center gap-2.5 text-left text-[13.5px] font-medium text-ink transition-colors hover:text-blue-300">
                      <span className="h-8 w-8 shrink-0 overflow-hidden rounded-md border border-line"><MediaThumb file={f} /></span>
                      <span className="truncate">{f.name}</span>
                    </button>
                    <span className="hidden text-[13px] text-ink-3 md:block">{kindLabel(f)}</span>
                    <span className="hidden truncate text-[13px] text-ink-3 md:block">{folderName(f.folder)}</span>
                    <span className="text-right text-[13px] tabular-nums text-ink-3">{formatBytes(sizeOf(f))}</span>
                    <span className="hidden text-[13px] tabular-nums text-ink-3 md:block">{fmtDate(f.created_at)}</span>
                    <span className="flex justify-end"><FileMenu f={f} /></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {visible.length > pageSize || page > 1 ? (
            <Pagination className="border-t border-line px-5 py-3" page={page} pageSize={pageSize} total={visible.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} pageSizes={[24, 48, 96]} />
          ) : null}
        </section>
      </div>

      <Dialog open={Boolean(preview)} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="max-w-3xl gap-0 p-0">
          {preview ? (
            <>
              <div className="border-b border-line px-5 py-4 pr-12">
                <DialogTitle className="truncate text-[15px] font-semibold text-ink">{preview.name}</DialogTitle>
                <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
                  {kindLabel(preview)} · {formatBytes(sizeOf(preview))}
                  {preview.width && preview.height ? ` · ${preview.width}×${preview.height}` : ""}
                  {preview.duration ? ` · ${preview.duration}s` : ""} · {folderName(preview.folder)} · Added {fmtDate(preview.created_at)}
                </DialogDescription>
              </div>
              <div className="grid max-h-[60vh] place-items-center overflow-auto bg-canvas p-4">
                {kindOf(preview.content_type || "") === "image" ? (
                  <img src={preview.url} alt={preview.name} className="max-h-[56vh] max-w-full rounded-lg object-contain" />
                ) : kindOf(preview.content_type || "") === "video" ? (
                  <video src={preview.url} controls className="max-h-[56vh] max-w-full rounded-lg" />
                ) : kindOf(preview.content_type || "") === "audio" ? (
                  <audio src={preview.url} controls className="w-full" />
                ) : (
                  <EmptyState compact icon={FileText} title="No preview for this file type" body="Open the file in a new tab to view or download it." />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
                <Button variant="ghost" size="sm" className="mr-auto text-red-300 hover:text-red-200" onClick={() => removeFile(preview)}>
                  <Trash2 aria-hidden="true" />Delete
                </Button>
                <Button variant="outline" size="sm" onClick={() => renameFile(preview)}><Pencil aria-hidden="true" />Rename</Button>
                <Button variant="outline" size="sm" onClick={() => openMove(preview)}><FolderInput aria-hidden="true" />Move</Button>
                <Button variant="outline" size="sm" onClick={() => copyUrl(preview)}><Copy aria-hidden="true" />Copy Link</Button>
                <Button size="sm" asChild>
                  <a href={preview.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" />Open</a>
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <FormDialog
        open={Boolean(moving)}
        onOpenChange={(o) => !o && setMoving(null)}
        size="sm"
        title="Move to Folder"
        description={moving ? `Choose where "${moving.name}" should live. Its link stays the same.` : ""}
        onSubmit={submitMove}
        submitText="Move File"
        submitting={movingBusy}
        submitDisabled={moving && (moving.folder || ROOT_FOLDER) === moveTarget}
      >
        <Field label="Folder">
          <NativeSelect value={moveTarget} onChange={(e) => setMoveTarget(e.target.value)}>
            <option value={ROOT_FOLDER}>No folder</option>
            {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </NativeSelect>
        </Field>
      </FormDialog>
    </Page>
  );
}
