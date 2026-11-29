/**
 * VPS stand-in for functions/src/lib/admin.js: `db` is the PostgreSQL document store (../docStore.cjs) of this process,
 * set once at start-up by src/apps/store.js (setStore). `admin.firestore.FieldValue / Timestamp` work as in Firebase.
 * There is no Firebase Admin on the VPS: admin.auth() / admin.storage() / admin.messaging() throw.
 */
"use strict";
const { FieldValue, Timestamp } = require("../docStore.cjs");

let current = null;
const cur = () => {
  if (!current) throw new Error("The apps document store is not set up (src/apps/store.js).");
  return current;
};
function setStore(store) {
  current = store;
}
const db = {
  collection: (...a) => cur().collection(...a),
  doc: (...a) => cur().doc(...a),
  runTransaction: (...a) => cur().runTransaction(...a),
  batch: (...a) => cur().batch(...a),
  getAll: (...a) => cur().getAll(...a),
  bulkWriter: (...a) => cur().bulkWriter(...a),
  collectionGroup: (...a) => cur().collectionGroup(...a),
  get pool() { return cur().pool; },
};
const unavailable = (what) => () => {
  throw new Error(`${what} is not available on the VPS.`);
};
const firestore = Object.assign(() => db, { FieldValue, Timestamp });
const admin = { firestore, auth: unavailable("Firebase Authentication admin"), storage: unavailable("Firebase Storage"), messaging: unavailable("Firebase messaging"), apps: [{}] };

module.exports = { admin, db, setStore, getStore: () => current };
