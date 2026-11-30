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

export const COMMON_TIME_ZONES = [
  "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/London", "Europe/Berlin", "Europe/Rome",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC",
];
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Left-hand rail of the builder (Issues, Search, Version history, Shortcuts). */
export function LeftRail({ active, onSelect, issueCount }) {
  const items = [
    { id: "issues", label: "Issues", icon: <AlertTriangle aria-hidden="true" className="h-5 w-5" />, badge: issueCount },
    { id: "search", label: "Search steps", icon: <Search aria-hidden="true" className="h-5 w-5" /> },
    { id: "history", label: "Version history", icon: <History aria-hidden="true" className="h-5 w-5" /> },
    { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard aria-hidden="true" className="h-5 w-5" /> },
  ];
  return (
    <nav aria-label="Builder tools" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-line bg-surface-1 py-3">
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

export function IssuesPanel({ issues, onClose, onPick }) {
  return (
    <PanelShell title="Issues" subtitle={issues.length ? "Fix these before publishing." : undefined} onClose={onClose}>
      {issues.length === 0 ? (
        <p className="rounded-lg bg-emerald-500/10 p-4 text-sm text-emerald-300">No issues found. This workflow is ready to publish.</p>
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
    </PanelShell>
  );
}

export function SearchPanel({ workflow, lookups, onClose, onPick, onHighlight }) {
  const [q, setQ] = useState("");
  const names = { sms: Object.fromEntries(lookups.smsTemplates.map((t) => [t.id, t.name])), email: Object.fromEntries(lookups.emailTemplates.map((t) => [t.id, t.name])), workflows: Object.fromEntries((lookups.workflows || []).map((w) => [w.id, w.name])), campaigns: Object.fromEntries((lookups.campaigns || []).map((c) => [c.id, c.name])) };
  const needle = q.trim().toLowerCase();
  const rows = [
    ...(workflow.triggers || []).map((t) => ({ kind: "trigger", id: t.id, title: TRIGGER_BY_TYPE[t.type]?.label || t.type, sub: "Trigger", icon: TRIGGER_BY_TYPE[t.type]?.icon })),
    ...flattenSteps(workflow.steps || []).map((s) => ({ kind: "step", id: s.id, title: stepLabel(s), sub: describeStep(s, names), icon: STEP_BY_TYPE[s.type || s.kind]?.icon })),
  ].filter((r) => !needle || `${r.title} ${r.sub}`.toLowerCase().includes(needle));

  useEffect(() => { onHighlight(needle ? new Set(rows.map((r) => r.id)) : new Set()); return () => onHighlight(new Set()); }, [needle, workflow]);

  return (
    <PanelShell title="Search steps" subtitle="Find a trigger or action in this workflow." onClose={onClose}>
      <TextInput autoFocus placeholder="Search by name, tag, template…" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4" />
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-ink-3">{needle ? `Nothing matches “${q}”.` : "This workflow is empty."}</p> : (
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
      toast.error("Could not load version history.");
    }
  }, [accountId, workflow.id]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const saveNow = async () => {
    setBusy(true);
    try {
      await saveVersion(accountId, workflow, label.trim() || "Manual save");
      setLabel("");
      toast.success("Version saved");
      await load();
    } catch (err) { console.error(err); toast.error(err?.code === "permission-denied" ? "You don't have permission to save versions." : "Could not save the version."); } finally { setBusy(false); }
  };

  const remove = async (v) => {
    if (!(await confirmAction({ title: "Delete this saved version?", description: "The saved version is permanently deleted. The current workflow is not affected.", confirmText: "Delete Version" }))) return;
    try { await deleteWorkflowVersion(accountId, workflow.id, v.id); await load(); } catch (err) { toast.error(err?.code === "permission-denied" ? "You don't have permission to delete versions." : "Could not delete the version."); }
  };

  return (
    <PanelShell title="Version history" subtitle="Snapshots of triggers, steps and settings." onClose={onClose}>
      {canEdit ? (
        <div className="mb-5 flex gap-2">
          <TextInput placeholder="Version name (optional)" aria-label="Version name" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
          <button type="button" disabled={busy} onClick={saveNow} className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-[13px] font-medium text-white hover:bg-[#3b76f6] transition-colors disabled:opacity-50"><Save aria-hidden="true" className="h-4 w-4" /> Save</button>
        </div>
      ) : (
        <p className="mb-5 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-3">View only. You can look at saved versions but not save or restore them.</p>
      )}
      {!versions ? <div className="py-8 text-center"><Loader2 aria-hidden="true" className="mx-auto h-5 w-5 animate-spin text-ink-3" /></div> : versions.length === 0 ? <p className="text-sm text-ink-3">No versions yet. One is saved automatically every time you publish.</p> : (
        <ul className="space-y-2">
          {versions.map((v) => (
            <li key={v.id} className="rounded-lg border border-line p-3">
              <p className="text-sm font-medium text-ink">{v.label}</p>
              <p className="text-xs text-ink-3">{formatDateTime(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ""} · {(v.steps || []).length} top-level step{(v.steps || []).length === 1 ? "" : "s"}</p>
              {(canEdit || canDelete) && (
                <div className="mt-2 flex gap-3 text-sm font-medium">
                  {canEdit && <button type="button" onClick={async () => { if (await confirmAction({ title: "Restore this version?", description: "The current workflow is replaced with this version (the inbound webhook keeps its current URL). On a published workflow it becomes an unpublished change. You can undo it with Ctrl+Z.", confirmText: "Restore Version", tone: "default" })) onRestore(v); }} className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300"><RotateCcw aria-hidden="true" className="h-3.5 w-3.5" /> Restore</button>}
                  {canDelete && <button type="button" onClick={() => remove(v)} className="inline-flex items-center gap-1 text-ink-3 hover:text-red-400"><Trash2 aria-hidden="true" className="h-3.5 w-3.5" /> Delete</button>}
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
  const rows = [
    ["Ctrl / ⌘ + Z", "Undo"], ["Ctrl / ⌘ + Shift + Z, or Ctrl + Y", "Redo"], ["Esc", "Close the side panel"],
    ["Enter (in the name box)", "Finish renaming"],
    ["Drag the background / Space + drag / middle button", "Pan the canvas"], ["Mouse wheel or trackpad scroll", "Pan up / down (Shift = sideways)"],
    ["Ctrl / ⌘ + wheel, or pinch", "Zoom toward the cursor"], ["+  /  -", "Zoom in / out"], ["0", "Reset to 100%"], ["1", "Fit the whole workflow on screen"],
    ["Drag a step by its card", "Move it (also into If / Else branches)"], ["Drag an action from the Add panel", "Create it where you drop it"],
    ["Delete / Backspace", "Delete the selected step (while the canvas has focus)"], ["Ctrl / ⌘ + D", "Duplicate the selected step"], ["Ctrl / ⌘ + C, then V", "Copy and paste a step"],
    ["Add note (top right)", "Put a sticky note on the canvas - notes never run"],
  ];
  useEffect(() => { const esc = (e) => e.key === "Escape" && onClose(); document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-surface-2/40 p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-md rounded-xl bg-surface-1 p-5">
        <h2 className="mb-3 text-[15px] font-semibold text-ink">Keyboard Shortcuts</h2>
        <dl className="divide-y divide-line text-sm">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="font-mono text-xs text-ink-2">{k}</dt><dd className="text-ink-2">{v}</dd></div>)}</dl>
        <div className="mt-4 text-right"><button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm font-medium text-ink-2 hover:bg-surface-3">Close</button></div>
      </div>
    </div>
  );
}

/**
 * Settings → Time window (business hours). The end may be earlier than the start (an overnight window). New windows
 * use the sub-account's time zone (accountTimezone) unless someone picked another one.
 */
export function TimeWindowSettings({ settings, onChange, accountTimezone = "", readOnly = false }) {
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
          <p className="text-sm font-medium text-ink">Time window</p>
          <p className="mt-0.5 text-sm text-ink-3">Only run actions during business hours. A contact who reaches an action outside the window waits there until it opens - no messages at 3 a.m.</p>
        </div>
        <label className="relative inline-flex cursor-pointer items-center">
          <input type="checkbox" className="peer sr-only" checked={Boolean(tw.enabled)} onChange={(e) => enable(e.target.checked)} aria-label="Enable time window" />
          <span className="h-6 w-11 rounded-full bg-line-2 transition peer-checked:bg-primary peer-focus-visible:ring-2 peer-focus-visible:ring-primary/50" />
          <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-surface-1 shadow transition peer-checked:translate-x-5" />
        </label>
      </div>
      {tw.enabled && (
        <div className="mt-4 space-y-4 rounded-lg border border-line bg-surface-2/60 p-4">
          <div>
            <span className="mb-1.5 block text-[13px] font-medium text-ink-2">Days</span>
            <div className="flex flex-wrap gap-2">
              {DAY_LABELS.map((d, i) => {
                const on = (tw.days || []).includes(i);
                return <button key={d} type="button" aria-pressed={on} onClick={() => set({ days: on ? tw.days.filter((x) => x !== i) : [...(tw.days || []), i].sort() })} className={cn("rounded-md border px-3 py-1.5 text-sm font-medium", on ? "border-line-2 bg-surface-4 text-ink" : "border-line-2 bg-surface-1 text-ink-2 hover:bg-surface-2")}>{d}</button>;
              })}
            </div>
          </div>
          <div className="flex gap-3">
            <Field label="From" className="w-1/2"><TextInput type="time" value={tw.start || ""} onChange={(e) => set({ start: e.target.value })} /></Field>
            <Field label="Until" className="w-1/2"><TextInput type="time" value={tw.end || ""} onChange={(e) => set({ end: e.target.value })} /></Field>
          </div>
          {isOvernightWindow(tw) && <p className="text-xs text-ink-3">Overnight window: from {tw.start} until {tw.end} the next morning. The days are the days the window opens.</p>}
          <Field label="Time zone" hint={accountTz && tw.timezone !== accountTz ? `The sub-account's time zone is ${accountTz}.` : undefined}>
            <NativeSelect value={tw.timezone} onChange={(e) => set({ timezone: e.target.value, timezone_chosen: true })}>
              {zones.map((z) => <option key={z} value={z}>{z}{z === accountTz ? " (sub-account)" : ""}</option>)}
            </NativeSelect>
          </Field>
          {bad && <p className="text-sm text-amber-300">Choose at least one day, and a start and end time that are not the same.</p>}
        </div>
      )}
    </fieldset>
  );
}
