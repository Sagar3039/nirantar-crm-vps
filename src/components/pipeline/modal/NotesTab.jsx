import AiAssistMenu from "@/components/ai/AiAssistMenu";
import { useCallback, useEffect, useState } from "react";
import { Edit3, Pin, StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, Field, fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { contactDisplayName, sortNewestFirst } from "./opportunityForm";
import { listWhere, addRecord, updateRecord, deleteRecord } from "./records";
import { TabLoading, TabError, NoContactState, formatWhen, errorText } from "./shared";

const order = (list) => {
  const newest = sortNewestFirst(list);
  return [...newest.filter((n) => n.is_pinned), ...newest.filter((n) => !n.is_pinned)];
};

/**
 * The contact's notes (Activity docs with type "note", the same ones the contact page shows): list, add, edit,
 * delete. New notes also carry opportunity_id so they can be traced back to this opportunity.
 */
export default function NotesTab({ idBase, accountId, agencyId, contact, deal, user }) {
  const { t } = useTranslation("pipeline");
  const contactId = contact?.id || null;
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editText, setEditText] = useState("");
  const [busyId, setBusyId] = useState(null);

  const load = useCallback(async () => {
    if (!contactId || !accountId) return;
    setError("");
    setNotes(null);
    try {
      setNotes(order(await listWhere("Activity", { contact_id: contactId, sub_account_id: accountId, type: "note" })));
    } catch (err) {
      setNotes([]);
      setError(errorText(err, t("modal.notes.load_failed")));
    }
  }, [contactId, accountId, t]);

  useEffect(() => { load(); }, [load]);

  if (!contactId) return <NoContactState what={t("modal.notes.what")} />;

  const addNote = async () => {
    const text = draft.trim();
    if (!text || adding) return;
    setAdding(true);
    try {
      const created = await addRecord(accountId, "Activity", {
        type: "note",
        title: "Note", // i18n-ignore: stored activity title (data)
        description: text,
        contact_id: contactId,
        contact_name: contactDisplayName(contact),
        sub_account_id: accountId,
        agency_id: agencyId || undefined,
        opportunity_id: deal?.id || undefined,
        is_pinned: false,
        owner_email: user?.email || "",
        owner_uid: user?.uid || "",
        owner_name: user?.displayName || user?.full_name || user?.email || "Team Member", // i18n-ignore: stored author name (data)
        visibility: "public",
        created_date: new Date().toISOString(),
      });
      setNotes((prev) => order([created, ...(prev || [])]));
      setDraft("");
      toast.success(t("modal.notes.saved"));
    } catch (err) {
      toast.error(errorText(err, t("modal.notes.save_failed")));
    } finally {
      setAdding(false);
    }
  };

  const saveEdit = async (note) => {
    const text = editText.trim();
    if (!text) return;
    setBusyId(note.id);
    try {
      const updated_date = new Date().toISOString();
      await updateRecord(accountId, "Activity", note.id, { description: text, updated_date });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? { ...n, description: text, updated_date } : n)));
      setEditingId(null);
      setEditText("");
      toast.success(t("modal.notes.updated"));
    } catch (err) {
      toast.error(errorText(err, t("modal.notes.update_failed")));
    } finally {
      setBusyId(null);
    }
  };

  const removeNote = async (note) => {
    if (!(await confirmAction({ title: t("modal.notes.delete_title"), description: t("modal.notes.delete_body"), confirmText: t("modal.notes.delete_confirm") }))) return;
    setBusyId(note.id);
    try {
      await deleteRecord(accountId, "Activity", note.id);
      setNotes((prev) => prev.filter((n) => n.id !== note.id));
      toast.success(t("modal.notes.deleted"));
    } catch (err) {
      toast.error(errorText(err, t("modal.notes.delete_failed")));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4">
      <form
        className="space-y-2"
        onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); addNote(); }}
      >
        <div className="flex justify-end"><AiAssistMenu value={draft} onChange={setDraft} surface="opportunities" channel="note" label="AI" /></div>
        <Field label={t("modal.notes.new_label")} hint={t("modal.notes.new_hint", { name: contactDisplayName(contact) })}>
          <textarea
            id={`${idBase}-note-new`}
            rows={3}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); addNote(); } }}
            placeholder={t("modal.notes.placeholder")}
            className={cn(fieldClass, "resize-y py-2 leading-5")}
          />
        </Field>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={!draft.trim() || adding}>{adding ? t("modal.notes.saving") : t("modal.notes.add")}</Button>
        </div>
      </form>

      {error && <TabError message={error} onRetry={load} />}
      {notes === null ? (
        <TabLoading label={t("modal.notes.loading")} />
      ) : notes.length === 0 ? (
        !error && <EmptyState compact icon={StickyNote} title={t("modal.notes.empty_title")} body={t("modal.notes.empty_body")} />
      ) : (
        <ul className="space-y-2.5" aria-label={t("modal.notes.list_label")}>
          {notes.map((n) => {
            const editing = editingId === n.id;
            return (
              <li key={n.id} className={cn("rounded-xl border bg-surface-1 p-3", n.is_pinned ? "border-amber-500/30" : "border-line")}>
                <div className="flex items-start justify-between gap-2">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
                    {n.is_pinned && (
                      <span className="inline-flex items-center gap-1 font-medium text-amber-300">
                        <Pin aria-hidden="true" className="h-3 w-3" /> {t("modal.notes.pinned")}
                      </span>
                    )}
                    <span className="font-medium text-ink-2">{n.owner_name || n.owner_email || t("modal.notes.team_member")}</span>
                    <time dateTime={n.created_date}>{formatWhen(n.created_date)}</time>
                    {n.updated_date && <span>{t("modal.notes.edited")}</span>}
                  </p>
                  {!editing && (
                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        aria-label={t("modal.notes.edit")}
                        disabled={busyId === n.id}
                        onClick={() => { setEditingId(n.id); setEditText(n.description || ""); }}
                        className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-surface-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      >
                        <Edit3 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        aria-label={t("modal.notes.delete")}
                        disabled={busyId === n.id}
                        onClick={() => removeNote(n)}
                        className="grid h-7 w-7 place-items-center rounded-md text-ink-3 hover:bg-red-500/10 hover:text-red-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                      >
                        <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  )}
                </div>
                {editing ? (
                  <div className="mt-2 space-y-2">
                    <label htmlFor={`${idBase}-note-edit-${n.id}`} className="sr-only">{t("modal.notes.edit")}</label>
                    <textarea
                      id={`${idBase}-note-edit-${n.id}`}
                      rows={3}
                      autoFocus
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveEdit(n); } }}
                      className={cn(fieldClass, "resize-y py-2 leading-5")}
                    />
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={() => { setEditingId(null); setEditText(""); }}>{t("common:actions.cancel")}</Button>
                      <Button type="button" size="sm" disabled={!editText.trim() || busyId === n.id} onClick={() => saveEdit(n)}>{t("modal.notes.save")}</Button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-5 text-ink">{n.description}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
