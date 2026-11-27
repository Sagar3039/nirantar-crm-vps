// In-memory stand-in for the Firebase web SDK (app / auth / firestore / functions / storage) used by the integration harness.
export const store = new Map();               // "Coll/id" -> data
const listeners = new Set();
export const log = [];                         // every updateDoc call: { key, data }
export const control = { denyUpdates: false }; // flip to simulate a read-only user (permission-denied)
let auto = 0;

const clone = (x) => JSON.parse(JSON.stringify(x));
const keyOf = (r) => `${r.__coll}/${r.__id}`;
const snapDoc = (k) => { const [c, id] = [k.slice(0, k.indexOf('/')), k.slice(k.indexOf('/') + 1)]; return { id, data: () => clone(store.get(k)), exists: () => true, ref: { __coll: c, __id: id } }; };
const DOC_ID = '__name__';
const fieldName = (f) => (f && typeof f === 'object' ? DOC_ID : f);
const valueOf = (k, f) => (fieldName(f) === DOC_ID ? k.slice(k.indexOf('/') + 1) : store.get(k)[f]);
const cmp = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
const test = (x, op, v) => {
  if (op === '==') return x === v; if (op === 'in') return v.includes(x); if (op === '!=') return x !== v;
  if (op === 'array-contains') return Array.isArray(x) && x.includes(v);
  if (op === 'array-contains-any') return Array.isArray(x) && v.some((y) => x.includes(y));
  if (['>', '>=', '<', '<='].includes(op)) { if (x === undefined || x === null || typeof x !== typeof v) return false; const c = cmp(x, v); return op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '<' ? c < 0 : c <= 0; }
  return true;
};
// Every list read is counted: tests assert that no screen downloads a whole large collection.
export const reads = { docs: 0, byColl: {}, largest: 0 };
const matchKeys = (q) => {
  let keys = [...store.keys()].filter((k) => k.startsWith(`${q.__coll}/`)).filter((k) => (q.__wheres || []).every(({ f, op, v }) => test(valueOf(k, f), op, v)));
  const orders = q.__orders || [];
  if (orders.length) {
    keys = keys.filter((k) => orders.every((o) => valueOf(k, o.f) !== undefined));
    keys.sort((a, b) => { for (const o of orders) { const c = cmp(valueOf(a, o.f), valueOf(b, o.f)); if (c) return o.dir === 'desc' ? -c : c; } return cmp(a, b); });
  }
  const after = (q.__cursors || []).find((c) => c.after)?.after;
  if (after) { const at = keys.indexOf(keyOf(after.ref)); keys = at < 0 ? keys : keys.slice(at + 1); }
  if (q.__limit) keys = keys.slice(0, q.__limit);
  return keys;
};
const matches = (q) => {
  const keys = matchKeys(q);
  reads.docs += keys.length; reads.byColl[q.__coll] = (reads.byColl[q.__coll] || 0) + keys.length; reads.largest = Math.max(reads.largest, keys.length);
  return keys.map(snapDoc);
};
const snapshot = (docs) => ({ docs, empty: !docs.length, size: docs.length, metadata: { fromCache: false, hasPendingWrites: false }, forEach: (fn) => docs.forEach(fn), docChanges: () => [] });
const notify = () => listeners.forEach((l) => l());
/** Lets code that writes `store` directly (server-jobs-bridge.mjs: the real Cloud Functions code) wake the listeners. */
export const notifyListeners = () => notify();

export const initializeApp = () => ({});
export const getAuth = () => ({ currentUser: { uid: 'u1', email: 'agent@example.com', displayName: 'Agent' } });
export const getFirestore = () => ({});
export const getFunctions = () => ({});
export const getStorage = () => ({});
export const connectAuthEmulator = () => {}; export const connectFirestoreEmulator = () => {}; export const connectFunctionsEmulator = () => {}; export const connectStorageEmulator = () => {};
export const collection = (_db, name) => ({ __coll: name });
const docRef = (coll, id) => ({ __coll: coll, __id: id, id });
export const doc = (a, coll, id) => (coll === undefined ? docRef(a.__coll, `auto${++auto}`) : docRef(coll, id));
export const where = (f, op, v) => ({ f, op, v });
export const orderBy = (f, dir = 'asc') => ({ __order: { f, dir } }); export const limit = (n) => ({ __limit: n }); export const startAfter = (snap) => ({ __cursor: snap?.ref ? { after: snap } : {} }); export const limitToLast = () => ({});
export const documentId = () => new FieldPath(DOC_ID);
export const query = (ref, ...cs) => ({
  ...ref,
  __wheres: [...(ref.__wheres || []), ...cs.filter((c) => c && c.f)],
  __orders: [...(ref.__orders || []), ...cs.filter((c) => c && c.__order).map((c) => c.__order)],
  __cursors: [...(ref.__cursors || []), ...cs.filter((c) => c && c.__cursor).map((c) => c.__cursor)],
  __limit: cs.find((c) => c && c.__limit)?.__limit || ref.__limit,
});
export const getDocs = async (q) => snapshot(matches(q));
export const getCountFromServer = async (q) => ({ data: () => ({ count: matchKeys(q).length }) });
// getAggregateFromServer(q, { n: count(), v: sum("value") }) answers under the caller's own names.
export const count = () => ({ __agg: 'count' }), sum = (f) => ({ __agg: 'sum', f }), average = (f) => ({ __agg: 'average', f });
export const getAggregateFromServer = async (q, spec = {}) => {
  const keys = matchKeys(q);
  const total = (f) => keys.reduce((n, k) => n + (Number(valueOf(k, f)) || 0), 0);
  const of = (a) => (a?.__agg === 'sum' ? total(a.f) : a?.__agg === 'average' ? (keys.length ? total(a.f) / keys.length : null) : keys.length);
  return { data: () => ({ count: keys.length, ...Object.fromEntries(Object.entries(spec).map(([k, a]) => [k, of(a)])) }) };
};
export const arrayRemove = (...v) => v, serverTimestamp = () => new Date().toISOString(), increment = (n) => n;
export const getDoc = async (r) => ({ id: r.__id, ref: r, exists: () => store.has(keyOf(r)), data: () => (store.has(keyOf(r)) ? clone(store.get(keyOf(r))) : undefined) });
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
// Custom-token sign-ins (a code sign-in or a password reset signing the browser in): customTokens = [token, ...].
export const customTokens = [];
export const signInWithCustomToken = async (_auth, token) => { customTokens.push(token); return { user: { uid: 'u1' } }; };
export const createUserWithEmailAndPassword = noop, linkWithPopup = noop, reauthenticateWithCredential = noop, reauthenticateWithPopup = noop, sendPasswordResetEmail = noop, sendEmailVerification = noop, signInWithEmailAndPassword = noop, signInWithPopup = noop, signOut = noop, updatePassword = noop, updateProfile = noop;
// Two-factor (TOTP): nobody in the fixture has a second factor enrolled.
export const multiFactor = () => ({ enrolledFactors: [], getSession: noop, enroll: noop, unenroll: noop });
export const getMultiFactorResolver = () => ({ hints: [], resolveSignIn: noop });
export class TotpMultiFactorGenerator { static FACTOR_ID = "totp"; static generateSecret = noop; static assertionForEnrollment() { return {}; } static assertionForSignIn() { return {}; } }
export const sendSignInLinkToEmail = noop, signInWithEmailLink = noop, isSignInWithEmailLink = () => false;
// Storage: uploads are recorded in `uploads` and finish at once; a ref made with a path gets a download URL for it.
export const uploads = [];
export const ref = (_storage, path) => (path ? { fullPath: path } : {}), uploadBytes = noop;
export const getDownloadURL = async (r) => (r?.fullPath ? `https://firebasestorage.googleapis.com/v0/b/test.appspot.com/o/${encodeURIComponent(r.fullPath)}?alt=media&token=t` : '');
export const uploadBytesResumable = (r, blob, meta) => {
  uploads.push({ path: r?.fullPath || '', size: blob?.size || 0, contentType: meta?.contentType || '' });
  return { on: (_event, progress, _error, done) => { progress?.({ bytesTransferred: blob?.size || 1, totalBytes: blob?.size || 1 }); setTimeout(done, 0); } };
};
export const deleteObject = noop;
export const arrayUnion = (...v) => v, deleteField = () => undefined; // sentinels: enough for screens that only render

export class FieldPath { constructor(...parts) { this.parts = parts; } static documentId() { return new FieldPath('__name__'); } }
export const runTransaction = async (_db, fn) => fn({ get: getDoc, set: (r, d, o) => setDoc(r, d, o), update: (r, d) => updateDoc(r, d), delete: (r) => deleteDoc(r) });
