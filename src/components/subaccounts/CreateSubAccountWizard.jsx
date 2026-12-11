/**
 * "Create a sub-account" the GoHighLevel way (rules in src/lib/createWizardModel.js):
 *   1. start screen: "Start from a snapshot" (the agency's own, imported, or the library by industry) or "Start blank",
 *      with "What your client gets" beside it;
 *   2. "New sub-account" wizard: Name and category -> Business details -> Business owner -> Review.
 * `onCreate({ form, account, snapshot })` does the work (SubAccounts.jsx createAndSetUp: created on the VPS) and
 * resolves with the created sub-account; the dialog then shows "ready" with Switch to Sub-Account and the
 * "Add a phone number" nudge (number search defaulted from the time zone).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, Layers, Loader2, Phone, Sparkles, X, ArrowRight, Building2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton, SkeletonGroup } from "@/components/ui/skeleton";
import { Field, NativeSelect } from "@/components/app/kit";
import PhoneInput from "@/components/ui/phone-input";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n/react";
import { COUNTRIES, timezoneOptionsWith } from "@/utils/countries";
import { BUSINESS_CATEGORIES } from "@/utils/businessCategories";
import { timezoneForCountry, phoneSearchDefaults } from "@/lib/timezoneRegion";
import { placesEnabled, attachPlaces } from "@/lib/googlePlaces";
import {
  WIZARD_STEPS, INCLUDED_MODULES, emptyWizard, withCountry, stepErrors, accountPayload, reviewRows, placeToForm, snapshotGroups,
} from "@/lib/createWizardModel";

const codeOfName = (name) => COUNTRIES.find((c) => c.name.toLowerCase() === String(name || "").toLowerCase())?.code || "";
const zoneOfName = (name) => timezoneForCountry(codeOfName(name));

// createWizardModel's English names -> this namespace's keys (the model's own values stay English: tests use them).
const MODULE_KEYS = {
  Conversations: "conversations", Contacts: "contacts", Calendars: "calendars", Payments: "payments", // i18n-ignore
  Opportunities: "opportunities", Funnels: "funnels", "Website builder": "website_builder", Forms: "forms", // i18n-ignore
  Marketing: "marketing", Automation: "automation", Reputation: "reputation", Reporting: "reporting", // i18n-ignore
};
const REVIEW_KEYS = {
  Agency: "agency", Name: "name", "Business category": "category", Tags: "tags", Address: "address", // i18n-ignore
  "Time zone": "timezone", "Business phone": "business_phone", "Business e-mail": "business_email", Website: "website", // i18n-ignore
  Owner: "owner", "Owner e-mail": "owner_email", "Owner phone": "owner_phone", "Invite the owner": "invite", // i18n-ignore
};

function SnapshotOption({ snap, selected, onSelect, tag }) {
  const { t } = useTranslation("subaccounts");
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors",
        selected ? "border-accent bg-accent/10" : "border-line bg-surface-1 hover:border-line-2 hover:bg-surface-2",
      )}
    >
      <Layers className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">{snap.name || t("wizard.snapshot")}</span>
        {snap.description ? <span className="block truncate text-[12px] text-ink-3">{snap.description}</span> : null}
      </span>
      {tag ? <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-[11px] text-ink-3">{tag}</span> : null}
      {selected ? <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" /> : null}
    </button>
  );
}

function Stepper({ index }) {
  const { t } = useTranslation("subaccounts");
  return (
    <ol className="flex flex-wrap items-center gap-2" aria-label={t("wizard.steps_label")}>
      {WIZARD_STEPS.map((s, i) => (
        <li key={s.key} className="flex items-center gap-2" aria-current={i === index ? "step" : undefined}>
          <span className={cn(
            "grid h-6 w-6 place-items-center rounded-full text-[12px] font-semibold",
            i < index ? "bg-accent text-white" : i === index ? "border-2 border-accent text-accent" : "border border-line text-ink-4",
          )}>
            {i < index ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : i + 1}
          </span>
          <span className={cn("text-[12.5px]", i === index ? "font-medium text-ink" : "text-ink-3")}>{s.label}</span>
          {i < WIZARD_STEPS.length - 1 ? <span aria-hidden="true" className="h-px w-6 bg-line" /> : null}
        </li>
      ))}
    </ol>
  );
}

function TagInput({ value = [], onChange, id }) {
  const { t } = useTranslation("subaccounts");
  const [text, setText] = useState("");
  const add = () => {
    const parts = text.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) onChange([...new Set([...value, ...parts])]);
    setText("");
  };
  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-line bg-surface-1 px-2 py-1">
      {value.map((tag) => (
        <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-surface-3 px-2 py-0.5 text-[12px] text-ink-2">
          {tag}
          <button type="button" aria-label={t("wizard.tags.remove", { name: tag })} onClick={() => onChange(value.filter((x) => x !== tag))} className="text-ink-4 hover:text-ink">
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      <input
        id={id}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(); } }}
        onBlur={add}
        placeholder={value.length ? "" : t("wizard.tags.placeholder")}
        className="min-w-[120px] flex-1 bg-transparent py-1 text-[13px] text-ink outline-none"
      />
    </div>
  );
}

export default function CreateSubAccountWizard({
  open, onOpenChange, onCreate, snapshots = { loading: false, items: [], error: "" }, canUseSnapshots = true,
  defaultTimezone = "", agencies = [], agencyId = "", onSwitch, onAddPhone,
}) {
  const { t } = useTranslation("subaccounts");
  const [stage, setStage] = useState("start"); // start | wizard | done
  const [snapshotId, setSnapshotId] = useState("");
  const [browseAll, setBrowseAll] = useState(false);
  const [step, setStep] = useState(0);
  const [form, setForm] = useState(() => emptyWizard({ timezone: defaultTimezone, agencyId }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [created, setCreated] = useState(null);
  const placesRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    setStage("start"); setSnapshotId(""); setBrowseAll(false); setStep(0); setErrors({}); setCreated(null); setSaving(false);
    setForm(emptyWizard({ timezone: defaultTimezone, agencyId }));
    // Only when the dialog opens: a re-render of the page (a new header agency, a profile refresh) must never reset
    // what the person picked, above all the Agency field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const groups = useMemo(() => snapshotGroups(snapshots.items), [snapshots.items]);
  const snapshot = (snapshots.items || []).find((s) => s.id === snapshotId) || null;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));

  // Google Places fills the whole form (only with a configured key).
  useEffect(() => {
    if (stage !== "wizard" || step !== 0 || !placesEnabled() || !placesRef.current) return undefined;
    let detach = () => {};
    attachPlaces(placesRef.current, (place) => {
      const p = placeToForm(place);
      const country = COUNTRIES.find((c) => c.code === p.country_code)?.name || p.country || "";
      setForm((f) => withCountry({ ...f, ...p, business_niche: p.business_niche || f.business_niche }, country, zoneOfName));
    }).then((d) => { detach = d; }).catch(() => {});
    return () => detach();
  }, [stage, step]);

  const key = WIZARD_STEPS[step].key;
  const agencyErrors = () => (agencies.length ? stepErrors("agency", form) : {});
  const next = () => {
    const e = { ...stepErrors(key, form), ...(key === "name" ? agencyErrors() : {}) };
    setErrors(e);
    if (Object.keys(e).length) return;
    setStep((s) => Math.min(s + 1, WIZARD_STEPS.length - 1));
  };
  const submit = async () => {
    const e = { ...stepErrors("review", form), ...agencyErrors() };
    setErrors(e);
    if (Object.keys(e).length) {
      const first = WIZARD_STEPS.findIndex((s) => Object.keys(stepErrors(s.key, form)).length);
      if (first >= 0) setStep(first);
      return;
    }
    setSaving(true);
    try {
      // The Agency field is the source of truth for where the sub-account goes (platform admins pick it here).
      const res = await onCreate({ form, agencyId: form.agency_id || "", account: accountPayload(form), snapshot });
      if (res?.id) { setCreated(res); setStage("done"); }
    } catch {
      /* onCreate showed the error */
    } finally {
      setSaving(false);
    }
  };

  const tzOptions = timezoneOptionsWith(form.timezone);
  const phoneHint = phoneSearchDefaults(form.timezone);
  const err = (field) => (errors[field] ? t(`wizard.errors.${field}`) : undefined);
  const continueText = snapshot ? t("wizard.start.continue_with", { name: snapshot.name || t("wizard.start.this_snapshot") }) : t("wizard.start.continue_blank");
  const tzHint = () => {
    if (!phoneHint.country) return t("wizard.form.timezone_follows");
    const v = { country: phoneHint.country, code: phoneHint.area_code, region: phoneHint.region };
    if (phoneHint.area_code && phoneHint.region) return t("wizard.form.timezone_hint_area_region", v);
    if (phoneHint.area_code) return t("wizard.form.timezone_hint_area", v);
    if (phoneHint.region) return t("wizard.form.timezone_hint_region", v);
    return t("wizard.form.timezone_hint", v);
  };
  const reviewValue = (label, value) => {
    if (label !== "Invite the owner") return value; // i18n-ignore
    return form.invite_owner !== false ? t("wizard.review.invite_yes") : t("wizard.review.invite_no");
  };
  const phonePlace = phoneHint.region || phoneHint.country;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!saving) onOpenChange(o); }}>
      <DialogContent className="flex max-h-[90vh] max-w-4xl flex-col gap-0 p-0">
        {stage === "start" && (
          <>
            <div className="border-b border-line px-6 py-4 pr-12">
              <DialogTitle className="text-[16px] font-semibold text-ink">{t("wizard.start.title")}</DialogTitle>
              <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">{t("wizard.start.subtitle")}</DialogDescription>
            </div>
            <div className="grid min-h-0 flex-1 gap-0 overflow-y-auto md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
              <div className="space-y-3 px-6 py-5" role="radiogroup" aria-label={t("wizard.start.how_label")}>
                <p className="text-[13px] font-semibold text-ink">{t("wizard.start.from_snapshot")}</p>
                {!canUseSnapshots ? (
                  <p className="text-[12.5px] text-ink-3">{t("wizard.start.not_in_plan")}</p>
                ) : snapshots.loading ? (
                  <SkeletonGroup label={t("wizard.start.loading")} className="flex flex-col gap-2">
                    {["w-1/2", "w-2/5", "w-3/5"].map((w) => (
                      <div key={w} className="flex items-start gap-3 rounded-lg border border-line bg-surface-1 px-3 py-3">
                        <Skeleton className="h-4 w-4 shrink-0" />
                        <div className="min-w-0 flex-1 space-y-2"><Skeleton className={cn("h-3", w)} /><Skeleton className="h-2.5 w-4/5 opacity-60" /></div>
                      </div>
                    ))}
                  </SkeletonGroup>
                ) : (
                  <div className="space-y-2">
                    {groups.mine.map((s) => <SnapshotOption key={s.id} snap={s} tag={t("wizard.start.tag_mine")} selected={snapshotId === s.id} onSelect={() => setSnapshotId(s.id)} />)}
                    {groups.imported.map((s) => <SnapshotOption key={s.id} snap={s} tag={t("wizard.start.tag_imported")} selected={snapshotId === s.id} onSelect={() => setSnapshotId(s.id)} />)}
                    {!groups.mine.length && !groups.imported.length ? <p className="text-[12.5px] text-ink-3">{t("wizard.start.none_yet")}</p> : null}
                    {snapshots.error ? <p role="alert" className="text-[12px] text-red-400">{snapshots.error}</p> : null}
                    {Object.keys(groups.library).length ? (
                      <div>
                        <button type="button" onClick={() => setBrowseAll((b) => !b)} className="text-[12.5px] font-medium text-accent hover:underline" aria-expanded={browseAll}>
                          {browseAll ? t("wizard.start.hide_library") : t("wizard.start.browse")}
                        </button>
                        {browseAll ? (
                          <div className="mt-2 space-y-3">
                            {Object.entries(groups.library).map(([cat, list]) => (
                              <div key={cat} className="space-y-1.5">
                                <p className="text-[11.5px] font-medium uppercase tracking-wide text-ink-4">{cat}</p>
                                {list.map((s) => <SnapshotOption key={s.id} snap={s} selected={snapshotId === s.id} onSelect={() => setSnapshotId(s.id)} />)}
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                )}
                <div className="flex items-center gap-3 py-1 text-[12px] text-ink-4" aria-hidden="true"><span className="h-px flex-1 bg-line" />{t("wizard.start.or")}<span className="h-px flex-1 bg-line" /></div>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!snapshotId}
                  onClick={() => setSnapshotId("")}
                  className={cn("flex w-full items-start gap-3 rounded-lg border px-3 py-3 text-left", !snapshotId ? "border-accent bg-accent/10" : "border-line bg-surface-1 hover:bg-surface-2")}
                >
                  <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-ink-3" aria-hidden="true" />
                  <span>
                    <span className="block text-[13px] font-medium text-ink">{t("wizard.start.blank_title")}</span>
                    <span className="block text-[12px] text-ink-3">{t("wizard.start.blank_hint")}</span>
                  </span>
                </button>
              </div>
              <aside className="border-t border-line bg-surface-2 px-6 py-5 md:border-l md:border-t-0" aria-label={t("wizard.start.gets_label")}>
                <p className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-4">{t("wizard.start.gets_label")}</p>
                <p className="mt-1 text-[15px] font-semibold text-ink">{snapshot ? snapshot.name : t("wizard.start.clean_slate")}</p>
                {snapshot?.description ? <p className="mt-1 text-[12.5px] text-ink-3">{snapshot.description}</p> : null}
                <ul className="mt-4 flex flex-wrap gap-1.5">
                  {INCLUDED_MODULES.map((m) => <li key={m} className="rounded-full border border-line bg-surface-1 px-2.5 py-1 text-[12px] text-ink-2">{MODULE_KEYS[m] ? t(`wizard.modules.${MODULE_KEYS[m]}`) : m}</li>)}
                </ul>
                <p className="mt-4 text-[12px] text-ink-3">{t("wizard.start.not_locked")}</p>
              </aside>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common:actions.cancel")}</Button>
              <Button type="button" onClick={() => setStage("wizard")}>{continueText}</Button>
            </div>
          </>
        )}

        {stage === "wizard" && (
          <>
            <div className="space-y-3 border-b border-line px-6 py-4 pr-12">
              <div className="flex items-center gap-3">
                <DialogTitle className="text-[16px] font-semibold text-ink">{t("wizard.form.title")}</DialogTitle>
                {snapshot ? <span className="rounded-full bg-surface-3 px-2 py-0.5 text-[11.5px] text-ink-3">{t("wizard.form.snapshot_badge", { name: snapshot.name })}</span> : null}
              </div>
              <DialogDescription className="sr-only">{t("wizard.form.description")}</DialogDescription>
              <Stepper index={step} />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {key === "name" && (
                <div className="max-w-xl space-y-4">
                  {placesEnabled() ? (
                    <Field label={t("wizard.form.places_label")} hint={t("wizard.form.places_hint")}>
                      <Input ref={placesRef} id="cw-places" placeholder={t("wizard.form.places_placeholder")} />
                    </Field>
                  ) : null}
                  {agencies.length > 0 ? (
                    <Field label={t("wizard.form.agency")} required error={err("agency_id")}>
                      <NativeSelect id="cw-agency" value={form.agency_id} onChange={set("agency_id")}>
                        {!agencies.some((a) => a.id === form.agency_id) ? <option value="">{t("wizard.form.select_agency")}</option> : null}
                        {agencies.map((a) => <option key={a.id} value={a.id}>{a.name || a.id}</option>)}
                      </NativeSelect>
                    </Field>
                  ) : null}
                  <Field label={t("wizard.form.name")} required error={err("name")}>
                    <Input id="cw-name" value={form.name} onChange={set("name")} placeholder={t("wizard.form.name_placeholder")} autoComplete="organization" autoFocus />
                  </Field>
                  <Field label={t("wizard.form.category")} hint={t("wizard.form.category_hint")}>
                    <Input id="cw-category" list="cw-categories" value={form.business_niche} onChange={set("business_niche")} placeholder={t("wizard.form.category_placeholder")} />
                  </Field>
                  <datalist id="cw-categories">{BUSINESS_CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist>
                  <Field label={t("wizard.form.tags")} hint={t("wizard.form.tags_hint")}>
                    <TagInput id="cw-tags" value={form.labels} onChange={(v) => setForm((f) => ({ ...f, labels: v }))} />
                  </Field>
                </div>
              )}

              {key === "details" && (
                <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
                  <Field label={t("wizard.form.address")} className="sm:col-span-2"><Input id="cw-address" value={form.address} onChange={set("address")} autoComplete="street-address" /></Field>
                  <Field label={t("wizard.form.city")}><Input id="cw-city" value={form.city} onChange={set("city")} /></Field>
                  <Field label={t("wizard.form.state")}><Input id="cw-state" value={form.state} onChange={set("state")} /></Field>
                  <Field label={t("wizard.form.postal_code")}><Input id="cw-postal" value={form.postal_code} onChange={set("postal_code")} /></Field>
                  <Field label={t("wizard.form.country")}>
                    <NativeSelect id="cw-country" value={form.country} onChange={(e) => setForm((f) => withCountry(f, e.target.value, zoneOfName))}>
                      <option value="">{t("wizard.form.select_country")}</option>
                      {COUNTRIES.map((c) => <option key={c.code} value={c.name}>{c.name}</option>)}
                    </NativeSelect>
                  </Field>
                  <Field
                    label={t("wizard.form.timezone")}
                    required
                    error={err("timezone")}
                    className="sm:col-span-2"
                    hint={tzHint()}
                  >
                    <NativeSelect id="cw-timezone" value={form.timezone} onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value, timezone_touched: true }))}>
                      <option value="">{t("wizard.form.select_timezone")}</option>
                      {tzOptions.map((z) => <option key={z.value} value={z.value}>{z.label}</option>)}
                    </NativeSelect>
                  </Field>
                  <Field label={t("wizard.form.business_phone")}><PhoneInput id="cw-phone" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} defaultCountry={codeOfName(form.country) || phoneHint.country || undefined} /></Field>
                  <Field label={t("wizard.form.business_email")} error={err("business_email")}><Input id="cw-bemail" type="email" value={form.business_email} onChange={set("business_email")} /></Field>
                  <Field label={t("wizard.form.website")} error={err("website")} className="sm:col-span-2"><Input id="cw-website" value={form.website} onChange={set("website")} placeholder="https://" /></Field>
                </div>
              )}

              {key === "owner" && (
                <div className="grid max-w-2xl gap-4 sm:grid-cols-2">
                  <Field label={t("wizard.form.first_name")}><Input id="cw-first" value={form.first_name} onChange={set("first_name")} autoComplete="off" /></Field>
                  <Field label={t("wizard.form.last_name")}><Input id="cw-last" value={form.last_name} onChange={set("last_name")} autoComplete="off" /></Field>
                  <Field label={t("wizard.form.email")} required error={err("email")} hint={t("wizard.form.email_hint")}><Input id="cw-email" type="email" value={form.email} onChange={set("email")} autoComplete="off" /></Field>
                  <Field label={t("wizard.form.phone")}><PhoneInput id="cw-owner-phone" value={form.owner_phone} onChange={(e) => setForm((f) => ({ ...f, owner_phone: e.target.value }))} defaultCountry={codeOfName(form.country) || phoneHint.country || undefined} /></Field>
                  <label className="flex items-start gap-2 text-[13px] text-ink-2 sm:col-span-2">
                    <input type="checkbox" className="mt-0.5" checked={form.invite_owner} onChange={(e) => setForm((f) => ({ ...f, invite_owner: e.target.checked }))} />
                    <span>{t("wizard.form.invite")} <span className="block text-[12px] text-ink-3">{t("wizard.form.invite_hint")}</span></span>
                  </label>
                </div>
              )}

              {key === "review" && (
                <div className="max-w-2xl space-y-4">
                  <dl className="divide-y divide-line rounded-lg border border-line">
                    {reviewRows(form, { agencyName: agencies.length ? (agencies.find((a) => a.id === form.agency_id)?.name || form.agency_id) : "" }).map(([k, v]) => (
                      <div key={k} className="grid grid-cols-[160px_minmax(0,1fr)] gap-3 px-4 py-2.5 text-[13px]">
                        <dt className="text-ink-3">{REVIEW_KEYS[k] ? t(`wizard.review.${REVIEW_KEYS[k]}`) : k}</dt>
                        <dd className="break-words text-ink">{reviewValue(k, v)}</dd>
                      </div>
                    ))}
                    <div className="grid grid-cols-[160px_minmax(0,1fr)] gap-3 px-4 py-2.5 text-[13px]">
                      <dt className="text-ink-3">{t("wizard.review.starts_from")}</dt>
                      <dd className="text-ink">{snapshot ? t("wizard.form.snapshot_badge", { name: snapshot.name }) : t("wizard.review.blank")}</dd>
                    </div>
                  </dl>
                  {Object.keys(errors).length ? <p role="alert" className="text-[12.5px] text-red-400">{t("wizard.errors.fix_first")}</p> : null}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-line px-6 py-3">
              <Button type="button" variant="ghost" onClick={() => (step === 0 ? setStage("start") : setStep((s) => s - 1))} disabled={saving}>
                <ChevronLeft aria-hidden="true" /> {t("common:actions.back")}
              </Button>
              <div className="ml-auto flex items-center gap-2">
                <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>{t("common:actions.cancel")}</Button>
                {key === "review" ? (
                  <Button type="button" onClick={submit} disabled={saving}>
                    {saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : null} {t("common:actions.create")}
                  </Button>
                ) : (
                  <Button type="button" onClick={next}>{t("common:actions.next")}</Button>
                )}
              </div>
            </div>
          </>
        )}

        {stage === "done" && created && (
          <>
            <div className="border-b border-line px-6 py-4 pr-12">
              <DialogTitle className="text-[16px] font-semibold text-ink">{t("wizard.done.title", { name: created.name || form.name })}</DialogTitle>
              <DialogDescription className="mt-0.5 text-[12.5px] text-ink-3">
                {t("wizard.done.description")}
              </DialogDescription>
            </div>
            <div className="space-y-3 px-6 py-5">
              <div className="flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3">
                <Phone className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                <div className="min-w-0 flex-1 text-[13px] text-ink-2">
                  <p className="font-medium text-ink">{t("wizard.done.add_phone")}</p>
                  <p className="text-[12.5px] text-ink-3">
                    {t("wizard.done.needs_number")}
                    {phoneHint.country ? ` ${phoneHint.area_code ? t("wizard.done.search_starts_area", { place: phonePlace, code: phoneHint.area_code }) : t("wizard.done.search_starts", { place: phonePlace })}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="outline" onClick={() => onAddPhone?.(created)}>{t("wizard.done.add_phone")}</Button>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-line px-6 py-3">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>{t("common:actions.done")}</Button>
              <Button type="button" onClick={() => onSwitch?.(created)}>
                <Building2 aria-hidden="true" /> {t("wizard.done.switch")} <ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
