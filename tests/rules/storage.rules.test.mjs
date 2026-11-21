/**
 * Behavioural tests of the REAL storage.rules against the Storage + Firestore emulators (the rules read the caller's
 * Users doc and the SubAccount doc from Firestore).
 *   npm run test:rules        (starts both emulators and runs this file after firestore.rules.test.mjs)
 * Without the emulators (plain `node --test`) every test is skipped.
 *
 * Fixture: Agency A owns S1 (owner_uid "boss"), S2 (billing-locked) and S4 (owner_uid "bossDisabled"). Agency B owns S3.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIRESTORE = process.env.FIRESTORE_EMULATOR_HOST;
const STORAGE = process.env.FIREBASE_STORAGE_EMULATOR_HOST;
const skip = FIRESTORE && STORAGE ? false : 'Storage / Firestore emulators not running (use `npm run test:rules`)';

let env;
const user = (extra) => ({ status: 'active', ...extra });
const USERS = {
  pa: user({ role: 'platform_admin' }),
  ownerA: user({ role: 'agency_owner', agency_id: 'A' }),
  ownerB: user({ role: 'agency_owner', agency_id: 'B' }),
  staffS1: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1', 'S2'] }),
  viewerS1: user({ role: 'viewer', agency_id: 'A', assigned_subaccounts: ['S1'] }),
  scopedViewer: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'viewer' } } }),
  // Admins carrying a viewer entry left over from an earlier role: the owner of S1's agency, and S1's own owner.
  staleOwnerA: user({ role: 'agency_owner', agency_id: 'A', subaccount_access: { S1: { role: 'viewer' } } }),
  boss: user({ role: 'staff', agency_id: 'A', subaccount_access: { S1: { role: 'viewer' } } }),
  // S4's owner, disabled in S4 (My Staff > Disable keeps owner_uid but takes S4 out of assigned_subaccounts).
  bossDisabled: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: [], subaccount_access: { S4: { role: 'sub_account_admin', status: 'suspended' } } }),
  legacyOwner: user({ role: 'admin', agency_id: 'A' }),
  legacyPA: user({ role: 'platformAdmin' }),
};
const png = { contentType: 'image/png' };
const bytes = () => new Uint8Array([137, 80, 78, 71]);
const media = (acc, name = 'f.png') => `accounts/${acc}/media/general/1_${name}`;

async function seed() {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const [uid, d] of Object.entries(USERS)) await db.collection('Users').doc(uid).set(d);
    await db.collection('SubAccount').doc('S1').set({ agency_id: 'A', owner_uid: 'boss' });
    await db.collection('SubAccount').doc('S2').set({ agency_id: 'A', billing_locked: true });
    await db.collection('SubAccount').doc('S3').set({ agency_id: 'B' });
    await db.collection('SubAccount').doc('S4').set({ agency_id: 'A', owner_uid: 'bossDisabled' });
    for (const acc of ['S1', 'S2', 'S3', 'S4']) await ctx.storage().ref(media(acc, 'seed.png')).put(bytes(), png);
  });
}

const store = (uid) => env.authenticatedContext(uid).storage();
const upload = (uid, p) => store(uid).ref(p).put(bytes(), png);
const read = (uid, p) => store(uid).ref(p).getMetadata();

describe('storage.rules (emulator)', { skip }, () => {
  before(async () => {
    const [fh, fp] = FIRESTORE.split(':');
    const [sh, sp] = STORAGE.split(':');
    env = await initializeTestEnvironment({
      projectId: 'demo-nirantar-rules',
      firestore: { host: fh, port: Number(fp), rules: fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8') },
      storage: { host: sh, port: Number(sp), rules: fs.readFileSync(path.join(root, 'storage.rules'), 'utf8') },
    });
  });
  after(async () => { if (env) await env.cleanup(); });
  beforeEach(seed);

  it('team members read and upload; viewers (globally or in the sub-account) only read; other agencies nothing', async () => {
    await assertSucceeds(read('staffS1', media('S1', 'seed.png')));
    await assertSucceeds(upload('staffS1', media('S1')));
    await assertSucceeds(read('viewerS1', media('S1', 'seed.png')));
    await assertFails(upload('viewerS1', media('S1')));
    await assertFails(upload('scopedViewer', media('S1')));
    await assertFails(read('ownerB', media('S1', 'seed.png')));
    await assertFails(upload('ownerB', media('S1')));
  });

  it('admins pass before the per-sub-account role: a stale viewer entry never makes them read-only', async () => {
    await assertSucceeds(upload('staleOwnerA', media('S1')));
    await assertSucceeds(upload('boss', media('S1')));
    await assertSucceeds(upload('pa', media('S3')));
  });

  it('someone disabled in the sub-account is out, its owner included', async () => {
    await assertFails(read('bossDisabled', media('S4', 'seed.png')));
    await assertFails(upload('bossDisabled', media('S4')));
    await assertFails(read('bossDisabled', media('S1', 'seed.png')));
  });

  it('a billing-locked sub-account is closed to its users, not to the owner of its agency', async () => {
    await assertFails(read('staffS1', media('S2', 'seed.png')));
    await assertFails(upload('staffS1', media('S2')));
    await assertSucceeds(read('ownerA', media('S2', 'seed.png')));
    await assertSucceeds(upload('ownerA', media('S2')));
  });

  it('older role spellings get the same access as in firestore.rules and the functions', async () => {
    await assertSucceeds(upload('legacyOwner', media('S1')));
    await assertFails(read('legacyOwner', media('S3', 'seed.png')));
    await assertSucceeds(read('legacyPA', media('S3', 'seed.png')));
  });
});
