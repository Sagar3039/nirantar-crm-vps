/**
 * Sub-account switcher: switching keeps the section (src/lib/subAccountSwitchPath.js). Record-specific parts are
 * dropped (that record does not exist in the other sub-account), view-state query keys travel, record ids in the
 * query do not, and a section the target cannot open (or one that is not a section) falls back to its dashboard.
 * The mounted switcher is covered by tests/integration/sub-account-switch.integration.mjs.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { switchSubAccountPath as go, parseAccountPath, sectionPathFor, viewQuery } from '../src/lib/subAccountSwitchPath.js';

const loc = (pathname, search = '') => ({ pathname, search });

describe('switching sub-account keeps the section', () => {
  it('list pages map one to one', () => {
    for (const s of ['contacts', 'conversations', 'opportunities', 'calendars', 'payments', 'documents', 'automation', 'marketing', 'sites',
      'reputation', 'reporting', 'phone-system', 'recordings', 'memberships', 'media-storage', 'ai-agents', 'app-marketplace',
      'mobile-app', 'notifications', 'suggestions', 'support', 'launchpad', 'dashboard', 'settings-account']) {
      assert.equal(go(loc(`/account/A/${s}`), 'B'), `/account/B/${s}`, s);
    }
  });
  it('keeps the Settings tab (and other view-state keys)', () => {
    assert.equal(go(loc('/account/A/settings-account', '?tab=phone'), 'B'), '/account/B/settings-account?tab=phone');
    assert.equal(go(loc('/account/A/reporting', '?tab=calls&range=30d'), 'B'), '/account/B/reporting?tab=calls&range=30d');
    assert.equal(go('/account/A/settings-account?tab=phone', 'B'), '/account/B/settings-account?tab=phone', 'a plain path string');
  });
  it('drops record ids from the path: lands on the section list', () => {
    assert.equal(go(loc('/account/A/contacts/c123'), 'B'), '/account/B/contacts');
    assert.equal(go(loc('/account/A/automation/wf_9'), 'B'), '/account/B/automation');
    assert.equal(go(loc('/account/A/documents/doc_1'), 'B'), '/account/B/documents');
    assert.equal(go(loc('/account/A/documents/templates/t_1'), 'B'), '/account/B/documents/templates');
    assert.equal(go(loc('/account/A/recordings/rec_1'), 'B'), '/account/B/recordings');
    assert.equal(go(loc('/account/A/opportunities/deal_1'), 'B'), '/account/B/opportunities');
    assert.equal(go(loc('/account/A/conversations/conv_1'), 'B'), '/account/B/conversations');
  });
  it('keeps pages of the section itself', () => {
    assert.equal(go(loc('/account/A/contacts/import'), 'B'), '/account/B/contacts/import');
    assert.equal(go(loc('/account/A/documents/templates'), 'B'), '/account/B/documents/templates');
  });
  it('drops record ids from the query', () => {
    assert.equal(go(loc('/account/A/conversations', '?contact=c1&conversation=x'), 'B'), '/account/B/conversations');
    assert.equal(go(loc('/account/A/opportunities', '?opportunityId=o1&view=board'), 'B'), '/account/B/opportunities?view=board');
    assert.equal(go(loc('/account/A/contacts', '?contactId=c1'), 'B'), '/account/B/contacts');
  });
  it('falls back to the dashboard: unknown or account-only pages, the account root', () => {
    assert.equal(go(loc('/account/A/custom/link_1'), 'B'), '/account/B/dashboard', "a custom menu link belongs to A's menu");
    assert.equal(go(loc('/account/A/nope'), 'B'), '/account/B/dashboard');
    assert.equal(go(loc('/account/A'), 'B'), '/account/B/dashboard');
  });
  it('falls back to the dashboard when the target cannot open the section (module off / no permission)', () => {
    const seen = [];
    const canOpen = (s, x) => { seen.push([s, x.tab]); return s !== 'payments' && s !== 'settings-account'; };
    assert.equal(go(loc('/account/A/payments'), 'B', { canOpen }), '/account/B/dashboard');
    assert.equal(go(loc('/account/A/documents/doc_1'), 'B', { canOpen }), '/account/B/documents');
    assert.equal(go(loc('/account/A/settings-account', '?tab=billing'), 'B', { canOpen }), '/account/B/dashboard');
    assert.deepEqual(seen.at(-1), ['settings-account', 'billing']);
  });
  it('a Settings tab the target does not allow is dropped (Settings opens on its first tab)', () => {
    const canOpenTab = (t) => t !== 'billing';
    assert.equal(go(loc('/account/A/settings-account', '?tab=billing'), 'B', { canOpenTab }), '/account/B/settings-account');
    assert.equal(go(loc('/account/A/settings-account', '?tab=phone'), 'B', { canOpenTab }), '/account/B/settings-account?tab=phone');
  });
  it('from the agency view (or anywhere outside a sub-account): the dashboard, as before', () => {
    for (const p of ['/dashboard', '/contacts', '/sub-accounts', '/platform/dashboard', '/', '']) assert.equal(go(loc(p), 'B'), '/account/B/dashboard', p);
  });
  it('encodes ids and parses paths', () => {
    assert.equal(go(loc('/account/A/contacts'), 'id with space'), '/account/id%20with%20space/contacts');
    assert.deepEqual(parseAccountPath('/account/A%201/contacts/c1'), { accountId: 'A 1', section: 'contacts', rest: ['c1'] });
    assert.equal(parseAccountPath('/contacts'), null);
    assert.equal(sectionPathFor('custom', ['x']), null);
    assert.equal(viewQuery('?tab=a&contact=c&q=hello'), '?tab=a');
    assert.equal(viewQuery(''), '');
  });
});
