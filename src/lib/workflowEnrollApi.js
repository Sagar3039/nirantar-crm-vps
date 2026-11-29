import { workflowCallable } from "@/lib/workflowsApi";
import { functions } from "@/lib/firebase";

/** Where a manual enrollment was started; shown in the workflow's Enrollment history ("Added from Contacts", ...). */
export const ENROLL_SOURCES = ["contacts", "pipeline", "import", "conversations", "builder", "api"];

/**
 * Select contacts → "Add to workflow" (Contacts, Opportunities, Import, Conversations, the workflow builder). The server
 * re-checks that every contact and the workflow belong to this sub-account, skips contacts that are already in the
 * workflow, and QUEUES the runs (it returns right away; the contacts appear in the history within a minute).
 * `source` is one of ENROLL_SOURCES.
 * Resolves to { enrolled, skipped, notFound, failed, workflowName, batchId, ... } - `enrolled` counts the contacts that
 * were accepted (queued), whichever name the server uses for it.
 */
export const enrollContactsInWorkflow = async ({ accountId, automationId, contactIds, source }) => {
  const data = (await workflowCallable(functions, "enrollContactsInWorkflow")({
    accountId,
    automationId,
    contactIds,
    source: ENROLL_SOURCES.includes(source) ? source : "api",
  })).data || {};
  const enrolled = Number(data.enrolled ?? data.queued ?? data.accepted ?? 0) || 0;
  return { ...data, enrolled };
};
