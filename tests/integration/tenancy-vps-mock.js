// Page-test stand-in for the VPS tenancy API (src/lib/tenancyApi.js and src/lib/tenancyWrites.js): the "VPS" keeps its
// Users / Agency / SubAccount / SystemSettings documents in the in-memory store of firebase-mock.js, so a test seeds
// and checks them exactly as before (store.get("Users/u1")), and every write is in `log` like an updateDoc.
import { store, log, control, notifyListeners, callables } from './firebase-mock.js';

const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const UID = () => 'u1';
const get = (k) => (store.has(k) ? clone(store.get(k)) : null);
const list = (coll, pred = () => true) => [...store.keys()].filter((k) => k.startsWith(`${coll}/`)).map((k) => ({ id: k.slice(coll.length + 1), ...clone(store.get(k)) })).filter(pred);
const isSentinel = (v, name) => v && typeof v === 'object' && v._methodName === name;
function write(key, data, { merge = true, must = false } = {}) {
  log.push({ key, data: clone(data) });
  if (control.denyUpdates) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
  if (must && !store.has(key)) throw Object.assign(new Error('Not found.'), { code: 'not-found' });
  const next = merge && store.has(key) ? { ...store.get(key) } : {};
  for (const [k, v] of Object.entries(data || {})) {
    if (isSentinel(v, 'deleteField')) delete next[k];
    else if (isSentinel(v, 'serverTimestamp')) next[k] = new Date().toISOString();
    else next[k] = clone(v);
  }
  store.set(key, next);
  notifyListeners();
}

export const DELETE_FIELD = Object.freeze({ _methodName: 'deleteField' });
export const SERVER_TIMESTAMP = Object.freeze({ _methodName: 'serverTimestamp' });

/* ---- src/lib/tenancyWrites.js ---- */
export const subAccountOnVps = (id) => Boolean(id);
export const readSubAccount = async (id) => (id && store.has(`SubAccount/${id}`) ? { id, ...get(`SubAccount/${id}`) } : null);
export const writeSubAccount = async (id, update) => { if (!id) throw new Error('No sub-account is selected.'); write(`SubAccount/${id}`, update, { must: true }); return { vps: get(`SubAccount/${id}`), mirrored: true }; };
export function watchSubAccount(id, onData) { readSubAccount(id).then(onData); return () => {}; }
export const writeOwnProfile = async (uid, data) => { write(`Users/${uid || UID()}`, data); return { vps: 'saved', mirrored: true }; };
export const writeAgency = async (id, data) => { if (!id) throw new Error('No agency is selected. Pick an agency first.'); write(`Agency/${id}`, data); return { vps: 'saved', mirrored: true }; };
export const readAgency = async (id) => (id && store.has(`Agency/${id}`) ? get(`Agency/${id}`) : null);

/* ---- src/lib/tenancyApi.js ---- */
export const tenancyBackendIsPostgres = () => true;
export const tenancyCallable = (name) => async (data) => ({ data: (callables[name] ? await callables[name](data) : null) ?? {} });
export const callTenancyOnVps = (name, data) => tenancyCallable(name)(data);
export const readOwnProfile = async () => get(`Users/${UID()}`);
export const getMe = async () => ({ profile: get(`Users/${UID()}`), agencies: list('Agency'), subAccounts: list('SubAccount'), maintenance: false });
export const patchOwnProfile = (patch) => writeOwnProfile(UID(), patch);
export const getSubAccountDoc = async (id) => get(`SubAccount/${id}`);
export const patchSubAccountSettings = (id, patch) => writeSubAccount(id, patch);
export const getAgencyDoc = async (id) => get(`Agency/${id}`);
export const patchAgencySettings = (id, patch) => writeAgency(id, patch);
export const getPlatformSettings = async () => get('SystemSettings/platform_config') || {};
export const savePlatformSettings = async (patch) => write('SystemSettings/platform_config', { ...patch, updated_by: UID() });
export async function tenancyRequest(method, path) {
  const push = /^\/v1\/me\/push-devices\/(.+)$/.exec(path);
  if (push) return { registered: store.has(`PushDevice/${decodeURIComponent(push[1])}`) };
  if (path.startsWith('/v1/access-requests')) return { requests: list('AccessRequest', (r) => r.status === 'pending' && (r.recipients || []).includes(UID())) };
  return {};
}
export function watchOwnProfile(onData) {
  let last = null;
  const tick = () => { const p = get(`Users/${UID()}`); const s = JSON.stringify(p); if (s !== last) { last = s; if (p) onData(p); } };
  tick();
  const t = setInterval(tick, 50);
  return () => clearInterval(t);
}
export const listSubAccountDocs = async ({ agencyId = null, ids = null } = {}) => list('SubAccount', (s) => (!agencyId || s.agency_id === agencyId) && (!ids || ids.includes(s.id)));
export const listAgencyDocs = async ({ ids = null } = {}) => list('Agency', (a) => !ids || ids.includes(a.id));
export const listUserDocs = async ({ agencyId = null } = {}) => list('Users', (u) => !agencyId || u.agency_id === agencyId);
export const docsSnap = (items = []) => ({ docs: items.map((d) => ({ id: d.id, data: () => d, exists: () => true })), empty: !items.length, size: items.length });
