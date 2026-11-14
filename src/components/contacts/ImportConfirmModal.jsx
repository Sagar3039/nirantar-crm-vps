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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface-1 rounded-xl w-full max-w-2xl shadow-2xl border border-line flex flex-col max-h-[90vh] animate-in zoom-in-95 duration-150">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-line bg-amber-500/6 rounded-t-2xl flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg border border-line bg-surface-2 text-ink-3 flex items-center justify-center">
              <AlertTriangle aria-hidden="true" className="w-5 h-5 text-amber-400" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink">Confirm contact import</h2>
              <p className="text-[11px] text-ink-3">Review the preview below before adding these records.</p>
            </div>
          </div>
          <button aria-label="Close"
            type="button"
            onClick={onCancel}
            disabled={importing}
            className="p-1 rounded-md text-ink-3 hover:text-ink hover:bg-surface-3 disabled:opacity-50"
          >
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">

          {/* Summary stats */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">Total contacts</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{total}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With email</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{withEmail}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With phone</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{withPhone}</p>
            </div>
            <div className="border border-line rounded-xl p-3 bg-surface-2/60">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-ink-3">With company</p>
              <p className="text-xl font-semibold text-ink mt-0.5 tabular-nums">{withCompany}</p>
            </div>
          </div>

          {fileName && (
            <div className="flex items-center gap-2 text-xs text-ink-3">
              <FileText aria-hidden="true" className="w-3.5 h-3.5" />
              <span className="font-medium text-ink">{fileName}</span>
            </div>
          )}

          {/* Preview table */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold text-ink">Preview</p>
              <p className="text-[11px] text-ink-3">Showing {preview.length} of {total}</p>
            </div>
            <div className="border border-line rounded-xl overflow-hidden">
              <div className="overflow-x-auto max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="bg-surface-2 text-[11px] font-semibold text-ink-3 border-b border-line sticky top-0">
                    <tr>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Name</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Email</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Phone</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Company</th>
                      <th className="text-left px-3 py-2 whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60 bg-surface-1">
                    {preview.map((c, i) => (
                      <tr key={i} className="hover:bg-surface-2/60">
                        <td className="px-3 py-2 text-ink font-medium whitespace-nowrap">{fullName(c)}</td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap truncate max-w-[180px]">{c.email || "—"}</td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap">{c.phone || "—"}</td>
                        <td className="px-3 py-2 text-ink-3 whitespace-nowrap truncate max-w-[140px]">{c.company || "—"}</td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-3 text-ink-3 font-medium capitalize">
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
        <div className="flex items-center justify-between px-5 py-3.5 border-t border-line bg-surface-1 rounded-b-2xl flex-shrink-0">
          <p className="text-[11px] text-ink-3 flex items-center gap-1.5">
            <CheckCircle2 aria-hidden="true" className="w-3.5 h-3.5 text-emerald-500" />
            {total} record{total !== 1 ? "s" : ""} will be added to this account.
          </p>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={importing}
              className="px-3.5 py-1.5 text-xs font-medium border border-line rounded-lg hover:bg-surface-3 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={importing}
              className={cn(
                "px-4 py-1.5 bg-blue-600 text-white rounded-lg text-xs font-semibold hover:bg-[#3b76f6] disabled:opacity-60 flex items-center gap-1.5"
              )}
            >
              {importing ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-line/40 border-t-line rounded-full animate-spin" />
                  Importing…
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