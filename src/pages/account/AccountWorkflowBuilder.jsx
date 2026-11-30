import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { deleteField, doc, getDoc, runTransaction } from "firebase/firestore";
import { getWorkflow, publishWorkflow, saveWorkflow as saveWorkflowOnVps, unpublishWorkflow, workflowCallable } from "@/lib/workflowsApi";
import { workflowsOnVps } from "@/lib/workflowsStore";
import {
  AlertTriangle, ArrowLeft, Check, Cloud, CloudOff, Eye, FlaskConical, Info, Loader2, Minus, Pencil, Redo2, Undo2,
} from "lucide-react";
import { toast } from "sonner";
import app, { auth, db, functions } from "@/lib/firebase";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import LockedButton from "@/components/access/LockedButton";
import RequestAccessButton from "@/components/access/RequestAccessButton";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import CanvasSurface from "@/components/automation/CanvasSurface";
import { EnrollmentHistory, ExecutionLogs, callableErrorMessage, keepComboboxEscape, useStepCounts } from "@/components/automation/RunsViews";
import { IssuesPanel, LeftRail, SearchPanel, ShortcutsDialog, TimeWindowSettings, VersionPanel, saveVersion } from "@/components/automation/BuilderExtras";
import { StepConfig, StepPicker, TriggerConfig, TriggerPicker } from "@/components/automation/panels";
import { Field, StatusPill, TextArea, TextInput, NativeSelect } from "@/components/automation/ui";
import { useWorkflowLookups } from "@/components/automation/useWorkflowLookups";
import { validationContext } from "@/components/automation/validationContext";
import { isCanvasKeyTarget } from "@/components/automation/useCanvasViewport";
import { dryRunOutcome, runStepName } from "@/components/automation/runLabels";
import {
  STEP_BY_TYPE, TRIGGER_BY_TYPE, applyDraft, cloneStep, countSteps, createStep, createTrigger, findStep, flattenSteps, hasSavedDraft, insertStep,
  isPublished, keepWebhookSecrets, locateStep, moveStep, newId, removeStep, resolveStaffMember, sameContent, statusLabel, stepLabel,
  totalEnrolled, triggerTypesOf, updateStep, upgradeLegacyWorkflow, validateWorkflow, workflowContent,
} from "@/components/automation/workflowModel";
import ContactPicker from "@/components/pipeline/modal/ContactPicker";
import { contactDisplayName } from "@/components/pipeline/modal/opportunityForm";
import { firstContacts } from "@/components/pipeline/modal/records";
import { confirmAction } from "@/components/app/confirm";
import { useAuth } from "@/lib/AuthContext";
import { canPerform, getScopedUser, hasSubPermission } from "@/lib/permissions";

const AUTOSAVE_MS = 1000;
const RETRY_MS = 8000;
const HISTORY_LIMIT = 60;
const COALESCE_MS = 1500; // typing in one field within this long is one undo step
const TABS = [
  { id: "builder", label: "Builder" },
  { id: "settings", label: "Settings" },
  { id: "enrollment", label: "Enrollment history" },
  { id: "logs", label: "Execution logs" },
];
const TAB_IDS = new Set(TABS.map((t) => t.id));
/** ?tab= in the URL (the workflow list links to ?tab=logs); "history" is accepted for the enrollment history. */
const tabFromParam = (v) => (v === "history" ? "enrollment" : TAB_IDS.has(v) ? v : "builder");

function functionsBaseUrl() {
  const projectId = app.options.projectId;
  if (import.meta.env?.VITE_USE_FIREBASE_EMULATOR === "true") return `http://127.0.0.1:5001/${projectId}/us-central1`;
  return `https://${import.meta.env?.VITE_FUNCTIONS_REGION || "us-central1"}-${projectId}.cloudfunctions.net`;
}

/** The parts a person edits (and undo / redo restores). Counters / status / owner belong to the backend and the publish switch. */
const editable = (w) => ({ name: w.name, description: w.description || "", triggers: w.triggers, steps: w.steps, settings: w.settings, notes: w.notes || [] });

/**
 * Write the working copy to the LIVE fields (what the runner reads): every save of an unpublished workflow, and
 * "Publish changes" / unpublish of a published one. Webhook secrets always come from the saved doc (the server may
 * have rotated them since this page loaded). Any draft is dropped: what is live now is what you edit.
 */
const livePayload = (w, remote, now, uid) => ({
  name: String(w.name || "").trim() || "Untitled workflow",
  description: w.description || "",
  triggers: keepWebhookSecrets(w.triggers || [], remote?.triggers || []),
  steps: w.steps || [],
  settings: w.settings || {},
  notes: w.notes || [],
  trigger_types: triggerTypesOf(w),
  // legacy fields are cleared so they can never run alongside the new ones
  trigger: null, actions: [], conditions: [], condition_match: "all",
  updated_at: now,
  updated_by: uid,
  ...(remote && hasSavedDraft(remote) ? { draft: deleteField() } : {}),
});

/** A published workflow: edits go to `draft` (the runner never reads it). A draft equal to what is live is removed. */
const draftPayload = (w, remote, now, uid) => ({
  name: String(w.name || "").trim() || "Untitled workflow",
  description: w.description || "",
  updated_at: now,
  updated_by: uid,
  draft: sameContent(w, remote)
    ? deleteField()
    : { triggers: w.triggers || [], steps: w.steps || [], settings: w.settings || {}, notes: w.notes || [], updated_at: now, updated_by: uid },
});

/** updated_at as a comparable string (it is an ISO string, but a Timestamp written elsewhere must compare too). */
const stampOf = (v) => (v && typeof v.toMillis === "function" ? `ms:${v.toMillis()}` : v == null ? "" : String(v));
const isoOf = (v) => (v && typeof v.toDate === "function" ? v.toDate().toISOString() : typeof v === "string" ? v : null);

const isDeleteSentinel = (v) => {
  try { return Boolean(v) && typeof v.isEqual === "function" && v.isEqual(deleteField()); } catch { return false; }
};

/** The stored workflow on the VPS (a deleted one counts as missing, like Firestore's !snap.exists()). */
async function vpsRemote(accountId, id) {
  const w = await getWorkflow(accountId, id);
  if (!w || w.deleted_at) throw Object.assign(new Error("deleted"), { code: "not-found" });
  return w;
}

class ConflictError extends Error {
  constructor(remote) { super("Someone else saved this workflow."); this.conflict = true; this.remote = remote; }
}

/** Which fields a side-panel change touched, so a burst of typing in one field is one undo step. */
function changeKey(prefix, prev, next) {
  const keys = [];
  if ((prev?.name || "") !== (next?.name || "")) keys.push("name");
  const pc = prev?.config || {};
  const nc = next?.config || {};
  for (const k of new Set([...Object.keys(pc), ...Object.keys(nc)])) if (JSON.stringify(pc[k]) !== JSON.stringify(nc[k])) keys.push(`config.${k}`);
  for (const k of ["branches", "conditions", "condition_match"]) if (JSON.stringify(prev?.[k]) !== JSON.stringify(next?.[k])) keys.push(k);
  return `${prefix}:${next?.id}:${keys.sort().join(",")}`;
}

export default function AccountWorkflowBuilder() {
  const { accountId, workflowId } = useParams();
  const { user } = useAuth();
  // Permissions for THIS sub-account (automation module). Viewers and staff without "edit" get a read-only builder.
  const scoped = getScopedUser(user, accountId);
  const canEdit = canPerform(scoped, "automation", "edit");
  const canPublish = canEdit && hasSubPermission(scoped, "automation", "publish_workflows");
  const canDelete = canPerform(scoped, "automation", "delete");
  const isAdmin = Boolean(scoped?.isPlatformAdmin || scoped?.isSubAccountAdmin);
  const lockReason = scoped?.isViewer ? "Viewers can look but not change anything." : undefined;
  const navigate = useNavigate();
  const lookups = useWorkflowLookups(accountId);
  // The shared publish checks, plus the sub-account's forms (a "Form submitted" trigger whose form is gone never fires).
  const vctx = useMemo(() => {
    const c = validationContext(lookups);
    return c ? { formIds: new Set((lookups.forms || []).map((f) => f.id)), ...c } : null;
  }, [lookups]);

  const [workflow, setWorkflowState] = useState(null); // the working copy (a published workflow's draft, if any)
  const [live, setLive] = useState(null); // workflowContent() of what is live (what contacts follow)
  const [loadState, setLoadState] = useState("loading"); // loading | ready | missing | denied | error
  // The open tab follows ?tab= (so links from the workflow list open Execution logs etc.) and is kept in the URL.
  const [params, setParams] = useSearchParams();
  const tabParam = params.get("tab");
  const [tab, setTabState] = useState(() => tabFromParam(tabParam));
  useEffect(() => { setTabState(tabFromParam(tabParam)); }, [tabParam]);
  const setTab = useCallback((next) => {
    setTabState(next);
    setParams((prev) => {
      const out = new URLSearchParams(prev);
      if (next === "builder") out.delete("tab"); else out.set("tab", next);
      return out;
    }, { replace: true });
  }, [setParams]);
  const [selected, setSelected] = useState(null); // { kind: "trigger" | "step", id }
  const [picker, setPicker] = useState(null); // { type: "trigger" } | { type: "step", loc }
  const [saveState, setSaveStateRaw] = useState("saved"); // saved | dirty | saving | error | denied | conflict
  const [conflict, setConflict] = useState(null); // { at, by } of the other person's save
  const [editingName, setEditingName] = useState(false);
  const [testOpen, setTestOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [history, setHistoryState] = useState({ past: [], future: [] });
  const [rail, setRail] = useState(null); // issues | search | history
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [highlightIds, setHighlightIds] = useState(new Set());
  const [versionKey, setVersionKey] = useState(0);
  const surfaceRef = useRef(null);
  const clipboard = useRef(null); // a copied step (Ctrl+C / Ctrl+V)

  const workflowRef = useRef(null);
  const liveRef = useRef(null);
  const historyRef = useRef(history);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;
  const saveTimer = useRef(null);
  const saveQueue = useRef(Promise.resolve(true));
  const saveRef = useRef(null); // the latest save(), for timers set inside runSave
  const markChangedRef = useRef(null);
  const editSeq = useRef(0); // bumped by every change
  const savedSeq = useRef(0); // the change number that is saved
  const stampRef = useRef(""); // stampOf(updated_at) of the doc as this page last saw / wrote it (conflict check)
  const conflictRef = useRef(null);
  const saveStateRef = useRef("saved");
  const lastCommit = useRef({ key: null, at: 0 });

  const setWorkflow = useCallback((next) => {
    workflowRef.current = typeof next === "function" ? next(workflowRef.current) : next;
    setWorkflowState(workflowRef.current);
  }, []);
  const setHistory = useCallback((h) => { historyRef.current = h; setHistoryState(h); }, []);
  const setSaveState = useCallback((st) => { saveStateRef.current = st; setSaveStateRaw(st); }, []);
  const setLiveContent = useCallback((content) => { liveRef.current = content; setLive(content); }, []);

  // ---- load -----------------------------------------------------------------
  const load = useCallback(async () => {
    // a sub-account on the VPS reads and writes its workflows through the VPS API (src/lib/workflowsApi.js)
    if (workflowsOnVps(accountId)) {
      const data = await getWorkflow(accountId, workflowId).catch((err) => { if (err?.code === "not-found") return null; throw err; });
      if (!data) return null;
      const base = upgradeLegacyWorkflow({ ...data, id: workflowId });
      return { data, base, working: applyDraft(base) };
    }
    const snap = await getDoc(doc(db, "Automation", workflowId));
    if (!snap.exists() || snap.data().sub_account_id !== accountId) return null;
    const data = snap.data();
    const base = upgradeLegacyWorkflow({ id: snap.id, ...data });
    return { data, base, working: applyDraft(base) };
  }, [accountId, workflowId]);

  const adopt = useCallback(({ data, base, working }) => {
    stampRef.current = stampOf(data.updated_at);
    conflictRef.current = null;
    setConflict(null);
    setLiveContent(workflowContent(base));
    setWorkflow(working);
    setHistory({ past: [], future: [] });
    savedSeq.current = editSeq.current;
    setSaveState("saved");
  }, [setLiveContent, setWorkflow, setHistory, setSaveState]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const loaded = await load();
        if (cancelled) return;
        if (!loaded) { setLoadState("missing"); return; }
        adopt(loaded);
        setLoadState("ready");
        // An unpublished workflow that still holds a draft (it was unpublished elsewhere): those edits become the
        // workflow itself on the first save.
        if (!isPublished(loaded.base) && hasSavedDraft(loaded.base) && canEditRef.current) markChangedRef.current?.();
      } catch (err) {
        console.error("Failed to load workflow:", err);
        if (!cancelled) setLoadState(err?.code === "permission-denied" ? "denied" : "error");
      }
    })();
    return () => { cancelled = true; };
  }, [load, adopt]);

  const issues = useMemo(() => (workflow ? validateWorkflow(workflow, vctx || {}) : []), [workflow, vctx]);
  const published = isPublished(workflow);
  const unpublishedChanges = useMemo(() => Boolean(workflow && live && published && !sameContent(workflow, live)), [workflow, live, published]);

  // ---- saving ---------------------------------------------------------------
  /** One save: read the doc, refuse if someone else saved since (unless forced), write draft or live fields. */
  const runSave = useCallback(async ({ force = false } = {}) => {
    const w = workflowRef.current;
    if (!w || !canEditRef.current) return true;
    if (savedSeq.current === editSeq.current && !force) return true;
    if (conflictRef.current && !force) return false;
    const seq = editSeq.current;
    const now = new Date().toISOString();
    const uid = auth.currentUser?.uid || null;
    setSaveState("saving");
    try {
      let wroteLive = false;
      let remoteStatus = null;
      let stamp = now;
      if (workflowsOnVps(accountId)) {
        // VPS: the server refuses with 409 (err.conflict, err.remote) when someone else saved since stampRef
        const remote = await vpsRemote(accountId, w.id);
        remoteStatus = remote.status;
        const payload = remote.status === "active" ? draftPayload(w, remote, now, uid) : livePayload(w, remote, now, uid);
        wroteLive = remote.status !== "active";
        const saved = await saveWorkflowOnVps(accountId, w.id, payload, { expectedUpdatedAt: force ? null : stampRef.current || null, force, isDelete: isDeleteSentinel });
        stamp = stampOf(saved?.updated_at) || now;
      } else await runTransaction(db, async (tx) => {
        const ref = doc(db, "Automation", w.id);
        const snap = await tx.get(ref);
        if (!snap.exists()) throw Object.assign(new Error("deleted"), { code: "not-found" });
        const remote = snap.data();
        if (!force && stampOf(remote.updated_at) !== stampRef.current && remote.updated_by !== uid) throw new ConflictError(remote);
        remoteStatus = remote.status;
        // The saved status decides where edits go (it may have been changed from the workflow list meanwhile).
        if (remote.status === "active") {
          tx.update(ref, draftPayload(w, remote, now, uid));
        } else {
          tx.update(ref, livePayload(w, remote, now, uid));
          wroteLive = true;
        }
      });
      stampRef.current = stamp;
      conflictRef.current = null;
      setConflict(null);
      savedSeq.current = seq;
      if (wroteLive) setLiveContent(workflowContent(w));
      if ((remoteStatus === "active") !== isPublished(workflowRef.current)) setWorkflow((cur) => ({ ...cur, status: remoteStatus === "active" ? "active" : "draft" }));
      setSaveState(editSeq.current === seq ? "saved" : "dirty");
      return true;
    } catch (err) {
      if (err?.conflict) {
        conflictRef.current = err.remote;
        setConflict({ at: isoOf(err.remote.updated_at), by: err.remote.updated_by || null });
        setSaveState("conflict");
        return false;
      }
      if (err?.code === "permission-denied") {
        setSaveState("denied");
        toast.error("You don't have permission to change this workflow, so your edits can't be saved. Ask an admin for edit access.", { id: "wf-save" });
        return false;
      }
      if (err?.code === "not-found") {
        setSaveState("error");
        toast.error("This workflow was deleted, so your changes can't be saved.", { id: "wf-save" });
        return false;
      }
      console.error("Autosave failed:", err);
      setSaveState("error");
      toast.error("Could not save changes. Check your connection - we'll keep trying.", { id: "wf-save" });
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => saveRef.current?.(), RETRY_MS);
      return false;
    }
  }, [accountId, setSaveState, setLiveContent, setWorkflow]);

  /** Saves run one after another (never two writes racing). Resolves true when everything is saved. */
  const save = useCallback((opts) => {
    const next = saveQueue.current.then(() => runSave(opts), () => runSave(opts));
    saveQueue.current = next.catch(() => false);
    return next;
  }, [runSave]);
  saveRef.current = save;

  const markChanged = useCallback(() => {
    editSeq.current += 1;
    if (saveStateRef.current !== "conflict" && saveStateRef.current !== "denied") setSaveState("dirty");
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => save(), AUTOSAVE_MS);
  }, [save, setSaveState]);
  markChangedRef.current = markChanged;

  const flushSave = useCallback(async () => {
    clearTimeout(saveTimer.current);
    return save();
  }, [save]);

  /** After a server-side change made from this page (webhook URL rotated, owner transferred): adopt its updated_at. */
  const refreshStamp = useCallback(async () => {
    try {
      if (workflowsOnVps(accountId)) { stampRef.current = stampOf((await getWorkflow(accountId, workflowId))?.updated_at); return; }
      const snap = await getDoc(doc(db, "Automation", workflowId));
      if (snap.exists()) stampRef.current = stampOf(snap.data().updated_at);
    } catch { /* the next save reports any problem */ }
  }, [accountId, workflowId]);

  // Never lose the last edit: leaving the page (in-app navigation unmounts it) saves what is pending.
  useEffect(() => () => {
    clearTimeout(saveTimer.current);
    if (savedSeq.current !== editSeq.current && canEditRef.current && !conflictRef.current) save();
  }, [save]);

  const hasUnsaved = () => savedSeq.current !== editSeq.current || ["saving", "error", "conflict", "denied"].includes(saveStateRef.current);

  useEffect(() => {
    const warn = (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  /** In-app navigation (Back, sidebar links): save first; if that fails, ask before leaving. */
  const leaveTo = useCallback(async (to) => {
    const ok = canEditRef.current ? await flushSave() : true;
    if (!ok && !(await confirmAction({ title: "Leave without saving?", description: "Your latest changes could not be saved. If you leave now, they are lost.", confirmText: "Leave Anyway" }))) return;
    navigate(to);
  }, [flushSave, navigate]);

  useEffect(() => {
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target?.closest?.("a[href]");
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      if (!hasUnsaved()) return;
      e.preventDefault();
      e.stopPropagation();
      leaveTo(`${url.pathname}${url.search}${url.hash}`);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [leaveTo]);

  // ---- editing (with undo / redo) -------------------------------------------
  /** Apply a change. coalesce: a key - changes with the same key in a quick burst share one undo step. */
  const commit = useCallback((mutate, { coalesce } = {}) => {
    if (!canEditRef.current) return;
    const current = workflowRef.current;
    if (!current) return;
    const next = mutate(current);
    if (next === current) return;
    const now = Date.now();
    const merge = Boolean(coalesce) && lastCommit.current.key === coalesce && now - lastCommit.current.at < COALESCE_MS;
    lastCommit.current = { key: coalesce || null, at: now };
    const h = historyRef.current;
    if (!merge) setHistory({ past: [...h.past.slice(-(HISTORY_LIMIT - 1)), editable(current)], future: [] });
    else if (h.future.length) setHistory({ ...h, future: [] });
    setWorkflow(next);
    markChanged();
  }, [markChanged, setHistory, setWorkflow]);

  const undo = useCallback(() => {
    const h = historyRef.current;
    if (!canEditRef.current || !h.past.length) return;
    const prev = h.past[h.past.length - 1];
    const current = workflowRef.current;
    setHistory({ past: h.past.slice(0, -1), future: [editable(current), ...h.future] });
    lastCommit.current = { key: null, at: 0 };
    setWorkflow({ ...current, ...prev });
    markChanged();
  }, [markChanged, setHistory, setWorkflow]);

  const redo = useCallback(() => {
    const h = historyRef.current;
    if (!canEditRef.current || !h.future.length) return;
    const [next, ...rest] = h.future;
    const current = workflowRef.current;
    setHistory({ past: [...h.past, editable(current)], future: rest });
    lastCommit.current = { key: null, at: 0 };
    setWorkflow({ ...current, ...next });
    markChanged();
  }, [markChanged, setHistory, setWorkflow]);

  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || e.target?.isContentEditable;
      const inDialog = Boolean(e.target?.closest?.("[role=dialog],[role=alertdialog]"));
      if (e.key === "Escape" && !typing && !inDialog) { setPicker(null); setSelected(null); }
      if (typing || inDialog || !(e.ctrlKey || e.metaKey)) return;
      if (e.key.toLowerCase() === "z") { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      if (e.key.toLowerCase() === "y") { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // ---- actions --------------------------------------------------------------
  /** Scroll the canvas so a step is in view (used when you pick it from Issues / Search). */
  const reveal = (id) => requestAnimationFrame(() => surfaceRef.current?.revealNode(id));

  const addTrigger = (type) => {
    const trigger = createTrigger(type);
    commit((w) => ({ ...w, triggers: [...(w.triggers || []), trigger] }));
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
    setSelected((s) => (s?.id === id ? null : s));
  };

  const duplicateStep = (id) => {
    const found = findStep(workflowRef.current.steps, id)?.step;
    if (!found) return;
    const copy = cloneStep(found); // fresh ids; Go-to jumps inside the copy point at the copied steps
    // insert right after the original, in the same list
    const place = (list) => {
      const items = list || [];
      const idx = items.findIndex((s) => s.id === id);
      if (idx >= 0) return [...items.slice(0, idx + 1), copy, ...items.slice(idx + 1)];
      return items.map((s) => (s.kind === "if_else" ? { ...s, branches: (s.branches || []).map((b) => ({ ...b, steps: place(b.steps) })), else_steps: place(s.else_steps) } : s));
    };
    commit((w) => ({ ...w, steps: place(w.steps) }));
    setSelected({ kind: "step", id: copy.id });
  };

  const deleteTrigger = async (id) => {
    const triggers = workflowRef.current.triggers || [];
    const t = triggers.find((x) => x.id === id);
    if (!t) return;
    const label = TRIGGER_BY_TYPE[t.type]?.label || "this";
    const consequences = [
      triggers.length === 1 ? "Without a trigger, no new contacts enter this workflow." : "",
      TRIGGER_BY_TYPE[t.type]?.special === "webhook" ? "Its webhook URL stops enrolling contacts." : "",
    ].filter(Boolean).join(" ");
    if (!(await confirmAction({ title: `Delete the “${label}” trigger?`, description: `${consequences ? `${consequences} ` : ""}You can undo this with Ctrl+Z.`, confirmText: "Delete Trigger" }))) return;
    commit((w) => ({ ...w, triggers: (w.triggers || []).filter((x) => x.id !== id) }));
    setSelected((s) => (s?.id === id ? null : s));
  };

  const rename = (name) => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== workflow.name) commit((w) => ({ ...w, name: trimmed }));
    setEditingName(false);
  };

  /** Show the first problem and select the step / trigger it is about. */
  const showProblems = (problems, what) => {
    setTab("builder");
    toast.error(`${what}: ${problems[0].message}`, { description: problems.length > 1 ? `${problems.length - 1} more issue${problems.length > 2 ? "s" : ""} - steps marked with ⚠ need attention.` : undefined });
    const first = problems.find((i) => i.id);
    if (first) { setPicker(null); setSelected({ kind: first.scope === "trigger" ? "trigger" : "step", id: first.id }); reveal(first.id); }
  };

  /** Checks with the sub-account's data (templates, pipelines, ...). Null while that is still loading. */
  const checkBeforePublish = (what) => {
    if (!vctx) { toast("Still checking your templates and pipelines - try again in a moment."); return false; }
    const problems = validateWorkflow(workflowRef.current, vctx);
    if (problems.length) { showProblems(problems, what); return false; }
    return true;
  };

  /**
   * The VPS's explicit status operations (they keep versions and stop waiting contacts server-side), with the same
   * conflict check: kind "publish" | "unpublish" | "publishChanges". -> the stored updated_at.
   */
  const writeCheckedVps = async (kind) => {
    const id = workflowRef.current.id;
    const expectedUpdatedAt = stampRef.current || null;
    let saved;
    if (kind === "publish") saved = await publishWorkflow(accountId, id, { expectedUpdatedAt });
    else {
      const w = workflowRef.current;
      const remote = await vpsRemote(accountId, id);
      const content = { triggers: keepWebhookSecrets(w.triggers || [], remote.triggers || []), steps: w.steps || [], settings: w.settings || {}, notes: w.notes || [] };
      saved = kind === "unpublish"
        ? await unpublishWorkflow(accountId, id, { content, expectedUpdatedAt })
        : await publishWorkflow(accountId, id, { content, expectedUpdatedAt });
    }
    stampRef.current = stampOf(saved?.updated_at);
    return saved?.updated_at || new Date().toISOString();
  };

  /** One write with the conflict check (status changes, publish / discard changes). */
  const writeChecked = async (buildPatch) => {
    const uid = auth.currentUser?.uid || null;
    const now = new Date().toISOString();
    await runTransaction(db, async (tx) => {
      const ref = doc(db, "Automation", workflowRef.current.id);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw Object.assign(new Error("deleted"), { code: "not-found" });
      const remote = snap.data();
      if (stampOf(remote.updated_at) !== stampRef.current && remote.updated_by !== uid) throw new ConflictError(remote);
      tx.update(ref, { ...buildPatch(remote, now, uid), updated_at: now, updated_by: uid });
    });
    stampRef.current = now;
    return now;
  };

  const reportWriteError = (err, fallback) => {
    if (err?.conflict) {
      conflictRef.current = err.remote;
      setConflict({ at: isoOf(err.remote.updated_at), by: err.remote.updated_by || null });
      setSaveState("conflict");
      toast.error("Someone else changed this workflow. Choose which version to keep first.");
    } else if (err?.code === "permission-denied") {
      toast.error("You don't have permission to do that. Ask an admin.");
    } else {
      console.error(err);
      toast.error(fallback);
    }
  };

  /** Wait for any save in progress, without starting a new one. */
  const settleSaves = async () => { clearTimeout(saveTimer.current); await saveQueue.current; };

  const publish = async () => {
    if (publishing) return;
    if (!canPublish) { toast.error("You don't have permission to publish workflows. Ask an admin."); return; }
    if (!checkBeforePublish("Can't publish yet")) return;
    setPublishing(true);
    try {
      if (!(await flushSave())) throw Object.assign(new Error("not saved"), { quiet: true });
      const onVps = workflowsOnVps(accountId);
      const now = onVps
        ? await writeCheckedVps("publish")
        : await writeChecked((remote) => ({ status: "active", published_at: new Date().toISOString(), ...(hasSavedDraft(remote) ? { draft: deleteField() } : {}) }));
      setWorkflow((w) => ({ ...w, status: "active", published_at: now }));
      setLiveContent(workflowContent(workflowRef.current));
      // the VPS keeps the "Published" version itself
      if (onVps) setVersionKey((k) => k + 1);
      else saveVersion(accountId, workflowRef.current, "Published").then(() => setVersionKey((k) => k + 1)).catch(() => null);
      toast.success("Workflow published. New events will now enroll contacts.");
    } catch (err) {
      if (err?.quiet) toast.error("Save your changes first - the workflow could not be saved.");
      else reportWriteError(err, "Could not publish the workflow.");
    } finally {
      setPublishing(false);
    }
  };

  /** Live -> draft. Always allowed, even with issues; the working copy (with any unpublished changes) becomes the workflow. */
  const unpublish = async () => {
    if (publishing) return;
    if (!canPublish) { toast.error("You don't have permission to unpublish workflows. Ask an admin."); return; }
    if (!(await confirmAction({
      title: "Unpublish this workflow?",
      description: "New events stop enrolling contacts, and contacts waiting in this workflow are stopped - they won't get the remaining steps. You can publish it again later.",
      confirmText: "Unpublish",
    }))) return;
    setPublishing(true);
    try {
      await settleSaves();
      const w = workflowRef.current;
      const seq = editSeq.current;
      if (workflowsOnVps(accountId)) await writeCheckedVps("unpublish");
      else await writeChecked((remote, now, uid) => ({ ...livePayload(w, remote, now, uid), status: "draft" }));
      savedSeq.current = seq;
      setWorkflow((cur) => ({ ...cur, status: "draft" }));
      setLiveContent(workflowContent(w));
      setSaveState(editSeq.current === seq ? "saved" : "dirty");
      toast.success("Workflow unpublished. New events no longer enroll contacts, and contacts who were waiting are stopped.");
    } catch (err) {
      reportWriteError(err, "Could not unpublish the workflow.");
    } finally {
      setPublishing(false);
    }
  };

  const togglePublish = () => (published ? unpublish() : publish());

  /** Published workflow: copy the draft to the live fields, clear the draft, keep a version. */
  const publishChanges = async () => {
    if (publishing) return;
    if (!canPublish) { toast.error("You don't have permission to publish workflows. Ask an admin."); return; }
    if (!checkBeforePublish("Can't publish these changes yet")) return;
    setPublishing(true);
    try {
      await settleSaves();
      const w = workflowRef.current;
      const seq = editSeq.current;
      const onVps = workflowsOnVps(accountId);
      if (onVps) await writeCheckedVps("publishChanges");
      else await writeChecked((remote, now, uid) => ({ ...livePayload(w, remote, now, uid), draft: deleteField() }));
      savedSeq.current = seq;
      setLiveContent(workflowContent(w));
      setSaveState(editSeq.current === seq ? "saved" : "dirty");
      if (onVps) setVersionKey((k) => k + 1); // the VPS keeps the "Published changes" version itself
      else saveVersion(accountId, w, "Published changes").then(() => setVersionKey((k) => k + 1)).catch(() => null);
      toast.success("Changes published. Contacts now follow the updated workflow.");
    } catch (err) {
      reportWriteError(err, "Could not publish the changes.");
    } finally {
      setPublishing(false);
    }
  };

  /** Back to what is live (undoable: it is an ordinary edit, and the save removes the draft). */
  const discardChanges = async () => {
    const l = liveRef.current;
    if (!l) return;
    if (!(await confirmAction({ title: "Discard unpublished changes?", description: "The workflow goes back to what is live now. You can undo this with Ctrl+Z.", confirmText: "Discard Changes" }))) return;
    commit((w) => ({ ...w, ...l }));
    setSelected(null);
    setPicker(null);
    await flushSave();
  };

  /** Conflict banner: keep my version (overwrite) or load theirs (my unsaved edits are dropped). */
  const keepMine = async () => {
    conflictRef.current = null;
    setConflict(null);
    if (savedSeq.current === editSeq.current) editSeq.current += 1; // make sure there is something to write
    clearTimeout(saveTimer.current);
    if (await save({ force: true })) toast.success("Your version is saved.");
  };
  const loadTheirs = async () => {
    try {
      clearTimeout(saveTimer.current);
      const loaded = await load();
      if (!loaded) { setLoadState("missing"); return; }
      adopt(loaded);
      setSelected(null);
      setPicker(null);
      toast.success("Loaded the latest saved version.");
    } catch {
      toast.error("Could not load the latest version. Check your connection.");
    }
  };

  const restoreVersion = (v) => {
    commit((w) => ({
      ...w,
      name: v.name || w.name,
      // never brings an old webhook secret back: the trigger keeps the current URL
      triggers: keepWebhookSecrets(v.triggers || [], w.triggers || [], { restore: true }),
      steps: v.steps || [],
      settings: { ...(w.settings || {}), ...(v.settings || {}) },
      notes: Array.isArray(v.notes) ? v.notes : w.notes || [],
    }));
    setSelected(null);
    toast.success(isPublished(workflowRef.current) ? "Version restored as unpublished changes. Press Ctrl+Z to undo." : "Version restored. Press Ctrl+Z to undo.");
  };

  const pickIssue = (i) => {
    if (!i.id) return;
    setPicker(null);
    setSelected({ kind: i.scope === "trigger" ? "trigger" : "step", id: i.id });
    reveal(i.id);
  };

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
    const loc = here ? { parentId: here.parentId, slot: here.slot, index: here.index + 1 } : { parentId: null, slot: "root", index: (workflowRef.current.steps || []).length };
    commit((w) => ({ ...w, steps: insertStep(w.steps, loc, copy) }));
    setSelected({ kind: "step", id: copy.id });
    reveal(copy.id);
    toast.success("Step pasted");
  };

  // ---- sticky notes ---------------------------------------------------------
  const addNote = ({ x, y }) => {
    const note = { id: newId("note"), x, y, text: "", color: "yellow" };
    commit((w) => ({ ...w, notes: [...(w.notes || []), note] }));
    return note.id;
  };
  const changeNote = (note, { move = false } = {}) => {
    const prev = (workflowRef.current.notes || []).find((n) => n.id === note.id);
    const what = move ? "" : prev && prev.text !== note.text ? "text" : "color";
    commit((w) => ({ ...w, notes: (w.notes || []).map((n) => (n.id === note.id ? note : n)) }), { coalesce: what === "text" ? `note:${note.id}:text` : undefined });
  };
  const deleteNote = (id) => {
    commit((w) => ({ ...w, notes: (w.notes || []).filter((n) => n.id !== id) }));
    toast("Note deleted", { description: "Press Ctrl+Z to bring it back." });
  };

  // editing shortcuts for the selected step: Delete, Ctrl+D duplicate, Ctrl+C / Ctrl+V copy / paste.
  // Only while focus is on the canvas (or nowhere) - never on a button, switch, checkbox or field.
  useEffect(() => {
    const onKey = (e) => {
      if (tab !== "builder" || !canEdit || !isCanvasKeyTarget(e, { allowCards: true })) return;
      const mod = e.ctrlKey || e.metaKey;
      if ((e.key === "Delete" || e.key === "Backspace") && !mod && selected) {
        e.preventDefault();
        if (selected.kind === "step") deleteStep(selected.id); else deleteTrigger(selected.id);
      } else if (mod && e.key.toLowerCase() === "d" && selected?.kind === "step") {
        e.preventDefault();
        duplicateStep(selected.id);
      } else if (mod && e.key.toLowerCase() === "c" && selected?.kind === "step" && !window.getSelection?.()?.toString()) {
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

  const counts = useStepCounts(accountId, workflow?.id, { enabled: loadState === "ready" && (published || totalEnrolled(workflow) > 0) });

  // ---- render ---------------------------------------------------------------
  if (loadState === "loading") return <FullScreen><Loader2 aria-label="Loading workflow" className="h-6 w-6 animate-spin text-ink-3" /></FullScreen>;
  if (loadState !== "ready") {
    return (
      <FullScreen>
        <div className="text-center">
          <p className="text-[14px] font-semibold text-ink">{loadState === "missing" ? "This workflow doesn't exist in this sub-account." : loadState === "denied" ? "You don't have access to this workflow." : "Couldn't load this workflow."}</p>
          <button type="button" onClick={() => navigate(`/account/${accountId}/automation`)} className="mt-3 text-[13px] font-medium text-blue-400 hover:text-blue-300">Back to Workflows</button>
        </div>
      </FullScreen>
    );
  }

  const readOnly = !canEdit;
  const selectedTrigger = selected?.kind === "trigger" ? (workflow.triggers || []).find((t) => t.id === selected.id) : null;
  const selectedStep = selected?.kind === "step" ? findStep(workflow.steps, selected.id)?.step : null;
  const conflictBy = conflict?.by ? resolveStaffMember(conflict.by, lookups.staff) : null;

  const panel = picker?.type === "trigger" && !readOnly ? <TriggerPicker onPick={addTrigger} onClose={() => setPicker(null)} />
    : picker?.type === "step" && !readOnly ? <StepPicker onPick={addStep} onClose={() => setPicker(null)} dragApi={{ start: (e, t, l, i) => surfaceRef.current?.startNewDrag(e, t, l, i), wasDragged: () => surfaceRef.current?.wasDragged() }} />
    : selectedTrigger ? (
      <TriggerConfig
        trigger={selectedTrigger}
        workflowId={workflow.id}
        lookups={lookups}
        functionsBaseUrl={functionsBaseUrl()}
        readOnly={readOnly}
        webhook={{
          accountId,
          canSee: canEdit,
          notLiveYet: published && !(live?.triggers || []).some((t) => t.id === selectedTrigger.id),
          beforeFetch: flushSave,
          onRotated: refreshStamp,
        }}
        onChange={(t) => commit((w) => ({ ...w, triggers: (w.triggers || []).map((x) => (x.id === t.id ? t : x)) }), { coalesce: changeKey("trigger", selectedTrigger, t) })}
        onDelete={() => deleteTrigger(selectedTrigger.id)}
        onClose={() => setSelected(null)}
      />
    ) : selectedStep ? (
      <StepConfig
        step={selectedStep}
        lookups={lookups}
        workflowId={workflow.id}
        readOnly={readOnly}
        allSteps={flattenSteps(workflow.steps).map((x) => ({ id: x.id, label: stepLabel(x) }))}
        onChange={(s) => commit((w) => ({ ...w, steps: updateStep(w.steps, s.id, () => s) }), { coalesce: changeKey("step", selectedStep, s) })}
        onDelete={() => deleteStep(selectedStep.id)}
        onClose={() => setSelected(null)}
      />
    ) : rail === "issues" ? <IssuesPanel issues={issues} onClose={() => setRail(null)} onPick={pickIssue} />
    : rail === "search" ? <SearchPanel workflow={workflow} lookups={lookups} onClose={() => setRail(null)} onPick={pickIssue} onHighlight={setHighlightIds} />
    : rail === "history" ? <VersionPanel accountId={accountId} workflow={workflow} refreshKey={versionKey} canEdit={canEdit} canDelete={canDelete} onClose={() => setRail(null)} onRestore={restoreVersion} />
    : null;

  const busy = publishing || saveState === "saving";

  return (
    // Fills the content area of the sub-account layout (it used to cover the whole screen), so the main sidebar stays visible.
    <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-canvas font-sans">
      {/* top bar (wraps on small screens) */}
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line bg-surface-1 px-3 py-1.5">
        <button
          type="button"
          onClick={() => leaveTo(`/account/${accountId}/automation`)}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium text-ink-3 transition-colors hover:bg-surface-3 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" /> Workflows
        </button>
        <div className="mx-auto flex min-w-0 items-center gap-2 max-md:order-last max-md:w-full max-md:justify-center">
          {editingName && !readOnly ? (
            <input
              autoFocus
              defaultValue={workflow.name}
              maxLength={120}
              onBlur={(e) => rename(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEditingName(false); }}
              aria-label="Workflow name"
              className="h-8 w-72 max-w-full rounded-lg border border-primary/60 bg-surface-2 px-2 text-center text-[13.5px] font-medium text-ink focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            />
          ) : readOnly ? (
            <span className="truncate px-2 text-[13.5px] font-semibold text-ink">{workflow.name}</span>
          ) : (
            <button type="button" onClick={() => setEditingName(true)} aria-label={`Rename workflow ${workflow.name}`} className="group inline-flex h-8 max-w-[420px] items-center gap-2 rounded-lg px-2 text-[13.5px] font-semibold text-ink transition-colors hover:bg-surface-3">
              <span className="truncate">{workflow.name}</span>
              <Pencil aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-3 group-hover:text-ink-2" />
            </button>
          )}
          {unpublishedChanges && <span className="shrink-0 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11.5px] font-medium text-amber-300">Unpublished changes</span>}
          {readOnly && <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-line-2 bg-surface-3 px-2 py-0.5 text-[11.5px] font-medium text-ink-2"><Eye aria-hidden="true" className="h-3 w-3" /> View only</span>}
        </div>
        {!readOnly && <SaveIndicator state={saveState} onRetry={flushSave} />}
        {!readOnly && (
          <div className="flex items-center gap-1">
            <IconButton label="Undo (Ctrl+Z)" disabled={!history.past.length} onClick={undo}><Undo2 aria-hidden="true" className="h-4 w-4" /></IconButton>
            <IconButton label="Redo (Ctrl+Shift+Z)" disabled={!history.future.length} onClick={redo}><Redo2 aria-hidden="true" className="h-4 w-4" /></IconButton>
          </div>
        )}
        {!readOnly && (
          <button
            type="button"
            onClick={async () => {
              if (!unpublishedChanges && issues.length) { toast.error(`Fix this first: ${issues[0].message}`); return; }
              if (!(await flushSave())) { toast.error("Your changes aren't saved yet - fix that first."); return; }
              setTestOpen(true);
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-2 bg-surface-1 px-3 text-[13px] font-medium text-ink transition-colors hover:border-line-3 hover:bg-surface-3"
          >
            <FlaskConical aria-hidden="true" className="h-3.5 w-3.5 text-ink-3" /> Test Workflow
          </button>
        )}
        {unpublishedChanges && canEdit && (
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={busy} onClick={discardChanges} className="inline-flex h-8 items-center rounded-lg px-2.5 text-[13px] font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-50">Discard changes</button>
            {canPublish ? (
              <button type="button" disabled={busy} onClick={publishChanges} className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-white transition-colors hover:bg-[#3b76f6] disabled:opacity-50">
                {publishing && <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin" />} Publish changes
              </button>
            ) : (
              <LockedButton variant="default" size="sm" label="Publish workflows" requestKey="automation:publish_workflows" accountId={accountId} reason={lockReason}>
                Publish changes
              </LockedButton>
            )}
          </div>
        )}
        <div className="flex h-8 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px]" title={canPublish ? undefined : "You don't have permission to publish or unpublish workflows."}>
          <span className={cn("font-medium", published ? "text-ink-3" : "text-ink")}>Draft</span>
          <Switch checked={published} disabled={publishing || !canPublish} onCheckedChange={togglePublish} aria-label={published ? "Published - switch off to unpublish" : "Draft - switch on to publish"} />
          <span className={cn("font-medium", published ? "text-emerald-300" : "text-ink-3")}>Publish</span>
          {!canPublish && (
            <LockedButton iconOnly variant="ghost" size="icon" className="-mr-1.5 h-6 w-6" label="Publish workflows" requestKey="automation:publish_workflows" accountId={accountId} reason={lockReason} />
          )}
        </div>
      </header>

      {/* tabs */}
      <nav className="flex h-10 shrink-0 items-end justify-center gap-1 overflow-x-auto border-b border-line bg-surface-1" aria-label="Workflow sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            aria-current={tab === t.id ? "page" : undefined}
            className={cn("relative h-10 shrink-0 px-3 text-[13px] font-medium transition-colors after:absolute after:inset-x-2 after:-bottom-px after:h-[2px] after:rounded-full", tab === t.id ? "text-ink after:bg-primary" : "text-ink-3 after:bg-transparent hover:text-ink-2")}
          >
            {t.label}
          </button>
        ))}
      </nav>

      {readOnly && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-4 py-2 text-[13px] text-ink-2">
          <Eye aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1">View only. You can look at this workflow and its history, but not change, test or publish it. A sub-account admin can give you edit access.</span>
          <RequestAccessButton variant="outline" size="sm" className="h-7 shrink-0 px-2" accountId={accountId} requestKey="automation:edit_workflows" label="Edit workflows">
            Request edit access
          </RequestAccessButton>
        </div>
      )}
      {conflict && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-red-500/30 bg-red-500/10 px-4 py-2 text-[13px] text-red-200">
          <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {conflictBy ? (conflictBy.label || conflictBy.name) : "Someone else"} saved this workflow{conflict.at ? ` at ${new Date(conflict.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}. Your latest edits are not saved yet.
          </span>
          <Button type="button" size="sm" variant="outline" onClick={loadTheirs}>Load their version</Button>
          <Button type="button" size="sm" onClick={keepMine}>Keep mine</Button>
        </div>
      )}

      {/* body */}
      <div className="relative flex min-h-0 flex-1">
        {tab === "builder" && <LeftRail active={rail} onSelect={(id) => { if (id === "shortcuts") setShortcutsOpen(true); else { setSelected(null); setPicker(null); setRail(id); } }} issueCount={issues.length} />}
        <div className={cn("relative min-w-0 flex-1", tab === "builder" ? "overflow-hidden" : "overflow-auto")}>
          {tab === "builder" && (
            <>
              {unpublishedChanges && (
                <div className="pointer-events-none absolute inset-x-0 top-0 z-30 flex justify-center px-4 pt-3">
                  <p className="pointer-events-auto inline-flex max-w-xl items-center gap-2 rounded-full border border-amber-500/30 bg-[hsl(var(--warn-ground))] px-3.5 py-1.5 text-[12px] text-amber-200">
                    <Info aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                    {canPublish ? "You're editing a draft. Contacts follow the live version until you press Publish changes." : "You're editing a draft. Contacts follow the live version until someone who can publish publishes your changes."}
                  </p>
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
                readOnly={readOnly}
                counts={counts}
                notes={workflow.notes || []}
                onAddNote={addNote}
                onNoteChange={changeNote}
                onNoteDelete={deleteNote}
                onBackgroundClick={() => { setSelected(null); setPicker(null); }}
                onSelect={(s) => { setPicker(null); setSelected(s); }}
                onAddTrigger={() => { setSelected(null); setPicker({ type: "trigger" }); }}
                onAddStep={(loc) => { setSelected(null); setPicker({ type: "step", loc }); }}
                onAddAtEnd={() => { setSelected(null); setRail(null); (workflow.triggers || []).length ? setPicker({ type: "step", loc: { parentId: null, slot: "root", index: (workflow.steps || []).length } }) : setPicker({ type: "trigger" }); }}
                onMoveStep={moveStepTo}
                onInsertNew={insertNewAt}
                onDuplicate={duplicateStep}
                onDelete={deleteStep}
                onDeleteTrigger={deleteTrigger}
              />
              {!readOnly && issues.length > 0 && (workflow.triggers || []).length > 0 && (workflow.steps || []).length > 0 && (!published || unpublishedChanges) && (
                <p className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-full border border-line-2 bg-surface-2 px-3.5 py-1.5 text-[12px] text-ink-2">
                  {issues.length} thing{issues.length > 1 ? "s" : ""} to fix before publishing{published ? " these changes" : ""}
                </p>
              )}
            </>
          )}
          {tab === "settings" && (
            <SettingsTab
              workflow={workflow}
              commit={commit}
              issues={issues}
              readOnly={readOnly}
              lookups={lookups}
              isAdmin={isAdmin}
              accountId={accountId}
              onOwnerChanged={(uid) => { setWorkflow((w) => ({ ...w, owner_uid: uid })); refreshStamp(); }}
            />
          )}
          {tab === "enrollment" && <EnrollmentHistory accountId={accountId} workflowId={workflow.id} workflow={workflow} canEdit={canEdit} published={published} />}
          {tab === "logs" && <ExecutionLogs accountId={accountId} workflowId={workflow.id} workflow={workflow} canEdit={canEdit} />}
        </div>
        {tab === "builder" && panel}
      </div>

      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
      {testOpen && (
        <TestDialog
          accountId={accountId}
          workflow={workflow}
          testsLive={unpublishedChanges}
          onClose={() => setTestOpen(false)}
          onDone={() => setTab("logs")}
        />
      )}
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
    error: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: "Not saved. Retry", tone: "text-red-300" },
    denied: { icon: <CloudOff aria-hidden="true" className="h-4 w-4" />, text: "No permission to save", tone: "text-red-300" },
    conflict: { icon: <AlertTriangle aria-hidden="true" className="h-4 w-4" />, text: "Not saved: changed by someone else", tone: "text-amber-400" },
  }[state] || { icon: null, text: "", tone: "" };
  return (
    <button type="button" disabled={state !== "error"} onClick={onRetry} className={cn("inline-flex items-center gap-1.5 text-[12.5px]", map.tone)} aria-live="polite">
      {map.icon} {map.text}
    </button>
  );
}

/** A text input that follows `value` (undo / redo, another tab) but only commits when you leave it. */
function useFieldText(value) {
  const [text, setText] = useState(value || "");
  useEffect(() => { setText(value || ""); }, [value]);
  return [text, setText];
}

function SettingsTab({ workflow, commit, issues, readOnly, lookups, isAdmin, accountId, onOwnerChanged }) {
  const settings = workflow.settings || {};
  const setSetting = (patch) => commit((w) => ({ ...w, settings: { ...(w.settings || {}), ...patch } }));
  const [name, setName] = useFieldText(workflow.name);
  const owner = workflow.owner_uid ? resolveStaffMember(workflow.owner_uid, lookups.staff) : null;
  const [newOwner, setNewOwner] = useState("");
  const [transferring, setTransferring] = useState(false);

  const transfer = async () => {
    const member = lookups.staff.find((m) => m.id === newOwner);
    if (!member) return;
    if (!(await confirmAction({
      title: `Make ${member.label || member.name} the owner?`,
      description: "Emails from this workflow are then sent from their connected mailbox, and their permissions apply to what the workflow does.",
      confirmText: "Transfer Ownership",
      tone: "default",
    }))) return;
    setTransferring(true);
    try {
      await workflowCallable(functions, "transferWorkflowOwner")({ accountId, automationId: workflow.id, newOwnerUid: member.id });
      onOwnerChanged(member.id);
      setNewOwner("");
      toast.success(`${member.label || member.name} now owns this workflow.`);
    } catch (err) {
      toast.error(callableErrorMessage(err, "Could not transfer ownership."));
    } finally {
      setTransferring(false);
    }
  };

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-4 sm:p-6">
      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">General</h2>
        <fieldset disabled={readOnly} className="m-0 min-w-0 space-y-4 border-0 p-0">
          <Field label="Workflow name">
            <TextInput
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => { const t = name.trim(); if (!t) setName(workflow.name || ""); else if (t !== workflow.name) commit((w) => ({ ...w, name: t })); }}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
          </Field>
          <Field label="Description" hint="Only visible to your team.">
            <TextArea value={workflow.description || ""} maxLength={2000} onChange={(e) => commit((w) => ({ ...w, description: e.target.value }), { coalesce: "settings:description" })} />
          </Field>
          <div className="flex items-center gap-3 text-sm text-ink-2">Status <StatusPill status={isPublished(workflow) ? "published" : "draft"}>{statusLabel(workflow)}</StatusPill></div>
        </fieldset>
      </section>

      <section className="panel p-5">
        <h2 className="mb-1 text-[14px] font-semibold text-ink">Owner and sender</h2>
        <p className="mb-4 text-[13px] text-ink-3">Emails from this workflow are sent from the owner's connected mailbox (else the sub-account's email service), and the owner's permissions apply to what it does.</p>
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
          Owner: <span className="font-medium text-ink">{owner ? (owner.label || owner.name) : workflow.owner_uid ? "A former team member" : "Not set"}</span>
          {owner?.email && <span className="text-ink-3">({owner.email})</span>}
        </div>
        {isAdmin ? (
          <div className="mt-4 flex flex-wrap items-end gap-2">
            <Field label="Transfer ownership to" className="min-w-[220px] flex-1">
              <NativeSelect value={newOwner} onChange={(e) => setNewOwner(e.target.value)}>
                <option value="">Select a team member…</option>
                {lookups.staff.filter((m) => m.id !== workflow.owner_uid).map((m) => <option key={m.id} value={m.id}>{m.label || m.name}{m.email ? ` (${m.email})` : ""}</option>)}
              </NativeSelect>
            </Field>
            <Button type="button" variant="outline" disabled={!newOwner || transferring} onClick={transfer}>
              {transferring && <Loader2 aria-hidden="true" className="animate-spin" />} Transfer ownership
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-xs text-ink-3">Only sub-account admins can transfer ownership.</p>
        )}
      </section>

      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">Enrollment</h2>
        <fieldset disabled={readOnly} className="m-0 min-w-0 space-y-5 border-0 p-0">
          <ToggleRow
            title="Allow re-entry"
            desc="Let the same contact enter this workflow again after they finished it. Off: each contact is enrolled only once, ever (appointment triggers always allow repeat entries). A contact is never in the same workflow twice at the same time."
            checked={settings.allow_reenrollment !== false}
            disabled={readOnly}
            onChange={(v) => setSetting({ allow_reenrollment: v })}
          />
          <ToggleRow
            title="Stop on response"
            desc="If this workflow has messaged a contact and they reply on that channel (text, WhatsApp, email, website chat, Facebook or Instagram) while they are waiting, remove them from the workflow - so a follow-up sequence stops once someone answers."
            checked={Boolean(settings.stop_on_response)}
            disabled={readOnly}
            onChange={(v) => setSetting({ stop_on_response: v })}
          />
        </fieldset>
      </section>

      <section className="panel p-5">
        <h2 className="mb-4 text-[14px] font-semibold text-ink">Time Window</h2>
        <TimeWindowSettings settings={settings} onChange={setSetting} accountTimezone={lookups.timezone} readOnly={readOnly} />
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

function ToggleRow({ title, desc, checked, onChange, disabled = false }) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <p className="text-[13.5px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-[13px] leading-5 text-ink-3">{desc}</p>
      </div>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={title} />
    </div>
  );
}

/** Outcome of a dry-run step -> the pill tone it gets. */
/** Dry-run outcome -> the icon's status (runLabels.DRY_RUN_OUTCOMES: would_run, would_fail, no_change, wait, ...). */
function outcomeStatus(outcome) {
  const tone = dryRunOutcome(outcome).tone;
  return tone === "stopped" ? "skipped" : tone;
}

/**
 * Test a workflow on one contact. Dry run (default): the server walks the steps and says what each one WOULD do -
 * nothing is sent or changed. A real test (dry run off, after a confirm) really sends and changes things.
 */
function TestDialog({ accountId, workflow, testsLive, onClose, onDone }) {
  const [contact, setContact] = useState(null);
  const [term, setTerm] = useState("");
  const [dryRun, setDryRun] = useState(true);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const stepNames = useMemo(() => Object.fromEntries(flattenSteps(workflow.steps || []).map((s) => [s.id, stepLabel(s)])), [workflow]);

  // Something sensible is selected as soon as the first contacts arrive.
  useEffect(() => {
    let cancelled = false;
    firstContacts(accountId, 1).then((list) => { if (!cancelled && list[0]) setContact((c) => c || list[0]); }).catch(() => null);
    return () => { cancelled = true; };
  }, [accountId]);

  const run = async () => {
    if (!contact || running) return;
    if (!dryRun && !(await confirmAction({
      title: `Send real messages to ${contactDisplayName(contact)}?`,
      description: "This is a real run: SMS, WhatsApp messages and emails are sent to this contact, tags and fields are changed and tasks are created. Wait steps are skipped.",
      confirmText: "Run Real Test",
    }))) return;
    setRunning(true);
    try {
      const res = await workflowCallable(functions, "testWorkflow")({ accountId, automationId: workflow.id, contactId: contact.id, dry_run: dryRun });
      setResult({ dryRun, ...(res.data || {}) });
    } catch (err) {
      toast.error(callableErrorMessage(err, "The test could not run."));
    } finally {
      setRunning(false);
    }
  };

  const items = !result ? [] : Array.isArray(result.plan)
    ? result.plan.map((p, i) => ({ key: `${p.stepId || "p"}_${i}`, name: stepNames[p.stepId] || STEP_BY_TYPE[p.type]?.label || p.type || "Step", status: outcomeStatus(p.outcome), outcome: p.outcome ? dryRunOutcome(p.outcome).label : "", detail: p.detail || "" }))
    : (result.steps || []).map((s, i) => ({ key: `${s.index ?? i}`, name: runStepName(s, stepNames, (t) => STEP_BY_TYPE[t]?.label || ""), status: s.status, outcome: "", detail: s.message || "" }));

  return (
    <Dialog open onOpenChange={(v) => { if (!v && !running) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] max-w-lg flex-col gap-0 p-0" onEscapeKeyDown={keepComboboxEscape}>
        <div className="border-b border-line px-5 py-4 pr-12">
          <DialogTitle className="text-[15px] font-semibold text-ink">Test Workflow</DialogTitle>
          <DialogDescription className="mt-0.5 text-[13px] text-ink-3">Walks through every step once for the contact you pick. Wait steps are skipped.</DialogDescription>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {testsLive && (
            <p className="rounded-lg border border-line bg-surface-2 p-3 text-[12.5px] text-ink-2">This tests the live version. Your unpublished changes are not included until you publish them.</p>
          )}
          {!result ? (
            <>
              <div>
                <label htmlFor="wf-test-contact" className="mb-1.5 block text-[13px] font-medium text-ink-2">Contact</label>
                <ContactPicker id="wf-test-contact" accountId={accountId} term={term} onTermChange={setTerm} onPick={(c) => { setContact(c); setTerm(""); }} placeholder="Search contacts by name, email or phone…" />
                <p className="mt-2 text-[12.5px] text-ink-3">
                  {contact ? <>Testing with <span className="font-medium text-ink">{contactDisplayName(contact)}</span>{contact.email || contact.phone ? ` (${contact.email || contact.phone})` : ""}</> : "Pick a contact to test with."}
                </p>
              </div>
              <div className="flex items-start justify-between gap-4 rounded-lg border border-line p-3">
                <div>
                  <p className="text-[13.5px] font-medium text-ink">Dry run (don't send anything)</p>
                  <p className="mt-0.5 text-[12.5px] text-ink-3">{dryRun ? "Shows what each step would do. Nothing is sent and nothing changes." : "Off: this is a real run. Messages are sent and the contact is changed."}</p>
                </div>
                <Switch checked={dryRun} onCheckedChange={setDryRun} aria-label="Dry run (don't send anything)" />
              </div>
              {!dryRun && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-300">
                  This is a <strong>real</strong> run: SMS, WhatsApp messages and emails are actually sent to this contact, tags and fields are changed, tasks are created.
                </div>
              )}
            </>
          ) : (
            <div>
              <div className="mb-3 flex flex-wrap items-center gap-2 text-sm text-ink-2">
                {result.dryRun
                  ? <>Dry run for <span className="font-medium text-ink">{contactDisplayName(contact)}</span> - nothing was sent. This is what would happen:</>
                  : <>Result for <span className="font-medium text-ink">{contactDisplayName(contact)}</span> {result.status && <StatusPill status={result.status} />}</>}
              </div>
              {items.length === 0 ? (
                <p className="text-sm text-ink-3">No steps ran.</p>
              ) : (
                <ol className="space-y-2">
                  {items.map((s) => (
                    <li key={s.key} className="flex gap-2 rounded-lg border border-line p-2.5 text-sm">
                      <span className="mt-0.5">{s.status === "success" ? <Check aria-hidden="true" className="h-4 w-4 text-emerald-400" /> : s.status === "failed" ? <AlertTriangle aria-hidden="true" className="h-4 w-4 text-red-400" /> : <Minus aria-hidden="true" className="h-4 w-4 text-ink-3" />}</span>
                      <span className="min-w-0">
                        <span className="font-medium text-ink">{s.name}</span>
                        {s.outcome && <span className="ml-2 text-xs text-ink-3">{s.outcome}</span>}
                        {s.detail && <span className="block break-words text-ink-2">{s.detail}</span>}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
          <Button type="button" variant="ghost" disabled={running} onClick={onClose}>{result ? "Close" : "Cancel"}</Button>
          {result ? (
            result.dryRun
              ? <Button type="button" variant="outline" onClick={() => setResult(null)}>Test again</Button>
              : <Button type="button" onClick={() => { onDone(); onClose(); }}>View Execution Logs</Button>
          ) : (
            <Button type="button" disabled={!contact || running} onClick={run}>
              {running && <Loader2 aria-hidden="true" className="animate-spin" />} {running ? "Running…" : dryRun ? "Run Dry Test" : "Run Real Test"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
