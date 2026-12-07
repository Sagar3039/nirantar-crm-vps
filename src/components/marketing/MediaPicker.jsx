/**
 * Pick a file from the sub-account's Media Storage: the same library as the Media Storage page (folders, search
 * across folders, sort / type filters, grid / list, upload files or folders, import from a link, Google Drive, Canva,
 * stock photos and AI images), in a dialog.
 *
 *   <MediaPicker open onOpenChange accountId accept="image"|"video"|"audio"|"document"|"any" multiple?
 *                onSelect={(file) => ...} />
 *   file = { id, url, name, content_type, size, width?, height?, poster_url?, storage_path? }
 *   With `multiple`, onSelect receives an array.
 */
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import MediaLibrary from "./media/MediaLibrary";
import { pickedFile, matchesAccept } from "./media/mediaModel";
import { useTranslation } from "@/i18n/react";

const KINDS = ["image", "video", "audio", "document", "any"];

export default function MediaPicker({ open, onOpenChange, accountId, accept = "any", multiple = false, onSelect }) {
  const { t } = useTranslation("marketing");
  const [chosen, setChosen] = useState([]);
  const kind = KINDS.includes(accept) ? accept : "any";
  const onSelectionChange = useCallback((files) => setChosen(files.filter((f) => matchesAccept(f, accept))), [accept]);

  const finish = (files) => {
    const list = (files || []).filter((f) => matchesAccept(f, accept));
    if (!list.length) return;
    onSelect?.(multiple ? list.map(pickedFile) : pickedFile(list[0]));
    onOpenChange?.(false);
  };

  const label = multiple && chosen.length > 1 ? t(`pickers.media.useMany.${kind}`, { count: chosen.length }) : t(`pickers.media.use.${kind}`);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) setChosen([]); onOpenChange?.(o); }}>
      <DialogContent className="flex max-h-[92vh] max-w-6xl flex-col gap-0 p-0">
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">{t(`pickers.media.title.${kind}`)}</DialogTitle>
          <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("pickers.media.desc")}</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {open && accountId ? (
            <MediaLibrary accountId={accountId} variant="picker" accept={accept} multiple={multiple} onSelectionChange={onSelectionChange} onPick={finish} />
          ) : (
            <p className="py-10 text-center text-[13px] text-ink-3">{t("pickers.media.noAccount")}</p>
          )}
        </div>
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <p className="mr-auto truncate text-[12.5px] text-ink-3">{chosen.length ? t("pickers.media.chosen", { names: chosen.map((f) => f.name).join(", ") }) : t(`pickers.media.none.${kind}`)}</p>
          <Button type="button" variant="outline" onClick={() => onOpenChange?.(false)}>{t("common:actions.cancel")}</Button>
          <Button type="button" disabled={!chosen.length} onClick={() => finish(chosen)}>{label}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
