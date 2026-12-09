/**
 * The "Files" section of the right-rail Documents panel: the contact's uploaded files and saved links (ContactFile),
 * the same records, file store and checks as the contact page (lib/contactFiles.js). Name, size, date, who uploaded it;
 * open / download; "Upload file" and "Add link"; delete with a confirm. Read for this contact only, 50 at a time.
 * Texts of the form come from the contact page (contacts:detail.page.documents.*), so both say the same thing.
 */
import { useState } from "react";
import { ExternalLink, FileText, Link2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Field, FormDialog, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { addContactFile, deleteContactFile, DOC_CATEGORIES, listContactFiles } from "@/lib/contactFiles";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, usePanelList } from "./PanelShell";

const D = "contacts:detail.page.documents";

/** "340 kB", "2,4 MB" in the interface language. */
function fileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return "";
  const [value, unit] = n >= 1024 * 1024 ? [n / (1024 * 1024), "megabyte"] : [Math.max(n / 1024, 0.1), "kilobyte"];
  return formatNumber(value, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 });
}

export default function ContactFilesSection({ accountId, contactId, contact = null }) {
  const { t } = useTranslation(["conversations", "contacts"]);
  const list = usePanelList((limit) => listContactFiles(accountId, contactId, limit), [accountId, contactId], { errorText: t("rail.files.load_failed") });
  const [adding, setAdding] = useState(null); // "file" | "link"

  const remove = async (f) => {
    if (!(await confirmAction({ title: t(`${D}.confirm_title`), description: t(`${D}.confirm_body`), confirmText: t(`${D}.confirm_button`), danger: true }))) return;
    try {
      await deleteContactFile(accountId, f.id);
      list.setRows((r) => r.filter((x) => x.id !== f.id));
      toast.success(t(`${D}.deleted`));
    } catch {
      toast.error(t(`${D}.delete_failed`));
    }
  };

  return (
    <>
      <PanelShell
        title={t("rail.files.title")}
        heading={t("rail.files.title")}
        testId="rail-files"
        addTestId="rail-files-add"
        className="h-auto flex-none"
        count={list.loading ? null : list.rows.length}
        addMenu={[{ label: t(`${D}.mode_file`), onSelect: () => setAdding("file") }, { label: t("rail.files.add_link"), onSelect: () => setAdding("link") }]}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        empty={!list.rows.length && <PanelEmpty icon={FileText} title={t("rail.files.empty")} body={t("rail.files.empty_body")} />}
        more={list.hasMore ? list.more : null}
        loadingMore={list.loadingMore}
      >
        <ul className="space-y-2" aria-label={t("rail.files.title")}>
          {list.rows.map((f) => {
            const isLink = f.source === "link";
            const name = f.title || f.file_name || f.url || "";
            return (
              <PanelRow key={f.id} data-testid="rail-file-row" className="flex items-start gap-2">
                {isLink ? <Link2 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" /> : <FileText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" />}
                <div className="min-w-0 flex-1">
                  {f.url ? (
                    <a href={f.url} target="_blank" rel="noopener noreferrer" data-testid="rail-file-open" className="block truncate text-[13px] font-medium text-ink hover:text-primary hover:underline"
                      aria-label={isLink ? t(`${D}.open_link_named`, { title: name }) : t(`${D}.open_named`, { title: name })}>
                      {name}
                    </a>
                  ) : <p className="truncate text-[13px] font-medium text-ink">{name}</p>}
                  <p className="mt-0.5 text-[11.5px] text-ink-3">
                    {[
                      f.category ? t(`${D}.categories.${(DOC_CATEGORIES.find(([v]) => v === f.category) || [])[1] || "other"}`) : null,
                      isLink ? t("rail.files.link") : fileSize(f.size_bytes),
                      f.created_date || f.created_at ? formatDate(f.created_date || f.created_at, { dateStyle: "medium" }) : null,
                      f.uploaded_by || null,
                    ].filter(Boolean).join(" · ")}
                  </p>
                  {f.notes && <p className="mt-1 whitespace-pre-wrap break-words text-[12px] text-ink-2">{f.notes}</p>}
                </div>
                {f.url && (
                  <a href={f.url} target="_blank" rel="noopener noreferrer" className="grid h-6 w-6 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink"
                    title={isLink ? t(`${D}.open_link`) : t(`${D}.open_file`)} aria-hidden="true" tabIndex={-1}>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
                <button type="button" data-testid="rail-file-delete" className="grid h-6 w-6 place-items-center rounded text-ink-3 hover:bg-surface-3 hover:text-red-400"
                  aria-label={t("rail.files.delete_named", { name })} title={t(`${D}.delete_aria`)} onClick={() => remove(f)}>
                  <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </PanelRow>
            );
          })}
        </ul>
      </PanelShell>
      {adding && (
        <AddFileDialog accountId={accountId} contactId={contactId} contact={contact} mode={adding}
          onClose={() => setAdding(null)} onSaved={(f) => { setAdding(null); list.setRows((r) => [f, ...r.filter((x) => x.id !== f.id)]); list.reload(); }} />
      )}
    </>
  );
}

function AddFileDialog({ accountId, contactId, contact, mode, onClose, onSaved }) {
  const { t } = useTranslation(["conversations", "contacts"]);
  const { user } = useAuth();
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Other");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");

  const save = async (e) => {
    e?.preventDefault?.();
    if (saving) return;
    setSaving(true);
    setProgress(0);
    setError("");
    const email = user?.email || auth.currentUser?.email || null;
    try {
      const saved = await addContactFile(accountId, contactId, { mode, file, url, title, category, notes }, {
        contactName: contact ? `${contact.first_name || ""} ${contact.last_name || ""}`.trim() : "",
        agencyId: contact?.agency_id || null, uploadedBy: email, ownerEmail: email || "system", onProgress: setProgress,
      });
      toast.success(mode === "file" ? t(`${D}.uploaded`) : t(`${D}.link_saved`));
      onSaved(saved);
    } catch (err) {
      setError(t(`${D}.${err?.reason || "save_failed"}`));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={(v) => { if (!v && !saving) onClose(); }} title={mode === "file" ? t(`${D}.mode_file`) : t("rail.files.add_link")}
      onSubmit={save} submitText={mode === "file" ? t(`${D}.upload`) : t(`${D}.save_link`)} submitting={saving} size="sm">
      <div className="space-y-3" data-testid="rail-file-dialog">
        {mode === "file" ? (
          <Field label={t(`${D}.file`)} required hint={t(`${D}.file_hint`)}>
            <input type="file" data-testid="rail-file-input" className={cn(fieldClass, "h-9 py-1.5")} onChange={(e) => { setFile(e.target.files?.[0] || null); setError(""); }} />
          </Field>
        ) : (
          <Field label={t(`${D}.link_label`)} required>
            <input type="text" inputMode="url" autoComplete="url" data-testid="rail-file-url" className={cn(fieldClass, "h-9")} value={url} onChange={(e) => { setUrl(e.target.value); setError(""); }} placeholder="https://" />
          </Field>
        )}
        <Field label={t(`${D}.title`)} required={mode === "link"}>
          <input data-testid="rail-file-title" className={cn(fieldClass, "h-9")} value={title} maxLength={200} onChange={(e) => { setTitle(e.target.value); setError(""); }} placeholder={t(`${D}.title_placeholder`)} />
        </Field>
        <Field label={t(`${D}.category`)}>
          <select data-testid="rail-file-category" className={cn(fieldClass, "h-9")} value={category} onChange={(e) => setCategory(e.target.value)}>
            {DOC_CATEGORIES.map(([value, key]) => <option key={value} value={value}>{t(`${D}.categories.${key}`)}</option>)}
          </select>
        </Field>
        <Field label={t(`${D}.notes`)}>
          <textarea data-testid="rail-file-notes" className={cn(fieldClass, "min-h-[64px] py-2")} value={notes} maxLength={2000} onChange={(e) => setNotes(e.target.value)} placeholder={t(`${D}.notes_placeholder`)} />
        </Field>
        {saving && mode === "file" && (
          <div role="progressbar" aria-label={t(`${D}.progress`)} aria-valuenow={Math.round(progress)} aria-valuemin={0} aria-valuemax={100} className="text-[12px] text-ink-3">
            {t(`${D}.uploading`, { percent: Math.round(progress) })}
          </div>
        )}
        {error && <p role="alert" className="text-[12.5px] text-red-400">{error}</p>}
      </div>
    </FormDialog>
  );
}
