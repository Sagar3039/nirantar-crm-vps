/**
 * Data helpers for Memberships (staff side). Course / CourseModule / Lesson / Offer are tenant docs the
 * staff app writes directly; Member / MemberAccess / LessonProgress are read-only here and change only
 * through the member* callables (functions/src/growth/memberships.js).
 */
import { collection, query, where, getDocs, doc, deleteDoc, updateDoc, addDoc, getDoc, writeBatch } from "firebase/firestore";
import { httpsCallable } from "firebase/functions";
import { db, functions } from "@/lib/firebase";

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

/** Swap the `order` of two docs (move up / down). */
export async function swapOrder(coll, a, b) {
  const batch = writeBatch(db);
  batch.update(doc(db, coll, a.id), { order: b.order ?? 0 });
  batch.update(doc(db, coll, b.id), { order: a.order ?? 0 });
  await batch.commit();
}

/** Re-number a sorted list 0..n-1 so swaps always have distinct values. */
export async function normalizeOrder(coll, items) {
  const batch = writeBatch(db);
  let dirty = false;
  items.forEach((it, i) => { if (it.order !== i) { batch.update(doc(db, coll, it.id), { order: i }); dirty = true; } });
  if (dirty) await batch.commit();
  return items.map((it, i) => ({ ...it, order: i }));
}

/** Delete a course with its modules and lessons. */
export async function deleteCourseDeep(accountId, courseId) {
  const [mods, lessons] = await Promise.all([
    listDocs("CourseModule", { sub_account_id: accountId, course_id: courseId }),
    listDocs("Lesson", { sub_account_id: accountId, course_id: courseId }),
  ]);
  await Promise.all([...lessons.map((l) => removeDoc("Lesson", l.id)), ...mods.map((m) => removeDoc("CourseModule", m.id))]);
  await removeDoc("Course", courseId);
}

export const byOrder = (a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.title || "").localeCompare(String(b.title || ""));

export async function callFn(name, data) {
  try {
    const res = await httpsCallable(functions, name)(data);
    return res.data;
  } catch (err) {
    throw new Error(String(err?.message || "Something went wrong. Please try again.").replace(/^.*?:\s*(?=[A-Z])/, ""));
  }
}

export const portalUrl = (accountId) => `${window.location.origin}/portal/${accountId}`;
