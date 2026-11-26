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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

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
