/** Folder dialogs of the Workflows list: name (create / rename), pick a folder (move), delete with a choice. */
import { useEffect, useState } from "react";
import { Folder, Home } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, Field } from "@/components/app/kit";
import { useTranslation } from "@/i18n/react";
import { Input } from "@/components/ui/input";
import { folderTreeOptions } from "./workflowListModel.js";

export function FolderNameDialog({ open, onOpenChange, mode, initialName = "", parentLabel, onSave, busy }) {
  const { t } = useTranslation("automation");
  const [name, setName] = useState(initialName);
  useEffect(() => { if (open) setName(initialName); }, [open, initialName]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "rename" ? t("list.folders.rename") : t("list.folders.new")}
      description={mode === "rename" ? undefined : t("list.folders.createdIn", { place: parentLabel || t("list.folders.home") })}
      size="sm"
      submitText={mode === "rename" ? t("common:actions.save") : t("list.folders.create")}
      submitDisabled={!name.trim()}
      submitting={busy}
      onSubmit={() => onSave(name.trim())}
    >
      <Field label={t("list.folders.name")} required>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={t("list.folders.namePlaceholder")} />
      </Field>
    </FormDialog>
  );
}

/**
 * Pick a destination folder. excludeIds: folders being moved (they and their sub-folders can't be picked).
 * currentId: where the items are now (null = Home; undefined = they are in different folders).
 */
export function FolderPickerDialog({ open, onOpenChange, title, description, folders, excludeIds = [], currentId, onPick, busy, submitText }) {
  const { t } = useTranslation("automation");
  // undefined = nothing picked yet; null = Home
  const [picked, setPicked] = useState(undefined);
  useEffect(() => { if (open) setPicked(undefined); }, [open]);
  const options = [{ id: null, name: "Home", depth: 0, home: true }, ...folderTreeOptions(folders, excludeIds).map((o) => ({ ...o, depth: o.depth + 1 }))];
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      size="sm"
      submitText={submitText || t("list.folders.moveHere")}
      submitting={busy}
      submitDisabled={picked === undefined || (currentId !== undefined && picked === currentId)}
      onSubmit={() => onPick(picked)}
    >
      <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto" role="radiogroup" aria-label={t("list.folders.destination")}>
        {options.map((o) => {
          const active = picked !== undefined && picked === (o.id ?? null);
          const here = currentId !== undefined && currentId === (o.id ?? null);
          return (
            <li key={o.id || "home"}>
              <button
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setPicked(o.id ?? null)}
                style={{ paddingLeft: `${0.75 + o.depth * 1.1}rem` }}
                className={cn("flex w-full items-center gap-2 rounded-md py-2 pr-3 text-left text-[13.5px] transition-colors", active ? "bg-primary/15 text-ink" : "text-ink-2 hover:bg-surface-3 hover:text-ink")}
              >
                {o.home ? <Home aria-hidden="true" className="h-4 w-4 text-ink-3" /> : <Folder aria-hidden="true" className="h-4 w-4 text-ink-3" />}
                <span className="truncate">{o.home ? t("list.folders.home") : o.name}</span>
                {here && <span className="ml-auto text-[11.5px] text-ink-4">{t("list.folders.current")}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {options.length === 1 && <p className="mt-2 text-[12.5px] text-ink-3">{t("list.folders.none")}</p>}
    </FormDialog>
  );
}

/**
 * Delete a folder that has something in it: move its contents up a level, or move its workflows to Deleted too.
 * stats: { total, subfolders } (folderStats); canDeleteWorkflows: the person may delete workflows.
 */
export function DeleteFolderDialog({ open, onOpenChange, folder, stats, parentLabel, canDeleteWorkflows, onConfirm, busy }) {
  const { t } = useTranslation("automation");
  const [mode, setMode] = useState("move");
  useEffect(() => { if (open) setMode("move"); }, [open]);
  const what = [
    stats?.total ? t("list.folders.workflowsN", { count: stats.total }) : null,
    stats?.subfolders ? t("list.folders.foldersN", { count: stats.subfolders }) : null,
  ].filter(Boolean).join(t("list.folders.and"));
  const choices = [
    { key: "move", title: t("list.folders.moveAll", { place: parentLabel || t("list.folders.home") }), body: t("list.folders.moveAllBody") },
    { key: "delete", title: t("list.folders.deleteToo"), body: t("list.folders.deleteTooBody"), disabled: !canDeleteWorkflows },
  ];
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("list.folders.deleteTitle", { name: folder?.name || "" })}
      description={t("list.folders.deleteBody", { what: what || t("list.folders.nothing") })}
      size="sm"
      danger={mode === "delete"}
      submitText={mode === "delete" ? t("list.folders.deleteBoth") : t("list.folders.delete")}
      submitting={busy}
      onSubmit={() => onConfirm(mode)}
    >
      <div role="radiogroup" aria-label={t("list.folders.contents")} className="space-y-2">
        {choices.map((c) => (
          <label key={c.key} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors", mode === c.key ? "border-primary/50 bg-primary/10" : "border-line hover:bg-surface-2", c.disabled && "cursor-not-allowed opacity-50")}>
            <input type="radio" name="folder-delete-mode" className="mt-0.5 accent-[#2563eb]" checked={mode === c.key} disabled={c.disabled} onChange={() => setMode(c.key)} />
            <span>
              <span className="block text-[13.5px] font-medium text-ink">{c.title}</span>
              <span className="block text-[12.5px] text-ink-3">{c.disabled ? t("list.folders.noPermission") : c.body}</span>
            </span>
          </label>
        ))}
      </div>
    </FormDialog>
  );
}
