/**
 * Tenancy reads for the browser (what AuthContext and SubAccountSwitcher read from Firestore today). Registered
 * inside the authenticated /v1 scope of src/app.js, so req.uid / req.token are set.
 *
 *   GET /v1/me                       { profile, agencies, subAccounts, maintenance }
 *                                    profile = Users/{uid} as the Firestore document (null when there is none yet)
 *                                    subAccounts = the switcher list (summaries); platform admins: ?agency_id= narrows
 *   GET /v1/agencies/:agencyId       { agency }                            (Agency read rule)
 *   GET /v1/accounts/:accountId      { subAccount, locks, maintenance, access }  (SubAccount read rule; `access` says
 *                                    whether contacts etc. can be opened, with the Firebase message when not)
 *
 * These read PostgreSQL directly (no 30 s cache): the profile screen should show a role change at once. Writes to
 * tenancy (roles, invitations, sub-account settings) are not here yet: docs/vps/ROADMAP_STATUS.md.
 */
import * as tenancy from "../repo/tenancy.js";
import { authorize, canReadAgency, canReadSubAccount, isAgencyOwner, isPlatformAdmin } from "../auth/permissions.js";
import { isId } from "../lib/ids.js";

const LIST_LIMIT = 2000;

/** The switcher's candidate ids: assigned + server-granted (not "disabled in this sub-account"). */
function memberIds(profile) {
  const assigned = Array.isArray(profile?.assigned_subaccounts) ? profile.assigned_subaccounts : [];
  const access = profile?.subaccount_access || {};
  const scoped = Object.keys(access).filter((id) => access[id]?.status !== "suspended");
  return [...new Set([...assigned, ...scoped].filter((id) => typeof id === "string" && id))];
}

const verifiedEmail = (token) => (token?.email_verified === true && typeof token.email === "string" ? token.email.trim().toLowerCase() : null);
const isChat = (req) => Boolean(req.token?.chat_session || String(req.uid || "").startsWith("chat_"));

export function tenancyRoutes(api, { pool, HttpError, linkProfile = null }) {
  const platformConfig = () => tenancy.getPlatformSetting(pool, "platform_config");

  api.get("/me", async (req) => {
    if (isChat(req)) throw new HttpError(403, "permission-denied", "This sign-in is for website chat only.");
    let [profile, platform] = await Promise.all([tenancy.getUserDoc(pool, req.uid), platformConfig()]);
    // First sign-in: an invite placeholder / owner e-mail is linked to this uid (verified e-mail only, src/admin/team.js).
    if (!profile && linkProfile && (await linkProfile(req))) profile = await tenancy.getUserDoc(pool, req.uid);
    const maintenance = platform?.maintenanceMode === true;
    if (!profile || profile.status !== "active") return { profile, agencies: [], subAccounts: [], maintenance };

    if (isPlatformAdmin(profile)) {
      const agencyId = typeof req.query?.agency_id === "string" && isId(req.query.agency_id) ? req.query.agency_id : null;
      const [agencies, subAccounts] = await Promise.all([
        tenancy.listAgencies(pool, { limit: LIST_LIMIT }),
        tenancy.listAllSubAccounts(pool, { agencyId, limit: LIST_LIMIT }),
      ]);
      return { profile, agencies, subAccounts, maintenance };
    }

    const home = profile.agency_id || null;
    const candidates = await tenancy.listCandidateSubAccounts(pool, {
      agencyId: isAgencyOwner(profile) ? home : null,
      ids: memberIds(profile),
      uid: req.uid,
      ownerEmail: verifiedEmail(req.token),
      limit: LIST_LIMIT,
    });
    const subAccounts = candidates.filter((s) => canReadSubAccount({ uid: req.uid, token: req.token, profile, subAccount: s }));
    const agencies = home ? await tenancy.listAgencies(pool, { ids: [home] }) : [];
    return { profile, agencies, subAccounts, maintenance };
  });

  api.get("/agencies/:agencyId", async (req) => {
    const { agencyId } = req.params;
    if (!isId(agencyId)) throw new HttpError(400, "invalid-argument", "agencyId is required.");
    const profile = await tenancy.getUserDoc(pool, req.uid);
    if (!canReadAgency({ uid: req.uid, token: req.token, profile }, agencyId)) throw new HttpError(403, "permission-denied", "You do not have access to this agency.");
    const agency = await tenancy.getAgencyDoc(pool, agencyId);
    if (!agency) throw new HttpError(404, "not-found", "Agency not found.");
    return { agency };
  });

  api.get("/accounts/:accountId", async (req) => {
    const { accountId } = req.params;
    if (!isId(accountId)) throw new HttpError(400, "invalid-argument", "accountId is required.");
    const [profile, subAccount, locks, platform] = await Promise.all([
      tenancy.getUserDoc(pool, req.uid),
      tenancy.getSubAccountDoc(pool, accountId),
      tenancy.getLocks(pool, accountId),
      platformConfig(),
    ]);
    const maintenance = platform?.maintenanceMode === true;
    const ctx = { uid: req.uid, token: req.token, profile, accountId, subAccount, locks, maintenance };
    // 404 for a missing sub-account, like checkAccountAccess (the contacts routes answer the same).
    if (!subAccount) throw new HttpError(404, "not-found", "Sub-account not found.");
    if (!canReadSubAccount(ctx)) throw new HttpError(403, "permission-denied", "You do not have access to this sub-account.");
    const r = authorize(ctx, { module: "contacts", action: "view" });
    const access = r.ok ? { ok: true } : { ok: false, code: r.code, message: r.message };
    return { subAccount, locks, maintenance, access };
  });
}
