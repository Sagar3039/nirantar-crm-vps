// In-memory stand-in for the Firebase web SDK (app / auth / firestore / functions / storage) used by the integration harness.
export const store = new Map();               // "Coll/id" -> data
const listeners = new Set();
export const log = [];                         // every updateDoc call: { key, data }
export const control = { denyUpdates: false }; // flip to simulate a read-only user (permission-denied)
let auto = 0;

const clone = (x) => JSON.parse(JSON.stringify(x));
const keyOf = (r) => `${r.__coll}/${r.__id}`;
const snapDoc = (k) => { const [c, id] = [k.slice(0, k.indexOf('/')), k.slice(k.indexOf('/') + 1)]; return { id, data: () => clone(store.get(k)), exists: () => true, ref: { __coll: c, __id: id } }; };
const matches = (q) => [...store.keys()].filter((k) => k.startsWith(`${q.__coll}/`)).filter((k) => (q.__wheres || []).every(({ f, op, v }) => {
  const x = store.get(k)[f];
  if (op === '==') return x === v; if (op === 'in') return v.includes(x); if (op === '!=') return x !== v; return true;
})).map(snapDoc);
const snapshot = (docs) => ({ docs, empty: !docs.length, size: docs.length, metadata: { fromCache: false, hasPendingWrites: false }, forEach: (fn) => docs.forEach(fn), docChanges: () => [] });
const notify = () => listeners.forEach((l) => l());

export const initializeApp = () => ({});
export const getAuth = () => ({ currentUser: { uid: 'u1', email: 'agent@example.com', displayName: 'Agent' } });
export const getFirestore = () => ({});
export const getFunctions = () => ({});
export const getStorage = () => ({});
export const connectAuthEmulator = () => {}; export const connectFirestoreEmulator = () => {}; export const connectFunctionsEmulator = () => {}; export const connectStorageEmulator = () => {};
export const collection = (_db, name) => ({ __coll: name });
export const doc = (a, coll, id) => (coll === undefined ? { __coll: a.__coll, __id: `auto${++auto}` } : { __coll: coll, __id: id });
export const where = (f, op, v) => ({ f, op, v });
export const orderBy = () => ({}); export const limit = () => ({}); export const startAfter = () => ({}); export const limitToLast = () => ({});
export const query = (ref, ...cs) => ({ ...ref, __wheres: cs.filter((c) => c && c.f) });
export const getDocs = async (q) => snapshot(matches(q));
export const getCountFromServer = async (q) => ({ data: () => ({ count: matches(q).length }) });
export const getAggregateFromServer = async (q) => ({ data: () => ({ count: matches(q).length }) });
export const count = () => ({}), sum = () => ({}), average = () => ({});
export const arrayRemove = (...v) => v, serverTimestamp = () => new Date().toISOString(), increment = (n) => n;
export const getDoc = async (r) => ({ id: r.__id, exists: () => store.has(keyOf(r)), data: () => clone(store.get(keyOf(r))) });
export const onSnapshot = (q, ...args) => {
  // Real SDK forms: (ref, next, error), (ref, options, next, error) and (ref, { next, error }).
  if (args[0] && typeof args[0] === 'object' && typeof args[0].next !== 'function' && typeof args[1] === 'function') args.shift();
  const next = typeof args[0] === 'function' ? args[0] : args[0]?.next;
  if (typeof next !== 'function') return () => {};
  // a document reference (doc(db, coll, id)) gets a document snapshot, a query gets a list snapshot
  const run = () => (q.__id !== undefined
    ? next({ id: q.__id, exists: () => store.has(keyOf(q)), data: () => clone(store.get(keyOf(q))) })
    : next(snapshot(matches(q))));
  listeners.add(run); queueMicrotask(run); return () => listeners.delete(run);
};
export const writeBatch = () => { const ops = []; return { set: (r, d, o) => ops.push(() => setDoc(r, d, o)), update: (r, d) => ops.push(() => updateDoc(r, d)), delete: (r) => ops.push(() => deleteDoc(r)), commit: async () => { for (const f of ops) await f(); } }; };
export const addDoc = async (c, data) => { const id = `auto${++auto}`; store.set(`${c.__coll}/${id}`, clone(data)); notify(); return { id }; };
export const setDoc = async (r, data, o = {}) => { const k = keyOf(r); store.set(k, o.merge && store.has(k) ? { ...store.get(k), ...clone(data) } : clone(data)); notify(); };
export const deleteDoc = async (r) => { store.delete(keyOf(r)); notify(); };
export const updateDoc = async (r, data) => {
  const key = keyOf(r);
  log.push({ key, data: clone(data) });
  if (control.denyUpdates) { const e = new Error('Missing or insufficient permissions.'); e.code = 'permission-denied'; throw e; }
  if (!store.has(key)) throw new Error(`No document to update: ${key}`);
  store.set(key, { ...store.get(key), ...clone(data) }); notify();
};
// Callables answer { data: {} } unless a test puts a handler here: callables.listAgencies = (payload) => ({ agencies: [] }).
export const callables = {};
export const httpsCallable = (_functions, name) => async (payload) => ({ data: (callables[name] ? await callables[name](payload) : null) ?? {} });
// auth
export class GoogleAuthProvider {} export class EmailAuthProvider { static credential() { return {}; } }
export const onAuthStateChanged = (a, cb) => { queueMicrotask(() => cb(a.currentUser)); return () => {}; };
const noop = async () => ({});
export const createUserWithEmailAndPassword = noop, linkWithPopup = noop, reauthenticateWithCredential = noop, reauthenticateWithPopup = noop, sendPasswordResetEmail = noop, sendEmailVerification = noop, signInWithCustomToken = noop, signInWithEmailAndPassword = noop, signInWithPopup = noop, signOut = noop, updatePassword = noop, updateProfile = noop;
// Two-factor (TOTP): nobody in the fixture has a second factor enrolled.
export const multiFactor = () => ({ enrolledFactors: [], getSession: noop, enroll: noop, unenroll: noop });
export const getMultiFactorResolver = () => ({ hints: [], resolveSignIn: noop });
export class TotpMultiFactorGenerator { static FACTOR_ID = "totp"; static generateSecret = noop; static assertionForEnrollment() { return {}; } static assertionForSignIn() { return {}; } }
export const sendSignInLinkToEmail = noop, signInWithEmailLink = noop, isSignInWithEmailLink = () => false;
export const ref = () => ({}), uploadBytes = noop, getDownloadURL = async () => '';
export const arrayUnion = (...v) => v, deleteField = () => undefined; // sentinels: enough for screens that only render

export class FieldPath { constructor(...parts) { this.parts = parts; } static documentId() { return new FieldPath('__name__'); } }
export const runTransaction = async (_db, fn) => fn({ get: getDoc, set: (r, d, o) => setDoc(r, d, o), update: (r, d) => updateDoc(r, d), delete: (r) => deleteDoc(r) });
