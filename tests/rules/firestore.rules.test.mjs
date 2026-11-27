/**
 * Behavioural tests of the REAL firestore.rules, run against the Firestore emulator.
 *   npm run test:rules        (starts the emulator, runs this file, stops it; needs Java 11+)
 * Without an emulator (plain `node --test`) every test is skipped, so this never slows or breaks `npm test`.
 * The structural checks that need no emulator are in tests/firestore-rules-static.test.js.
 *
 * Fixture (all seeded with rules disabled before each test):
 *   Agency A owns sub-accounts S1 and S2.  Agency B owns S3.
 *   Contacts c1 (S1) c2 (S2) c3 (S3); an orphan with no tenant; one stamped agency B but living in S1.
 *   People: platform admin, ownerA, ownerB, adminS1 (sub-account admin), staffS1, viewerS1, a staff member
 *   with delete allowed, a staff member with create denied, a disabled user, a signed-in person with no profile.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EMULATOR = process.env.FIRESTORE_EMULATOR_HOST; // "127.0.0.1:8080" when started by `firebase emulators:exec`
const skip = EMULATOR ? false : 'Firestore emulator not running (use `npm run test:rules`)';

let env;
const user = (extra) => ({ status: 'active', ...extra });
const USERS = {
  pa: user({ role: 'platform_admin' }),
  ownerA: user({ role: 'agency_owner', agency_id: 'A' }),
  ownerB: user({ role: 'agency_owner', agency_id: 'B' }),
  adminS1: user({ role: 'sub_account_admin', agency_id: 'A', assigned_subaccounts: ['S1'] }),
  staffS1: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'] }),
  staffDel: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { contacts: { delete: true } } }),
  staffNoCreate: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { contacts: { create: false } } }),
  staffRec: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { calling: { recordings: true } } }),
  // "Access Call Recordings" as My Staff writes it: per sub-account (and switched off there despite a global grant).
  staffRecScoped: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { calling: { recordings: true } } } } }),
  staffRecScopedOff: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { calling: { recordings: true } }, subaccount_access: { S1: { role: 'staff', permissions: { calling: { recordings: false } } } } }),
  viewerS1: user({ role: 'viewer', agency_id: 'A', assigned_subaccounts: ['S1'] }),
  disabled: { role: 'staff', status: 'disabled', agency_id: 'A', assigned_subaccounts: ['S1'] },
  claimant: user({ role: 'viewer' }), // active, assigned to nothing: only an email on a sub-account could give access
  // My Staff editor output (normalizeStaffPermissions): publish / import switched off for this person in S1.
  staffNoPublish: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: {
    automation: { enabled: true, edit_workflows: true, publish_workflows: false, view: true, create: true, edit: true, delete: true, publish: false },
    contacts: { enabled: true, edit_contacts: true, import_contacts: false, view: true, create: true, edit: true, delete: false, import: false },
  } } } }),
  // Staff globally, but only a Viewer / an Admin of S1 (the per-sub-account role must win).
  scopedViewer: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'viewer' } } }),
  scopedAdmin: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'sub_account_admin' } } }),
  // "Only assigned data" switched on.
  restricted: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], restrict_assigned_data: true }),
  restrictedAdmin: user({ role: 'sub_account_admin', agency_id: 'A', assigned_subaccounts: ['S1'], restrict_assigned_data: true }),
  // The owner of agency B invited into S1 (agency A): a member like any other there.
  ownerBinS1: user({ role: 'agency_owner', agency_id: 'B', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff' } } }),
  ownerBrestricted: user({ role: 'agency_owner', agency_id: 'B', assigned_subaccounts: ['S1'], restrict_assigned_data: true }),
  // Agency A's owner carrying limits left over from an earlier staff role in S1.
  staleOwnerA: user({ role: 'agency_owner', agency_id: 'A', assigned_subaccounts: ['S1'], restrict_assigned_data: true, subaccount_access: { S1: { role: 'staff', permissions: {
    automation: { enabled: true, publish_workflows: false, publish: false }, contacts: { enabled: true, import_contacts: false, import: false },
  } } } }),
  // S2's stamped owner (owner_uid), with the same leftovers.
  bossS2: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S2'], restrict_assigned_data: true, subaccount_access: { S2: { role: 'staff', permissions: {
    automation: { enabled: true, publish_workflows: false, publish: false },
  } } } }),
  // Team page (account-wide, legacy keys) and My Staff documents with only granular boxes (TEAM_PERMISSIONS_2026-11-22).
  teamNoBook: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { calendars: { view: true, book: false, delete: false } } }),
  teamNoMarketing: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { marketing: { view: true, edit: false } } }),
  teamOppEdit: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], permissions: { opportunities: { view: true, edit: false, delete: false } } }),
  granularDel: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { contacts: { enabled: true, delete_contacts: true } } } } }),
  contactsOff: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { contacts: { enabled: false, edit_contacts: true, create: true, edit: true } } } } }),
  toolsCustom: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { account_tools: { enabled: true, custom_fields: true, domains: false, create: true, edit: true, delete: true } } } } }),
  toolsNoCustom: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { account_tools: { enabled: true, custom_fields: false, domains: true, create: true, edit: true, delete: true } } } } }),
  suspendedS1: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', status: 'suspended', permissions: { contacts: { enabled: true, delete_contacts: true } } } } }),
  // Older role spellings guard.js still accepts.
  legacyPA: user({ role: 'platformAdmin' }),
  legacyOwner: user({ role: 'admin', agency_id: 'A' }),
  legacySubAdmin: user({ role: 'subaccount_admin', agency_id: 'A', assigned_subaccounts: ['S1'] }),
};

async function seed() {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const put = (c, id, d) => db.collection(c).doc(id).set(d);
    for (const [uid, d] of Object.entries(USERS)) await put('Users', uid, { email: `${uid}@example.com`, ...d });
    await put('Agency', 'A', { name: 'Agency A' });
    await put('Agency', 'B', { name: 'Agency B' });
    await put('SubAccount', 'S1', { name: 'One', agency_id: 'A' });
    await put('SubAccount', 'S2', { name: 'Two', agency_id: 'A', owner_uid: 'bossS2' });
    await put('SubAccount', 'S3', { name: 'Three', agency_id: 'B' });
    await put('SubAccount', 'S9', { name: 'Client', agency_id: 'A', owner_email: 'client@corp.com' });
    await put('Contact', 'c1', { name: 'c1', sub_account_id: 'S1', agency_id: 'A' });
    await put('Contact', 'c2', { name: 'c2', sub_account_id: 'S2', agency_id: 'A' });
    await put('Contact', 'c3', { name: 'c3', sub_account_id: 'S3', agency_id: 'B' });
    await put('Contact', 'orphan', { name: 'orphan' });
    await put('Contact', 'smuggled', { name: 'smuggled', sub_account_id: 'S1', agency_id: 'B' });
    await put('Activity', 'a1', { sub_account_id: 'S1', agency_id: 'A', type: 'sms', direction: 'inbound', read: false });
    await put('Activity', 'a2', { sub_account_id: 'S2', agency_id: 'A', type: 'sms', direction: 'inbound', read: false });
    await put('CampaignRecipient', 'r1', { sub_account_id: 'S1', agency_id: 'A' });
    await put('CallRecording', 'rec1', { sub_account_id: 'S1', agency_id: 'A' });
    await put('Notification', 'nMine', { user_id: 'staffS1', sub_account_id: 'S1', type: 'new_lead', title: 'x', read: false });
    await put('Notification', 'nAdmin', { user_id: 'adminS1', sub_account_id: 'S1', type: 'new_lead', title: 'x', read: false });
    await put('NotificationEmail', 'neMine', { user_id: 'staffS1', sub_account_id: 'S1', title: 'x', state: 'waiting' });
    await put('PushDevice', 'pdMine', { user_id: 'staffS1', token: 'tok-staff', label: 'Chrome on Android' });
    await put('PushDevice', 'pdAdmin', { user_id: 'adminS1', token: 'tok-admin', label: 'Safari on iPhone' });
    await put('AccessRequest', 'ar1', { requester_uid: 'staffS1', recipients: ['adminS1'], sub_account_id: 'S1', agency_id: 'A', kind: 'role', key: 'payments', status: 'pending' });
    await put('BulkAction', 'bRun', { sub_account_id: 'S1', agency_id: 'A', status: 'running' });
    await put('BulkAction', 'bDone', { sub_account_id: 'S1', agency_id: 'A', status: 'completed' });
    await put('BulkAction', 'bServer', { sub_account_id: 'S1', agency_id: 'A', schema_version: 2, runner: 'server', type: 'contacts_delete', status: 'in_progress', created_by_uid: 'staffS1', stats: { processed: 0 } });
    await put('BulkAction', 'bBrowser', { sub_account_id: 'S1', agency_id: 'A', schema_version: 2, runner: 'browser', type: 'contacts_import', status: 'in_progress', created_by_uid: 'staffS1', total: 10, stats: { processed: 0 }, audit_ids: [] });
    await put('BulkAction', 'bMineS2', { sub_account_id: 'S2', agency_id: 'A', schema_version: 2, runner: 'server', type: 'contacts_import', status: 'in_progress', created_by_uid: 'staffS1', total: 10, stats: { processed: 2 } });
    await put('BulkAction', 'bTheirsS2', { sub_account_id: 'S2', agency_id: 'A', schema_version: 2, runner: 'server', type: 'contacts_import', status: 'in_progress', created_by_uid: 'someoneElse', total: 10, stats: { processed: 2 } });
    await put('BulkAction', 'bDisabledS2', { sub_account_id: 'S2', agency_id: 'A', schema_version: 2, runner: 'server', type: 'contacts_import', status: 'in_progress', created_by_uid: 'disabled', total: 10 });
    await put('BulkAction', 'bOppDone', { sub_account_id: 'S1', agency_id: 'A', schema_version: 2, runner: 'browser', module: 'opportunities', type: 'opportunities_update', status: 'completed_with_errors' });
    await put('BulkActionBatch', 'bDrip_b1', { sub_account_id: 'S1', bulk_action_id: 'bDrip', n: 1, sent: 5, delivered: 4 });
    await put('BulkActionBatch', 'bOther_b1', { sub_account_id: 'S2', bulk_action_id: 'bOther', n: 1, sent: 5 });
    await put('BrandSettings', 'S2', { sub_account_id: 'S2', agency_id: 'A', brandVoice: 'original' });
    await put('QuickNote', 'n1', { owner_uid: 'staffS1', text: 'mine' });
    await put('TwilioCredentials', 'S1', { sub_account_id: 'S1', auth_token: 'secret' });
    await put('SubAccountInvitations', 'inv1', { sub_account_id: 'S1', token: 'secret' });
    const deal = (owner, extra = {}) => ({ title: 'D', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 100, owner_id: owner, follower_ids: [], created_by: owner, ...extra });
    await put('Deal', 'dMine', deal('restricted'));
    await put('Deal', 'dFollowed', deal('staffS1', { follower_ids: ['restricted'] }));
    await put('Deal', 'dOther', deal('staffS1'));
    await put('Deal', 'dOld', { title: 'Old', sub_account_id: 'S1', agency_id: 'A', status: 'Open', value: '250' }); // pre-contract shape
    await put('Opportunity', 'legacy1', { name: 'Legacy', sub_account_id: 'S1', agency_id: 'A', created_by: 'someoneElse' });
    await put('Opportunity', 'legacyS2', { name: 'Legacy', sub_account_id: 'S2', agency_id: 'A' });
    await put('OpportunityView', 'vPrivate', { sub_account_id: 'S1', agency_id: 'A', owner_uid: 'staffS1', name: 'Mine', shared: false, filters: {} });
    await put('OpportunityView', 'vShared', { sub_account_id: 'S1', agency_id: 'A', owner_uid: 'staffS1', name: 'Team', shared: true, filters: {} });
    await put('OpportunityView', 'vAdmin', { sub_account_id: 'S1', agency_id: 'A', owner_uid: 'adminS1', name: 'Admin', shared: true, filters: {} });
  });
}

const as = (uid, claims) => env.authenticatedContext(uid, claims).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const ref = (db, c, id) => db.collection(c).doc(id);

describe('firestore.rules (emulator)', { skip }, () => {
  before(async () => {
    const [host, port] = EMULATOR.split(':');
    env = await initializeTestEnvironment({
      projectId: 'demo-nirantar-rules',
      firestore: { host, port: Number(port), rules: fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8') },
    });
  });
  after(async () => { if (env) await env.cleanup(); });
  beforeEach(seed);

  describe('nobody can grant themselves access through their own profile', () => {
    for (const [field, value] of [
      ['role', 'platform_admin'], ['role', 'agency_owner'], ['status', 'disabled'], ['agency_id', 'B'],
      ['assigned_subaccounts', ['S1', 'S2', 'S3']], ['permissions', { contacts: { delete: true } }],
      ['subaccount_access', { S1: { role: 'sub_account_admin' } }], ['restrict_assigned_data', false],
    ]) {
      it(`a viewer cannot set their own ${field}`, () => assertFails(ref(as('viewerS1'), 'Users', 'viewerS1').update({ [field]: value })));
    }
    it('...so a viewer cannot make themselves admin of their sub-account and then delete its contacts', async () => {
      await assertFails(ref(as('viewerS1'), 'Users', 'viewerS1').update({ subaccount_access: { S1: { role: 'sub_account_admin' } } }));
      await assertFails(ref(as('viewerS1'), 'Contact', 'c1').delete());
    });
    it('a person can still edit harmless profile fields', () => assertSucceeds(ref(as('staffS1'), 'Users', 'staffS1').update({ display_name: 'New name', extension: '123' })));
    it('nobody can change their own sign-in e-mail or phone (the server matches owners and invites on them)', async () => {
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ email: 'owner@other-client.com' }));
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ phone_number: '+15550000000' }));
      // the number password-reset codes are texted to: only a texted code (Cloud Functions) proves it
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ phone_verified: '+15550000000' }));
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ phone: '+15550000000' }));
    });
    it('nobody can edit someone else\'s profile', () => assertFails(ref(as('staffS1'), 'Users', 'adminS1').update({ display_name: 'x' })));
    it('nobody creates their own profile from the browser (Cloud Functions do), not even with harmless fields', async () => {
      await assertFails(ref(as('newbie'), 'Users', 'newbie').set({ display_name: 'N' }));
      await assertFails(ref(as('newbie'), 'Users', 'newbie').set({ display_name: 'N' }, { merge: true }));
      await assertFails(ref(as('newbie2'), 'Users', 'newbie2').set({ display_name: 'N', role: 'platform_admin' }));
      await assertFails(ref(as('newbie3'), 'Users', 'newbie3').set({ display_name: 'N', subaccount_access: { S1: { role: 'sub_account_admin' } } }));
      await assertFails(ref(as('chat_visitor', { chat_session: 'S1' }), 'Users', 'chat_visitor').set({ display_name: 'Visitor' }));
    });
    it('a person cannot write a uid / id onto their own profile', async () => {
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ uid: 'adminS1' }));
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ id: 'adminS1' }));
    });
    it('a merge write from the browser still works on an existing profile', () =>
      assertSucceeds(ref(as('staffS1'), 'Users', 'staffS1').set({ onboarding_completed: true, updated_at: 'now' }, { merge: true })));
    it('only the platform admin can change roles', () => assertSucceeds(ref(as('pa'), 'Users', 'staffS1').update({ role: 'viewer' })));
    it('an agency owner reads only their own agency\'s people', async () => {
      await assertSucceeds(ref(as('ownerA'), 'Users', 'staffS1').get());
      await assertFails(ref(as('ownerB'), 'Users', 'staffS1').get());
      await assertFails(ref(as('staffS1'), 'Users', 'adminS1').get());
    });
  });

  describe('tenant isolation (Contact)', () => {
    it('staff read only their assigned sub-account', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').get());
      await assertFails(ref(as('staffS1'), 'Contact', 'c2').get());
      await assertFails(ref(as('staffS1'), 'Contact', 'c3').get());
    });
    it('an agency owner reads every sub-account of their agency and nothing of another agency', async () => {
      await assertSucceeds(ref(as('ownerA'), 'Contact', 'c1').get());
      await assertSucceeds(ref(as('ownerA'), 'Contact', 'c2').get());
      await assertFails(ref(as('ownerA'), 'Contact', 'c3').get());
      await assertSucceeds(ref(as('ownerB'), 'Contact', 'c3').get());
      await assertFails(ref(as('ownerB'), 'Contact', 'c1').get());
    });
    it('the platform admin reads everything, including data with no tenant', async () => {
      for (const id of ['c1', 'c2', 'c3', 'orphan']) await assertSucceeds(ref(as('pa'), 'Contact', id).get());
    });
    it('data with no tenant is invisible to everyone else', async () => {
      await assertFails(ref(as('ownerA'), 'Contact', 'orphan').get());
      await assertFails(ref(as('staffS1'), 'Contact', 'orphan').get());
    });
    it('a stamped agency_id cannot smuggle data across agencies (the sub-account decides)', async () => {
      await assertFails(ref(as('ownerB'), 'Contact', 'smuggled').get());
      await assertSucceeds(ref(as('ownerA'), 'Contact', 'smuggled').get());
    });
    it('signed-out visitors, disabled users and people with no profile get nothing', async () => {
      await assertFails(ref(anon(), 'Contact', 'c1').get());
      await assertFails(ref(as('disabled'), 'Contact', 'c1').get());
      await assertFails(ref(as('ghost'), 'Contact', 'c1').get());
    });
    it('a scoped list query works for assigned staff; an unscoped one is refused', async () => {
      await assertSucceeds(as('staffS1').collection('Contact').where('sub_account_id', '==', 'S1').get());
      await assertFails(as('staffS1').collection('Contact').get());
      await assertFails(as('staffS1').collection('Contact').where('sub_account_id', '==', 'S2').get());
    });
  });

  describe('write permissions by role (Contact)', () => {
    const newContact = (sub) => ({ name: 'new', sub_account_id: sub, agency_id: 'A' });
    it('a viewer can read but never write', async () => {
      await assertSucceeds(ref(as('viewerS1'), 'Contact', 'c1').get());
      await assertFails(ref(as('viewerS1'), 'Contact', 'new').set(newContact('S1')));
      await assertFails(ref(as('viewerS1'), 'Contact', 'c1').update({ name: 'x' }));
      await assertFails(ref(as('viewerS1'), 'Contact', 'c1').delete());
    });
    it('staff can create and edit in their sub-account but not elsewhere', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'new').set(newContact('S1')));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').update({ name: 'edited' }));
      await assertFails(ref(as('staffS1'), 'Contact', 'new2').set(newContact('S2')));
      await assertFails(ref(as('staffS1'), 'Contact', 'c2').update({ name: 'x' }));
    });
    it('staff cannot delete unless an admin granted it', async () => {
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').delete());
      await assertSucceeds(ref(as('staffDel'), 'Contact', 'c1').delete());
    });
    it('a permission switched off for a staff member is honoured', () => assertFails(ref(as('staffNoCreate'), 'Contact', 'new').set(newContact('S1'))));
    it('a sub-account admin has full control of their sub-account only', async () => {
      await assertSucceeds(ref(as('adminS1'), 'Contact', 'c1').delete());
      await assertFails(ref(as('adminS1'), 'Contact', 'c2').delete());
      await assertFails(ref(as('adminS1'), 'Contact', 'c3').get());
    });
    it('an update cannot move a document to another sub-account or agency', async () => {
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').update({ sub_account_id: 'S2' }));
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').update({ agency_id: 'B' }));
      await assertFails(ref(as('ownerA'), 'Contact', 'c1').update({ sub_account_id: 'S3' }));
      await assertFails(ref(as('ownerA'), 'Contact', 'c1').update({ agency_id: 'B' }));
    });
    it('a disabled user cannot write even with the right assignment', () => assertFails(ref(as('disabled'), 'Contact', 'c1').update({ name: 'x' })));
    it('last activity is server-only: never set on create, never changed, but edits that leave it alone pass', async () => {
      const at = '2026-11-20T10:00:00.000Z';
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Contact').doc('c1').update({ last_activity_at: at, last_activity_type: 'sms_inbound' }));
      for (const who of ['staffS1', 'adminS1', 'ownerA']) {
        await assertFails(ref(as(who), 'Contact', `la_${who}`).set({ ...newContact('S1'), last_activity_at: '2099-01-01T00:00:00.000Z' }));
        await assertFails(ref(as(who), 'Contact', `lt_${who}`).set({ ...newContact('S1'), last_activity_type: 'note' }));
        await assertFails(ref(as(who), 'Contact', 'c1').update({ last_activity_at: '2099-01-01T00:00:00.000Z' }));
        await assertFails(ref(as(who), 'Contact', 'c1').update({ last_activity_type: 'note' }));
      }
      // Writing the stored values back unchanged (a whole-contact save) and other fields still work.
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').update({ name: 'edited', last_activity_at: at, last_activity_type: 'sms_inbound' }));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').update({ last_activity: at }));
    });
  });

  // src/utils/csvHelper.js saves 200 contacts per batched write. A batched write may make 20 document-access calls in
  // all (repeats of the same document are free) and each write evaluates its own rule: 200 must pass for everyone.
  describe('contact import: 200 contacts in one batched write', () => {
    const N = 200;
    const row = (i, extra = {}) => ({
      first_name: `P${i}`, last_name: 'Import', email: `p${i}@example.com`, phone: `+91987654${String(i).padStart(4, '0')}`, company: 'Acme', job_title: 'Owner',
      status: 'lead', source: 'import', tags: ['import_x', 'vip'], city: 'Pune', state: 'MH', country: 'India', custom_fields: { f1: 'a', f2: i, f3: true },
      sub_account_id: 'S1', created_source: 'import', created_by_name: 'CSV import', created_by_id: null, import_file: 'leads.csv',
      created_date: '2026-11-25T10:00:00.000Z', updated_at: '2026-11-25T10:00:00.000Z', ...extra,
    });
    const batchOf = (uid, n, fill) => {
      const db = as(uid);
      const batch = db.batch();
      for (let i = 0; i < n; i++) fill(batch, db, i);
      return batch.commit();
    };
    const creates = (uid, n = N, extra = {}) => batchOf(uid, n, (b, db, i) => b.set(ref(db, 'Contact', `imp_${uid}_${i}`), row(i, extra)));
    const updates = (uid, n = N) => batchOf(uid, n, (b, db, i) => b.update(ref(db, 'Contact', `imp_staffS1_${i}`), { city: uid, 'custom_fields.f1': 'b', tags: ['x'], updated_at: '2026-11-25T11:00:00.000Z', last_import_file: 'b.csv' }));

    it('every role that may import can: staff (plain, My Staff permissions, restricted), admins, owners, platform admin', async () => {
      for (const who of ['staffS1', 'granularDel', 'restricted', 'ownerBinS1', 'scopedAdmin', 'adminS1', 'ownerA', 'staleOwnerA', 'pa', 'legacySubAdmin']) {
        await assertSucceeds(creates(who));
      }
    });
    it('200 updates, and creates with updates in one batch', async () => {
      await assertSucceeds(creates('staffS1'));
      await assertSucceeds(updates('staffS1'));
      await assertSucceeds(updates('granularDel'));
      await assertSucceeds(updates('adminS1'));
      await assertSucceeds(batchOf('staffS1', N, (b, db, i) => (i % 2 ? b.set(ref(db, 'Contact', `mix${i}`), row(i)) : b.update(ref(db, 'Contact', `imp_staffS1_${i}`), { city: 'Delhi' }))));
    });
    it('one row that is not allowed refuses the whole batch (the importer then saves the rows one by one)', async () => {
      await assertFails(batchOf('staffS1', 50, (b, db, i) => b.set(ref(db, 'Contact', `bad${i}`), row(i, i === 25 ? { sub_account_id: 'S2' } : {}))));
      await assertFails(creates('staffNoPublish', 5), 'import switched off');
      await assertFails(creates('staffNoCreate', 5));
      await assertFails(creates('viewerS1', 5));
      await assertFails(creates('staffS1', 5, { last_activity_at: '2026-11-25T10:00:00.000Z' }));
    });
    it('the duplicate check may look up 30 emails / phones or 10 ids of its own sub-account only', async () => {
      await assertSucceeds(creates('staffS1', 40));
      const mine = (uid, sub = 'S1') => as(uid).collection('Contact').where('sub_account_id', '==', sub);
      const emails = Array.from({ length: 30 }, (_, i) => `p${i}@example.com`);
      for (const who of ['staffS1', 'granularDel', 'adminS1', 'ownerA']) {
        const snap = await assertSucceeds(mine(who).where('email', 'in', emails).get());
        if (snap.size !== 30) throw new Error(`${who}: ${snap.size} matches`);
        await assertSucceeds(mine(who).where('phone', 'in', ['+919876540001', '9876540001']).get());
        await assertSucceeds(mine(who).where(firebase.firestore.FieldPath.documentId(), 'in', Array.from({ length: 10 }, (_, i) => `imp_staffS1_${i}`)).get());
        await assertSucceeds(mine(who).limit(300).get());
      }
      await assertFails(mine('staffS1', 'S2').where('email', 'in', emails).get());
      await assertFails(as('staffS1').collection('Contact').where('email', 'in', emails).get());
    });
  });

  describe('sub-account settings document', () => {
    it('assigned people read their sub-account; others do not', async () => {
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').get());
      await assertSucceeds(ref(as('viewerS1'), 'SubAccount', 'S1').get());
      await assertFails(ref(as('staffS1'), 'SubAccount', 'S2').get());
      await assertSucceeds(ref(as('ownerA'), 'SubAccount', 'S2').get());
      await assertFails(ref(as('ownerB'), 'SubAccount', 'S1').get());
    });
    it('a viewer cannot edit the sub-account\'s settings; staff and admins can', async () => {
      await assertFails(ref(as('viewerS1'), 'SubAccount', 'S1').update({ name: 'hacked' }));
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').update({ name: 'ok' }));
      await assertSucceeds(ref(as('adminS1'), 'SubAccount', 'S1').update({ name: 'ok2' }));
      await assertSucceeds(ref(as('ownerA'), 'SubAccount', 'S1').update({ name: 'ok3' }));
    });
    it('plan-linked fields and the owning agency cannot be changed from the browser', async () => {
      await assertFails(ref(as('adminS1'), 'SubAccount', 'S1').update({ saas_plan_id: 'free_upgrade' }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ plan_kind: 'x' }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ agency_id: 'B' }));
    });
    it('only the platform admin creates or hard-deletes sub-accounts; agencies delete via the 24h-undo function', async () => {
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S5').set({ name: 'x', agency_id: 'A' }));
      await assertSucceeds(ref(as('pa'), 'SubAccount', 'S5').set({ name: 'x', agency_id: 'A' }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S2').delete());
      await assertFails(ref(as('adminS1'), 'SubAccount', 'S1').delete());
      await assertSucceeds(ref(as('pa'), 'SubAccount', 'S5').delete());
    });
    it('pause / deletion state of a sub-account and an agency suspension are server-owned', async () => {
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ lifecycle_status: 'active' }));
      await assertFails(ref(as('adminS1'), 'SubAccount', 'S1').update({ purge_at: null }));
      await assertFails(ref(as('ownerA'), 'Agency', 'A').update({ status: 'active' }));
      await assertSucceeds(ref(as('ownerA'), 'Agency', 'A').update({ name: 'Renamed' }));
    });
    it('an email address alone never opens a sub-account: it must be a VERIFIED email', async () => {
      const unverified = { email: 'client@corp.com', email_verified: false };
      const verified = { email: 'client@corp.com', email_verified: true };
      await assertFails(ref(as('claimant', unverified), 'SubAccount', 'S9').get());
      await assertFails(ref(as('claimant', unverified), 'SubAccount', 'S9').update({ name: 'taken over' }));
      await assertSucceeds(ref(as('claimant', verified), 'SubAccount', 'S9').get());
      await assertSucceeds(ref(as('claimant', verified), 'SubAccount', 'S9').update({ name: 'mine' }));
    });
    it('invite links and secrets are never readable or writable from the browser, whoever asks', async () => {
      for (const who of ['pa', 'ownerA', 'adminS1']) {
        await assertFails(ref(as(who), 'SubAccountInvitations', 'inv1').get());
        await assertFails(ref(as(who), 'SubAccountInvitations', 'inv2').set({ token: 'x' }));
        await assertFails(ref(as(who), 'TwilioCredentials', 'S1').get());
        await assertFails(ref(as(who), 'TwilioCredentials', 'S1').update({ auth_token: 'x' }));
        for (const c of ['EmailSettings', 'EmailDomain', 'OAuthConnections', 'OAuthStates', 'CalendarConnections']) await assertFails(ref(as(who), c, 'x').get());
      }
      await assertFails(ref(anon(), 'SubAccountInvitations', 'inv1').get());
    });
  });

  describe('agencies', () => {
    it('an agency owner reads and edits only their own agency; only the platform admin creates or deletes', async () => {
      await assertSucceeds(ref(as('ownerA'), 'Agency', 'A').get());
      await assertFails(ref(as('ownerA'), 'Agency', 'B').get());
      await assertSucceeds(ref(as('ownerA'), 'Agency', 'A').update({ name: 'Renamed' }));
      await assertFails(ref(as('ownerA'), 'Agency', 'B').update({ name: 'x' }));
      await assertFails(ref(as('ownerA'), 'Agency', 'C').set({ name: 'x' }));
      await assertSucceeds(ref(as('pa'), 'Agency', 'C').set({ name: 'x' }));
      await assertFails(ref(as('ownerA'), 'Agency', 'A').delete());
    });
  });

  describe('data only Cloud Functions may write', () => {
    it('campaign recipients, workflow runs, trigger-link clicks: readable by the team, never writable', async () => {
      await assertSucceeds(ref(as('staffS1'), 'CampaignRecipient', 'r1').get());
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'CampaignRecipient', 'r2').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as(who), 'AutomationRun', 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as(who), 'TriggerLinkClick', 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
      }
    });
    it('bulk jobs cannot be created or edited from the browser; only finished ones can be removed', async () => {
      await assertFails(ref(as('adminS1'), 'BulkAction', 'new').set({ sub_account_id: 'S1', agency_id: 'A', status: 'running' }));
      // finished history rows of older builds are fine; anything with a target list or a messaging channel is not
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'imp').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'import' }));
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'tag').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'sms').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'sms' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'tgt').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag', target_contacts: ['c1'] }));
      await assertFails(ref(as('viewerS1'), 'BulkAction', 'v').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bRun').update({ status: 'completed' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bRun').delete());
      await assertSucceeds(ref(as('adminS1'), 'BulkAction', 'bDone').delete());
    });
    it('your own bulk actions are readable in every sub-account (the header shows the ones still running), never those of others', async () => {
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'bMineS2').get());
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bTheirsS2').get());
      await assertFails(ref(as('disabled'), 'BulkAction', 'bDisabledS2').get());
      const running = ['queued', 'preparing', 'scheduled', 'in_progress', 'paused'];
      await assertSucceeds(as('staffS1').collection('BulkAction').where('created_by_uid', '==', 'staffS1').where('status', 'in', running).get());
      await assertFails(as('staffS1').collection('BulkAction').where('created_by_uid', '==', 'someoneElse').where('status', 'in', running).get());
      await assertFails(as('staffS1').collection('BulkAction').where('status', 'in', running).get());
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bMineS2').update({ status: 'cancelled' }));
    });
    it('drip batch counters (BulkActionBatch): readable by the sub-account team only, written only by the server', async () => {
      await assertSucceeds(ref(as('staffS1'), 'BulkActionBatch', 'bDrip_b1').get());
      await assertFails(ref(as('staffS1'), 'BulkActionBatch', 'bOther_b1').get());
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'BulkActionBatch', 'bDrip_b1').update({ sent: 99 }));
        await assertFails(ref(as(who), 'BulkActionBatch', 'new_b1').set({ sub_account_id: 'S1', bulk_action_id: 'x', n: 1 }));
        await assertFails(ref(as(who), 'BulkActionBatch', 'bDrip_b1').delete());
      }
    });
    it('a browser cannot record consent, a schedule or batch progress on a bulk action (server-only fields)', async () => {
      const rec = (extra) => ({
        sub_account_id: 'S1', agency_id: 'A', schema_version: 2, runner: 'browser', type: 'contacts_import', module: 'contacts', title: 'x',
        status: 'in_progress', total: 1, stats: { processed: 0 }, errors: [], error_count: 0, created_by: { uid: 'staffS1' }, created_by_uid: 'staffS1',
        created_at: '2026-11-22T10:00:00.000Z', updated_at: '2026-11-22T10:00:00.000Z', cancellable: true, needs_audit: true, ...extra,
      });
      await assertFails(ref(as('staffS1'), 'BulkAction', 'c1').set(rec({ consent: { confirmed: true, by: { uid: 'staffS1' }, at: '2026-11-22T10:00:00.000Z' } })));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'c2').set(rec({ schedule: { mode: 'drip' }, next_run_at: '2026-11-22T10:00:00.000Z' })));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'c3').set(rec({ runner: 'messaging', type: 'send_sms', channel: 'sms' })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bServer').update({ status: 'paused', schedule: { mode: 'drip' } }));
    });
    it('a browser-run operation registers itself before it starts, as its caller, for a type the caller may perform', async () => {
      const rec = (uid, extra = {}) => ({
        sub_account_id: 'S1', agency_id: 'A', schema_version: 2, runner: 'browser', type: 'contacts_import', module: 'contacts',
        title: 'Import leads.csv', status: 'in_progress', total: 10, stats: { processed: 0, succeeded: 0, failed: 0, skipped: 0 },
        errors: [], error_count: 0, created_by: { uid, name: uid, email: `${uid}@example.com` }, created_by_uid: uid,
        created_at: '2026-11-22T10:00:00.000Z', started_at: '2026-11-22T10:00:00.000Z', updated_at: '2026-11-22T10:00:00.000Z',
        heartbeat_at: '2026-11-22T10:00:00.000Z', cancellable: true, params: { file_name: 'leads.csv' }, needs_audit: true, ...extra,
      });
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'i1').set(rec('staffS1')));
      await assertSucceeds(ref(as('adminS1'), 'BulkAction', 'i2').set(rec('adminS1', { type: 'opportunities_update', module: 'opportunities' })));
      // someone else's name on it, a finished one, a server type or runner, server bookkeeping keys: refused
      await assertFails(ref(as('staffS1'), 'BulkAction', 'x1').set(rec('adminS1')));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'x2').set(rec('staffS1', { status: 'completed' })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'x3').set(rec('adminS1', { type: 'contacts_delete' })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'x4').set(rec('adminS1', { type: 'send_sms', channel: 'sms' })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'x5').set(rec('adminS1', { runner: 'server' })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'x6').set(rec('adminS1', { audit_ids: ['fake'] })));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'x7').set(rec('adminS1', { lease_until: '2030-01-01' })));
      // the caller must be allowed to do the operation itself
      await assertFails(ref(as('viewerS1'), 'BulkAction', 'x8').set(rec('viewerS1')));
      await assertFails(ref(as('staffNoPublish'), 'BulkAction', 'x9').set(rec('staffNoPublish')), 'import switched off');
      await assertFails(ref(as('staffS1'), 'BulkAction', 'x10').set(rec('staffS1', { type: 'opportunities_delete', module: 'opportunities' })), 'staff cannot delete opportunities by default');
      await assertFails(ref(as('ownerB'), 'BulkAction', 'x11').set(rec('ownerB')), 'another agency');
    });
    it('only the creator updates a browser-run record, only its progress, only while it runs', async () => {
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ stats: { processed: 5, created: 4, failed: 1 }, updated_at: 'x', heartbeat_at: 'x' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bBrowser').update({ stats: { processed: 6 } }), 'not the creator');
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ audit_ids: ['fake'] }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ runner: 'server' }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ created_by_uid: 'adminS1' }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ sub_account_id: 'S2' }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ status: 'queued' }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bServer').update({ stats: { processed: 1 } }), 'server jobs are server-only');
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ status: 'completed_with_errors', completed_at: 'x', duration_ms: 1000, cancellable: false }));
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bBrowser').update({ status: 'completed' }), 'final records are closed');
      // removing finished records from the log
      await assertFails(ref(as('staffS1'), 'BulkAction', 'bOppDone').delete(), 'staff need the delete permission');
      await assertSucceeds(ref(as('adminS1'), 'BulkAction', 'bOppDone').delete());
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bServer').delete(), 'a running job stays');
    });
    it('call recordings: admins and staff granted the permission may read; nobody may write', async () => {
      await assertSucceeds(ref(as('adminS1'), 'CallRecording', 'rec1').get());
      await assertSucceeds(ref(as('ownerA'), 'CallRecording', 'rec1').get());
      await assertSucceeds(ref(as('staffRec'), 'CallRecording', 'rec1').get());
      await assertFails(ref(as('staffS1'), 'CallRecording', 'rec1').get());
      await assertFails(ref(as('viewerS1'), 'CallRecording', 'rec1').get());
      await assertFails(ref(as('pa'), 'CallRecording', 'rec1').update({ x: 1 }));
      await assertFails(ref(as('pa'), 'CallRecording', 'rec1').delete());
    });
    it('call recordings: the per-sub-account grant (what My Staff writes) wins over the account-wide one', async () => {
      await assertSucceeds(ref(as('staffRecScoped'), 'CallRecording', 'rec1').get());
      await assertFails(ref(as('staffRecScopedOff'), 'CallRecording', 'rec1').get());
    });
    // Data rights (functions/src/dataRights, functions/src/accountExport.js).
    it('legal hold on a call recording is set only by the setRecordingLegalHold function, for everyone', async () => {
      for (const who of ['pa', 'ownerA', 'adminS1', 'scopedAdmin', 'staffRec']) {
        await assertFails(ref(as(who), 'CallRecording', 'rec1').update({ legal_hold: true }));
        await assertFails(ref(as(who), 'CallRecording', 'rec1').update({ legal_hold: false, legal_hold_reason: null }));
        await assertFails(ref(as(who), 'CallRecording', 'recNew').set({ sub_account_id: 'S1', agency_id: 'A', legal_hold: true }));
      }
    });
    it('the purge progress of a sub-account waiting to be deleted is server-owned', async () => {
      await assertFails(ref(as('adminS1'), 'SubAccount', 'S1').update({ purge_started_at: '2000-01-01T00:00:00.000Z' }));
      await assertFails(ref(as('scopedAdmin'), 'SubAccount', 'S1').update({ purge_pending: null }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ purge_last_run_at: 'x' }));
      await assertSucceeds(ref(as('adminS1'), 'SubAccount', 'S1').update({ name: 'Renamed' }));
    });
    it('who asked for a sub-account deletion (deletion_scope) and the legal-hold marker are server-owned', async () => {
      // A workspace admin who could write deletion_scope "workspace" could undo the agency's deletion.
      for (const who of ['adminS1', 'scopedAdmin', 'ownerA', 'staffS1']) {
        await assertFails(ref(as(who), 'SubAccount', 'S1').update({ deletion_scope: 'workspace' }));
        await assertFails(ref(as(who), 'SubAccount', 'S1').update({ deletion_scope: null }));
        await assertFails(ref(as(who), 'SubAccount', 'S1').update({ legal_hold_changed_at: '2000-01-01T00:00:00.000Z' }));
      }
      await assertSucceeds(ref(as('adminS1'), 'SubAccount', 'S1').update({ name: 'Renamed again' }));
    });
    it('the marks of a login being deleted are server-owned, even on your own profile', async () => {
      for (const [field, value] of [['status_before_login_deletion', 'active'], ['login_deletion_started_at', 'x'], ['login_deletion_started_by', 'staffS1']]) {
        await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ [field]: value }));
        await assertFails(ref(as('ownerA'), 'Users', 'staffS1').update({ [field]: value }));
      }
      await assertSucceeds(ref(as('staffS1'), 'Users', 'staffS1').update({ display_name: 'Still editable' }));
    });
    it('export jobs and agency deletion requests are never readable or writable from the browser', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('AccountExport').doc('e1').set({ sub_account_id: 'S1', agency_id: 'A', status: 'ready' });
        await ctx.firestore().collection('AccountDeletionRequest').doc('agency_A').set({ scope: 'agency', agency_id: 'A', status: 'pending' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'AccountExport', 'e1').get());
        await assertFails(as(who).collection('AccountExport').where('sub_account_id', '==', 'S1').get());
        await assertFails(ref(as(who), 'AccountExport', 'e2').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as(who), 'AccountDeletionRequest', 'agency_A').get());
        await assertFails(ref(as(who), 'AccountDeletionRequest', 'agency_A').update({ status: 'cancelled' }));
        await assertFails(ref(as(who), 'AccountDeletionRequest', 'agency_B').set({ scope: 'agency', agency_id: 'B', status: 'pending', purge_at: '2000-01-01T00:00:00.000Z' }));
      }
    });
    it('Facebook lead form settings and the lead log are server-only, even for the platform admin and the sub-account admin', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('LeadAdsForm').doc('p1_f1').set({ sub_account_id: 'S1', agency_id: 'A', form_name: 'Diwali enquiry', mapping: {} });
        await ctx.firestore().collection('LeadAdsLead').doc('l1').set({ sub_account_id: 'S1', agency_id: 'A', status: 'saved', contact_id: 'c1' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'LeadAdsForm', 'p1_f1').get());
        await assertFails(ref(as(who), 'LeadAdsLead', 'l1').get());
        await assertFails(as(who).collection('LeadAdsForm').where('sub_account_id', '==', 'S1').get());
        await assertFails(as(who).collection('LeadAdsLead').where('sub_account_id', '==', 'S1').get());
        await assertFails(ref(as(who), 'LeadAdsForm', 'p1_f1').update({ mapping: { email: 'phone' } }));
        await assertFails(ref(as(who), 'LeadAdsForm', 'p2_f2').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as(who), 'LeadAdsLead', 'l2').set({ sub_account_id: 'S1', agency_id: 'A', status: 'saved' }));
        await assertFails(ref(as(who), 'LeadAdsLead', 'l1').delete());
      }
    });
    it('billing e-mail records and reconciliation reports are server-only, even for the platform admin and the account owner', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('BillingNotice').doc('receipt_inv1').set({ kind: 'receipt', account_key: 'agency_A', agency_id: 'A', status: 'done' });
        await ctx.firestore().collection('BillingNotice').doc('state_lowbal_agency_A').set({ kind: 'low_balance_state', account_key: 'agency_A', level: 1 });
        await ctx.firestore().collection('BillingReconciliation').doc('2026-11-20').set({ date: '2026-11-20', provider: 'razorpay', findings_total: 1 });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'BillingNotice', 'receipt_inv1').get());
        await assertFails(as(who).collection('BillingNotice').where('agency_id', '==', 'A').get());
        await assertFails(ref(as(who), 'BillingNotice', 'state_lowbal_agency_A').update({ level: 0 })); // re-arming alerts is the server's
        await assertFails(ref(as(who), 'BillingNotice', 'receipt_inv2').set({ kind: 'receipt', account_key: 'agency_A', status: 'done' }));
        await assertFails(ref(as(who), 'BillingNotice', 'receipt_inv1').delete());
        await assertFails(ref(as(who), 'BillingReconciliation', '2026-11-20').get());
        await assertFails(as(who).collection('BillingReconciliation').get());
        await assertFails(ref(as(who), 'BillingReconciliation', '2026-11-21').set({ date: '2026-11-21', findings_total: 0 }));
      }
      await assertFails(ref(anon(), 'BillingReconciliation', '2026-11-20').get());
    });
    it('the Recycle Bin is server-only: deleted contacts are listed and restored only through bulkJobs (recycleBin/service.js)', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('RecycleBin').doc('Contact_c1').set({ record_type: 'contact', record_id: 'c1', sub_account_id: 'S1', agency_id: 'A', name: 'Asha Rao', data: { sub_account_id: 'S1', first_name: 'Asha' } });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'RecycleBin', 'Contact_c1').get());
        await assertFails(as(who).collection('RecycleBin').where('sub_account_id', '==', 'S1').get());
        await assertFails(ref(as(who), 'RecycleBin', 'Contact_c1').update({ expires_at: new Date('2099-01-01T00:00:00Z') })); // keeping it longer
        await assertFails(ref(as(who), 'RecycleBin', 'Contact_c2').set({ record_type: 'contact', sub_account_id: 'S1', data: { sub_account_id: 'S1' } })); // a forged entry to "restore"
        await assertFails(ref(as(who), 'RecycleBin', 'Contact_c1').delete());
      }
      await assertFails(ref(anon(), 'RecycleBin', 'Contact_c1').get());
    });
  });

  // The recording policy changes only through the saveRecordingSettings callable (validated + audit-logged).
  describe('call recording policy (SubAccount settings.call_recording_*)', () => {
    beforeEach(async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('SubAccount').doc('S1').set({
          name: 'One', agency_id: 'A',
          settings: { call_recording_mode: 'off', call_recording_notice: true, call_recording_retention_days: 0, timezone: 'UTC' },
        });
        await ctx.firestore().collection('CallRecordingMarker').doc('m1').set({ kind: 'twilio_webhook' });
      });
    });
    for (const [key, value] of [
      ['call_recording_mode', 'all'], ['call_recording_notice', false],
      ['call_recording_notice_text', 'We do not record'], ['call_recording_retention_days', 30],
    ]) {
      it(`nobody changes settings.${key} from the browser - staff, sub-account admin, agency owner or platform admin`, async () => {
        for (const who of ['staffS1', 'adminS1', 'ownerA', 'pa']) {
          await assertFails(ref(as(who), 'SubAccount', 'S1').update({ [`settings.${key}`]: value }));
        }
      });
    }
    it('removing a recording key, or replacing the whole settings map without it, is refused too', async () => {
      await assertFails(ref(as('adminS1'), 'SubAccount', 'S1').update({ settings: { timezone: 'UTC' } }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ settings: 'none' }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S2').update({ 'settings.call_recording_mode': 'inbound' })); // S2 has no settings map yet
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S2').set({ settings: { call_recording_retention_days: 0 } }, { merge: true }));
    });
    it('other settings keep working, including rewriting the map with the recording keys unchanged', async () => {
      await assertSucceeds(ref(as('adminS1'), 'SubAccount', 'S1').update({ 'settings.timezone': 'Asia/Kolkata' }));
      await assertSucceeds(ref(as('ownerA'), 'SubAccount', 'S1').update({
        settings: { call_recording_mode: 'off', call_recording_notice: true, call_recording_retention_days: 0, timezone: 'UTC', currency: 'INR' },
      }));
      await assertSucceeds(ref(as('ownerA'), 'SubAccount', 'S2').update({ 'settings.timezone': 'UTC' }));
      await assertSucceeds(ref(as('pa'), 'SubAccount', 'S1').update({ name: 'Renamed by platform' }));
      await assertFails(ref(as('viewerS1'), 'SubAccount', 'S1').update({ 'settings.timezone': 'UTC' }));
    });
    it('WhatsApp Business Platform data is server-only: the token, templates and 24-hour-window markers (conversations/whatsapp/store.js)', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const fs = ctx.firestore();
        await fs.collection('WhatsAppConnection').doc('S1').set({ sub_account_id: 'S1', agency_id: 'A', provider: 'meta', phone_number_id: '1060', token_enc: 'v1:secret' });
        await fs.collection('WhatsAppTemplate').doc('S1_9001').set({ sub_account_id: 'S1', agency_id: 'A', name: 'order_update', status: 'APPROVED' });
        await fs.collection('WhatsAppThread').doc('S1_919876543210').set({ sub_account_id: 'S1', agency_id: 'A', contact_id: 'c1', last_inbound_ms: 1 });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'WhatsAppConnection', 'S1').get());
        await assertFails(as(who).collection('WhatsAppConnection').where('sub_account_id', '==', 'S1').get());
        await assertFails(ref(as(who), 'WhatsAppConnection', 'S1').update({ provider: 'twilio' }));
        await assertFails(ref(as(who), 'WhatsAppConnection', 'S2').set({ sub_account_id: 'S2', agency_id: 'A', provider: 'meta', phone_number_id: '1060' }));
        await assertFails(ref(as(who), 'WhatsAppTemplate', 'S1_9001').get());
        await assertFails(ref(as(who), 'WhatsAppTemplate', 'S1_9001').update({ status: 'APPROVED' }));
        await assertFails(ref(as(who), 'WhatsAppTemplate', 'S1_9002').set({ sub_account_id: 'S1', agency_id: 'A', status: 'APPROVED' }));
        await assertFails(ref(as(who), 'WhatsAppThread', 'S1_919876543210').get());
        await assertFails(ref(as(who), 'WhatsAppThread', 'S1_919876543210').update({ last_inbound_ms: Date.now() })); // reopening the 24-hour window
        await assertFails(ref(as(who), 'WhatsAppThread', 'S1_919876543210').delete());
      }
      await assertFails(ref(anon(), 'WhatsAppConnection', 'S1').get());
    });
    it('Social Planner: members with Marketing read accounts / posts / categories / feeds; nobody writes them; sign-ins, invites and OAuth states are server-only', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const fs = ctx.firestore();
        await fs.collection('Users').doc('staffNoMktS1').set({ email: 'nomkt@example.com', status: 'active', role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: { marketing: { enabled: false } } } } });
        await fs.collection('SocialAccount').doc('S1_bluesky_1').set({ sub_account_id: 'S1', agency_id: 'A', network: 'bluesky', name: 'Chai', credential_id: 'S1_bluesky_c1', status: 'connected' });
        await fs.collection('SocialAccount').doc('S3_facebook_1').set({ sub_account_id: 'S3', agency_id: 'B', network: 'facebook', name: 'Other', status: 'connected' });
        await fs.collection('SocialPost').doc('p1').set({ sub_account_id: 'S1', agency_id: 'A', status: 'scheduled', text: 'hi', due_ms: 1, targets: {} });
        await fs.collection('SocialPost').doc('p3').set({ sub_account_id: 'S3', agency_id: 'B', status: 'draft', text: 'theirs' });
        await fs.collection('SocialCategory').doc('cat1').set({ sub_account_id: 'S1', agency_id: 'A', name: 'Tips', slots: [] });
        await fs.collection('SocialRssFeed').doc('f1').set({ sub_account_id: 'S1', agency_id: 'A', url: 'https://blog.example.com/feed' });
        await fs.collection('SocialCredential').doc('S1_bluesky_c1').set({ sub_account_id: 'S1', agency_id: 'A', access_token_enc: 'v1:secret' });
        await fs.collection('SocialInvite').doc('inv1').set({ sub_account_id: 'S1', agency_id: 'A', expires_ms: Date.now() + 1e9 });
        await fs.collection('SocialOAuthState').doc('st1').set({ sub_account_id: 'S1', network: 'facebook' });
        await fs.collection('SocialPending').doc('pd1').set({ sub_account_id: 'S1', uid: 'staffS1' });
        await fs.collection('SocialRssItem').doc('f1_x').set({ sub_account_id: 'S1', feed_id: 'f1' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1', 'viewerS1', 'teamNoMarketing']) {
        await assertSucceeds(ref(as(who), 'SocialAccount', 'S1_bluesky_1').get());
        await assertSucceeds(ref(as(who), 'SocialPost', 'p1').get());
        await assertSucceeds(as(who).collection('SocialPost').where('sub_account_id', '==', 'S1').get());
        await assertSucceeds(as(who).collection('SocialAccount').where('sub_account_id', '==', 'S1').get());
        await assertSucceeds(ref(as(who), 'SocialCategory', 'cat1').get());
        await assertSucceeds(ref(as(who), 'SocialRssFeed', 'f1').get());
      }
      // another agency's sub-account, the Marketing module switched off, no profile, signed out: no
      for (const who of ['staffS1', 'adminS1', 'ownerA']) {
        await assertFails(ref(as(who), 'SocialPost', 'p3').get());
        await assertFails(as(who).collection('SocialAccount').where('sub_account_id', '==', 'S3').get());
      }
      await assertFails(ref(as('staffNoMktS1'), 'SocialPost', 'p1').get());
      await assertFails(as('staffNoMktS1').collection('SocialAccount').where('sub_account_id', '==', 'S1').get());
      await assertFails(ref(anon(), 'SocialPost', 'p1').get());
      // nobody writes from the browser: not the engine's lease / results, not a new post, not an account
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'SocialPost', 'p1').update({ status: 'published', due_ms: null }));
        await assertFails(ref(as(who), 'SocialPost', 'p2').set({ sub_account_id: 'S1', agency_id: 'A', status: 'scheduled', due_ms: 1 }));
        await assertFails(ref(as(who), 'SocialPost', 'p1').delete());
        await assertFails(ref(as(who), 'SocialAccount', 'S1_bluesky_1').update({ credential_id: 'S3_x' }));
        await assertFails(ref(as(who), 'SocialAccount', 'S1_new').set({ sub_account_id: 'S1', agency_id: 'A', network: 'facebook' }));
        await assertFails(ref(as(who), 'SocialCategory', 'cat1').update({ next_slot_ms: 1 }));
        await assertFails(ref(as(who), 'SocialRssFeed', 'f1').update({ url: 'http://169.254.169.254/' }));
        for (const [c, id] of [['SocialCredential', 'S1_bluesky_c1'], ['SocialInvite', 'inv1'], ['SocialOAuthState', 'st1'], ['SocialPending', 'pd1'], ['SocialRssItem', 'f1_x']]) {
          await assertFails(ref(as(who), c, id).get());
          await assertFails(ref(as(who), c, id).set({ sub_account_id: 'S1' }));
        }
        await assertFails(as(who).collection('SocialCredential').where('sub_account_id', '==', 'S1').get());
        await assertFails(as(who).collection('SocialInvite').where('sub_account_id', '==', 'S1').get());
      }
      await assertFails(ref(anon(), 'SocialInvite', 'inv1').get());
    });
    it('the call-recording helper markers are server-only', async () => {
      for (const who of ['pa', 'ownerA', 'adminS1']) {
        await assertFails(ref(as(who), 'CallRecordingMarker', 'm1').get());
        await assertFails(ref(as(who), 'CallRecordingMarker', 'm2').set({ kind: 'x' }));
      }
    });
    it('usage events, wallet ledger and usage roll-ups are server-only (billing/metering.js)', async () => {
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('UsageEvent').doc('u_seed').set({ agency_id: 'A', sub_account_id: 'S1', status: 'posted', charged_micros: 7900 }));
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'UsageEvent', 'u_seed').get());
        await assertFails(ref(as(who), 'UsageEvent', 'u_seed').update({ status: 'voided' }));
        await assertFails(ref(as(who), 'UsageEvent', 'u_new').set({ agency_id: 'A', sub_account_id: 'S1', status: 'voided' }));
        await assertFails(ref(as(who), 'UsageEvent', 'u_seed').delete());
        await assertFails(as(who).collection('UsageEvent').where('sub_account_id', '==', 'S1').get());
        await assertFails(ref(as(who), 'WalletTransaction', 'w1').set({ account_key: 'sub_S1', amount_micros: 1e9 }));
        await assertFails(ref(as(who), 'BillingUsage', 'agency_A_202611_s0').set({ agency_id: 'A', total_micros: 0 }));
      }
    });
    it('India SMS: provider settings (MSG91 key), DLT registry and templates, send queue and MSG91 log are server-only (functions/src/sms)', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await db.collection('SmsProviderConfig').doc('S1').set({ sub_account_id: 'S1', agency_id: 'A', provider: 'msg91', msg91_auth_key: 'secret', webhook_token: 'secret' });
        await db.collection('DltTemplate').doc('S1_1107161234567890123').set({ sub_account_id: 'S1', agency_id: 'A', template_id: '1107161234567890123', content: 'Hi {#var#}' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'SmsProviderConfig', 'S1').get());
        await assertFails(ref(as(who), 'SmsProviderConfig', 'S1').update({ provider: 'twilio' }));
        await assertFails(ref(as(who), 'DltTemplate', 'S1_1107161234567890123').get());
        await assertFails(ref(as(who), 'DltTemplate', 'S1_1107161234567890123').delete());
        await assertFails(as(who).collection('DltTemplate').where('sub_account_id', '==', 'S1').get());
        for (const c of ['SmsProviderConfig', 'DltRegistry', 'DltTemplate', 'SmsQueue', 'SmsMessageLog']) {
          await assertFails(ref(as(who), c, 'S1_new').set({ sub_account_id: 'S1', agency_id: 'A' }));
        }
      }
      await assertFails(ref(anon(), 'SmsProviderConfig', 'S1').get());
    });
  });

  describe('bell notifications and access requests', () => {
    it('a person reads, marks read and clears only their own notifications; nobody creates them', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Notification', 'nMine').get());
      await assertFails(ref(as('staffS1'), 'Notification', 'nAdmin').get());
      await assertSucceeds(ref(as('staffS1'), 'Notification', 'nMine').update({ read: true, read_at: 'now' }));
      await assertFails(ref(as('staffS1'), 'Notification', 'nMine').update({ title: 'changed' }));
      await assertFails(ref(as('staffS1'), 'Notification', 'nAdmin').delete());
      await assertSucceeds(ref(as('staffS1'), 'Notification', 'nMine').delete());
      for (const who of ['staffS1', 'adminS1']) {
        await assertFails(ref(as(who), 'NotificationEmail', 'neMine').get());
        await assertFails(ref(as(who), 'NotificationEmail', 'neMine').update({ state: 'sent' }));
      }
      // Already gone (cleared in another tab): deleting it again is fine, so a batch clear never fails on it.
      await assertSucceeds(ref(as('staffS1'), 'Notification', 'nMine').delete());
      await assertSucceeds(ref(as('staffS1'), 'Notification', 'neverExisted').delete());
      const mine = as('staffS1');
      const batch = mine.batch();
      batch.delete(ref(mine, 'Notification', 'nMine'));
      batch.delete(ref(mine, 'Notification', 'nAdmin')); // someone else's: the whole batch is refused
      await assertFails(batch.commit());
      await assertFails(anon().collection('Notification').doc('neverExisted').delete());
      await assertFails(ref(as('staffS1'), 'Notification', 'nNew').set({ user_id: 'staffS1', title: 'fake' }));
      await assertSucceeds(as('staffS1').collection('Notification').where('user_id', '==', 'staffS1').get());
    });
    it('push devices: a person reads only their own browsers; only the server (pushDevice callable) writes them', async () => {
      await assertSucceeds(ref(as('staffS1'), 'PushDevice', 'pdMine').get());
      await assertFails(ref(as('staffS1'), 'PushDevice', 'pdAdmin').get());
      await assertFails(ref(as('ownerA'), 'PushDevice', 'pdMine').get(), 'not even the agency owner reads someone\'s devices');
      await assertFails(anon().collection('PushDevice').doc('pdMine').get());
      await assertSucceeds(as('staffS1').collection('PushDevice').where('user_id', '==', 'staffS1').get());
      await assertFails(as('staffS1').collection('PushDevice').get(), 'no listing everyone\'s tokens');
      await assertFails(ref(as('staffS1'), 'PushDevice', 'pdMine').update({ user_id: 'adminS1' }));
      await assertFails(ref(as('staffS1'), 'PushDevice', 'pdMine').delete());
      await assertFails(ref(as('staffS1'), 'PushDevice', 'pdNew').set({ user_id: 'staffS1', token: 'tok-new' }));
      await assertFails(ref(as('staffS1'), 'PushDevice', 'pdNew').set({ user_id: 'adminS1', token: 'tok-new' }), 'no pointing someone else\'s alerts at your browser');
    });
    it('agency mobile app settings: owners save valid store links and a big enough icon; anything else is refused', async () => {
      const owner = ref(as('ownerA'), 'Agency', 'A');
      await assertSucceeds(owner.update({ mobile_app_urls: { ios: 'https://apps.apple.com/us/app/acme/id123', android: 'https://play.google.com/store/apps/details?id=com.acme' } }));
      await assertSucceeds(owner.update({ mobile_app_urls: { ios: '', android: '' }, mobile_app_icon: null }));
      await assertSucceeds(owner.update({ mobile_app_icon: { url: 'https://cdn.acme.example/icon-512.png', size: 512 } }));
      for (const urls of [
        { ios: 'http://apps.apple.com/app/x', android: '' },
        { ios: 'https://evil.example/apps.apple.com', android: '' },
        { ios: '', android: 'https://play.google.com.evil.example/x' },
        { ios: '', android: 'javascript:alert(1)' },
        { ios: '', android: '', web: 'https://x.example' },
        { ios: 42, android: '' },
        'https://apps.apple.com/app/x',
      ]) await assertFails(owner.update({ mobile_app_urls: urls }), JSON.stringify(urls));
      for (const icon of [{ url: 'https://x.example/i.png', size: 192 }, { url: 'http://x.example/i.png', size: 512 }, { url: 'https://x.example/i.png', size: '512' },
        { url: 'https://x.example/i.png', size: 512, extra: 1 }, 'https://x.example/i.png']) {
        await assertFails(owner.update({ mobile_app_icon: icon }), JSON.stringify(icon));
      }
      await assertFails(ref(as('staffS1'), 'Agency', 'A').update({ mobile_app_urls: { ios: 'https://apps.apple.com/app/x', android: '' } }), 'staff cannot');
      // Old data that would not pass today never blocks saving something else.
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Agency').doc('A').update({ mobile_app_urls: { ios: 'http://legacy.example' } }));
      await assertSucceeds(owner.update({ name: 'Renamed' }));
    });
    it('access requests: readable by their recipients, the requester and platform admins; written only by the server', async () => {
      await assertSucceeds(ref(as('adminS1'), 'AccessRequest', 'ar1').get());
      await assertSucceeds(ref(as('staffS1'), 'AccessRequest', 'ar1').get());
      await assertSucceeds(ref(as('pa'), 'AccessRequest', 'ar1').get());
      await assertFails(ref(as('ownerA'), 'AccessRequest', 'ar1').get());
      await assertFails(ref(as('viewerS1'), 'AccessRequest', 'ar1').get());
      await assertSucceeds(as('adminS1').collection('AccessRequest').where('recipients', 'array-contains', 'adminS1').where('status', '==', 'pending').get());
      await assertSucceeds(as('staffS1').collection('AccessRequest').where('requester_uid', '==', 'staffS1').get());
      await assertFails(as('viewerS1').collection('AccessRequest').where('status', '==', 'pending').get());
      await assertFails(ref(as('adminS1'), 'AccessRequest', 'ar1').update({ status: 'granted' }));
      await assertFails(ref(as('staffS1'), 'AccessRequest', 'ar2').set({ requester_uid: 'staffS1', recipients: ['staffS1'], status: 'pending' }));
      await assertFails(ref(as('pa'), 'AccessRequest', 'ar1').delete());
    });
  });

  describe('conversations read / unread', () => {
    it('staff can mark their sub-account\'s messages read and unread; viewers and outsiders cannot', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Activity', 'a1').update({ read: true, read_at: new Date().toISOString() }));
      await assertSucceeds(ref(as('staffS1'), 'Activity', 'a1').update({ read: false, manual_unread_at: Date.now() }));
      await assertFails(ref(as('viewerS1'), 'Activity', 'a1').update({ read: true }));
      await assertFails(ref(as('staffS1'), 'Activity', 'a2').update({ read: true }));
    });
  });

  describe('platform settings and personal notes', () => {
    it('SystemSettings is for the platform admin only', async () => {
      await assertSucceeds(ref(as('pa'), 'SystemSettings', 'platform_config').set({ maintenanceMode: false }));
      await assertSucceeds(ref(as('pa'), 'SystemSettings', 'platform_config').get());
      await assertFails(ref(as('ownerA'), 'SystemSettings', 'platform_config').get());
      await assertFails(ref(as('ownerA'), 'SystemSettings', 'platform_config').set({ maintenanceMode: true }));
    });
    it('SystemSettings: "who saved it" can only be the platform admin who saves', async () => {
      const cfg = (who) => ref(as(who), 'SystemSettings', 'platform_config');
      await assertSucceeds(cfg('pa').set({ maintenanceMode: false, updated_by: 'pa' }, { merge: true }));
      await assertFails(cfg('pa').set({ maintenanceMode: false, updated_by: 'someoneElse' }, { merge: true }));
      // A save that leaves the earlier stamp alone is fine (the trigger only uses a stamp written with the save).
      await assertSucceeds(cfg('pa').set({ maintenanceMessage: 'x' }, { merge: true }));
      await assertFails(cfg('ownerA').set({ updated_by: 'ownerA' }, { merge: true }));
    });
    it('quick notes belong to their author', async () => {
      await assertSucceeds(ref(as('staffS1'), 'QuickNote', 'n1').get());
      await assertFails(ref(as('viewerS1'), 'QuickNote', 'n1').get());
      await assertSucceeds(ref(as('viewerS1'), 'QuickNote', 'n2').set({ owner_uid: 'viewerS1', text: 'x' }));
      await assertFails(ref(as('viewerS1'), 'QuickNote', 'n3').set({ owner_uid: 'staffS1', text: 'x' }));
    });
  });

  describe('build wave collections', () => {
    it('maintenance mode blocks browser writes for everyone but the platform admin', async () => {
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('SystemSettings').doc('platform_config').set({ maintenanceMode: true }));
      await assertFails(ref(as('ownerA'), 'Contact', 'c1').update({ name: 'x' }));
      await assertFails(ref(as('staffS1'), 'Contact', 'new').set({ sub_account_id: 'S1', agency_id: 'A' }));
      await assertFails(ref(as('ownerA'), 'Agency', 'A').update({ name: 'x' }));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').get());
      await assertSucceeds(ref(as('pa'), 'Contact', 'c1').update({ name: 'x' }));
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('SystemSettings').doc('platform_config').set({ maintenanceMode: false }));
      await assertSucceeds(ref(as('ownerA'), 'Contact', 'c1').update({ name: 'y' }));
    });
    it('function-only collections are closed to the browser', async () => {
      for (const c of ['PaySettings', 'PayEstimate', 'PayCoupon', 'PayCreditNote', 'CalendarSecrets', 'RateLimits', 'EmailReplyRoute', 'Idea', 'IdeaVote', 'IdeaComment', 'IdeaNote', 'IdeaTag', 'SiteVisit', 'SendgridEvent', 'EmailDailyStats', 'CampaignDispatch', 'ReportRollup']) {
        await assertFails(ref(as('pa'), c, 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as('ownerA'), c, 'x').get());
      }
      // Report totals: only the reportSummary function reads them (it checks access itself), nobody writes them.
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('ReportRollup').doc('S1_20261121').set({ sub_account_id: 'S1', agency_id: 'A', grain: 'day', key: '20261121', contacts: { n: 3 } }));
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'ReportRollup', 'S1_20261121').get());
        await assertFails(ref(as(who), 'ReportRollup', 'S1_20261121').update({ 'contacts.n': 999 }));
        await assertFails(as(who).collection('ReportRollup').where('sub_account_id', '==', 'S1').get());
      }
      for (const c of ['FormSubmission', 'SitePage', 'ScheduledMessage', 'AISuggestion', 'AIAgent', 'Member', 'ReviewRequest']) {
        await assertFails(ref(as('ownerA'), c, 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
      }
    });
    it('support requests and their threads are closed to every browser, to the person who sent them too', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        await ctx.firestore().collection('SupportRequest').doc('r1').set({ created_by: 'staffS1', sub_account_id: 'S1', agency_id: 'A', subject: 'Help', status: 'open' });
        await ctx.firestore().collection('SupportMessage').doc('m1').set({ request_id: 'r1', kind: 'note', internal: true, body: 'x', created_by: 'pa', sub_account_id: 'S1', agency_id: 'A' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1', 'viewerS1']) {
        for (const [c, id] of [['SupportRequest', 'r1'], ['SupportMessage', 'm1']]) {
          await assertFails(ref(as(who), c, id).get());
          await assertFails(as(who).collection(c).where('created_by', '==', who).get());
          await assertFails(ref(as(who), c, id).update({ status: 'solved' }));
          await assertFails(ref(as(who), c, id).delete());
          await assertFails(ref(as(who), c, `new-${who}`).set({ created_by: who, sub_account_id: 'S1', agency_id: 'A' }));
        }
      }
    });
    it('forms, folders and redirects follow sub-account tenancy', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Form', 'f1').set({ sub_account_id: 'S1', agency_id: 'A', name: 'Lead form' }));
      await assertFails(ref(as('staffS1'), 'Form', 'f2').set({ sub_account_id: 'S2', agency_id: 'A' }));
      await assertFails(ref(as('viewerS1'), 'SnippetFolder', 'sf').set({ sub_account_id: 'S1', agency_id: 'A' }));
      await assertSucceeds(ref(as('staffS1'), 'UrlRedirect', 'u1').set({ sub_account_id: 'S1', agency_id: 'A', path: '/a' }));
      await assertFails(ref(as('staffS1'), 'UrlRedirect', 'u1').update({ sub_account_id: 'S2' }));
    });
    it('conversation state: viewers may record read/star, nothing else, only under the right id', async () => {
      await assertSucceeds(ref(as('viewerS1'), 'ConversationState', 'S1_c1').set({ sub_account_id: 'S1', contact_id: 'c1', read_by: { viewerS1: 1 } }));
      await assertSucceeds(ref(as('viewerS1'), 'ConversationState', 'S1_c1').update({ starred_by: ['viewerS1'] }));
      await assertFails(ref(as('viewerS1'), 'ConversationState', 'S1_c1').update({ note: 'x' }));
      await assertFails(ref(as('viewerS1'), 'ConversationState', 'S2_c1').set({ sub_account_id: 'S1', contact_id: 'c1' }));
      await assertFails(ref(as('staffS1'), 'ConversationState', 'S2_c2').set({ sub_account_id: 'S2', contact_id: 'c2' }));
    });
    it('appointment manage-link fields and the SubAccount Stripe mirror are server-owned', async () => {
      await assertFails(ref(as('staffS1'), 'Appointment', 'ap').set({ sub_account_id: 'S1', agency_id: 'A', manage_token_hash: 'h' }));
      await assertSucceeds(ref(as('staffS1'), 'Appointment', 'ap').set({ sub_account_id: 'S1', agency_id: 'A' }));
      await assertFails(ref(as('staffS1'), 'Appointment', 'ap').update({ manage_nonce: 'n' }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ stripe_connect: { id: 'acct_x' } }));
      await assertSucceeds(ref(as('ownerA'), 'SubAccount', 'S1').update({ name: 'Renamed' }));
    });
    it('Media Storage: files and nested folders follow tenancy; a file may only point at its OWN library objects', async () => {
      const file = (extra = {}) => ({ sub_account_id: 'S1', agency_id: 'A', name: 'a.png', folder: 'root', storage_path: 'accounts/S1/media/root/1_a.png', url: 'https://x', content_type: 'image/png', size: 10, ...extra });
      await assertSucceeds(ref(as('staffS1'), 'MediaFile', 'm1').set(file()));
      await assertSucceeds(ref(as('staffS1'), 'MediaFile', 'm2').set(file({ storage_path: 'accounts/S1/media/f1/1_v.mp4', poster_path: 'accounts/S1/media/_posters/1_v.jpg' })));
      await assertSucceeds(ref(as('staffS1'), 'MediaFile', 'm3').set(file({ storage_path: null })));
      // another account's object, a path outside media, a path that climbs out
      await assertFails(ref(as('staffS1'), 'MediaFile', 'x1').set(file({ storage_path: 'accounts/S3/media/root/1_secret.pdf' })));
      await assertFails(ref(as('staffS1'), 'MediaFile', 'x2').set(file({ storage_path: 'accounts/S1/conversations/c1/1_a.png' })));
      await assertFails(ref(as('staffS1'), 'MediaFile', 'x3').set(file({ storage_path: 'accounts/S1/media/../../S3/media/x' })));
      await assertFails(ref(as('staffS1'), 'MediaFile', 'x4').set(file({ poster_path: 'exports/S1/media-zips/1.zip' })));
      await assertFails(ref(as('staffS1'), 'MediaFile', 'm1').update({ storage_path: 'accounts/S3/media/root/1_secret.pdf' }));
      await assertSucceeds(ref(as('staffS1'), 'MediaFile', 'm1').update({ name: 'renamed.png', folder: 'f1', tags: ['hero'], updated_at: 'now' }));
      await assertFails(ref(as('viewerS1'), 'MediaFile', 'm4').set(file()));
      await assertFails(ref(as('staffS1'), 'MediaFile', 'm5').set(file({ sub_account_id: 'S3', agency_id: 'B', storage_path: 'accounts/S3/media/root/1_a.png' })));
      // folders: nested (parent), moved, renamed by the team; not by viewers or other agencies
      await assertSucceeds(ref(as('staffS1'), 'MediaFolder', 'f1').set({ sub_account_id: 'S1', agency_id: 'A', name: 'Brand', parent: 'root' }));
      await assertSucceeds(ref(as('staffS1'), 'MediaFolder', 'f2').set({ sub_account_id: 'S1', agency_id: 'A', name: 'Logos', parent: 'f1' }));
      await assertSucceeds(ref(as('staffS1'), 'MediaFolder', 'f2').update({ parent: 'root', name: 'Logos 2026' }));
      await assertFails(ref(as('viewerS1'), 'MediaFolder', 'f3').set({ sub_account_id: 'S1', agency_id: 'A', name: 'x', parent: 'root' }));
      await assertFails(ref(as('ownerB'), 'MediaFolder', 'f1').get());
    });
    it('Media Storage connections (Google Drive / Canva tokens) are server-only', async () => {
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('MediaConnection').doc('staffS1_S1_drive').set({ uid: 'staffS1', sub_account_id: 'S1', agency_id: 'A', refresh_token_enc: 'enc' }));
      for (const who of ['pa', 'ownerA', 'staffS1']) {
        await assertFails(ref(as(who), 'MediaConnection', 'staffS1_S1_drive').get());
        await assertFails(ref(as(who), 'MediaConnection', 'staffS1_S1_drive').update({ status: 'connected' }));
        await assertFails(ref(as(who), 'MediaConnection', 'new').set({ uid: who, sub_account_id: 'S1', agency_id: 'A' }));
      }
    });
    it('legacy Opportunity / Payment: no new docs from the browser', async () => {
      await assertFails(ref(as('ownerA'), 'Opportunity', 'o1').set({ sub_account_id: 'S1', agency_id: 'A' }));
      await assertFails(ref(as('ownerA'), 'Payment', 'p1').set({ sub_account_id: 'S1', agency_id: 'A' }));
    });
  });

  describe('brand settings (one document per sub-account)', () => {
    it('staff can create and edit their own sub-account\'s document', async () => {
      await assertSucceeds(ref(as('staffS1'), 'BrandSettings', 'S1').set({ sub_account_id: 'S1', agency_id: 'A', brandVoice: 'mine' }));
      await assertSucceeds(ref(as('staffS1'), 'BrandSettings', 'S1').set({ sub_account_id: 'S1', agency_id: 'A', brandVoice: 'changed' }));
    });
    it('nobody can overwrite another sub-account\'s document by claiming their own sub_account_id', async () => {
      await assertFails(ref(as('staffS1'), 'BrandSettings', 'S2').set({ sub_account_id: 'S1', agency_id: 'A', brandVoice: 'injected' }));
      await assertFails(ref(as('staffS1'), 'BrandSettings', 'S2').update({ sub_account_id: 'S1', brandVoice: 'injected' }));
    });
    it('nobody can pre-create another tenant\'s document under its id', () => assertFails(ref(as('staffS1'), 'BrandSettings', 'S4').set({ sub_account_id: 'S1', agency_id: 'A' })));
    it('a viewer cannot write it', () => assertFails(ref(as('viewerS1'), 'BrandSettings', 'S1').set({ sub_account_id: 'S1', agency_id: 'A' })));
  });

  describe('billing lock (TenantLock markers written by billing/lockMarkers.js)', () => {
    // What the functions write when agency A is locked / unlocked, and when sub-account S1 is paused.
    const lockAgency = (v) => env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      for (const id of ['S1', 'S1__all', 'S2', 'S2__all', 'S9', 'S9__all', 'agency_A']) {
        if (v) await db.collection('TenantLock').doc(id).set({ reason: 'agency' }); else await db.collection('TenantLock').doc(id).delete();
      }
    });
    const pauseS1 = () => env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('TenantLock').doc('S1').set({ reason: 'paused' }));
    it('a locked agency: nobody in it can read or write CRM data, the platform admin still can', async () => {
      await lockAgency(true);
      await assertFails(ref(as('ownerA'), 'Contact', 'c1').get());
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').get());
      await assertFails(ref(as('adminS1'), 'Contact', 'c1').update({ name: 'x' }));
      await assertFails(ref(as('staffS1'), 'Contact', 'new1').set({ name: 'n', sub_account_id: 'S1', agency_id: 'A' }));
      await assertSucceeds(ref(as('pa'), 'Contact', 'c1').get());
      // other agencies are unaffected
      await assertSucceeds(ref(as('ownerB'), 'Contact', 'c3').get());
    });
    it('unlocking restores access', async () => {
      await lockAgency(true);
      await lockAgency(false);
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').get());
    });
    it('a paused sub-account locks out its users but not the agency owner', async () => {
      await pauseS1();
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').get());
      await assertFails(ref(as('adminS1'), 'Contact', 'c1').update({ name: 'x' }));
      await assertSucceeds(ref(as('ownerA'), 'Contact', 'c1').get());
      await assertSucceeds(ref(as('staffS1'), 'Users', 'staffS1').get()); // own profile still readable
    });
    it('nobody can clear the lock from the browser', async () => {
      await lockAgency(true);
      await assertFails(ref(as('ownerA'), 'TenantLock', 'S1').delete());
      await assertFails(ref(as('ownerA'), 'TenantLock', 'S1__all').get());
      await assertFails(ref(as('ownerA'), 'Agency', 'A').update({ billing_locked: false }));
      await assertFails(ref(as('ownerA'), 'SubAccount', 'S1').update({ billing_locked: false }));
    });
  });

  describe('billing records written only by the billing functions', () => {
    // Platform-admin adjustments (B6), SaaS sign-up idempotency records (B16), founding-member claims (P7-6).
    const seedBilling = () => env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.collection('BillingAdjustment').doc('adj_1').set({ account_key: 'agency_A', agency_id: 'A', kind: 'wallet', amount_minor: 5000, reason: 'goodwill', admin_uid: 'pa' });
      await db.collection('SaasSignup').doc('ss_1').set({ agency_id: 'A', sub_account_id: 'S9', status: 'pending' });
      await db.collection('FoundingClaim').doc('A').set({ agency_id: 'A', seat: 1 });
    });
    it('nobody reads or writes them from the browser, not even the platform admin or the owning agency', async () => {
      await seedBilling();
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'BillingAdjustment', 'adj_1').get());
        await assertFails(ref(as(who), 'BillingAdjustment', 'adj_2').set({ account_key: 'agency_A', kind: 'credit', amount_minor: 100000, reason: 'self-granted' }));
        await assertFails(ref(as(who), 'BillingAdjustment', 'adj_1').update({ amount_minor: 1 }));
        await assertFails(ref(as(who), 'BillingAdjustment', 'adj_1').delete());
        await assertFails(ref(as(who), 'SaasSignup', 'ss_1').get());
        await assertFails(ref(as(who), 'SaasSignup', 'ss_1').update({ status: 'completed' }));
        await assertFails(ref(as(who), 'FoundingClaim', 'A').get());
        await assertFails(ref(as(who), 'FoundingClaim', 'A').delete());
        await assertFails(ref(as(who), 'FoundingClaim', 'B').set({ agency_id: 'B' }));
      }
      await assertFails(ref(anon(), 'BillingAdjustment', 'adj_1').get());
    });
    // GST invoicing: credit notes and the gap-free number counters are tax records only the functions write.
    it('GST credit notes and number counters are closed to the browser, including the owning agency and sub-account', async () => {
      await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await db.collection('BillingCreditNote').doc('cn_1').set({ account_key: 'agency_A', agency_id: 'A', number: 'CN/26-27/0001', total_minor: 11800 });
        await db.collection('TaxDocCounter').doc('platform_invoice_2026').set({ next: 7 });
        await db.collection('PayCreditNote').doc('pcn_1').set({ account_id: 'S1', sub_account_id: 'S1', agency_id: 'A', number: 'CN/26-27/0001', total_cents: 500 });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'BillingCreditNote', 'cn_1').get());
        await assertFails(ref(as(who), 'BillingCreditNote', 'cn_1').update({ total_minor: 1 }));
        await assertFails(ref(as(who), 'BillingCreditNote', 'cn_2').set({ account_key: 'agency_A', total_minor: 100000 }));
        await assertFails(ref(as(who), 'BillingCreditNote', 'cn_1').delete());
        await assertFails(ref(as(who), 'TaxDocCounter', 'platform_invoice_2026').get());
        await assertFails(ref(as(who), 'TaxDocCounter', 'platform_invoice_2026').update({ next: 1 }));
        await assertFails(ref(as(who), 'TaxDocCounter', 'agency_A_invoice_2026').set({ next: 1 }));
        await assertFails(ref(as(who), 'PayCreditNote', 'pcn_1').get());
        await assertFails(ref(as(who), 'PayCreditNote', 'pcn_1').update({ total_cents: 1 }));
        await assertFails(ref(as(who), 'PayCreditNote', 'pcn_1').delete());
      }
      await assertFails(ref(anon(), 'PayCreditNote', 'pcn_1').get());
      await assertFails(ref(anon(), 'TaxDocCounter', 'platform_invoice_2026').get());
    });
  });

  describe('granular staff permissions enforced by the rules', () => {
    const draft = { sub_account_id: 'S1', agency_id: 'A', status: 'draft', name: 'W' };
    const seedDraft = () => env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Automation').doc('w1').set(draft));
    it('staff without "Publish" can still save a draft workflow', () => assertSucceeds(ref(as('staffNoPublish'), 'Automation', 'w0').set(draft)));
    it('staff without "Publish" cannot turn a workflow on', async () => {
      await seedDraft();
      await assertFails(ref(as('staffNoPublish'), 'Automation', 'w1').update({ status: 'active' }));
    });
    it('staff without "Publish" cannot create an active workflow', () => assertFails(ref(as('staffNoPublish'), 'Automation', 'w2').set({ ...draft, status: 'active' })));
    it('staff with default permissions can publish', () => assertSucceeds(ref(as('staffS1'), 'Automation', 'w3').set({ ...draft, status: 'active' })));
    it('a sub-account admin can publish', async () => {
      await seedDraft();
      await assertSucceeds(ref(as('adminS1'), 'Automation', 'w1').update({ status: 'active' }));
    });
    it('a CSV-imported contact needs "Import contacts from CSV"', () => assertFails(ref(as('staffNoPublish'), 'Contact', 'imp1').set({ name: 'i', sub_account_id: 'S1', agency_id: 'A', created_source: 'import' })));
    it('the same person can still add a contact by hand', () => assertSucceeds(ref(as('staffNoPublish'), 'Contact', 'man1').set({ name: 'm', sub_account_id: 'S1', agency_id: 'A' })));
    it('staff with default permissions can import', () => assertSucceeds(ref(as('staffS1'), 'Contact', 'imp2').set({ name: 'i', sub_account_id: 'S1', agency_id: 'A', created_source: 'import' })));
  });

  describe('Team page and My Staff toggles (legacy keys, module switch, Account Tools boxes)', () => {
    const appt = { sub_account_id: 'S1', agency_id: 'A', title: 'A' };
    it('Team page "Book Appointments" off blocks booking; on by default', async () => {
      await assertFails(ref(as('teamNoBook'), 'Appointment', 'ap1').set(appt));
      await assertSucceeds(ref(as('staffS1'), 'Appointment', 'ap2').set(appt));
    });
    it('Team page "Edit & Send Campaigns" off blocks creating campaign assets too', async () => {
      await assertFails(ref(as('teamNoMarketing'), 'CountdownTimer', 't1').set({ sub_account_id: 'S1', agency_id: 'A' }));
      await assertSucceeds(ref(as('staffS1'), 'CountdownTimer', 't2').set({ sub_account_id: 'S1', agency_id: 'A' }));
    });
    it('Team page "Create & Update Deals" off blocks creating deals', () =>
      assertFails(ref(as('teamOppEdit'), 'Opportunity', 'o1').set({ name: 'n', sub_account_id: 'S1', agency_id: 'A', created_by: 'teamOppEdit' })));
    it('a granular-only "Delete contacts" box lets staff delete; never stored still does not', async () => {
      await assertSucceeds(ref(as('granularDel'), 'Contact', 'c1').delete());
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').delete());
    });
    it('a module switched off blocks writes even when stale generic keys say yes', () =>
      assertFails(ref(as('contactsOff'), 'Contact', 'c1').update({ name: 'x' })));
    it('a suspended sub-account entry never passes', () => assertFails(ref(as('suspendedS1'), 'Contact', 'c1').delete()));
    it('Account Tools "custom fields": explicit grant opens custom field definitions; unticked closes values', async () => {
      const cf = { sub_account_id: 'S1', agency_id: 'A', name: 'F' };
      await env.withSecurityRulesDisabled(async (ctx) => {
        for (const id of ['f1', 'f2', 'f3', 'f4']) await ctx.firestore().collection('CustomField').doc(id).set(cf);
        for (const id of ['v1', 'v2']) await ctx.firestore().collection('CustomValue').doc(id).set(cf);
      });
      await assertSucceeds(ref(as('toolsCustom'), 'CustomField', 'f1').update({ folder: 'Info' }));
      await assertFails(ref(as('toolsNoCustom'), 'CustomField', 'f2').update({ folder: 'Info' }));
      await assertFails(ref(as('staffS1'), 'CustomField', 'f3').update({ folder: 'Info' }));
      await assertSucceeds(ref(as('adminS1'), 'CustomField', 'f4').update({ folder: 'Info' }));
      await assertFails(ref(as('toolsNoCustom'), 'CustomValue', 'v1').update({ value: 'x' }));
      await assertSucceeds(ref(as('staffS1'), 'CustomValue', 'v2').update({ value: 'x' }));
    });
    it('no duplicates: custom fields, values and field folders are created and renamed only by Cloud Functions', async () => {
      const base = { sub_account_id: 'S1', agency_id: 'A' };
      await env.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await db.collection('CustomField').doc('f1').set({ ...base, field_name: 'Budget', object_type: 'Contact', unique_key: '{{contact.budget}}', field_type: 'text', folder: '' });
        await db.collection('CustomValue').doc('v1').set({ ...base, name: 'Hours', value: '9-5' });
        await db.collection('Folder').doc('d1').set({ ...base, name: 'Money', object_type: 'Contact' });
        await db.collection('Folder').doc('w1').set({ ...base, name: 'Flows', folder_type: 'workflow' });
      });
      for (const who of ['pa', 'ownerA', 'adminS1', 'toolsCustom', 'staffS1']) {
        await assertFails(ref(as(who), 'CustomField', 'new').set({ ...base, field_name: 'Budget', object_type: 'Contact' }));
        await assertFails(ref(as(who), 'CustomValue', 'new').set({ ...base, name: 'Hours', value: '' }));
        await assertFails(ref(as(who), 'Folder', 'new').set({ ...base, name: 'Money', object_type: 'Contact' }));
        await assertFails(ref(as(who), 'CustomSchemaLock', 'S1').get());
        await assertFails(ref(as(who), 'CustomSchemaLock', 'S1').set({ sub_account_id: 'S1', seq: 1 }));
      }
      // a rename, a new key, another object, hiding it from the check or moving it: never from a browser
      for (const patch of [{ field_name: 'Other' }, { name: 'Other' }, { label: 'x' }, { object_type: 'Business' }, { unique_key: '{{contact.x}}' }, { field_key: 'x' }, { key: 'x' }, { deleted_at: 'now' }, { sub_account_id: 'S2' }]) {
        await assertFails(ref(as('adminS1'), 'CustomField', 'f1').update(patch));
        await assertFails(ref(as('pa'), 'CustomField', 'f1').update(patch));
      }
      for (const patch of [{ name: 'Other' }, { unique_key: '{{custom_values.x}}' }, { key: 'x' }, { deleted_at: 'now' }]) {
        await assertFails(ref(as('adminS1'), 'CustomValue', 'v1').update(patch));
      }
      for (const patch of [{ name: 'Other' }, { object_type: 'Business' }, { folder_type: 'workflow' }]) {
        await assertFails(ref(as('adminS1'), 'Folder', 'd1').update(patch));
      }
      await assertFails(ref(as('adminS1'), 'Folder', 'w1').update({ folder_type: null }));
      // every other property, and deleting, as before (the same name written again is not a rename)
      await assertSucceeds(ref(as('adminS1'), 'CustomField', 'f1').update({ field_name: 'Budget', field_type: 'number', folder: 'Money', options: ['a'] }));
      await assertSucceeds(ref(as('adminS1'), 'CustomValue', 'v1').update({ value: '10-6', folder: 'Info' }));
      await assertSucceeds(ref(as('adminS1'), 'Folder', 'd1').update({ color: 'red' }));
      await assertSucceeds(ref(as('adminS1'), 'CustomField', 'f1').delete());
      await assertSucceeds(ref(as('ownerA'), 'CustomValue', 'v1').delete());
      await assertSucceeds(ref(as('adminS1'), 'Folder', 'd1').delete());
      // workflow folders are still written by the app
      await assertSucceeds(ref(as('adminS1'), 'Folder', 'w2').set({ ...base, name: 'Flows', folder_type: 'workflow', parent_id: null }));
      await assertSucceeds(ref(as('adminS1'), 'Folder', 'w1').update({ name: 'Flows 2', parent_id: 'w2' }));
      await assertSucceeds(ref(as('staffS1'), 'Folder', 'w1').update({ name: 'Flows 3' }));
    });
    it('Account Tools "URL redirects" unticked blocks redirects', async () => {
      await assertFails(ref(as('toolsCustom'), 'UrlRedirect', 'r1').set({ sub_account_id: 'S1', agency_id: 'A', path: '/a' }));
      await assertSucceeds(ref(as('toolsNoCustom'), 'UrlRedirect', 'r2').set({ sub_account_id: 'S1', agency_id: 'A', path: '/a' }));
    });
  });

  describe('the role inside the sub-account decides, not the global role', () => {
    const newDeal = (uid, extra = {}) => ({ title: 'N', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 1, created_by: uid, ...extra });
    it('a Viewer of this sub-account who is staff elsewhere cannot create or edit deals or contacts', async () => {
      await assertSucceeds(ref(as('scopedViewer'), 'Deal', 'dOther').get());
      await assertFails(ref(as('scopedViewer'), 'Deal', 'n1').set(newDeal('scopedViewer')));
      await assertFails(ref(as('scopedViewer'), 'Deal', 'dOther').update({ title: 'x' }));
      await assertFails(ref(as('scopedViewer'), 'Contact', 'n1').set({ name: 'n', sub_account_id: 'S1', agency_id: 'A' }));
      await assertFails(ref(as('scopedViewer'), 'Contact', 'c1').update({ name: 'x' }));
    });
    it('an Admin of this sub-account who is staff globally keeps full control there', async () => {
      await assertSucceeds(ref(as('scopedAdmin'), 'Deal', 'n2').set(newDeal('scopedAdmin')));
      await assertSucceeds(ref(as('scopedAdmin'), 'Deal', 'dOther').update({ title: 'x' }));
      await assertSucceeds(ref(as('scopedAdmin'), 'Deal', 'dOther').delete());
      await assertSucceeds(ref(as('scopedAdmin'), 'Contact', 'c1').update({ name: 'x' }));
      await assertSucceeds(ref(as('scopedAdmin'), 'Contact', 'c1').delete());
    });
  });

  describe('opportunities: "only assigned data"', () => {
    const mine = (uid, extra = {}) => ({ title: 'N', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 1, created_by: uid, owner_id: uid, ...extra });
    it('a restricted person reads only the deals they own or follow', async () => {
      await assertSucceeds(ref(as('restricted'), 'Deal', 'dMine').get());
      await assertSucceeds(ref(as('restricted'), 'Deal', 'dFollowed').get());
      await assertFails(ref(as('restricted'), 'Deal', 'dOther').get());
    });
    it('their board queries (owner / follower) work; an unfiltered query is refused', async () => {
      const db = as('restricted');
      await assertSucceeds(db.collection('Deal').where('sub_account_id', '==', 'S1').where('owner_id', '==', 'restricted').get());
      await assertSucceeds(db.collection('Deal').where('sub_account_id', '==', 'S1').where('follower_ids', 'array-contains', 'restricted').get());
      await assertFails(db.collection('Deal').where('sub_account_id', '==', 'S1').get());
    });
    it('they edit only their deals, and must own the deals they create', async () => {
      await assertSucceeds(ref(as('restricted'), 'Deal', 'dMine').update({ title: 'x' }));
      await assertSucceeds(ref(as('restricted'), 'Deal', 'dFollowed').update({ title: 'x' }));
      await assertFails(ref(as('restricted'), 'Deal', 'dOther').update({ title: 'x' }));
      await assertSucceeds(ref(as('restricted'), 'Deal', 'r1').set(mine('restricted')));
      await assertFails(ref(as('restricted'), 'Deal', 'r2').set(mine('restricted', { owner_id: 'staffS1' })));
    });
    it('admins with the switch on, and everyone without it, see every deal', async () => {
      await assertSucceeds(ref(as('restrictedAdmin'), 'Deal', 'dOther').get());
      await assertSucceeds(as('restrictedAdmin').collection('Deal').where('sub_account_id', '==', 'S1').get());
      await assertSucceeds(as('staffS1').collection('Deal').where('sub_account_id', '==', 'S1').get());
      await assertSucceeds(ref(as('ownerA'), 'Deal', 'dOther').get());
    });
    it('the restricted person cannot switch the restriction off', () => assertFails(ref(as('restricted'), 'Users', 'restricted').update({ restrict_assigned_data: false })));
  });

  describe('opportunities: field checks', () => {
    const base = (extra = {}) => ({ title: 'N', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 10, created_by: 'staffS1', ...extra });
    it('a well-formed deal can be created, including the CSV import markers', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Deal', 'f1').set(base()));
      await assertSucceeds(ref(as('staffS1'), 'Deal', 'f2').set(base({ skip_automation: true, import_batch_id: 'imp_1' })));
    });
    it('status, value and the import markers must have the right type', async () => {
      await assertFails(ref(as('staffS1'), 'Deal', 'f3').set(base({ status: 'Open' })));
      await assertFails(ref(as('staffS1'), 'Deal', 'f4').set(base({ status: 'pending' })));
      await assertFails(ref(as('staffS1'), 'Deal', 'f5').set(base({ value: '10' })));
      await assertFails(ref(as('staffS1'), 'Deal', 'f6').set(base({ skip_automation: 'yes' })));
      await assertFails(ref(as('staffS1'), 'Deal', 'f7').set(base({ import_batch_id: 7 })));
      await assertFails(ref(as('staffS1'), 'Deal', 'dOther').update({ status: 'bogus' }));
      await assertFails(ref(as('staffS1'), 'Deal', 'dOther').update({ value: 'lots' }));
      await assertSucceeds(ref(as('staffS1'), 'Deal', 'dOther').update({ status: 'won', value: 500 }));
    });
    it('older deals keep working: unchanged fields are not re-checked', () => assertSucceeds(ref(as('staffS1'), 'Deal', 'dOld').update({ title: 'Renamed' })));
    it('created_by is the caller and never changes', async () => {
      await assertFails(ref(as('staffS1'), 'Deal', 'f8').set(base({ created_by: 'adminS1' })));
      await assertFails(ref(as('staffS1'), 'Deal', 'f9').set({ ...base(), created_by: null }));
      await assertFails(ref(as('adminS1'), 'Deal', 'dOther').update({ created_by: 'adminS1' }));
    });
    it('workflow and migration markers cannot be set or changed from the browser', async () => {
      for (const [k, v] of [['migrated_from', 'Opportunity'], ['created_by_automation_id', 'wf1'], ['automation_meta', { last_run_id: 'r' }]]) {
        await assertFails(ref(as('adminS1'), 'Deal', `m_${k}`).set(base({ created_by: 'adminS1', [k]: v })));
        await assertFails(ref(as('adminS1'), 'Deal', 'dOther').update({ [k]: v }));
      }
      await assertFails(ref(as('staffS1'), 'Deal', 'dOther').update({ skip_automation: true }));
    });
    it('migrate-on-edit: a legacy Opportunity becomes a Deal with the same id, keeping its creator', async () => {
      const legacy = { title: 'Legacy', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 0, created_by: 'someoneElse', migrated_from: 'Opportunity' };
      await assertSucceeds(ref(as('staffS1'), 'Deal', 'legacy1').set(legacy));
      await assertFails(ref(as('staffS1'), 'Deal', 'notLegacy').set(legacy));
      await assertFails(ref(as('staffS1'), 'Deal', 'legacyS2').set(legacy)); // the twin lives in another sub-account
    });
    it('removing a legacy Opportunity needs the delete permission', async () => {
      await assertFails(ref(as('staffS1'), 'Opportunity', 'legacy1').delete());
      await assertSucceeds(ref(as('adminS1'), 'Opportunity', 'legacy1').delete());
    });
  });

  describe('saved opportunity views', () => {
    const view = (owner, extra = {}) => ({ sub_account_id: 'S1', agency_id: 'A', owner_uid: owner, name: 'V', shared: false, filters: {}, ...extra });
    it('anyone in the sub-account (viewers too) can save views for themselves only', async () => {
      await assertSucceeds(ref(as('staffS1'), 'OpportunityView', 'v1').set(view('staffS1')));
      await assertSucceeds(ref(as('viewerS1'), 'OpportunityView', 'v2').set(view('viewerS1', { shared: true })));
      await assertFails(ref(as('staffS1'), 'OpportunityView', 'v3').set(view('adminS1')));
      await assertFails(ref(as('ownerB'), 'OpportunityView', 'v4').set(view('ownerB')));
    });
    it('a personal view is private; a shared one is visible to the team', async () => {
      await assertSucceeds(ref(as('staffS1'), 'OpportunityView', 'vPrivate').get());
      await assertFails(ref(as('viewerS1'), 'OpportunityView', 'vPrivate').get());
      await assertFails(ref(as('adminS1'), 'OpportunityView', 'vPrivate').get());
      await assertSucceeds(ref(as('viewerS1'), 'OpportunityView', 'vShared').get());
      await assertFails(ref(as('ownerB'), 'OpportunityView', 'vShared').get());
    });
    it('the owner, or a sub-account admin for shared views, can change or remove a view', async () => {
      await assertSucceeds(ref(as('staffS1'), 'OpportunityView', 'vPrivate').update({ name: 'Renamed' }));
      await assertSucceeds(ref(as('adminS1'), 'OpportunityView', 'vShared').update({ name: 'Team (edited)' }));
      await assertFails(ref(as('adminS1'), 'OpportunityView', 'vPrivate').update({ name: 'x' }));
      await assertFails(ref(as('staffS1'), 'OpportunityView', 'vAdmin').update({ name: 'x' }));
      await assertFails(ref(as('staffS1'), 'OpportunityView', 'vAdmin').delete());
      await assertFails(ref(as('adminS1'), 'OpportunityView', 'vShared').update({ owner_uid: 'adminS1' }));
      await assertSucceeds(ref(as('adminS1'), 'OpportunityView', 'vShared').delete());
      await assertSucceeds(ref(as('staffS1'), 'OpportunityView', 'vPrivate').delete());
    });
  });

  describe('memberships: offer email fields are server-owned', () => {
    const offer = { sub_account_id: 'S1', agency_id: 'A', name: 'Starter', course_ids: [], price_type: 'free', status: 'active' };
    const seedOffer = () => env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Offer').doc('of1').set({ ...offer, welcome_subject: 'Hi', welcome_body: 'Welcome', welcome_email_enabled: true }));
    it('staff create and edit offers, but never the welcome email or test-payment fields', async () => {
      await assertSucceeds(ref(as('staffS1'), 'Offer', 'ofNew').set(offer));
      for (const extra of [{ welcome_body: 'x' }, { welcome_subject: 'x' }, { welcome_email_enabled: false }, { grant_on_test_payments: true }]) {
        await assertFails(ref(as('staffS1'), 'Offer', 'ofBad').set({ ...offer, ...extra }));
        await assertFails(ref(as('ownerA'), 'Offer', 'ofBad').set({ ...offer, ...extra }));
      }
      await seedOffer();
      await assertSucceeds(ref(as('staffS1'), 'Offer', 'of1').update({ name: 'Renamed', course_ids: ['c1'], status: 'inactive' }));
      await assertFails(ref(as('staffS1'), 'Offer', 'of1').update({ welcome_body: 'Steal {{membership.login_link}}' }));
      await assertFails(ref(as('ownerA'), 'Offer', 'of1').update({ welcome_subject: 'x' }));
      await assertFails(ref(as('adminS1'), 'Offer', 'of1').update({ welcome_email_enabled: false }));
      await assertFails(ref(as('staffS1'), 'Offer', 'of1').update({ grant_on_test_payments: true }));
      await assertFails(ref(as('viewerS1'), 'Offer', 'of1').update({ name: 'x' }));
      await assertFails(ref(as('ownerB'), 'Offer', 'of1').update({ name: 'x' }));
    });
    it('members, grants and progress stay function-only', async () => {
      for (const c of ['Member', 'MemberAccess', 'LessonProgress']) {
        await assertFails(ref(as('ownerA'), c, 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
      }
    });
  });

  describe('sub-account settings: staff change only the fields of the screens open to them', () => {
    const tracking = { external_tracking: { head: '<script>steal()</script>' } };
    it('staff edit the business profile, tags, lost reasons and calendar status', async () => {
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').update({ name: 'N', address: '1 Main St', timezone: 'UTC', updated_at: 'now' }));
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').update({ tags: ['vip'], tags_meta: [{ name: 'vip' }], tag_categories: [] }));
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').update({ lost_reasons: ['Price'], 'opportunity_settings.allow_duplicate_opportunities': true }));
      await assertSucceeds(ref(as('staffS1'), 'SubAccount', 'S1').update({ google_calendar_connected: true, google_calendar_email: 'me@x.com' }));
    });
    it('staff never write the admin-only settings, alone or slipped in with allowed fields', async () => {
      for (const patch of [tracking, { compliance: { a2p: {} } }, { scoring_rules: [] }, { integrations: { zapier: true } },
        { 'settings.auto_missed_call_text_back': true }, { name: 'ok', ...tracking }]) {
        await assertFails(ref(as('staffS1'), 'SubAccount', 'S1').update(patch));
      }
      // The owner of another agency invited into S1 as staff is staff here.
      await assertFails(ref(as('ownerBinS1'), 'SubAccount', 'S1').update(tracking));
      await assertSucceeds(ref(as('ownerBinS1'), 'SubAccount', 'S1').update({ name: 'From B' }));
      await assertFails(ref(as('viewerS1'), 'SubAccount', 'S1').update({ tags: ['x'] }));
    });
    it('admins of the sub-account, its owner, its agency\'s owner and the platform admin still write them', async () => {
      for (const who of ['adminS1', 'scopedAdmin', 'legacySubAdmin', 'ownerA', 'pa']) {
        await assertSucceeds(ref(as(who), 'SubAccount', 'S1').update({ ...tracking, scoring_rules: [{ who }], 'settings.timezone': 'UTC' }));
      }
      await assertSucceeds(ref(as('bossS2'), 'SubAccount', 'S2').update({ compliance: { a2p: { brand: 'x' } } }));
      await assertFails(ref(as('ownerB'), 'SubAccount', 'S1').update(tracking));
    });
    it('the main email (= owner) and phone change only through the code-checked callable, for everyone but the platform', async () => {
      for (const who of ['staffS1', 'adminS1', 'scopedAdmin', 'legacySubAdmin', 'ownerA']) {
        for (const patch of [{ email: 'taken@over.com' }, { phone: '+15550000000' }, { owner_email: 'taken@over.com' }, { name: 'ok', email: 'sneaky@x.com' }]) {
          await assertFails(ref(as(who), 'SubAccount', 'S1').update(patch));
        }
      }
      // The rest of Business Profile still saves.
      await assertSucceeds(ref(as('adminS1'), 'SubAccount', 'S1').update({ name: 'Still fine', website: 'https://x.com' }));
      await assertSucceeds(ref(as('pa'), 'SubAccount', 'S1').update({ phone: '+15550000001' }));
    });
    it('the sub-account\'s owner disabled there (My Staff > Disable) can no longer change it', async () => {
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Users').doc('bossS2')
        .update({ assigned_subaccounts: [], 'subaccount_access.S2.status': 'suspended' }));
      await assertFails(ref(as('bossS2'), 'SubAccount', 'S2').update(tracking));
      await assertFails(ref(as('bossS2'), 'SubAccount', 'S2').update({ name: 'Still mine?' }));
    });
  });

  describe('agency owners: admins of their OWN agency only; admins pass before per-sub-account limits', () => {
    const draft = { sub_account_id: 'S1', agency_id: 'A', status: 'draft', name: 'W' };
    it('call recordings: the owner of another agency invited as staff needs the grant like any staff member', async () => {
      await assertFails(ref(as('ownerBinS1'), 'CallRecording', 'rec1').get());
      await assertSucceeds(ref(as('ownerA'), 'CallRecording', 'rec1').get());
      await assertSucceeds(ref(as('staleOwnerA'), 'CallRecording', 'rec1').get());
    });
    it('a stale per-sub-account "Publish" / "Import" switch does not hold back the agency\'s owner or the sub-account owner', async () => {
      await assertSucceeds(ref(as('staleOwnerA'), 'Automation', 'wOwner').set({ ...draft, status: 'active' }));
      await assertSucceeds(ref(as('staleOwnerA'), 'Contact', 'impOwner').set({ name: 'i', sub_account_id: 'S1', agency_id: 'A', created_source: 'import' }));
      await assertSucceeds(ref(as('bossS2'), 'Automation', 'wBoss').set({ ...draft, sub_account_id: 'S2', status: 'active' }));
      // ...while staff with the same entry stay limited.
      await assertFails(ref(as('staffNoPublish'), 'Automation', 'wStaff').set({ ...draft, status: 'active' }));
    });
    it('"only assigned data" never limits an admin of the sub-account; it does limit another agency\'s owner', async () => {
      await assertSucceeds(ref(as('staleOwnerA'), 'Deal', 'dOther').get());
      await assertSucceeds(as('staleOwnerA').collection('Deal').where('sub_account_id', '==', 'S1').get());
      await assertFails(ref(as('ownerBrestricted'), 'Deal', 'dOther').get());
      await env.withSecurityRulesDisabled((ctx) => ctx.firestore().collection('Deal').doc('dBoss').set({ title: 'B', sub_account_id: 'S2', agency_id: 'A', status: 'open', value: 1, owner_id: 'someoneElse', follower_ids: [] }));
      await assertSucceeds(ref(as('bossS2'), 'Deal', 'dBoss').get());
    });
    it('older role spellings get the same access as on the server', async () => {
      await assertSucceeds(ref(as('legacyPA'), 'Contact', 'c3').get());
      await assertSucceeds(ref(as('legacyOwner'), 'Contact', 'c2').get());
      await assertFails(ref(as('legacyOwner'), 'Contact', 'c3').get());
      await assertSucceeds(ref(as('legacyOwner'), 'Contact', 'c2').delete());
      await assertSucceeds(ref(as('legacySubAdmin'), 'Contact', 'c1').update({ name: 'x' }));
      await assertSucceeds(ref(as('legacySubAdmin'), 'Contact', 'c1').delete());
    });
  });

  // Settings > Audit Logs (functions/src/audit, functions/src/wave/audit.js).
  describe('audit logs: server-written, read by admins only; browser stamps cannot name someone else', () => {
    const entryS1 = { agency_id: 'A', sub_account_id: 'S1', module: 'contacts', action: 'contact.tag_added', actor_key: 'user:staffS1', created_at: '2026-11-21T15:18:00.000Z' };
    const seedAudit = () => env.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await db.collection('AuditLog').doc('aS1').set(entryS1);
      await db.collection('AuditLog').doc('aAgency').set({ agency_id: 'A', sub_account_id: null, module: 'security', action: 'auth.signed_in', created_at: '2026-11-21T15:18:00.000Z' });
      await db.collection('AuditLog').doc('aS3').set({ ...entryS1, agency_id: 'B', sub_account_id: 'S3' });
      await db.collection('AuditExport').doc('x1').set({ scope_key: 'sub_account_id:S1', status: 'ready' });
      // a contact last changed by a bulk action (server stamp)
      await db.collection('Contact').doc('cStamped').set({ name: 'Stamped', sub_account_id: 'S1', agency_id: 'A', updated_by: 'adminS1', updated_by_source: 'bulk_action', updated_by_at: '2026-11-20T00:00:00.000Z', updated_by_ref: 'b1', updated_by_name: 'Admin' });
    });
    const stamp = (uid, extra = {}) => ({ updated_by: uid, updated_by_source: 'web', updated_by_at: '2026-11-22T00:00:00.000Z', updated_by_ref: null, updated_by_name: null, ...extra });

    it('nobody writes audit entries or exports from the browser, platform admins included', async () => {
      await seedAudit();
      for (const who of ['pa', 'ownerA', 'adminS1', 'staffS1']) {
        await assertFails(ref(as(who), 'AuditLog', 'new').set(entryS1));
        await assertFails(ref(as(who), 'AuditLog', 'aS1').update({ action: 'contact.created' }));
        await assertFails(ref(as(who), 'AuditLog', 'aS1').delete());
        await assertFails(ref(as(who), 'AuditExport', 'new').set({ scope_key: 'sub_account_id:S1', status: 'queued' }));
        await assertFails(ref(as(who), 'AuditExport', 'x1').get());
      }
    });
    it('reads: platform admins all, agency owners their agency, sub-account admins their sub-account; staff and viewers never', async () => {
      await seedAudit();
      await assertSucceeds(ref(as('pa'), 'AuditLog', 'aS3').get());
      await assertSucceeds(ref(as('ownerA'), 'AuditLog', 'aS1').get());
      await assertSucceeds(ref(as('ownerA'), 'AuditLog', 'aAgency').get());
      await assertFails(ref(as('ownerA'), 'AuditLog', 'aS3').get());
      await assertFails(ref(as('ownerB'), 'AuditLog', 'aS1').get());
      await assertSucceeds(ref(as('adminS1'), 'AuditLog', 'aS1').get());
      await assertFails(ref(as('adminS1'), 'AuditLog', 'aAgency').get());
      await assertSucceeds(ref(as('scopedAdmin'), 'AuditLog', 'aS1').get());
      for (const who of ['staffS1', 'viewerS1', 'scopedViewer', 'disabled', 'claimant']) await assertFails(ref(as(who), 'AuditLog', 'aS1').get());
      await assertFails(anon().collection('AuditLog').doc('aS1').get());
    });
    it('a browser may stamp a write as itself from web / mobile, never as someone else, a server source or a reference', async () => {
      await seedAudit();
      const c = { name: 'n', sub_account_id: 'S1', agency_id: 'A' };
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'ok1').set({ ...c, ...stamp('staffS1') }));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'ok2').set({ ...c, ...stamp('staffS1', { updated_by_source: 'mobile' }) }));
      await assertFails(ref(as('staffS1'), 'Contact', 'bad1').set({ ...c, ...stamp('adminS1') }));
      await assertFails(ref(as('staffS1'), 'Contact', 'bad2').set({ ...c, ...stamp('staffS1', { updated_by_source: 'bulk_action' }) }));
      await assertFails(ref(as('staffS1'), 'Contact', 'bad3').set({ ...c, ...stamp('staffS1', { updated_by_source: 'workflow' }) }));
      await assertFails(ref(as('staffS1'), 'Contact', 'bad4').set({ ...c, ...stamp('staffS1', { updated_by_ref: 'b1' }) }));
      await assertFails(ref(as('staffS1'), 'Contact', 'bad5').set({ ...c, ...stamp('staffS1', { updated_by_name: 'The CEO' }) }));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'c1').update({ name: 'x', ...stamp('staffS1') }));
      await assertFails(ref(as('staffS1'), 'Contact', 'c1').update({ name: 'y', ...stamp('adminS1', { updated_by_at: '2026-11-22T00:00:01.000Z' }) }));
      // a contact last stamped by the server: editing other fields leaves the old stamp alone (it no longer counts)...
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'cStamped').update({ name: 'edited' }));
      // ...touching it means re-stamping as yourself; reviving it by changing its time is refused
      await assertFails(ref(as('staffS1'), 'Contact', 'cStamped').update({ updated_by_at: '2026-11-22T00:00:00.000Z' }));
      await assertSucceeds(ref(as('staffS1'), 'Contact', 'cStamped').update({ name: 'again', ...stamp('staffS1') }));
      // the same rule on the other audited collections
      const deal = { title: 'D', sub_account_id: 'S1', agency_id: 'A', status: 'open', value: 1, owner_id: 'adminS1', follower_ids: [], created_by: 'adminS1' };
      await assertSucceeds(ref(as('adminS1'), 'Deal', 'dStamp').set({ ...deal, ...stamp('adminS1') }));
      await assertFails(ref(as('adminS1'), 'Deal', 'dSpoof').set({ ...deal, ...stamp('staffS1') }));
      for (const [coll, data] of [['Appointment', { title: 'x' }], ['Tag', { name: 'vip' }], ['Pipeline', { name: 'p' }], ['BookingCalendar', { name: 'c' }]]) {
        await assertSucceeds(ref(as('adminS1'), coll, `${coll}Ok`).set({ sub_account_id: 'S1', agency_id: 'A', ...data, ...stamp('adminS1') }));
        await assertFails(ref(as('adminS1'), coll, `${coll}Spoof`).set({ sub_account_id: 'S1', agency_id: 'A', ...data, ...stamp('ownerA') }));
      }
      // created only by Cloud Functions: the stamp on updates
      await env.withSecurityRulesDisabled(async (ctx) => {
        for (const coll of ['CustomField', 'CustomValue']) await ctx.firestore().collection(coll).doc('stamped').set({ sub_account_id: 'S1', agency_id: 'A', name: 'f' });
      });
      for (const coll of ['CustomField', 'CustomValue']) {
        await assertFails(ref(as('adminS1'), coll, 'stamped').update({ folder: 'x', ...stamp('ownerA') }));
        await assertSucceeds(ref(as('adminS1'), coll, 'stamped').update({ folder: 'x', ...stamp('adminS1') }));
      }
      // the workflow builder's own `updated_by` works as before, copies included (workflows are not stamp-checked: their
      // rules are at the expression limit, so the audit trigger ignores browser stamps on them - functions tests)
      await assertSucceeds(ref(as('adminS1'), 'Automation', 'wLegacy').set({ sub_account_id: 'S1', agency_id: 'A', status: 'draft', name: 'W', owner_uid: 'adminS1', updated_by: 'someoneElse' }));
    });
  });
});
