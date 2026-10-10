import { AlertTriangle, X, FileText, CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

const STATUS_LABELS = {
  lead: "Lead",
  prospect: "Prospect",
  customer: "Customer",
  churned: "Churned",
  unqualified: "Unqualified"
};

function fullName(c) {
  return `${c.first_name || ""} ${c.last_name || ""}`.trim() || "Unnamed";
}

export default function ImportConfirmModal({ open, contacts, fileName, onConfirm, onCancel, importing }) {
  if (!open) return null;

  const total = contacts.length;
  const preview = contacts.slice(0, 5);
  const withEmail = contacts.filter(c => c.email).length;
  const withPhone = contacts.filter(c => c.phone).length;
  const withCompany = contacts.filter(c => c.company).length;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-[2px] p-4">
      <div className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl border border-border flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-border bg-amber-50/60 rounded-t-2xl flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-amber-100 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5 text-amber-600" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-foreground">Confirm contact import</h2>
              <p className="text-[11px] text-muted-foreground">Review the preview below before adding these records.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={importing}
            className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-50"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">

          {/* Summary stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="border border-border rounded-xl p-3 bg-slate-50/60">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Total contacts</p>
              <p className="text-xl font-bold text-foreground mt-0.5">{total}</p>
            </div>
            <div className="border border-border rounded-xl p-3 bg-slate-50/60">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">With email</p>
              <p className="text-xl font-bold text-foreground mt-0.5">{withEmail}</p>
            </div>
            <div className="border border-border rounded-xl p-3 bg-slate-50/60">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">With phone</p>
              <p className="text-xl font-bold text-foreground mt-0.5">{withPhone}</p>
            </div>
            <div className="border border-border rounded-xl p-3 bg-slate-50/60">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">With company</p>
              <p className="text-xl font-bold text-foreground mt-0.5">{withCompany}</p>
            </div>
          </div>

          {fileName && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <FileText className="w-3.5 h-3.5" />
              <span className="font-medium text-foreground">{fileName}</span>
            </div>
          )}

          {/* Preview table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-bold text-foreground">Preview</p>
              <p className="text-[11px] text-muted-foreground">Showing {preview.length} of {total}</p>
            </div>
            <div className="border border-border rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-[11px] font-bold text-muted-foreground border-b border-border sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Name</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Email</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Phone</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Company</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 bg-white">
                    {preview.map((c, i) => (
                      <tr key={i} className="hover:bg-slate-50/60">
                        <td className="px-3 py-2 text-foreground font-medium whitespace-nowrap">{fullName(c)}</td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap truncate max-w-[180px]">{c.email || "—"}</td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">{c.phone || "—"}</td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap truncate max-w-[140px]">{c.company || "—"}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="text-[10px] px-2 py-0.5 rounded-full bg-muted text-muted-foreground font-medium capitalize">
                            {STATUS_LABELS[c.status] || c.status || "lead"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-border bg-white rounded-b-2xl flex-shrink-0">
          <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
            {total} record{total !== 1 ? "s" : ""} will be added to this account.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={importing}
              className="px-3.5 py-1.5 text-xs font-medium border border-border rounded-lg hover:bg-muted disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={importing}
              className={cn(
                "px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-blue-700 disabled:opacity-60 flex items-center gap-1.5"
              )}
            >
              {importing ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                  Importing...
                </>
              ) : (
                <>Confirm & Import {total}</>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}