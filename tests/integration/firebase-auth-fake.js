// A fake `firebase/auth` with real sign-in behaviour, for page tests that run the REAL AuthContext against the VPS API
// (vps-harness.mjs `realAuth: true`). Logins live in `fakeAuth.logins` (email -> { uid, password }); a password sign-in
// checks the password as Firebase would (auth/invalid-credential), a custom token is the one the server's fake auth
// admin issues ("custom-token-<uid>"), and the signed-in person's ID token is "tok:<uid>" (the API's fake identity).
// onAuthStateChanged listeners hear every sign-in / sign-out. Everything else comes from firebase-mock.js.
export * from './firebase-mock.js';

const listeners = new Set();
const authObj = { currentUser: null, app: {}, name: 'fake' };
export const fakeAuth = { logins: new Map(), calls: [], auth: authObj };

const userOf = (uid, email = null) => ({
  uid, email, displayName: null, emailVerified: true, phoneNumber: null, providerData: [], metadata: {},
  getIdToken: async () => `tok:${uid}`,
  getIdTokenResult: async () => ({ token: `tok:${uid}`, claims: {} }),
  reload: async () => {},
});
const setUser = (u) => { authObj.currentUser = u; for (const fn of [...listeners]) queueMicrotask(() => fn(u)); };
const fail = (code, message) => Object.assign(new Error(message), { code });

export const getAuth = () => authObj;
export const onAuthStateChanged = (_a, cb) => { listeners.add(cb); queueMicrotask(() => cb(authObj.currentUser)); return () => listeners.delete(cb); };
export const onIdTokenChanged = onAuthStateChanged;
export const signInWithEmailAndPassword = async (_a, email, password) => {
  fakeAuth.calls.push({ name: 'signInWithEmailAndPassword', email });
  const l = fakeAuth.logins.get(String(email).toLowerCase());
  if (!l || l.password !== password) throw fail('auth/invalid-credential', 'Firebase: Error (auth/invalid-credential).');
  const user = userOf(l.uid, String(email).toLowerCase());
  setUser(user);
  return { user };
};
export const signInWithCustomToken = async (_a, token) => {
  fakeAuth.calls.push({ name: 'signInWithCustomToken', token });
  const m = /^custom-token-(.+)$/.exec(String(token));
  if (!m) throw fail('auth/invalid-custom-token', 'Firebase: Error (auth/invalid-custom-token).');
  const email = [...fakeAuth.logins].find(([, l]) => l.uid === m[1])?.[0] || null;
  const user = userOf(m[1], email);
  setUser(user);
  return { user };
};
export const signOut = async () => { fakeAuth.calls.push({ name: 'signOut' }); setUser(null); };
