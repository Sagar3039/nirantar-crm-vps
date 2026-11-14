/**
 * Static audit of firestore.rules - runs everywhere (no emulator needed) as part of `npm test`.
 * It checks the structural mistakes that have actually caused security holes and broken screens in this project:
 *   - a profile field that grants access but that users may still edit on their own profile (privilege escalation)
 *   - a collection the app uses that has no rule (Firestore denies everything: the screen silently breaks)
 *   - "allow ... if true", an email address trusted without proof of ownership, secrets that are not closed
 * The behavioural tests (real rules against the Firestore emulator) are in tests/rules/ - `npm run test:rules`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const code = rules.replace(/\/\/.*$/gm, ''); // comments out

/** { CollectionName: "text of its match block" } for every top-level `match /Name/{id} { ... }`. */
function matchBlocks(src) {
  const out = {};
  const re = /match\s+\/([A-Za-z0-9_]+)\/\{[A-Za-z0-9_]+\}\s*\{/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 1; let i = re.lastIndex;
    while (depth > 0 && i < src.length) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
    out[m[1]] = src.slice(m.index, i);
  }
  return out;
}
/** Every `allow ...;` statement of a block. */
const allows = (block) => [...block.matchAll(/allow\s+([a-z, ]+):\s*if\s+([^;]+);/g)].map((a) => ({ ops: a[1].split(',').map((x) => x.trim()), cond: a[2].trim() }));
const blocks = matchBlocks(code);

/** Collection names the browser app reads or writes. */
function clientCollections() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(jsx?|mjs)$/.test(e.name)) {
        const s = fs.readFileSync(f, 'utf8');
        for (const m of s.matchAll(/\b(?:_listDocs|_addDoc|_updateDoc|_deleteDoc|_getDoc|listScoped)\(\s*["']([A-Za-z]+)["']/g)) names.add(m[1]);
        for (const m of s.matchAll(/\b(?:collection|doc)\(\s*db\s*,\s*["']([A-Za-z]+)["']/g)) names.add(m[1]);
      }
    }
  };
  walk(path.join(root, 'src'));
  return [...names].sort();
}

describe('firestore.rules - structure', () => {
  it('has balanced braces and the v2 header', () => {
    assert.match(rules, /rules_version\s*=\s*'2'/);
    assert.equal((code.match(/\{/g) || []).length, (code.match(/\}/g) || []).length);
    assert.ok(Object.keys(blocks).length > 50, `only found ${Object.keys(blocks).length} collection blocks - did the parser break?`);
  });
  it('never allows anything unconditionally', () => {
    assert.ok(!/allow[^;]*:\s*if\s+true\s*;/.test(code), 'an "allow ... if true" rule exists');
  });
  it('every collection the app uses has a rule (a missing block silently denies everything)', () => {
    const missing = clientCollections().filter((c) => !blocks[c]);
    assert.deepEqual(missing, [], `no rule for: ${missing.join(', ')}`);
  });
});

describe('firestore.rules - users cannot grant themselves access', () => {
  const fn = code.match(/function\s+privilegedUserFields\(\)\s*\{\s*return\s*\[([^\]]*)\]/);
  const privileged = fn ? [...fn[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) : [];

  it('finds the privileged-field list', () => assert.ok(privileged.length >= 5, 'privilegedUserFields() not found'));

  it('every profile field the rules read to grant access is protected from self-editing', () => {
    const consulted = new Set([...code.matchAll(/callerProfile\(\)\.get\('([a-z_]+)'/g)].map((m) => m[1]));
    // role / status / agency / assignments / permissions / per-sub-account access ... whatever the rules consult
    const unprotected = [...consulted].filter((f) => !privileged.includes(f));
    assert.deepEqual(unprotected, [], `a user could write these on their own profile and grant themselves access: ${unprotected.join(', ')}`);
    if (/callerProfile\(\)\.status/.test(code)) assert.ok(privileged.includes('status'), 'status is consulted but not protected');
  });

  it('self-edit of the Users document is blocked for privileged fields on create AND update', () => {
    const users = allows(blocks.Users);
    const create = users.find((a) => a.ops.includes('create'));
    const update = users.find((a) => a.ops.includes('update'));
    assert.match(create.cond, /privilegedUserFields\(\)/);
    assert.match(update.cond, /privilegedUserFields\(\)/);
  });
});

describe('firestore.rules - an email address alone never grants access', () => {
  it('every rule that trusts request.auth.token.email also requires a verified email', () => {
    const uses = [...code.matchAll(/request\.auth\.token\.email\b/g)].length;
    const helper = code.match(/function\s+hasVerifiedEmail\(\)\s*\{([^}]*)\}/);
    assert.ok(helper && /email_verified\s*==\s*true/.test(helper[1]), 'hasVerifiedEmail() must check email_verified == true');
    // outside the helper itself, each use of the token email must sit in a clause that calls hasVerifiedEmail()
    const outside = code.replace(helper[0], '');
    for (const clause of outside.split(/\|\|/)) {
      if (/request\.auth\.token\.email\b/.test(clause)) assert.match(clause, /hasVerifiedEmail\(\)/, `unverified email trusted in: ${clause.trim().slice(0, 90)}`);
    }
    assert.ok(uses >= 3);
  });
});

describe('firestore.rules - secrets and server-owned data are closed to the browser', () => {
  const CLOSED = ['SubAccountInvitations', 'TwilioCredentials', 'EmailSettings', 'OAuthConnections', 'OAuthStates', 'CalendarConnections'];
  for (const c of CLOSED) {
    it(`${c} is unreadable and unwritable from the browser`, () => {
      assert.ok(blocks[c], `${c} has no block`);
      const a = allows(blocks[c]);
      assert.ok(a.length > 0 && a.every((x) => x.cond === 'false'), `${c} allows something: ${JSON.stringify(a)}`);
    });
  }
  const SERVER_WRITES = ['CallRecording', 'AutomationRun', 'CampaignRecipient', 'TriggerLinkClick'];
  for (const c of SERVER_WRITES) {
    it(`${c} can be read by the team but is only ever written by Cloud Functions`, () => {
      const a = allows(blocks[c]);
      const writes = a.filter((x) => x.ops.some((o) => ['write', 'create', 'update', 'delete'].includes(o)));
      assert.ok(writes.length > 0 && writes.every((x) => x.cond === 'false'), `${c} lets the browser write`);
    });
  }
  it('BulkAction jobs cannot be created or edited from the browser, only removed once finished', () => {
    const a = allows(blocks.BulkAction);
    assert.ok(a.find((x) => x.ops.includes('update')).cond === 'false');
    // The browser may only log finished, non-messaging history rows (imports, bulk tag) - never a runnable job.
    const create = a.find((x) => x.ops.includes('create')).cond;
    assert.match(create, /status.*completed/);
    assert.match(create, /!\('target_contacts' in request\.resource\.data\)/);
    assert.ok(!/'(sms|email|whatsapp)'/.test(create), 'a messaging channel can be created from the browser');
    assert.match(a.find((x) => x.ops.includes('delete')).cond, /completed.*failed.*cancelled/);
  });
  it('platform-wide SystemSettings is for the platform admin only', () => {
    const a = allows(blocks.SystemSettings || '');
    assert.ok(a.length > 0 && a.every((x) => x.cond === 'isPlatformAdmin()'));
  });
});

describe('firestore.rules - tenant data is always scoped', () => {
  const TENANT = Object.keys(blocks).filter((c) => /canReadTenantDoc/.test(blocks[c]));
  it('has tenant-scoped collections', () => assert.ok(TENANT.length >= 40));
  for (const c of TENANT) {
    it(`${c}: every write goes through a tenant-scoped check (no bare isSignedIn / isActiveUser)`, () => {
      for (const a of allows(blocks[c]).filter((x) => x.ops.some((o) => ['write', 'create', 'update', 'delete'].includes(o)))) {
        if (a.cond === 'false') continue;
        assert.match(a.cond, /TenantDoc\(/, `${c} ${a.ops.join('/')}: ${a.cond}`);
        assert.ok(!(a.ops.includes('update') && a.ops.includes('create')), `${c}: create and update must be separate rules (update has to look at the existing document)`);
      }
    });
    it(`${c}: updates cannot move a document to another tenant`, () => {
      const upd = allows(blocks[c]).filter((x) => x.ops.includes('update') && x.cond !== 'false');
      for (const u of upd) assert.match(u.cond, /canUpdateTenantDoc\(|canFullyUpdateTenantDoc\(|preservesTenantScope\(/, `${c}: ${u.cond}`);
    });
  }
  it('the tenant scope helper locks sub_account_id and agency_id on update', () => {
    const f = code.match(/function\s+preservesTenantScope[\s\S]*?\n    \}/)[0];
    assert.match(f, /docSubAccount\(next\)\s*==\s*docSubAccount\(prev\)/);
    assert.match(f, /agency_id/);
  });
});

describe('firestore.rules - documents keyed by sub-account id', () => {
  it('BrandSettings can only be created under the sub-account\'s own id', () => {
    const create = allows(blocks.BrandSettings).find((a) => a.ops.includes('create'));
    assert.match(create.cond, /docId\s*==\s*docSubAccount\(request\.resource\.data\)/);
  });
});

describe('firestore.rules - viewers are read-only', () => {
  it('the sub-account settings document cannot be updated by a viewer', () => {
    const upd = allows(blocks.SubAccount).find((a) => a.ops.includes('update'));
    assert.match(upd.cond, /!isViewerFor\(subAccountId\)/);
  });
  it('viewer detection uses the per-sub-account role when there is one', () => {
    assert.match(code, /function\s+roleFor\(/);
    assert.match(code, /function\s+isViewerFor\(/);
  });
});
