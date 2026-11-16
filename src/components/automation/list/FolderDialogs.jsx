/** Folder dialogs of the Workflows list: name (create / rename), pick a folder (move), delete with a choice. */
import { useEffect, useState } from "react";
import { Folder, Home } from "lucide-react";
import { cn } from "@/lib/utils";
import { FormDialog, Field } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { folderTreeOptions } from "./workflowListModel.js";

export function FolderNameDialog({ open, onOpenChange, mode, initialName = "", parentLabel, onSave, busy }) {
  const [name, setName] = useState(initialName);
  useEffect(() => { if (open) setName(initialName); }, [open, initialName]);
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === "rename" ? "Rename Folder" : "New Folder"}
      description={mode === "rename" ? undefined : `Created in ${parentLabel || "Home"}.`}
      size="sm"
      submitText={mode === "rename" ? "Save" : "Create Folder"}
      submitDisabled={!name.trim()}
      submitting={busy}
      onSubmit={() => onSave(name.trim())}
    >
      <Field label="Folder name" required>
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="e.g. Lead nurture" />
      </Field>
    </FormDialog>
  );
}

/**
 * Pick a destination folder. excludeIds: folders being moved (they and their sub-folders can't be picked).
 * currentId: where the items are now (null = Home; undefined = they are in different folders).
 */
export function FolderPickerDialog({ open, onOpenChange, title, description, folders, excludeIds = [], currentId, onPick, busy, submitText = "Move Here" }) {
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
      submitText={submitText}
      submitting={busy}
      submitDisabled={picked === undefined || (currentId !== undefined && picked === currentId)}
      onSubmit={() => onPick(picked)}
    >
      <ul className="flex max-h-[50vh] flex-col gap-0.5 overflow-y-auto" role="radiogroup" aria-label="Destination folder">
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
                <span className="truncate">{o.name}</span>
                {here && <span className="ml-auto text-[11.5px] text-ink-4">current</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {options.length === 1 && <p className="mt-2 text-[12.5px] text-ink-3">No folders yet. Create one with New Folder.</p>}
    </FormDialog>
  );
}

/**
 * Delete a folder that has something in it: move its contents up a level, or move its workflows to Deleted too.
 * stats: { total, subfolders } (folderStats); canDeleteWorkflows: the person may delete workflows.
 */
export function DeleteFolderDialog({ open, onOpenChange, folder, stats, parentLabel, canDeleteWorkflows, onConfirm, busy }) {
  const [mode, setMode] = useState("move");
  useEffect(() => { if (open) setMode("move"); }, [open]);
  const what = [
    stats?.total ? `${stats.total} workflow${stats.total === 1 ? "" : "s"}` : null,
    stats?.subfolders ? `${stats.subfolders} folder${stats.subfolders === 1 ? "" : "s"}` : null,
  ].filter(Boolean).join(" and ");
  const choices = [
    { key: "move", title: `Move everything to ${parentLabel || "Home"}`, body: "The folder is removed; its workflows and folders move up one level. Nothing is deleted." },
    { key: "delete", title: "Delete the workflows too", body: "Its workflows stop running and move to the Deleted tab (you can restore them). Its folders are removed.", disabled: !canDeleteWorkflows },
  ];
  return (
    <FormDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete folder “${folder?.name || ""}”?`}
      description={`It contains ${what || "nothing"}. What should happen to it?`}
      size="sm"
      danger={mode === "delete"}
      submitText={mode === "delete" ? "Delete Folder and Workflows" : "Delete Folder"}
      submitting={busy}
      onSubmit={() => onConfirm(mode)}
    >
      <div role="radiogroup" aria-label="What happens to the contents" className="space-y-2">
        {choices.map((c) => (
          <label key={c.key} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors", mode === c.key ? "border-primary/50 bg-primary/10" : "border-line hover:bg-surface-2", c.disabled && "cursor-not-allowed opacity-50")}>
            <input type="radio" name="folder-delete-mode" className="mt-0.5 accent-[#2563eb]" checked={mode === c.key} disabled={c.disabled} onChange={() => setMode(c.key)} />
            <span>
              <span className="block text-[13.5px] font-medium text-ink">{c.title}</span>
              <span className="block text-[12.5px] text-ink-3">{c.disabled ? "You don't have permission to delete workflows." : c.body}</span>
            </span>
          </label>
        ))}
      </div>
    </FormDialog>
  );
}
