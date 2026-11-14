import { useState } from "react";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { Input } from "@/components/ui/input";

export function NewFolderModal({ open, onClose, onSave }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error("Folder name is required");
    setSaving(true);
    try {
      await onSave(name.trim());
      setName("");
      onClose();
    } catch (err) {
      console.error("Create folder error:", err);
      toast.error("Failed to create folder");
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      title="Create Folder"
      description="Group related snippets so your team can find them quickly."
      size="sm"
      onSubmit={handleSubmit}
      submitText={saving ? "Creating…" : "Create Folder"}
      submitting={saving}
    >
      <Field label="Folder Name" required>
        <Input
          type="text"
          name="folderName"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Sales Follow-ups, Support Canned Replies"
          autoFocus
          required
        />
      </Field>
    </FormDialog>
  );
}

export function MoveToFolderModal({ open, onClose, onMove, folders = [], snippetCount = 1 }) {
  const [selectedFolder, setSelectedFolder] = useState("");
  const [moving, setMoving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    setMoving(true);
    try {
      await onMove(selectedFolder);
      onClose();
    } catch (err) {
      console.error("Move snippet error:", err);
      toast.error("Failed to move snippet");
    } finally {
      setMoving(false);
    }
  };

  const plural = snippetCount > 1 ? "s" : "";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={`Move ${snippetCount} Snippet${plural} to Folder`}
      description="Choose where the selected snippets should live."
      size="sm"
      onSubmit={handleSubmit}
      submitText={moving ? "Moving…" : `Move Snippet${plural}`}
      submitting={moving}
    >
      <Field label="Destination Folder">
        <NativeSelect value={selectedFolder} onChange={(e) => setSelectedFolder(e.target.value)}>
          <option value="">No Folder (Root level)</option>
          {folders.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </NativeSelect>
      </Field>
    </FormDialog>
  );
}
