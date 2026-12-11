/**
 * Phone System parts that exist only for sub-accounts served by the VPS (server/src/phone): connect Twilio here
 * (own credentials or a new Twilio subaccount), buy / release numbers, and call handling (ring mode, business hours,
 * phone menu, forwarding numbers, whisper, voicemail, missed-call text-back). SubAccountPhoneSystem.jsx shows them
 * when usesPostgresPhone(accountId).
 */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Loader2, Search, ShoppingCart, Trash2, Plus, X } from "lucide-react";
import { Section, StatusPill } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { SkeletonForm } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import {
  buyTwilioNumber, createTwilioSubaccount, getCallSettings, releaseTwilioNumber, saveCallSettings, saveTwilioCredentials, searchTwilioNumbers,
} from "@/lib/twilioCredentialsService";
import { DAYS, RING_MODES, priceLabel, routingForm, routingPatch, searchFilters, searchAttempts } from "@/lib/phoneSystemModel";
import { phoneSearchDefaults } from "@/lib/timezoneRegion";
import { readSubAccount } from "@/lib/tenancyWrites";
import { Trans, useTranslation } from "@/i18n/react";
import { formatRegion, isEnglish } from "@/i18n/format";

const input = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink disabled:opacity-60";
const label = "block text-[12.5px] font-medium text-ink-2";
// English names as people know them; other languages show the region name from Intl (formatRegion).
const COUNTRIES = [["US", "United States"], ["CA", "Canada"], ["GB", "United Kingdom"], ["AU", "Australia"], ["IN", "India"], ["AE", "UAE"], ["SG", "Singapore"], ["DE", "Germany"], ["FR", "France"],
  ["NZ", "New Zealand"], ["IE", "Ireland"], ["ZA", "South Africa"], ["NL", "Netherlands"], ["ES", "Spain"], ["IT", "Italy"], ["MX", "Mexico"], ["BR", "Brazil"], ["PH", "Philippines"]];

/** The server may not change Twilio (TWILIO_WRITES off, or the sub-account not moved yet): say why. */
export function TwilioChangesNote({ status }) {
  if (!status?.twilio_changes || status.twilio_changes.allowed) return null;
  return (
    <div role="note" className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3.5 py-2.5 text-[12.5px] text-ink-2">
      {status.twilio_changes.reason}
    </div>
  );
}

/** Not connected (or using the agency's Twilio): connect this sub-account's own Twilio, or create a Twilio subaccount. */
export function ConnectTwilioSection({ accountId, status, canEdit, canConnectTwilio, onChanged }) {
  const { t } = useTranslation("settings");
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(null);
  const save = async () => {
    setBusy("save");
    try {
      const r = await saveTwilioCredentials({ accountId, account_sid: sid.trim(), auth_token: token.trim() });
      setToken("");
      if (r?.warning) toast.warning(r.warning); else toast.success(t("phone.connect.connected"));
      onChanged?.();
    } catch (e) {
      toast.error(e.message || t("phone.connect.connect_failed"));
    } finally { setBusy(null); }
  };
  const createSub = async () => {
    setBusy("sub");
    try {
      const r = await createTwilioSubaccount(accountId);
      if (r?.warning) toast.warning(r.warning); else toast.success(t("phone.connect.sub_created"));
      onChanged?.();
    } catch (e) {
      toast.error(e.message || t("phone.connect.sub_failed"));
    } finally { setBusy(null); }
  };
  return (
    <Section
      title={status?.connected ? t("phone.connect.title_own") : t("phone.connect.title")}
      description={status?.shared_from ? t("phone.connect.description_shared") : t("phone.connect.description")}
    >
      <ul className="mb-4 list-disc space-y-1 pl-5 text-[12.5px] leading-5 text-ink-2">
        <li>{t("phone.connect.explain.what")}</li>
        <li>{t("phone.connect.explain.cost")}</li>
        <li>
          <Trans t={t} i18nKey="phone.connect.explain.where" components={{ a: <a className="text-blue-300 underline underline-offset-2 hover:text-blue-200" href="https://console.twilio.com" target="_blank" rel="noopener noreferrer" /> }} />
        </li>
      </ul>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={label}>{t("phone.connect.account_sid")}
          <input className={`${input} mt-1 font-mono`} value={sid} onChange={(e) => setSid(e.target.value)} placeholder="AC..." disabled={!canEdit || !!busy} autoComplete="off" />
        </label>
        <label className={label}>{t("phone.connect.auth_token")}
          <input className={`${input} mt-1 font-mono`} type="password" value={token} onChange={(e) => setToken(e.target.value)} disabled={!canEdit || !!busy} autoComplete="new-password" />
        </label>
      </div>
      <p className="mt-2 text-[12px] text-ink-3">{t("phone.connect.token_note")}</p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {/* a Twilio subaccount is made under the agency's Twilio: without one (shared_from) it can only fail */}
        {canConnectTwilio && status?.shared_from && (
          <Button variant="outline" size="sm" onClick={createSub} disabled={!!busy}>
            {busy === "sub" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Plus aria-hidden="true" className="h-3.5 w-3.5" />}
            {t("phone.connect.create_sub")}
          </Button>
        )}
        <Button size="sm" onClick={save} disabled={!canEdit || !!busy || !sid.trim() || !token.trim()}>
          {busy === "save" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          {t("phone.connect.title")}
        </Button>
      </div>
    </Section>
  );
}

/** Search the Twilio inventory (country, type, area code, digits, capabilities) and buy one, with the monthly price. */
export function BuyNumberDialog({ accountId, open, onClose, onBought, timezone = null }) {
  const { t } = useTranslation("settings");
  const [f, setF] = useState({ country: "US", type: "local", area_code: "", contains: "", sms: true, voice: true, mms: false });
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(null);
  const [pick, setPick] = useState(null);
  const [bundle, setBundle] = useState("");
  // Country and area code start from the sub-account's time zone (its location); the person can change both.
  const [suggested, setSuggested] = useState(null);
  useEffect(() => { if (!open) { setRes(null); setPick(null); setBundle(""); } }, [open]);
  useEffect(() => {
    if (!open || !accountId) return undefined;
    let live = true;
    const apply = (tz) => {
      const d = phoneSearchDefaults(tz);
      if (!live || !d.country) return;
      setSuggested({ ...d, timezone: tz });
      setF((p) => ({ ...p, country: COUNTRIES.some(([c]) => c === d.country) ? d.country : p.country, area_code: d.area_code }));
    };
    if (timezone) apply(timezone);
    else readSubAccount(accountId).then((s) => apply(s?.timezone)).catch(() => {});
    return () => { live = false; };
  }, [open, accountId, timezone]);
  const search = async () => {
    setBusy("search");
    setPick(null);
    try {
      let out = null;
      for (const attempt of searchAttempts(f, suggested || {})) {
        out = await searchTwilioNumbers(accountId, attempt);
        if (out?.numbers?.length) {
          if (attempt.area_code !== searchFilters(f).area_code) setF((p) => ({ ...p, area_code: attempt.area_code }));
          break;
        }
      }
      setRes(out);
    } catch (e) { toast.error(e.message || t("phone.buy.search_failed")); } finally { setBusy(null); }
  };
  const buy = async () => {
    if (!pick) return;
    setBusy("buy");
    try {
      const b = bundle.trim();
      const r = await buyTwilioNumber(accountId, { phoneNumber: pick.phone_number, country: f.country, type: f.type, ...(b.startsWith("AD") ? { address_sid: b } : b ? { bundle_sid: b } : {}) });
      if (r?.warning) toast.warning(r.warning); else toast.success(t("phone.buy.bought", { number: pick.phone_number }));
      onBought?.();
      onClose();
    } catch (e) { toast.error(e.message || t("phone.buy.buy_failed")); } finally { setBusy(null); }
  };
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy && !o) onClose(); }}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("phone.buy.title")}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">{t("phone.buy.description")}</DialogDescription>
        </DialogHeader>
        {suggested ? (
          <p className="text-[12px] text-ink-3">
            {suggested.region ? t("phone.buy.suggested_region", { timezone: suggested.timezone, region: suggested.region }) : t("phone.buy.suggested", { timezone: suggested.timezone })}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className={label}>{t("phone.buy.country")}
            <select className={`${input} mt-1`} value={f.country} onChange={set("country")} aria-label={t("phone.buy.country")}>{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{isEnglish() ? n : formatRegion(c) || n}</option>)}</select>
          </label>
          <label className={label}>{t("phone.buy.type")}
            <select className={`${input} mt-1`} value={f.type} onChange={set("type")} aria-label={t("phone.buy.number_type")}><option value="local">{t("phone.buy.types.local")}</option><option value="toll_free">{t("phone.buy.types.toll_free")}</option><option value="mobile">{t("phone.buy.types.mobile")}</option></select>
          </label>
          <label className={label}>{t("phone.buy.area_code")}
            <input className={`${input} mt-1`} value={f.area_code} onChange={set("area_code")} inputMode="numeric" placeholder="415" aria-label={t("phone.buy.area_code")} />
          </label>
          <label className={label}>{t("phone.buy.contains")}
            <input className={`${input} mt-1`} value={f.contains} onChange={set("contains")} placeholder={t("phone.buy.digits")} aria-label={t("phone.buy.contains")} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-ink-2">
          {["sms", "voice", "mms"].map((k) => (
            <label key={k} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={f[k]} onChange={set(k)} /> {k.toUpperCase()}</label>
          ))}
          <Button size="sm" variant="outline" className="ml-auto" onClick={search} disabled={!!busy}>
            {busy === "search" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Search aria-hidden="true" className="h-3.5 w-3.5" />} {t("common:actions.search")}
          </Button>
        </div>
        {res && (
          res.numbers.length === 0 ? <p role="status" className="text-[12.5px] text-ink-3">{t("phone.buy.no_match")}</p> : (
            <ul className="max-h-[260px] overflow-auto divide-y divide-line rounded-lg border border-line" aria-label={t("phone.buy.available")}>
              {res.numbers.map((n) => (
                <li key={n.phone_number}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px]">
                    <input type="radio" name="buy-number" checked={pick?.phone_number === n.phone_number} onChange={() => setPick(n)} />
                    <span className="font-mono text-ink">{n.phone_number}</span>
                    <span className="truncate text-[12px] text-ink-3">{[n.locality, n.region].filter(Boolean).join(", ")}</span>
                    <span className="ml-auto text-[11.5px] text-ink-3">{["sms", "mms", "voice"].filter((k) => n.capabilities?.[k]).map((k) => k.toUpperCase()).join(" · ")}</span>
                    {n.address_requirements && n.address_requirements !== "none" ? <StatusPill tone="amber" dot={false}>{t("phone.buy.address_needed")}</StatusPill> : null}
                  </label>
                </li>
              ))}
            </ul>
          )
        )}
        {pick && (
          <div className="space-y-2 rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
            <p><strong className="text-ink">{pick.phone_number}</strong> · {t("phone.buy.price", { price: priceLabel(res?.price) })}</p>
            {pick.address_requirements && pick.address_requirements !== "none" ? (
              <label className={label}>{t("phone.buy.bundle")}
                <input className={`${input} mt-1 font-mono`} value={bundle} onChange={(e) => setBundle(e.target.value)} placeholder={t("phone.buy.bundle_placeholder")} />
              </label>
            ) : null}
          </div>
        )}
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={!!busy}>{t("common:actions.cancel")}</Button>
          <Button size="sm" onClick={buy} disabled={!pick || !!busy}>
            {busy === "buy" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <ShoppingCart aria-hidden="true" className="h-3.5 w-3.5" />}
            {pick ? t("phone.buy.buy_named", { number: pick.phone_number }) : t("phone.buy.buy")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Release = give the number back to Twilio (cannot be undone): the number is typed again to confirm. */
export function ReleaseNumberDialog({ accountId, number, onClose, onReleased }) {
  const { t } = useTranslation("settings");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTyped(""), [number]);
  const release = async () => {
    setBusy(true);
    try {
      await releaseTwilioNumber(accountId, number, typed.trim());
      toast.success(t("phone.release.released", { number }));
      onReleased?.();
      onClose();
    } catch (e) { toast.error(e.message || t("phone.release.failed")); } finally { setBusy(false); }
  };
  return (
    <Dialog open={Boolean(number)} onOpenChange={(o) => { if (!busy && !o) onClose(); }}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">{t("phone.release.title", { number })}</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">{t("phone.release.description")}</DialogDescription>
        </DialogHeader>
        <label className={label}>{t("phone.release.type_to_confirm")}
          <input className={`${input} mt-1 font-mono`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={number || ""} aria-label={t("phone.release.type_to_confirm")} />
        </label>
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>{t("common:actions.cancel")}</Button>
          <Button size="sm" variant="destructive" onClick={release} disabled={busy || typed.replace(/[\s()-]/g, "") !== number}>
            {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />} {t("phone.release.button")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PeoplePicker({ people, value, onChange, disabled, name }) {
  const { t } = useTranslation("settings");
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5" role="group" aria-label={name}>
      {people.length === 0 ? <span className="text-[12px] text-ink-3">{t("phone.calls.nobody")}</span> : null}
      {people.map((p) => (
        <label key={p.uid} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={value.includes(p.uid)} disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? [...value, p.uid] : value.filter((u) => u !== p.uid))} />
          {p.forwards_to_phone ? t("phone.calls.person_with_mobile", { name: p.name }) : p.name}
        </label>
      ))}
    </div>
  );
}

/** Inbound call handling like GoHighLevel: who rings and how, business hours, phone menu, whisper, voicemail, text-back. */
export function CallHandlingSection({ accountId, canEdit }) {
  const { t } = useTranslation("settings");
  const [view, setView] = useState(null);
  const [f, setF] = useState(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setFailed(false);
    getCallSettings(accountId).then((v) => { if (live) { setView(v); setF(routingForm(v)); } }).catch((e) => { if (live) setFailed(true); toast.error(e.message || t("phone.calls.load_failed")); });
    return () => { live = false; };
  }, [accountId]);
  if (!f) return <Section title={t("phone.calls.title")} description={t("phone.calls.description")}>{failed ? <p role="alert" className="text-[13px] text-amber-300">{t("phone.calls.load_failed")}</p> : <SkeletonForm fields={5} label={t("common:status.loading")} />}</Section>;
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e?.target ? (e.target.type === "checkbox" ? e.target.checked : e.target.value) : e }));
  const setDay = (d, k, v) => setF((p) => ({ ...p, hours: { ...p.hours, [d]: { ...p.hours[d], [k]: v } } }));
  const setOpt = (i, k, v) => setF((p) => ({ ...p, ivr_options: p.ivr_options.map((o, j) => (j === i ? { ...o, [k]: v } : o)) }));
  const people = view?.people || [];
  const dis = !canEdit || saving;
  const save = async () => {
    setSaving(true);
    try {
      const v = await saveCallSettings(accountId, routingPatch(f));
      setView(v);
      setF(routingForm(v));
      toast.success(t("phone.calls.saved"));
    } catch (e) { toast.error(e.message || t("phone.calls.save_failed")); } finally { setSaving(false); }
  };
  return (
    <Section title={t("phone.calls.title")} description={t("phone.calls.description")}>
      <div className="space-y-5 pt-1">
        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">{t("phone.calls.ringing")}</legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className={label}>{t("phone.calls.ring_mode")}
              <select className={`${input} mt-1`} value={f.mode} onChange={set("mode")} disabled={dis} aria-label={t("phone.calls.ring_mode")}>{RING_MODES.map(([v]) => <option key={v} value={v}>{t(`phone.calls.ring_modes.${v}`)}</option>)}</select>
            </label>
            <label className={label}>{f.mode === "simultaneous" ? t("phone.calls.ring_for") : t("phone.calls.ring_forwarded_for")}
              <input className={`${input} mt-1`} type="number" min="5" max="120" value={f.incoming_call_timeout} onChange={set("incoming_call_timeout")} disabled={dis} aria-label={t("phone.calls.timeout")} />
            </label>
            {f.mode !== "simultaneous" && (
              <label className={label}>{t("phone.calls.ring_each")}
                <input className={`${input} mt-1`} type="number" min="5" max="60" value={f.ring_seconds_each} onChange={set("ring_seconds_each")} disabled={dis} aria-label={t("phone.calls.ring_each_label")} />
              </label>
            )}
          </div>
          <div>
            <p className={label}>{t("phone.calls.who_rings_hint")}</p>
            <div className="mt-1.5"><PeoplePicker people={people} value={f.users} onChange={set("users")} disabled={dis} name={t("phone.calls.who_rings")} /></div>
          </div>
          <label className={label}>{t("phone.calls.forward_numbers")}
            <textarea className={`${input} mt-1 h-16 py-2`} value={f.forward_numbers} onChange={set("forward_numbers")} disabled={dis} placeholder="+14155550100" aria-label={t("phone.calls.forward_numbers_label")} />
          </label>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.whisper_enabled} onChange={set("whisper_enabled")} disabled={dis} /> {t("phone.calls.whisper")}</label>
          {f.whisper_enabled && <input className={input} value={f.whisper_text} onChange={set("whisper_text")} disabled={dis} placeholder={t("phone.calls.whisper_placeholder", { tag: "{{contact.name}}" })} aria-label={t("phone.calls.whisper_message")} />}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">{t("phone.calls.business_hours")}</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.hours_enabled} onChange={set("hours_enabled")} disabled={dis} /> {t("phone.calls.hours_only")}</label>
          {f.hours_enabled && (
            <>
              <label className={label}>{t("phone.calls.time_zone")}
                <input className={`${input} mt-1`} value={f.timezone} onChange={set("timezone")} disabled={dis} placeholder={view?.timezone || ""} aria-label={t("phone.calls.time_zone")} />
              </label>
              <div className="grid grid-cols-1 gap-1.5">
                {DAYS.map(([d]) => [d, t(`phone.calls.days.${d}`)]).map(([d, name]) => (
                  <div key={d} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                    <label className="inline-flex w-20 items-center gap-1.5"><input type="checkbox" checked={f.hours[d].open} onChange={(e) => setDay(d, "open", e.target.checked)} disabled={dis} /> {name}</label>
                    <input type="time" className={`${input} w-28`} value={f.hours[d].from} onChange={(e) => setDay(d, "from", e.target.value)} disabled={dis || !f.hours[d].open} aria-label={t("phone.calls.day_from", { day: name })} />
                    <span>{t("phone.calls.to")}</span>
                    <input type="time" className={`${input} w-28`} value={f.hours[d].to} onChange={(e) => setDay(d, "to", e.target.value)} disabled={dis || !f.hours[d].open} aria-label={t("phone.calls.day_to", { day: name })} />
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className={label}>{t("phone.calls.after_hours")}
                  <select className={`${input} mt-1`} value={f.after_hours_action} onChange={set("after_hours_action")} disabled={dis} aria-label={t("phone.calls.after_hours")}><option value="voicemail">{t("phone.calls.go_to_voicemail")}</option><option value="forward">{t("phone.calls.forward_to_number")}</option></select>
                </label>
                {f.after_hours_action === "forward" && (
                  <label className={label}>{t("phone.calls.forward_to")}
                    <input className={`${input} mt-1`} value={f.after_hours_number} onChange={set("after_hours_number")} disabled={dis} placeholder="+14155550100" aria-label={t("phone.calls.after_hours_number")} />
                  </label>
                )}
              </div>
              <input className={input} value={f.after_hours_message} onChange={set("after_hours_message")} disabled={dis} placeholder={t("phone.calls.after_hours_message_placeholder")} aria-label={t("phone.calls.after_hours_message")} />
            </>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">{t("phone.calls.ivr")}</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.ivr_enabled} onChange={set("ivr_enabled")} disabled={dis} /> {t("phone.calls.ivr_enable")}</label>
          {f.ivr_enabled && (
            <>
              <input className={input} value={f.ivr_greeting} onChange={set("ivr_greeting")} disabled={dis} placeholder={t("phone.calls.ivr_greeting_placeholder")} aria-label={t("phone.calls.ivr_greeting")} />
              {f.ivr_options.map((o, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-line p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input className={`${input} w-14`} value={o.digit} maxLength={1} onChange={(e) => setOpt(i, "digit", e.target.value)} disabled={dis} aria-label={t("phone.calls.option_key", { n: i + 1 })} />
                    <input className={`${input} w-40`} value={o.label} onChange={(e) => setOpt(i, "label", e.target.value)} disabled={dis} placeholder={t("phone.calls.option_name_placeholder")} aria-label={t("phone.calls.option_name", { n: i + 1 })} />
                    <select className={`${input} w-44`} value={o.action} onChange={(e) => setOpt(i, "action", e.target.value)} disabled={dis} aria-label={t("phone.calls.option_action", { n: i + 1 })}>
                      <option value="ring">{t("phone.calls.ring_people")}</option><option value="forward">{t("phone.calls.forward_to_number")}</option><option value="voicemail">{t("phone.calls.voicemail")}</option>
                    </select>
                    {o.action === "forward" && <input className={`${input} w-44`} value={o.number} onChange={(e) => setOpt(i, "number", e.target.value)} disabled={dis} placeholder="+14155550100" aria-label={t("phone.calls.option_number", { n: i + 1 })} />}
                    <Button variant="ghost" size="sm" onClick={() => setF((p) => ({ ...p, ivr_options: p.ivr_options.filter((_, j) => j !== i) }))} disabled={dis} aria-label={t("phone.calls.option_remove", { n: i + 1 })}><X aria-hidden="true" className="h-3.5 w-3.5" /></Button>
                  </div>
                  {o.action === "ring" && <PeoplePicker people={people} value={o.users} onChange={(v) => setOpt(i, "users", v)} disabled={dis} name={t("phone.calls.option_people", { n: i + 1 })} />}
                </div>
              ))}
              <Button variant="outline" size="sm" onClick={() => setF((p) => ({ ...p, ivr_options: [...p.ivr_options, { digit: String(p.ivr_options.length + 1), label: "", action: "ring", users: [], number: "" }] }))} disabled={dis || f.ivr_options.length >= 9}>
                <Plus aria-hidden="true" className="h-3.5 w-3.5" /> {t("phone.calls.add_option")}
              </Button>
            </>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">{t("phone.calls.voicemail_title")}</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.voicemail_enabled} onChange={set("voicemail_enabled")} disabled={dis} /> {t("phone.calls.take_voicemail")}</label>
          {f.voicemail_enabled && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={label}>{t("phone.calls.greeting_spoken")}
                <input className={`${input} mt-1`} value={f.voicemail_message} onChange={set("voicemail_message")} disabled={dis} placeholder={t("phone.calls.greeting_placeholder")} aria-label={t("phone.calls.voicemail_greeting")} />
              </label>
              <label className={label}>{t("phone.calls.recorded_greeting_hint")}
                <input className={`${input} mt-1`} value={f.voicemail_greeting_url} onChange={set("voicemail_greeting_url")} disabled={dis} placeholder="https://..." aria-label={t("phone.calls.recorded_greeting")} />
              </label>
            </div>
          )}
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.auto_missed_call_text_back} onChange={set("auto_missed_call_text_back")} disabled={dis} /> {t("phone.calls.text_back")}</label>
          {f.auto_missed_call_text_back && (
            <>
              <textarea className={`${input} h-16 py-2`} value={f.missed_call_text_back_message} onChange={set("missed_call_text_back_message")} disabled={dis} aria-label={t("phone.calls.text_back_message")} />
              <p className="text-[11.5px] text-ink-4">{t("phone.calls.text_back_hint", { tag1: "{{contact.first_name}}", tag2: "{{location.name}}" })}</p>
            </>
          )}
        </fieldset>

        {canEdit && (
          <div className="flex justify-end">
            <Button size="sm" onClick={save} disabled={saving}>{saving ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null} {t("phone.calls.save")}</Button>
          </div>
        )}
      </div>
    </Section>
  );
}
