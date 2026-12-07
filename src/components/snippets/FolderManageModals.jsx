import { useState } from "react";
import { toast } from "sonner";
import { FormDialog, Field, NativeSelect } from "@/components/app/kit";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/i18n/react";

export function NewFolderModal({ open, onClose, onSave }) {
  const { t } = useTranslation("snippets");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e?.preventDefault();
    if (!name.trim()) return toast.error(t("folders.nameRequired"));
    setSaving(true);
    try {
      await onSave(name.trim());
      setName("");
      onClose();
    } catch (err) {
      console.error("Create folder error:", err);
      toast.error(t("folders.createFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t("folders.create")}
      description={t("folders.createBody")}
      size="sm"
      onSubmit={handleSubmit}
      submitText={saving ? t("folders.creating") : t("folders.create")}
      submitting={saving}
    >
      <Field label={t("folders.name")} required>
        <Input
          type="text"
          name="folderName"
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("folders.namePlaceholder")}
          autoFocus
          required
        />
      </Field>
    </FormDialog>
  );
}

export function MoveToFolderModal({ open, onClose, onMove, folders = [], snippetCount = 1 }) {
  const { t } = useTranslation("snippets");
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
      toast.error(t("folders.moveFailed"));
    } finally {
      setMoving(false);
    }
  };


  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      title={t("folders.moveTitle", { count: snippetCount })}
      description={t("folders.moveBody")}
      size="sm"
      onSubmit={handleSubmit}
      submitText={moving ? t("folders.moving") : t("folders.move", { count: snippetCount })}
      submitting={moving}
    >
      <Field label={t("folders.destination")}>
        <NativeSelect value={selectedFolder} onChange={(e) => setSelectedFolder(e.target.value)}>
          <option value="">{t("folders.root")}</option>
          {folders.map((f) => (
            <option key={f} value={f}>{f}</option>
          ))}
        </NativeSelect>
      </Field>
    </FormDialog>
  );
}
