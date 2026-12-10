/**
 * Contacts > Companies saved lists (GoHighLevel "+ List"): All plus the sub-account's saved lists as tabs. A list keeps
 * the filters, the sort and the columns. Stored as account records (collection CompanyList, server/src/records/routes.js).
 */
import { useEffect, useState } from "react";
import { Copy, MoreVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { confirmAction } from "@/components/app/confirm";
import { pgRequest } from "@/lib/contactsApi";
import { companyListView, companyListChanged } from "@/lib/companyListModel";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";

const enc = encodeURIComponent;
const path = (accountId, id) => `/v1/accounts/${enc(accountId)}/records/CompanyList${id ? `/${enc(id)}` : ""}`;

/** view: { rules, match, sort, columns } on screen; onApply(view | null): open a saved list (null = All). */
export default function CompanyLists({ accountId, view, onApply }) {
  const { t } = useTranslation("contacts");
  const [lists, setLists] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [naming, setNaming] = useState(null); // { id: string | null (new), name }
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setLists([]);
    setActiveId(null);
    if (!accountId) return undefined;
    pgRequest("GET", path(accountId), { query: { limit: 500 } })
      .then((r) => { if (alive) setLists(r.records || []); })
      .catch((err) => console.warn("Company lists could not be loaded:", err?.message));
    return () => { alive = false; };
  }, [accountId]);

  const active = lists.find((l) => l.id === activeId) || null;
  const changed = active ? companyListChanged(active, view) : false;
  const open = (l) => { setActiveId(l?.id || null); onApply(l ? companyListView(l) : null); };

  const run = async (work) => {
    if (busy) return;
    setBusy(true);
    try { await work(); } catch (err) { toast.error(err?.message || t("companies.lists.failed")); } finally { setBusy(false); }
  };
  const create = async (name, from) => {
    const { record } = await pgRequest("POST", path(accountId), { body: { record: { name, ...companyListView(from) } } });
    setLists((p) => [...p, record]);
    return record;
  };
  const patch = async (id, change) => {
    const { record } = await pgRequest("PATCH", path(accountId, id), { body: { patch: change } });
    setLists((p) => p.map((l) => (l.id === id ? record : l)));
  };
  const submitName = (e) => {
    e.preventDefault();
    const name = naming.name.trim();
    if (!name) return;
    if (lists.some((l) => l.id !== naming.id && l.name?.trim().toLowerCase() === name.toLowerCase())) { toast.error(t("companies.lists.exists")); return; }
    run(async () => {
      if (naming.id) await patch(naming.id, { name });
      else setActiveId((await create(name, view)).id);
      setNaming(null);
    });
  };
  const remove = async (l) => {
    if (!(await confirmAction({ title: t("companies.lists.delete_title", { name: l.name }), description: t("companies.lists.delete_body"), confirmText: t("companies.lists.delete") }))) return;
    run(async () => {
      await pgRequest("DELETE", path(accountId, l.id));
      setLists((p) => p.filter((x) => x.id !== l.id));
      if (activeId === l.id) open(null);
    });
  };

  const tab = (on) => cn("inline-flex h-7 items-center whitespace-nowrap rounded-lg border px-2.5 text-[12.5px] font-medium transition-colors", on ? "border-line-2 bg-surface-4 text-ink" : "border-transparent text-ink-3 hover:bg-surface-2 hover:text-ink-2");
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t("companies.lists.label")}>
      <button type="button" aria-pressed={!activeId} className={tab(!activeId)} onClick={() => open(null)}>{t("companies.lists.all")}</button>
      {lists.map((l) => (
        <span key={l.id} className="flex items-center">
          <button type="button" aria-pressed={activeId === l.id} className={tab(activeId === l.id)} onClick={() => open(l)}>{l.name}</button>
          {activeId === l.id && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label={t("companies.lists.menu", { name: l.name })} className="grid h-7 w-7 place-items-center rounded-lg text-ink-3 hover:bg-surface-2 hover:text-ink">
                  <MoreVertical aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => setNaming({ id: l.id, name: l.name })}><Pencil aria-hidden="true" /> {t("companies.lists.rename")}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => run(async () => { await create(t("companies.lists.copy_name", { name: l.name }), l); })}><Copy aria-hidden="true" /> {t("companies.lists.duplicate")}</DropdownMenuItem>
                <DropdownMenuItem className="text-red-300 focus:text-red-300" onSelect={() => remove(l)}><Trash2 aria-hidden="true" /> {t("companies.lists.delete")}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </span>
      ))}
      <span aria-hidden="true" className="mx-1.5 h-4 w-px bg-line" />
      {naming ? (
        <form onSubmit={submitName} className="flex items-center gap-1.5">
          <input
            autoFocus
            aria-label={t("companies.lists.name")}
            placeholder={t("companies.lists.name")}
            maxLength={80}
            value={naming.name}
            onChange={(e) => setNaming((n) => ({ ...n, name: e.target.value }))}
            onKeyDown={(e) => { if (e.key === "Escape") setNaming(null); }}
            className="h-7 w-44 rounded-lg border border-line-2 bg-surface-1 px-2 text-[12.5px] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
          />
          <Button type="submit" size="sm" disabled={busy || !naming.name.trim()}>{t("companies.lists.save")}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setNaming(null)}>{t("companies.lists.cancel")}</Button>
        </form>
      ) : (
        <button type="button" onClick={() => setNaming({ id: null, name: "" })} className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[12.5px] font-medium text-ink-3 hover:bg-surface-2 hover:text-ink">
          <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("companies.lists.new")}
        </button>
      )}
      {changed && !naming && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => run(() => patch(active.id, companyListView(view)))}>{t("companies.lists.save_changes")}</Button>
      )}
    </div>
  );
}
