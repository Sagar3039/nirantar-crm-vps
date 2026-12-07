import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { NativeSelect } from "../ui";
import { callLeadAds } from "@/components/settings/integrations/leadAdsApi";
import { useTranslation } from "@/i18n/react";
import { t as tr } from "@/i18n";

/**
 * Trigger filters of "Facebook lead form submitted" (catalog/extraTriggers.js): the sub-account's connected Facebook
 * Pages and their lead forms, live from Facebook through the leadAds callable (cached per sub-account for the
 * session). The chosen names are saved next to the ids (page_name / form_name) so the canvas can show them.
 */

const hint = "mt-1 block text-xs text-ink-3";
const cache = new Map();

function loadForms(accountId) {
  if (!cache.has(accountId)) {
    cache.set(accountId, callLeadAds("forms", { accountId })
      .then((r) => ({ pages: r?.pages || [], error: null }))
      .catch((err) => {
        cache.delete(accountId);
        return { pages: [], error: err?.message || tr("automation:builder.leadAds.loadFailed") };
      }));
  }
  return cache.get(accountId);
}

function useLeadAdsForms() {
  const { accountId } = useParams();
  const [state, setState] = useState({ pages: [], error: null, loading: Boolean(accountId) });
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    loadForms(accountId).then((s) => { if (alive) setState({ ...s, loading: false }); });
    return () => { alive = false; };
  }, [accountId]);
  return state;
}

function Problem({ error, empty }) {
  const { t } = useTranslation("automation");
  if (error) return <span className={hint}>{error}</span>;
  if (empty) return <span className={hint}>{t("builder.leadAds.noPage")}</span>;
  return null;
}

export function LeadAdsPageField({ value, onChange, config }) {
  const { t } = useTranslation("automation");
  const { pages, error, loading } = useLeadAdsForms();
  const pick = (id) => {
    const page = pages.find((p) => p.page_id === id);
    const formGone = config?.form_id && (!page || !page.forms.some((f) => f.form_id === config.form_id));
    onChange(id, { page_name: page?.page_name || "", ...(id && formGone ? { form_id: "", form_name: "" } : {}) });
  };
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => pick(e.target.value)}>
        <option value="">{loading ? t("builder.extra.loading") : t("builder.leadAds.anyPage")}</option>
        {value && !loading && !pages.some((p) => p.page_id === value) && <option value={value}>{config?.page_name ? t("builder.leadAds.pageNotConnected", { name: config.page_name }) : t("builder.leadAds.pageGone")}</option>}
        {pages.map((p) => <option key={p.page_id} value={p.page_id}>{p.page_name}</option>)}
      </NativeSelect>
      {!loading && <Problem error={error} empty={!pages.length} />}
    </>
  );
}

export function LeadAdsFormField({ value, onChange, config }) {
  const { t } = useTranslation("automation");
  const { pages, error, loading } = useLeadAdsForms();
  const shown = config?.page_id ? pages.filter((p) => p.page_id === config.page_id) : pages;
  const all = shown.flatMap((p) => p.forms.map((f) => ({ ...f, page_name: p.page_name })));
  const pick = (id) => {
    const form = all.find((f) => f.form_id === id);
    onChange(id, { form_name: form?.form_name || "" });
  };
  return (
    <>
      <NativeSelect value={value || ""} onChange={(e) => pick(e.target.value)}>
        <option value="">{loading ? t("builder.extra.loading") : t("builder.leadAds.anyForm")}</option>
        {value && !loading && !all.some((f) => f.form_id === value) && <option value={value}>{config?.form_name ? t("builder.leadAds.formNotFound", { name: config.form_name }) : t("builder.leadAds.formGone")}</option>}
        {shown.length > 1
          ? shown.map((p) => (
            <optgroup key={p.page_id} label={p.page_name}>
              {p.forms.map((f) => <option key={f.form_id} value={f.form_id}>{f.form_name}</option>)}
            </optgroup>
          ))
          : all.map((f) => <option key={f.form_id} value={f.form_id}>{f.form_name}</option>)}
      </NativeSelect>
      {!loading && <Problem error={error || shown.find((p) => p.error)?.error} empty={!pages.length} />}
      {!loading && !error && pages.length > 0 && !all.length && <span className={hint}>{config?.page_id ? t("builder.leadAds.noFormsPage") : t("builder.leadAds.noFormsPages")}</span>}
    </>
  );
}
