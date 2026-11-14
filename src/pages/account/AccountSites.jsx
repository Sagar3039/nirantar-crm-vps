import { useState, useEffect } from "react";
import { useParams } from "react-router-dom";
import { Globe, Plus, ExternalLink, Trash2, Edit2 } from "lucide-react";
import { toast } from "sonner";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Page, PageHeader, Section, EmptyState } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";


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
    if (!(await confirmAction({ title: "Delete this site?", description: "The site is permanently deleted.", confirmText: "Delete Site" }))) return;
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

  const openAdd = () => {
    setForm({ name: "", url: "" });
    setEditingId(null);
    setShowForm(true);
  };

  return (
    <Page>
      <PageHeader
        title="Sites"
        description="Keep links to this account's websites and funnels in one place."
        actions={
          <Button size="sm" onClick={openAdd}>
            <Plus aria-hidden="true" />
            Add Site
          </Button>
        }
      />

      <Section flush title="All Sites" description={loading ? "Loading…" : `${sites.length} site${sites.length === 1 ? "" : "s"}`}>
        {loading ? (
          <ul className="divide-y divide-line border-t border-line">
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex items-center gap-3 px-5 py-3.5">
                <div className="h-4 w-4 animate-pulse rounded bg-surface-3" />
                <div className="h-3 w-56 animate-pulse rounded bg-surface-3" />
              </li>
            ))}
          </ul>
        ) : sites.length === 0 ? (
          <EmptyState
            className="border-t border-line"
            icon={Globe}
            title="No sites yet"
            body="Add the URL of a website or funnel so your team can find it from here."
            action={
              <Button variant="outline" size="sm" onClick={openAdd}>
                <Plus aria-hidden="true" />
                Add Site
              </Button>
            }
          />
        ) : (
          <div className="border-t border-line">
            <div className="hidden grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_80px] gap-4 border-b border-line px-5 py-2 text-[12px] font-medium text-ink-3 sm:grid">
              <span>Name</span>
              <span>URL</span>
              <span className="sr-only">Actions</span>
            </div>
            <ul className="divide-y divide-line">
              {sites.map((site) => (
                <li
                  key={site.id}
                  className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-0.5 px-5 py-3 transition-colors hover:bg-surface-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_80px]"
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Globe aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-4" />
                    <span className="truncate text-[13.5px] font-medium text-ink">{site.name}</span>
                  </span>
                  <a
                    href={site.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="col-start-1 row-start-2 inline-flex min-w-0 items-center gap-1.5 pl-[26px] text-[13px] text-ink-3 transition-colors hover:text-ink sm:col-start-2 sm:row-start-1 sm:pl-0"
                  >
                    <span className="truncate">{site.url.replace(/^https?:\/\//, "")}</span>
                    <ExternalLink aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  </a>
                  <span className="row-span-2 flex justify-end gap-1 sm:row-span-1">
                    <Button variant="ghost" size="icon" className="h-8 w-8" aria-label={`Edit ${site.name}`} onClick={() => openEdit(site)}>
                      <Edit2 aria-hidden="true" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-8 w-8 hover:text-red-300" aria-label={`Delete ${site.name}`} onClick={() => handleDelete(site.id)}>
                      <Trash2 aria-hidden="true" />
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Section>

      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingId ? "Edit Site" : "Add Site"}</DialogTitle>
            <DialogDescription>Give the site a name and paste its full URL.</DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="site-name" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">Name</label>
              <Input id="site-name" type="text" autoComplete="off" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Main funnel" />
            </div>
            <div>
              <label htmlFor="site-url" className="mb-1.5 block text-[12.5px] font-medium text-ink-2">URL</label>
              <Input id="site-url" type="url" autoComplete="off" spellCheck={false} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com" />
            </div>
            <DialogFooter className="gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setShowForm(false)}>Cancel</Button>
              <Button type="submit">{editingId ? "Save Site" : "Add Site"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
