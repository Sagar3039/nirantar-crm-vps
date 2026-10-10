import { useState, useEffect, useRef } from "react";
import { Plus, Trash2, Building2, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc } from "firebase/firestore";
import { listScoped } from "@/lib/tenantScope";
import { db } from "@/lib/firebase";
import {
  parseCompaniesCsv,
  exportCompaniesToCsv,
  batchImportCompanies,
  downloadCsvFile
} from "@/utils/csvHelper";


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

export default function CompaniesTab() {
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [industry, setIndustry] = useState("");
  const fileInputRef = useRef(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await _listDocs("Company", "-created_at", 500);
      setCompanies(data || []);
    } catch (err) {
      toast.error("Failed to load companies");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    if (!name.trim()) return toast.error("Name is required");
    try {
      await _addDoc("Company", { name, website, industry, created_at: new Date().toISOString() });
      toast.success("Company created");
      setShowAdd(false);
      load();
    } catch (err) {
      toast.error("Failed to create company");
    }
  };

  const handleDelete = async (id) => {
    if (!confirm("Are you sure?")) return;
    try {
      await _deleteDoc("Company", id);
      toast.success("Company deleted");
      load();
    } catch (err) {
      toast.error("Failed to delete company");
    }
  };

  const handleImportCsv = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result;
      if (!text) return toast.error("Empty file");

      const parsed = parseCompaniesCsv(text);
      if (parsed.length === 0) return toast.error("No valid company records found in CSV");

      toast.loading(`Importing ${parsed.length} companies...`, { id: "import-tab" });
      try {
        const { imported, skippedDuplicates, errors } = await batchImportCompanies(
          parsed,
          null,
          companies,
          null,
          "skip"
        );
        await load();
        toast.success(`Imported ${imported} companies (${skippedDuplicates} skipped as duplicates)`, { id: "import-tab" });
      } catch (err) {
        toast.error("Failed to import companies", { id: "import-tab" });
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleExport = () => {
    if (companies.length === 0) return toast.error("No companies to export");
    const csvContent = exportCompaniesToCsv(companies);
    downloadCsvFile(csvContent, "companies.csv");
    toast.success(`Exported ${companies.length} companies to CSV`);
  };

  return (
    <div className="flex flex-col bg-white min-h-[500px]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
        <h2 className="text-xl font-bold text-slate-800">Companies</h2>
        <div className="flex items-center gap-2">
          <input type="file" accept=".csv" ref={fileInputRef} onChange={handleImportCsv} className="hidden" />
          <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="h-9 px-3 text-slate-700 border-slate-300 hover:bg-slate-50 font-medium rounded-md shadow-sm">
            <Download className="w-4 h-4 mr-1.5" /> Import
          </Button>
          <Button variant="outline" size="sm" onClick={handleExport} className="h-9 px-3 text-slate-700 border-slate-300 hover:bg-slate-50 font-medium rounded-md shadow-sm">
            <Download className="w-4 h-4 mr-1.5 rotate-180" /> Export
          </Button>
          <Button onClick={() => { setName(""); setWebsite(""); setIndustry(""); setShowAdd(true); }} className="h-9 px-4 bg-[#188bf6] hover:bg-blue-600 text-white font-medium rounded-md shadow-sm">
            <Plus className="w-4 h-4 mr-1.5" /> Add Company
          </Button>
        </div>
      </div>

      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-[#188bf6]/30 border-t-[#188bf6] rounded-full animate-spin" /></div>
        ) : companies.length === 0 ? (
          <div className="text-center py-20 text-slate-500">No companies found.</div>
        ) : (
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                <tr>
                  <th className="px-6 py-3">Company Name</th>
                  <th className="px-6 py-3">Website</th>
                  <th className="px-6 py-3">Industry</th>
                  <th className="px-6 py-3 w-16"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {companies.map(c => (
                  <tr key={c.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-6 py-3">
                      <div className="flex items-center gap-2 font-medium text-slate-800">
                        <div className="w-8 h-8 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                           <Building2 className="w-4 h-4 text-slate-500" />
                        </div>
                        {c.name}
                      </div>
                    </td>
                    <td className="px-6 py-3 text-slate-600">{c.website || "—"}</td>
                    <td className="px-6 py-3 text-slate-600">{c.industry || "—"}</td>
                    <td className="px-6 py-3 text-right">
                      <Button variant="ghost" size="icon" onClick={() => handleDelete(c.id)} className="h-8 w-8 text-red-500 hover:text-red-600 hover:bg-red-50">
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
            <DialogTitle className="text-xl font-bold text-slate-800">Add Company</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label className="text-sm font-semibold text-slate-700">Company Name</Label>
              <Input value={name} onChange={e => setName(e.target.value)} className="mt-1.5 border-slate-300" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-slate-700">Website</Label>
              <Input value={website} onChange={e => setWebsite(e.target.value)} placeholder="e.g. example.com" className="mt-1.5 border-slate-300" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-slate-700">Industry</Label>
              <Input value={industry} onChange={e => setIndustry(e.target.value)} className="mt-1.5 border-slate-300" />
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
