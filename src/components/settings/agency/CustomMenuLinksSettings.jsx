import { useEffect, useState } from "react";
import { Link2, Plus, Pencil, Trash2, ArrowUp, ArrowDown } from "lucide-react";
import { toast } from "sonner";
import { collection, getDocs, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Page, PageHeader, Section, Field, EmptyState, StatusPill, FormDialog, NativeSelect } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { confirmAction } from "@/components/app/confirm";
import { newId } from "@/lib/agencyApi";
import useAgencyField from "./useAgencyField";
import { isSafeUrl } from "./customLinks";

const EMPTY = { label: "", url: "", open_mode: "new_tab", show_in: "both", sub_account_ids: [] };
const SHOW_IN = { agency: "Agency sidebar", sub_accounts: "Sub-account sidebars", both: "Both sidebars" };

/** Agency.custom_menu_links - rendered by the agency Layout and the sub-account layout. */
export default function CustomMenuLinksSettings({ agencyId }) {
  const f = useAgencyField(agencyId, "custom_menu_links", []);
  const list = Array.isArray(f.saved) ? f.saved : [];
  const [subAccounts, setSubAccounts] = useState([]);
  const [editing, setEditing] = useState(null);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!agencyId) return;
    getDocs(query(collection(db, "SubAccount"), where("agency_id", "==", agencyId)))
      .then((snap) => setSubAccounts(snap.docs.map((d) => ({ id: d.id, name: d.data().name || d.id })).sort((a, b) => a.name.localeCompare(b.name))))
      .catch((err) => console.warn("Could not load sub-accounts:", err?.message));
  }, [agencyId]);

  const persist = async (next, msg) => {
    try {
      await f.save(next);
      toast.success(msg);
      return true;
    } catch (err) {
      toast.error(err.message || "Could not save the link. Try again.");
      return false;
    }
  };

  const submit = async () => {
    const e = {};
    let url = editing.url.trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    if (!editing.label.trim()) e.label = "Add a label.";
    if (!isSafeUrl(url)) e.url = "Enter a full web address starting with https://";
    setErrors(e);
    if (Object.keys(e).length) return;
    const item = {
      id: editing.id || newId(),
      label: editing.label.trim().slice(0, 40),
      url,
      open_mode: editing.open_mode === "iframe" ? "iframe" : "new_tab",
      show_in: SHOW_IN[editing.show_in] ? editing.show_in : "both",
      sub_account_ids: editing.show_in === "agency" ? [] : editing.sub_account_ids,
    };
    const next = editing.id ? list.map((x) => (x.id === editing.id ? item : x)) : [...list, item];
    if (await persist(next, editing.id ? "Link updated" : "Link added")) setEditing(null);
  };

  const move = (idx, dir) => {
    const next = [...list];
    const j = idx + dir;
    if (j < 0 || j >= next.length) return;
    [next[idx], next[j]] = [next[j], next[idx]];
    persist(next, "Order saved");
  };

  const remove = async (l) => {
    if (await confirmAction({ title: `Delete "${l.label}"?`, description: "It is removed from every sidebar. This cannot be undone.", confirmText: "Delete Link", tone: "danger" })) {
      persist(list.filter((x) => x.id !== l.id), "Link deleted");
    }
  };

  const open = (l) => { setErrors({}); setEditing(l ? { ...EMPTY, ...l, sub_account_ids: l.sub_account_ids || [] } : { ...EMPTY }); };

  return (
    <Page width="narrow">
      <PageHeader
        title="Custom Menu Links"
        description="Add your own links to the sidebar: help docs, a client portal, a booking page. They open in a new tab or inside the app."
        actions={agencyId && <Button size="sm" onClick={() => open(null)}><Plus aria-hidden="true" /> Add Link</Button>}
      />
      <Section flush>
        {f.loading ? (
          <p className="px-5 py-6 text-[13px] text-ink-3">Loading…</p>
        ) : list.length === 0 ? (
          <EmptyState icon={Link2} title="No custom links yet" body="Links you add here appear in the sidebar for you, your clients, or both." action={agencyId && <Button size="sm" variant="outline" onClick={() => open(null)}><Plus aria-hidden="true" /> Add Link</Button>} />
        ) : (
          <ul className="divide-y divide-line">
            {list.map((l, i) => (
              <li key={l.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-ink">{l.label}</p>
                  <p className="truncate font-mono text-[11.5px] text-ink-4">{l.url}</p>
                </div>
                <StatusPill dot={false}>{l.open_mode === "iframe" ? "Inside app" : "New tab"}</StatusPill>
                <span className="hidden text-[12px] text-ink-3 sm:inline">
                  {SHOW_IN[l.show_in] || SHOW_IN.both}{l.show_in !== "agency" && (l.sub_account_ids || []).length ? ` (${l.sub_account_ids.length})` : ""}
                </span>
                <div className="flex items-center">
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Move ${l.label} up`} disabled={i === 0 || f.saving} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Move ${l.label} down`} disabled={i === list.length - 1 || f.saving} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${l.label}`} onClick={() => open(l)}><Pencil aria-hidden="true" /></Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8 text-red-300 hover:text-red-200" aria-label={`Delete ${l.label}`} onClick={() => remove(l)}><Trash2 aria-hidden="true" /></Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <FormDialog open={Boolean(editing)} onOpenChange={(o) => !o && setEditing(null)} title={editing?.id ? "Edit Link" : "Add Link"} onSubmit={submit} submitting={f.saving} submitText={editing?.id ? "Save Link" : "Add Link"}>
        {editing && (
          <div className="space-y-4">
            <Field label="Label" required error={errors.label}>
              <Input value={editing.label} maxLength={40} onChange={(e) => setEditing({ ...editing, label: e.target.value })} placeholder="Help Center" />
            </Field>
            <Field label="URL" required error={errors.url}>
              <Input type="url" inputMode="url" spellCheck={false} value={editing.url} onChange={(e) => setEditing({ ...editing, url: e.target.value })} placeholder="https://help.youragency.com" />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Opens" hint="Some sites block being shown inside other apps.">
                <NativeSelect value={editing.open_mode} onChange={(e) => setEditing({ ...editing, open_mode: e.target.value })}>
                  <option value="new_tab">In a new tab</option>
                  <option value="iframe">Inside the app</option>
                </NativeSelect>
              </Field>
              <Field label="Show in">
                <NativeSelect value={editing.show_in} onChange={(e) => setEditing({ ...editing, show_in: e.target.value })}>
                  <option value="both">Both sidebars</option>
                  <option value="agency">Agency sidebar only</option>
                  <option value="sub_accounts">Sub-account sidebars only</option>
                </NativeSelect>
              </Field>
            </div>
            {editing.show_in !== "agency" && (
              <fieldset>
                <legend className="text-[12.5px] font-medium text-ink-2">Sub-accounts</legend>
                <p className="text-[12px] text-ink-3">Leave all unticked to show it in every sub-account.</p>
                <div className="mt-1.5 max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
                  {subAccounts.length === 0 && <p className="text-[12.5px] text-ink-3">No sub-accounts yet.</p>}
                  {subAccounts.map((s) => (
                    <label key={s.id} className="flex items-center gap-2 rounded px-1.5 py-1 text-[13px] text-ink-2 hover:bg-surface-2">
                      <input
                        type="checkbox"
                        checked={editing.sub_account_ids.includes(s.id)}
                        onChange={(e) => setEditing({ ...editing, sub_account_ids: e.target.checked ? [...editing.sub_account_ids, s.id] : editing.sub_account_ids.filter((x) => x !== s.id) })}
                      />
                      {s.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        )}
      </FormDialog>
    </Page>
  );
}
