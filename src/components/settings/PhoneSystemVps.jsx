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
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import {
  buyTwilioNumber, createTwilioSubaccount, getCallSettings, releaseTwilioNumber, saveCallSettings, saveTwilioCredentials, searchTwilioNumbers,
} from "@/lib/twilioCredentialsService";
import { DAYS, RING_MODES, priceLabel, routingForm, routingPatch, searchFilters, searchAttempts } from "@/lib/phoneSystemModel";
import { phoneSearchDefaults } from "@/lib/timezoneRegion";
import { readSubAccount } from "@/lib/tenancyWrites";

const input = "h-9 w-full rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] text-ink disabled:opacity-60";
const label = "block text-[12.5px] font-medium text-ink-2";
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
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(null);
  const save = async () => {
    setBusy("save");
    try {
      const r = await saveTwilioCredentials({ accountId, account_sid: sid.trim(), auth_token: token.trim() });
      setToken("");
      if (r?.warning) toast.warning(r.warning); else toast.success("Twilio connected. Browser calling is set up.");
      onChanged?.();
    } catch (e) {
      toast.error(e.message || "Could not connect Twilio");
    } finally { setBusy(null); }
  };
  const createSub = async () => {
    setBusy("sub");
    try {
      const r = await createTwilioSubaccount(accountId);
      if (r?.warning) toast.warning(r.warning); else toast.success("A Twilio subaccount was created for this sub-account.");
      onChanged?.();
    } catch (e) {
      toast.error(e.message || "Could not create the Twilio subaccount");
    } finally { setBusy(null); }
  };
  return (
    <Section
      title={status?.connected ? "Use this sub-account's own Twilio" : "Connect Twilio"}
      description={status?.shared_from ? "This sub-account uses the agency's Twilio account. Give it its own to keep its numbers, usage and A2P registration separate." : "Calls and texts need a Twilio account. Paste its Account SID and Auth Token (console.twilio.com), or create a Twilio subaccount under the agency's account."}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={label}>Account SID
          <input className={`${input} mt-1 font-mono`} value={sid} onChange={(e) => setSid(e.target.value)} placeholder="AC..." disabled={!canEdit || !!busy} autoComplete="off" />
        </label>
        <label className={label}>Auth Token
          <input className={`${input} mt-1 font-mono`} type="password" value={token} onChange={(e) => setToken(e.target.value)} disabled={!canEdit || !!busy} autoComplete="new-password" />
        </label>
      </div>
      <p className="mt-2 text-[12px] text-ink-3">The token is checked with Twilio and stored encrypted; it is never shown again. The browser dialer's API key and TwiML App are created for you.</p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {canConnectTwilio && (
          <Button variant="outline" size="sm" onClick={createSub} disabled={!!busy}>
            {busy === "sub" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Plus aria-hidden="true" className="h-3.5 w-3.5" />}
            Create a Twilio subaccount
          </Button>
        )}
        <Button size="sm" onClick={save} disabled={!canEdit || !!busy || !sid.trim() || !token.trim()}>
          {busy === "save" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null}
          Connect Twilio
        </Button>
      </div>
    </Section>
  );
}

/** Search the Twilio inventory (country, type, area code, digits, capabilities) and buy one, with the monthly price. */
export function BuyNumberDialog({ accountId, open, onClose, onBought, timezone = null }) {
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
    } catch (e) { toast.error(e.message || "Search failed"); } finally { setBusy(null); }
  };
  const buy = async () => {
    if (!pick) return;
    setBusy("buy");
    try {
      const b = bundle.trim();
      const r = await buyTwilioNumber(accountId, { phoneNumber: pick.phone_number, country: f.country, type: f.type, ...(b.startsWith("AD") ? { address_sid: b } : b ? { bundle_sid: b } : {}) });
      if (r?.warning) toast.warning(r.warning); else toast.success(`${pick.phone_number} is yours. Texts and calls to it reach the CRM.`);
      onBought?.();
      onClose();
    } catch (e) { toast.error(e.message || "Could not buy the number"); } finally { setBusy(null); }
  };
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy && !o) onClose(); }}>
      <DialogContent className="sm:max-w-[620px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">Buy a phone number</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">Bought on this sub-account's Twilio account and billed by Twilio every month. It is set up to send texts and calls to the CRM straight away.</DialogDescription>
        </DialogHeader>
        {suggested ? (
          <p className="text-[12px] text-ink-3">
            Suggested from this sub-account's time zone ({suggested.timezone}){suggested.region ? `: ${suggested.region}` : ""}. Change the country or area code to search elsewhere.
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className={label}>Country
            <select className={`${input} mt-1`} value={f.country} onChange={set("country")} aria-label="Country">{COUNTRIES.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
          </label>
          <label className={label}>Type
            <select className={`${input} mt-1`} value={f.type} onChange={set("type")} aria-label="Number type"><option value="local">Local</option><option value="toll_free">Toll-free</option><option value="mobile">Mobile</option></select>
          </label>
          <label className={label}>Area code
            <input className={`${input} mt-1`} value={f.area_code} onChange={set("area_code")} inputMode="numeric" placeholder="415" aria-label="Area code" />
          </label>
          <label className={label}>Contains
            <input className={`${input} mt-1`} value={f.contains} onChange={set("contains")} placeholder="digits" aria-label="Contains" />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-ink-2">
          {["sms", "voice", "mms"].map((k) => (
            <label key={k} className="inline-flex items-center gap-1.5"><input type="checkbox" checked={f[k]} onChange={set(k)} /> {k.toUpperCase()}</label>
          ))}
          <Button size="sm" variant="outline" className="ml-auto" onClick={search} disabled={!!busy}>
            {busy === "search" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Search aria-hidden="true" className="h-3.5 w-3.5" />} Search
          </Button>
        </div>
        {res && (
          res.numbers.length === 0 ? <p role="status" className="text-[12.5px] text-ink-3">No numbers match. Try another area code or fewer filters.</p> : (
            <ul className="max-h-[260px] overflow-auto divide-y divide-line rounded-lg border border-line" aria-label="Available numbers">
              {res.numbers.map((n) => (
                <li key={n.phone_number}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 text-[13px]">
                    <input type="radio" name="buy-number" checked={pick?.phone_number === n.phone_number} onChange={() => setPick(n)} />
                    <span className="font-mono text-ink">{n.phone_number}</span>
                    <span className="truncate text-[12px] text-ink-3">{[n.locality, n.region].filter(Boolean).join(", ")}</span>
                    <span className="ml-auto text-[11.5px] text-ink-3">{["sms", "mms", "voice"].filter((k) => n.capabilities?.[k]).map((k) => k.toUpperCase()).join(" · ")}</span>
                    {n.address_requirements && n.address_requirements !== "none" ? <StatusPill tone="amber" dot={false}>Address needed</StatusPill> : null}
                  </label>
                </li>
              ))}
            </ul>
          )
        )}
        {pick && (
          <div className="space-y-2 rounded-lg border border-line bg-surface-1 px-3 py-2 text-[12.5px] text-ink-2">
            <p><strong className="text-ink">{pick.phone_number}</strong> · {priceLabel(res?.price)} (Twilio's price, charged by Twilio to this account)</p>
            {pick.address_requirements && pick.address_requirements !== "none" ? (
              <label className={label}>Address SID or Regulatory Bundle SID (required in this country)
                <input className={`${input} mt-1 font-mono`} value={bundle} onChange={(e) => setBundle(e.target.value)} placeholder="AD... or BU..." />
              </label>
            ) : null}
          </div>
        )}
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={!!busy}>Cancel</Button>
          <Button size="sm" onClick={buy} disabled={!pick || !!busy}>
            {busy === "buy" ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <ShoppingCart aria-hidden="true" className="h-3.5 w-3.5" />}
            {pick ? `Buy ${pick.phone_number}` : "Buy number"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Release = give the number back to Twilio (cannot be undone): the number is typed again to confirm. */
export function ReleaseNumberDialog({ accountId, number, onClose, onReleased }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setTyped(""), [number]);
  const release = async () => {
    setBusy(true);
    try {
      await releaseTwilioNumber(accountId, number, typed.trim());
      toast.success(`${number} was released to Twilio.`);
      onReleased?.();
      onClose();
    } catch (e) { toast.error(e.message || "Could not release the number"); } finally { setBusy(false); }
  };
  return (
    <Dialog open={Boolean(number)} onOpenChange={(o) => { if (!busy && !o) onClose(); }}>
      <DialogContent className="sm:max-w-[440px]">
        <DialogHeader>
          <DialogTitle className="text-[15px] font-semibold text-ink">Release {number}?</DialogTitle>
          <DialogDescription className="text-[12.5px] text-ink-3">The number goes back to Twilio and stops working for calls and texts. This cannot be undone: you may not get the same number again. Twilio stops billing it.</DialogDescription>
        </DialogHeader>
        <label className={label}>Type the number to confirm
          <input className={`${input} mt-1 font-mono`} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={number || ""} aria-label="Type the number to confirm" />
        </label>
        <DialogFooter className="pt-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button size="sm" variant="destructive" onClick={release} disabled={busy || typed.replace(/[\s()-]/g, "") !== number}>
            {busy ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />} Release number
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PeoplePicker({ people, value, onChange, disabled, name }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5" role="group" aria-label={name}>
      {people.length === 0 ? <span className="text-[12px] text-ink-3">Nobody here may take calls yet (Make calls permission).</span> : null}
      {people.map((p) => (
        <label key={p.uid} className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-2">
          <input type="checkbox" checked={value.includes(p.uid)} disabled={disabled}
            onChange={(e) => onChange(e.target.checked ? [...value, p.uid] : value.filter((u) => u !== p.uid))} />
          {p.name}{p.forwards_to_phone ? " (+ mobile)" : ""}
        </label>
      ))}
    </div>
  );
}

/** Inbound call handling like GoHighLevel: who rings and how, business hours, phone menu, whisper, voicemail, text-back. */
export function CallHandlingSection({ accountId, canEdit }) {
  const [view, setView] = useState(null);
  const [f, setF] = useState(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let live = true;
    getCallSettings(accountId).then((v) => { if (live) { setView(v); setF(routingForm(v)); } }).catch((e) => toast.error(e.message || "Could not load call settings"));
    return () => { live = false; };
  }, [accountId]);
  if (!f) return <Section title="Call handling"><div className="flex justify-center py-6"><Loader2 aria-hidden="true" className="h-4 w-4 animate-spin text-ink-4" /><span className="sr-only">Loading…</span></div></Section>;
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
      toast.success("Call handling saved");
    } catch (e) { toast.error(e.message || "Could not save call handling"); } finally { setSaving(false); }
  };
  return (
    <Section title="Call handling" description="Who answers calls to this sub-account's numbers, when, and what callers hear when nobody does.">
      <div className="space-y-5 pt-1">
        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">Ringing</legend>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className={label}>Ring mode
              <select className={`${input} mt-1`} value={f.mode} onChange={set("mode")} disabled={dis} aria-label="Ring mode">{RING_MODES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
            </label>
            <label className={label}>{f.mode === "simultaneous" ? "Ring for (seconds)" : "Ring forwarded calls for (seconds)"}
              <input className={`${input} mt-1`} type="number" min="5" max="120" value={f.incoming_call_timeout} onChange={set("incoming_call_timeout")} disabled={dis} aria-label="Incoming call timeout" />
            </label>
            {f.mode !== "simultaneous" && (
              <label className={label}>Ring each person (seconds)
                <input className={`${input} mt-1`} type="number" min="5" max="60" value={f.ring_seconds_each} onChange={set("ring_seconds_each")} disabled={dis} aria-label="Ring each person" />
              </label>
            )}
          </div>
          <div>
            <p className={label}>Who rings (none ticked = everyone who may take calls)</p>
            <div className="mt-1.5"><PeoplePicker people={people} value={f.users} onChange={set("users")} disabled={dis} name="Who rings" /></div>
          </div>
          <label className={label}>Also ring these numbers (call forwarding, one per line, +country code)
            <textarea className={`${input} mt-1 h-16 py-2`} value={f.forward_numbers} onChange={set("forward_numbers")} disabled={dis} placeholder="+14155550100" aria-label="Forwarding numbers" />
          </label>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.whisper_enabled} onChange={set("whisper_enabled")} disabled={dis} /> Whisper to whoever answers</label>
          {f.whisper_enabled && <input className={input} value={f.whisper_text} onChange={set("whisper_text")} disabled={dis} placeholder="Call from {{contact.name}}." aria-label="Whisper message" />}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">Business hours</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.hours_enabled} onChange={set("hours_enabled")} disabled={dis} /> Only ring during business hours</label>
          {f.hours_enabled && (
            <>
              <label className={label}>Time zone
                <input className={`${input} mt-1`} value={f.timezone} onChange={set("timezone")} disabled={dis} placeholder="Asia/Kolkata" aria-label="Time zone" />
              </label>
              <div className="grid grid-cols-1 gap-1.5">
                {DAYS.map(([d, name]) => (
                  <div key={d} className="flex items-center gap-2 text-[12.5px] text-ink-2">
                    <label className="inline-flex w-20 items-center gap-1.5"><input type="checkbox" checked={f.hours[d].open} onChange={(e) => setDay(d, "open", e.target.checked)} disabled={dis} /> {name}</label>
                    <input type="time" className={`${input} w-28`} value={f.hours[d].from} onChange={(e) => setDay(d, "from", e.target.value)} disabled={dis || !f.hours[d].open} aria-label={`${name} from`} />
                    <span>to</span>
                    <input type="time" className={`${input} w-28`} value={f.hours[d].to} onChange={(e) => setDay(d, "to", e.target.value)} disabled={dis || !f.hours[d].open} aria-label={`${name} to`} />
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className={label}>After hours
                  <select className={`${input} mt-1`} value={f.after_hours_action} onChange={set("after_hours_action")} disabled={dis} aria-label="After hours"><option value="voicemail">Go to voicemail</option><option value="forward">Forward to a number</option></select>
                </label>
                {f.after_hours_action === "forward" && (
                  <label className={label}>Forward to
                    <input className={`${input} mt-1`} value={f.after_hours_number} onChange={set("after_hours_number")} disabled={dis} placeholder="+14155550100" aria-label="After-hours number" />
                  </label>
                )}
              </div>
              <input className={input} value={f.after_hours_message} onChange={set("after_hours_message")} disabled={dis} placeholder="Message before that (optional): We are closed right now." aria-label="After-hours message" />
            </>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">Phone menu (IVR)</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.ivr_enabled} onChange={set("ivr_enabled")} disabled={dis} /> Callers choose with a key ("press 1 for sales")</label>
          {f.ivr_enabled && (
            <>
              <input className={input} value={f.ivr_greeting} onChange={set("ivr_greeting")} disabled={dis} placeholder="Thanks for calling. Press 1 for sales, press 2 for support." aria-label="Menu greeting" />
              {f.ivr_options.map((o, i) => (
                <div key={i} className="space-y-2 rounded-lg border border-line p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <input className={`${input} w-14`} value={o.digit} maxLength={1} onChange={(e) => setOpt(i, "digit", e.target.value)} disabled={dis} aria-label={`Option ${i + 1} key`} />
                    <input className={`${input} w-40`} value={o.label} onChange={(e) => setOpt(i, "label", e.target.value)} disabled={dis} placeholder="Sales" aria-label={`Option ${i + 1} name`} />
                    <select className={`${input} w-44`} value={o.action} onChange={(e) => setOpt(i, "action", e.target.value)} disabled={dis} aria-label={`Option ${i + 1} action`}>
                      <option value="ring">Ring people</option><option value="forward">Forward to a number</option><option value="voicemail">Voicemail</option>
                    </select>
                    {o.action === "forward" && <input className={`${input} w-44`} value={o.number} onChange={(e) => setOpt(i, "number", e.target.value)} disabled={dis} placeholder="+14155550100" aria-label={`Option ${i + 1} number`} />}
                    <Button variant="ghost" size="sm" onClick={() => setF((p) => ({ ...p, ivr_options: p.ivr_options.filter((_, j) => j !== i) }))} disabled={dis} aria-label={`Remove option ${i + 1}`}><X aria-hidden="true" className="h-3.5 w-3.5" /></Button>
                  </div>
                  {o.action === "ring" && <PeoplePicker people={people} value={o.users} onChange={(v) => setOpt(i, "users", v)} disabled={dis} name={`Option ${i + 1} people`} />}
                </div>
              ))}
              <Button variant="outline" size="sm" onClick={() => setF((p) => ({ ...p, ivr_options: [...p.ivr_options, { digit: String(p.ivr_options.length + 1), label: "", action: "ring", users: [], number: "" }] }))} disabled={dis || f.ivr_options.length >= 9}>
                <Plus aria-hidden="true" className="h-3.5 w-3.5" /> Add option
              </Button>
            </>
          )}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="text-[13.5px] font-medium text-ink">Voicemail and missed calls</legend>
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.voicemail_enabled} onChange={set("voicemail_enabled")} disabled={dis} /> Take voicemail (it appears in Conversations)</label>
          {f.voicemail_enabled && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className={label}>Greeting (spoken)
                <input className={`${input} mt-1`} value={f.voicemail_message} onChange={set("voicemail_message")} disabled={dis} placeholder="Sorry we missed you. Please leave a message after the tone." aria-label="Voicemail greeting" />
              </label>
              <label className={label}>Or a recorded greeting (https link to an mp3)
                <input className={`${input} mt-1`} value={f.voicemail_greeting_url} onChange={set("voicemail_greeting_url")} disabled={dis} placeholder="https://..." aria-label="Recorded greeting" />
              </label>
            </div>
          )}
          <label className="inline-flex items-center gap-2 text-[12.5px] text-ink-2"><input type="checkbox" checked={f.auto_missed_call_text_back} onChange={set("auto_missed_call_text_back")} disabled={dis} /> Missed-call text-back</label>
          {f.auto_missed_call_text_back && (
            <>
              <textarea className={`${input} h-16 py-2`} value={f.missed_call_text_back_message} onChange={set("missed_call_text_back_message")} disabled={dis} aria-label="Missed-call text" />
              <p className="text-[11.5px] text-ink-4">Sent once per missed call from the number they called. Merge tags: {"{{contact.first_name}}"}, {"{{location.name}}"}. Contacts with SMS Do Not Disturb are skipped.</p>
            </>
          )}
        </fieldset>

        {canEdit && (
          <div className="flex justify-end">
            <Button size="sm" onClick={save} disabled={saving}>{saving ? <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" /> : null} Save call handling</Button>
          </div>
        )}
      </div>
    </Section>
  );
}
