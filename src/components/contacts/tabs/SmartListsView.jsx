import { useState, useEffect, useMemo } from "react";
import {
  Trash2, LayoutGrid, Plus, Search, Edit2, Copy,
  ArrowRight, Filter, ExternalLink
} from "lucide-react";
import { toast } from "sonner";
import { _getDocs, _addDoc, _updateDoc, _deleteDoc } from "@/lib/firestoreCrud";
import AddSmartListPanel from "@/components/contacts/AddSmartListPanel";

export default function SmartListsView({
  accountId,
  contacts = [],
  lists: propLists,
  loadingLists = false,
  onDeleteList,
  onOpenList,
  onCreate
}) {
  const [internalLists, setInternalLists] = useState([]);
  const [internalLoading, setInternalLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [panelOpen, setPanelOpen] = useState(false);
  const [editingList, setEditingList] = useState(null);

  const lists = propLists !== undefined ? propLists : internalLists;
  const loading = propLists !== undefined ? loadingLists : internalLoading;

  const load = async () => {
    if (propLists !== undefined) return;
    setInternalLoading(true);
    try {
      const data = await _getDocs("SmartList", accountId ? { sub_account_id: accountId } : undefined);
      setInternalLists(data || []);
    } catch (e) {
      console.warn("Could not load smart lists:", e);
    } finally {
      setInternalLoading(false);
    }
  };

  useEffect(() => { load(); }, [accountId, propLists]);

  const countForList = (l) => {
    if (!l) return 0;
    if (Array.isArray(l.contact_ids) && l.contact_ids.length > 0) {
      return contacts.filter(c => l.contact_ids.includes(c.id)).length;
    }
    return contacts.filter(c => {
      if (l.status && l.status !== "all" && c.status !== l.status) return false;
      if (l.tag && !(c.tags || []).some(t => t.toLowerCase() === l.tag.toLowerCase())) return false;
      if (l.source && l.source !== "all" && c.source !== l.source) return false;
      if (l.hasPhone && !c.phone) return false;
      if (l.hasEmail && !c.email) return false;
      return true;
    }).length;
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
        await _updateDoc("SmartList", listData.id, listData);
        toast.success(`Smart list '${listData.name}' updated`);
      } else {
        const payload = {
          ...listData,
          sub_account_id: accountId || null,
          created_at: new Date().toISOString()
        };
        await _addDoc("SmartList", payload);
        toast.success(`Smart list '${listData.name}' created`);
      }
      setPanelOpen(false);
      setEditingList(null);
      await load();
    } catch (err) {
      console.error(err);
      toast.error("Failed to save smart list");
    }
  };

  const handleDuplicate = async (l) => {
    try {
      const copyName = `${l.name} (Copy)`;
      const payload = {
        ...l,
        name: copyName,
        sub_account_id: accountId || l.sub_account_id || null,
        created_at: new Date().toISOString()
      };
      delete payload.id;
      await _addDoc("SmartList", payload);
      toast.success(`Smart list '${copyName}' created`);
      setPanelOpen(false);
      await load();
    } catch (err) {
      toast.error("Failed to duplicate smart list");
    }
  };

  const remove = async (id, name) => {
    if (onDeleteList) {
      onDeleteList(id, name);
      return;
    }
    if (!confirm(`Delete smart list '${name || ""}'?`)) return;
    try {
      await _deleteDoc("SmartList", id);
      setInternalLists(p => p.filter(l => l.id !== id));
      toast.success("Smart list deleted");
    } catch (e) {
      toast.error("Failed to delete smart list");
    }
  };

  const filteredLists = useMemo(() => {
    if (!search.trim()) return lists;
    const q = search.trim().toLowerCase();
    return lists.filter(l => l.name?.toLowerCase().includes(q) || l.tag?.toLowerCase().includes(q) || l.status?.toLowerCase().includes(q));
  }, [lists, search]);

  return (
    <div className="flex-1 overflow-auto p-6 bg-[#f8fafc]">
      {/* Header matching GHL Manager view */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-4 gap-3">
        <div>
          <h2 className="text-xl font-bold text-slate-800 tracking-tight">Smart Lists</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage saved segment filters, default views, and automated contact lists
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search smart lists..."
              value={search}
              onChange={e => setSearch(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg outline-none bg-white focus:border-[#188bf6] focus:ring-1 focus:ring-[#188bf6] w-48 transition-all"
            />
          </div>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="flex items-center gap-1.5 px-3.5 py-1.5 bg-[#188bf6] text-white rounded-lg text-xs font-semibold hover:bg-blue-600 transition-colors shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" /> Add smart list
          </button>
        </div>
      </div>

      {loading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 border-2 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" />
        </div>
      ) : filteredLists.length === 0 ? (
        <div className="border border-slate-200 rounded-xl bg-white p-12 text-center shadow-xs">
          <div className="w-12 h-12 rounded-xl bg-blue-50 text-[#188bf6] flex items-center justify-center mx-auto mb-3">
            <LayoutGrid className="w-6 h-6" />
          </div>
          <p className="text-sm font-bold text-slate-800">No smart lists found</p>
          <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
            Smart lists allow you to save contact filter segments for one-click access and automations.
          </p>
          <button
            type="button"
            onClick={handleOpenCreate}
            className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#188bf6] text-white rounded-lg text-xs font-semibold hover:bg-blue-600 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> Create your first smart list
          </button>
        </div>
      ) : (
        <div className="border border-slate-200 rounded-xl bg-white overflow-hidden shadow-xs">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-3">List Name</th>
                <th className="px-4 py-3">Filter Criteria</th>
                <th className="px-4 py-3">Contacts</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLists.map(l => (
                <tr key={l.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => onOpenList ? onOpenList(l.name) : handleOpenEdit(l)}
                      className="flex items-center gap-2.5 font-semibold text-slate-800 hover:text-[#188bf6] text-xs transition-colors group text-left"
                    >
                      <span className="w-7 h-7 rounded-md bg-blue-50 text-[#188bf6] flex items-center justify-center flex-shrink-0 group-hover:bg-[#188bf6] group-hover:text-white transition-colors">
                        <LayoutGrid className="w-3.5 h-3.5" />
                      </span>
                      <span>{l.name}</span>
                    </button>
                  </td>

                  <td className="px-4 py-3 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {l.import_file ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-purple-50 text-purple-700 border border-purple-200">
                          Import ({l.import_file})
                        </span>
                      ) : null}
                      {l.status && l.status !== "all" ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-200 capitalize">
                          Status: {l.status}
                        </span>
                      ) : null}
                      {l.tag ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-50 text-amber-700 border border-amber-200">
                          Tag: {l.tag}
                        </span>
                      ) : null}
                      {l.source && l.source !== "all" ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 capitalize">
                          Source: {l.source}
                        </span>
                      ) : null}
                      {l.hasPhone ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700">
                          Has Phone
                        </span>
                      ) : null}
                      {l.hasEmail ? (
                        <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-700">
                          Has Email
                        </span>
                      ) : null}
                      {!l.status && !l.tag && !l.source && !l.import_file && !l.hasPhone && !l.hasEmail && (
                        <span className="text-slate-400 text-xs">All Contacts</span>
                      )}
                    </div>
                  </td>

                  <td className="px-4 py-3 text-xs font-bold text-slate-700">
                    <span className="bg-slate-100 text-slate-700 px-2.5 py-1 rounded-full">
                      {countForList(l)}
                    </span>
                  </td>

                  <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                    {l.created_at ? new Date(l.created_at).toLocaleDateString() : "—"}
                  </td>

                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {onOpenList && (
                        <button
                          type="button"
                          onClick={() => onOpenList(l.name)}
                          className="p-1.5 text-slate-500 hover:text-[#188bf6] hover:bg-blue-50 rounded-md transition-colors"
                          title="Open Smart List"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(l)}
                        className="p-1.5 text-slate-500 hover:text-[#188bf6] hover:bg-blue-50 rounded-md transition-colors"
                        title="Edit Smart List"
                      >
                        <Edit2 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDuplicate(l)}
                        className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
                        title="Duplicate Smart List"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(l.id, l.name)}
                        className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
                        title="Delete Smart List"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Slide-over panel for Creating / Editing Smart List */}
      {panelOpen && (
        <AddSmartListPanel
          initialData={editingList}
          contacts={contacts}
          onSave={handleSavePanel}
          onClose={() => { setPanelOpen(false); setEditingList(null); }}
          onDelete={editingList ? () => remove(editingList.id, editingList.name) : undefined}
          onDuplicate={editingList ? () => handleDuplicate(editingList) : undefined}
        />
      )}
    </div>
  );
}
