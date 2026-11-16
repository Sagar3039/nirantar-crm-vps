import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import {
  AlertTriangle, ArrowLeft, Check, Cloud, CloudOff, FlaskConical, Loader2, Minus, Pencil, Redo2, Undo2,
} from "lucide-react";
import { toast } from "sonner";
import app, { db, functions } from "@/lib/firebase";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import CanvasSurface from "@/components/automation/CanvasSurface";
import { EnrollmentHistory, ExecutionLogs } from "@/components/automation/RunsViews";
import { IssuesPanel, LeftRail, SearchPanel, ShortcutsDialog, TimeWindowSettings, VersionPanel, saveVersion } from "@/components/automation/BuilderExtras";
import { StepConfig, StepPicker, TriggerConfig, TriggerPicker } from "@/components/automation/panels";
import { Field, StatusPill, TextArea, TextInput, NativeSelect } from "@/components/automation/ui";
import { useWorkflowLookups } from "@/components/automation/useWorkflowLookups";
import {
  cloneStep, countSteps, createStep, createTrigger, findStep, flattenSteps, insertStep, isPublished, locateStep, moveStep, removeStep, statusLabel, stepLabel,
  triggerTypesOf, updateStep, upgradeLegacyWorkflow, validateWorkflow,
} from "@/components/automation/workflowModel";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { getScopedUser, hasSubPermission } from "@/lib/permissions";

const AUTOSAVE_MS = 1000;
const HISTORY_LIMIT = 60;
const TABS = [
  { id: "builder", label: "Builder" },
  { id: "settings", label: "Settings" },
  { id: "enrollment", label: "Enrollment history" },
  { id: "logs", label: "Execution logs" },
];

function functionsBaseUrl() {
  const projectId = app.options.projectId;
  if (import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true") return `http://127.0.0.1:5001/${projectId}/us-central1`;
  return `https://${import.meta.env?.VITE_FUNCTIONS_REGION || "us-central1"}-${projectId}.cloudfunctions.net`;
}

/** The parts a person edits. Counters / status are owned by the backend and the publish switch, so they are never written back from here. */
const editable = (w) => ({ name: w.name, description: w.description || "", triggers: w.triggers, steps: w.steps, settings: w.settings });
const savePayload = (w) => ({
  ...editable(w),
  trigger_types: triggerTypesOf(w),
  // legacy fields are cleared so they can never run alongside the new ones
  trigger: null, actions: [], conditions: [], condition_match: "all",
  updated_at: new Date().toISOString(),
});

export default function AccountWorkflowBuilder() {
  const { accountId, workflowId } = useParams();
  const { user } = useAuth();
  const canPublish = hasSubPermission(getScopedUser(user, accountId), "automation", "publish_workflows");
  const navigate = useNavigate();
  const lookups = useWorkflowLookups(accountId);

  const [workflow, setWorkflow] = useState(null);
  const [loadState, setLoadState] = useState("loading"); // loading | ready | missing | error
  const [tab, setTab] = useState("builder");
  const [selected, setSelected] = useState(null); // { kind: "trigger" | "step", id }
  const [picker, setPicker] = useState(null); // { type: "trigger" } | { type: "step", loc }
  const [saveState, setSaveState] = useState("saved"); // saved | dirty | saving | blocked | error
  const [editingName, setEditingName] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [history, setHistory] = useState({ past: [], future: [] });
  const [rail, setRail] = useState(null); // issues | search | history
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [highlightIds, setHighlightIds] = useState(new Set());
  const [versionKey, setVersionKey] = useState(0);
  const surfaceRef = useRef(null);
  const clipboard = useRef(null); // a copied step (Ctrl+C / Ctrl+V)

  const workflowRef = useRef(null);
  const saveTimer = useRef(null);
  const saving = useRef(false);
  const pendingSave = useRef(false);
  workflowRef.current = workflow;

  // ---- load -----------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const snap = await getDoc(doc(db, "Automation", workflowId));
        if (cancelled) return;
        if (!snap.exists() || snap.data().sub_account_id !== accountId) { setLoadState("missing"); return; }
        const loaded = upgradeLegacyWorkflow({ id: snap.id, ...snap.data() });
        setWorkflow(loaded);
        setLoadState("ready");
      } catch (err) {
        console.error("Failed to load workflow:", err);
        if (!cancelled) setLoadState("error");
      }
    })();
    return () => { cancelled = true; };
  }, [accountId, workflowId]);

  const issues = useMemo(() => {
    if (!workflow || lookups.loading) return workflow ? validateWorkflow(workflow) : [];
    return validateWorkflow(workflow, {
      emailTemplateIds: new Set(lookups.emailTemplates.map((t) => t.id)),
      smsTemplateIds: new Set(lookups.smsTemplates.map((t) => t.id)),
      pipelines: lookups.pipelines,
      triggerLinkIds: new Set(lookups.triggerLinks.map((l) => l.id)),
      campaignIds: new Set((lookups.campaigns || []).map((c) => c.id)),
      workflowIds: new Set(lookups.workflows.map((w) => w.id)),
      staffEmails: lookups.staff.length ? new Set(lookups.staff.map((m) => m.email)) : undefined,
      staffIds: lookups.staff.length ? new Set(lookups.staff.map((m) => m.id)) : undefined,
    });
  }, [workflow, lookups]);
  const issuesRef = useRef(issues);
  issuesRef.current = issues;

  // ---- saving ---------------------------------------------------------------
  const save = useCallback(async () => {
    const w = workflowRef.current;
    if (!w) return true;
    if (saving.current) { pendingSave.current = true; return true; }
    // A live workflow is never saved in a broken state: contacts would hit the half-finished step.
    if (isPublished(w) && issuesRef.current.length) { setSaveState("blocked"); return false; }
    saving.current = true;
    setSaveState("saving");
    try {
      await updateDoc(doc(db, "Automation", w.id), savePayload(w));
      setSaveState(pendingSave.current ? "dirty" : "saved");
      return true;
    } catch (err) {
      console.error("Autosave failed:", err);
      setSaveState("error");
      toast.error("Could not save changes. Check your connection - we'll retry.");
      return false;
    } finally {
      saving.current = false;
      if (pendingSave.current) { pendingSave.current = false; save(); }
    }
  }, []);

  const scheduleSave = useCallback(() => {
    setSaveState("dirty");
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(save, AUTOSAVE_MS);
  }, [save]);

  const flushSave = useCallback(async () => {
    clearTimeout(saveTimer.current);
    return save();
  }, [save]);

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  useEffect(() => {
    const warn = (e) => {
      if (saveState === "dirty" || saveState === "saving" || saveState === "blocked" || saveState === "error") { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveState]);

  // When a live workflow becomes valid again, save the held-back changes.
  useEffect(() => {
    if (saveState === "blocked" && workflow && issues.length === 0) scheduleSave();
  }, [saveState, workflow, issues, scheduleSave]);

  // ---- editing (with undo / redo) -------------------------------------------
  const commit = useCallback((mutate) => {
    const current = workflowRef.current;
    if (!current) return;
    const next = mutate(current);
    if (next === current) return;
    setHistory((h) => ({ past: [...h.past.slice(-(HISTORY_LIMIT - 1)), editable(current)], future: [] }));
    setWorkflow(next);
    scheduleSave();
  }, [scheduleSave]);

  const undo = useCallback(() => {
    setHistory((h) => {
      if (!h.past.length) return h;
      const prev = h.past[h.past.length - 1];
      const current = workflowRef.current;
      setWorkflow({ ...current, ...prev });
      scheduleSave();
      return { past: h.past.slice(0, -1), future: [editable(current), ...h.future] };
    });
  }, [scheduleSave]);

  const redo = useCallback(() => {
    setHistory((h) => {
      if (!h.future.length) return h;
      const [next, ...rest] = h.future;
      const current = workflowRef.current;
      setWorkflow({ ...current, ...next });
      scheduleSave();
      return { past: [...h.past, editable(current)], future: rest };
    });
  }, [scheduleSave]);

  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
      if (e.key === "Escape" && !typing) { setPicker(null); setSelected(null); }
      if (typing || !(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      if (e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // ---- actions --------------------------------------------------------------
  const addTrigger = (type) => {
    const trigger = createTrigger(type);
    commit((w) => ({ ...w, triggers: [...w.triggers, trigger] }));
    setPicker(null);
    setSelected({ kind: "trigger", id: trigger.id });
  };

  const addStep = (type) => {
    const loc = picker?.loc;
    const step = createStep(type);
    commit((w) => ({ ...w, steps: insertStep(w.steps, loc, step) }));
    setPicker(null);
    setSelected({ kind: "step", id: step.id });
  };

  const deleteStep = async (id) => {
    const found = findStep(workflowRef.current.steps, id)?.step;
    if (found?.kind === "if_else" && countSteps([found]) > 1 && !(await confirmAction({ title: "Delete this If / Else?", description: "Every step inside its branches is deleted too. You can undo it with Ctrl+Z.", confirmText: "Delete Branch" }))) return;
    commit((w) => ({ ...w, steps: removeStep(w.steps, id) }));
    if (selected?.id === id) setSelected(null);
  };

  const duplicateStep = (id) => {
    const found = findStep(workflowRef.current.steps, id)?.step;
    if (!found) return;
    const copy = cloneStep(found);
    // insert right after the original, in the same list
    const place = (list) => {
      const idx = list.findIndex((s) => s.id === id);
      if (idx >= 0) return [...list.slice(0, idx + 1), copy, ...list.slice(idx + 1)];
      return list.map((s) => (s.kind === "if_else" ? { ...s, branches: s.branches.map((b) => ({ ...b, steps: place(b.steps) })), else_steps: place(s.else_steps) } : s));
    };
    commit((w) => ({ ...w, steps: place(w.steps) }));
    setSelected({ kind: "step", id: copy.id });
  };

  const deleteTrigger = (id) => {
    commit((w) => ({ ...w, triggers: w.triggers.filter((t) => t.id !== id) }));
    if (selected?.id === id) setSelected(null);
  };

  const rename = (name) => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== workflow.name) commit((w) => ({ ...w, name: trimmed }));
    setEditingName(false);
  };

  const togglePublish = async () => {
    if (publishing) return;
    const live = isPublished(workflow);
    if (!live && !canPublish) { toast.error("You don't have permission to publish workflows. Ask an admin."); return; }
    if (!live && issues.length) {
      setTab("builder");
      toast.error(issues[0].message, { description: issues.length > 1 ? `${issues.length - 1} more issue${issues.length > 2 ? "s" : ""} - steps marked with ⚠ need attention.` : undefined });
      const first = issues.find((i) => i.id);
      if (first) setSelected({ kind: first.scope === "trigger" ? "trigger" : "step", id: first.id });
      return;
    }
    setPublishing(true);
    try {
      if (!(await flushSave())) throw new Error("Save failed");
      const status = live ? "draft" : "active";
      await updateDoc(doc(db, "Automation", workflow.id), { status, updated_at: new Date().toISOString(), ...(live ? {} : { published_at: new Date().toISOString() }) });
      setWorkflow((w) => ({ ...w, status }));
      if (!live) saveVersion(accountId, workflowRef.current, "Published").then(() => setVersionKey((k) => k + 1)).catch(() => null);
      toast.success(live ? "Workflow unpublished. Contacts already waiting are removed when they next wake up." : "Workflow published. New events will now enroll contacts.");
    } catch (err) {
      console.error(err);
      toast.error("Could not change publish status.");
    } finally {
      setPublishing(false);
    }
  };

  const restoreVersion = (v) => {
    commit((w) => ({ ...w, name: v.name || w.name, triggers: v.triggers || [], steps: v.steps || [], settings: { ...(w.settings || {}), ...(v.settings || {}) } }));
    setSelected(null);
    toast.success("Version restored. Press Ctrl+Z to undo.");
  };

  const pickIssue = (i) => {
    if (!i.id) return;
    setPicker(null);
    setSelected({ kind: i.scope === "trigger" ? "trigger" : "step", id: i.id });
    reveal(i.id);
  };

  /** Scroll the canvas so a step is in view (used when you pick it from Issues / Search). */
  const reveal = (id) => requestAnimationFrame(() => surfaceRef.current?.revealNode(id));

  /** Drag and drop: move a step to the "+" it was dropped on. */
  const moveStepTo = (id, loc) => {
    commit((w) => {
      const next = moveStep(w.steps, id, loc);
      return next === w.steps ? w : { ...w, steps: next };
    });
    setSelected({ kind: "step", id });
    reveal(id);
  };

  /** Drag and drop from the "Add action" panel: create the step where it was dropped. */
  const insertNewAt = (type, loc) => {
    const step = createStep(type);
    commit((w) => ({ ...w, steps: insertStep(w.steps, loc, step) }));
    setPicker(null);
    setSelected({ kind: "step", id: step.id });
    reveal(step.id);
  };

  const pasteStep = () => {
    if (!clipboard.current) return;
    const copy = cloneStep(clipboard.current);
    const here = selected?.kind === "step" ? locateStep(workflowRef.current.steps, selected.id) : null;
    const loc = here ? { parentId: here.parentId, slot: here.slot, index: here.index + 1 } : { parentId: null, slot: "root", index: workflowRef.current.steps.length };
    commit((w) => ({ ...w, steps: insertStep(w.steps, loc, copy) }));
    setSelected({ kind: "step", id: copy.id });
    reveal(copy.id);
    toast.success("Step pasted");
  };

  // editing shortcuts for the selected step: Delete, Ctrl+D duplicate, Ctrl+C / Ctrl+V copy / paste
  useEffect(() => {
    const onKey = (e) => {
      if (tab !== "builder" || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable) return;
      const mod = e.ctrlKey || e.metaKey;
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && selected) {
        e.preventDefault();
        if (selected.kind === "step") deleteStep(selected.id); else deleteTrigger(selected.id);
      } else if (mod && e.key.toLowerCase() === "d" && selected?.kind === "step") {
        e.preventDefault();
        duplicateStep(selected.id);
      } else if (mod && e.key.toLowerCase() === "c" && selected?.kind === "step") {
        const step = findStep(workflowRef.current.steps, selected.id)?.step;
        if (step) { clipboard.current = JSON.parse(JSON.stringify(step)); toast.success("Step copied - Ctrl+V to paste"); }
      } else if (mod && e.key.toLowerCase() === "v" && clipboard.current) {
        e.preventDefault();
        pasteStep();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- render ---------------------------------------------------------------
  if (loadState === "loading") return <FullScreen><Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-ink-3" /></FullScreen>;
  if (loadState !== "ready") {
    return (
      <FullScreen>
        <div className="text-center">
          <p className="text-[14px] font-semibold text-ink">{loadState === "missing" ? "This workflow doesn't exist in this sub-account." : "Couldn't load this workflow."}</p>
          <button type="button" onClick={() => navigate(`/account/${accountId}/automation`)} className="mt-3 text-[13px] font-medium text-blue-400 hover:text-blue-300">Back to Workflows</button>
        </div>
      </FullScreen>
    );
  }

  const published = isPublished(workflow);
  const selectedTrigger = selected?.kind === "trigger" ? workflow.triggers.find((t) => t.id === selected.id) : null;
  const selectedStep = selected?.kind === "step" ? findStep(workflow.steps, selected.id)?.step : null;

  const panel = picker?.type === "trigger" ? <TriggerPicker onPick={addTrigger} onClose={() => setPicker(null)} />
    : picker?.type === "step" ? <StepPicker onPick={addStep} onClose={() => setPicker(null)} dragApi={{ start: (e, t, l, i) => surfaceRef.current?.startNewDrag(e, t, l, i), wasDragged: () => surfaceRef.current?.wasDragged() }} />
    : selectedTrigger ? (
      <TriggerConfig
        trigger={selectedTrigger}
        workflowId={workflow.id}
        lookups={lookups}
        functionsBaseUrl={functionsBaseUrl()}
        onChange={(t) => commit((w) => ({ ...w, triggers: w.triggers.map((x) => (x.id === t.id ? t : x)) }))}
        onDelete={() => deleteTrigger(selectedTrigger.id)}
        onClose={() => setSelected(null)}
      />
    ) : selectedStep ? (
      <StepConfig
        step={selectedStep}
        lookups={lookups}
        workflowId={workflow.id}
        allSteps={flattenSteps(workflow.steps).map((x) => ({ id: x.id, label: stepLabel(x) }))}
        onChange={(s) => commit((w) => ({ ...w, steps: updateStep(w.steps, s.id, () => s) }))}
        onDelete={() => deleteStep(selectedStep.id)}
        onClose={() => setSelected(null)}
      />
    ) : rail === "issues" ? <IssuesPanel issues={issues} onClose={() => setRail(null)} onPick={pickIssue} />
    : rail === "search" ? <SearchPanel workflow={workflow} lookups={lookups} onClose={() => setRail(null)} onPick={pickIssue} onHighlight={setHighlightIds} />
    : rail === "history" ? <VersionPanel accountId={accountId} workflow={workflow} refreshKey={versionKey} onClose={() => setRail(null)} onRestore={restoreVersion} />
    : null;

  return (
    // Fills the content area of the sub-account layout (it used to cover the whole screen), so the main sidebar stays visible.
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-canvas font-sans">
      {/* top bar */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line bg-surface-1 px-3">
        <button
          type="button"
          onClick={async () => { await flushSave(); navigate(`/account/${accountId}/automation`); }}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Workflows
        </button>
        <div className="mx-auto flex min-w-0 items-center gap-2">
          {editingName ? (
            <input
              autoFocus
              defaultValue={workflow.name}
              onBlur={(e) => rename(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEditingName(false); }}
              aria-label="Workflow name"
              className="h-8 w-72 rounded-lg border border-primary/60 bg-surface-2 px-2 text-center text-[13.5px] font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          ) : (
            <button type="button" onClick={() => setEditingName(true)} aria-label={`Rename workflow ${workflow.name}`} className="group inline-flex h-8 max-w-[420px] items-center gap-2 rounded-lg px-2 text-[13.5px] font-semibold text-ink transition-colors hover:bg-surface-3">
              <span className="truncate">{workflow.name}</span>
              <Pencil aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3 group-hover:text-ink-2" />
            </button>
          )}
        </div>
        <SaveIndicator state={saveState} onRetry={flushSave} />
        <div className="flex items-center gap-1">
          <IconButton label="Undo (Ctrl+Z)" disabled={!history.past.length} onClick={undo}><Undo2 aria-hidden="true" className="h-4 w-4" /></IconButton>
          <IconButton label="Redo (Ctrl+Shift+Z)" disabled={!history.future.length} onClick={redo}><Redo2 aria-hidden="true" className="h-4 w-4" /></IconButton>
        </div>
        <button
          type="button"
          onClick={async () => {
            if (issues.length) { toast.error(`Fix this first: ${issues[0].message}`); return; }
            if (!(await flushSave())) return;
            setTestOpen(true);
          }}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:border-[#3e3e44] hover:bg-surface-3"
        >
          <FlaskConical aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> Test Workflow
        </button>
        <div className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px]">
          <span className={cn("font-medium", published ? "text-ink-3" : "text-ink")}>Draft</span>
          <Switch checked={published} disabled={publishing} onCheckedChange={togglePublish} aria-label="Publish workflow" />
          <span className={cn("font-medium", published ? "text-emerald-300" : "text-ink-3")}>Publish</span>
        </div>
      </header>

      {/* tabs */}
      <nav className="flex h-10 shrink-0 items-end justify-center gap-1 border-b border-line bg-surface-1" aria-label="Workflow sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            aria-current={tab === t.id ? "page" : undefined}
            className={cn("relative h-10 px-3 text-[13px] font-medium transition-colors after:absolute after:inset-x-2 after:-bottom-px after:h-[2px] after:rounded-full", tab === t.id ? "text-ink after:bg-primary" : "text-ink-3 after:bg-transparent hover:text-ink-2")}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {/* body */}
      <div className="flex min-h-0 flex-1">
        {tab === "builder" && <LeftRail active={rail} onSelect={(id) => { if (id === "shortcuts") setShortcutsOpen(true); else { setSelected(null); setPicker(null); setRail(id); } }} issueCount={issues.length} />}
        <main className={cn("relative min-w-0 flex-1", tab === "builder" ? "overflow-hidden" : "overflow-auto")}>
          {tab === "builder" && (
            <>
              {published && issues.length > 0 && (
                <div role="alert" className="absolute inset-x-0 top-0 z-30 flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-amber-300">
                  <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" /> This live workflow has problems, so your latest edits are not saved yet: {issues[0].message}
                </div>
              )}
              <CanvasSurface
                ref={surfaceRef}
                resetKey={workflow.id}
                workflow={workflow}
                selected={selected}
                issues={issues}
                lookups={lookups}
                highlightIds={highlightIds}
                onBackgroundClick={() => { setSelected(null); setPicker(null); }}
                onSelect={(s) => { setPicker(null); setSelected(s); }}
                onAddTrigger={() => { setSelected(null); setPicker({ type: "trigger" }); }}
                onAddStep={(loc) => { setSelected(null); setPicker({ type: "step", loc }); }}
                onAddAtEnd={() => { setSelected(null); setRail(null); workflow.triggers.length ? setPicker({ type: "step", loc: { parentId: null, slot: "root", index: workflow.steps.length } }) : setPicker({ type: "trigger" }); }}
                onMoveStep={moveStepTo}
                onInsertNew={insertNewAt}
                onDuplicate={duplicateStep}
                onDelete={deleteStep}
                onDeleteTrigger={deleteTrigger}
              />
              {!published && issues.length > 0 && workflow.triggers.length > 0 && workflow.steps.length > 0 && (
                <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border border-line-2 bg-surface-2 px-3.5 py-1.5 text-[12px] text-ink-2">
                  {issues.length} thing{issues.length > 1 ? "s" : ""} to fix before publishing
                </p>
              )}
            </>
          )}
          {tab === "settings" && <SettingsTab workflow={workflow} commit={commit} issues={issues} />}
          {tab === "enrollment" && <EnrollmentHistory accountId={accountId} workflowId={workflow.id} workflow={workflow} />}
          {tab === "logs" && <ExecutionLogs accountId={accountId} workflowId={workflow.id} />}
        </main>
        {tab === "builder" && panel}
      </div>

      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {testOpen && <TestDialog accountId={accountId} workflow={workflow} contacts={lookups.contacts} onClose={() => setTestOpen(false)} onDone={() => setTab("logs")} />}
    </div>
  );
}

function FullScreen({ children }) {
  return <div className="flex h-full min-h-[60vh] items-center justify-center bg-canvas">{children}</div>;
}

function IconButton({ label, children, ...props }) {
  return (
    <button type="button" aria-label={label} title={label} className="rounded-lg p-2 text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent" {...props}>
      {children}
    </button>
  );
}

function SaveIndicator({ state, onRetry }) {
  const map = {
    saved: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: "Saved", tone: "text-ink-3" },
    saving: { icon: <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />, text: "Saving…", tone: "text-ink-3" },
    dirty: { icon: <Cloud aria-hidden="true" className="h-4 w-4" />, text: "Unsaved changes", tone: "text-ink-3" },
    blocked: { icon: <AlertTriangle aria-hidden="true" className="h-4 w-4" />, text: "Fix issues to save", tone: "text-amber-400" },
    error: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: "Not saved. Retry", tone: "text-red-300" },
  }[state];
  return (
    <button type="button" disabled={state !== "error"} onClick={onRetry} className={cn("inline-flex items-center gap-1.5 text-[12.5px]", map.tone)} aria-live="polite">
      {map.icon} {map.text}
    </button>
  );
}

function SettingsTab({ workflow, commit, issues }) {
  const settings = workflow.settings || {};
  const setSetting = (patch) => commit((w) => ({ ...w, settings: { ...(w.settings || {}), ...patch } }));
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">General</h2>
        <div className="space-y-4">
          <Field label="Workflow name"><TextInput defaultValue={workflow.name} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== workflow.name && commit((w) => ({ ...w, name: e.target.value.trim() }))} /></Field>
          <Field label="Description" hint="Only visible to your team."><TextArea defaultValue={workflow.description || ""} onBlur={(e) => e.target.value !== (workflow.description || "") && commit((w) => ({ ...w, description: e.target.value }))} /></Field>
          <div className="flex items-center gap-3 text-sm text-ink-2">Status <StatusPill status={isPublished(workflow) ? "published" : "draft"}>{statusLabel(workflow)}</StatusPill></div>
        </div>
      </section>

      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">Enrollment</h2>
        <div className="space-y-5">
          <ToggleRow
            title="Allow re-entry"
            desc="Let the same contact enter this workflow again after they finished it. Off: each contact is enrolled only once, ever (appointment triggers always allow repeat entries). A contact is never in the same workflow twice at the same time."
            checked={settings.allow_reenrollment !== false}
            onChange={(v) => setSetting({ allow_reenrollment: v })}
          />
          <ToggleRow
            title="Stop on response"
            desc="If this workflow has texted a contact and they reply by SMS or WhatsApp while they are waiting, remove them from the workflow - so a follow-up sequence stops once someone answers."
            checked={Boolean(settings.stop_on_response)}
            onChange={(v) => setSetting({ stop_on_response: v })}
          />
        </div>
      </section>

      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">Time Window</h2>
        <TimeWindowSettings settings={settings} onChange={setSetting} />
      </section>

      {issues.length > 0 && (
        <section className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-5">
          <h2 className="mb-2 text-[14px] font-semibold text-amber-300">Needs Attention</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm text-amber-300">{issues.map((i, n) => <li key={n}>{i.message}</li>)}</ul>
        </section>
      )}
    </div>
  );
}

function ToggleRow({ title, desc, checked, onChange }) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <p className="text-[13.5px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-3">{desc}</p>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={title} />
    </div>
  );
}

function TestDialog({ accountId, workflow, contacts, onClose, onDone }) {
  const [contactId, setContactId] = useState(contacts[0]?.id || "");
  const [q, setQ] = useState("");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return contacts.filter((c) => !needle || `${c.first_name || ""} ${c.last_name || ""} ${c.email || ""} ${c.phone || ""}`.toLowerCase().includes(needle)).slice(0, 100);
  }, [contacts, q]);

  const run = async () => {
    setRunning(true);
    try {
      const res = await httpsCallable(functions, "testWorkflow")({ accountId, automationId: workflow.id, contactId });
      setResult(res.data);
    } catch (err) {
      toast.error(err?.message || "Test run failed.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Test workflow">
      <div className="w-full max-w-lg rounded-xl border border-line-2 bg-surface-1">
        <div className="border-b border-line px-5 py-4">
          <h2 className="text-[15px] font-semibold text-ink">Test Workflow</h2>
          <p className="mt-0.5 text-[13px] text-ink-3">Runs every step once for the contact you pick.</p>
        </div>
        <div className="space-y-4 px-5 py-4">
          {!result ? (
            <>
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
                This is a <strong>real</strong> run: SMS and emails are actually sent to this contact, tags and fields are changed, tasks are created. Wait steps are skipped.
              </div>
              <TextInput aria-label="Search contacts" placeholder="Search contacts…" value={q} onChange={(e) => setQ(e.target.value)} />
              {filtered.length === 0 ? (
                <p className="text-sm text-ink-3">No contacts found. Add a contact first.</p>
              ) : (
                <NativeSelect size={6} value={contactId} onChange={(e) => setContactId(e.target.value)} aria-label="Contact">
                  {filtered.map((c) => <option key={c.id} value={c.id}>{`${c.first_name || ""} ${c.last_name || ""}`.trim() || c.email || c.phone || c.id}{c.email ? ` - ${c.email}` : ""}</option>)}
                </NativeSelect>
              )}
            </>
          ) : (
            <div>
              <div className="mb-3 flex items-center gap-2 text-sm text-ink-2">Result <StatusPill status={result.status} /></div>
              <ol className="max-h-72 space-y-2 overflow-y-auto">
                {result.steps.map((s) => (
                  <li key={s.index} className="flex gap-2 rounded-lg border border-line p-2.5 text-sm">
                    <span className="mt-0.5">{s.status === "success" ? <Check aria-hidden="true" className="h-4 w-4 text-emerald-400" /> : s.status === "failed" ? <AlertTriangle aria-hidden="true" className="h-4 w-4 text-red-400" /> : <Minus aria-hidden="true" className="h-4 w-4 text-ink-3" />}</span>
                    <span><span className="font-medium text-ink">{s.name || s.type}</span><span className="block text-ink-2">{s.message}</span></span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <button type="button" onClick={onClose} className="h-8 rounded-lg px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink">{result ? "Close" : "Cancel"}</button>
          {result ? (
            <button type="button" onClick={() => { onDone(); onClose(); }} className="h-8 rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6]">View Execution Logs</button>
          ) : (
            <button type="button" disabled={!contactId || running} onClick={run} className="inline-flex h-8 items-center gap-2 rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6] disabled:opacity-50">
              {running && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />} {running ? "Running…" : "Run Test"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
