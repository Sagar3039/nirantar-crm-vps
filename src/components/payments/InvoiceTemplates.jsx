/**
 * Saved invoice / estimate templates (account records, collection InvoiceTemplate: server/src/records/routes.js):
 * use one in the form, or delete it.
 */
import { useEffect, useState } from "react";
import { LayoutTemplate, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { EmptyState, FormDialog } from "@/components/app/kit";
import { SkeletonList } from "@/components/ui/skeleton";
import { confirmAction } from "@/components/app/confirm";
import { IconBtn, money } from "@/components/payments/shared";
import { vpsDelete, vpsList } from "@/lib/vpsRecords";
import { useTranslation } from "@/i18n/react";

export const TEMPLATES = "InvoiceTemplate";
const totalOf = (tpl) => (tpl.items || []).reduce((s, i) => s + (i.qty || 0) * (i.unit_cents || 0), 0);

export default function InvoiceTemplates({ accountId, kind, onUse, onClose }) {
  const { t } = useTranslation("payments");
  const [list, setList] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let off = false;
    vpsList(accountId, TEMPLATES)
      .then((rows) => { if (!off) setList(rows.filter((r) => r.kind === kind).sort((a, b) => a.name.localeCompare(b.name))); })
      .catch((err) => { if (!off) setError(err?.message || t("editor.templates.failed")); });
    return () => { off = true; };
  }, [accountId, kind, t]);

  const remove = async (tpl) => {
    if (!(await confirmAction({ title: t("shared.delete_named", { name: tpl.name }), description: t("editor.templates.delete_body"), confirmText: t("editor.templates.delete"), tone: "danger" }))) return;
    try { await vpsDelete(accountId, TEMPLATES, tpl.id); setList((l) => l.filter((x) => x.id !== tpl.id)); } catch (err) { toast.error(err?.message || t("editor.templates.failed")); }
  };

  return (
    <FormDialog open onOpenChange={(v) => !v && onClose()} size="sm" title={t("editor.templates.title")} description={t("editor.templates.desc")}>
      {error ? <p role="alert" className="text-[13px] text-red-300">{error}</p>
        : !list ? <SkeletonList rows={3} dense avatar={false} label={t("editor.templates.loading")} className="-mx-3" />
          : list.length === 0 ? <EmptyState compact icon={LayoutTemplate} title={t("editor.templates.none")} body={t("editor.templates.none_body")} />
            : (
              <ul className="divide-y divide-line">
                {list.map((tpl) => (
                  <li key={tpl.id} className="flex items-center gap-2 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[13.5px] font-medium text-ink">{tpl.name}</p>
                      <p className="text-[12px] text-ink-3">{t("editor.templates.summary", { count: tpl.items.length, amount: money(totalOf(tpl), tpl.currency) })}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline" aria-label={t("editor.templates.use_named", { name: tpl.name })} onClick={() => onUse(tpl)}>{t("editor.templates.use")}</Button>
                    <IconBtn type="button" label={t("shared.delete_label", { name: tpl.name })} className="hover:text-red-300" onClick={() => remove(tpl)}><Trash2 aria-hidden="true" /></IconBtn>
                  </li>
                ))}
              </ul>
            )}
    </FormDialog>
  );
}
