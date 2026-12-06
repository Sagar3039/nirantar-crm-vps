/**
 * "Audit logs" from the contact page footer (HighLevel: Created by / Created on / Audit logs): who created, changed,
 * deleted or restored this contact, newest first, with the fields each change touched, from
 * GET /accounts/:a/contacts/:id/audit-logs on the VPS. Sub-account admins
 * only (as Settings > Audit Logs); others see a plain note.
 */
import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pgContactAuditLogs } from "@/lib/contactsApi";
import { useTranslation } from "@/i18n/react";
import { formatDateTime } from "@/i18n/format";
import { useDialogKeys } from "@/hooks/useDialogKeys";

const show = (v) => {
  if (v === null || v === undefined || v === "") return "—";
  if (Array.isArray(v)) return v.length ? v.join(", ") : "—";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

const when = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? formatDateTime(d, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "";
};

export default function ContactAuditLogDialog({ accountId, contactId, contactName: nameProp, onClose }) {
  const { t } = useTranslation("contacts");
  const dialogRef = useDialogKeys(onClose);
  const contactName = nameProp ?? t("detail.audit.default_name");
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = async (after = null) => {
    setLoading(true);
    try {
      const r = await pgContactAuditLogs(accountId, contactId, { cursor: after });
      setItems((prev) => (after ? [...prev, ...(r.items || [])] : r.items || []));
      setCursor(r.nextCursor || null);
      setError(null);
    } catch (err) {
      setError(err?.status === 403 || String(err?.code || "").includes("permission-denied") ? t("detail.audit.admins_only") : err?.message || t("detail.audit.load_failed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(null); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [accountId, contactId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        role="dialog" ref={dialogRef}
        aria-modal="true"
        aria-label={t("detail.audit.dialog_label", { name: contactName })}
        className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-line-2 bg-surface-1 shadow-[0_24px_64px_var(--shade-45)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <h2 className="text-[14px] font-semibold text-ink">{t("detail.audit.title", { name: contactName })}</h2>
          <button type="button" aria-label={t("detail.audit.close")} onClick={onClose} className="grid h-7 w-7 place-items-center rounded-lg text-ink-3 hover:bg-surface-3 hover:text-ink">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {error ? (
            <p className="py-6 text-center text-[13px] text-ink-3">{error}</p>
          ) : !loading && items.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-ink-3">{t("detail.audit.empty")}</p>
          ) : (
            <ol className="space-y-3" aria-label={t("detail.audit.entries")}>
              {items.map((e) => (
                <li key={e.id} className="rounded-xl border border-line bg-surface-2 p-3" data-testid="audit-entry">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[13px] font-medium text-ink">{e.action_label || e.action}</span>
                    <time className="shrink-0 text-[11.5px] text-ink-4">{when(e.created_at)}</time>
                  </div>
                  <p className="mt-0.5 text-[12px] text-ink-3">
                    {e.summary
                      ? t("detail.audit.by_summary", { name: e.actor?.name || e.actor?.email || t("detail.audit.system"), summary: e.summary })
                      : t("detail.audit.by", { name: e.actor?.name || e.actor?.email || t("detail.audit.system") })}
                  </p>
                  {Array.isArray(e.changes) && e.changes.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[12px] text-ink-2">
                      {e.changes.slice(0, 20).map((c, i) => (
                        <li key={`${c.field || i}`}>
                          <span className="text-ink-3">{c.label || c.field}:</span> {show(c.before)} → {show(c.after)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          )}
          {loading && <p className="py-3 text-center text-[12.5px] text-ink-3" role="status">{t("common:status.loading")}</p>}
        </div>
        {cursor && !loading && !error && (
          <div className="border-t border-line px-5 py-2.5 text-right">
            <Button variant="outline" size="sm" onClick={() => load(cursor)}>{t("common:actions.load_more")}</Button>
          </div>
        )}
      </div>
    </div>
  );
}
