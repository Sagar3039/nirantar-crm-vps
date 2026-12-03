/**
 * Data side of the Workflows list (VPS API): team names, recent runs, re-link lookups for another sub-account and the
 * (atomic) creation of imported / copied workflows. The pure rules live in workflowListModel.js / workflowTransfer.js.
 */
import { useCallback, useEffect, useState } from "react";
import { getSubAccountDoc } from "@/lib/tenancyApi";
import { listAssignees } from "@/lib/crmApi";
import { scopedList } from "@/lib/accountDocs";
import { listRuns } from "@/lib/workflowsApi";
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
    // newest first, test runs left out (src/lib/workflowsApiModel.js runsQuery)
    listRuns(accountId, { days, max })
      .then((runs) => { if (alive) setState({ runs: (runs || []).filter((r) => !r.is_test), error: false }); })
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
  const scoped = (coll) => scopedList(coll, accountId).catch(() => []);
  const [emailTemplates, smsRaw, snippets, pipelines, triggerLinks, campaigns, forms, customFields, workflows, staff, subAccount, courses] = await Promise.all([
    scoped("EmailTemplate"), scoped("SmsTemplate"), scoped("Snippet"), scoped("Pipeline"), scoped("TriggerLink"), scoped("Campaign"), scoped("Form"),
    scoped("CustomField"), scoped("Automation"), listAssignees(accountId).catch(() => []),
    getSubAccountDoc(accountId).catch((err) => (err?.code === "not-found" ? null : Promise.reject(err))),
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

const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** A new 20-character id for an Automation (so workflows imported together can point at each other). */
export const newAutomationId = () => {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ID_CHARS[b % ID_CHARS.length]).join("");
};

/**
 * Create imported / copied workflows in a sub-account all at once: either every one is created, or none (no half-done
 * imports), through the VPS batch route.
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
