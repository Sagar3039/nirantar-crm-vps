import { useCallback, useRef, useState } from "react";
import { uploadMediaFile, createMediaFolder } from "./mediaApi";
import { ROOT_FOLDER, validateUpload, checkQuota, planFolderUpload, folderChain, folderOf, assignUniqueNames, formatBytes } from "./mediaModel";

/**
 * Upload queue with per-file progress (3 files at a time).
 *   const { uploads, uploadFiles, clearFinished, busy } = useMediaUploads(accountId, { onUploaded, onFolderCreated, getLibrary });
 *   uploadFiles(items, folder)   items: File[] or [{ file, relativePath }] (an uploaded folder keeps its structure)
 * getLibrary() -> { files, folders, usedBytes, limitBytes, accept } is read at upload time: names are made unique
 * against what is already in each folder ("photo (1).jpg"), files over the type limits or the plan's storage limit
 * are refused before anything is sent.
 * uploads: [{ key, name, progress, status: "uploading" | "done" | "error", error }]
 */
export function useMediaUploads(accountId, { onUploaded, onFolderCreated, getLibrary } = {}) {
  const [uploads, setUploads] = useState([]);
  const seq = useRef(0);

  const patch = (key, upd) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...upd } : u)));

  const uploadFiles = useCallback(
    async (input, folder = ROOT_FOLDER) => {
      const items = Array.from(input || []).map((x) => (x instanceof Blob ? { file: x, relativePath: x.webkitRelativePath || "" } : x)).filter((x) => x?.file);
      if (!items.length) return [];
      const lib = getLibrary?.() || {};
      const files = lib.files || [];
      let folders = lib.folders || [];
      const target = folder || ROOT_FOLDER;
      const rows = items.map((it) => {
        seq.current += 1;
        return { key: `u${Date.now()}_${seq.current}`, name: it.relativePath || it.file.name, progress: 0, status: "uploading", error: null, item: it };
      });
      setUploads((list) => [...rows.map(({ item: _i, ...rest }) => rest), ...list]);

      // 1. type / size checks, then the plan's storage limit for everything that passed
      const ok = [];
      for (const r of rows) {
        const v = validateUpload(r.item.file, { accept: lib.accept || "any" });
        if (v.ok) ok.push(r);
        else patch(r.key, { status: "error", error: v.error });
      }
      const adding = ok.reduce((s, r) => s + r.item.file.size, 0);
      const quota = checkQuota(lib.usedBytes || 0, adding, lib.limitBytes);
      if (!quota.ok) {
        for (const r of ok) patch(r.key, { status: "error", error: `Not enough storage: ${formatBytes(adding)} to upload, ${formatBytes(quota.remaining)} left on this plan.` });
        return [];
      }

      // 2. an uploaded folder: reuse folders that already exist under the target, create the rest (parents first)
      const pathToId = new Map();
      const withPaths = ok.filter((r) => folderChain(r.item.relativePath).length);
      if (withPaths.length) {
        const plan = planFolderUpload(withPaths.map((r) => r.item.relativePath), folders, target);
        for (const [p, id] of plan.existing) pathToId.set(p, id);
        try {
          for (const c of plan.create) {
            const parent = c.parentPath ? pathToId.get(c.parentPath) : target;
            const created = await createMediaFolder(accountId, c.name, parent, folders);
            folders = [...folders, created];
            pathToId.set(c.path, created.id);
            onFolderCreated?.(created);
          }
        } catch (err) {
          for (const r of withPaths) patch(r.key, { status: "error", error: err?.message || "Could not create the folder." });
          return [];
        }
      }
      const destOf = (r) => {
        const chain = folderChain(r.item.relativePath);
        return chain.length ? pathToId.get(chain.join("/")) || target : target;
      };

      // 3. unique names per destination folder (against what is there and the rest of this batch)
      const known = new Set(folders.map((f) => f.id));
      const byDest = new Map();
      for (const r of ok) {
        const d = destOf(r);
        if (!byDest.has(d)) byDest.set(d, []);
        byDest.get(d).push(r);
      }
      const jobs = [];
      for (const [dest, list] of byDest) {
        const taken = files.filter((f) => folderOf(f, known) === dest).map((f) => f.name);
        const names = assignUniqueNames(list.map((r) => r.item.file.name), taken);
        list.forEach((r, i) => jobs.push({ row: r, dest, name: names[i] }));
      }

      // 4. send, three at a time
      const created = [];
      const queue = [...jobs];
      const worker = async () => {
        while (queue.length) {
          const job = queue.shift();
          try {
            const doc = await uploadMediaFile({ accountId, file: job.row.item.file, folder: job.dest, name: job.name, onProgress: (p) => patch(job.row.key, { progress: p }) });
            patch(job.row.key, { status: "done", progress: 100, name: job.name !== job.row.item.file.name ? `${job.row.name} → ${job.name}` : job.row.name });
            created.push(doc);
            onUploaded?.(doc);
          } catch (err) {
            patch(job.row.key, { status: "error", error: err?.message || "Upload failed." });
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      return created;
    },
    [accountId, onUploaded, onFolderCreated, getLibrary]
  );

  const clearFinished = useCallback(() => setUploads((list) => list.filter((u) => u.status === "uploading")), []);

  return { uploads, uploadFiles, clearFinished, busy: uploads.some((u) => u.status === "uploading") };
}

/** Files (and folders, with their structure) dropped from the computer: [{ file, relativePath }]. */
export async function filesFromDrop(dataTransfer) {
  const items = Array.from(dataTransfer?.items || []);
  const entries = items.map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length || !entries.some((e) => e.isDirectory)) {
    return Array.from(dataTransfer?.files || []).map((file) => ({ file, relativePath: "" }));
  }
  const out = [];
  const readAll = (reader) => new Promise((resolve) => {
    const all = [];
    const next = () => reader.readEntries((batch) => {
      if (!batch.length) return resolve(all);
      all.push(...batch);
      next();
    }, () => resolve(all));
    next();
  });
  const walk = async (entry, prefix) => {
    if (out.length >= 1000) return;
    if (entry.isFile) {
      const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
      if (file) out.push({ file, relativePath: prefix ? `${prefix}/${file.name}` : "" });
      return;
    }
    if (entry.isDirectory) {
      const children = await readAll(entry.createReader());
      for (const c of children) await walk(c, prefix ? `${prefix}/${entry.name}` : entry.name);
    }
  };
  for (const e of entries) await walk(e, "");
  return out;
}
