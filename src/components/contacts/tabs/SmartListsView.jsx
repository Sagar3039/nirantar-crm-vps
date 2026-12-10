import { useState, useEffect, useMemo } from "react";
import { createSmartList, deleteSmartList, listSmartLists, updateSmartList } from "@/lib/smartListsApi";
import { useFilterLookups } from "@/components/contacts/useFilterLookups";
import {
  Trash2, ListFilter, Plus, Search, Edit2, Copy, ExternalLink, GripVertical, Share2
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Section, EmptyState, Segmented, Toolbar } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";

const ICON_BTN = "grid h-7 w-7 place-items-center rounded-md text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink";
import { toast } from "sonner";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";
import { queryListCounts } from "@/lib/contactsServer";
import { buildFieldCatalog, fieldDef, filtersOf, matchesSmartList, operatorsFor } from "@/lib/smartListFilter";
import { listAssignees } from "@/lib/crmApi";
import { assigneeLabel } from "@/lib/assignees";
import { moveList } from "@/lib/contactListPrefs";
import { useTranslation } from "@/i18n/react";
import { formatDate, formatNumber } from "@/i18n/format";
import { filterLabels } from "@/components/contacts/filterLabels";

/** Short human summary of each condition ("Tags has any of vip"), in the interface language. */
function describeConditions(list, catalog, { fieldLabel, operatorLabel }) {
  const out = [];
  for (const g of filtersOf(list).groups || []) {
    for (const c of g.conditions || []) {
      if (!c?.field) continue;
      const def = fieldDef(catalog, c.field);
      const op = operatorsFor(def.type).find((o) => o.key === c.operator);
      const shown = def.assignee ? assigneeLabel(c.value, def.members || [], "") : c.value;
      const val = op?.noValue ? "" : ` ${Array.isArray(c.value) ? c.value.join(", ") : shown ?? ""}`;
      out.push(`${fieldLabel(def)} ${op ? operatorLabel(def.type, op) : c.operator}${val}`.trim());
    }
  }
  return out;
}

export default function SmartListsView({
  accountId,
  contacts = [],
  lists: propLists,
  loadingLists = false,
  onDeleteList,
  onOpenList,
  onCreate,
  customFields = [],
  // Team for "Assigned To" conditions; loaded with listAssignees when not passed.
  teamMembers,
  // The sub-account has too many contacts for the browser: the server counts each list.
  large = false,
  accountTotal = 0,
  view = "lists", // lists | settings
  onView,
  settings = null,
  onReorder, // (lists in their new order)
  onChanged, // a list was saved here: the owner of `lists` reads them again
}) {
  const { t } = useTranslation("contacts");
  const labels = useMemo(() => filterLabels(t), [t]);
  const [loadedMembers, setLoadedMembers] = useState([]);
  useEffect(() => {
    if (teamMembers !== undefined || !accountId) return undefined;
    let cancelled = false;
    listAssignees(accountId)
      .then((list) => { if (!cancelled) setLoadedMembers(Array.isArray(list) ? list : []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [teamMembers, accountId]);
  const members = teamMembers !== undefined ? teamMembers || [] : loadedMembers;
  const lookups = useFilterLookups(accountId);
  const catalog = useMemo(() => buildFieldCatalog(customFields, { members, lookups }), [customFields, members, lookups]);
  const [internalLists, setInternalLists] = useState([]);
  const [internalLoading, setInternalLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [editingList, setEditingList] = useState(null);

  const lists = propLists !== undefined ? propLists : internalLists;
  const loading = propLists !== undefined ? loadingLists : internalLoading;

  const load = async () => {
    if (propLists !== undefined) { await onChanged?.(); return; }
    setInternalLoading(true);
    try {
      const data = await listSmartLists(accountId);
      setInternalLists(data || []);
    } catch (e) {
      console.warn("Could not load smart lists:", e);
    } finally {
      setInternalLoading(false);
    }
  };

  useEffect(() => { if (propLists === undefined) load(); }, [accountId, propLists]);

  const [serverCounts, setServerCounts] = useState(null); // { listId: n }, null while counting
  const listKey = large ? (lists || []).map((l) => `${l.id}:${JSON.stringify(l.filters || null)}:${(l.contact_ids || []).length}`).join("|") : "";
  useEffect(() => {
    if (!large || !accountId) return undefined;
    const ids = (lists || []).map((l) => l.id).filter(Boolean);
    if (!ids.length) { setServerCounts({}); return undefined; }
    let alive = true;
    setServerCounts(null);
    queryListCounts(accountId, { lists: ids })
      .then((r) => { if (alive) setServerCounts(r.lists || {}); })
      .catch((err) => { console.warn("Smart lists could not be counted:", err?.message); if (alive) setServerCounts({}); });
    return () => { alive = false; };
  }, [large, accountId, listKey]);

  /** "1,234", "…" while the server counts, "—" when it could not. */
  const countForList = (l) => {
    if (!l) return "0";
    if (!large) return formatNumber(contacts.filter((c) => matchesSmartList(c, l, catalog)).length);
    if (serverCounts === null) return "…";
    return serverCounts[l.id] === undefined ? "—" : formatNumber(serverCounts[l.id]);
  };

  const handleOpenCreate = () => {
    if (onCreate) {
      onCreate();
    } else {
      setEditingList(null);
      setPanelOpen(true);
    }
  };

  const handleOpenEdit = (l) => {
    setEditingList(l);
    setPanelOpen(true);
  };

  const handleSavePanel = async (listData) => {
    try {
      if (listData.id) {
        await updateSmartList(accountId, listData.id, listData);
        toast.success(t("list.smart.updated", { name: listData.name }));
      } else {
        const payload = {
          ...listData,
          sub_account_id: accountId || null,
          created_at: new Date().toISOString()
        };
        await createSmartList(accountId, payload);
        toast.success(t("list.smart.created", { name: listData.name }));
      }
      setPanelOpen(false);
      setEditingList(null);
      await load();
    } catch (err) {
      console.error(err);
      toast.error(t("list.smart.save_failed"));
    }
  };

  const handleDuplicate = async (l) => {
    try {
      const copyName = `${l.name} (Copy)`;
      const { position: _p, ...copy } = l;
      const payload = {
        ...copy,
        name: copyName,
        sub_account_id: accountId || l.sub_account_id || null,
        created_at: new Date().toISOString()
      };
      delete payload.id;
      await createSmartList(accountId, payload);
      toast.success(t("list.smart.created", { name: copyName }));
      setPanelOpen(false);
      await load();
    } catch (err) {
      toast.error(t("list.smart.duplicate_failed"));
    }
  };

  const remove = async (id, name) => {
    if (onDeleteList) {
      onDeleteList(id, name);
      return;
    }
    if (!(await confirmAction({ title: name ? t("list.smart.delete_title", { name }) : t("smartLists.delete_this"), description: t("list.smart.delete_body"), confirmText: t("list.smart.delete_confirm") }))) return;
    try {
      await deleteSmartList(accountId, id);
      setInternalLists(p => p.filter(l => l.id !== id));
      toast.success(t("list.smart.deleted"));
    } catch (e) {
      toast.error(t("list.smart.delete_failed"));
    }
  };

  const filteredLists = useMemo(() => {
    if (!search.trim()) return lists;
    const q = search.trim().toLowerCase();
    return lists.filter(l => l.name?.toLowerCase().includes(q) || l.tag?.toLowerCase().includes(q) || l.status?.toLowerCase().includes(q));
  }, [lists, search]);

  // Drag a row (or use the arrow keys on its handle) to set the order of the tabs.
  const [dragId, setDragId] = useState(null);
  const canReorder = Boolean(onReorder) && !search.trim() && lists.length > 1;
  const nudge = (l, step) => {
    const other = lists[lists.findIndex((x) => x.id === l.id) + step];
    if (other) onReorder(moveList(lists, l.id, other.id));
  };

  const criteriaChip = "inline-flex h-5 items-center rounded-md border border-line-2 bg-surface-3 px-1.5 text-[11.5px] text-ink-2";

  return (
    <div className="flex flex-col gap-3">
      {settings && (
        <Segmented
          aria-label={t("smartLists.settings.title")}
          className="self-start"
          value={view}
          onChange={onView}
          items={[{ key: "lists", label: t("smartLists.settings.your_lists") }, { key: "settings", label: t("smartLists.settings.title") }]}
        />
      )}
      {settings && view === "settings" ? settings : <>
      <Toolbar>
        <div className="relative w-full sm:w-64">
          <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-4" />
          <input
            type="search"
            aria-label={t("smartLists.search.label")}
            autoComplete="off"
            placeholder={t("smartLists.search.placeholder")}
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="h-8 w-full rounded-lg border border-line-2 bg-surface-1 pl-8 pr-3 text-[13px] text-ink placeholder:text-ink-4 transition-[border-color,box-shadow] hover:border-line-3 focus-visible:outline-none focus-visible:border-primary/70 focus-visible:ring-2 focus-visible:ring-primary/25"
          />
        </div>
        <span className="text-[12.5px] tabular-nums text-ink-3">
          {t("smartLists.count", { count: filteredLists.length })}
        </span>
        {(loading || lists.length > 0) && (
          <Button size="sm" className="ml-auto" onClick={handleOpenCreate}>
            <Plus aria-hidden="true" /> {t("smartLists.new")}
          </Button>
        )}
      </Toolbar>

      <Section flush>
        {loading ? (
          <div className="divide-y divide-line" aria-busy="true" aria-label={t("smartLists.loading")}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex h-11 items-center gap-4 px-4">
                <span className="h-2.5 w-40 animate-pulse rounded bg-surface-3" />
                <span className="h-2.5 w-24 animate-pulse rounded bg-surface-3" />
              </div>
            ))}
          </div>
        ) : filteredLists.length === 0 ? (
          search.trim() ? (
            <EmptyState
              icon={Search}
              title={t("smartLists.empty.no_match_title")}
              body={t("smartLists.empty.no_match_body")}
              action={<Button variant="outline" size="sm" onClick={() => setSearch("")}>{t("smartLists.empty.clear")}</Button>}
            />
          ) : (
            <EmptyState
              icon={ListFilter}
              title={t("smartLists.empty.none_title")}
              body={t("smartLists.empty.none_body")}
              action={<Button size="sm" onClick={handleOpenCreate}><Plus aria-hidden="true" /> {t("smartLists.new")}</Button>}
            />
          )
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-separate border-spacing-0 text-left">
              <thead>
                <tr>
                  {["name", "filters", "contacts", "created"].map(h => (
                    <th key={h} scope="col" className={cn("h-9 whitespace-nowrap border-b border-line px-4 text-[12px] font-medium text-ink-3", h === "contacts" && "text-right")}>{t(`smartLists.table.${h}`)}</th>
                  ))}
                  <th scope="col" className="h-9 border-b border-line px-4"><span className="sr-only">{t("smartLists.table.actions")}</span></th>
                </tr>
              </thead>
              <tbody>
                {filteredLists.map(l => (
                  <tr
                    key={l.id}
                    className={cn("group transition-colors hover:bg-surface-2", dragId === l.id && "opacity-50")}
                    onDragOver={(e) => { if (dragId) e.preventDefault(); }}
                    onDrop={(e) => { e.preventDefault(); if (dragId && dragId !== l.id) onReorder(moveList(lists, dragId, l.id)); setDragId(null); }}
                  >
                    <td className="h-11 border-b border-line px-4">
                      <div className="flex items-center gap-1.5">
                      {canReorder && (
                        <button
                          type="button"
                          draggable
                          aria-label={t("smartLists.row.move", { name: l.name })}
                          title={t("smartLists.row.move_title")}
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", l.id); setDragId(l.id); }}
                          onDragEnd={() => setDragId(null)}
                          onKeyDown={(e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); nudge(l, e.key === "ArrowUp" ? -1 : 1); } }}
                          className="grid h-6 w-5 shrink-0 cursor-grab place-items-center rounded text-ink-4 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                        >
                          <GripVertical aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onOpenList ? onOpenList(l.name) : handleOpenEdit(l)}
                        className="inline-flex items-center gap-2.5 rounded text-left text-[13px] font-medium text-ink hover:underline hover:decoration-line-2 hover:underline-offset-4"
                      >
                        <ListFilter aria-hidden="true" className="h-3.5 w-3.5 text-ink-4" />
                        {l.name}
                      </button>
                      </div>
                    </td>

                    <td className="h-11 border-b border-line px-4">
                      <div className="flex flex-wrap items-center gap-1">
                        {l.import_file ? <span className={criteriaChip}>{t("smartLists.import_chip", { file: l.import_file })}</span> : null}
                        {(() => {
                          const parts = describeConditions(l, catalog, labels);
                          if (!parts.length) return l.import_file ? null : <span className="text-[12.5px] text-ink-3">{t("smartLists.all_contacts")}</span>;
                          return (
                            <>
                              {parts.slice(0, 3).map((part) => <span key={part} className={criteriaChip}>{part}</span>)}
                              {parts.length > 3 && <span className="text-[12px] text-ink-4 tabular-nums">+{parts.length - 3}</span>}
                            </>
                          );
                        })()}
                      </div>
                    </td>

                    <td className="h-11 border-b border-line px-4 text-right text-[13px] tabular-nums text-ink-2">
                      {countForList(l)}
                    </td>

                    <td className="h-11 whitespace-nowrap border-b border-line px-4 text-[13px] tabular-nums text-ink-3">
                      {l.created_at ? formatDate(l.created_at, { month: "short", day: "numeric", year: "numeric" }) || "—" : "—"}
                    </td>

                    <td className="h-11 border-b border-line px-3 text-right">
                      <div className="flex items-center justify-end gap-0.5 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                        {onOpenList && (
                          <button aria-label={t("smartLists.row.open", { name: l.name })} title={t("smartLists.row.open_title")} type="button" onClick={() => onOpenList(l.name)} className={ICON_BTN}>
                            <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button aria-label={t("smartLists.row.edit", { name: l.name })} title={t("smartLists.row.edit_title")} type="button" onClick={() => handleOpenEdit(l)} className={ICON_BTN}>
                          <Edit2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                        <button aria-label={t("smartLists.row.share", { name: l.name })} title={t("smartLists.row.share_title")} type="button" onClick={() => handleOpenEdit(l)} className={ICON_BTN}>
                          <Share2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                        <button aria-label={t("smartLists.row.duplicate", { name: l.name })} title={t("smartLists.row.duplicate_title")} type="button" onClick={() => handleDuplicate(l)} className={ICON_BTN}>
                          <Copy aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                        <button aria-label={t("smartLists.row.delete", { name: l.name })} title={t("smartLists.row.delete_title")} type="button" onClick={() => remove(l.id, l.name)} className={cn(ICON_BTN, "hover:bg-red-500/10 hover:text-red-300")}>
                          <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      </>}

      {/* Slide-over panel for Creating / Editing Smart List */}
      {panelOpen && (
        <AddSmartListPanel
          initialData={editingList}
          contacts={contacts}
          large={large}
          accountTotal={accountTotal}
          customFields={customFields}
          teamMembers={members}
          accountId={accountId}
          onSave={handleSavePanel}
          onClose={() => { setPanelOpen(false); setEditingList(null); }}
          onDelete={editingList ? () => remove(editingList.id, editingList.name) : undefined}
          onDuplicate={editingList ? () => handleDuplicate(editingList) : undefined}
        />
      )}
    </div>
  );
}
