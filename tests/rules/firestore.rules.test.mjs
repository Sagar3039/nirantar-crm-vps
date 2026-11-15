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
  viewerS1: user({ role: 'viewer', agency_id: 'A', assigned_subaccounts: ['S1'] }),
  disabled: { role: 'staff', status: 'disabled', agency_id: 'A', assigned_subaccounts: ['S1'] },
  claimant: user({ role: 'viewer' }), // active, assigned to nothing: only an email on a sub-account could give access
  // My Staff editor output (normalizeStaffPermissions): publish / import switched off for this person in S1.
  staffNoPublish: user({ role: 'staff', agency_id: 'A', assigned_subaccounts: ['S1'], subaccount_access: { S1: { role: 'staff', permissions: {
    automation: { enabled: true, edit_workflows: true, publish_workflows: false, view: true, create: true, edit: true, delete: true, publish: false },
    contacts: { enabled: true, edit_contacts: true, import_contacts: false, view: true, create: true, edit: true, delete: false, import: false },
  } } } }),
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
    await put('SubAccount', 'S2', { name: 'Two', agency_id: 'A' });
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
    await put('BulkAction', 'bRun', { sub_account_id: 'S1', agency_id: 'A', status: 'running' });
    await put('BulkAction', 'bDone', { sub_account_id: 'S1', agency_id: 'A', status: 'completed' });
    await put('BrandSettings', 'S2', { sub_account_id: 'S2', agency_id: 'A', brandVoice: 'original' });
    await put('QuickNote', 'n1', { owner_uid: 'staffS1', text: 'mine' });
    await put('TwilioCredentials', 'S1', { sub_account_id: 'S1', auth_token: 'secret' });
    await put('SubAccountInvitations', 'inv1', { sub_account_id: 'S1', token: 'secret' });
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
      ['subaccount_access', { S1: { role: 'sub_account_admin' } }],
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
      await assertFails(ref(as('staffS1'), 'Users', 'staffS1').update({ phone: '+15550000000' }));
    });
    it('nobody can edit someone else\'s profile', () => assertFails(ref(as('staffS1'), 'Users', 'adminS1').update({ display_name: 'x' })));
    it('a new person can create their own profile with harmless fields only', async () => {
      await assertSucceeds(ref(as('newbie'), 'Users', 'newbie').set({ display_name: 'N' }));
      await assertFails(ref(as('newbie2'), 'Users', 'newbie2').set({ display_name: 'N', role: 'platform_admin' }));
      await assertFails(ref(as('newbie3'), 'Users', 'newbie3').set({ display_name: 'N', subaccount_access: { S1: { role: 'sub_account_admin' } } }));
    });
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
        for (const c of ['EmailSettings', 'OAuthConnections', 'OAuthStates', 'CalendarConnections']) await assertFails(ref(as(who), c, 'x').get());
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
      // finished history rows of browser-run operations are fine; anything with a target list or a messaging channel is not
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'imp').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'import' }));
      await assertSucceeds(ref(as('staffS1'), 'BulkAction', 'tag').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'sms').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'sms' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'tgt').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag', target_contacts: ['c1'] }));
      await assertFails(ref(as('viewerS1'), 'BulkAction', 'v').set({ sub_account_id: 'S1', agency_id: 'A', status: 'completed', channel: 'tag' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bRun').update({ status: 'completed' }));
      await assertFails(ref(as('adminS1'), 'BulkAction', 'bRun').delete());
      await assertSucceeds(ref(as('adminS1'), 'BulkAction', 'bDone').delete());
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
      for (const c of ['PaySettings', 'PayEstimate', 'PayCoupon', 'CalendarSecrets', 'RateLimits', 'EmailReplyRoute', 'Idea', 'SiteVisit', 'SendgridEvent']) {
        await assertFails(ref(as('pa'), c, 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
        await assertFails(ref(as('ownerA'), c, 'x').get());
      }
      for (const c of ['FormSubmission', 'SitePage', 'ScheduledMessage', 'AISuggestion', 'AIAgent', 'Member', 'ReviewRequest']) {
        await assertFails(ref(as('ownerA'), c, 'x').set({ sub_account_id: 'S1', agency_id: 'A' }));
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
});
