import { useState } from "react";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { functions } from "@/lib/firebase";
import { httpsCallable } from "@/lib/callable";

/**
 * "Export everything": pages through exportAccountData for every collection and saves one JSON file.
 * Sub-account admins only (the server checks); secrets are never included.
 */
export default function ExportDataSection({ accountId }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const run = async () => {
    setBusy(true);
    try {
      const call = httpsCallable(functions, "exportAccountData");
      const { data: start } = await call({ accountId });
      const out = { exported_at: new Date().toISOString(), account_id: accountId, data: {} };
      let total = 0;
      for (const coll of start.collections) {
        const rows = [];
        let cursor = null;
        for (;;) {
          setStatus(`Exporting ${coll}… (${total + rows.length} records)`);
          const { data } = await call({ accountId, collection: coll, cursor });
          rows.push(...data.docs);
          if (data.done || !data.cursor) break;
          cursor = data.cursor;
        }
        if (rows.length) out.data[coll] = rows;
        total += rows.length;
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(out, null, 2)], { type: "application/json" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `account-export-${accountId}-${out.exported_at.slice(0, 10)}.json` });
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
      setStatus(`Exported ${total} records.`);
      toast.success("Your export is downloading");
    } catch (e) {
      setStatus("");
      toast.error(e.message || "Export failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel mt-6 flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center">
      <div className="text-[13px] text-ink-2">
        <p className="text-[15px] font-semibold text-ink">Export all data</p>
        <p className="mt-1 text-[12.5px] text-ink-3">
          Download every contact, company, deal, pipeline, task, appointment, conversation, form submission and more as one JSON file. Your data is always yours to take.
        </p>
        {status && <p className="mt-1 text-[12.5px] text-ink-3" aria-live="polite">{status}</p>}
      </div>
      <Button className="shrink-0" disabled={busy} onClick={run}><Download aria-hidden="true" className="h-4 w-4" />{busy ? "Exporting…" : "Export Everything"}</Button>
    </div>
  );
}
