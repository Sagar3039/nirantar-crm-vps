/**
 * Data helpers for Memberships (staff side). Course / CourseModule / Lesson are tenant docs the staff app writes
 * directly. Offers are saved, and content is deleted, through the membershipsStaff callable (it also removes
 * members' progress and keeps offers consistent). Member / MemberAccess / LessonProgress are read-only here and
 * change only through the member* / membershipsStaff callables (functions/src/growth/memberships.js).
 */
import {
  collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, writeBatch, orderBy, limit, startAfter,
  getCountFromServer, documentId,
} from "firebase/firestore";
import { httpsCallable } from "@/lib/callable";
import { db, functions } from "@/lib/firebase";
import { reorderList, orderUpdates, chunk, normalizeEmail, isActiveGrant } from "./membershipsModel";

export { byOrder } from "./membershipsModel";

export async function listDocs(coll, filters) {
  let q = collection(db, coll);
  for (const [k, v] of Object.entries(filters || {})) if (v !== undefined) q = query(q, where(k, "==", v));
  const snap = await getDocs(q);
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function getOne(coll, id) {
  const snap = await getDoc(doc(db, coll, id));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

export async function createDoc(coll, data) {
  const ref = await addDoc(collection(db, coll), { ...data, created_at: new Date().toISOString() });
  return ref.id;
}

export const patchDoc = (coll, id, data) => updateDoc(doc(db, coll, id), { ...data, updated_at: new Date().toISOString() });
export const removeDoc = (coll, id) => deleteDoc(doc(db, coll, id));

/** Move list[from] to `to` and write every changed `order` in one batch. Returns the new list (orders 0..n-1). */
export async function reorder(coll, list, from, to) {
  const next = reorderList(list, from, to);
  const writes = orderUpdates(next);
  if (writes.length) {
    const batch = writeBatch(db);
    for (const w of writes) batch.update(doc(db, coll, w.id), { order: w.order });
    await batch.commit();
  }
  return next.map((it, i) => ({ ...it, order: i }));
}

/**
 * Move a lesson into another module at `toIndex`, renumbering both modules, in one batch.
 * Returns { source, target } lists with fresh orders.
 */
export async function moveLessonToModule(lesson, sourceList, targetList, toModuleId, toIndex) {
  const source = sourceList.filter((l) => l.id !== lesson.id);
  const target = targetList.filter((l) => l.id !== lesson.id);
  const at = Math.max(0, Math.min(Number.isInteger(toIndex) ? toIndex : target.length, target.length));
  target.splice(at, 0, { ...lesson, module_id: toModuleId });
  const batch = writeBatch(db);
  const now = new Date().toISOString();
  batch.update(doc(db, "Lesson", lesson.id), { module_id: toModuleId, order: at, updated_at: now });
  for (const w of orderUpdates(source)) batch.update(doc(db, "Lesson", w.id), { order: w.order });
  for (const w of orderUpdates(target)) if (w.id !== lesson.id) batch.update(doc(db, "Lesson", w.id), { order: w.order });
  await batch.commit();
  return {
    source: source.map((it, i) => ({ ...it, order: i })),
    target: target.map((it, i) => ({ ...it, order: i })),
  };
}

/** Lessons in one course, counted server-side (one read per 1000 lessons instead of reading every body). */
export async function countLessons(accountId, courseId) {
  const snap = await getCountFromServer(query(collection(db, "Lesson"), where("sub_account_id", "==", accountId), where("course_id", "==", courseId)));
  return snap.data().count;
}

export const MEMBERS_PAGE = 50;

/**
 * One page of members, newest first. `cursor` is the last doc snapshot of the previous page.
 * Falls back to document-id order when the (sub_account_id, created_at desc) index isn't deployed yet,
 * so the list still loads; `ordered` tells the caller which order it got.
 */
export async function listMembersPage(accountId, { cursor = null, ordered = true, pageSize = MEMBERS_PAGE } = {}) {
  const base = [collection(db, "Member"), where("sub_account_id", "==", accountId)];
  const run = async (withOrder) => {
    const parts = [...base];
    if (withOrder) parts.push(orderBy("created_at", "desc"));
    if (cursor) parts.push(startAfter(cursor));
    parts.push(limit(pageSize + 1));
    const snap = await getDocs(query(...parts));
    const docs = snap.docs.slice(0, pageSize);
    return {
      items: docs.map((d) => ({ id: d.id, ...d.data() })),
      cursor: docs[docs.length - 1] || null,
      hasMore: snap.docs.length > pageSize,
      ordered: withOrder,
    };
  };
  if (!ordered) return run(false);
  try {
    return await run(true);
  } catch (err) {
    if (err?.code !== "failed-precondition" || cursor) throw err;
    console.warn("[memberships] Member(sub_account_id, created_at desc) index missing; listing by id instead.");
    return run(false);
  }
}

/** Exact email lookup (finds members that are not loaded yet). */
export async function findMemberByEmail(accountId, email) {
  const e = normalizeEmail(email);
  if (!e) return [];
  return listDocs("Member", { sub_account_id: accountId, email: e });
}

/** Members by id (chunks of 30 for `in`). */
export async function membersByIds(accountId, ids) {
  const out = [];
  for (const part of chunk([...new Set(ids)].filter(Boolean), 30)) {
    const snap = await getDocs(query(collection(db, "Member"), where("sub_account_id", "==", accountId), where(documentId(), "in", part)));
    out.push(...snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }
  return out;
}

/** Access grants for some members (only the loaded page, never the whole account). */
export async function grantsForMembers(accountId, memberIds) {
  const out = [];
  for (const part of chunk([...new Set(memberIds)].filter(Boolean), 30)) {
    const snap = await getDocs(query(collection(db, "MemberAccess"), where("sub_account_id", "==", accountId), where("member_id", "in", part)));
    out.push(...snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  }
  return out;
}

/** Active grants of one offer (for the offer filter). */
export async function activeGrantsForOffer(accountId, offerId) {
  const all = await listDocs("MemberAccess", { sub_account_id: accountId, offer_id: offerId });
  return all.filter(isActiveGrant);
}

export async function callFn(name, data) {
  try {
    const res = await httpsCallable(functions, name)(data);
    return res.data;
  } catch (err) {
    const e = new Error(String(err?.message || "Something went wrong. Please try again.").replace(/^.*?:\s*(?=[A-Z])/, ""));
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
