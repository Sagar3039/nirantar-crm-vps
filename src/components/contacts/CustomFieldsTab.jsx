import { useState, useEffect } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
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
const _listDocs = async (coll, sortField, limitNum) => {
  let results = await listScoped(coll);
  if (sortField) {
    const desc = sortField.startsWith('-');
    const field = desc ? sortField.slice(1) : sortField;
    results.sort((a, b) => {
      const aVal = a[field] || '';
      const bVal = b[field] || '';
      return desc ? (bVal > aVal ? 1 : -1) : (aVal > bVal ? 1 : -1);
    });
  }
  if (limitNum) {
    results = results.slice(0, limitNum);
  }
  return results;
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

export default function CustomFieldsTab() {
  const [fields, setFields] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState("text");

  const load = async () => {
    setLoading(true);
    try {
      const data = await _listDocs("CustomField", "-created_at", 500);
      setFields(data || []);
    } catch (err) {
      toast.error("Failed to load custom fields");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    if (!name.trim()) return toast.error("Name is required");
    try {
      await _addDoc("CustomField", { name, type, created_at: new Date().toISOString() });
      toast.success("Field created");
      setShowAdd(false);
      load();
    } catch (err) {
      toast.error("Failed to create field");
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Are you sure?")) return;
    try {
      await _deleteDoc("CustomField", id);
      toast.success("Field deleted");
      load();
    } catch (err) {
      toast.error("Failed to delete field");
    }
  };

  return (
    <div className="flex flex-col bg-white min-h-[500px]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <h2 className="text-xl font-bold text-slate-800">Custom Fields</h2>
        <Button onClick={() => { setName(""); setType("text"); setShowAdd(true); }} className="h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium rounded-md">
          <Plus className="w-4 h-4 mr-1.5" /> Add Field
        </Button>
      </div>

      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" /></div>
        ) : fields.length === 0 ? (
          <div className="text-center py-20 text-slate-500">No custom fields found.</div>
        ) : (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="px-6 py-3">Field Name</th>
                  <th className="px-6 py-3">Field Type</th>
                  <th className="px-6 py-3">Created</th>
                  <th className="px-6 py-3 w-16"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {fields.map(f => (
                  <tr key={f.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-3 font-medium text-slate-800">{f.name}</td>
                    <td className="px-6 py-3 text-slate-600 capitalize">{f.type}</td>
                    <td className="px-6 py-3 text-slate-500">{new Date(f.created_at).toLocaleDateString()}</td>
                    <td className="px-6 py-3 text-right">
                      <Button variant="ghost" size="icon" onClick={() => handleDelete(f.id)} className="h-8 w-8 text-red-500 hover:text-red-600 hover:bg-red-50">
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={showAdd} onOpenChange={setShowAdd}>
        <DialogContent className="max-w-md rounded-xl bg-white border-slate-100 shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-bold text-slate-800">Add Custom Field</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label className="text-sm font-semibold text-slate-700">Field Name</Label>
              <Input value={name} onChange={e => setName(e.target.value)} className="mt-1.5 border-slate-300" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-slate-700">Field Type</Label>
              <Select value={type} onValueChange={setType}>
                <SelectTrigger className="mt-1.5 border-slate-300">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="text">Text</SelectItem>
                  <SelectItem value="number">Number</SelectItem>
                  <SelectItem value="date">Date</SelectItem>
                  <SelectItem value="dropdown">Dropdown</SelectItem>
                  <SelectItem value="checkbox">Checkbox</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>Cancel</Button>
            <Button onClick={handleSave} className="bg-[#188bf6] text-white hover:bg-blue-600">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
