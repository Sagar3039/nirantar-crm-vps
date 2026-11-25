/**
 * The `ideas` callable (functions/src/agency/ideasApi.js) for the suggestions board and the team's console.
 * Errors keep `code` ("functions/already-exists") and `details` ({ ideaId }).
 */
import { ideasApi } from "@/lib/agencyApi";
import { LIMITS } from "@/lib/suggestionModel";

const call = (action, data) => ideasApi(action, data);

export const listSuggestions = (payload) => call("list", payload);
export const similarSuggestions = (title, tags, exceptId) => call("similar", { title, tags, ...(exceptId ? { exceptId } : {}) });
export const popularKeywords = () => call("popular_tags");
export const getSuggestion = (ideaId) => call("get", { ideaId });
export const createSuggestion = (data) => call("create", data);
export const updateSuggestion = (ideaId, data) => call("update", { ideaId, ...data });
export const deleteSuggestion = (ideaId) => call("delete", { ideaId });
export const voteSuggestion = (ideaId, up) => call(up ? "vote" : "unvote", { ideaId });
export const followSuggestion = (ideaId, on) => call(on ? "follow" : "unfollow", { ideaId });
export const listComments = (ideaId, cursor) => call("comments", { ideaId, cursor });
export const addComment = (ideaId, body) => call("comment", { ideaId, body });
export const deleteComment = (commentId) => call("delete_comment", { commentId });

/** Platform admins only (the server checks). */
export const team = {
  list: (payload) => call("admin_list", payload),
  get: (ideaId) => call("admin_get", { ideaId }),
  counts: () => call("admin_counts"),
  people: () => call("admin_people"),
  update: (ideaId, changes, note) => call("admin_update", { ideaId, changes, ...(note ? { note } : {}) }),
  reply: (ideaId, body) => call("admin_reply", { ideaId, body }),
  addNote: (ideaId, body) => call("admin_note", { ideaId, body }),
  deleteNote: (noteId) => call("admin_delete_note", { noteId }),
  merge: (ideaId, intoId) => call("admin_merge", { ideaId, intoId }),
  remove: (ideaId) => call("admin_delete", { ideaId }),
  restore: (ideaId) => call("admin_restore", { ideaId }),
  exportRows: (payload) => call("admin_export", payload),
};

export const isCode = (err, code) => String(err?.code || "").endsWith(code);

/**
 * A picked picture as the server takes it: scaled to at most 1600 px and drawn again as JPEG, which also drops
 * everything a camera or phone hides in a photo (place, time, device). Resolves to { data: base64, preview: object URL }.
 */
export async function prepareScreenshot(file) {
  if (!/^image\/(png|jpe?g|webp)$/i.test(file?.type || "")) throw new Error("Choose a PNG, JPG or WebP picture.");
  if (file.size > 25 * 1024 * 1024) throw new Error("That picture is larger than 25 MB.");
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("That file isn't a picture we can read."));
      el.src = src;
    });
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height, 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.86, 0.7, 0.5]) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) throw new Error("That picture could not be prepared.");
      if (blob.size > LIMITS.screenshotBytes) continue;
      const data = await new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(",")[1] || "");
        r.onerror = () => reject(new Error("That picture could not be read."));
        r.readAsDataURL(blob);
      });
      return { data, preview: URL.createObjectURL(blob), name: file.name };
    }
    throw new Error("That picture is too large even after shrinking it.");
  } finally {
    URL.revokeObjectURL(src);
  }
}
