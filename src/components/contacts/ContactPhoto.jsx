/**
 * A contact's photo (photo_url), or the initials when there is none or it cannot load.
 *   ContactPhoto        the round picture; `className` sizes it
 *   ContactPhotoPicker  the picture as a button that picks a new one, with a remove button beside it
 *   uploadContactPhoto  crops to a small square, stores it with the contact's files, saves photo_url -> the url
 * The stored file is private to the team, so <img> waits for the file-session cookie.
 */
import { useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { backendEnv } from "@/lib/backendEnv";
import { fileHref, isVpsFile } from "@/lib/conversationMediaModel";
import { useTranslation } from "@/i18n/react";

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const contactPhotoUrl = (c) => c?.photo_url || c?.avatar_url || c?.photoURL || "";
export const initialsOf = (name) => String(name || "").trim().split(/\s+/).map((n) => n[0]).filter(Boolean).join("").slice(0, 2).toUpperCase();

/** The src to show, or "" while the file cookie is being set. */
export function usePhotoSrc(url) {
  const [ready, setReady] = useState("");
  const ours = isVpsFile(url);
  useEffect(() => {
    if (!ours) return undefined;
    let alive = true;
    import("@/lib/marketingApi").then((m) => m.ensureFilesSession()).catch(() => {}).then(() => { if (alive) setReady(url); });
    return () => { alive = false; };
  }, [ours, url]);
  if (!url) return "";
  if (!ours) return url;
  return ready === url ? fileHref(url, backendEnv.VITE_CRM_API_URL || "") : "";
}

export default function ContactPhoto({ contact, url, name = "", className }) {
  const src = usePhotoSrc(url ?? contactPhotoUrl(contact));
  const [broken, setBroken] = useState("");
  return (
    <span aria-hidden="true" className={cn("grid shrink-0 select-none place-items-center overflow-hidden rounded-full border border-line-2 bg-surface-3 font-medium text-ink-2", className)}>
      {src && broken !== src
        ? <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} className="h-full w-full object-cover" data-contact-photo="" />
        : initialsOf(name) || "?"}
    </span>
  );
}

/** Crop, upload, save. `save(url)` writes photo_url on the contact. */
export async function uploadContactPhoto(accountId, contactId, file, save) {
  const { resizeImageToBlob } = await import("@/lib/storageUpload");
  const { pgUploadFile } = await import("@/lib/marketingApi");
  const blob = await resizeImageToBlob(file, { size: 320 });
  const up = await pgUploadFile(accountId, `contacts/${contactId}`, blob, undefined, { name: "photo.jpg", contentType: "image/jpeg" });
  await save(up.url);
  return up.url;
}

/** onPick(file), onRemove(); onError(key) with a key under contacts:photo. */
export function ContactPhotoPicker({ contact, url, name, className, busy = false, onPick, onRemove, onError }) {
  const { t } = useTranslation("contacts");
  const input = useRef(null);
  const shown = url ?? contactPhotoUrl(contact);
  const picked = (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\//.test(file.type)) onError?.("not_image");
    else if (file.size > MAX_PHOTO_BYTES) onError?.("too_big");
    else onPick(file);
  };
  const label = shown ? t("list.photo.change") : t("list.photo.add");
  return (
    <span className="relative inline-grid shrink-0">
      <button type="button" disabled={busy} aria-busy={busy} aria-label={label} title={label} onClick={() => input.current?.click()}
        className="group relative rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-60">
        <ContactPhoto url={shown} name={name} className={className} />
        <span aria-hidden="true" className="absolute inset-0 grid place-items-center rounded-full bg-black/50 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"><Camera className="h-4 w-4" /></span>
      </button>
      {shown && onRemove && !busy && (
        <button type="button" aria-label={t("list.photo.remove")} title={t("list.photo.remove")} onClick={onRemove}
          className="absolute -right-1 -top-1 grid h-4 w-4 place-items-center rounded-full border border-line-2 bg-surface-2 text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"><X aria-hidden="true" className="h-2.5 w-2.5" /></button>
      )}
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={picked} aria-label={label} tabIndex={-1} />
    </span>
  );
}
