import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";

/**
 * Conversations → select contacts → "Add to workflow". The server re-checks that every contact and the workflow belong
 * to this sub-account and skips contacts that are already in the workflow.
 * Resolves to { enrolled, skipped, notFound, failed, workflowName, batchId }.
 */
export const enrollContactsInWorkflow = async ({ accountId, automationId, contactIds }) =>
  (await httpsCallable(functions, "enrollContactsInWorkflow")({ accountId, automationId, contactIds })).data;
