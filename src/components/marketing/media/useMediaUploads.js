import { useCallback, useState } from "react";
import { uploadMediaFile } from "./mediaApi";

/**
 * Multi-file upload queue with per-file progress. Files upload 3 at a time.
 *   const { uploads, uploadFiles, clearFinished } = useMediaUploads(accountId, { onUploaded });
 * uploads: [{ key, name, progress, status: "uploading"|"done"|"error", error }]
 */
export function useMediaUploads(accountId, { onUploaded } = {}) {
  const [uploads, setUploads] = useState([]);

  const patch = (key, upd) => setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...upd } : u)));

  const uploadFiles = useCallback(
    async (fileList, folder) => {
      const files = Array.from(fileList || []);
      if (!files.length) return [];
      const items = files.map((file, i) => ({ key: `${Date.now()}_${i}_${file.name}`, name: file.name, progress: 0, status: "uploading", error: null, file }));
      setUploads((list) => [...items.map(({ file: _f, ...rest }) => rest), ...list]);
      const created = [];
      const queue = [...items];
      const worker = async () => {
        while (queue.length) {
          const item = queue.shift();
          try {
            const doc = await uploadMediaFile({ accountId, file: item.file, folder, onProgress: (p) => patch(item.key, { progress: p }) });
            patch(item.key, { status: "done", progress: 100 });
            created.push(doc);
            onUploaded?.(doc);
          } catch (err) {
            patch(item.key, { status: "error", error: err?.message || "Upload failed." });
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      return created;
    },
    [accountId, onUploaded]
  );

  const clearFinished = useCallback(() => setUploads((list) => list.filter((u) => u.status === "uploading")), []);

  return { uploads, uploadFiles, clearFinished, busy: uploads.some((u) => u.status === "uploading") };
}
