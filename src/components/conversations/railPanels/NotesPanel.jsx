/**
 * Conversations right rail: the open contact's notes (GHL "Notes"): search, add, edit, pin, delete, author and time.
 * The same records as the contact page's Notes tab (Activity type "note", src/pages/account/ContactDetail.jsx), read
 * from the VPS scoped to this contact (GET /activities?type=note&contact_id=, newest first, 50 more per "Show more").
 */
import { useState } from "react";
import { Loader2, Pencil, Pin, PinOff, StickyNote, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { auth } from "@/lib/firebase";
import { vpsAdd, vpsDelete, vpsRequest, vpsUpdate } from "@/lib/vpsRecords";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { PanelEmpty, PanelRow, PanelShell, matches, usePanelList } from "./PanelShell";

const enc = encodeURIComponent;

/** The contact's notes, pinned first, then newest first. */
export async function listContactNotes(accountId, contactId, limit = 50) {
  const r = await vpsRequest("GET", `/v1/accounts/${enc(accountId)}/activities`, { query: { type: "note", contact_id: contactId, limit } });
  return (r.activities || []).sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)));
}

export default function NotesPanel({ accountId, contactId, onClose }) {
  const { t } = useTranslation("conversations");
  const { user } = useAuth();
  const list = usePanelList((limit) => listContactNotes(accountId, contactId, limit), [accountId, contactId], { entities: ["activity"], errorText: t("rail.notes.load_failed") });
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [editId, setEditId] = useState(null);
  const [editText, setEditText] = useState("");

  const rows = list.rows.filter((n) => matches(q, n.description, n.body, n.owner_name));

  const add = async (e) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || saving) return;
    const me = user || auth.currentUser || {};
    setSaving(true);
    try {
      const saved = await vpsAdd(accountId, "Activity", {
        type: "note", title: "Note", // i18n-ignore (saved activity)
        description: text, contact_id: contactId, sub_account_id: accountId, is_pinned: false,
        owner_email: me.email || "", owner_uid: me.uid || "", owner_name: me.full_name || me.displayName || me.email || "",
        visibility: "public", created_date: new Date().toISOString(),
      });
      list.setRows((r) => [{ ...saved, description: text, owner_name: me.full_name || me.displayName || me.email || "", created_date: new Date().toISOString() }, ...r.filter((x) => x.id !== saved?.id)]);
      setDraft("");
      setAdding(false);
      toast.success(t("rail.notes.saved"));
      list.reload();
    } catch (err) {
      toast.error(err?.message || t("rail.notes.save_failed"));
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async (note) => {
    const text = editText.trim();
    if (!text) return;
    try {
      await vpsUpdate(accountId, "Activity", note.id, { description: text });
      list.setRows((r) => r.map((n) => (n.id === note.id ? { ...n, description: text } : n)));
      setEditId(null);
      toast.success(t("rail.notes.updated"));
    } catch (err) {
      toast.error(err?.message || t("rail.notes.update_failed"));
    }
  };

  const togglePin = async (note) => {
    try {
      await vpsUpdate(accountId, "Activity", note.id, { is_pinned: !note.is_pinned });
      list.setRows((r) => r.map((n) => (n.id === note.id ? { ...n, is_pinned: !note.is_pinned } : n)).sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned))));
    } catch (err) {
      toast.error(err?.message || t("rail.notes.update_failed"));
    }
  };

  const remove = async (note) => {
    if (!(await confirmAction({ title: t("rail.notes.delete_title"), description: t("rail.notes.delete_body"), confirmText: t("rail.notes.delete"), danger: true }))) return;
    try {
      await vpsDelete(accountId, "Activity", note.id);
      list.setRows((r) => r.filter((n) => n.id !== note.id));
      toast.success(t("rail.notes.deleted"));
    } catch (err) {
      toast.error(err?.message || t("rail.notes.delete_failed"));
    }
  };

  return (
    <PanelShell
      title={t("rail.notes.title")}
      count={list.loading ? null : list.rows.length}
      onAdd={() => setAdding(true)}
      onClose={onClose}
      search={q}
      onSearch={setQ}
      searchPlaceholder={t("rail.notes.search")}
      loading={list.loading}
      error={list.error}
      onRetry={list.reload}
      more={!q && list.hasMore ? list.more : null}
      loadingMore={list.loadingMore}
      toolbar={adding && (
        <form onSubmit={add} className="space-y-2">
          <textarea
            className={cn(fieldClass, "min-h-[72px] py-2")}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t("rail.notes.placeholder")}
            aria-label={t("rail.notes.new")}
            autoFocus
            maxLength={5000}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" className="h-7 text-[12px]" onClick={() => { setAdding(false); setDraft(""); }}>{t("rail.common.cancel")}</Button>
            <Button type="submit" size="sm" className="h-7 text-[12px]" disabled={!draft.trim() || saving}>
              {saving && <Loader2 aria-hidden="true" className="animate-spin" />} {t("rail.notes.save")}
            </Button>
          </div>
        </form>
      )}
      empty={!rows.length && <PanelEmpty icon={StickyNote} title={q ? t("rail.common.no_match") : t("rail.notes.empty")} body={q ? null : t("rail.notes.empty_body")} />}
    >
      <ul className="space-y-2" aria-label={t("rail.notes.title")}>
        {rows.map((n) => (
          <PanelRow key={n.id}>
            {editId === n.id ? (
              <div className="space-y-2">
                <textarea className={cn(fieldClass, "min-h-[72px] py-2")} value={editText} onChange={(e) => setEditText(e.target.value)} aria-label={t("rail.notes.edit")} autoFocus />
                <div className="flex justify-end gap-2">
                  <Button type="button" size="sm" variant="ghost" className="h-7 text-[12px]" onClick={() => setEditId(null)}>{t("rail.common.cancel")}</Button>
                  <Button type="button" size="sm" className="h-7 text-[12px]" disabled={!editText.trim()} onClick={() => saveEdit(n)}>{t("rail.notes.save")}</Button>
                </div>
              </div>
            ) : (
              <>
                <p className="whitespace-pre-wrap break-words text-[13px] text-ink">{n.description || n.body || ""}</p>
                <div className="mt-1.5 flex items-center gap-1 text-[11.5px] text-ink-3">
                  <span className="min-w-0 flex-1 truncate">
                    {n.is_pinned && <span className="mr-1 font-medium text-amber-300">{t("rail.notes.pinned")} ·</span>}
                    {[n.owner_name || n.owner_email, n.created_date ? formatDateTime(n.created_date) : ""].filter(Boolean).join(" · ")}
                  </span>
                  <button type="button" className="grid h-6 w-6 place-items-center rounded hover:bg-surface-3 hover:text-ink" aria-label={n.is_pinned ? t("rail.notes.unpin") : t("rail.notes.pin")} title={n.is_pinned ? t("rail.notes.unpin") : t("rail.notes.pin")} onClick={() => togglePin(n)}>
                    {n.is_pinned ? <PinOff aria-hidden="true" className="h-3.5 w-3.5" /> : <Pin aria-hidden="true" className="h-3.5 w-3.5" />}
                  </button>
                  <button type="button" className="grid h-6 w-6 place-items-center rounded hover:bg-surface-3 hover:text-ink" aria-label={t("rail.notes.edit")} title={t("rail.notes.edit")} onClick={() => { setEditId(n.id); setEditText(n.description || n.body || ""); }}>
                    <Pencil aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" className="grid h-6 w-6 place-items-center rounded hover:bg-surface-3 hover:text-red-400" aria-label={t("rail.notes.delete")} title={t("rail.notes.delete")} onClick={() => remove(n)}>
                    <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            )}
          </PanelRow>
        ))}
      </ul>
    </PanelShell>
  );
}
