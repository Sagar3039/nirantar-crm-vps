import { useEffect, useId, useRef, useState } from "react";
import { ImageOff, ImagePlus, Loader2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { LIMITS } from "@/lib/supportModel";
import { loadScreenshot, pictureUrl } from "@/lib/supportApi";
import { prepareScreenshot } from "@/lib/suggestionsApi";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

/** Pictures picked for a message, shrunk and drawn again (which drops what a camera hides in them) before they are sent. */
export function useScreenshots() {
  const { t } = useTranslation("support");
  const [shots, setShots] = useState([]);
  const [preparing, setPreparing] = useState(false);
  const latest = useRef(shots);
  latest.current = shots;
  useEffect(() => () => latest.current.forEach((s) => URL.revokeObjectURL(s.preview)), []);

  const add = async (files) => {
    const room = LIMITS.screenshots - shots.length;
    if (files.length > room) toast.error(t("request.screenshots.too_many", { count: LIMITS.screenshots }));
    setPreparing(true);
    for (const file of files.slice(0, room)) {
      try {
        const shot = await prepareScreenshot(file);
        setShots((list) => [...list, shot]);
      } catch (err) {
        toast.error(err.message);
      }
    }
    setPreparing(false);
  };
  const remove = (shot) => { URL.revokeObjectURL(shot.preview); setShots((list) => list.filter((s) => s !== shot)); };
  const clear = () => { shots.forEach((s) => URL.revokeObjectURL(s.preview)); setShots([]); };
  return { shots, preparing, add, remove, clear, payload: shots.map((s) => ({ data: s.data })) };
}

export function ScreenshotPicker({ state, disabled = false }) {
  const { t } = useTranslation("support");
  const input = useRef(null);
  const id = useId();
  const { shots, preparing, add, remove } = state;
  return (
    <div className="space-y-1.5">
      <p id={id} className="text-[12.5px] font-medium text-ink-2">{t("request.screenshots.title")} <span className="font-normal text-ink-4">{t("request.screenshots.optional")}</span></p>
      <div className="flex flex-wrap items-center gap-2" role="group" aria-labelledby={id}>
        {shots.map((s, i) => (
          <div key={s.preview} className="relative">
            <img src={s.preview} alt={s.name || t("request.screenshots.numbered", { number: i + 1 })} className="h-16 w-24 rounded-lg border border-line object-cover" />
            <button type="button" aria-label={s.name ? t("request.screenshots.remove_named", { name: s.name }) : t("request.screenshots.remove_numbered", { number: i + 1 })} onClick={() => remove(s)} className="absolute -right-1.5 -top-1.5 grid h-6 w-6 place-items-center rounded-full border border-line-2 bg-surface-3 text-ink-2 hover:text-ink"><X aria-hidden="true" className="h-3 w-3" /></button>
          </div>
        ))}
        {shots.length < LIMITS.screenshots && (
          <>
            <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(e) => { add([...e.target.files]); e.target.value = ""; }} />
            <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()} disabled={preparing || disabled}>
              {preparing ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ImagePlus aria-hidden="true" />} {t("request.screenshots.add")}
            </Button>
          </>
        )}
      </div>
      <p className="text-[12px] text-ink-3">{t("request.screenshots.hint", { max: LIMITS.screenshots })}</p>
    </div>
  );
}

/** One private picture of a message: fetched through the callable (no link exists), shown small, opened large. */
export function PrivateScreenshot({ requestId, messageId, file, number = 1 }) {
  const { t } = useTranslation("support");
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let made = "";
    setFailed(false);
    loadScreenshot(requestId, messageId, file.id).then((res) => {
      if (!live) return;
      made = pictureUrl(res);
      setUrl(made);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [requestId, messageId, file.id, attempt]);

  if (failed) {
    return (
      <button type="button" onClick={() => setAttempt((n) => n + 1)} className="flex h-20 w-32 flex-col items-center justify-center gap-1 rounded-lg border border-line bg-surface-2 px-2 text-center text-[11.5px] text-ink-3 hover:text-ink">
        <ImageOff aria-hidden="true" className="h-4 w-4" /> {t("request.screenshots.load_failed")}
      </button>
    );
  }
  if (!url) return <SkeletonGroup label={t("request.screenshots.loading", { number })} className="h-20 w-32 rounded-lg"><Skeleton className="h-full w-full rounded-lg" /></SkeletonGroup>;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label={t("request.screenshots.open", { number })} className="block rounded-lg border border-line hover:border-line-2">
        <img src={url} alt="" className="h-20 w-32 rounded-lg object-cover" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[92vh] max-w-5xl overflow-auto p-4 pt-10">
          <DialogTitle className="sr-only">{t("request.screenshots.numbered", { number })}</DialogTitle>
          <DialogDescription className="sr-only">{t("request.screenshots.opened_large")}</DialogDescription>
          <img src={url} alt={t("request.screenshots.numbered", { number })} className="mx-auto max-w-full rounded-lg" />
        </DialogContent>
      </Dialog>
    </>
  );
}
