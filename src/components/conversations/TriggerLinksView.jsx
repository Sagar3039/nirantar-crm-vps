import { useState, useEffect, useMemo } from "react";
import { Plus, Search, Trash2, Copy, ExternalLink, Info, X } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";


const _getDocs = async (coll, filters) => {
  let q = collection(db, coll);
  if (filters) {
    for (const [k, v] of Object.entries(filters)) {
      if (v !== undefined) q = query(q, where(k, '==', v));
    }
  }
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};
const _addDoc = async (coll, data) => {
  const ref = await addDoc(collection(db, coll), data);
  return { id: ref.id, ...data };
};
const _updateDoc = async (coll, id, data) => {
  await updateDoc(doc(db, coll, id), data);
  return { id, ...data };
};
const _deleteDoc = async (coll, id) => {
  await deleteDoc(doc(db, coll, id));
  return true;
};
const _getDoc = async (coll, id) => {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
};

const PAGE_SIZE = 20;

export default function TriggerLinksView({ accountId }) {
  const [links, setLinks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("link");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [showModal, setShowModal] = useState(false);
  const [form, setForm] = useState({ name: "", target_url: "" });

  const load = async () => {
    setLoading(true);
    const res = await _getDocs("TriggerLink", { sub_account_id: accountId });
    setLinks(res || []);
    setLoading(false);
  };

  useEffect(() => { load(); }, [accountId]);

  const filtered = useMemo(() => {
    return links.filter(l => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const corpus = `${l.name || ""} ${l.target_url || ""}`.toLowerCase();
        if (!corpus.includes(q)) return false;
      }
      return true;
    });
  }, [links, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const add = async () => {
    if (!form.name.trim() || !form.target_url.trim()) return toast.error("Name and URL are required");
    const key = Math.random().toString(36).slice(2, 8);
    let target_url = form.target_url.trim();
    if (!target_url.startsWith('http://') && !target_url.startsWith('https://')) {
      target_url = 'https://' + target_url;
    }
    const created = await _addDoc("TriggerLink", {
      name: form.name.trim(),
      target_url,
      sub_account_id: accountId,
      key,
      created_date: new Date().toISOString(),
    });
    setLinks(p => [created, ...p]);
    setForm({ name: "", target_url: "" });
    setShowModal(false);
    toast.success("Link created");
  };

  const remove = async (id) => {
    await _deleteDoc("TriggerLink", id);
    setLinks(p => p.filter(l => l.id !== id));
    toast.success("Link deleted");
  };

  return (
    <div className="flex-1 overflow-auto bg-slate-50">
      <div className="max-w-6xl mx-auto p-6 space-y-5">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-foreground">Trigger Links</h1>
            <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
              Trigger links allow you to put links inside SMS messages and emails, which allow you to track specific customer actions and trigger events based on when the link is clicked.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowModal(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" /> Add Link
          </button>
        </div>

        {/* Tabs */}
        <div className="flex items-center gap-1 border-b border-border">
          {[
            { key: "link", label: "Link" },
            { key: "analyze", label: "Analyze" },
          ].map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                "px-3 py-2 text-sm font-medium border-b-2 transition-colors",
                tab === t.key ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab === "link" ? (
          <>
            {/* Search */}
            <div className="flex items-center gap-2 border border-border rounded-lg px-3 py-2 bg-white w-72">
              <Search className="w-3.5 h-3.5 text-muted-foreground" />
              <input
                value={search}
                onChange={e => { setSearch(e.target.value); setPage(1); }}
                placeholder="Search"
                className="flex-1 text-sm outline-none bg-transparent"
              />
              {search && <button type="button" onClick={() => setSearch("")}><X className="w-3 h-3 text-muted-foreground" /></button>}
            </div>

            {/* Table */}
            <div className="border border-border rounded-xl bg-white overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-white text-xs font-bold text-muted-foreground border-b border-border">
                  <tr>
                    <th className="text-left px-4 py-3">Name</th>
                    <th className="text-left px-4 py-3">Link URL</th>
                    <th className="text-left px-4 py-3">Link Key</th>
                    <th className="text-left px-4 py-3">Date Added</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {loading ? (
                    <tr><td colSpan={5} className="text-center py-10 text-xs text-muted-foreground">Loading...</td></tr>
                  ) : paginated.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-20">
                        <div className="flex flex-col items-center text-center gap-3">
                          <div className="w-12 h-12 rounded-full bg-blue-50 flex items-center justify-center">
                            <Info className="w-6 h-6 text-primary" />
                          </div>
                          <p className="text-sm font-semibold text-foreground">No links available</p>
                          <button
                            type="button"
                            onClick={() => setShowModal(true)}
                            className="flex items-center gap-1.5 px-4 py-2 bg-primary text-white rounded-lg text-sm font-semibold hover:bg-primary/90"
                          >
                            <Plus className="w-3.5 h-3.5" /> Add Link
                          </button>
                        </div>
                      </td>
                    </tr>
                  ) : paginated.map(l => (
                    <tr key={l.id} className="hover:bg-slate-50/60">
                      <td className="px-4 py-3 font-medium text-foreground">{l.name}</td>
                      <td className="px-4 py-3 text-primary max-w-[260px] truncate">
                        <a href={l.target_url} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 hover:underline">
                          {l.target_url} <ExternalLink className="w-3 h-3 flex-shrink-0" />
                        </a>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        <span className="flex items-center gap-1.5">
                          <code className="text-xs bg-muted px-1.5 py-0.5 rounded">{l.key || l.id?.slice(0, 8)}</code>
                          <button type="button" onClick={() => { navigator.clipboard.writeText(l.key || l.id?.slice(0, 8)); toast.success("Copied"); }} className="text-muted-foreground hover:text-primary">
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-muted-foreground">
                        {new Date(l.created_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button type="button" onClick={() => remove(l.id)} className="p-1.5 text-muted-foreground hover:text-red-600 rounded-lg" title="Delete">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {/* Footer */}
              <div className="flex items-center justify-end gap-3 px-4 py-3 border-t border-border text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <span>Rows per page:</span>
                  <select className="border border-border rounded px-1.5 py-0.5 bg-white">
                    <option>{PAGE_SIZE}</option>
                  </select>
                </div>
                <span>{filtered.length === 0 ? "0 - 0 of 0" : `${(page - 1) * PAGE_SIZE + 1} - ${Math.min(page * PAGE_SIZE, filtered.length)} of ${filtered.length}`}</span>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Prev</button>
                  <span className="px-2 py-1 border border-primary/40 bg-primary/10 text-primary rounded font-bold">{page}</span>
                  <button type="button" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="px-2 py-1 border border-border rounded disabled:opacity-40 hover:bg-muted">Next</button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="border border-border rounded-xl bg-white p-10 text-center">
            <p className="text-sm text-muted-foreground">Click analytics will appear here once links start receiving traffic.</p>
          </div>
        )}
      </div>

      {/* Add Link Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[2px]">
          <div className="bg-white rounded-2xl w-[440px] shadow-2xl border border-border">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
              <h3 className="text-sm font-bold text-foreground">Add Trigger Link</h3>
              <button type="button" onClick={() => setShowModal(false)}><X className="w-4 h-4 text-muted-foreground" /></button>
            </div>
            <div className="px-5 py-4 space-y-3">
              <div>
                <label className="text-xs font-semibold mb-1 block">Name</label>
                <input value={form.name} onChange={e => setForm(p => ({ ...p, name: e.target.value }))} placeholder="e.g. Book a call" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary" />
              </div>
              <div>
                <label className="text-xs font-semibold mb-1 block">Target URL</label>
                <input value={form.target_url} onChange={e => setForm(p => ({ ...p, target_url: e.target.value }))} placeholder="https://example.com/offer" className="w-full border border-input rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary" />
              </div>
            </div>
            <div className="px-5 py-3 border-t border-border flex items-center justify-end gap-2">
              <button type="button" onClick={() => setShowModal(false)} className="px-3.5 py-1.5 text-sm font-medium border border-border rounded-lg hover:bg-muted">Cancel</button>
              <button type="button" onClick={add} className="px-4 py-1.5 bg-primary text-white text-sm font-semibold rounded-lg hover:bg-primary/90">Add Link</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}