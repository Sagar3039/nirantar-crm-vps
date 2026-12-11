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
import { SkeletonForm, SkeletonTable } from "@/components/ui/skeleton";
import { useTranslation } from "@/i18n/react";

const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const csv = (list) => (list || []).join(", ");
const uncsv = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);

/** Plans per agency: plan, admin override, past due since (14-day grace). */
function Plans() {
  const { t } = useTranslation("support");
  const [search, setSearch] = useState("");
  const [state, setState] = useState(null);
  const [edits, setEdits] = useState({});
  const load = useCallback(() => { desk.entitlements(search).then(setState, (e) => toast.error(e.message)); }, [search]);
  useEffect(() => { const timer = setTimeout(load, 250); return () => clearTimeout(timer); }, [load]);
  const edit = (id, patch) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } }));
  const save = async (row) => {
    const e = { plan: row.manual_plan || state.default_tier, override_tier: row.override_tier || "", past_due_since: row.manual_past_due_since ? row.manual_past_due_since.slice(0, 10) : "", grace_days: row.grace_days ?? "", ...edits[row.agency_id] };
    try {
      await desk.saveEntitlement(row.agency_id, { ...e, override_tier: e.override_tier || null, past_due_since: e.past_due_since || null, grace_days: e.grace_days === "" ? null : Number(e.grace_days) });
      toast.success(t("deskSettings.plans.saved", { name: row.agency_name }));
      setEdits((x) => ({ ...x, [row.agency_id]: undefined }));
      load();
    } catch (err) {
      toast.error(err.message);
    }
  };
  return (
    <Section title={t("deskSettings.plans.title")} description={t("deskSettings.plans.description", { plan: state ? TIER_LABELS[state.default_tier] : t("deskSettings.plans.the_default") })} flush>
      <div className="border-b border-line px-5 py-3"><SearchInput value={search} onChange={setSearch} placeholder={t("deskSettings.plans.search")} className="w-full sm:w-72" /></div>
      {!state ? <SkeletonTable rows={6} cols={6} /> : (
        <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskSettings.plans.title")}>
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskSettings.plans.cols.agency")}</th><th scope="col" className="px-2 font-medium">{t("deskSettings.plans.cols.plan")}</th><th scope="col" className="px-2 font-medium">{t("deskSettings.plans.cols.override")}</th><th scope="col" className="px-2 font-medium">{t("deskSettings.plans.cols.past_due")}</th><th scope="col" className="px-2 font-medium">{t("deskSettings.plans.cols.grace")}</th><th scope="col" className="px-2 font-medium">{t("deskSettings.plans.cols.now")}</th><th className="px-5" /></tr></thead>
          <tbody className="divide-y divide-line">
            {state.items.map((r) => {
              const e = edits[r.agency_id] || {};
              const billed = r.plan_source === "billing";
              const billingNote = billed ? `${t("deskSettings.plans.billing", { plan: BILLING_PLAN_LABELS[r.billing_plan] || r.billing_plan || t("deskSettings.plans.plan_fallback") })}${r.billing_status && r.billing_status !== "active" ? ` (${r.billing_status.replace(/_/g, " ")})` : ""}` : "";
              return (
                <tr key={r.agency_id}>
                  <td className="px-5 py-2 text-ink">{r.agency_name}</td>
                  <td className="px-2">
                    <NativeSelect size="sm" aria-label={t("deskSettings.plans.plan_of", { name: r.agency_name })} disabled={billed} value={billed ? r.plan : e.plan ?? r.manual_plan ?? state.default_tier} onChange={(x) => edit(r.agency_id, { plan: x.target.value })}>{TIERS.map((tier) => <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>)}</NativeSelect>
                    {billed && <p className="mt-0.5 text-[11.5px] text-ink-3">{billingNote}</p>}
                  </td>
                  <td className="px-2"><NativeSelect size="sm" aria-label={t("deskSettings.plans.override_of", { name: r.agency_name })} value={e.override_tier ?? r.override_tier ?? ""} onChange={(x) => edit(r.agency_id, { override_tier: x.target.value })}><option value="">{t("deskSettings.none")}</option>{TIERS.map((tier) => <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>)}</NativeSelect></td>
                  <td className="px-2"><Input type="date" aria-label={t("deskSettings.plans.past_due_of", { name: r.agency_name })} className="h-8 w-[150px]" disabled={billed} title={billed ? t("deskSettings.plans.set_by_billing") : undefined} value={billed ? (r.past_due_since ? r.past_due_since.slice(0, 10) : "") : e.past_due_since ?? (r.manual_past_due_since ? r.manual_past_due_since.slice(0, 10) : "")} onChange={(x) => edit(r.agency_id, { past_due_since: x.target.value })} /></td>
                  <td className="px-2"><Input type="number" aria-label={t("deskSettings.plans.grace_of", { name: r.agency_name })} className="h-8 w-20" placeholder="14" value={e.grace_days ?? r.grace_days ?? ""} onChange={(x) => edit(r.agency_id, { grace_days: x.target.value })} /></td>
                  <td className="px-2"><StatusPill tone={r.tier === "free" ? "neutral" : r.status === "grace" ? "amber" : "green"}>{TIER_LABELS[r.tier]}{r.status !== "active" ? ` (${r.status})` : ""}</StatusPill></td>
                  <td className="px-5 text-right"><Button size="sm" variant="outline" disabled={!edits[r.agency_id]} onClick={() => save(r)}>{t("common:actions.save")}</Button></td>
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
  const { t } = useTranslation("support");
  const s = settings;
  const setSla = (tier, sev, kind, hours) => onChange({ ...s, sla: { ...s.sla, [tier]: { ...s.sla[tier], [sev]: { ...s.sla[tier][sev], [kind]: hoursToMinutes(hours) } } } });
  const setCal = (i, patch) => onChange({ ...s, calendars: s.calendars.map((c, j) => (j === i ? { ...c, ...patch } : c)) });
  const num = (k, label, hint) => (
    <Field label={label} hint={hint}><Input type="number" className="w-28" value={s[k]} onChange={(e) => onChange({ ...s, [k]: Number(e.target.value) })} /></Field>
  );
  return (
    <div className="space-y-4">
      <Section title={t("deskSettings.general.title")}>
        <div className="flex flex-wrap gap-4">
          <Field label={t("deskSettings.general.default_plan")}>
            <NativeSelect value={s.default_tier} onChange={(e) => onChange({ ...s, default_tier: e.target.value })}>{TIERS.map((tier) => <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>)}</NativeSelect>
          </Field>
          {num("grace_days", t("deskSettings.general.grace_days"))}
          {Object.keys(s.billing_plans || {}).map((id) => (
            <Field key={id} label={t("deskSettings.general.plan_with", { plan: BILLING_PLAN_LABELS[id] || id })}>
              <NativeSelect value={s.billing_plans[id]} onChange={(e) => onChange({ ...s, billing_plans: { ...s.billing_plans, [id]: e.target.value } })}>{TIERS.map((tier) => <option key={tier} value={tier}>{TIER_LABELS[tier]}</option>)}</NativeSelect>
            </Field>
          ))}
          {num("reopen_days", t("deskSettings.general.reopen_days"))}
          {num("auto_close_days", t("deskSettings.general.auto_close_days"))}
          {num("pause_cap_days", t("deskSettings.general.pause_cap_days"))}
          {num("waiting_nudge_days", t("deskSettings.general.waiting_nudge_days"), t("deskSettings.general.waiting_nudge_hint"))}
          {num("waiting_close_days", t("deskSettings.general.waiting_close_days"), t("deskSettings.general.waiting_close_hint"))}
          {num("warn_pct", t("deskSettings.general.warn_pct"))}
          {num("capacity_default", t("deskSettings.general.capacity_default"))}
          <Field label={t("deskSettings.general.digest")} hint={t("deskSettings.general.digest_hint")}>
            <NativeSelect value={s.digest_enabled === false ? "off" : String(s.digest_hour ?? 9)} onChange={(e) => onChange({ ...s, ...(e.target.value === "off" ? { digest_enabled: false } : { digest_enabled: true, digest_hour: Number(e.target.value) }) })}>
              <option value="off">{t("deskSettings.general.off")}</option>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={String(h)}>{`${String(h).padStart(2, "0")}:00`}</option>)}
            </NativeSelect>
          </Field>
        </div>
      </Section>
      <Section title={t("deskSettings.reasons.title")} description={t("deskSettings.reasons.description")}>
        <Field label={t("deskSettings.reasons.label")}>
          <Textarea rows={6} className="max-w-xl" value={(s.breach_reasons || []).map((r) => r.label).join("\n")}
            onChange={(e) => onChange({ ...s, breach_reasons: e.target.value.split("\n").map((label, i) => ({ id: s.breach_reasons?.[i]?.label.trim() === label.trim() ? s.breach_reasons[i].id : undefined, label })) })} />
        </Field>
      </Section>
      <Section title={t("deskSettings.sla.title")} description={t("deskSettings.sla.description")} flush>
        <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskSettings.sla.title")}>
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th scope="col" className="px-5 py-2 font-medium">{t("deskSettings.sla.priority")}</th>{["gold", "platinum"].map((tier) => <th key={tier} scope="col" className="px-2 font-medium">{t("deskSettings.sla.tier_hours", { tier: TIER_LABELS[tier] })}</th>)}<th scope="col" className="px-5 font-medium">{t("deskSettings.sla.escalation_after")}</th></tr></thead>
          <tbody className="divide-y divide-line">
            {SEVERITIES.map((sev) => (
              <tr key={sev}>
                <td className="px-5 py-2 text-ink">{sev}</td>
                {["gold", "platinum"].map((tier) => (
                  <td key={tier} className="px-2">
                    <div className="flex items-center gap-1">
                      <Input type="number" step="0.25" aria-label={t("deskSettings.sla.first_response_hours", { tier: TIER_LABELS[tier], sev })} className="h-8 w-20" value={minutesToHours(s.sla[tier][sev].first_response)} onChange={(e) => setSla(tier, sev, "first_response", e.target.value)} />
                      <span className="text-ink-4">/</span>
                      <Input type="number" step="0.25" aria-label={t("deskSettings.sla.resolution_hours", { tier: TIER_LABELS[tier], sev })} className="h-8 w-20" value={minutesToHours(s.sla[tier][sev].resolution)} onChange={(e) => setSla(tier, sev, "resolution", e.target.value)} />
                    </div>
                  </td>
                ))}
                <td className="px-5">
                  <Input type="number" step="0.25" aria-label={t("deskSettings.sla.escalation_hours", { sev })} className="h-8 w-20" value={minutesToHours(s.escalation[sev])} onChange={(e) => onChange({ ...s, escalation: { ...s.escalation, [sev]: e.target.value === "0" ? 0 : hoursToMinutes(e.target.value) } })} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap gap-4 border-t border-line px-5 py-3">
          {["gold", "platinum"].map((tier) => (
            <Field key={tier} label={t("deskSettings.sla.calendar_of", { tier: TIER_LABELS[tier] })}>
              <NativeSelect value={s.sla[tier].calendar} onChange={(e) => onChange({ ...s, sla: { ...s.sla, [tier]: { ...s.sla[tier], calendar: e.target.value } } })}>{s.calendars.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</NativeSelect>
            </Field>
          ))}
        </div>
      </Section>
      {s.calendars.map((c, i) => (
        <Section key={c.id} title={t("deskSettings.calendar.title", { name: c.name })} description={c.mode === "24x7" ? t("deskSettings.calendar.always_on") : t("deskSettings.calendar.working_hours")}>
          <div className="flex flex-wrap gap-4">
            <Field label={t("deskSettings.calendar.name")}><Input value={c.name} onChange={(e) => setCal(i, { name: e.target.value })} /></Field>
            <Field label={t("deskSettings.calendar.mode")}><NativeSelect value={c.mode} onChange={(e) => setCal(i, { mode: e.target.value, hours: e.target.value === "24x7" ? {} : c.hours })}><option value="business">{t("deskSettings.calendar.business")}</option><option value="24x7">24x7</option></NativeSelect></Field>
            <Field label={t("deskSettings.calendar.timezone")}><Input value={c.timezone} onChange={(e) => setCal(i, { timezone: e.target.value })} /></Field>
          </div>
          {c.mode !== "24x7" && (
            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              {DAYS.map((d) => {
                const label = t(`deskSettings.days.${d}`);
                const w = c.hours?.[d]?.[0] || null;
                return (
                  <div key={d} className="flex items-center gap-1 text-[12.5px]">
                    <label className="flex w-14 items-center gap-1"><input type="checkbox" checked={Boolean(w)} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: e.target.checked ? [["09:00", "18:00"]] : [] } })} /> {label}</label>
                    {w && <>
                      <Input aria-label={t("deskSettings.calendar.from", { day: label })} className="h-7 w-16 px-1" value={w[0]} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: [[e.target.value, w[1]]] } })} />
                      <Input aria-label={t("deskSettings.calendar.to", { day: label })} className="h-7 w-16 px-1" value={w[1]} onChange={(e) => setCal(i, { hours: { ...c.hours, [d]: [[w[0], e.target.value]] } })} />
                    </>}
                  </div>
                );
              })}
            </div>
          )}
          <Field label={t("deskSettings.calendar.holidays")} hint={t("deskSettings.calendar.holidays_hint")} className="mt-3">
            <Textarea rows={3} value={(c.holidays || []).join("\n")} onChange={(e) => setCal(i, { holidays: e.target.value.split(/\s+/).filter(Boolean) })} />
          </Field>
        </Section>
      ))}
      <Section title={t("deskSettings.queues.title")} description={t("deskSettings.queues.description")} flush>
        <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskSettings.queues.title")}>
          <thead><tr className="border-b border-line text-[12px] text-ink-3"><th className="px-5 py-2 font-medium">{t("deskSettings.queues.cols.name")}</th><th className="px-2 font-medium">{t("deskSettings.queues.cols.modules")}</th><th className="px-2 font-medium">{t("deskSettings.queues.cols.languages")}</th><th className="px-2 font-medium">{t("deskSettings.queues.cols.plans")}</th><th className="px-2 font-medium">{t("deskSettings.queues.cols.level")}</th><th /></tr></thead>
          <tbody className="divide-y divide-line">
            {s.queues.map((q, i) => {
              const setQ = (patch) => onChange({ ...s, queues: s.queues.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <tr key={q.id}>
                  <td className="px-5 py-1.5"><Input aria-label={t("deskSettings.queues.name")} className="h-8" value={q.name} onChange={(e) => setQ({ name: e.target.value })} /></td>
                  <td className="px-2"><Input aria-label={t("deskSettings.queues.modules")} className="h-8" value={csv(q.modules)} placeholder={MODULES.slice(0, 3).join(", ")} onChange={(e) => setQ({ modules: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><Input aria-label={t("deskSettings.queues.languages")} className="h-8 w-24" value={csv(q.languages)} onChange={(e) => setQ({ languages: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><Input aria-label={t("deskSettings.queues.plans")} className="h-8 w-28" value={csv(q.tiers)} onChange={(e) => setQ({ tiers: uncsv(e.target.value) })} /></td>
                  <td className="px-2"><NativeSelect size="sm" aria-label={t("deskSettings.queues.level")} value={q.level} onChange={(e) => setQ({ level: e.target.value })}>{LEVELS.map((l) => <option key={l}>{l}</option>)}</NativeSelect></td>
                  <td className="px-2"><Button size="icon" variant="ghost" aria-label={t("deskSettings.queues.remove", { name: q.name })} disabled={s.queues.length < 2} onClick={() => onChange({ ...s, queues: s.queues.filter((_, j) => j !== i) })}><Trash2 aria-hidden="true" /></Button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="border-t border-line px-5 py-2"><Button size="sm" variant="outline" onClick={() => onChange({ ...s, queues: [...s.queues, { id: `queue_${s.queues.length + 1}`, name: t("deskSettings.queues.new_name"), modules: [], languages: [], tiers: [], level: "L1" }] })}><Plus aria-hidden="true" /> {t("deskSettings.queues.add")}</Button></div>
      </Section>
    </div>
  );
}

/** The support team: platform admins with levels, skills, capacity, presence, manager. */
function Team() {
  const { t } = useTranslation("support");
  const [data, setData] = useState(null);
  const load = useCallback(() => { desk.agents().then(setData, (e) => toast.error(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (a) => {
    try { await desk.saveAgent(a); toast.success(t("deskSettings.team.saved")); load(); } catch (err) { toast.error(err.message); }
  };
  if (!data) return <Section title={t("deskSettings.team.title")} description={t("deskSettings.team.description")} flush><SkeletonTable rows={4} cols={6} /></Section>;
  const missing = data.people.filter((p) => !data.agents.some((a) => a.uid === p.uid));
  return (
    <Section title={t("deskSettings.team.title")} description={t("deskSettings.team.description")} flush>
      <table className="w-full border-collapse text-left text-[13px]" aria-label={t("deskSettings.team.title")}>
        <thead><tr className="border-b border-line text-[12px] text-ink-3"><th className="px-5 py-2 font-medium">{t("deskSettings.team.cols.agent")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.levels")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.modules")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.capacity")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.presence")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.manager")}</th><th className="px-2 font-medium">{t("deskSettings.team.cols.open")}</th><th /></tr></thead>
        <tbody className="divide-y divide-line">
          {data.agents.map((a) => <AgentRow key={a.uid} agent={a} onSave={save} />)}
        </tbody>
      </table>
      {missing.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
          <span className="text-[12.5px] text-ink-3">{t("deskSettings.team.add_admin")}</span>
          {missing.map((p) => <Button key={p.uid} size="sm" variant="outline" onClick={() => save({ uid: p.uid, name: p.name, levels: ["L1"] })}><Plus aria-hidden="true" /> {p.name}</Button>)}
        </div>
      )}
    </Section>
  );
}
function AgentRow({ agent, onSave }) {
  const { t } = useTranslation("support");
  const [a, setA] = useState(agent);
  useEffect(() => setA(agent), [agent]);
  const changed = JSON.stringify(a) !== JSON.stringify(agent);
  return (
    <tr>
      <td className="px-5 py-1.5 text-ink">{a.name || a.uid}{!a.active && <span className="text-ink-4"> {t("deskSettings.team.off")}</span>}</td>
      <td className="px-2">{LEVELS.map((l) => <label key={l} className="mr-2 text-[12px]"><input type="checkbox" checked={a.levels.includes(l)} onChange={(e) => setA({ ...a, levels: e.target.checked ? [...a.levels, l] : a.levels.filter((x) => x !== l) })} /> {l}</label>)}</td>
      <td className="px-2"><Input aria-label={t("deskSettings.team.modules_of", { name: a.name })} className="h-8" value={csv(a.modules)} placeholder={t("deskSettings.team.any")} onChange={(e) => setA({ ...a, modules: uncsv(e.target.value).filter((m) => MODULES.includes(m)) })} title={MODULES.map((m) => `${m} (${MODULE_LABELS[m]})`).join(", ")} /></td>
      <td className="px-2"><Input type="number" aria-label={t("deskSettings.team.capacity_of", { name: a.name })} className="h-8 w-20" value={a.capacity} onChange={(e) => setA({ ...a, capacity: Number(e.target.value) })} /></td>
      <td className="px-2"><NativeSelect size="sm" aria-label={t("deskSettings.team.presence_of", { name: a.name })} value={a.presence} onChange={(e) => setA({ ...a, presence: e.target.value })}><option value="online">{t("deskSettings.team.presence.online")}</option><option value="away">{t("deskSettings.team.presence.away")}</option><option value="offline">{t("deskSettings.team.presence.offline")}</option></NativeSelect></td>
      <td className="px-2"><input type="checkbox" aria-label={t("deskSettings.team.is_manager", { name: a.name })} checked={a.is_manager} onChange={(e) => setA({ ...a, is_manager: e.target.checked })} /></td>
      <td className="px-2 text-ink-2">{agent.open_count}</td>
      <td className="px-2"><Button size="sm" variant="outline" disabled={!changed} onClick={() => onSave(a)}>{t("common:actions.save")}</Button></td>
    </tr>
  );
}

/** Canned replies; {{name}}, {{case}}, {{agent}}, {{subject}} are filled in. */
function Macros() {
  const { t } = useTranslation("support");
  const [items, setItems] = useState(null);
  const [draft, setDraft] = useState({ name: "", body: "", set_status: "", set_severity: "" });
  const load = useCallback(() => { desk.macros().then((r) => setItems(r.items), (e) => toast.error(e.message)); }, []);
  useEffect(() => { load(); }, [load]);
  const save = async (e) => {
    e.preventDefault();
    try {
      await desk.saveMacro({ ...draft, set_status: draft.set_status || null, set_severity: draft.set_severity || null });
      toast.success(t("deskSettings.macros.saved"));
      setDraft({ name: "", body: "", set_status: "", set_severity: "" });
      load();
    } catch (err) { toast.error(err.message); }
  };
  const remove = async (m) => {
    if (!(await confirmAction({ title: t("deskSettings.macros.delete_title", { name: m.name }), confirmText: t("deskSettings.macros.delete_confirm"), tone: "danger" }))) return;
    try { await desk.deleteMacro(m.id); load(); } catch (err) { toast.error(err.message); }
  };
  return (
    <Section title={t("deskSettings.tabs.macros")} description={t("deskSettings.macros.description", { tok_name: "{{name}}", tok_case: "{{case}}", tok_agent: "{{agent}}", tok_subject: "{{subject}}" })}>
      <ul className="mb-4 divide-y divide-line" aria-label={t("deskSettings.tabs.macros")}>
        {(items || []).map((m) => (
          <li key={m.id} className="flex items-start justify-between gap-3 py-2">
            <div className="min-w-0"><p className="text-[13px] font-medium text-ink">{m.name}</p><p className="truncate text-[12px] text-ink-3">{m.body}{m.set_status ? ` → ${STATE_LABELS[m.set_status]}` : ""}{m.set_severity ? ` · ${m.set_severity}` : ""}</p></div>
            <Button size="icon" variant="ghost" aria-label={t("deskSettings.macros.delete_label", { name: m.name })} onClick={() => remove(m)}><Trash2 aria-hidden="true" /></Button>
          </li>
        ))}
        {items && !items.length && <li className="py-2 text-[12.5px] text-ink-4">{t("deskSettings.macros.empty")}</li>}
      </ul>
      <form className="space-y-3" onSubmit={save} aria-label={t("deskSettings.macros.new")}>
        <Field label={t("deskSettings.macros.name")}><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></Field>
        <Field label={t("deskSettings.macros.body")}><Textarea rows={3} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></Field>
        <div className="flex flex-wrap gap-3">
          <Field label={t("deskSettings.macros.then_status")}><NativeSelect value={draft.set_status} onChange={(e) => setDraft({ ...draft, set_status: e.target.value })}><option value="">{t("deskSettings.macros.default_status")}</option>{STATES.map((s) => <option key={s} value={s}>{STATE_LABELS[s]}</option>)}</NativeSelect></Field>
          <Field label={t("deskSettings.macros.set_severity")}><NativeSelect value={draft.set_severity} onChange={(e) => setDraft({ ...draft, set_severity: e.target.value })}><option value="">{t("deskSettings.macros.keep")}</option>{SEVERITIES.map((s) => <option key={s}>{s}</option>)}</NativeSelect></Field>
        </div>
        <Button type="submit" size="sm"><Plus aria-hidden="true" /> {t("deskSettings.macros.save")}</Button>
      </form>
    </Section>
  );
}

/** Support desk settings (platform admins): plans, SLA policies + calendars + queues, team, macros. */
export default function DeskSettings() {
  const { t } = useTranslation("support");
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
      toast.success(t("deskSettings.saved"));
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };
  const dirty = settings && JSON.stringify(settings) !== JSON.stringify(saved);
  return (
    <div className="space-y-4">
      <PageTabs size="sm" items={[{ key: "plans", label: t("deskSettings.tabs.plans") }, { key: "policies", label: t("deskSettings.tabs.policies") }, { key: "team", label: t("deskSettings.tabs.team") }, { key: "macros", label: t("deskSettings.tabs.macros") }]} value={tab} onChange={setTab} />
      {inbox && <p className="text-[12.5px] text-ink-3">{t("deskSettings.inbox")} <b className="text-ink-2">{inbox}</b></p>}
      {tab === "plans" && <Plans />}
      {tab === "policies" && (settings ? (
        <>
          <Policies settings={settings} onChange={setSettings} />
          <div className="sticky bottom-0 flex justify-end gap-2 border-t border-line bg-surface-1 py-3">
            <Button size="sm" variant="ghost" disabled={!dirty} onClick={() => setSettings(saved)}>{t("deskSettings.discard")}</Button>
            <Button size="sm" disabled={!dirty || saving} onClick={save}>{saving ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Save aria-hidden="true" />} {t("deskSettings.save")}</Button>
          </div>
        </>
      ) : <Section title={t("deskSettings.general.title")}><SkeletonForm fields={8} cols={2} button={false} /></Section>)}
      {tab === "team" && <Team />}
      {tab === "macros" && <Macros />}
    </div>
  );
}
