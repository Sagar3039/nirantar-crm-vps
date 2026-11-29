/** Loads the fixture people and sub-accounts (helpers/fixtures.js) into the tenancy tables, like the export loader. */
import { USERS, SUBS } from "./fixtures.js";
import * as tenancy from "../../src/repo/tenancy.js";

export const AGENCIES = {
  A1: { name: "Agency One", status: "active", owner_uid: "agencyOwner", owner_email: "Owner@Example.test", created_at: "2026-09-01T10:00:00.000Z", labs: { agency_quick_notes: true } },
  A2: { name: "Agency Two", status: "active", owner_uid: "otherOwner", owner_email: "other@example.test", created_at: "2026-09-02T10:00:00.000Z" },
};

/** Extra sub-account fields used by the switcher / details tests (permission fields stay those of SUBS). */
export const SUB_EXTRAS = {
  S1: { name: "Sub One", city: "Pune", country: "IN", business_type: "retail", plan: "pro", created_date: "2026-09-03T10:00:00.000Z", settings: { auto_missed_call_text_back: true }, tags: ["VIP"] },
  S2: { name: "Sub Two", owner_email: "mailowner@example.test", created_date: "2026-09-04T10:00:00.000Z" },
  ORPHAN: { name: "Orphan" },
};

export async function seedTenancy(pool) {
  for (const [id, doc] of Object.entries(AGENCIES)) await tenancy.upsertAgencyDoc(pool, id, doc);
  for (const [id, doc] of Object.entries(SUBS)) await tenancy.upsertSubAccountDoc(pool, id, { ...SUB_EXTRAS[id], ...doc });
  for (const [uid, doc] of Object.entries(USERS)) await tenancy.upsertUserDoc(pool, uid, doc);
  await tenancy.upsertPlatformSetting(pool, "platform_config", { maintenanceMode: false, allowSelfRegistration: true });
}
