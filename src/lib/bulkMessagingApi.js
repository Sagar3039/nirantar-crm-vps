import { httpsCallable } from "firebase/functions";
import { functions } from "@/lib/firebase";

const call = async (name, data) => (await httpsCallable(functions, name)(data)).data;

/** Creates a bulk SMS / email job. The server filters DND / unsubscribed contacts and runs it (now, scheduled or drip). */
export const startBulkMessage = (payload) => call("startBulkMessage", payload);
/** op: "pause" | "resume" | "run_now" | "cancel" */
export const controlBulkAction = (accountId, actionId, op) => call("controlBulkAction", { accountId, actionId, op });
export const sendBulkTestEmail = (payload) => call("sendBulkTestEmail", payload);
