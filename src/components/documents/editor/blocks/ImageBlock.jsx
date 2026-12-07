/** Image block: a link or a file from Media Storage, alt text, full or half width. */
import { useState } from "react";
import { HardDrive, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Segmented, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { SettingsBar } from "../editorUi";

export default function ImageBlock({ block, selected, readOnly, onChange, onPickImage, canPickMedia }) {
  const { t } = useTranslation("documents");
  const url = String(block.url || "").trim();
  const [broken, setBroken] = useState("");
  const showBroken = Boolean(url) && broken === url;
  const insecure = Boolean(url) && !/^https:\/\//i.test(url) && !/^data:image\//i.test(url);

  return (
    <>
      <div data-block-content className={cn(block.width === "half" ? "mx-auto w-full sm:w-1/2" : "w-full")}>
        {url && !showBroken ? (
          <img src={url} alt={block.alt || ""} className="block h-auto w-full rounded-[2px]" onError={() => setBroken(url)} />
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-zinc-300 bg-zinc-50 px-4 py-10 text-center">
            <ImageIcon aria-hidden="true" className="h-6 w-6 text-zinc-400" />
            <p className="text-[13.5px] font-medium text-zinc-600">{showBroken ? t("editor.image.broken") : t("editor.image.none")}</p>
            {readOnly ? null : (
              <>
                <p className="max-w-[40ch] text-[12.5px] text-zinc-500">
                  {canPickMedia ? t("editor.image.pickOrPaste") : t("editor.image.paste")}
                </p>
                {canPickMedia ? (
                  <Button type="button" size="sm" variant="outline" className="mt-1" onClick={onPickImage}>
                    <HardDrive aria-hidden="true" /> {t("editor.image.choose")}
                  </Button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
      {selected && !readOnly ? (
        <SettingsBar label={t("editor.image.options")} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t("editor.image.link")} error={insecure ? t("editor.image.https") : undefined}>
              <input
                type="url"
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                placeholder="https://…"
                className={cn(fieldClass, "h-9")}
                value={block.url || ""}
                onChange={(e) => onChange({ url: e.target.value.trim() }, { typing: true })}
              />
            </Field>
            <Field label={t("editor.image.alt")} hint={t("editor.image.altHint")}>
              <input
                type="text"
                autoComplete="off"
                className={cn(fieldClass, "h-9")}
                value={block.alt || ""}
                onChange={(e) => onChange({ alt: e.target.value }, { typing: true })}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[12.5px] font-medium text-ink-2">{t("editor.image.width")}</span>
            <Segmented
              aria-label={t("editor.image.widthLabel")}
              items={[{ key: "full", label: t("editor.image.full") }, { key: "half", label: t("editor.image.half") }]}
              value={block.width === "half" ? "half" : "full"}
              onChange={(w) => onChange({ width: w })}
            />
            {canPickMedia ? (
              <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onPickImage}>
                <HardDrive aria-hidden="true" /> {url ? t("editor.image.replace") : t("editor.image.fromMedia")}
              </Button>
            ) : null}
          </div>
        </SettingsBar>
      ) : null}
    </>
  );
}
