/**
 * Data helpers for Memberships (staff side), on the VPS API (src/lib/sitesApi.js, server/src/memberships).
 * Course / CourseModule / Lesson are written through the content routes; offers are saved, and content is deleted,
 * through the staff routes (they also remove members' progress and keep offers consistent). Member / MemberAccess /
 * LessonProgress are read-only here. Firebase-zero: nothing here reads Firestore.
 */
import { reorderList, orderUpdates, normalizeEmail, isActiveGrant } from "./membershipsModel";
import { msRequest, msCreateContent, msPatchContent, msDeleteContent, msGetContent, msGetOffer, msDeleteOffer, msOrder, msLessonCount, msMembers, msMembersByIds, msGrantsFor, msCall } from "@/lib/sitesApi";
import { CONTENT_KINDS, applyRest, membershipListRequest } from "@/lib/sitesApiModel";
import { getSubAccountDoc } from "@/lib/tenancyApi";

/*
 * patchDoc / removeDoc / getOne carry no account id, so the account of the last list / create call (the Memberships
 * page always lists first) is remembered for them.
 */
let current = null;
const remember = (accountId) => {
  if (accountId) current = accountId;
  return accountId || null;
};
const unavailable = (what) => Promise.reject(Object.assign(new Error(`${what} is not available on the new server.`), { code: "unimplemented" }));
const needAccount = () => {
  if (!current) throw Object.assign(new Error("Open the Memberships page of a sub-account first."), { code: "failed-precondition" });
  return current;
};

export { byOrder } from "./membershipsModel";

export async function listDocs(coll, filters) {
  remember(filters?.sub_account_id);
  if (coll === "Membership") return []; // legacy Membership docs are not on the VPS
  const r = membershipListRequest(coll, filters);
  if (!r) throw new Error(`${coll} lists are not available on the VPS.`);
  const out = await msRequest("GET", r.path, { query: r.query });
  return applyRest(out[r.key] || [], r.rest);
}

export async function getOne(coll, id) {
  if (coll === "SubAccount") return getSubAccountDoc(id).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  const a = needAccount();
  if (CONTENT_KINDS.includes(coll)) return msGetContent(a, coll, id).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  if (coll === "Offer") return msGetOffer(a, id).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
  return unavailable(coll);
}

export async function createDoc(coll, data) {
  const a = remember(data?.sub_account_id);
  if (!a || !CONTENT_KINDS.includes(coll)) return unavailable(`Creating ${coll}`);
  return (await msCreateContent(a, coll, data)).id;
}

export const patchDoc = (coll, id, data) => {
  if (coll === "Membership") return Promise.resolve();
  if (!CONTENT_KINDS.includes(coll)) return unavailable(`Changing ${coll}`);
  return msPatchContent(needAccount(), coll, id, data);
};
export const removeDoc = (coll, id) => {
  if (CONTENT_KINDS.includes(coll)) return msDeleteContent(needAccount(), coll, id);
  if (coll === "Offer") return msDeleteOffer(needAccount(), id);
  return unavailable(`Deleting ${coll}`);
};

/** Move list[from] to `to` and write every changed `order` in one request. Returns the new list (orders 0..n-1). */
export async function reorder(coll, list, from, to) {
  const next = reorderList(list, from, to);
  const writes = orderUpdates(next);
  if (writes.length) {
    if (!CONTENT_KINDS.includes(coll)) await unavailable(`Reordering ${coll}`);
    await msOrder(needAccount(), coll, writes);
  }
  return next.map((it, i) => ({ ...it, order: i }));
}

/**
 * Move a lesson into another module at `toIndex`, renumbering both modules, in one request.
 * Returns { source, target } lists with fresh orders.
 */
export async function moveLessonToModule(lesson, sourceList, targetList, toModuleId, toIndex) {
  const source = sourceList.filter((l) => l.id !== lesson.id);
  const target = targetList.filter((l) => l.id !== lesson.id);
  const at = Math.max(0, Math.min(Number.isInteger(toIndex) ? toIndex : target.length, target.length));
  target.splice(at, 0, { ...lesson, module_id: toModuleId });
  const orders = [{ id: lesson.id, order: at, module_id: toModuleId }, ...orderUpdates(source), ...orderUpdates(target).filter((w) => w.id !== lesson.id)];
  await msOrder(needAccount(), "Lesson", orders);
  return { source: source.map((it, i) => ({ ...it, order: i })), target: target.map((it, i) => ({ ...it, order: i })) };
}

/** Lessons in one course, counted by the server. */
export async function countLessons(accountId, courseId) {
  remember(accountId);
  return msLessonCount(accountId, courseId);
}

export const MEMBERS_PAGE = 50;

/** One page of members, newest first. `cursor`: the previous page's cursor. */
export async function listMembersPage(accountId, { cursor = null, pageSize = MEMBERS_PAGE } = {}) {
  remember(accountId);
  const r = await msMembers(accountId, { cursor: cursor || null, limit: pageSize });
  return { items: r.members || [], cursor: r.nextCursor, hasMore: Boolean(r.nextCursor), ordered: true };
}

/** Exact email lookup (finds members that are not loaded yet). */
export async function findMemberByEmail(accountId, email) {
  const e = normalizeEmail(email);
  if (!e) return [];
  return listDocs("Member", { sub_account_id: accountId, email: e });
}

/** Members by id. */
export async function membersByIds(accountId, ids) {
  return msMembersByIds(accountId, [...new Set(ids)].filter(Boolean));
}

/** Access grants for some members (only the loaded page, never the whole account). */
export async function grantsForMembers(accountId, memberIds) {
  return msGrantsFor(accountId, [...new Set(memberIds)].filter(Boolean));
}

/** Active grants of one offer (for the offer filter). */
export async function activeGrantsForOffer(accountId, offerId) {
  const all = await listDocs("MemberAccess", { sub_account_id: accountId, offer_id: offerId });
  return all.filter(isActiveGrant);
}

export async function callFn(name, data) {
  try {
    remember(data?.accountId);
    return await msCall(name, data);
  } catch (err) {
    const e = new Error(String(err?.message || "Something went wrong. Please try again.").replace(/^.*?:s*(?=[A-Z])/, ""));
    e.code = err?.code;
    throw e;
  }
}

/** The staff callable: membershipsStaff({ accountId, action, ...payload }). */
export const staffCall = (accountId, action, payload = {}) => callFn("membershipsStaff", { accountId, action, ...payload });

/** Delete a course / module / lesson server-side (also deletes progress and removes a course from offers). */
export const deleteContent = (accountId, kind, id) => staffCall(accountId, "deleteContent", { kind, id });

export const saveOffer = (accountId, offer) => staffCall(accountId, "saveOffer", { offer });

export const portalUrl = (accountId) => `${window.location.origin}/portal/${accountId}`;
