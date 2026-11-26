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
    // Profiles are created only by Cloud Functions (create: false); a browser create would at least need the filter.
    assert.match(create.cond, /^\s*false\s*$|privilegedUserFields\(\)/);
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
  const CLOSED = ['SubAccountInvitations', 'TwilioCredentials', 'EmailSettings', 'EmailDomain', 'OAuthConnections', 'OAuthStates', 'CalendarConnections', 'WhatsAppConnection', 'WhatsAppTemplate', 'WhatsAppThread', 'MediaConnection',
    // Social Planner: encrypted sign-ins, OAuth states, pending sign-ins, client invite links, RSS dedupe
    'SocialCredential', 'SocialOAuthState', 'SocialPending', 'SocialInvite', 'SocialRssItem',
    'CustomSchemaLock']; // keeps custom field / custom value names unique
  for (const c of CLOSED) {
    it(`${c} is unreadable and unwritable from the browser`, () => {
      assert.ok(blocks[c], `${c} has no block`);
      const a = allows(blocks[c]);
      assert.ok(a.length > 0 && a.every((x) => x.cond === 'false'), `${c} allows something: ${JSON.stringify(a)}`);
    });
  }
  const SERVER_WRITES = ['CallRecording', 'AutomationRun', 'CampaignRecipient', 'TriggerLinkClick', 'SocialAccount', 'SocialPost', 'SocialCategory', 'SocialRssFeed'];
  for (const c of SERVER_WRITES) {
    it(`${c} can be read by the team but is only ever written by Cloud Functions`, () => {
      const a = allows(blocks[c]);
      const writes = a.filter((x) => x.ops.some((o) => ['write', 'create', 'update', 'delete'].includes(o)));
      assert.ok(writes.length > 0 && writes.every((x) => x.cond === 'false'), `${c} lets the browser write`);
    });
  }
  it('BulkAction: server-run jobs are never written by the browser; a browser-run operation registers itself and only its creator updates its progress', () => {
    const a = allows(blocks.BulkAction);
    const create = a.find((x) => x.ops.includes('create')).cond;
    assert.match(create, /get\('runner', ''\) == 'browser'/);
    assert.match(create, /get\('status', ''\) == 'in_progress'/);
    assert.match(create, /get\('created_by_uid', ''\) == request\.auth\.uid/);
    assert.match(create, /keys\(\)\.hasOnly\(bulkBrowserKeys\(\)\)/);
    assert.match(create, /bulkBrowserTypeAllowed\(request\.resource\.data\)/);
    // older builds may still log finished, non-messaging history rows - never a runnable job
    assert.match(create, /!\('target_contacts' in request\.resource\.data\)/);
    assert.match(create, /!\('runner' in request\.resource\.data\)/);
    assert.ok(!/'(sms|email|whatsapp)'/.test(create), 'a messaging channel can be created from the browser');
    const types = fnBody('bulkBrowserTypeAllowed');
    assert.ok(!/send_|contacts_delete|contacts_add_tags|contacts_update_field/.test(types), 'a server-run type can be created from the browser');
    const update = a.find((x) => x.ops.includes('update')).cond;
    assert.match(update, /resource\.data\.get\('runner', ''\) == 'browser'/);
    assert.match(update, /resource\.data\.get\('created_by_uid', ''\) == request\.auth\.uid/);
    assert.match(update, /resource\.data\.get\('status', ''\) == 'in_progress'/);
    assert.match(update, /affectedKeys\(\)\.hasOnly\(bulkProgressKeys\(\)\)/);
    // what a browser may write never includes the server's bookkeeping
    const keys = fnBody('bulkBrowserKeys');
    for (const k of ['audit_ids', 'lease_until', 'next_run_at', 'channel', 'target_contacts', 'cancel_requested_at']) assert.ok(!keys.includes(`'${k}'`), `browser can set ${k}`);
    const progress = fnBody('bulkProgressKeys');
    for (const k of ['audit_ids', 'needs_audit', 'runner', 'type', 'created_by', 'created_by_uid', 'sub_account_id', 'agency_id', 'lease_until']) assert.ok(!progress.includes(`'${k}'`), `browser can change ${k}`);
    assert.match(a.find((x) => x.ops.includes('delete')).cond, /completed.*completed_with_errors.*failed.*cancelled/);
  });
  it('platform-wide SystemSettings is for the platform admin only', () => {
    const a = allows(blocks.SystemSettings || '');
    // Every rule is the platform admin, possibly with more checks after it (who saved it: updated_by is their own uid).
    assert.ok(a.length > 0 && a.every((x) => x.cond === 'isPlatformAdmin()' || /^isPlatformAdmin\(\)\s*&&/.test(x.cond)), JSON.stringify(a));
    assert.ok(a.some((x) => x.ops.includes('update') && /updated_by.*request\.auth\.uid/s.test(x.cond)), 'updated_by can only be the writer');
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
  // A person who is staff globally but only a Viewer of one sub-account could write there through the client SDK
  // while these two helpers also accepted the global role.
  for (const name of ['isStaffForDoc', 'isSubAccountAdminForDoc']) {
    it(`${name} decides on the role inside the document's sub-account, never the global role`, () => {
      const body = fnBody(name);
      assert.match(body, /roleFor\(docSubAccount\(data\)\)/);
      assert.ok(!/callerRole\(\)|isSubAccountAdmin\(\)/.test(body), `${name} still consults the global role: ${body}`);
    });
  }
});

/** The text of `function name(...) { ... }`. */
function fnBody(name) {
  const m = new RegExp(`function\\s+${name}\\([^)]*\\)\\s*\\{`).exec(code);
  assert.ok(m, `function ${name} not found`);
  let depth = 1; let i = m.index + m[0].length;
  while (depth > 0 && i < code.length) { if (code[i] === '{') depth++; else if (code[i] === '}') depth--; i++; }
  return code.slice(m.index, i);
}

describe('firestore.rules - opportunities', () => {
  const deal = allows(blocks.Deal || '');
  const op = (list, o) => list.find((a) => a.ops.includes(o))?.cond || '';
  it('"only assigned data" limits reading, editing and deleting deals (and legacy opportunities)', () => {
    for (const c of ['Deal', 'Opportunity']) {
      const a = allows(blocks[c]);
      for (const o of ['read', 'delete']) assert.match(op(a, o), /canSeeDeal\(resource\.data\)/, `${c} ${o}`);
    }
    assert.match(op(deal, 'update'), /dealUpdateOk\(resource\.data, request\.resource\.data\)/);
    assert.match(fnBody('dealUpdateOk'), /canSeeDeal\(prev\)/);
    assert.match(fnBody('seesOnlyAssigned'), /restrict_assigned_data/);
    assert.match(fnBody('canSeeDeal'), /owner_id/);
    assert.match(fnBody('canSeeDeal'), /follower_ids/);
  });
  it('the restriction itself cannot be switched off by the person it applies to', () => {
    const fn = code.match(/function\s+privilegedUserFields\(\)\s*\{\s*return\s*\[([^\]]*)\]/);
    assert.match(fn[1], /'restrict_assigned_data'/);
  });
  it('a restricted person must own the deals they create, and created_by is always the caller', () => {
    assert.match(op(deal, 'create'), /dealCreateOk\(docId, request\.resource\.data\)/);
    const body = fnBody('dealCreateOk');
    // Either order of the two sides (the cheap owner check now comes first).
    assert.match(body, /!seesOnlyAssigned\(next\)\s*\|\|\s*next\.get\('owner_id', null\) == request\.auth\.uid|next\.get\('owner_id', null\) == request\.auth\.uid\s*\|\|\s*!seesOnlyAssigned\(next\)/);
    assert.match(body, /next\.get\('created_by', null\) == request\.auth\.uid/);
  });
  it('workflow and migration markers are never set from the browser (except a real legacy migration)', () => {
    for (const f of ['migrated_from', 'created_by_automation_id', 'automation_meta']) {
      assert.match(fnBody('dealCreateOk'), new RegExp(`'${f}'`), `create lets the browser set ${f}`);
      assert.match(fnBody('dealUpdateOk'), new RegExp(`'${f}'`), `update lets the browser change ${f}`);
    }
    assert.match(fnBody('dealUpdateOk'), /'created_by'/);
    assert.match(fnBody('isLegacyMigration'), /exists\(\/databases\/\$\(database\)\/documents\/Opportunity\/\$\(docId\)\)/);
  });
  it('status and value keep the shape reports rely on', () => {
    const body = fnBody('dealShapeOk');
    assert.match(body, /\['open', 'won', 'lost', 'abandoned'\]/);
    assert.match(body, /next\.value is number/);
    assert.match(body, /next\.skip_automation is bool/);
    assert.match(body, /next\.import_batch_id is string/);
  });
  it('removing a legacy Opportunity needs the delete permission', () => {
    assert.match(op(allows(blocks.Opportunity), 'delete'), /canWriteTenantDoc\(resource\.data, 'opportunities', 'delete'\)/);
    assert.equal(op(allows(blocks.Opportunity), 'create'), 'false');
  });
  it('saved views: private unless shared, created only for yourself, owner never changes', () => {
    const v = allows(blocks.OpportunityView || '');
    assert.match(op(v, 'read'), /resource\.data\.get\('shared', false\) == true \|\| ownsView\(resource\.data\)/);
    assert.match(op(v, 'create'), /ownsView\(request\.resource\.data\)/);
    assert.match(op(v, 'update'), /request\.resource\.data\.get\('owner_uid', null\) == resource\.data\.get\('owner_uid', null\)/);
    assert.match(op(v, 'update'), /canManageView\(resource\.data\)/);
    assert.match(op(v, 'delete'), /canManageView\(resource\.data\)/);
    assert.match(fnBody('canManageView'), /shared.*canFullyWriteTenantDoc\(data\)/);
  });
});

describe('firestore.rules - Documents & Contracts', () => {
  const op = (c, o) => allows(blocks[c] || '').find((a) => a.ops.includes(o))?.cond || '';
  it('contact files (no `blocks`) keep the Contacts permissions exactly', () => {
    assert.match(op('Document', 'read'), /^canReadTenantDoc\(resource\.data\)$/);
    assert.match(op('Document', 'create'), /: canWriteTenantDoc\(request\.resource\.data, 'contacts', 'create'\)$/);
    assert.match(op('Document', 'update'), /: canUpdateTenantDoc\(resource\.data, request\.resource\.data, 'contacts'\)\)$/);
    assert.match(op('Document', 'delete'), /: canWriteTenantDoc\(resource\.data, 'contacts', 'delete'\)$/);
    assert.match(fnBody('isSignDocument'), /'blocks' in data/);
  });
  it('e-signature documents: created / edited only as drafts with the Payments permission, kind never switched', () => {
    assert.match(op('Document', 'create'), /^isSignDocument\(request\.resource\.data\)\s*\?\s*signDraftOk\(request\.resource\.data\) && [^:]*canWriteTenantDoc\(request\.resource\.data, 'payments', 'record_payments'\)\s*:/);
    const upd = op('Document', 'update');
    assert.match(upd, /^isSignDocument\(resource\.data\) == isSignDocument\(request\.resource\.data\)/);
    assert.match(upd, /resource\.data\.get\('status', ''\) == 'draft' && signDraftOk\(request\.resource\.data\)/);
    assert.match(upd, /preservesTenantScope\(resource\.data, request\.resource\.data\)/);
    assert.match(upd, /canWriteTenantDoc\(resource\.data, 'payments', 'record_payments'\)/);
  });
  it('server-only signing fields can never be written from the browser', () => {
    const body = fnBody('signDraftOk');
    assert.match(body, /next\.get\('status', ''\) == 'draft'/);
    for (const f of ['field_values', 'final_hash', 'sent_at', 'completed_at']) assert.ok(body.includes(`next.get('${f}'`), f);
    const keys = fnBody('signServerKeys');
    for (const f of ['token_hashes', 'signing_origin', 'payment_pending', 'automation_key', 'automation_id']) assert.ok(keys.includes(`'${f}'`), f);
    assert.match(op('Document', 'create'), /!request\.resource\.data\.keys\(\)\.hasAny\(signServerKeys\(\)\)/);
    assert.match(op('Document', 'update'), /!request\.resource\.data\.diff\(resource\.data\)\.affectedKeys\(\)\.hasAny\(signServerKeys\(\)\)/);
  });
  it('only drafts and voided e-signature documents can be deleted, with the Payments delete permission', () => {
    assert.match(op('Document', 'delete'), /^isSignDocument\(resource\.data\)\s*\?\s*resource\.data\.get\('status', ''\) in \['draft', 'voided'\] && canWriteTenantDoc\(resource\.data, 'payments', 'delete'\)/);
  });
  it('templates: team read, Payments permission to write; the audit trail is server-written', () => {
    assert.equal(op('DocumentTemplate', 'read'), 'canReadTenantDoc(resource.data)');
    for (const o of ['create', 'update', 'delete']) assert.match(op('DocumentTemplate', o), /canWriteTenantDoc\((request\.)?resource\.data, 'payments', 'record_payments'\)/, o);
    assert.equal(op('DocumentEvent', 'read'), 'canReadTenantDoc(resource.data)');
    assert.equal(op('DocumentEvent', 'write'), 'false');
  });
});
