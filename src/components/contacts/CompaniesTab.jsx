import { useState, useEffect, useRef } from "react";
import { Plus, Trash2, Building2, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/AuthContext";
import {
  parseCompaniesCsv,
  exportCompaniesToCsv,
  downloadCsvFile
} from "@/utils/csvHelper";
import { _listDocs } from "@/lib/firestoreCrud";
import { createCompany, deleteCompany } from "@/lib/contactsWrite";
import { listScoped } from "@/lib/tenantScope";
import { confirmAction } from "@/components/app/confirm";
import { importCompaniesOnServer } from "@/lib/companyImport";
import { useTranslation } from "@/i18n/react";

export default function CompaniesTab() {
  const { t } = useTranslation("contacts");
  const { user } = useAuth();
  const [companies, setCompanies] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [name, setName] = useState("");
  const [website, setWebsite] = useState("");
  const [industry, setIndustry] = useState("");
  const [subAccounts, setSubAccounts] = useState([]);
  const [targetAccountId, setTargetAccountId] = useState("");
  const fileInputRef = useRef(null);

  useEffect(() => {
    listScoped("SubAccount")
      .then((list) => {
        const sorted = (list || []).sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
        setSubAccounts(sorted);
        if (sorted.length > 0 && !targetAccountId) setTargetAccountId(sorted[0].id);
      })
      .catch(() => setSubAccounts([]));
  }, []);

  const load = async () => {
    setLoading(true);
    try {
      const data = await _listDocs("Company", "-created_at", 500);
      setCompanies(data || []);
    } catch (err) {
      toast.error(t("companies.tab.load_failed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const handleSave = async () => {
    if (!name.trim()) return toast.error(t("companies.tab.name_required"));
    const sub_account_id = targetAccountId || subAccounts[0]?.id || null;
    const targetSub = subAccounts.find((s) => s.id === sub_account_id);
    const agency_id = targetSub?.agency_id || user?.agency_id || null;
    try {
      await createCompany(sub_account_id, {
        name,
        website,
        industry,
        sub_account_id,
        agency_id,
        created_at: new Date().toISOString()
      });
      toast.success(t("companies.tab.created"));
      setShowAdd(false);
      load();
    } catch (err) {
      toast.error(t("companies.tab.create_failed"));
    }
  };

  const handleDelete = async (id) => {
    if (!(await confirmAction({ title: t("companies.delete.title"), description: t("companies.delete.description"), confirmText: t("companies.delete.confirm") }))) return;
    try {
      await deleteCompany(companies.find((c) => c.id === id)?.sub_account_id, id);
      toast.success(t("companies.delete.done"));
      load();
    } catch (err) {
      toast.error(t("companies.delete.failed"));
    }
  };

  const handleImportCsv = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async (event) => {
      const text = event.target?.result;
      if (!text) return toast.error(t("companies.import.empty_file"));

      const parsed = parseCompaniesCsv(text);
      if (parsed.length === 0) return toast.error(t("companies.import.no_records"));

      toast.loading(t("companies.import.importing", { count: parsed.length }), { id: "import-tab" });
      try {
        const sub_account_id = targetAccountId || subAccounts[0]?.id || null;
        if (!sub_account_id) throw new Error(t("companies.import.pick_sub_account"));
        // Runs on the server (src/lib/companyImport.js): leaving the page doesn't stop it.
        const res = await importCompaniesOnServer({
          accountId: sub_account_id,
          companies: parsed,
          existing: companies.filter((c) => c.sub_account_id === sub_account_id),
          strategy: "skip",
          fileName: file.name,
          onStarted: () => toast.loading(t("companies.import.on_server", { count: parsed.length }), { id: "import-tab" }),
          onProgress: (done, total) => toast.loading(t("companies.import.progress", { done, total }), { id: "import-tab" })
        });
        if (res.running) return;
        await load();
        toast.success(res.errors
          ? t("companies.import.done_failed", { imported: res.imported, skipped: res.skippedDuplicates, failed: res.errors })
          : t("companies.import.done", { imported: res.imported, skipped: res.skippedDuplicates }), { id: "import-tab" });
      } catch (err) {
        toast.error(t("companies.import.failed"), { id: "import-tab" });
      }
    };
    reader.readAsText(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleExport = () => {
    if (companies.length === 0) return toast.error(t("companies.export.none"));
    const csvContent = exportCompaniesToCsv(companies);
    downloadCsvFile(csvContent, "companies.csv");
    toast.success(t("companies.export.done", { count: companies.length }));
  };

  return (
    <div className="flex flex-col bg-surface-1 min-h-[500px]">
      <div className="flex items-center justify-between px-6 py-4 border-b border-line">
        <h2 className="text-xl font-semibold text-ink">{t("companies.title")}</h2>
        <div className="flex items-center gap-2">
          <input type="file" accept=".csv" ref={fileInputRef} onChange={handleImportCsv} className="hidden" />
          <Button variant="outline" size="sm" onClick={() => fileInputRef.current?.click()} className="h-9 px-3 text-ink-2 border-line-2 hover:bg-surface-2 font-medium rounded-md shadow-sm">
            <Download aria-hidden="true" className="w-4 h-4 mr-1.5" /> {t("common:actions.import")}
          </Button>
          <Button variant="outline" size="sm" onClick={handleExport} className="h-9 px-3 text-ink-2 border-line-2 hover:bg-surface-2 font-medium rounded-md shadow-sm">
            <Download aria-hidden="true" className="w-4 h-4 mr-1.5 rotate-180" /> {t("common:actions.export")}
          </Button>
          <Button onClick={() => { setName(""); setWebsite(""); setIndustry(""); setShowAdd(true); }} className="h-9 px-4 bg-primary hover:bg-[#3b76f6] text-white font-medium rounded-md shadow-sm">
            <Plus aria-hidden="true" className="w-4 h-4 mr-1.5" /> {t("companies.actions.add")}
          </Button>
        </div>
      </div>

      <div className="p-6">
        {loading ? (
          <div className="flex justify-center py-10"><div className="w-6 h-6 border-2 border-primary/30 border-t-[#2563eb] rounded-full animate-spin" /></div>
        ) : companies.length === 0 ? (
          <div className="text-center py-20 text-ink-3">{t("companies.tab.empty")}</div>
        ) : (
          <div className="border border-line rounded-lg overflow-hidden">
            <table className="w-full text-sm text-left">
              <thead className="bg-surface-2 border-b border-line text-ink-2 font-semibold">
                <tr>
                  <th className="px-6 py-3">{t("companies.fields.company_name")}</th>
                  <th className="px-6 py-3">{t("companies.fields.website")}</th>
                  <th className="px-6 py-3">{t("companies.fields.industry")}</th>
                  <th className="px-6 py-3 w-16"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {companies.map(c => (
                  <tr key={c.id} className="hover:bg-surface-2 transition-colors">
                    <td className="px-6 py-3">
                      <div className="flex items-center gap-2 font-medium text-ink">
                        <div className="w-8 h-8 rounded-md bg-surface-3 border border-line flex items-center justify-center shrink-0">
                           <Building2 aria-hidden="true" className="w-4 h-4 text-ink-3" />
                        </div>
                        {c.name}
                      </div>
                    </td>
                    <td className="px-6 py-3 text-ink-2">{c.website || "—"}</td>
                    <td className="px-6 py-3 text-ink-2">{c.industry || "—"}</td>
                    <td className="px-6 py-3 text-right">
                      <Button aria-label={t("companies.delete.aria")} variant="ghost" size="icon" onClick={() => handleDelete(c.id)} className="h-8 w-8 text-red-500 hover:text-red-400 hover:bg-red-500/10">
                        <Trash2 aria-hidden="true" className="w-4 h-4" />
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
        <DialogContent className="max-w-md rounded-xl bg-surface-1 border-line shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-ink">{t("companies.actions.add")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-4">
            {subAccounts.length > 1 && (
              <div>
                <Label className="text-sm font-semibold text-ink-2">{t("companies.fields.sub_account")}</Label>
                <select
                  value={targetAccountId}
                  onChange={(e) => setTargetAccountId(e.target.value)}
                  className="mt-1.5 w-full h-9 rounded-md border border-line-2 bg-surface-1 px-3 text-sm text-ink"
                >
                  {subAccounts.map((sa) => (
                    <option key={sa.id} value={sa.id}>{sa.name || sa.id}</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <Label className="text-sm font-semibold text-ink-2">{t("companies.fields.company_name")}</Label>
              <Input value={name} onChange={e => setName(e.target.value)} className="mt-1.5 border-line-2" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-ink-2">{t("companies.fields.website")}</Label>
              <Input value={website} onChange={e => setWebsite(e.target.value)} placeholder={t("companies.tab.website_placeholder")} className="mt-1.5 border-line-2" />
            </div>
            <div>
              <Label className="text-sm font-semibold text-ink-2">{t("companies.fields.industry")}</Label>
              <Input value={industry} onChange={e => setIndustry(e.target.value)} className="mt-1.5 border-line-2" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowAdd(false)}>{t("common:actions.cancel")}</Button>
            <Button onClick={handleSave} className="bg-primary text-white hover:bg-[#3b76f6]">{t("common:actions.save")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
