import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Globe, Plus, ExternalLink, Trash2, Edit2 } from "lucide-react";
import { toast } from "sonner";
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

export default function AccountSites() {
  const { accountId } = useParams();
  const [sites, setSites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState({ name: "", url: "" });

  useEffect(() => {
    fetchSites();
  }, [accountId]);

  const fetchSites = async () => {
    try {
      const res = await _getDocs("Site", { sub_account_id: accountId });
      setSites(res || []);
    } catch (err) {
      toast.error("Failed to fetch sites");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.name || !form.url) {
      toast.error("Name and URL are required");
      return;
    }

    const payload = { ...form, sub_account_id: accountId };
    try {
      if (editingId) {
        await _updateDoc("Site", editingId, payload);
        toast.success("Site updated");
      } else {
        await _addDoc("Site", payload);
        toast.success("Site added");
      }
      setShowForm(false);
      setForm({ name: "", url: "" });
      setEditingId(null);
      fetchSites();
    } catch (err) {
      toast.error("Failed to save site");
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Are you sure you want to delete this site?")) return;
    try {
      await _deleteDoc("Site", id);
      toast.success("Site deleted");
      fetchSites();
    } catch (err) {
      toast.error("Failed to delete site");
    }
  };

  const openEdit = (site) => {
    setForm({ name: site.name, url: site.url });
    setEditingId(site.id);
    setShowForm(true);
  };

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Sites</h1>
        <button
          onClick={() => {
            setForm({ name: "", url: "" });
            setEditingId(null);
            setShowForm(true);
          }}
          className="flex items-center gap-2 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-4 h-4" /> New Site
        </button>
      </div>

      {showForm && (
        <div className="bg-card border border-border rounded-xl p-6">
          <h2 className="text-lg font-semibold mb-4">{editingId ? "Edit Site" : "Add New Site"}</h2>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Site Name</label>
              <input
                type="text"
                value={form.name}
                onChange={e => setForm({...form, name: e.target.value})}
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                placeholder="e.g. Main Funnel"
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">External URL</label>
              <input
                type="url"
                value={form.url}
                onChange={e => setForm({...form, url: e.target.value})}
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm outline-none focus:border-primary"
                placeholder="https://example.com"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 bg-muted text-foreground rounded-lg text-sm font-medium hover:bg-muted/80"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 bg-primary text-white rounded-lg text-sm font-medium hover:bg-primary/90"
              >
                Save
              </button>
            </div>
          </form>
        </div>
      )}

      {loading ? (
        <div className="py-12 text-center text-muted-foreground">Loading sites...</div>
      ) : sites.length === 0 ? (
        <div className="bg-card border border-border rounded-xl p-6">
          <div className="text-center py-16 text-muted-foreground">
            <Globe className="w-12 h-12 mx-auto opacity-20 mb-3" />
            <p className="text-sm font-medium">No sites yet</p>
            <p className="text-xs mt-1">Add your external site and funnel URLs</p>
            <button
              onClick={() => setShowForm(true)}
              className="mt-4 px-4 py-2 bg-primary text-white rounded-xl text-sm font-medium hover:bg-primary/90 transition-colors"
            >
              Add Your First Site
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {sites.map((site) => (
            <div key={site.id} className="bg-card border border-border rounded-xl p-4 flex flex-col hover:shadow-sm transition-shadow">
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-primary/10 rounded-lg flex items-center justify-center">
                    <Globe className="w-5 h-5 text-primary" />
                  </div>
                  <div>
                    <p className="text-sm font-medium">{site.name}</p>
                    <a href={site.url} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground hover:text-primary flex items-center gap-1 mt-0.5">
                      {site.url.replace(/^https?:\/\//, '')} <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button onClick={() => openEdit(site)} className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-muted rounded-md transition-colors">
                    <Edit2 className="w-4 h-4" />
                  </button>
                  <button onClick={() => handleDelete(site.id)} className="p-1.5 text-red-500/70 hover:text-red-500 hover:bg-red-50 rounded-md transition-colors">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}