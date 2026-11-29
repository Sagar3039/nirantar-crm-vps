/**
 * Loader steps "sites" and "memberships" (load.mjs), through the server's own upserts:
 *   sites        Site, SitePage (+ daily counters), SiteSlug, SiteDomain (verification kept), UrlRedirect
 *                -> 701_sites.sql tables (server/src/sites/repo.js upsert*Doc). SiteVisit (30-day dedupe) is not loaded.
 *   memberships  Course, CourseModule, Lesson, Offer, Member, MemberAccess, LessonProgress
 *                -> 702_memberships.sql tables (server/src/memberships/repo.js upsert*Doc). MemberClaim (the Firebase
 *                custom-claim mirror) is not loaded: access is decided from members / member_access on the VPS.
 * Order matters: members before their grants and progress (foreign keys). Documents of sub-accounts not in the export
 * are rejected like the other steps; each document is its own savepoint (a bad one is counted, the rest load).
 */
import { cleanValue } from "./map.mjs";
import { upsertSiteDoc, upsertSitePageDoc, upsertSiteSlugDoc, upsertSiteDomainDoc, upsertUrlRedirectDoc } from "../../../server/src/sites/repo.js";
import { upsertContentDoc, upsertOfferDoc, upsertMemberDoc, upsertMemberAccessDoc, upsertLessonProgressDoc } from "../../../server/src/memberships/repo.js";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

export const SITE_COLLECTIONS = [
  ["Site", (c, id, d) => upsertSiteDoc(c, id, d)],
  ["SitePage", (c, id, d) => upsertSitePageDoc(c, id, d), (d) => text(d.site_id) && text(d.page_id)],
  ["SiteSlug", (c, id, d) => upsertSiteSlugDoc(c, id, d), (d) => text(d.site_id)],
  ["SiteDomain", (c, id, d) => upsertSiteDomainDoc(c, id, d), (d) => text(d.site_id)],
  ["UrlRedirect", (c, id, d) => upsertUrlRedirectDoc(c, id, d), (d) => text(d.target_url)],
];
export const MEMBERSHIP_COLLECTIONS = [
  ["Course", (c, id, d) => upsertContentDoc(c, "Course", id, d)],
  ["CourseModule", (c, id, d) => upsertContentDoc(c, "CourseModule", id, d), (d) => text(d.course_id)],
  ["Lesson", (c, id, d) => upsertContentDoc(c, "Lesson", id, d), (d) => text(d.course_id)],
  ["Offer", (c, id, d) => upsertOfferDoc(c, id, d)],
  ["Member", (c, id, d) => upsertMemberDoc(c, id, d), (d) => text(d.email)],
  ["MemberAccess", (c, id, d) => upsertMemberAccessDoc(c, id, d), (d) => text(d.member_id) && text(d.offer_id)],
  ["LessonProgress", (c, id, d) => upsertLessonProgressDoc(c, id, d), (d) => text(d.member_id) && text(d.lesson_id) && text(d.course_id)],
];

/** One step: every collection of `plan` in order. Same helpers as the other steps (passed in by load.mjs). */
export async function loadDocs({ plan, client, ctx, report, usable, readCollection, newStats, reject, bump, noteVersion, flushVersions, log }) {
  for (const [key, upsert, valid] of plan) {
    const st = (report.collections[key] = newStats());
    if (usable(key) !== "ok") { st.note = usable(key) === "missing" ? "not in the export" : "export not finished"; continue; }
    for await (const r of readCollection(key)) {
      st.read++;
      if (!r || r._bad || typeof r.id !== "string" || !r.id || r.id.includes("/") || !isObj(r.data)) { reject(st, `not a ${key}/{id} record`, r?.id); continue; }
      const d = cleanValue(r.data, ctx);
      const sub = text(d.sub_account_id);
      if (!sub) { reject(st, "missing sub_account_id", r.id); continue; }
      if (ctx.onlySub && sub !== ctx.onlySub) { bump(st.skipped, "other sub-account"); continue; }
      if (!ctx.subAccounts.has(sub) && !ctx.keepOrphans) { reject(st, "sub-account not in the SubAccount export", r.id); continue; }
      if (!d.agency_id && ctx.subAccounts.get(sub)?.agency_id) d.agency_id = ctx.subAccounts.get(sub).agency_id;
      if (valid && !valid(d)) { reject(st, "missing required fields", r.id); continue; }
      if (client) {
        await client.query("SAVEPOINT site_doc");
        try { await upsert(client, r.id, d); await client.query("RELEASE SAVEPOINT site_doc"); }
        catch (e) { await client.query("ROLLBACK TO SAVEPOINT site_doc"); reject(st, `not stored (${String(e.message).slice(0, 80)})`, r.id); continue; }
      }
      st.accepted++;
      noteVersion(key, r, sub);
    }
    if (client) await flushVersions();
    log(`${key}: read ${st.read}, accepted ${st.accepted}`);
  }
}
