// Run with: node --test tests/email-model.test.js
// Email (AWS SES) screens: the pure model (src/lib/emailModel.js) and the wording nobody should bring back.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as M from '../src/lib/emailModel.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

const KEY = 'AKIAIOSFODNN7EXAMPLE';
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const ARN = 'arn:aws:iam::123456789012:role/nirantar-email';
const DOMAIN = { name: 'acme.test', verified: true, dkim_status: 'SUCCESS', records: [{ type: 'CNAME', name: 'a._domainkey.acme.test', value: 'a.dkim.amazonses.com' }] };

describe('regions and links', () => {
  it('Sydney first, Mumbai second, no doubles', () => {
    assert.deepEqual(M.SES_REGIONS.slice(0, 2).map((r) => r.value), ['ap-southeast-2', 'ap-south-1']);
    assert.equal(new Set(M.SES_REGIONS.map((r) => r.value)).size, M.SES_REGIONS.length);
  });
  it('a saved region outside the list stays selectable', () => {
    assert.equal(M.regionOptions('me-south-1').at(-1).value, 'me-south-1');
    assert.equal(M.regionOptions('ap-south-1'), M.SES_REGIONS);
    assert.equal(M.regionOptions(''), M.SES_REGIONS);
  });
  it('the AWS console page of the region; anything else falls back', () => {
    assert.equal(M.sesConsoleUrl('ap-south-1'), 'https://ap-south-1.console.aws.amazon.com/ses/home?region=ap-south-1#/account');
    for (const bad of ['', null, 'evil.test/x', 'ap-south-1.evil', 'AP-SOUTH-1']) assert.ok(M.sesConsoleUrl(bad).startsWith('https://ap-southeast-2.console.aws.amazon.com/'), String(bad));
  });
});

describe('addresses, domains, DNS', () => {
  it('a pasted domain becomes a bare domain', () => {
    const ok = { 'acme.test': 'acme.test', ' https://www.Acme.test/contact?x=1 ': 'acme.test', '@acme.co.in': 'acme.co.in', 'me@acme.test': 'acme.test', 'mail.acme.test.': 'mail.acme.test' };
    for (const [v, want] of Object.entries(ok)) assert.equal(M.cleanDomain(v), want, v);
    for (const v of ['', 'acme', 'ac me.test', '-acme.test', 'acme..test', 'acme.1', 'javascript:alert(1)', null]) assert.equal(M.cleanDomain(v), '', String(v));
  });
  it('rows need a type, a name and a value', () => {
    assert.deepEqual(M.dnsRows([{ type: 'mx', name: 'reply.acme.test', value: '10 inbound-smtp.ap-southeast-2.amazonaws.com' }, { type: 'TXT', name: 'x' }, null]), [{ type: 'MX', name: 'reply.acme.test', value: '10 inbound-smtp.ap-southeast-2.amazonaws.com' }]);
    assert.deepEqual(M.dnsRows(undefined), []);
    assert.equal(M.dnsRows([{ type: 'TXT', name: '_dmarc.acme.test', value: 'v=DMARC1; p=none;', optional: true }])[0].optional, true);
  });
  it("a domain's state from either answer of the server", () => {
    assert.deepEqual(M.domainState(DOMAIN), DOMAIN);
    const raw = M.domainState({ identity: 'Acme.test', verifiedForSendingStatus: false, dkimAttributes: { Status: 'PENDING', Tokens: ['t1', 't2', 't3'] } });
    assert.equal(raw.name, 'acme.test');
    assert.equal(raw.verified, false);
    assert.equal(raw.records.length, 3);
    assert.deepEqual(raw.records[0], { type: 'CNAME', name: 't1._domainkey.acme.test', value: 't1.dkim.amazonses.com' });
    assert.equal(M.domainState({ verified: true }, 'acme.test').name, 'acme.test');
    // VPS: a verified domain the platform's sending user does not list yet carries the server's note; otherwise no key
    assert.equal(M.domainState({ verified: true, sending: { allowed: false, note: 'Ask the platform admin to allow sending from acme.test.' } }, 'acme.test').sending_note, 'Ask the platform admin to allow sending from acme.test.');
    assert.equal('sending_note' in M.domainState({ verified: true, sending: { allowed: true, note: null } }, 'acme.test'), false);
    assert.equal(M.domainState(null), null);
    assert.equal(M.domainState({}), null);
  });
  it('badges', () => {
    assert.equal(M.domainBadge(null).label, 'Not added');
    assert.equal(M.domainBadge(DOMAIN).label, 'Verified');
    assert.equal(M.domainBadge({ verified: false, dkim_status: 'PENDING' }).label, 'Waiting for DNS');
    assert.equal(M.domainBadge({ verified: false, dkim_status: 'FAILED' }).tone, 'red');
  });
});

it('why a domain is not verified yet', () => {
  const own = { type: 'TXT', name: '_nirantar.acme.test', value: 'nirantar-verify=1' };
  assert.match(M.domainPending({ ...DOMAIN, verified: false, records: [own] }), /TXT record _nirantar\.acme\.test is still missing/);
  assert.match(M.domainPending({ ...DOMAIN, verified: false, dkim_status: 'PENDING', records: [own] }), /Not verified yet/);
  assert.match(M.domainPending({ ...DOMAIN, verified: false }), /Not verified yet/);
});

describe('signing in to AWS', () => {
  it('the hint is never more than 4 characters of the key ID', () => {
    assert.equal(M.keyHint('…MPLE'), 'MPLE');
    assert.equal(M.keyHint(KEY), 'MPLE');
    assert.equal(M.keyHint(null), '');
  });
  it('key checks, without repeating what was typed', () => {
    assert.deepEqual(M.awsKeyErrors({ access_key_id: KEY, secret_access_key: SECRET }), {});
    assert.deepEqual(M.awsKeyErrors({}, true), {}); // keep the saved ones
    assert.deepEqual(Object.keys(M.awsKeyErrors({}, false)), ['access_key_id', 'secret_access_key']);
    assert.ok(M.awsKeyErrors({ access_key_id: KEY }, true).secret_access_key); // a new key ID has its own secret
    assert.deepEqual(M.awsKeyErrors({ secret_access_key: SECRET }, true), {});
    assert.match(M.awsKeyErrors({ access_key_id: 'ASIAIOSFODNN7EXAMPLE', secret_access_key: SECRET }).access_key_id, /temporary/);
    const swapped = JSON.stringify(M.awsKeyErrors({ access_key_id: SECRET, secret_access_key: KEY }));
    assert.match(swapped, /capital letters and numbers/);
    assert.ok(!swapped.includes(SECRET) && !swapped.includes(KEY));
  });
  it('only typed keys are sent', () => {
    assert.deepEqual(M.typedKeys({ access_key_id: ' ', secret_access_key: '' }), {});
    assert.deepEqual(M.typedKeys({ access_key_id: ` ${KEY}\n`, secret_access_key: `${SECRET} ` }), { access_key_id: KEY, secret_access_key: SECRET });
  });
  it('role ARN', () => {
    for (const v of [ARN, ` ${ARN} `, 'arn:aws:iam::123456789012:role/service/nirantar_email+1']) assert.ok(M.isRoleArn(v), v);
    for (const v of ['', 'nirantar-email', 'arn:aws:iam::1234:role/x', 'arn:aws:iam::123456789012:user/x', `${ARN}<script>`, 'arn:aws:iam::123456789012:role/']) assert.ok(!M.isRoleArn(v), v);
  });
  it('trust policy: aud and sub are the subject, oaud the audience; nothing until both are known', () => {
    const p = JSON.parse(M.trustPolicy({ audience: 'https://nirantar.test/aws', subject: '1234567890' })).Statement[0];
    assert.equal(p.Action, 'sts:AssumeRoleWithWebIdentity');
    assert.deepEqual(p.Principal, { Federated: 'accounts.google.com' });
    assert.deepEqual(p.Condition.StringEquals, { 'accounts.google.com:aud': '1234567890', 'accounts.google.com:sub': '1234567890', 'accounts.google.com:oaud': 'https://nirantar.test/aws' });
    assert.equal(M.trustPolicy(null), '');
    assert.equal(M.trustPolicy({ audience: 'x' }), '');
  });
  it('permissions: the platform may set up events and replies, a workspace only sends', () => {
    const all = JSON.parse(M.iamPolicy('platform')).Statement;
    const actions = all.flatMap((s) => s.Action);
    for (const a of ['ses:SendEmail', 'ses:SendRawEmail', 'ses:GetAccount', 'ses:GetEmailIdentity', 'ses:CreateEmailIdentity', 'ses:ListEmailIdentities', 'ses:DeleteEmailIdentity', 'ses:GetConfigurationSet', 'ses:CreateConfigurationSet', 'ses:CreateConfigurationSetEventDestination', 'ses:UpdateConfigurationSetEventDestination', 'ses:GetConfigurationSetEventDestinations', 'ses:PutConfigurationSetDeliveryOptions', 'sns:CreateTopic', 'sns:Subscribe', 'sns:SetTopicAttributes', 'sns:ListSubscriptionsByTopic', 's3:CreateBucket', 's3:PutBucketPolicy', 's3:PutLifecycleConfiguration', 's3:GetObject', 's3:DeleteObject']) assert.ok(actions.includes(a), a);
    assert.ok(!actions.some((a) => a.includes('*')));
    for (const s of all.filter((x) => x.Action.some((a) => a.startsWith('s3:')))) for (const r of s.Resource) assert.ok(r.startsWith('arn:aws:s3:::nirantar-*inbound-*'));
    const own = JSON.parse(M.iamPolicy('workspace')).Statement.flatMap((s) => s.Action);
    assert.ok(own.includes('ses:SendEmail') && own.every((a) => a.startsWith('ses:')) && !own.some((a) => /Receipt|CreateConfigurationSet/.test(a)));
  });
});

describe('the platform account', () => {
  const answer = { configured: true, provider: 'ses', from_email: 'no-reply@acme.test', sender_name: 'Acme', reply_to: '', region: 'ap-south-1', auth_mode: 'keys', has_keys: true, key_hint: 'MPLE', events: { configuration_set: 'c', topic_arn: 't', last_event_at: null }, inbound: { domain: '' } };
  const good = { valid: true, sending_enabled: true, production_access: true, max_24h: 50000, sent_24h: 1204, identity: { name: 'acme.test', type: 'DOMAIN', verified: true, records: [] } };

  it('keeps nothing but what the page shows', () => {
    const c = M.platformConfig({ ...answer, secret_access_key: SECRET, access_key_id: KEY });
    assert.ok(!JSON.stringify(c).includes(SECRET) && !JSON.stringify(c).includes(KEY));
    assert.equal(c.events.on, true);
    assert.equal(c.inbound.on, false);
    assert.equal(M.platformConfig({}).region, 'ap-southeast-2');
    assert.equal(M.platformConfig({ from_email: 'noreply@example.com' }).from_email, '');
  });
  it('how it signs in', () => {
    assert.equal(M.platformConfig(answer).auth_mode, 'keys');
    assert.equal(M.platformConfig({ has_keys: true }).auth_mode, 'keys');
    assert.equal(M.platformConfig({}).auth_mode, null);
    const r = M.platformConfig({ auth_mode: 'role', role_arn: ARN, trust: { audience: 'a', subject: 's' } });
    assert.deepEqual([r.role_arn, r.trust], [ARN, { audience: 'a', subject: 's' }]);
    assert.equal(M.usesAws(r), true);
    assert.equal(M.usesAws(M.platformConfig({ auth_mode: 'role' })), false);
    assert.equal(M.usesAws(M.platformConfig({ configured: true, provider: 'sendgrid' })), false);
  });
  it('status: not set up, checking, connected', () => {
    assert.equal(M.platformState(M.platformConfig({}), null).key, 'not_set_up');
    assert.equal(M.platformState(M.platformConfig(answer), null).key, 'checking');
    assert.equal(M.platformState(M.platformConfig(answer), M.platformCheck(good)).key, 'connected');
  });
  it('status: every problem in a sentence', () => {
    const state = (check, a = answer) => M.platformState(M.platformConfig(a), check && M.platformCheck(check));
    assert.match(state({ valid: false, error: 'The key was deleted.' }).problems[0], /The key was deleted/);
    assert.match(state({ ...good, sending_enabled: false }).problems[0], /paused sending/);
    assert.match(state({ ...good, identity: null }).problems[0], /acme\.test is not added/);
    assert.match(state({ ...good, identity: { name: 'acme.test', verified: false, records: [] } }).problems[0], /acme\.test is not added/);
    assert.match(state({ ...good, identity: { ...DOMAIN, verified: false } }).problems[0], /not verified yet/);
    assert.deepEqual(state({ ...good, identity: null, error: 'Add ses:GetEmailIdentity to its policy.' }).problems, ['Add ses:GetEmailIdentity to its policy.']);
    assert.deepEqual(state({ ...good, identity: { name: 'no-reply@acme.test', type: 'EMAIL_ADDRESS', verified: true, records: [] } }).problems, []);
    assert.match(state(good, { ...answer, from_email: '' }).problems[0], /from address/);
    assert.equal(state({ valid: false }).label, 'Problem');
  });
  it('daily limit', () => {
    assert.equal(M.quotaLine(M.platformCheck(good)), '1,204 of 50,000');
    // VPS: SES could not be asked about the From domain: the reason comes through (the page shows it, not "Not added")
    assert.equal(M.platformCheck({ valid: true, identity: null, identity_error: 'needs ses:GetEmailIdentity' }).identity_error, 'needs ses:GetEmailIdentity');
    assert.equal(M.platformCheck({ valid: true, identity: { identity: 'a.test', verified: true }, identity_error: 'x' }).identity_error, '');
    assert.equal(M.quotaLine(M.platformCheck({ ...good, max_24h: -1 })), '1,204 (no daily limit)');
    assert.equal(M.quotaLine(M.platformCheck({ valid: false })), '');
  });
  it('sandbox and where the request stands, in plain words', () => {
    assert.equal(M.platformCheck({ ...good, production_access: false }).production_access, false);
    assert.match(M.SANDBOX_TEXT, /only delivers to addresses you have verified/);
    assert.match(M.reviewNote('DENIED').text, /turned down/);
    assert.equal(M.reviewNote('denied').link, 'Request production access again');
    assert.equal(M.reviewNote('FAILED').link, 'Request production access again');
    assert.match(M.reviewNote('PENDING').text, /looking at your request/);
    assert.deepEqual(M.reviewNote(null), { text: '', link: 'Request production access in AWS' });
  });
  it('form checks', () => {
    const form = { auth_mode: 'keys', role_arn: '', from_email: 'a@acme.test', reply_to: '' };
    const keys = { access_key_id: KEY, secret_access_key: SECRET };
    assert.deepEqual(M.platformFormErrors(form, keys, M.platformConfig({})), {});
    assert.deepEqual(M.platformFormErrors(form, {}, M.platformConfig(answer)), {});
    assert.deepEqual(Object.keys(M.platformFormErrors({ ...form, from_email: 'x', reply_to: 'y' }, keys, null)), ['from_email', 'reply_to']);
    assert.ok(M.platformFormErrors({ ...form, from_email: 'a@example.com' }, keys, null).from_email);
    const role = { ...form, auth_mode: 'role' };
    assert.deepEqual(M.platformFormErrors(role, {}, M.platformConfig({})), {}); // the first save, to get the trust policy
    assert.ok(M.platformFormErrors(role, {}, M.platformConfig({ trust: { audience: 'a', subject: 's' } })).role_arn);
    assert.ok(M.platformFormErrors({ ...role, role_arn: 'nope' }, {}, null).role_arn);
    assert.deepEqual(M.platformFormErrors({ ...role, role_arn: ARN }, {}, null), {});
  });
  it('what save is sent', () => {
    const form = { auth_mode: 'role', role_arn: ` ${ARN} `, region: 'ap-southeast-2', from_email: 'No-Reply@Acme.test ', sender_name: ' Acme ', reply_to: '' };
    assert.deepEqual(M.platformPayload(form, { access_key_id: KEY, secret_access_key: SECRET }), { auth_mode: 'role', role_arn: ARN, region: 'ap-southeast-2', from_email: 'no-reply@acme.test', sender_name: 'Acme', reply_to: '' });
    assert.deepEqual(M.platformPayload({ ...form, auth_mode: 'keys' }, { access_key_id: KEY, secret_access_key: SECRET }), { auth_mode: 'keys', access_key_id: KEY, secret_access_key: SECRET, region: 'ap-southeast-2', from_email: 'no-reply@acme.test', sender_name: 'Acme', reply_to: '' });
    assert.equal('secret_access_key' in M.platformPayload({ ...form, auth_mode: 'keys' }, {}), false);
    assert.equal('role_arn' in M.platformPayload({ ...form, role_arn: '' }, {}), false);
  });
  it('set-up steps', () => {
    assert.deepEqual(M.setupSteps({ steps: [{ key: 'topic', label: 'Create the topic', ok: true, error: 'x' }, { key: 'sub', ok: false, error: 'Access denied' }] }), [
      { key: 'topic', label: 'Create the topic', ok: true, error: '' }, { key: 'sub', label: 'sub', ok: false, error: 'Access denied' },
    ]);
    assert.deepEqual(M.setupSteps(null), []);
  });
});

describe("a workspace's email", () => {
  const platform = M.emailStatus({ mode: 'platform', inherited: true, connected: true, from_email: '', sender_name: 'Acme Gym', effective_from: 'no-reply@nirantar.test', effective_reply_to: 'front@acme.test', platform_available: true, domain: null });
  const domain = M.emailStatus({ mode: 'platform', from_email: 'hello@acme.test', sender_name: 'Acme Gym', effective_from: 'hello@acme.test', domain: DOMAIN });
  const aws = M.emailStatus({ mode: 'own_ses', connected: true, from_email: 'hi@acme.test', effective_from: 'hi@acme.test', ses: { region: 'ap-south-1', has_custom_keys: true }, domain: DOMAIN });
  const sendgrid = M.emailStatus({ mode: 'own_sendgrid', connected: true, from_email: 'hi@acme.test', effective_from: 'hi@acme.test' });
  const agency = M.emailStatus({ mode: 'platform', level: 'agency', inherited: true, from_email: '', effective_from: 'a@agency.test' });
  const none = M.emailStatus({ mode: 'none', problem: 'No email service is set up.', from_email: 'no-reply@example.com', platform_available: false });

  it('which choice is in use', () => {
    assert.deepEqual([platform, domain, aws, sendgrid, agency, none].map(M.activeOption), ['platform', 'domain', 'aws', 'sendgrid', 'platform', 'platform']);
  });
  it('a server that does not know modes yet', () => {
    assert.equal(M.emailStatus({ connected: true, provider: 'sendgrid' }).mode, 'own_sendgrid');
    assert.equal(M.emailStatus({ connected: true, provider: 'ses', ses: { has_custom_keys: true } }).mode, 'own_ses');
    assert.equal(M.emailStatus({ connected: true, provider: 'ses' }).mode, 'platform');
    assert.equal(M.emailStatus({}).mode, 'none');
    assert.equal(M.emailStatus(undefined).mode, 'none');
  });
  it('SendGrid is only a choice for a workspace that has a key saved', () => {
    for (const s of [platform, domain, aws, agency, none]) assert.deepEqual(M.emailOptions(s).map((o) => o.key), ['platform', 'domain', 'aws']);
    assert.deepEqual(M.emailOptions(sendgrid).map((o) => o.key), ['platform', 'domain', 'aws', 'sendgrid']);
    assert.deepEqual(M.emailOptions(M.emailStatus({ mode: 'platform', has_sendgrid_key: true })).map((o) => o.key).at(-1), 'sendgrid');
    assert.ok(!JSON.stringify(M.emailOptions(platform)).includes('SendGrid'));
  });
  it('the domain in an own AWS account is named before AWS was asked', () => {
    assert.equal(M.emailStatus({ mode: 'own_ses', ses: { identity_domain: 'Acme.test' } }).domain.name, 'acme.test');
    assert.equal(M.emailStatus({ mode: 'platform', ses: { identity_domain: 'acme.test' } }).domain, null);
    assert.equal(aws.has_own_keys, true);
  });
  it('one line for the other screens', () => {
    assert.deepEqual(M.emailSummary(null), { known: false, ready: false, tone: 'neutral', label: 'Status unavailable', from: '', sender: '', carrier: '', detail: '' });
    const p = M.emailSummary({ mode: 'platform', sender_name: 'Acme Gym', effective_from: 'no-reply@nirantar.test' });
    assert.deepEqual([p.ready, p.tone, p.label, p.sender, p.detail], [true, 'green', 'Connected', 'Acme Gym <no-reply@nirantar.test>', 'Sends from no-reply@nirantar.test']);
    assert.equal(M.emailSummary(platform).sender, 'Acme Gym <no-reply@nirantar.test>'); // a status that was read before
    const n = M.emailSummary(none);
    assert.deepEqual([n.ready, n.tone, n.from, n.detail], [false, 'amber', '', 'No email service is set up.']);
    assert.deepEqual([M.emailSummary({ mode: 'platform', effective_from: 'a@b.test', problem: 'Verify your domain.' }).label, M.emailSummary({ mode: 'platform', effective_from: 'no-reply@example.com' }).ready], ['Needs attention', false]);
    assert.equal(M.emailSummary({ mode: 'platform', sender_name: 'Nirantar CRM', effective_from: '"Acme Gym" <a@b.test>' }).sender, 'Acme Gym <a@b.test>');
  });
  it('who carries it, in words', () => {
    assert.deepEqual([platform, domain, aws, sendgrid, agency, none].map(M.carrierLabel), ['Platform email', 'Platform email, your own domain', 'Your own AWS account', 'Your own SendGrid account', "Your agency's email account", 'Nothing yet']);
  });
  it('form checks per choice', () => {
    const f = M.emailForm(domain);
    assert.deepEqual(M.emailFormErrors('platform', M.emailForm(platform), platform), {});
    assert.deepEqual(M.emailFormErrors('domain', f, domain), {});
    assert.match(M.emailFormErrors('domain', { ...f, from_email: 'a@other.test' }, domain).from_email, /ends with @acme\.test/);
    assert.match(M.emailFormErrors('domain', { ...f, from_email: 'a@acme.test' }, platform).from_email, /Verify the domain/);
    assert.deepEqual(Object.keys(M.emailFormErrors('aws', { ...f, from_email: '' }, platform, {})), ['access_key_id', 'secret_access_key', 'from_email']);
    assert.deepEqual(M.emailFormErrors('aws', f, aws, {}), {});
    assert.ok(M.emailFormErrors('platform', { ...f, reply_to: 'x' }, platform).reply_to);
  });
  it('what is sent: unchanged names are not saved, a blank key keeps the saved one', () => {
    assert.deepEqual(M.emailPayload('platform', M.emailForm(platform), platform), { mode: 'platform' });
    assert.deepEqual(M.emailPayload('platform', { ...M.emailForm(platform), sender_name: 'Acme', reply_to: '' }, platform), { sender_name: 'Acme', reply_to: '', mode: 'platform' });
    assert.deepEqual(M.emailPayload('platform', M.emailForm(domain), domain), { mode: 'platform', from_email: '' });
    assert.deepEqual(M.emailPayload('domain', { ...M.emailForm(domain), from_email: ' Team@Acme.test' }, domain), { mode: 'platform', from_email: 'team@acme.test' });
    assert.deepEqual(M.emailPayload('aws', { ...M.emailForm(platform), from_email: 'a@acme.test', region: 'ap-south-1' }, platform, { access_key_id: KEY, secret_access_key: SECRET }), { mode: 'own_ses', provider: 'ses', from_email: 'a@acme.test', ses: { auth_mode: 'byo_keys', region: 'ap-south-1', access_key_id: KEY, secret_access_key: SECRET } });
    assert.deepEqual(M.emailPayload('aws', M.emailForm(aws), aws, {}).ses, { auth_mode: 'byo_keys', region: 'ap-south-1' });
    assert.deepEqual(M.emailPayload('sendgrid', M.emailForm(sendgrid), sendgrid, { api_key: '' }), { mode: 'own_sendgrid', provider: 'sendgrid', from_email: 'hi@acme.test' });
    assert.deepEqual(M.emailPayload('platform', { ...M.emailForm(agency), sender_name: 'Acme' }, agency), { sender_name: 'Acme', mode: 'platform' });
  });
});

describe('wording and wiring', () => {
  it('Platform Settings has the section', () => {
    assert.match(read('src/pages/platform/PlatformSettings.jsx'), /<PlatformEmailSettings \/>/);
  });
  it('no screen asks people to set up SendGrid', () => {
    const files = [
      'src/components/settings/subaccount/ConversationProviders.jsx', 'src/pages/account/AccountAppMarketplace.jsx', 'src/pages/AgencyLaunchpad.jsx', 'src/components/contacts/BulkEmailModal.jsx',
      'src/components/marketing/CampaignEditorDialog.jsx', 'src/components/billing/AgencyBilling.jsx', 'src/components/billing/panels.jsx', 'src/components/automation/workflowModel.js', 'src/lib/billingProviderModel.js',
      'src/hooks/useConnectedMailboxes.js', 'src/components/platform/PlatformEmailSettings.jsx', 'src/components/settings/email/parts.jsx', 'src/components/settings/email/WorkspaceDomain.jsx',
    ];
    for (const f of files) assert.ok(!/sendgrid/i.test(read(f)), f);
    for (const f of ['src/components/search/GlobalSearchModal.jsx', 'src/components/search/NavSearchBar.jsx']) assert.ok(!/subtitle: "[^"]*sendgrid/i.test(read(f)), f);
  });
  it('the agency checklist opens a settings tab that exists', () => {
    assert.match(read('src/pages/AgencyLaunchpad.jsx'), /\/settings\?tab=email-services/);
    assert.match(read('src/pages/Settings.jsx'), /id: "email-services"/);
  });
  it('typed secrets are uncontrolled, out of autofill', () => {
    const parts = read('src/components/settings/email/parts.jsx');
    const field = parts.slice(parts.indexOf('export function SecretField'), parts.indexOf('export function AwsKeyFields'));
    assert.ok(/ref=\{inputRef\}/.test(field) && !/value=/.test(field) && /\{\.\.\.SECRET_PROPS\}/.test(field));
    assert.match(parts, /SECRET_PROPS = \{ autoComplete: "new-password"/);
  });
  it('no em dashes in the new copy', () => {
    for (const f of ['src/lib/emailModel.js', 'src/components/platform/PlatformEmailSettings.jsx', 'src/components/settings/EmailServicesSettings.jsx', 'src/components/settings/email/parts.jsx', 'src/components/settings/email/WorkspaceDomain.jsx']) assert.ok(!read(f).includes('—'), f);
  });
});
