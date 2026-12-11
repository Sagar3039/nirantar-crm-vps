/**
 * Phone System > Call tracking (server/src/phone/callTracking.js): a name, source and campaign per number, and number
 * pools (a website shows each visitor one number of the pool, so a call is matched to the visit).
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Pencil, Plus, Trash2 } from "lucide-react";
import { FormDialog, Section, StatusPill, fieldClass } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonList } from "@/components/ui/skeleton";
import { deleteNumberPool, getTracking, saveNumberPool, saveTrackingNumber } from "@/components/reports/reportsApi";
import { useTranslation } from "@/i18n/react";

const labelClass = "block text-[12.5px] font-medium text-ink-2";

/** "a.com, b.com" or one per line -> ["a.com", "b.com"]. */
const splitSites = (s) => s.split(/[\s,]+/).filter(Boolean);

function NumberDialog({ accountId, number, onClose, onSaved }) {
  const { t } = useTranslation("settings");
  const [f, setF] = useState({ name: number.name, source: number.source, campaign: number.campaign });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { const { value } = e.target; setF((p) => ({ ...p, [k]: value })); };
  const save = async () => {
    setBusy(true);
    try { onSaved(await saveTrackingNumber(accountId, { phone_number: number.phone_number, ...f })); } catch (e) { toast.error(e.message || t("phone.tracking.save_failed")); setBusy(false); }
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={t("phone.tracking.number_title", { number: number.phone_number })} description={t("phone.tracking.number_body")} onSubmit={save} submitting={busy} size="sm">
      <div className="space-y-3">
        <label className={labelClass}>{t("phone.tracking.name")}<input className={`${fieldClass} mt-1 w-full`} maxLength={80} value={f.name} onChange={set("name")} /></label>
        <label className={labelClass}>{t("phone.tracking.source")}<input className={`${fieldClass} mt-1 w-full`} maxLength={80} value={f.source} onChange={set("source")} placeholder={t("phone.tracking.source_example")} /></label>
        <label className={labelClass}>{t("phone.tracking.campaign")}<input className={`${fieldClass} mt-1 w-full`} maxLength={120} value={f.campaign} onChange={set("campaign")} /></label>
      </div>
    </FormDialog>
  );
}

function PoolDialog({ accountId, pool, data, onClose, onSaved }) {
  const { t } = useTranslation("settings");
  const [f, setF] = useState({ name: pool?.name || "", swap_number: pool?.swap_number || "", domains: (pool?.domains || []).join(", "), numbers: pool?.numbers || [], active: pool?.active !== false });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { const value = e.target.type === "checkbox" ? e.target.checked : e.target.value; setF((p) => ({ ...p, [k]: value })); };
  // A number belongs to one pool at most.
  const free = data.numbers.filter((n) => !n.pool_id || n.pool_id === pool?.id);
  const pick = (n) => (e) => { const on = e.target.checked; setF((p) => ({ ...p, numbers: on ? [...p.numbers, n] : p.numbers.filter((x) => x !== n) })); };
  const save = async () => {
    setBusy(true);
    try { onSaved(await saveNumberPool(accountId, pool?.id, { ...f, domains: splitSites(f.domains) })); } catch (e) { toast.error(e.message || t("phone.tracking.save_failed")); setBusy(false); }
  };
  return (
    <FormDialog open onOpenChange={(o) => !o && onClose()} title={pool ? t("phone.tracking.edit_pool") : t("phone.tracking.new_pool")} description={t("phone.tracking.pool_body")} onSubmit={save} submitting={busy}>
      <div className="space-y-3">
        <label className={labelClass}>{t("phone.tracking.pool_name")}<input className={`${fieldClass} mt-1 w-full`} maxLength={80} value={f.name} onChange={set("name")} /></label>
        <label className={labelClass}>{t("phone.tracking.swap")}<input className={`${fieldClass} mt-1 w-full`} inputMode="tel" value={f.swap_number} onChange={set("swap_number")} placeholder="+14155550100" /></label>
        <label className={labelClass}>{t("phone.tracking.sites")}<input className={`${fieldClass} mt-1 w-full`} value={f.domains} onChange={set("domains")} placeholder="example.com" /></label>
        <fieldset>
          <legend className={labelClass}>{t("phone.tracking.pool_numbers")}</legend>
          {free.length ? free.map((n) => (
            <label key={n.phone_number} className="mt-1.5 flex items-center gap-2 text-[12.5px] text-ink-2">
              <input type="checkbox" checked={f.numbers.includes(n.phone_number)} onChange={pick(n.phone_number)} /> <span className="tabular-nums">{n.phone_number}</span>{n.name ? <span className="text-ink-3">{n.name}</span> : null}
            </label>
          )) : <p className="mt-1 text-[12.5px] text-ink-3">{t("phone.tracking.no_free")}</p>}
        </fieldset>
        <label className="flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.active} onChange={set("active")} /> {t("phone.tracking.active")}</label>
      </div>
    </FormDialog>
  );
}

export default function CallTrackingSection({ accountId, canEdit, reloadKey }) {
  const { t } = useTranslation("settings");
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(null); // { number } | { pool } | { remove }
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    getTracking(accountId).then((d) => { if (live) setData(d); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [accountId, reloadKey]);
  const close = () => setEditing(null);
  const saved = (d) => { setData(d); close(); toast.success(t("phone.tracking.saved")); };
  const remove = async () => {
    setBusy(true);
    try { setData(await deleteNumberPool(accountId, editing.remove.id)); close(); } catch (e) { toast.error(e.message || t("phone.tracking.save_failed")); } finally { setBusy(false); }
  };
  const snippet = (p) => `<script async src="${data.script_base}/${p.id}/script.js"></script>`;
  const copy = async (p) => {
    try { await navigator.clipboard.writeText(snippet(p)); toast.success(t("phone.tracking.copied")); } catch { toast.error(t("phone.tracking.copy_failed")); }
  };
  return (
    <Section title={t("phone.tracking.title")} description={t("phone.tracking.body")}>
      {failed ? <p role="alert" className="py-3 text-[13px] text-amber-300">{t("phone.tracking.load_failed")}</p> : !data ? (
        <div className="pt-1">
          <h3 className="mb-2 text-[13.5px] font-medium text-ink">{t("phone.tracking.numbers")}</h3>
          <SkeletonList rows={3} avatar={false} dense className="rounded-lg border border-line" />
        </div>
      ) : (
        <div className="space-y-5 pt-1">
          <div>
            <h3 className="text-[13.5px] font-medium text-ink">{t("phone.tracking.numbers")}</h3>
            {data.numbers.length ? (
              <ul className="mt-2 divide-y divide-line rounded-lg border border-line">
                {data.numbers.map((n) => (
                  <li key={n.phone_number} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2.5 text-[13px]">
                    <span className="tabular-nums text-ink">{n.phone_number}</span>
                    {n.name ? <span className="text-ink-2">{n.name}</span> : null}
                    <span className="text-[12px] text-ink-3">{[n.source, n.campaign].filter(Boolean).join(" · ") || t("phone.tracking.no_source")}</span>
                    {n.pool_id ? <StatusPill tone="blue">{data.pools.find((p) => p.id === n.pool_id)?.name}</StatusPill> : null}
                    {canEdit ? <Button type="button" variant="ghost" size="sm" className="ml-auto" aria-label={t("phone.tracking.edit_number", { number: n.phone_number })} onClick={() => setEditing({ number: n })}><Pencil aria-hidden="true" className="h-3.5 w-3.5" /></Button> : null}
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-[12.5px] text-ink-3">{t("phone.tracking.no_numbers")}</p>}
          </div>
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13.5px] font-medium text-ink">{t("phone.tracking.pools")}</h3>
              {canEdit ? <Button type="button" variant="outline" size="sm" onClick={() => setEditing({ pool: null })}><Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("phone.tracking.new_pool")}</Button> : null}
            </div>
            <p className="mt-0.5 text-[12.5px] text-ink-3">{t("phone.tracking.pools_body")}</p>
            {data.pools.map((p) => (
              <div key={p.id} className="mt-2 rounded-lg border border-line px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-ink">{p.name}</span>
                  <StatusPill tone={p.active ? "green" : "neutral"}>{p.active ? t("phone.tracking.on") : t("phone.tracking.off")}</StatusPill>
                  <span className="text-[12px] text-ink-3">{p.domains.join(", ")}</span>
                  {canEdit ? (
                    <span className="ml-auto flex gap-1">
                      <Button type="button" variant="ghost" size="sm" aria-label={t("phone.tracking.edit_named", { name: p.name })} onClick={() => setEditing({ pool: p })}><Pencil aria-hidden="true" className="h-3.5 w-3.5" /></Button>
                      <Button type="button" variant="ghost" size="sm" aria-label={t("phone.tracking.delete_named", { name: p.name })} onClick={() => setEditing({ remove: p })}><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /></Button>
                    </span>
                  ) : null}
                </div>
                <p className="mt-1 text-[12.5px] tabular-nums text-ink-3">{p.numbers.join(", ") || t("phone.tracking.pool_empty")}</p>
                {data.script_base ? (
                  <div className="mt-2 flex items-start gap-2">
                    <code className="min-w-0 flex-1 break-all rounded bg-surface-2 px-2 py-1.5 text-[11.5px] text-ink-2">{snippet(p)}</code>
                    <Button type="button" variant="outline" size="sm" onClick={() => copy(p)}><Copy aria-hidden="true" className="h-3.5 w-3.5" /> {t("phone.tracking.copy")}</Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      )}
      {editing?.number ? <NumberDialog accountId={accountId} number={editing.number} onClose={close} onSaved={saved} /> : null}
      {editing && "pool" in editing ? <PoolDialog accountId={accountId} pool={editing.pool} data={data} onClose={close} onSaved={saved} /> : null}
      {editing?.remove ? (
        <FormDialog open onOpenChange={(o) => !o && close()} title={t("phone.tracking.delete_title", { name: editing.remove.name })} onSubmit={remove} submitting={busy} submitText={t("phone.tracking.delete")} danger size="sm">
          <p className="text-[13px] text-ink-2">{t("phone.tracking.delete_body")}</p>
        </FormDialog>
      ) : null}
    </Section>
  );
}
