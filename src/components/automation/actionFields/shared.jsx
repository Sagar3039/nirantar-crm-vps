import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { scopedList } from "@/lib/accountDocs";
import { Plus, Trash2 } from "lucide-react";
import { getSubAccountDoc, listSubAccountDocs } from "@/lib/tenancyApi";
import { useAuth } from "@/lib/AuthContext";
import { MERGE_TAGS, TRIGGER_DATA_TAGS, slugKey } from "@/lib/templateRender";
import { NativeSelect, TextInput } from "../ui";
import { useTranslation } from "@/i18n/react";

/** The sub-account the builder is open on (route /account/:accountId/...). */
export function useAccountId() {
  return useParams().accountId || "";
}

/** A labelled block that holds several controls (the ui.jsx Field is a <label>, which suits one control only). */
export function Group({ label, hint, children, className = "" }) {
  return (
    <div className={className}>
      {label && <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{label}</span>}
      {children}
      {hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>}
    </div>
  );
}

export function Note({ children, tone = "muted" }) {
  const cls = tone === "warn" ? "border-amber-500/30 bg-amber-500/5 text-amber-300" : tone === "info" ? "border-blue-500/30 bg-blue-500/5 text-ink-2" : "border-line bg-surface-2 text-ink-3";
  return <p className={`rounded-lg border px-3 py-2 text-xs leading-relaxed ${cls}`}>{children}</p>;
}

export function Check({ checked, onChange, label, hint }) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm text-ink-2">
      <input type="checkbox" className="mt-1" checked={Boolean(checked)} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}{hint && <span className="block text-xs text-ink-3">{hint}</span>}</span>
    </label>
  );
}

/** Editable [{ key, value }] rows (headers, query params, form fields, sheet columns). */
export function KeyValueRows({ rows, onChange, keyPlaceholder: keyPh, valuePlaceholder: valuePh, addLabel, max = 30, label }) {
  const { t } = useTranslation("automation");
  const keyPlaceholder = keyPh || t("actions.kv.name");
  const valuePlaceholder = valuePh || t("actions.kv.value");
  const list = Array.isArray(rows) ? rows : [];
  return (
    <div>
      {list.map((r, i) => (
        <div key={i} className="mb-2 flex gap-2">
          <TextInput aria-label={t("actions.kv.rowName", { label: label || keyPlaceholder, n: i + 1 })} placeholder={keyPlaceholder} value={r?.key || ""} onChange={(e) => onChange(list.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
          <TextInput aria-label={t("actions.kv.rowValue", { label: label || keyPlaceholder, n: i + 1 })} placeholder={valuePlaceholder} value={r?.value || ""} onChange={(e) => onChange(list.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          <button type="button" aria-label={t("actions.kv.removeRow")} onClick={() => onChange(list.filter((_, j) => j !== i))} className="shrink-0 rounded-md p-2 text-ink-3 hover:bg-red-500/10 hover:text-red-400"><Trash2 aria-hidden="true" className="h-4 w-4" /></button>
        </div>
      ))}
      {list.length < max && (
        <button type="button" onClick={() => onChange([...list, { key: "", value: "" }])} className="inline-flex items-center gap-1.5 text-sm font-medium text-blue-400 hover:text-blue-300"><Plus aria-hidden="true" className="h-4 w-4" /> {addLabel || t("actions.kv.add")}</button>
      )}
    </div>
  );
}

// ---- lazily loaded lookups that only some panels need ----------------------------------------

const lookupCache = new Map();

function loadOnce(key, fn) {
  if (!lookupCache.has(key)) lookupCache.set(key, fn().catch((err) => { lookupCache.delete(key); console.warn(`[workflow] ${key} not loaded:`, err?.message); return []; }));
  return lookupCache.get(key);
}

// the VPS API (src/lib/accountDocs.js); SubAccount lists come from the tenancy API
const scoped = (coll, accountId) => scopedList(coll, accountId);

/** The custom value's merge-tag key ({{custom_values.<key>}}), same rules as the server renderer. */
export function customValueKey(v) {
  const raw = String(v?.unique_key || v?.key || v?.name || "").trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "").toLowerCase();
  return slugKey(raw.startsWith("custom_values.") ? raw.slice("custom_values.".length) : raw);
}

/**
 * Can this person list the agency's sub-accounts? The SubAccount rules let only platform admins and agency owners
 * (own agency) query by agency_id; for anyone else the query is refused, so it is never sent.
 */
export function canListAgencySubAccounts(user) {
  return Boolean(user?.isPlatformAdmin || (user?.isAgencyOwner && user?.agency_id));
}

/**
 * The agency's sub-accounts for the "Copy contact" target list. Agency owners: their own agency. Platform admins: the
 * agency of the sub-account the builder is open on (the action only copies within that agency), read from the
 * SubAccount doc, falling back to the agency they are "viewing as".
 */
async function loadAgencySubAccounts({ platformAdmin, agencyId: ownAgencyId, activeAgencyId }, accountId) {
  let agencyId = platformAdmin ? null : ownAgencyId;
  if (platformAdmin) {
    const sub = await getSubAccountDoc(accountId);
    agencyId = sub?.agency_id || activeAgencyId || null;
  }
  if (!agencyId) return [];
  return listSubAccountDocs({ agencyId });
}

/**
 * Sub-account custom values, membership offers and (agency owners / platform admins) the agency's other sub-accounts -
 * loaded the first time a panel asks for them, then cached for the session. `which`: any of "customValues", "offers",
 * "subAccounts". `subAccountsAllowed` is false when the person may not list them (the list then stays empty and no
 * query is sent - the rules would refuse it).
 */
export function useExtraLookups(which = []) {
  const accountId = useAccountId();
  const { user } = useAuth();
  const subAccountsAllowed = canListAgencySubAccounts(user);
  const platformAdmin = Boolean(user?.isPlatformAdmin);
  const agencyId = user?.agency_id || null;
  const activeAgencyId = user?.activeAgencyId || null;
  const key = which.join(",");
  const [state, setState] = useState({ loading: true, customValues: [], offers: [], subAccounts: [] });
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    const want = new Set(key.split(",").filter(Boolean));
    const subsKey = platformAdmin ? `subs:pa:${accountId}:${activeAgencyId || ""}` : `subs:${agencyId}`;
    Promise.all([
      want.has("customValues") ? loadOnce(`cv:${accountId}`, () => scoped("CustomValue", accountId)) : [],
      want.has("offers") ? loadOnce(`offer:${accountId}`, () => scoped("Offer", accountId)) : [],
      want.has("subAccounts") && subAccountsAllowed ? loadOnce(subsKey, () => loadAgencySubAccounts({ platformAdmin, agencyId, activeAgencyId }, accountId)) : [],
    ]).then(([customValues, offers, subAccounts]) => {
      if (!alive) return;
      setState({
        loading: false,
        customValues: customValues.map((v) => ({ id: v.id, name: v.name || v.key || v.id, key: customValueKey(v), value: v.value ?? "" })),
        offers: offers.filter((o) => !o.deleted_at).map((o) => ({ id: o.id, name: o.name || "Untitled offer", status: o.status || "" })),
        subAccounts: subAccounts.filter((s) => s.id !== accountId && !s.deleted_at && s.status !== "deleted").map((s) => ({ id: s.id, name: s.name || s.business_name || s.id })),
      });
    });
    return () => { alive = false; };
  }, [accountId, subAccountsAllowed, platformAdmin, agencyId, activeAgencyId, key]);
  return { ...state, subAccountsAllowed };
}

/** Forget cached lookups (e.g. after creating a custom value elsewhere). */
export function clearExtraLookups() {
  lookupCache.clear();
}

// ---- merge tags ----------------------------------------------------------------------------

const GROUPS = [
  { name: "contact", test: (tag) => tag.startsWith("contact.") || tag === "job_title" },
  { name: "user", test: (tag) => tag.startsWith("user.") },
  { name: "business", test: (tag) => tag.startsWith("location.") },
  { name: "opportunity", test: (tag) => tag.startsWith("opportunity.") },
  { name: "appointment", test: (tag) => tag.startsWith("appointment.") },
  { name: "ai", test: (tag) => tag.startsWith("ai.") },
  { name: "date", test: (tag) => tag.startsWith("right_now.") },
];

/**
 * "Insert merge tag" menu. Inserts at the cursor of the element `targetRef` points at (textarea / input), or appends.
 *   value / onChange: the text being edited. extra: [{ tag, label }] shown first (e.g. {{otp.code}}).
 */
export function MergeTagPicker({ targetRef, value, onChange, customFields = [], extra = [], label: labelProp }) {
  const { t } = useTranslation("automation");
  const label = labelProp || t("actions.tags.insert");
  const { customValues } = useExtraLookups(["customValues"]);
  const insert = (tag) => {
    if (!tag) return;
    const text = `{{${tag}}}`;
    const el = targetRef?.current;
    const cur = String(value ?? "");
    const start = el && typeof el.selectionStart === "number" ? el.selectionStart : cur.length;
    const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : cur.length;
    onChange(`${cur.slice(0, start)}${text}${cur.slice(end)}`);
    if (el) {
      requestAnimationFrame(() => {
        try { el.focus(); el.setSelectionRange(start + text.length, start + text.length); } catch { /* not a text control */ }
      });
    }
  };
  return (
    <NativeSelect aria-label={label} className="h-8 w-auto max-w-[220px] py-1 text-xs" value="" onChange={(e) => insert(e.target.value)}>
      <option value="">{label}…</option>
      {extra.length > 0 && (
        <optgroup label={t("actions.tags.thisStep")}>
          {extra.map((tg) => <option key={tg.tag} value={tg.tag}>{tg.label}</option>)}
        </optgroup>
      )}
      {GROUPS.map((g) => {
        const items = MERGE_TAGS.filter((tg) => g.test(tg.tag));
        return items.length ? (
          <optgroup key={g.name} label={t(`actions.tags.group.${g.name}`)}>
            {items.map((tg) => <option key={tg.tag} value={tg.tag}>{tg.label}</option>)}
          </optgroup>
        ) : null;
      })}
      {customFields.length > 0 && (
        <optgroup label={t("actions.tags.customFields")}>
          {customFields.map((f) => <option key={f.id} value={`custom_fields.${f.id}`}>{f.name}</option>)}
        </optgroup>
      )}
      {customValues.length > 0 && (
        <optgroup label={t("actions.tags.customValues")}>
          {customValues.filter((v) => v.key).map((v) => <option key={v.id} value={`custom_values.${v.key}`}>{v.name}</option>)}
        </optgroup>
      )}
    </NativeSelect>
  );
}

/** One line under message editors: the workflow-only data tags people can type by hand. */
export function TriggerTagsHint() {
  const { t } = useTranslation("automation");
  const tags = TRIGGER_DATA_TAGS.map((tg, i) => <span key={tg.tag}>{i ? " · " : ""}<code className="text-ink-3">{`{{${tg.tag}}}`}</code></span>);
  return (
    <p className="text-[11px] leading-relaxed text-ink-4">
      {t("actions.tags.triggerData")} {tags}. {t("actions.tags.unknownEmpty")}
    </p>
  );
}

/** A textarea with the merge-tag menu above it (the ref is shared so tags land at the cursor). */
export function TaggedTextArea({ value, onChange, customFields, extra, rows = 4, placeholder, ariaLabel, className = "" }) {
  const ref = useRef(null);
  return (
    <div className="space-y-1.5">
      <div className="flex justify-end">
        <MergeTagPicker targetRef={ref} value={value} onChange={onChange} customFields={customFields} extra={extra} />
      </div>
      <textarea
        ref={ref}
        aria-label={ariaLabel}
        rows={rows}
        placeholder={placeholder}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        className={`w-full resize-y rounded-lg border border-line-2 bg-surface-1 px-3 py-2 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 ${className}`}
      />
    </div>
  );
}

/** A one-line input with the merge-tag menu next to it. */
export function TaggedInput({ value, onChange, customFields, extra, placeholder, ariaLabel, maxLength }) {
  const { t } = useTranslation("automation");
  const ref = useRef(null);
  return (
    <div className="flex gap-2">
      <input
        ref={ref}
        aria-label={ariaLabel}
        maxLength={maxLength}
        placeholder={placeholder}
        value={value || ""}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full min-w-0 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13.5px] text-ink placeholder:text-ink-4 focus:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      />
      <MergeTagPicker targetRef={ref} value={value} onChange={onChange} customFields={customFields} extra={extra} label={t("actions.tags.short")} />
    </div>
  );
}
