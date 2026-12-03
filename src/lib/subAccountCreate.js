/**
 * New sub-accounts are created on the VPS only (server: server/src/admin/accounts.js createSubAccount). The VPS makes
 * the id, the rows, the default pipelines, the owner's access AND the owner's Firebase login with a "set your
 * password" e-mail (server/src/auth/firebaseAdmin.js). Nothing here touches Firebase.
 *
 *   createSubAccount({ agencyId, account })  -> { id, ...doc, onVps: true, owner?, warnings: [] }
 *       1. check (validation, rate limit, plan limit; nothing written)  2. create  3. the backend switch is read again
 */
import { refreshBackendConfig } from "@/lib/backendEnv";
import { vpsRequest } from "@/lib/vpsRecords";

const cleanError = (err) => {
  const e = new Error(err?.message?.replace(/^.*?:\s*(?=[A-Z])/, "").replace(/\s*\[\d{3}\]\s*$/, "") || "Something went wrong. Please try again.");
  e.code = err?.code;
  return e;
};

const vpsCall = (name, body) => vpsRequest("POST", `/v1/callables/${name}`, { body });

export async function createSubAccount({ agencyId, account }) {
  let created;
  try {
    await vpsCall("createSubAccount", { agencyId, account, check: true });
    created = await vpsCall("createSubAccount", { agencyId, account });
  } catch (err) {
    throw cleanError(err);
  }
  await refreshBackendConfig().catch(() => null);
  return { ...created, onVps: true, warnings: [] };
}
