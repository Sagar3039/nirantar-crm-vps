import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, History, Loader2, Search, Keyboard, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { auth } from "@/lib/firebase";
import { addWorkflowVersion, deleteWorkflowVersion, listWorkflowVersions } from "@/lib/workflowsStore";
import { cn } from "@/lib/utils";
import { PanelShell } from "./panels";
import { Field, NativeSelect, StepIcon, TextInput, formatDateTime } from "./ui";
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, flattenSteps, isOvernightWindow, isValidTimeZone, stepLabel, describeStep, stripWebhookSecrets, timeWindowHoursValid } from "./workflowModel";
import { confirmAction } from "@/components/app/confirm";
import { useTranslation } from "@/i18n/react";

export const COMMON_TIME_ZONES = [
  "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/London", "Europe/Berlin", "Europe/Rome",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC",
];

/** Left-hand rail of the builder (Issues, Search, Version history, Shortcuts). */
export function LeftRail({ active, onSelect, issueCount }) {
  const { t } = useTranslation("automation");
  const items = [
    { id: "issues", label: t("builder.rail.issues"), icon: <AlertTriangle aria-hidden="true" className="h-5 w-5" />, badge: issueCount },
    { id: "search", label: t("builder.rail.search"), icon: <Search aria-hidden="true" className="h-5 w-5" /> },
    { id: "history", label: t("builder.rail.history"), icon: <History aria-hidden="true" className="h-5 w-5" /> },
    { id: "shortcuts", label: t("builder.rail.shortcuts"), icon: <Keyboard aria-hidden="true" className="h-5 w-5" /> },
  ];
  return (
    <nav aria-label={t("builder.rail.tools")} className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1 py-3">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          title={i.label}
          aria-label={i.label}
          aria-pressed={active === i.id}
          onClick={() => onSelect(active === i.id ? null : i.id)}
          className={cn("relative rounded-lg p-2.5 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink", active === i.id && "bg-surface-3 text-ink", i.id === "issues" && i.badge > 0 && active !== i.id && "text-amber-400")}
        >
          {i.icon}
          {i.badge > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-semibold text-white">{i.badge}</span>}
        </button>
      ))}
    </nav>
  );
}

/** warnings: plain sentences about things that aren't set up yet; they don't stop anyone publishing. */
export function IssuesPanel({ issues, warnings = [], onClose, onPick }) {
  const { t } = useTranslation("automation");
  return (
    <PanelShell title={t("builder.rail.issues")} subtitle={issues.length ? t("builder.issues.fix") : undefined} onClose={onClose}>
      {issues.length === 0 ? (
        <p className="rounded-lg bg-emerald-500/10 p-4 text-sm text-emerald-300">{t("builder.issues.none")}</p>
      ) : (
        <ul className="space-y-2">
          {issues.map((i, n) => (
            <li key={n}>
              <button type="button" disabled={!i.id} onClick={() => i.id && onPick(i)} className="flex w-full items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-left text-sm text-amber-300 enabled:hover:bg-amber-500/15">
                <AlertTriangle aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" /> <span>{i.message}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {warnings.length > 0 && (
        <section className="mt-5">
          <h3 className="mb-2 text-sm font-semibold text-ink">{t("builder.issues.warnings")}</h3>
          <ul className="space-y-2">
            {warnings.map((w) => <li key={w} className="rounded-lg border border-line bg-surface-2 p-3 text-sm text-ink-2">{w}</li>)}
          </ul>
        </section>
      )}
    </PanelShell>
  );
}

export function SearchPanel({ workflow, lookups, onClose, onPick, onHighlight }) {
  const { t } = useTranslation("automation");
  const [q, setQ] = useState("");
  const names = { sms: Object.fromEntries(lookups.smsTemplates.map((tpl) => [tpl.id, tpl.name])), email: Object.fromEntries(lookups.emailTemplates.map((tpl) => [tpl.id, tpl.name])), workflows: Object.fromEntries((lookups.workflows || []).map((w) => [w.id, w.name])), campaigns: Object.fromEntries((lookups.campaigns || []).map((c) => [c.id, c.name])) };
  const needle = q.trim().toLowerCase();
  const rows = [
    ...(workflow.triggers || []).map((trg) => ({ kind: "trigger", id: trg.id, title: TRIGGER_BY_TYPE[trg.type]?.label || trg.type, sub: t("builder.search.trigger"), icon: TRIGGER_BY_TYPE[trg.type]?.icon })),
    ...flattenSteps(workflow.steps || []).map((s) => ({ kind: "step", id: s.id, title: stepLabel(s), sub: describeStep(s, names), icon: STEP_BY_TYPE[s.type || s.kind]?.icon })),
  ].filter((r) => !needle || `${r.title} ${r.sub}`.toLowerCase().includes(needle));

  useEffect(() => { onHighlight(needle ? new Set(rows.map((r) => r.id)) : new Set()); return () => onHighlight(new Set()); }, [needle, workflow]);

  return (
    <PanelShell title={t("builder.rail.search")} subtitle={t("builder.search.subtitle")} onClose={onClose}>
      <TextInput autoFocus placeholder={t("builder.search.placeholder")} value={q} onChange={(e) => setQ(e.target.value)} className="mb-4" />
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-ink-3">{needle ? t("builder.panel.noMatch", { q }) : t("builder.search.empty")}</p> : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPick({ kind: r.kind, id: r.id })} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2">
                <StepIcon name={r.icon} className="h-4 w-4 shrink-0 text-ink-3" />
                <span className="min-w-0"><span className="block truncate text-sm font-medium text-ink">{r.title}</span><span className="block truncate text-xs text-ink-3">{r.sub}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PanelShell>
  );
}

/**
 * Saved snapshots of the workflow. Created when publishing, or with "Save version". Restoring is undoable.
 * canEdit: may save / restore versions; canDelete: may delete them (the same rule as deleting workflows).
 */
export function VersionPanel({ accountId, workflow, onClose, onRestore, refreshKey, canEdit = true, canDelete = true }) {
  const { t } = useTranslation("automation");
  const [versions, setVersions] = useState(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("");

  const load = useCallback(async () => {
    try {
      // Firestore, or the VPS API for a sub-account on the VPS (src/lib/workflowsStore.js)
      const list = await listWorkflowVersions(accountId, workflow.id);
      setVersions([...list].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))));
    } catch (err) {
      console.error(err);
      setVersions([]);
      toast.error(t("builder.versions.loadFailed"));
    }
  }, [accountId, workflow.id]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const saveNow = async () => {
    setBusy(true);
    try {
      await saveVersion(accountId, workflow, label.trim() || t("builder.versions.manualSave"));
      setLabel("");
      toast.success(t("builder.versions.saved"));
      await load();
    } catch (err) { console.error(err); toast.error(err?.code === "permission-denied" ? t("builder.versions.noSavePermission") : t("builder.versions.saveFailed")); } finally { setBusy(false); }
  };

  const remove = async (v) => {
    if (!(await confirmAction({ title: t("builder.versions.deleteTitle"), description: t("builder.versions.deleteBody"), confirmText: t("builder.versions.deleteConfirm") }))) return;
    try { await deleteWorkflowVersion(accountId, workflow.id, v.id); await load(); } catch (err) { toast.error(err?.code === "permission-denied" ? t("builder.versions.noDeletePermission") : t("builder.versions.deleteFailed")); }
  };

  return (
    <PanelShell title={t("builder.rail.history")} subtitle={t("builder.versions.subtitle")} onClose={onClose}>
      {canEdit ? (
        <div className="mb-5 flex gap-2">
          <TextInput placeholder={t("builder.versions.namePlaceholder")} aria-label={t("builder.versions.name")} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
          <button type="button" disabled={busy} onClick={saveNow} className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-[13px] font-medium text-white hover:bg-[#3b76f6] transition-colors disabled:opacity-50"><Save aria-hidden="true" className="h-4 w-4" /> {t("builder.versions.save")}</button>
        </div>
      ) : (
        <p className="mb-5 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-3">{t("builder.versions.viewOnly")}</p>
      )}
      {!versions ? <div className="py-8 text-center"><Loader2 aria-hidden="true" className="mx-auto h-5 w-5 animate-spin text-ink-3" /></div> : versions.length === 0 ? <p className="text-sm text-ink-3">{t("builder.versions.none")}</p> : (
        <ul className="space-y-2">
          {versions.map((v) => (
            <li key={v.id} className="rounded-lg border border-line p-3">
              <p className="text-sm font-medium text-ink">{v.label}</p>
              <p className="text-xs text-ink-3">{formatDateTime(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ""} · {t("builder.versions.topSteps", { count: (v.steps || []).length })}</p>
              {(canEdit || canDelete) && (
                <div className="mt-2 flex gap-3 text-sm font-medium">
                  {canEdit && <button type="button" onClick={async () => { if (await confirmAction({ title: t("builder.versions.restoreTitle"), description: t("builder.versions.restoreBody"), confirmText: t("builder.versions.restoreConfirm"), tone: "default" })) onRestore(v); }} className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" /> {t("builder.versions.restore")}</button>}
                  {canDelete && <button type="button" onClick={() => remove(v)} className="inline-flex items-center gap-1 text-ink-3 hover:text-red-400"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> {t("builder.versions.delete")}</button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </PanelShell>
  );
}

/** Snapshot of a workflow's content. Webhook secrets are never stored in a version (restoring keeps the current URL). */
export async function saveVersion(accountId, workflow, label) {
  // VPS: the server snapshots the stored workflow (the builder autosaves first) under this label
  await addWorkflowVersion(accountId, workflow.id, {
    sub_account_id: accountId,
    automation_id: workflow.id,
    label,
    name: workflow.name || "",
    triggers: stripWebhookSecrets(workflow.triggers || []),
    steps: workflow.steps || [],
    settings: workflow.settings || {},
    notes: workflow.notes || [],
    created_by: auth.currentUser?.email || "",
    created_by_uid: auth.currentUser?.uid || "",
    created_at: new Date().toISOString(),
  });
}

export function ShortcutsDialog({ onClose }) {
  const { t } = useTranslation("automation");
  const rows = [
    [t("builder.keys.undo.k"), t("builder.keys.undo.v")],
    [t("builder.keys.redo.k"), t("builder.keys.redo.v")],
    [t("builder.keys.esc.k"), t("builder.keys.esc.v")],
    [t("builder.keys.rename.k"), t("builder.keys.rename.v")],
    [t("builder.keys.pan.k"), t("builder.keys.pan.v")],
    [t("builder.keys.wheel.k"), t("builder.keys.wheel.v")],
    [t("builder.keys.zoomCursor.k"), t("builder.keys.zoomCursor.v")],
    [t("builder.keys.zoom.k"), t("builder.keys.zoom.v")],
    [t("builder.keys.reset.k"), t("builder.keys.reset.v")],
    [t("builder.keys.fit.k"), t("builder.keys.fit.v")],
    [t("builder.keys.move.k"), t("builder.keys.move.v")],
    [t("builder.keys.dropAdd.k"), t("builder.keys.dropAdd.v")],
    [t("builder.keys.delete.k"), t("builder.keys.delete.v")],
    [t("builder.keys.dup.k"), t("builder.keys.dup.v")],
    [t("builder.keys.copy.k"), t("builder.keys.copy.v")],
    [t("builder.keys.note.k"), t("builder.keys.note.v")],
  ];
  useEffect(() => { const esc = (e) => e.key === "Escape" && onClose(); document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-surface-2/40 p-4" role="dialog" aria-modal="true" aria-label={t("builder.rail.shortcuts")} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-md rounded-xl bg-surface-1 p-5">
        <h2 className="mb-3 text-[15px] font-semibold text-ink">{t("builder.keys.title")}</h2>
        <dl className="divide-y divide-line text-sm">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="font-mono text-xs text-ink-2">{k}</dt><dd className="text-ink-2">{v}</dd></div>)}</dl>
        <div className="mt-4 text-right"><button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm font-medium text-ink-2 hover:bg-surface-3">{t("builder.keys.close")}</button></div>
      </div>
    </div>
  );
}

/**
 * Settings → Time window (business hours). The end may be earlier than the start (an overnight window). New windows
 * use the sub-account's time zone (accountTimezone) unless someone picked another one.
 */
export function TimeWindowSettings({ settings, onChange, accountTimezone = "", readOnly = false }) {
  const { t } = useTranslation("automation");
  const dayLabels = [t("builder.time.sun"), t("builder.time.mon"), t("builder.time.tue"), t("builder.time.wed"), t("builder.time.thu"), t("builder.time.fri"), t("builder.time.sat")];
  const accountTz = accountTimezone && isValidTimeZone(accountTimezone) ? accountTimezone : "";
  const tw = settings.time_window || { enabled: false, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", timezone: accountTz || "UTC" };
  const set = (patch) => onChange({ time_window: { ...tw, ...patch } });
  const zones = Array.from(new Set([tw.timezone, accountTz, ...COMMON_TIME_ZONES].filter(Boolean)));
  const badHours = !timeWindowHoursValid(tw);
  const bad = tw.enabled && (!tw.days?.length || badHours || !isValidTimeZone(tw.timezone));
  const enable = (on) => set({ enabled: on, ...(on && !tw.timezone_chosen && accountTz ? { timezone: accountTz } : {}) });
  return (
    <fieldset disabled={readOnly} className="m-0 min-w-0 border-0 p-0">
      <div className="flex items-start justify-between gap-6">
        <div>
          <p className="text-sm font-medium text-ink">{t("builder.time.title")}</p>
          <p className="mt-0.5 text-sm text-ink-3">{t("builder.time.body")}</p>
        </div>
        <label className="relative inline-flex cursor-pointer items-center">
          <input type="checkbox" className="peer sr-only" checked={Boolean(tw.enabled)} onChange={(e) => enable(e.target.checked)} aria-label={t("builder.time.enable")} />
          <span className="h-6 w-11 rounded-full bg-line-2 transition peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary/50" />
          <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-surface-1 shadow transition peer-checked:translate-x-5" />
        </label>
      </div>
      {tw.enabled && (
        <div className="mt-4 space-y-4 rounded-lg border border-line bg-surface-2/60 p-4">
          <div>
            <span className="mb-1.5 block text-[13px] font-medium text-ink-2">{t("builder.time.days")}</span>
            <div className="flex flex-wrap gap-2">
              {dayLabels.map((d, i) => {
                const on = (tw.days || []).includes(i);
                return <button key={d} type="button" aria-pressed={on} onClick={() => set({ days: on ? tw.days.filter((x) => x !== i) : [...(tw.days || []), i].sort() })} className={cn("rounded-md border px-3 py-1.5 text-sm font-medium", on ? "border-line-2 bg-surface-4 text-ink" : "border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-2")}>{d}</button>;
              })}
            </div>
          </div>
          <div className="flex gap-3">
            <Field label={t("builder.time.from")} className="w-1/2"><TextInput type="time" value={tw.start || ""} onChange={(e) => set({ start: e.target.value })} /></Field>
            <Field label={t("builder.time.until")} className="w-1/2"><TextInput type="time" value={tw.end || ""} onChange={(e) => set({ end: e.target.value })} /></Field>
          </div>
          {isOvernightWindow(tw) && <p className="text-xs text-ink-3">{t("builder.time.overnight", { start: tw.start, end: tw.end })}</p>}
          <Field label={t("builder.time.zone")} hint={accountTz && tw.timezone !== accountTz ? t("builder.time.accountZone", { tz: accountTz }) : undefined}>
            <NativeSelect value={tw.timezone} onChange={(e) => set({ timezone: e.target.value, timezone_chosen: true })}>
              {zones.map((z) => <option key={z} value={z}>{z}{z === accountTz ? ` (${t("builder.time.subAccount")})` : ""}</option>)}
            </NativeSelect>
          </Field>
          {bad && <p className="text-sm text-amber-300">{t("builder.time.bad")}</p>}
        </div>
      )}
    </fieldset>
  );
}
