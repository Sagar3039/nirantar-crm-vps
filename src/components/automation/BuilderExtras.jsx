import { useCallback, useEffect, useState } from "react";
import { addDoc, collection, deleteDoc, doc, getDocs, query, where } from "firebase/firestore";
import { AlertTriangle, History, Loader2, Search, Keyboard, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { auth, db } from "@/lib/firebase";
import { cn } from "@/lib/utils";
import { PanelShell } from "./panels";
import { Field, NativeSelect, StepIcon, TextInput, formatDateTime } from "./ui";
import { STEP_BY_TYPE, TRIGGER_BY_TYPE, flattenSteps, isValidTimeZone, stepLabel, describeStep } from "./workflowModel";

export const COMMON_TIME_ZONES = [
  "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Australia/Sydney", "Europe/London", "Europe/Berlin", "Europe/Rome",
  "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "UTC",
];
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Left-hand rail of the builder (Issues, Search, Version history, Shortcuts). */
export function LeftRail({ active, onSelect, issueCount }) {
  const items = [
    { id: "issues", label: "Issues", icon: <AlertTriangle className="h-5 w-5" />, badge: issueCount },
    { id: "search", label: "Search steps", icon: <Search className="h-5 w-5" /> },
    { id: "history", label: "Version history", icon: <History className="h-5 w-5" /> },
    { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard className="h-5 w-5" /> },
  ];
  return (
    <nav aria-label="Builder tools" className="flex w-14 shrink-0 flex-col items-center gap-1 border-r border-slate-200 bg-white py-3">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          title={i.label}
          aria-label={i.label}
          aria-pressed={active === i.id}
          onClick={() => onSelect(active === i.id ? null : i.id)}
          className={cn("relative rounded-lg p-2.5 text-slate-500 hover:bg-slate-100", active === i.id && "bg-blue-50 text-blue-600", i.id === "issues" && i.badge > 0 && active !== i.id && "text-amber-600")}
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
        <p className="rounded-lg bg-emerald-50 p-4 text-sm text-emerald-800">No issues found. This workflow is ready to publish.</p>
      ) : (
        <ul className="space-y-2">
          {issues.map((i, n) => (
            <li key={n}>
              <button type="button" disabled={!i.id} onClick={() => i.id && onPick(i)} className="flex w-full items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-left text-sm text-amber-900 enabled:hover:bg-amber-100">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> <span>{i.message}</span>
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
  const names = { sms: Object.fromEntries(lookups.smsTemplates.map((t) => [t.id, t.name])), email: Object.fromEntries(lookups.emailTemplates.map((t) => [t.id, t.name])), workflows: Object.fromEntries((lookups.workflows || []).map((w) => [w.id, w.name])) };
  const needle = q.trim().toLowerCase();
  const rows = [
    ...(workflow.triggers || []).map((t) => ({ kind: "trigger", id: t.id, title: TRIGGER_BY_TYPE[t.type]?.label || t.type, sub: "Trigger", icon: TRIGGER_BY_TYPE[t.type]?.icon })),
    ...flattenSteps(workflow.steps || []).map((s) => ({ kind: "step", id: s.id, title: stepLabel(s), sub: describeStep(s, names), icon: STEP_BY_TYPE[s.type || s.kind]?.icon })),
  ].filter((r) => !needle || `${r.title} ${r.sub}`.toLowerCase().includes(needle));

  useEffect(() => { onHighlight(needle ? new Set(rows.map((r) => r.id)) : new Set()); return () => onHighlight(new Set()); }, [needle, workflow]);

  return (
    <PanelShell title="Search steps" subtitle="Find a trigger or action in this workflow." onClose={onClose}>
      <TextInput autoFocus placeholder="Search by name, tag, template…" value={q} onChange={(e) => setQ(e.target.value)} className="mb-4" />
      {rows.length === 0 ? <p className="py-6 text-center text-sm text-slate-500">{needle ? `Nothing matches “${q}”.` : "This workflow is empty."}</p> : (
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onPick({ kind: r.kind, id: r.id })} className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-blue-50/60">
                <StepIcon name={r.icon} className="h-4 w-4 shrink-0 text-slate-500" />
                <span className="min-w-0"><span className="block truncate text-sm font-medium text-slate-900">{r.title}</span><span className="block truncate text-xs text-slate-500">{r.sub}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </PanelShell>
  );
}

/** Saved snapshots of the workflow. Created when publishing, or with "Save version". Restoring is undoable. */
export function VersionPanel({ accountId, workflow, onClose, onRestore, refreshKey }) {
  const [versions, setVersions] = useState(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState("");

  const load = useCallback(async () => {
    try {
      const snap = await getDocs(query(collection(db, "AutomationVersion"), where("sub_account_id", "==", accountId), where("automation_id", "==", workflow.id)));
      setVersions(snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))));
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
    } catch (err) { console.error(err); toast.error("Could not save the version."); } finally { setBusy(false); }
  };

  const remove = async (v) => {
    if (!window.confirm("Delete this saved version?")) return;
    try { await deleteDoc(doc(db, "AutomationVersion", v.id)); await load(); } catch { toast.error("Could not delete the version."); }
  };

  return (
    <PanelShell title="Version history" subtitle="Snapshots of triggers, steps and settings." onClose={onClose}>
      <div className="mb-5 flex gap-2">
        <TextInput placeholder="Version name (optional)" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} />
        <button type="button" disabled={busy} onClick={saveNow} className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"><Save className="h-4 w-4" /> Save</button>
      </div>
      {!versions ? <div className="py-8 text-center"><Loader2 className="mx-auto h-5 w-5 animate-spin text-slate-400" /></div> : versions.length === 0 ? <p className="text-sm text-slate-500">No versions yet. One is saved automatically every time you publish.</p> : (
        <ul className="space-y-2">
          {versions.map((v) => (
            <li key={v.id} className="rounded-lg border border-slate-200 p-3">
              <p className="text-sm font-medium text-slate-900">{v.label}</p>
              <p className="text-xs text-slate-500">{formatDateTime(v.created_at)}{v.created_by ? ` · ${v.created_by}` : ""} · {(v.steps || []).length} top-level step{(v.steps || []).length === 1 ? "" : "s"}</p>
              <div className="mt-2 flex gap-3 text-sm font-medium">
                <button type="button" onClick={() => { if (window.confirm("Replace the current workflow with this version? You can undo it with Ctrl+Z.")) onRestore(v); }} className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-700"><RotateCcw className="h-3.5 w-3.5" /> Restore</button>
                <button type="button" onClick={() => remove(v)} className="inline-flex items-center gap-1 text-slate-500 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /> Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </PanelShell>
  );
}

export async function saveVersion(accountId, workflow, label) {
  await addDoc(collection(db, "AutomationVersion"), {
    sub_account_id: accountId,
    automation_id: workflow.id,
    label,
    name: workflow.name,
    triggers: workflow.triggers,
    steps: workflow.steps,
    settings: workflow.settings || {},
    created_by: auth.currentUser?.email || "",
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
    ["Delete / Backspace", "Delete the selected step"], ["Ctrl / ⌘ + D", "Duplicate the selected step"], ["Ctrl / ⌘ + C, then V", "Copy and paste a step"],
  ];
  useEffect(() => { const esc = (e) => e.key === "Escape" && onClose(); document.addEventListener("keydown", esc); return () => document.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/40 p-4" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-lg font-semibold text-slate-900">Keyboard shortcuts</h2>
        <dl className="divide-y divide-slate-100 text-sm">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2"><dt className="font-mono text-xs text-slate-700">{k}</dt><dd className="text-slate-600">{v}</dd></div>)}</dl>
        <div className="mt-4 text-right"><button type="button" onClick={onClose} className="rounded-md px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100">Close</button></div>
      </div>
    </div>
  );
}

/** Settings → Time window (business hours). */
export function TimeWindowSettings({ settings, onChange }) {
  const tw = settings.time_window || { enabled: false, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00", timezone: "UTC" };
  const set = (patch) => onChange({ time_window: { ...tw, ...patch } });
  const zones = Array.from(new Set([tw.timezone, ...COMMON_TIME_ZONES].filter(Boolean)));
  const bad = tw.enabled && (!tw.days?.length || !(tw.start < tw.end) || !isValidTimeZone(tw.timezone));
  return (
    <div>
      <div className="flex items-start justify-between gap-6">
        <div>
          <p className="text-sm font-medium text-slate-900">Time window</p>
          <p className="mt-0.5 text-sm text-slate-500">Only run actions during business hours. A contact who reaches an action outside the window waits there until it opens - no messages at 3 a.m.</p>
        </div>
        <label className="relative inline-flex cursor-pointer items-center">
          <input type="checkbox" className="peer sr-only" checked={Boolean(tw.enabled)} onChange={(e) => set({ enabled: e.target.checked })} aria-label="Enable time window" />
          <span className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-blue-600 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-500/40" />
          <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
        </label>
      </div>
      {tw.enabled && (
        <div className="mt-4 space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
          <div>
            <span className="mb-1.5 block text-[13px] font-medium text-slate-700">Days</span>
            <div className="flex flex-wrap gap-2">
              {DAY_LABELS.map((d, i) => {
                const on = (tw.days || []).includes(i);
                return <button key={d} type="button" aria-pressed={on} onClick={() => set({ days: on ? tw.days.filter((x) => x !== i) : [...(tw.days || []), i].sort() })} className={cn("rounded-md border px-3 py-1.5 text-sm font-medium", on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50")}>{d}</button>;
              })}
            </div>
          </div>
          <div className="flex gap-3">
            <Field label="From" className="w-1/2"><TextInput type="time" value={tw.start} onChange={(e) => set({ start: e.target.value })} /></Field>
            <Field label="Until" className="w-1/2"><TextInput type="time" value={tw.end} onChange={(e) => set({ end: e.target.value })} /></Field>
          </div>
          <Field label="Time zone">
            <NativeSelect value={tw.timezone} onChange={(e) => set({ timezone: e.target.value })}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</NativeSelect>
          </Field>
          {bad && <p className="text-sm text-amber-700">Choose at least one day, and make the start time earlier than the end time.</p>}
        </div>
      )}
    </div>
  );
}
