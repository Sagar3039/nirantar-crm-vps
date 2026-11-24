/**
 * The media library, GoHighLevel style: the Media Storage page (variant "page") and the picker every builder opens
 * (variant "picker": emails, sites, courses, documents, SMS / WhatsApp attachments) are this one component, so
 * browsing, search, upload and imports work the same everywhere.
 *
 *   Header      Connect Canva · Connect Drive · AI image (sparkle) · New folder · Upload ▾ (files / folder / URL) · ⋮
 *   Toolbar     source (My Media, Stock images, Google Drive, Canva) · search (all folders, or stock) · sort · type · grid/list
 *   Folders >   breadcrumb (each part is a drop target) · selection actions · storage used
 *   Content     folders + files (grid or list), drag files in from the computer anywhere, drag items onto folders
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  ChevronDown, ChevronRight, Copy, Download, ExternalLink, FolderInput, FolderPlus, FolderUp, Info, LayoutGrid, Link2, List,
  Loader2, MoreHorizontal, MoreVertical, Pencil, RefreshCw, Sparkles, Trash2, Upload, X, CheckSquare, HardDrive, Check,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { PageHeader, SearchInput, NativeSelect, Pagination } from "@/components/app/kit";
import { confirmAction, promptText } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { canPerform, getScopedUser } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import {
  ROOT_FOLDER, SORT_OPTIONS, TYPE_FILTERS, DEFAULT_SORT, breadcrumbs, visibleFiles, visibleFolders, folderStats, planMove,
  planDelete, selectionKey, parseSelectionKey, rangeSelect, formatBytes, formatDimensions, typeLabel, sizeOf, modifiedAt,
  matchesAccept, folderPath,
} from "./mediaModel";
import {
  createMediaFolder, renameMediaFolder, moveMediaFolder, renameMediaFile, moveMediaFile, deleteMediaFile, deleteMediaFolderDoc,
  setMediaTags, replaceMediaFile, fileDownloadLink, zipMedia, startDownload, importFromUrl, generateAiImage,
} from "./mediaApi";
import { useMediaLibrary } from "./useMediaLibrary";
import { useMediaUploads, filesFromDrop } from "./useMediaUploads";
import { MediaThumb, UploadList, UsageMeter, DriveMark, CanvaMark, EmptyArt, FolderGlyph, ACCEPT_ATTR } from "./MediaParts";
import { MoveDialog, DetailsDialog, ImportUrlDialog, AiImageDialog, SetupDialog, UsageDialog, TrashDialog } from "./MediaDialogs";
import { StockPanel, DrivePanel, CanvaPanel, importWithDrivePicker } from "./MediaSources";
import { connectSource } from "./integrations";

const ITEM_MIME = "application/x-nirantar-media";
const PAGE_SIZES = [60, 120, 240];
const SOURCES = [
  { key: "my", label: "My Media" },
  { key: "stock", label: "Stock Images" },
  { key: "drive", label: "Google Drive" },
  { key: "canva", label: "Canva" },
];

const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes("Files");
const hasItems = (e) => Array.from(e.dataTransfer?.types || []).includes(ITEM_MIME);

async function inBatches(list, size, fn) {
  for (let i = 0; i < list.length; i += size) await Promise.all(list.slice(i, i + size).map(fn));
}

export default function MediaLibrary({ accountId, variant = "page", accept = "any", multiple = false, onSelectionChange, onPick }) {
  const isPage = variant === "page";
  const lib = useMediaLibrary(accountId);
  const { files, folders, status } = lib;
  const { user } = useAuth();
  const scoped = useMemo(() => getScopedUser(user, accountId), [user, accountId]);
  const canEdit = canPerform(scoped, "general", "edit");
  const canDelete = canPerform(scoped, "general", "delete");

  const [source, setSource] = useState("my");
  const [folder, setFolder] = useState(ROOT_FOLDER);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [type, setType] = useState("all"); // a picker's accept mode already narrows what is shown
  const [view, setView] = useState("grid");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]);
  const [selected, setSelected] = useState(() => new Set());
  const [anchor, setAnchor] = useState(null);
  const [details, setDetails] = useState(null);
  const [moving, setMoving] = useState(null); // { keys, label }
  const [dialog, setDialog] = useState(null); // "url" | "ai" | "usage"
  const [setup, setSetup] = useState(null); // "stock" | "ai" | "drive" | "canva"
  const [dropTarget, setDropTarget] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const [working, setWorking] = useState(false);
  const fileRef = useRef(null);
  const folderRef = useRef(null);
  const replaceRef = useRef(null);
  const replacing = useRef(null);
  const rootRef = useRef(null);
  const dragDepth = useRef(0);

  // ---------------------------------------------------------------------------------------- derived --
  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  useEffect(() => { if (folder !== ROOT_FOLDER && !lib.loading && !folderIds.has(folder)) setFolder(ROOT_FOLDER); }, [folder, folderIds, lib.loading]);
  const stats = useMemo(() => folderStats(folders, files), [folders, files]);
  const usedBytes = useMemo(() => files.reduce((s, f) => s + sizeOf(f), 0), [files]);
  const trail = useMemo(() => breadcrumbs(folders, folder), [folders, folder]);
  const folderLabel = folder === ROOT_FOLDER ? "Folders (top level)" : trail[trail.length - 1]?.name || "this folder";
  const shownFolders = useMemo(() => visibleFolders(folders, { folder, search, type, sort, stats }), [folders, folder, search, type, sort, stats]);
  const shownFiles = useMemo(() => visibleFiles(files, { folder, search, type, sort, accept, folders }), [files, folder, search, type, sort, accept, folders]);
  const items = useMemo(() => [
    ...shownFolders.map((f) => ({ kind: "folder", key: selectionKey("folder", f.id), data: f })),
    ...shownFiles.map((f) => ({ kind: "file", key: selectionKey("file", f.id), data: f })),
  ], [shownFolders, shownFiles]);
  const orderKeys = useMemo(() => items.map((i) => i.key), [items]);
  const paged = items.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => { setPage(1); }, [folder, search, type, sort, source]);
  const keepSelection = useRef(false);
  useEffect(() => {
    if (keepSelection.current) {
      keepSelection.current = false;
      return;
    }
    setSelected(new Set());
    setAnchor(null);
  }, [folder, source]);
  // Selection never holds items that were there and are gone (deleted or moved by someone else). Items not seen yet
  // stay: a file the server just imported is selected before its record arrives.
  const seenKeys = useRef(new Set());
  useEffect(() => {
    const present = new Set([...files.map((f) => selectionKey("file", f.id)), ...folders.map((f) => selectionKey("folder", f.id))]);
    setSelected((s) => {
      const next = new Set([...s].filter((k) => present.has(k) || !seenKeys.current.has(k)));
      return next.size === s.size ? s : next;
    });
    for (const k of present) seenKeys.current.add(k);
  }, [files, folders]);
  const selectedFiles = useMemo(() => [...selected].map(parseSelectionKey).filter((x) => x.kind === "file").map((x) => files.find((f) => f.id === x.id)).filter(Boolean), [selected, files]);
  useEffect(() => { onSelectionChange?.(selectedFiles); }, [selectedFiles, onSelectionChange]);

  // ---------------------------------------------------------------------------------------- uploads --
  const getLibrary = useCallback(() => ({ files, folders, usedBytes, limitBytes: status?.limitBytes, accept }), [files, folders, usedBytes, status, accept]);
  const afterAdded = useCallback((docs) => {
    if (isPage || !docs.length) return;
    // In a picker, what was just added is what the person wants to use.
    const match = docs.find((d) => matchesAccept(d, accept));
    if (match) setSelected(new Set([selectionKey("file", match.id)]));
  }, [isPage, accept]);
  const onUploaded = useCallback((doc) => afterAdded([doc]), [afterAdded]);
  const { uploads, uploadFiles, clearFinished, busy: uploading } = useMediaUploads(accountId, { getLibrary, onUploaded });

  const startUpload = useCallback((list, target = folder) => {
    if (!canEdit) return toast.error("Viewers can't upload files.");
    if (source !== "my") setSource("my");
    uploadFiles(list, target);
    return null;
  }, [canEdit, folder, source, uploadFiles]);

  useEffect(() => {
    folderRef.current?.setAttribute("webkitdirectory", "");
    folderRef.current?.setAttribute("directory", "");
  }, []);

  // Drop files from the computer anywhere (the whole window on the page, the dialog in a picker).
  useEffect(() => {
    const target = isPage ? window : rootRef.current;
    if (!target || !canEdit) return undefined;
    const enter = (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current += 1; setDragOver(true); };
    const over = (e) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = (e) => { if (!hasFiles(e)) return; dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragOver(false); };
    const drop = async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth.current = 0;
      setDragOver(false);
      const list = await filesFromDrop(e.dataTransfer);
      startUpload(list, folder);
    };
    target.addEventListener("dragenter", enter);
    target.addEventListener("dragover", over);
    target.addEventListener("dragleave", leave);
    target.addEventListener("drop", drop);
    return () => {
      target.removeEventListener("dragenter", enter);
      target.removeEventListener("dragover", over);
      target.removeEventListener("dragleave", leave);
      target.removeEventListener("drop", drop);
    };
  }, [isPage, canEdit, folder, startUpload]);

  // ------------------------------------------------------------------------------------- folder ops --
  const addFolder = async () => {
    if (!canEdit) return;
    const name = await promptText({ title: "New Folder", label: "Folder name", placeholder: "e.g. Product photos", confirmText: "Create Folder" });
    if (!name) return;
    try {
      await createMediaFolder(accountId, name, folder, folders);
      toast.success(`Folder "${name.trim()}" created.`);
    } catch (err) {
      toast.error(err?.message || "Could not create the folder.");
    }
  };

  const renameItem = async (item) => {
    const isFolder = item.kind === "folder";
    const cur = item.data.name;
    const name = await promptText({ title: isFolder ? "Rename Folder" : "Rename File", label: isFolder ? "Folder name" : "File name", defaultValue: cur, confirmText: "Rename" });
    if (!name || name === cur) return;
    try {
      if (isFolder) await renameMediaFolder(item.data.id, name, folders);
      else {
        const clean = await renameMediaFile(item.data.id, name, files, folderIds);
        if (details?.id === item.data.id) setDetails((d) => ({ ...d, name: clean }));
      }
    } catch (err) {
      toast.error(err?.message || "Could not rename.");
    }
  };

  const moveKeys = async (keys, target) => {
    const parsed = keys.map(parseSelectionKey);
    const plan = planMove({ fileIds: parsed.filter((x) => x.kind === "file").map((x) => x.id), folderIds: parsed.filter((x) => x.kind === "folder").map((x) => x.id), target, files, folders });
    if (!plan.files.length && !plan.folders.length) {
      if (plan.skipped.length) toast.error(plan.skipped[0].reason);
      return;
    }
    setWorking(true);
    try {
      await inBatches(plan.folders, 5, (f) => moveMediaFolder(f.id, target, f.renamed ? f.name : null));
      await inBatches(plan.files, 5, (f) => moveMediaFile(f.id, target, f.renamed ? f.name : null));
      const n = plan.files.length + plan.folders.length;
      const where = target === ROOT_FOLDER ? "Folders" : folders.find((f) => f.id === target)?.name || "the folder";
      const renamed = [...plan.files, ...plan.folders].filter((x) => x.renamed).length;
      toast.success(`Moved ${n} item${n === 1 ? "" : "s"} to ${where}.${renamed ? ` ${renamed} renamed because the name was taken there.` : ""}`);
      setSelected(new Set());
    } catch (err) {
      toast.error(err?.message || "Could not move.");
    } finally {
      setWorking(false);
    }
  };

  const deleteKeys = async (keys) => {
    if (!canDelete) return toast.error("You don't have permission to delete media.");
    const parsed = keys.map(parseSelectionKey);
    const plan = planDelete({ fileIds: parsed.filter((x) => x.kind === "file").map((x) => x.id), folderIds: parsed.filter((x) => x.kind === "folder").map((x) => x.id), files, folders });
    const nFolders = plan.folders.length;
    const nFiles = plan.files.length;
    if (!nFolders && !nFiles) return null;
    const single = keys.length === 1 ? (parsed[0].kind === "folder" ? folders.find((f) => f.id === parsed[0].id)?.name : files.find((f) => f.id === parsed[0].id)?.name) : null;
    const what = [nFiles ? `${nFiles} file${nFiles === 1 ? "" : "s"} (${formatBytes(plan.bytes)})` : "", nFolders ? `${nFolders} folder${nFolders === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ");
    const ok = await confirmAction({
      title: single ? `Delete "${single}"?` : `Delete ${keys.length} items?`,
      description: nFiles
        ? `This permanently deletes ${what}${nFolders ? ", including everything inside the folders" : ""}. Emails, pages and funnels that use them will show broken images or links. This can't be undone.`
        : `The empty folder${nFolders === 1 ? " is" : "s are"} deleted.`,
      confirmText: nFiles ? `Delete ${nFiles} File${nFiles === 1 ? "" : "s"}` : `Delete Folder${nFolders === 1 ? "" : "s"}`,
      tone: "danger",
    });
    if (!ok) return null;
    setWorking(true);
    const toastId = nFiles > 3 ? toast.loading(`Deleting ${nFiles} files…`) : null;
    let failed = 0;
    try {
      await inBatches(plan.files, 4, (f) => deleteMediaFile(f).catch(() => { failed += 1; }));
      if (!failed) for (const id of plan.folders) await deleteMediaFolderDoc(id);
      if (details && plan.files.some((f) => f.id === details.id)) setDetails(null);
      setSelected(new Set());
      if (failed) toast.error(`${failed} file${failed === 1 ? "" : "s"} could not be deleted; the folders were kept.`);
      else toast.success(`Deleted ${what}.`);
    } catch (err) {
      toast.error(err?.message || "Could not delete.");
    } finally {
      if (toastId) toast.dismiss(toastId);
      setWorking(false);
    }
    return null;
  };

  const downloadKeys = async (keys) => {
    const parsed = keys.map(parseSelectionKey);
    const fileIds = parsed.filter((x) => x.kind === "file").map((x) => x.id);
    const fIds = parsed.filter((x) => x.kind === "folder").map((x) => x.id);
    try {
      if (fileIds.length === 1 && !fIds.length) {
        const res = await fileDownloadLink(accountId, fileIds[0]);
        startDownload(res.url, res.file_name);
        return;
      }
      const toastId = toast.loading("Preparing the zip…");
      try {
        const res = await zipMedia(accountId, { fileIds, folderIds: fIds });
        toast.dismiss(toastId);
        startDownload(res.url, res.file_name);
        toast.success(`Downloading ${res.files} file${res.files === 1 ? "" : "s"} (${formatBytes(res.size_bytes)}).${res.missing?.length ? ` ${res.missing.length} could not be found.` : ""}`);
      } catch (err) {
        toast.dismiss(toastId);
        throw err;
      }
    } catch (err) {
      toast.error(err?.message || "Could not prepare the download.");
    }
  };

  const copyLink = async (f) => {
    try {
      await navigator.clipboard.writeText(f.url);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy. Open the file and copy the address instead.");
    }
  };

  const startReplace = (f) => {
    replacing.current = f;
    replaceRef.current?.click();
  };
  const doReplace = async (file) => {
    const target = replacing.current;
    replacing.current = null;
    if (!file || !target) return;
    const ok = await confirmAction({ title: `Replace "${target.name}"?`, description: `"${file.name}" takes its place under the same link, so every email, page and funnel that uses it shows the new file. The old version is gone for good.`, confirmText: "Replace File" });
    if (!ok) return;
    const toastId = toast.loading(`Replacing ${target.name}…`);
    try {
      const updated = await replaceMediaFile({ accountId, target, file });
      toast.dismiss(toastId);
      toast.success("File replaced. Its link stays the same.");
      if (details?.id === target.id) setDetails({ ...target, ...updated });
    } catch (err) {
      toast.dismiss(toastId);
      toast.error(err?.message || "Could not replace the file.");
    }
  };

  const setTags = async (f, list) => {
    try {
      const tags = await setMediaTags(f.id, list);
      if (details?.id === f.id) setDetails((d) => ({ ...d, tags }));
    } catch (err) {
      toast.error(err?.message || "Could not save the tags.");
    }
  };

  // ------------------------------------------------------------------------------------ integrations --
  const configured = (which) => Boolean(status?.[which]?.configured);
  const onImported = useCallback((docs) => {
    if (!docs?.length) return;
    if (!isPage) {
      const target = docs[0].folder || ROOT_FOLDER;
      // Switching to the folder would clear the selection: keep the one afterAdded makes.
      if (source !== "my" || folder !== target) keepSelection.current = true;
      setSource("my");
      setSearch("");
      setFolder(target);
    }
    afterAdded(docs);
  }, [isPage, afterAdded, source, folder]);

  const driveAction = async () => {
    if (!status) return;
    if (!configured("drive")) return setSetup("drive");
    if (!canEdit) return setSource("drive");
    try {
      if (!status.drive.connected || status.drive.status === "needs_reauth") {
        const res = await connectSource(accountId, "drive");
        const s = await lib.refreshStatus();
        if (!s?.drive?.connected || res?.popupClosed) return;
      }
      await importWithDrivePicker({ accountId, folder, accept, onImported });
    } catch (err) {
      toast.error(err?.message || "Could not import from Google Drive.");
      lib.refreshStatus();
    }
    return null;
  };

  const canvaAction = async () => {
    if (!status) return;
    if (!configured("canva")) return setSetup("canva");
    if (!status.canva.connected && canEdit) {
      try {
        await connectSource(accountId, "canva");
      } catch (err) {
        toast.error(err?.message || "The connection failed.");
      }
      await lib.refreshStatus();
    }
    setSource("canva");
    return null;
  };

  const aiAction = () => {
    if (!status) return;
    if (!configured("ai")) return setSetup("ai");
    setDialog("ai");
    return null;
  };

  const onSourceChange = (next) => {
    if (next !== "my" && status && !configured(next)) {
      setSetup(next);
      return;
    }
    setSource(next);
  };

  // ---------------------------------------------------------------------------------------- selection --
  const toggleKey = (key, e) => {
    setSelected((s) => {
      if (e?.shiftKey && anchor) return rangeSelect(orderKeys, anchor, key, s);
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
    setAnchor(key);
  };
  const selectAll = () => setSelected(new Set(orderKeys.filter((k) => isPage || k.startsWith("file:"))));

  const openItem = (item, e) => {
    if (e?.metaKey || e?.ctrlKey || e?.shiftKey) return toggleKey(item.key, e);
    if (item.kind === "folder") {
      setSearch("");
      setFolder(item.data.id);
      return null;
    }
    if (!isPage) {
      // Picker: a click chooses, a second file replaces it (or adds, when several may be chosen).
      if (!matchesAccept(item.data, accept)) return toast.error(`Choose ${accept === "image" ? "an image" : `a ${accept} file`} here.`);
      setSelected((s) => {
        if (!multiple) return new Set([item.key]);
        const n = new Set(s);
        if (n.has(item.key)) n.delete(item.key);
        else n.add(item.key);
        return n;
      });
      setAnchor(item.key);
      return null;
    }
    setDetails(item.data);
    return null;
  };

  // ------------------------------------------------------------------------------------- drag items --
  const dragProps = (item) => (canEdit ? {
    draggable: true,
    onDragStart: (e) => {
      const keys = selected.has(item.key) ? [...selected] : [item.key];
      e.dataTransfer.setData(ITEM_MIME, JSON.stringify(keys));
      e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => setDropTarget(null),
  } : {});

  const dropProps = (targetId) => ({
    onDragOver: (e) => {
      if (!canEdit || (!hasItems(e) && !hasFiles(e))) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = hasItems(e) ? "move" : "copy";
      if (dropTarget !== targetId) setDropTarget(targetId);
    },
    onDragLeave: () => setDropTarget((t) => (t === targetId ? null : t)),
    onDrop: async (e) => {
      if (!canEdit) return;
      setDropTarget(null);
      if (hasItems(e)) {
        e.preventDefault();
        e.stopPropagation();
        let keys = [];
        try { keys = JSON.parse(e.dataTransfer.getData(ITEM_MIME) || "[]"); } catch { keys = []; }
        keys = keys.filter((k) => k !== selectionKey("folder", targetId));
        if (keys.length) await moveKeys(keys, targetId);
        return;
      }
      if (hasFiles(e)) {
        // Files from the computer dropped on a folder go into that folder.
        e.preventDefault();
        e.stopPropagation();
        dragDepth.current = 0;
        setDragOver(false);
        startUpload(await filesFromDrop(e.dataTransfer), targetId);
      }
    },
  });

  // -------------------------------------------------------------------------------------------- menus --
  const itemMenu = (item, className) => {
    const f = item.data;
    const isFolder = item.kind === "folder";
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className={cn("h-7 w-7", className)} aria-label={`Actions for ${f.name}`} onClick={(e) => e.stopPropagation()}>
            <MoreHorizontal aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
          {isFolder ? (
            <DropdownMenuItem onSelect={() => { setSearch(""); setFolder(f.id); }}><FolderGlyph className="mr-2 h-4 w-4" />Open</DropdownMenuItem>
          ) : (
            <>
              <DropdownMenuItem onSelect={() => setDetails(f)}><Info aria-hidden="true" className="mr-2 h-4 w-4" />Preview and Details</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => copyLink(f)}><Copy aria-hidden="true" className="mr-2 h-4 w-4" />Copy Link</DropdownMenuItem>
              <DropdownMenuItem asChild><a href={f.url} target="_blank" rel="noreferrer"><ExternalLink aria-hidden="true" className="mr-2 h-4 w-4" />Open in New Tab</a></DropdownMenuItem>
            </>
          )}
          <DropdownMenuItem onSelect={() => downloadKeys([item.key])}><Download aria-hidden="true" className="mr-2 h-4 w-4" />{isFolder ? "Download as Zip" : "Download"}</DropdownMenuItem>
          {canEdit ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => renameItem(item)}><Pencil aria-hidden="true" className="mr-2 h-4 w-4" />Rename</DropdownMenuItem>
              {!isFolder ? <DropdownMenuItem onSelect={() => startReplace(f)}><RefreshCw aria-hidden="true" className="mr-2 h-4 w-4" />Replace</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => setMoving({ keys: [item.key], label: f.name })}><FolderInput aria-hidden="true" className="mr-2 h-4 w-4" />Move to…</DropdownMenuItem>
            </>
          ) : null}
          {canDelete ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => deleteKeys([item.key])} className="text-red-300 focus:text-red-200"><Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />Move to Trash</DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const uploadButton = (
    <div className="flex">
      <Button size={isPage ? "default" : "sm"} className="rounded-r-none" onClick={() => fileRef.current?.click()} disabled={!canEdit}>
        {uploading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Upload aria-hidden="true" />}
        Upload
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size={isPage ? "default" : "sm"} className="rounded-l-none border-l border-white/25 px-2" aria-label="More upload options" disabled={!canEdit}>
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => fileRef.current?.click()}><Upload aria-hidden="true" className="mr-2 h-4 w-4" />Upload Files</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => folderRef.current?.click()}><FolderUp aria-hidden="true" className="mr-2 h-4 w-4" />Upload Folder</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("url")}><Link2 aria-hidden="true" className="mr-2 h-4 w-4" />Import from URL</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  const driveConnected = Boolean(status?.drive?.connected);
  const canvaConnected = Boolean(status?.canva?.connected);
  const actions = (
    <>
      <Button variant="outline" size={isPage ? "default" : "sm"} onClick={canvaAction} disabled={!status}>
        <CanvaMark />
        {canvaConnected ? "Canva" : "Connect Canva"}
      </Button>
      <Button variant="outline" size={isPage ? "default" : "sm"} onClick={driveAction} disabled={!status}>
        <DriveMark />
        {driveConnected ? "Google Drive" : "Connect Drive"}
      </Button>
      {canEdit ? (
        <Button variant="outline" size="icon" className={isPage ? undefined : "h-8 w-8"} onClick={aiAction} disabled={!status} aria-label="Create an image with AI" title="Create an image with AI">
          <Sparkles aria-hidden="true" className="text-violet-400" />
        </Button>
      ) : null}
      {canEdit ? (
        <Button variant="outline" size="icon" className={isPage ? undefined : "h-8 w-8"} onClick={addFolder} aria-label="New folder" title="New folder">
          <FolderPlus aria-hidden="true" />
        </Button>
      ) : null}
      {uploadButton}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="icon" className={isPage ? undefined : "h-8 w-8"} aria-label="More actions">
            <MoreVertical aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => { setSource("my"); selectAll(); }} disabled={!orderKeys.length}><CheckSquare aria-hidden="true" className="mr-2 h-4 w-4" />Select All</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => downloadKeys([selectionKey("folder", folder)])} disabled={!files.length}><Download aria-hidden="true" className="mr-2 h-4 w-4" />Download All in This Folder</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("usage")}><HardDrive aria-hidden="true" className="mr-2 h-4 w-4" />Storage Usage</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("trash")}><Trash2 aria-hidden="true" className="mr-2 h-4 w-4" />Trash</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { lib.reload(); lib.refreshStatus(); }}><RefreshCw aria-hidden="true" className="mr-2 h-4 w-4" />Refresh</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );

  // ------------------------------------------------------------------------------------------- render --
  const searching = Boolean(search.trim());
  const selCount = selected.size;
  const pathOf = (f) => folderPath(folders, f.folder || ROOT_FOLDER).map((x) => x.name).join(" / ");

  const checkBox = (item) => {
    const on = selected.has(item.key);
    if (!isPage && item.kind === "folder") return null;
    return (
      <button
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={`Select ${item.data.name}`}
        onClick={(e) => {
          e.stopPropagation();
          if (!isPage && !multiple) setSelected(on ? new Set() : new Set([item.key]));
          else toggleKey(item.key, e);
        }}
        className={cn(
          "grid h-5 w-5 shrink-0 place-items-center rounded border transition-opacity",
          on ? "border-primary bg-primary text-white opacity-100" : "border-line-2 bg-surface-1/90 text-transparent",
          !on && !selCount ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100" : "opacity-100"
        )}
      >
        <Check aria-hidden="true" className="h-3.5 w-3.5" />
      </button>
    );
  };

  const gridView = (
    <ul className={cn("grid gap-3 p-5", isPage ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6" : "grid-cols-2 sm:grid-cols-3 md:grid-cols-4")} aria-label="Media">
      {paged.map((item) => {
        const f = item.data;
        const on = selected.has(item.key);
        const isFolder = item.kind === "folder";
        const s = isFolder ? stats.get(f.id) : null;
        return (
          <li
            key={item.key}
            className={cn("group relative overflow-hidden rounded-xl border bg-surface-1 transition-colors", on ? "border-primary ring-2 ring-primary/30" : "border-line hover:border-line-2", dropTarget === f.id && isFolder ? "border-primary bg-primary/10" : "")}
            {...dragProps(item)}
            {...(isFolder ? dropProps(f.id) : {})}
          >
            <button type="button" onClick={(e) => openItem(item, e)} onDoubleClick={() => { if (!isPage && !isFolder && matchesAccept(f, accept)) onPick?.([f]); }} className="block w-full text-left" aria-label={isFolder ? `Open folder ${f.name}` : isPage ? `Preview ${f.name}` : `Choose ${f.name}`}>
              <span className="grid aspect-[4/3] w-full place-items-center overflow-hidden bg-surface-2">
                {isFolder ? <FolderGlyph className="h-14 w-14" /> : <MediaThumb file={f} />}
              </span>
            </button>
            <div className="absolute left-2 top-2">{checkBox(item)}</div>
            <div className="flex items-center gap-1 py-1.5 pl-3 pr-1">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[12.5px] font-medium text-ink" title={f.name}>{f.name}</p>
                <p className="truncate text-[11.5px] tabular-nums text-ink-3">
                  {isFolder ? `${s?.files || 0} file${s?.files === 1 ? "" : "s"}${s?.folders ? ` · ${s.folders} folder${s.folders === 1 ? "" : "s"}` : ""}` : `${typeLabel(f)} · ${formatBytes(sizeOf(f))}`}
                  {searching && !isFolder && pathOf(f) ? ` · ${pathOf(f)}` : ""}
                </p>
              </div>
              {itemMenu(item)}
            </div>
          </li>
        );
      })}
    </ul>
  );

  const listView = (
    <div className="min-w-0 overflow-x-auto">
      <table className="w-full min-w-[860px] text-left" aria-label="Media">
        <thead>
          <tr className="border-b border-line text-[12px] font-medium text-ink-3">
            <th scope="col" className="w-10 py-2 pl-5"><span className="sr-only">Select</span></th>
            <th scope="col" className="py-2 pr-3 font-medium">Name</th>
            <th scope="col" className="w-24 py-2 pr-3 font-medium">Type</th>
            <th scope="col" className="w-24 py-2 pr-3 text-right font-medium">Size</th>
            <th scope="col" className="w-28 py-2 pr-3 font-medium">Dimensions</th>
            <th scope="col" className="w-32 py-2 pr-3 font-medium">Modified</th>
            <th scope="col" className="w-36 py-2 pr-3 font-medium">Uploaded by</th>
            <th scope="col" className="w-12 py-2 pr-5"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {paged.map((item) => {
            const f = item.data;
            const isFolder = item.kind === "folder";
            const s = isFolder ? stats.get(f.id) : null;
            return (
              <tr
                key={item.key}
                className={cn("group transition-colors hover:bg-surface-2", selected.has(item.key) ? "bg-primary/10" : "", dropTarget === f.id && isFolder ? "bg-primary/15" : "")}
                {...dragProps(item)}
                {...(isFolder ? dropProps(f.id) : {})}
              >
                <td className="py-2 pl-5">{checkBox(item)}</td>
                <td className="max-w-0 py-2 pr-3">
                  <button type="button" onClick={(e) => openItem(item, e)} onDoubleClick={() => { if (!isPage && !isFolder && matchesAccept(f, accept)) onPick?.([f]); }} className="flex w-full min-w-0 items-center gap-2.5 text-left text-[13.5px] font-medium text-ink transition-colors hover:text-blue-300">
                    <span className="grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-md border border-line">{isFolder ? <FolderGlyph className="h-5 w-5" /> : <MediaThumb file={f} iconClassName="h-4 w-4" />}</span>
                    <span className="min-w-0">
                      <span className="block truncate">{f.name}</span>
                      {searching && !isFolder && pathOf(f) ? <span className="block truncate text-[11.5px] font-normal text-ink-3">{pathOf(f)}</span> : null}
                    </span>
                  </button>
                </td>
                <td className="py-2 pr-3 text-[13px] text-ink-3">{isFolder ? "Folder" : typeLabel(f)}</td>
                <td className="py-2 pr-3 text-right text-[13px] tabular-nums text-ink-3">{isFolder ? `${s?.files || 0} file${s?.files === 1 ? "" : "s"}` : formatBytes(sizeOf(f))}</td>
                <td className="py-2 pr-3 text-[13px] tabular-nums text-ink-3">{isFolder ? "" : formatDimensions(f) || "—"}</td>
                <td className="py-2 pr-3 text-[13px] tabular-nums text-ink-3">{fmtDate(modifiedAt(f))}</td>
                <td className="max-w-0 truncate py-2 pr-3 text-[13px] text-ink-3">{isFolder ? "" : f.uploaded_by_name || "—"}</td>
                <td className="py-2 pr-5 text-right">{itemMenu(item)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  const myMedia = lib.loading ? (
    <p className="px-5 py-16 text-center text-[13px] text-ink-3">Loading…</p>
  ) : lib.error ? (
    <div className="flex flex-col items-center gap-3 px-5 py-16 text-center">
      <p className="text-[13px] text-red-300">{lib.error}</p>
      <Button size="sm" variant="outline" onClick={lib.reload}>Try Again</Button>
    </div>
  ) : !items.length ? (
    <div className="flex flex-col items-center gap-3 px-5 py-16 text-center">
      <EmptyArt />
      <p className="text-[15px] text-ink-2">No media files found</p>
      <p className="max-w-md text-[13px] text-ink-3">
        {searching
          ? `Nothing in any folder matches “${search.trim()}”.`
          : type !== "all"
            ? "No files of this type here. Change the type filter, or upload some."
            : canEdit ? "Upload files or a folder, drop them anywhere on this page, or import from a link, Google Drive, Canva or stock photos." : "Nothing has been uploaded here yet."}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {searching && configured("stock") ? <Button size="sm" variant="outline" onClick={() => setSource("stock")}>Search Stock Images for “{search.trim()}”</Button> : null}
        {canEdit && !searching ? <Button size="sm" onClick={() => fileRef.current?.click()}><Upload aria-hidden="true" />Upload Files</Button> : null}
      </div>
    </div>
  ) : (
    <>
      {view === "grid" ? gridView : listView}
      {items.length > pageSize || page > 1 ? (
        <Pagination className="px-5" page={page} pageSize={pageSize} total={items.length} onPageChange={setPage} onPageSizeChange={(n) => { setPageSize(n); setPage(1); }} pageSizes={PAGE_SIZES} />
      ) : null}
    </>
  );

  const content = source === "stock" ? (
    <StockPanel accountId={accountId} status={status} query={search} folder={folder} folderLabel={folderLabel} canEdit={canEdit} onImported={onImported} />
  ) : source === "drive" ? (
    <DrivePanel accountId={accountId} status={status} folder={folder} folderLabel={folderLabel} accept={accept} canEdit={canEdit} refreshStatus={lib.refreshStatus} onImported={onImported} />
  ) : source === "canva" ? (
    <CanvaPanel accountId={accountId} status={status} query={search} folder={folder} folderLabel={folderLabel} canEdit={canEdit} refreshStatus={lib.refreshStatus} onImported={onImported} />
  ) : myMedia;

  return (
    <div ref={rootRef} className={cn("relative flex flex-col", isPage ? "gap-5" : "gap-3")}>
      {isPage ? (
        <PageHeader title="Media Storage" actions={actions} />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div>
      )}

      <input ref={fileRef} type="file" multiple accept={ACCEPT_ATTR[accept]} className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { startUpload(e.target.files, folder); e.target.value = ""; }} />
      <input ref={folderRef} type="file" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { startUpload(e.target.files, folder); e.target.value = ""; }} />
      <input ref={replaceRef} type="file" className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { doReplace(e.target.files?.[0]); e.target.value = ""; }} />

      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Media source" value={source} onChange={(e) => onSourceChange(e.target.value)} className="w-full sm:w-52">
          {SOURCES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </NativeSelect>
        <SearchInput
          size="md"
          value={search}
          onChange={setSearch}
          placeholder={source === "canva" ? "Search your Canva designs…" : "Search the entire media library or explore stock images."}
          aria-label={source === "stock" ? "Search stock images" : source === "canva" ? "Search Canva designs" : "Search all media"}
          className="min-w-[220px] flex-1"
        />
        {source === "my" ? (
          <>
            <NativeSelect aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value)} className="w-full sm:w-56">
              {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </NativeSelect>
            <NativeSelect aria-label="File type" value={type} onChange={(e) => setType(e.target.value)} className="w-full sm:w-40">
              {TYPE_FILTERS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
            </NativeSelect>
            <div className="inline-flex overflow-hidden rounded-lg border border-line-2" role="group" aria-label="View">
              <button type="button" aria-pressed={view === "grid"} aria-label="Grid view" onClick={() => setView("grid")} className={cn("grid h-9 w-10 place-items-center", view === "grid" ? "bg-surface-3 text-ink" : "bg-surface-1 text-ink-3 hover:text-ink")}><LayoutGrid aria-hidden="true" className="h-4 w-4" /></button>
              <button type="button" aria-pressed={view === "list"} aria-label="List view" onClick={() => setView("list")} className={cn("grid h-9 w-10 place-items-center border-l border-line-2", view === "list" ? "bg-surface-3 text-ink" : "bg-surface-1 text-ink-3 hover:text-ink")}><List aria-hidden="true" className="h-4 w-4" /></button>
            </div>
          </>
        ) : null}
      </div>

      {source === "my" ? (
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-3">
          {searching ? (
            <p className="text-[13.5px] text-ink-2">Results for “{search.trim()}” in all folders <button type="button" className="ml-2 text-[12.5px] text-blue-300 hover:underline" onClick={() => setSearch("")}>Clear search</button></p>
          ) : (
            <nav aria-label="Folder path" className="flex min-w-0 flex-wrap items-center gap-1 text-[14px]">
              {trail.map((c, i) => (
                <span key={c.id} className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setFolder(c.id)}
                    aria-current={i === trail.length - 1 ? "page" : undefined}
                    className={cn("rounded-md px-1.5 py-0.5 transition-colors", i === trail.length - 1 && i > 0 ? "font-medium text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink", dropTarget === c.id ? "bg-primary/15 text-ink" : "")}
                    {...dropProps(c.id)}
                  >
                    {c.name}
                  </button>
                  {i === trail.length - 1 && i > 0 ? null : <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-4" />}
                </span>
              ))}
            </nav>
          )}
          {selCount && isPage ? (
            <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Selected items">
              <span className="text-[13px] text-ink-2">{selCount} selected</span>
              {canEdit ? <Button size="sm" variant="outline" disabled={working} onClick={() => setMoving({ keys: [...selected] })}><FolderInput aria-hidden="true" />Move to…</Button> : null}
              <Button size="sm" variant="outline" disabled={working} onClick={() => downloadKeys([...selected])}><Download aria-hidden="true" />Download</Button>
              {canDelete ? <Button size="sm" variant="outline" disabled={working} className="text-red-300 hover:text-red-200" onClick={() => deleteKeys([...selected])}><Trash2 aria-hidden="true" />Delete</Button> : null}
              <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}><X aria-hidden="true" />Clear</Button>
            </div>
          ) : isPage ? (
            <UsageMeter usedBytes={usedBytes} limitBytes={status?.limitBytes} />
          ) : null}
        </div>
      ) : null}

      <UploadList uploads={uploads} onClear={clearFinished} />

      <section aria-label={source === "my" ? folderLabel : SOURCES.find((s) => s.key === source)?.label} className={cn("panel relative min-h-[320px]", dragOver ? "border-primary/70" : "")}>
        {dragOver && canEdit ? (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl bg-canvas/85">
            <p className="flex items-center gap-2 text-[14px] font-medium text-ink"><Upload aria-hidden="true" className="h-4 w-4" />Drop to upload to {folderLabel}</p>
          </div>
        ) : null}
        {content}
      </section>

      <DetailsDialog
        accountId={accountId}
        file={details}
        folders={folders}
        canEdit={canEdit}
        onOpenChange={(o) => !o && setDetails(null)}
        actions={{
          remove: (f) => deleteKeys([selectionKey("file", f.id)]),
          rename: (f) => renameItem({ kind: "file", key: selectionKey("file", f.id), data: f }),
          replace: startReplace,
          move: (f) => setMoving({ keys: [selectionKey("file", f.id)], label: f.name }),
          copyLink,
          download: (f) => downloadKeys([selectionKey("file", f.id)]),
          setTags,
        }}
      />
      <MoveDialog
        open={Boolean(moving)}
        onOpenChange={(o) => !o && setMoving(null)}
        folders={folders}
        movingFolderIds={(moving?.keys || []).map(parseSelectionKey).filter((x) => x.kind === "folder").map((x) => x.id)}
        count={moving?.keys?.length || 0}
        label={moving?.label || ""}
        onMove={(target) => moveKeys(moving.keys, target)}
      />
      <ImportUrlDialog
        open={dialog === "url"}
        onOpenChange={(o) => !o && setDialog(null)}
        folderLabel={folderLabel}
        onImport={async (url, name) => {
          const res = await importFromUrl(accountId, url, folder, name);
          toast.success(`"${res.file.name}" imported.`);
          if (source !== "my") setSource("my");
          afterAdded([res.file]);
        }}
      />
      <AiImageDialog
        open={dialog === "ai"}
        onOpenChange={(o) => !o && setDialog(null)}
        status={status}
        folderLabel={folderLabel}
        onGenerate={async (prompt, shape) => {
          const res = await generateAiImage(accountId, prompt, shape, folder);
          afterAdded([res.file]);
          return res;
        }}
      />
      <UsageDialog open={dialog === "usage"} onOpenChange={(o) => !o && setDialog(null)} files={files} limitBytes={status?.limitBytes} />
      <TrashDialog open={dialog === "trash"} onOpenChange={(o) => !o && setDialog(null)} />
      <SetupDialog which={setup} status={status} onOpenChange={(o) => !o && setSetup(null)} />
    </div>
  );
}


