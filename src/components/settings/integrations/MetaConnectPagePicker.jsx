import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, Instagram, Loader2 } from "lucide-react";
import { FormDialog } from "@/components/app/kit";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { callMeta } from "./MetaConnect";
import { useTranslation } from "@/i18n/react";

/**
 * After Facebook Login: pick which Facebook Pages (and their linked Instagram accounts) this sub-account uses.
 * The list comes from metaPendingPages (names only; the Page tokens stay on the server) and expires after 15 minutes.
 */
export default function MetaConnectPagePicker({ accountId, nonce, open, onClose, onConnected, onRetry }) {
  const { t } = useTranslation("settings");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [pages, setPages] = useState([]);
  const [igPermission, setIgPermission] = useState(true);
  const [selected, setSelected] = useState(() => new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || !nonce) return undefined;
    let alive = true;
    setLoading(true);
    setError(null);
    callMeta("metaPendingPages", { accountId, nonce })
      .then((res) => {
        if (!alive) return;
        const list = res?.pages || [];
        setPages(list);
        setIgPermission(res?.instagram_permission !== false);
        const selectable = list.filter((p) => !p.connected_elsewhere && p.can_message);
        const here = selectable.filter((p) => p.connected_here);
        setSelected(new Set((here.length ? here : selectable.length === 1 ? selectable : []).map((p) => p.id)));
      })
      .catch((err) => alive && setError(err?.message || t("metaConnect.picker.load_failed")))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [open, nonce, accountId]);

  const count = selected.size;
  const toggle = (id, on) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id); else next.delete(id);
      return next;
    });
  };
  const hasIg = useMemo(() => pages.some((p) => p.ig_account_id), [pages]);

  const submit = async () => {
    setSaving(true);
    try {
      const res = await callMeta("metaConnectPages", { accountId, nonce, pageIds: [...selected] });
      const ok = res?.connected || [];
      const failed = res?.failed || [];
      if (ok.length) {
        toast.success(ok.length === 1 && ok[0].page_name
          ? t("metaConnect.picker.connected_named", { name: ok[0].page_name })
          : t("metaConnect.picker.connected", { count: ok.length }));
      }
      for (const f of failed) toast.error(t("metaConnect.picker.page_failed", { name: f.page_name, error: f.error }));
      onConnected?.();
      if (!failed.length || ok.length) onClose?.();
    } catch (err) {
      toast.error(err?.message || t("metaConnect.picker.connect_failed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(v) => { if (!v && !saving) onClose?.(); }}
      title={t("metaConnect.picker.title")}
      description={t("metaConnect.picker.description")}
      onSubmit={submit}
      submitText={count ? t("metaConnect.picker.submit_count", { count }) : t("metaConnect.picker.submit")}
      submitting={saving}
      submitDisabled={loading || Boolean(error) || count === 0}
    >
      {loading ? (
        <p className="flex items-center gap-2 text-[13px] text-ink-3" role="status">
          <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> {t("metaConnect.picker.loading")}
        </p>
      ) : error ? (
        <div role="alert" className="space-y-3">
          <p className="text-[13px] text-red-300">{error}</p>
          {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}>{t("metaConnect.picker.retry")}</Button>}
        </div>
      ) : (
        <div className="space-y-3">
          {!igPermission && hasIg && (
            <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-200">
              <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {t("metaConnect.picker.no_ig_permission")}
            </p>
          )}
          <fieldset>
            <legend className="sr-only">{t("leadAds.manager.pages_heading")}</legend>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {pages.map((p) => {
                const disabled = p.connected_elsewhere || !p.can_message;
                const id = `meta-page-${p.id}`;
                return (
                  <li key={p.id} className={cn("flex items-start gap-3 px-3 py-2.5", disabled && "opacity-60")}>
                    <Checkbox
                      id={id}
                      className="mt-0.5"
                      checked={selected.has(p.id)}
                      disabled={disabled || saving}
                      onCheckedChange={(v) => toggle(p.id, v === true)}
                      aria-describedby={`${id}-desc`}
                    />
                    <label htmlFor={id} className={cn("min-w-0 flex-1", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
                      <span className="block truncate text-[13.5px] font-medium text-ink">{p.name}</span>
                      <span id={`${id}-desc`} className="mt-0.5 flex items-center gap-1 text-[12px] text-ink-3">
                        {p.ig_account_id ? (
                          <>
                            <Instagram aria-hidden="true" className="h-3.5 w-3.5" />
                            {/* i18n-ignore: brand and handle */}
                            <span className="truncate">Instagram @{p.ig_username || t("metaConnect.picker.linked_account")}</span>
                          </>
                        ) : (
                          <span>{t("metaConnect.row.no_instagram")}</span>
                        )}
                      </span>
                      {p.connected_elsewhere && <span className="mt-0.5 block text-[12px] text-amber-300">{t("metaConnect.picker.elsewhere")}</span>}
                      {!p.connected_elsewhere && !p.can_message && <span className="mt-0.5 block text-[12px] text-amber-300">{t("metaConnect.picker.no_permission")}</span>}
                      {p.connected_here && <span className="mt-0.5 block text-[12px] text-emerald-300">{t("metaConnect.picker.connected_here")}</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
          </fieldset>
          {!pages.some((p) => !p.connected_elsewhere && p.can_message) && (
            <p className="text-[12.5px] text-ink-3">{t("metaConnect.picker.none_selectable")}</p>
          )}
        </div>
      )}
    </FormDialog>
  );
}
