/** Image block: a link or a file from Media Storage, alt text, full or half width. */
import { useState } from "react";
import { HardDrive, Image as ImageIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Segmented, fieldClass } from "@/components/app/kit";
import { cn } from "@/lib/utils";
import { SettingsBar } from "../editorUi";

export default function ImageBlock({ block, selected, readOnly, onChange, onPickImage, canPickMedia }) {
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
            <p className="text-[13.5px] font-medium text-zinc-600">{showBroken ? "This image could not be loaded" : "No image yet"}</p>
            {readOnly ? null : (
              <>
                <p className="max-w-[40ch] text-[12.5px] text-zinc-500">
                  {canPickMedia ? "Choose one from Media Storage or paste a link in the image settings." : "Paste a link in the image settings."}
                </p>
                {canPickMedia ? (
                  <Button type="button" size="sm" variant="outline" className="mt-1" onClick={onPickImage}>
                    <HardDrive aria-hidden="true" /> Choose image
                  </Button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
      {selected && !readOnly ? (
        <SettingsBar label="Image options" className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Image link" error={insecure ? "Use an https:// link so the image shows for everyone." : undefined}>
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
            <Field label="Alt text" hint="Describes the image for people using screen readers.">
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
            <span className="text-[12.5px] font-medium text-ink-2">Width</span>
            <Segmented
              aria-label="Image width"
              items={[{ key: "full", label: "Full width" }, { key: "half", label: "Half width" }]}
              value={block.width === "half" ? "half" : "full"}
              onChange={(w) => onChange({ width: w })}
            />
            {canPickMedia ? (
              <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onPickImage}>
                <HardDrive aria-hidden="true" /> {url ? "Replace from Media Storage" : "Choose from Media Storage"}
              </Button>
            ) : null}
          </div>
        </SettingsBar>
      ) : null}
    </>
  );
}
