import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, NativeSelect, PageTabs, SearchInput, Section, StatusPill } from "@/components/app/kit";
import { confirmAction } from "@/components/app/confirm";
import { desk } from "@/lib/supportApi";
import {
  LEVELS, MODULES, MODULE_LABELS, SEVERITIES, STATES, STATE_LABELS, TIERS, TIER_LABELS, BILLING_PLAN_LABELS, hoursToMinutes, minutesToHours,
} from "@/lib/supportDeskModel";
import { SkeletonRows } from "../parts";

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const csv = (list) => (list || []).join(", ");
const uncsv = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);

/** Plans per agency: plan, admin override, past due since (14-day grace). */
function Plans() {
  const [search, setSearch] = useState("");
  const [state, setState] = useState(null);
  const [edits, setEdits] = useState({});
  const load = useCallback(() => { desk.entitlements(search).then(setState, (e) => toast.error(e.message)); }, [search]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const edit = (id, patch) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } }));
  const save = async (row) => {
    const e = { plan: row.manual_plan || state.default_tier, override_tier: row.override_tier || "", past_due_since: row.manual_past_due_since ? row.manual_past_due_since.slice(0, 10) : "", grace_days: row.grace_days ?? "", ...edits[row.agency_id] };
    try {
      await desk.saveEntitlement(row.agency_id, { ...e, override_tier: e.override_tier || null, past_due_since: e.past_due_since || null, grace_days: e.grace_days === "" ? null : Number(e.grace_days) });
      toast.success(`${row.agency_name}: saved.`);
      setEdits((x) => ({ ...x, [row.agency_id]: undefined }));
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <Section title="Support plans" description={`Per agency; its sub-accounts and people inherit it. Agencies without a plan get ${state ? TIER_LABELS[state.default_tier] : "the default"}. An agency with a subscription follows its billing plan and payments (Settings > General maps the plans); an override always wins. Past due: support continues for the grace period, then Free.`} flush>
      <div className="border-b border-line px-5 py-3"><SearchInput value={search} onChange={setSearch} placeholder="Search agencies…" className="w-full sm:w-72" /></div>
      {!state ? <SkeletonRows /> : (
        <table className="w-full border-collapse text-left text-[13px]" aria-label="Support plans">
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Agency</th><th scope="col" className="px-2 font-medium">Plan</th><th scope="col" className="px-2 font-medium">Override</th><th scope="col" className="px-2 font-medium">Past due since</th><th scope="col" className="px-2 font-medium">Grace days</th><th scope="col" className="px-2 font-medium">Now</th><th className="px-5" /></tr></thead>
          <tbody className="divide-y divide-line">
            {state.items.map((r) => {
              const e = edits[r.agency_id] || {};
              const billed = r.plan_source === "billing";
              const billingNote = billed ? `Billing: ${BILLING_PLAN_LABELS[r.billing_plan] || r.billing_plan || "plan"}${r.billing_status && r.billing_status !== "active" ? ` (${r.billing_status.replace(/_/g, " ")})` : ""}` : "";
              return (
                <tr key={r.agency_id}>
                  <td className="px-5 py-2 text-ink">{r.agency_name}</td>
                  <td className="px-2">
                    <NativeSelect size="sm" aria-label={`Plan of ${r.agency_name}`} disabled={billed} value={billed ? r.plan : e.plan ?? r.manual_plan ?? state.default_tier} onChange={(x) => edit(r.agency_id, { plan: x.target.value })}>{TIERS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}</NativeSelect>
                    {billed && <p className="mt-0.5 text-[11.5px] text-ink-3">{billingNote}</p>}
                  </td>
                  <td className="px-2"><NativeSelect size="sm" aria-label={`Override of ${r.agency_name}`} value={e.override_tier ?? r.override_tier ?? ""} onChange={(x) => edit(r.agency_id, { override_tier: x.target.value })}><option value="">None</option>{TIERS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}</NativeSelect></td>
                  <td className="px-2"><Input type="date" aria-label={`Past due since, ${r.agency_name}`} className="h-8 w-[150px]" disabled={billed} title={billed ? "Set by billing" : undefined} value={billed ? (r.past_due_since ? r.past_due_since.slice(0, 10) : "") : e.past_due_since ?? (r.manual_past_due_since ? r.manual_past_due_since.slice(0, 10) : "")} onChange={(x) => edit(r.agency_id, { past_due_since: x.target.value })} /></td>
                  <td className="px-2"><Input type="number" aria-label={`Grace days, ${r.agency_name}`} className="h-8 w-20" placeholder="14" value={e.grace_days ?? r.grace_days ?? ""} onChange={(x) => edit(r.agency_id, { grace_days: x.target.value })} /></td>
                  <td className="px-2"><StatusPill tone={r.tier === "free" ? "neutral" : r.status === "grace" ? "amber" : "green"}>{TIER_LABELS[r.tier]}{r.status !== "active" ? ` (${r.status})` : ""}</StatusPill></td>
                  <td className="px-5 text-right"><Button size="sm" variant="outline" disabled={!edits[r.agency_id]} onClick={() => save(r)}>Save</Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/** SLA policies, calendars + holidays, escalation timers and the general numbers: one settings document. */
function Policies({ settings, onChange }) {
  const s = settings;
  const setSla = (tier, sev, kind, hours) => onChange({ ...s, sla: { ...s.sla, [tier]: { ...s.sla[tier], [sev]: { ...s.sla[tier][sev], [kind]: hoursToMinutes(hours) } } } });
  const setCal = (i, patch) => onChange({ ...s, calendars: s.calendars.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const num = (k, label, hint) => (
    <Field label={label} hint={hint}><Input type="number" className="w-28" value={s[k]} onChange={(e) => onChange({ ...s, [k]: Number(e.target.value) })} /></Field>
  );
  return (
    <div className="space-y-4">
      <Section title="General">
        <div className="flex flex-wrap gap-4">
          <Field label="Plan of agencies without one">
            <NativeSelect value={s.default_tier} onChange={(e) => onChange({ ...s, default_tier: e.target.value })}>{TIERS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}</NativeSelect>
          </Field>
          {num("grace_days", "Grace days when past due")}
          {Object.keys(s.billing_plans || {}).map((id) => (
            <Field key={id} label={`Support plan with ${BILLING_PLAN_LABELS[id] || id}`}>
              <NativeSelect value={s.billing_plans[id]} onChange={(e) => onChange({ ...s, billing_plans: { ...s.billing_plans, [id]: e.target.value } })}>{TIERS.map((t) => <option key={t} value={t}>{TIER_LABELS[t]}</option>)}</NativeSelect>
            </Field>
          ))}
          {num("reopen_days", "Reopen window (days)")}
          {num("auto_close_days", "Auto-close after resolved (days)")}
          {num("pause_cap_days", "Max pause waiting on customer (business days)")}
          {num("waiting_nudge_days", "Waiting on customer: reminder after (business days)", "\"Pending closure\" e-mail to the customer. 0 = no reminder.")}
          {num("waiting_close_days", "Waiting on customer: close after (business days)", "Closed as \"No response\"; the customer can still reopen it. 0 = never.")}
          {num("warn_pct", "SLA warning at (%)")}
          {num("capacity_default", "Default agent capacity (open cases)")}
          <Field label="Daily manager digest" hint="E-mail to the support managers: SLA breaches, backlog by priority, CSAT. Time on the business-hours calendar.">
            <NativeSelect value={s.digest_enabled === false ? "off" : String(s.digest_hour ?? 9)} onChange={(e) => onChange({ ...s, ...(e.target.value === "off" ? { digest_enabled: false } : { digest_enabled: true, digest_hour: Number(e.target.value) }) })}>
              <option value="off">Off</option>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </NativeSelect>
          </Field>
        </div>
      </Section>
      <Section title="SLA breach reasons" description="Agents pick one when a case misses its SLA; Reports counts them. One per line.">
        <Field label="Reasons">
          <Textarea rows={6} className="max-w-xl" value={(s.breach_reasons || []).map((r) => r.label).join("\n")}
            onChange={(e) => onChange({ ...s, breach_reasons: e.target.value.split("\n").map((label, i) => ({ id: s.breach_reasons?.[i]?.label.trim() === label.trim() ? s.breach_reasons[i].id : undefined, label })) })} />
        </Field>
      </Section>
      <Section title="SLA policies" description="Hours on the plan's calendar (Gold: business hours, Platinum: 24x7). First response / resolution." flush>
        <table className="w-full border-collapse text-left text-[13px]" aria-label="SLA policies">
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">Priority</th>{["gold", "platinum"].map((t) => <th key={t} scope="col" className="px-2 font-medium">{TIER_LABELS[t]} (hours)</th>)}<th scope="col" className="px-5 font-medium">L1 → L2 after (hours)</th></tr></thead>
          <tbody className="divide-y divide-line">
            {SEVERITIES.map((sev) => (
              <tr key={sev}>
                <td className="px-5 py-2 text-ink">{sev}</td>
                {["gold", "platinum"].map((t) => (
                  <td key={t} className="px-2">
                    <div className="flex items-center gap-1">
                      <Input type="number" step="0.25" aria-label={`${TIER_LABELS[t]} ${sev} first response hours`} className="h-8 w-20" value={minutesToHours(s.sla[t][sev].first_response)} onChange={(e) => setSla(t, sev, "first_response", e.target.value)} />
                      <span className="text-ink-4">/</span>
                      <Input type="number" step="0.25" aria-label={`${TIER_LABELS[t]} ${sev} resolution hours`} className="h-8 w-20" value={minutesToHours(s.sla[t][sev].resolution)} onChange={(e) => setSla(t, sev, "resolution", e.target.value)} />
                    </div>
                  </td>
                ))}
                <td className="px-5">
                  <Input type="number" step="0.25" aria-label={`${sev} escalation hours`} className="h-8 w-20" value={minutesToHours(s.escalation[sev])} onChange={(e) => onChange({ ...s, escalation: { ...s.escalation, [sev]: e.target.value === "0" ? 0 : hoursToMinutes(e.target.value) } })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-4 border-t border-line px-5 py-3">
          {["gold", "platinum"].map((t) => (
            <Field key={t} label={`${TIER_LABELS[t]} calendar`}>
              <NativeSelect value={s.sla[t].calendar} onChange={(e) => onChange({ ...s, sla: { ...s.sla, [t]: { ...s.sla[t], calendar: e.target.value } } })}>{s.calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect>
            </Field>
          ))}
        </div>
      </Section>
      {s.calendars.map((c, i) => (
        <Section key={c.id} title={`Calendar: ${c.name}`} description={c.mode === "24x7" ? "Always on." : "Working hours in the calendar's time zone; holidays have no working time."}>
          <div className="flex flex-wrap gap-4">
            <Field label="Name"><Input value={c.name} onChange={(e) => setCal(i, { name: e.target.value })} /></Field>
            <Field label="Mode"><NativeSelect value={c.mode} onChange={(e) => setCal(i, { mode: e.target.value, hours: e.target.value === "24x7" ? {} : c.hours })}><option value="business">Business hours</option><option value="24x7">24x7</option></NativeSelect></Field>
            <Field label="Time zone"><Input value={c.timezone} onChange={(e) => setCal(i, { timezone: e.target.value })} /></Field>
          </div>
          {c.mode !== "24x7" && (
            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              {DAYS.map(([d, label]) => {
                const w = c.hours?.[d]?.[0] || null;
                return (
                  <div key={d} className="flex items-center gap-1 text-[12.5px]">
                    <label className="flex w-14 items-center gap-1"><input type="checkbox" checked={Boolean(w)} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: e.target.checked ? [["09:00", "18:00"]] : [] } })} /> {label}</label>
                    {w && <>
                      <Input aria-label={`${label} from`} className="h-7 w-16 px-1" value={w[0]} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: [[e.target.value, w[1]]] } })} />
                      <Input aria-label={`${label} to`} className="h-7 w-16 px-1" value={w[1]} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: [[w[0], e.target.value]] } })} />
                    </>}
                  </div>
                );
              })}
            </div>
          )}
          <Field label="Holidays" hint="One date per line, YYYY-MM-DD." className="mt-3">
            <Textarea rows={3} value={(c.holidays || []).join("\n")} onChange={(e) => setCal(i, { holidays: e.target.value.split(/\s+/).filter(Boolean) })} />
          </Field>
        </Section>
      ))}
      <Section title="Queues" description="Cases go to the queue whose modules / languages / plans match best (empty = any). Comma-separated." flush>
        <table className="w-full border-collapse text-left text-[13px]" aria-label="Queues">
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th className="px-5 py-2 font-medium">Name</th><th className="px-2 font-medium">Modules</th><th className="px-2 font-medium">Languages</th><th className="px-2 font-medium">Plans</th><th className="px-2 font-medium">Level</th><th /></tr></thead>
          <tbody className="divide-y divide-line">
            {s.queues.map((q, i) => {
              const setQ = (patch) => onChange({ ...s, queues: s.queues.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <tr key={q.id}>
                  <td className="px-5 py-1.5"><Input aria-label="Queue name" className="h-8" value={q.name} onChange={(e) => setQ({ name: e.target.value })} /></td>
                  <td className="px-2"><Input aria-label="Queue modules" className="h-8" value={csv(q.modules)} placeholder={MODULES.slice(0, 3).join(", ")} onChange={(e) => setQ({ modules: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><Input aria-label="Queue languages" className="h-8 w-24" value={csv(q.languages)} onChange={(e) => setQ({ languages: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><Input aria-label="Queue plans" className="h-8 w-28" value={csv(q.tiers)} onChange={(e) => setQ({ tiers: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><NativeSelect size="sm" aria-label="Queue level" value={q.level} onChange={(e) => setQ({ level: e.target.value })}>{LEVELS.map((l) => <option key={l}>{l}</option>)}</NativeSelect></td>
                  <td className="px-2"><Button size="icon" variant="ghost" aria-label={`Remove queue ${q.name}`} disabled={s.queues.length < 2} onClick={() => onChange({ ...s, queues: s.queues.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="border-t border-line px-5 py-2"><Button size="sm" variant="outline" onClick={() => onChange({ ...s, queues: [...s.queues, { id: `queue_${s.queues.length + 1}`, name: "New queue", modules: [], languages: [], tiers: [], level: "L1" }] })}><Plus aria-hidden="true" /> Add Queue</Button></div>
      </Section>
    </div>
  );
}

/** The support team: platform admins with levels, skills, capacity, presence, manager. */
function Team() {
  const [data, setData] = useState(null);
  const load = useCallback(() => { desk.agents().then(setData, (e) => toast.error(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (a) => {
    try { await desk.saveAgent(a); toast.success("Saved."); load(); } catch (err) { toast.error(err.message); }
  };
  if (!data) return <Section flush><SkeletonRows /></Section>;
  const missing = data.people.filter((p) => !data.agents.some((a) => a.uid === p.uid));
  return (
    <Section title="Support team" description="Cases are assigned to online agents with room (open cases under capacity), least loaded first. Managers hear about breaches and escalations." flush>
      <table className="w-full border-collapse text-left text-[13px]" aria-label="Support team">
        <thead><tr className="border-b border-line text-[12px] text-ink-3"><th className="px-5 py-2 font-medium">Agent</th><th className="px-2 font-medium">Levels</th><th className="px-2 font-medium">Modules</th><th className="px-2 font-medium">Capacity</th><th className="px-2 font-medium">Presence</th><th className="px-2 font-medium">Manager</th><th className="px-2 font-medium">Open</th><th /></tr></thead>
        <tbody className="divide-y divide-line">
          {data.agents.map((a) => <AgentRow key={a.uid} agent={a} onSave={save} />)}
        </tbody>
      </table>
      {missing.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <span className="text-[12.5px] text-ink-3">Add a platform admin:</span>
          {missing.map((p) => <Button key={p.uid} size="sm" variant="outline" onClick={() => save({ uid: p.uid, name: p.name, levels: ["L1"] })}><Plus aria-hidden="true" /> {p.name}</Button>)}
        </div>
      )}
    </Section>
  );
}
function AgentRow({ agent, onSave }) {
  const [a, setA] = useState(agent);
  useEffect(() => setA(agent), [agent]);
  const changed = JSON.stringify(a) !== JSON.stringify(agent);
  return (
    <tr>
      <td className="px-5 py-1.5 text-ink">{a.name || a.uid}{!a.active && <span className="text-ink-4"> (off)</span>}</td>
      <td className="px-2">{LEVELS.map((l) => <label key={l} className="mr-2 text-[12px]"><input type="checkbox" checked={a.levels.includes(l)} onChange={(e) => setA({ ...a, levels: e.target.checked ? [...a.levels, l] : a.levels.filter((x) => x !== l) })} /> {l}</label>)}</td>
      <td className="px-2"><Input aria-label={`Modules of ${a.name}`} className="h-8" value={csv(a.modules)} placeholder="any" onChange={(e) => setA({ ...a, modules: uncsv(e.target.value).filter((m) => MODULES.includes(m)) })} title={MODULES.map((m) => `${m} (${MODULE_LABELS[m]})`).join(", ")} /></td>
      <td className="px-2"><Input type="number" aria-label={`Capacity of ${a.name}`} className="h-8 w-20" value={a.capacity} onChange={(e) => setA({ ...a, capacity: Number(e.target.value) })} /></td>
      <td className="px-2"><NativeSelect size="sm" aria-label={`Presence of ${a.name}`} value={a.presence} onChange={(e) => setA({ ...a, presence: e.target.value })}><option value="online">Online</option><option value="away">Away</option><option value="offline">Offline</option></NativeSelect></td>
      <td className="px-2"><input type="checkbox" aria-label={`${a.name} is a manager`} checked={a.is_manager} onChange={(e) => setA({ ...a, is_manager: e.target.checked })} /></td>
      <td className="px-2 text-ink-2">{agent.open_count}</td>
      <td className="px-2"><Button size="sm" variant="outline" disabled={!changed} onClick={() => onSave(a)}>Save</Button></td>
    </tr>
  );
}

/** Canned replies; {{name}}, {{case}}, {{agent}}, {{subject}} are filled in. */
function Macros() {
  const [items, setItems] = useState(null);
  const [draft, setDraft] = useState({ name: "", body: "", set_status: "", set_severity: "" });
  const load = useCallback(() => { desk.macros().then((r) => setItems(r.items), (e) => toast.error(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (e) => {
    e.preventDefault();
    try {
      await desk.saveMacro({ ...draft, set_status: draft.set_status || null, set_severity: draft.set_severity || null });
      toast.success("Macro saved.");
      setDraft({ name: "", body: "", set_status: "", set_severity: "" });
      load();
    } catch (err) { toast.error(err.message); }
  };
  const remove = async (m) => {
    if (!(await confirmAction({ title: `Delete the macro "${m.name}"?`, confirmText: "Delete Macro", tone: "danger" }))) return;
    try { await desk.deleteMacro(m.id); load(); } catch (err) { toast.error(err.message); }
  };
  return (
    <Section title="Macros" description="Canned replies for the console. {{name}}, {{case}}, {{agent}} and {{subject}} are filled in.">
      <ul className="mb-4 divide-y divide-line" aria-label="Macros">
        {(items || []).map((m) => (
          <li key={m.id} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0"><p className="text-[13px] font-medium text-ink">{m.name}</p><p className="truncate text-[12px] text-ink-3">{m.body}{m.set_status ? ` → ${STATE_LABELS[m.set_status]}` : ""}{m.set_severity ? ` · ${m.set_severity}` : ""}</p></div>
            <Button size="icon" variant="ghost" aria-label={`Delete ${m.name}`} onClick={() => remove(m)}><Trash2 aria-hidden="true" /></Button>
          </li>
        ))}
        {items && !items.length && <li className="py-2 text-[12.5px] text-ink-4">No macros yet.</li>}
      </ul>
      <form className="space-y-3" onSubmit={save} aria-label="New macro">
        <Field label="Macro name"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label="Reply text"><Textarea rows={3} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-3">
          <Field label="Then status"><NativeSelect value={draft.set_status} onChange={(e) => setDraft({ ...draft, set_status: e.target.value })}><option value="">Waiting on Customer (default)</option>{STATES.map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}</NativeSelect></Field>
          <Field label="Set severity"><NativeSelect value={draft.set_severity} onChange={(e) => setDraft({ ...draft, set_severity: e.target.value })}><option value="">Keep</option>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</NativeSelect></Field>
        </div>
        <Button type="submit" size="sm"><Plus aria-hidden="true" /> Save Macro</Button>
      </form>
    </Section>
  );
}

/** Support desk settings (platform admins): plans, SLA policies + calendars + queues, team, macros. */
export default function DeskSettings() {
  const [tab, setTab] = useState("plans");
  const [settings, setSettings] = useState(null);
  const [saved, setSaved] = useState(null);
  const [saving, setSaving] = useState(false);
  const [inbox, setInbox] = useState(null);
  useEffect(() => { desk.settings().then((r) => { setSettings(r.settings); setSaved(r.settings); setInbox(r.inbox); }, (e) => toast.error(e.message)); }, []);
  const save = async () => {
    setSaving(true);
    try {
      const r = await desk.saveSettings(settings);
      setSettings(r.settings); setSaved(r.settings);
      toast.success("Support desk settings saved.");
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const dirty = settings && JSON.stringify(settings) !== JSON.stringify(saved);
  return (
    <div className="space-y-4">
      <PageTabs size="sm" items={[{ key: "plans", label: "Plans" }, { key: "policies", label: "SLA & Routing" }, { key: "team", label: "Team" }, { key: "macros", label: "Macros" }]} value={tab} onChange={setTab} />
      {inbox && <p className="text-[12.5px] text-ink-3">Email-to-case inbox: <b className="text-ink-2">{inbox}</b></p>}
      {tab === "plans" && <Plans />}
      {tab === "policies" && (settings ? (
        <>
          <Policies settings={settings} onChange={setSettings} />
          <div className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-surface-1 py-3">
            <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setSettings(saved)}>Discard</Button>
            <Button size="sm" disabled={!dirty || saving} onClick={save}>{saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />} Save Settings</Button>
          </div>
        </>
      ) : <Section flush><SkeletonRows /></Section>)}
      {tab === "team" && <Team />}
      {tab === "macros" && <Macros />}
    </div>
  );
}
