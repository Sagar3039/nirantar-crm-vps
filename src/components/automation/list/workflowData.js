/**
 * Firestore side of the Workflows list: team names, recent runs, re-link lookups for another sub-account and the
 * (atomic) creation of imported / copied workflows. The pure rules live in workflowListModel.js / workflowTransfer.js.
 */
import { useCallback, useEffect, useState } from "react";
import { collection, doc, getDoc, getDocs, limit, orderBy, query, where } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { listAssignees } from "@/lib/crmApi";
import { scopedList } from "@/lib/accountDocs";
import { listRuns, workflowsOnPostgres } from "@/lib/workflowsApi";
import { createWorkflowDocsIn } from "@/lib/workflowsStore";
import { MAX_IMPORT_WORKFLOWS } from "./workflowTransfer.js";

/** People of a sub-account [{ id, name, email }] (works for staff too, unlike listSubAccountStaff). */
export function useTeam(accountId) {
  const [team, setTeam] = useState([]);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    listAssignees(accountId).then((list) => { if (alive) setTeam(Array.isArray(list) ? list : []); }).catch(() => {});
    return () => { alive = false; };
  }, [accountId]);
  return team;
}

/**
 * Runs of the last `days` days in a sub-account (test runs left out), newest first: { runs, error, reload }.
 * runs is null while loading. Capped, so a very busy account sees its most recent runs.
 */
export function useRecentRuns(accountId, days = 30, max = 1500) {
  const [state, setState] = useState({ runs: null, error: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!accountId) return undefined;
    let alive = true;
    const since = new Date(Date.now() - days * 86400000).toISOString();
    if (workflowsOnPostgres(accountId)) {
      // the VPS: the same window, newest first, test runs left out (src/lib/workflowsApiModel.js runsQuery)
      listRuns(accountId, { days, max })
        .then((runs) => { if (alive) setState({ runs: (runs || []).filter((r) => !r.is_test), error: false }); })
        .catch(() => { if (alive) setState({ runs: [], error: true }); });
      return () => { alive = false; };
    }
    const base = collection(db, "AutomationRun");
    getDocs(query(base, where("sub_account_id", "==", accountId), where("created_at", ">=", since), orderBy("created_at", "desc"), limit(max)))
      // without the composite index: the latest runs, filtered here
      .catch(() => getDocs(query(base, where("sub_account_id", "==", accountId), limit(max))))
      .then((snap) => {
        if (!alive) return;
        const runs = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => !r.is_test && String(r.created_at || "") >= since);
        runs.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
        setState({ runs, error: false });
      })
      .catch(() => { if (alive) setState({ runs: [], error: true }); });
    return () => { alive = false; };
  }, [accountId, days, max, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}

export const isFailedRun = (r) => r?.status === "failed" || r?.status === "partial";

/** { [workflowId]: number of runs with a failed step } */
export function failedRunsByWorkflow(runs) {
  const out = {};
  for (const r of runs || []) if (isFailedRun(r) && r.automation_id) out[r.automation_id] = (out[r.automation_id] || 0) + 1;
  return out;
}

/**
 * What another sub-account has, by name, for re-linking a copied / imported workflow there (same shape as
 * useWorkflowLookups, names only). Fails loudly when the sub-account can't be read at all.
 */
export async function loadTransferLookups(accountId) {
  // Firestore, or the VPS API for a sub-account on the VPS (src/lib/accountDocs.js)
  const scoped = (coll) => scopedList(coll, accountId).catch(() => []);
  const [emailTemplates, smsRaw, snippets, pipelines, triggerLinks, campaigns, forms, customFields, workflows, staff, subAccount, courses] = await Promise.all([
    scoped("EmailTemplate"), scoped("SmsTemplate"), scoped("Snippet"), scoped("Pipeline"), scoped("TriggerLink"), scoped("Campaign"), scoped("Form"),
    scoped("CustomField"), scoped("Automation"), listAssignees(accountId).catch(() => []),
    getDoc(doc(db, "SubAccount", accountId)).then((s) => (s.exists() ? s.data() : null)),
    scoped("Course"),
  ]);
  if (!subAccount) throw Object.assign(new Error("Sub-account not found."), { code: "not-found" });
  // Membership lesson triggers re-link a lesson inside its course (workflowTransfer.js); no courses = no lessons to read.
  const liveCourses = courses.filter((c) => !c.deleted_at);
  const lessons = liveCourses.length ? await scoped("Lesson") : [];
  return {
    loading: false,
    timezone: typeof subAccount.timezone === "string" ? subAccount.timezone : "",
    emailTemplates: emailTemplates.map((t) => ({ id: t.id, name: t.name || t.subject || "" })),
    smsTemplates: [...smsRaw, ...snippets.filter((s) => s.type !== "email")].map((t) => ({ id: t.id, name: t.name || t.title || "" })),
    pipelines: pipelines.map((p) => ({ id: p.id, name: p.name || "", stages: (p.stages || []).map((st) => (typeof st === "string" ? { id: st, name: st } : { id: st.id, name: st.name })) })),
    triggerLinks: triggerLinks.map((l) => ({ id: l.id, name: l.name || l.key || "" })),
    campaigns: campaigns.filter((c) => c.type === "email" || c.type === "sms").map((c) => ({ id: c.id, name: c.name || "" })),
    forms: forms.filter((f) => !f.deleted_at).map((f) => ({ id: f.id, name: f.name || "" })),
    customFields: customFields.filter((f) => (f.object_type || "Contact") === "Contact").map((f) => ({ id: f.id, name: f.field_name || f.name || "" })),
    opportunityCustomFields: customFields.filter((f) => f.object_type === "Opportunity").map((f) => ({ id: f.id, name: f.field_name || f.name || "" })),
    workflows: workflows.filter((w) => !w.deleted_at).map((w) => ({ id: w.id, name: w.name || "" })),
    staff: (staff || []).map((m) => ({ id: m.id, name: m.name || m.email || "", email: m.email || "" })),
    courses: liveCourses.map((c) => ({ id: c.id, name: c.title || c.name || "" })),
    lessons: lessons.map((l) => ({ id: l.id, name: l.title || "", course_id: l.course_id || "" })),
  };
}

/** A Firestore id for a new Automation document (so workflows imported together can point at each other). */
export const newAutomationId = () => doc(collection(db, "Automation")).id;

/**
 * Create imported / copied workflows in a sub-account all at once: either every one is created, or none (no half-done
 * imports). Firestore batch, or the VPS batch route for a sub-account on the VPS.
 */
export async function createWorkflowDocs(accountId, built) {
  if (!built.length) return;
  if (built.length > MAX_IMPORT_WORKFLOWS) throw new Error(`At most ${MAX_IMPORT_WORKFLOWS} workflows at a time.`);
  await createWorkflowDocsIn(accountId, built);
}

/** Save JSON as a file download. */
export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
