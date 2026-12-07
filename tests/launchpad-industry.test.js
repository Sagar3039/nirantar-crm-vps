/**
 * New-client journey (2026-11-26), first minutes inside a new sub-account:
 *  - the sub-account Launchpad starts every read at once (one after another took about 13 s on live, all of it on
 *    "Loading…");
 *  - the onboarding wizard's "Industry" is saved as business_industry (a value of the Business Profile's list), not in
 *    business_type (the legal form), and no screen shows a raw id such as "marketing_agency".
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ONBOARDING_INDUSTRIES, industryOf, isOnboardingIndustryId } from '../src/utils/businessTypes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

describe('onboarding industry', () => {
  it('every wizard choice maps to a value of the Business Profile "Business Industry" list', () => {
    const list = read('src/components/settings/BasicDetailsTab.jsx').match(/const BUSINESS_INDUSTRIES = \[([\s\S]*?)\];/)[1];
    const values = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    for (const i of ONBOARDING_INDUSTRIES) assert.ok(values.includes(i.industry), `${i.id} -> ${i.industry}`);
  });

  it('the wizard offers exactly these choices', () => {
    const src = read('src/components/onboarding/OnboardingWizard.jsx');
    const ids = [...src.match(/const INDUSTRY_OPTIONS = \[([\s\S]*?)\];/)[1].matchAll(/id: "([a-z_]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids, ONBOARDING_INDUSTRIES.map((i) => i.id));
  });

  it('the wizard saves business_industry and never puts its id in business_type', () => {
    const src = read('src/components/onboarding/OnboardingWizard.jsx');
    assert.doesNotMatch(src, /business_type: industry/);
    assert.equal((src.match(/business_industry: industryOfChoice\(industry\)/g) || []).length, 2, 'create and the Back/Continue edit');
  });

  it('industryOf: the stored industry, else an old wizard id translated, else nothing', () => {
    assert.equal(industryOf({ business_industry: 'Dental & Orthodontics', business_type: 'healthcare' }), 'Dental & Orthodontics');
    assert.equal(industryOf({ business_type: 'marketing_agency' }), 'Advertising & Marketing');
    assert.equal(industryOf({ business_type: 'Limited Liability Company (LLC)' }), '');
    assert.equal(industryOf({}), '');
    assert.equal(industryOf(undefined), '');
    assert.equal(isOnboardingIndustryId('real_estate'), true);
    assert.equal(isOnboardingIndustryId('Other'), false);
  });

  it('the account switcher and the phone settings list show the industry in words, never business_type', () => {
    assert.match(read('src/components/SubAccountSwitcher.jsx'), /a\.address \|\| industryOf\(a\) \|\| t\("switcher\.sub_account"\)/);
    assert.match(read('src/components/settings/AgencyPhoneIntegration.jsx'), /industryOf\(acc\) \|\| acc\.plan/);
    assert.doesNotMatch(read('src/components/settings/AgencyPhoneIntegration.jsx'), /acc\.business_type \|\|/);
  });

  it('Business Profile moves an old wizard id out of the legal form into the industry when it loads', () => {
    const src = read('src/components/settings/BasicDetailsTab.jsx');
    assert.match(src, /isOnboardingIndustryId\(data\.business_type\)\s*\?\s*\{ business_industry: data\.business_industry \|\| industryOf\(data\), business_type: "" \}/);
  });
});

describe('sub-account Launchpad', () => {
  const src = read('src/pages/account/Launchpad.jsx');
  const body = src.slice(src.indexOf('const evaluateSteps = useCallback'), src.indexOf('// Evaluate live completion conditions'));

  it('starts the sub-account, Twilio, counts, team and agency-team reads together', () => {
    assert.doesNotMatch(body, /await httpsCallable\(functions, "getTwilioNumbers"\)/, 'Twilio numbers are not awaited on their own');
    assert.doesNotMatch(body, /const team = await listAssignees/, 'the team is not awaited on its own');
    assert.match(body, /await Promise\.all\(\[twilioRead, countsRead, teamRead, agencyTeamRead\]\)/);
    // Each read is started before the first await.
    const firstAwait = body.indexOf('await ');
    for (const name of ['accountRead =', 'twilioRead =', 'countsRead =', 'teamRead =']) {
      assert.ok(body.indexOf(name) > -1 && body.indexOf(name) < firstAwait, `${name} starts before anything is awaited`);
    }
  });

  it('a failed read never blocks the checklist', () => {
    assert.match(body, /twilioRead = [\s\S]*?\.catch\(/);
    assert.match(body, /teamRead = listAssignees\(accountId\)\.catch\(\(\) => \[\]\)/);
    assert.match(body, /agencyTeamRead = [\s\S]*?\.catch\(/);
  });
});

describe('sub-account Phone System without Twilio', () => {
  const src = read('src/components/settings/SubAccountPhoneSystem.jsx');

  it('the agency owner (or a platform admin) gets the way to Phone Integration, not "ask your agency admin"', () => {
    assert.match(src, /canConnectTwilio = Boolean\(user\?\.isAgencyOwner \|\| user\?\.isPlatformAdmin\)/);
    assert.match(src, /navigate\("\/settings\?tab=phone"\)/);
    assert.match(src, /canConnectTwilio\s*\?\s*t\("phone\.sub\.not_connected\.body_owner"\)/);
  });

  it('everyone else is still told to ask the agency admin', () => {
    assert.match(src, /: t\("phone\.sub\.not_connected\.body_member"\)/);
  });

  it('the agency Settings page has the tab the button opens', () => {
    assert.match(read('src/pages/Settings.jsx'), /\{ id: "phone", labelKey: "page\.nav\.phone" \}/);
  });
});
