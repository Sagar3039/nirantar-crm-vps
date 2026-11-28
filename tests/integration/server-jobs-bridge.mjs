/**
 * Page tests of bulk actions that run on the server: the browser's callables (bulkJobs, controlBulkAction) answer with
 * the REAL Cloud Functions code (functions/src/bulkJobs.js, contacts/importJob.js, opportunities/*, contacts/companyImport.js)
 * on the same in-memory store the web SDK fake (firebase-mock.js) reads - also the Recycle Bin and tag jobs
 * (recycleBin/binJob.js, contacts/tagJob.js), conversations delete, pipeline stage moves and members imports - and a
 * fake scheduler runs the queued jobs one chunk at a time, waking the page's
 * listeners after each. The page can be unmounted (the tab closed) while the "server" carries on.
 *
 *   const server = connectServerJobs(mock, { uid: 'u1' });
 *   await server.idle();        // every job the "server" runs is final
 *   server.pause() / resume()   // stop / start the scheduler (to look at a job mid-way)
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export function connectServerJobs(mock, { uid = 'u1', email = 'agent@example.com', profile = { status: 'active', role: 'agency_owner', agency_id: 'ag1', full_name: 'Agent' } } = {}) {
  const ff = require('../../functions/test/helpers/fakeFirestore.js');
  ff.bindStore(mock.store);
  let wake = null;
  const notifySoon = () => {
    if (wake) return;
    wake = setTimeout(() => { wake = null; mock.notifyListeners(); }, 0);
  };
  ff.hooks.onWrite = (kind, key, data) => {
    if (kind === 'update') mock.log.push({ key, data: JSON.parse(JSON.stringify(data)) });
    notifySoon();
  };
  ff.hooks.onRead = (coll, n) => {
    mock.reads.docs += n;
    mock.reads.byColl[coll] = (mock.reads.byColl[coll] || 0) + n;
    mock.reads.largest = Math.max(mock.reads.largest, n);
  };
  ff.stubFirestoreSdk();
  ff.stub('../src/lib/admin.js', { db: ff.fakeDb, admin: {} });
  const hooks = require('../../functions/src/billing/hooks.js');
  hooks.checkNotLocked = async () => {};
  hooks.checkCanSend = async () => {};
  ff.stub('../src/lib/rateLimit.js', { enforceRateLimit: async () => {} });
  const realGuard = require('../../functions/src/lib/guard.js');
  ff.stub('../src/lib/guard.js', {
    ...realGuard,
    requireAccountAccess: async (_r, id) => realGuard.requireString(id, 'accountId'),
    requirePermission: async (r) => ({ uid: r.auth.uid, profile: { email, ...profile } }),
    requireSubAccountAdmin: async (r, id) => ({ uid: r.auth.uid, profile: { email, ...profile }, accountId: id, subAccount: mock.store.get(`SubAccount/${id}`) || { agency_id: 'ag1', name: id } }),
    assertStaffCan: () => {},
    loadSubAccount: async (id) => mock.store.get(`SubAccount/${id}`) || { agency_id: 'ag1', name: id },
  });
  const jobs = require('../../functions/src/bulkJobs.js');
  require('../../functions/src/contacts/importJob.js').setPace(0);
  require('../../functions/src/opportunities/importJob.js').setPace(0);
  require('../../functions/src/contacts/companyImport.js').setPace(0);
  require('../../functions/src/growth/memberImport.js').setPace(0);

  const runs = new Map();
  let paused = false;
  let resumeWaiters = [];
  const RUNNING = ['queued', 'in_progress', 'scheduled'];
  const queueRun = (id) => {
    if (!id || runs.has(id)) return;
    const p = (async () => {
      for (let i = 0; i < 100000; i++) {
        await new Promise((r) => setTimeout(r, 2));
        while (paused) await new Promise((r) => resumeWaiters.push(r));
        const key = `BulkAction/${id}`;
        const a = mock.store.get(key);
        if (!a || !RUNNING.includes(a.status)) break;
        mock.store.set(key, { ...a, next_run_at: null, lease_until: null });
        await jobs.processJob(id, { budgetMs: 0 }); // one chunk per run: the page sees every step
        mock.notifyListeners();
      }
      runs.delete(id);
      mock.notifyListeners();
    })();
    runs.set(id, p);
  };

  const auth = { uid, token: { email } };
  mock.callables.bulkJobs = async (payload) => {
    const out = await jobs.handleBulkJobs({ auth, data: payload });
    if (['import_commit', 'opp_import_commit', 'company_import_commit', 'start', 'recycle_bin_job', 'tag_job', 'conversation_delete_job', 'pipeline_job', 'members_import_commit'].includes(payload?.action)) queueRun(out?.actionId);
    mock.notifyListeners();
    return out;
  };
  mock.callables.controlBulkAction = async (payload) => {
    if (payload?.op !== 'cancel') throw new Error(`controlBulkAction ${payload?.op} is not part of this fake`);
    const out = await jobs.cancelJob(payload.actionId);
    mock.notifyListeners();
    return out;
  };

  return {
    jobs,
    idle: async () => { while (runs.size) await Promise.all([...runs.values()]); },
    pause: () => { paused = true; },
    resume: () => { paused = false; const w = resumeWaiters; resumeWaiters = []; w.forEach((r) => r()); },
    running: () => runs.size,
  };
}
