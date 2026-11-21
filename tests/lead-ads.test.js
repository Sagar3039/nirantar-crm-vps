/**
 * Facebook & Instagram Lead Ads in the browser: the Settings > Integrations rules (leadAdsModel.js) and the
 * "Facebook lead form submitted" workflow trigger in the builder catalog (kept in step with the backend engine).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as L from '../src/components/settings/integrations/leadAdsModel.js';
import * as M from '../src/components/automation/workflowModel.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');
const fields = require('../functions/src/leadAds/fields.js');

describe('lead ads: field mapping choices', () => {
  it('offers every contact target the server accepts, plus tag, "don\'t save" and custom fields', () => {
    const groups = L.targetGroups([{ id: 'cf1', name: 'Budget' }]);
    const values = groups.flatMap((g) => g.options.map((o) => o.value));
    for (const v of values) assert.ok(fields.isValidTarget(v), `server refuses ${v}`);
    for (const t of fields.STANDARD_TARGETS) assert.ok(values.includes(t), `UI lacks ${t}`);
    assert.ok(values.includes('') && values.includes('tag') && values.includes('custom:cf1'));
    assert.equal(L.targetGroups([]).length, 2, 'no empty "Custom fields" group');
  });

  it('flags a mapping to a deleted custom field instead of silently changing it', () => {
    assert.equal(L.isMissingTarget('custom:gone', [{ id: 'cf1' }]), true);
    assert.equal(L.isMissingTarget('custom:cf1', [{ id: 'cf1' }]), false);
    assert.equal(L.isMissingTarget('email', []), false);
  });

  it('save payload: every question is sent (so "don\'t save" sticks), tags parsed, no stage without a pipeline', () => {
    const questions = [{ key: 'email' }, { key: 'budget' }, { key: 'service' }];
    const p = L.savePayload({ questions, targets: { email: 'email', service: 'tag' }, tagsText: ' FB, Diwali,fb ,, ', pipelineId: '', stageId: 'st1', enabled: true });
    assert.deepEqual(p.mapping, { email: 'email', budget: '', service: 'tag' });
    assert.deepEqual(p.tags, ['FB', 'Diwali']);
    assert.equal(p.pipeline_id, '');
    assert.equal(p.stage_id, '');
    assert.equal(p.enabled, true);
    assert.equal(L.savePayload({ questions, targets: {}, pipelineId: 'p1', stageId: 'st2', enabled: false }).stage_id, 'st2');
    assert.equal(L.savePayload({ questions, targets: {}, enabled: false }).enabled, false);
  });

  it('warns when two questions fill the same field (the first answer wins)', () => {
    const qs = [{ key: 'email' }, { key: 'work_email' }, { key: 'a' }, { key: 'b' }];
    assert.deepEqual(L.duplicateTargets(qs, { email: 'email', work_email: 'email', a: 'tag', b: 'tag' }), ['work_email']);
  });

  it('tags: comma separated, deduped, capped', () => {
    assert.deepEqual(L.parseTags(Array.from({ length: 30 }, (_, i) => `t${i}`).join(',')).length, 20);
    assert.equal(L.parseTags('x'.repeat(100))[0].length, 60);
  });
});

describe('lead ads: status views', () => {
  it('card status: not available, not connected, needs attention, receiving', () => {
    assert.equal(L.cardStatus({ loading: true }).label, 'Checking…');
    assert.equal(L.cardStatus({ appConfigured: true, leadAdsEnabled: false }).label, 'Not available');
    assert.equal(L.cardStatus({ appConfigured: true, leadAdsEnabled: true, pages: [] }).label, 'Not connected');
    assert.equal(L.cardStatus({ appConfigured: true, leadAdsEnabled: true, pages: [{ lead_state: 'not_subscribed' }] }).tone, 'amber');
    assert.equal(L.cardStatus({ appConfigured: true, leadAdsEnabled: true, pages: [{ lead_state: 'receiving' }], failed_count: 2 }).label, 'Needs attention');
    assert.equal(L.cardStatus({ appConfigured: true, leadAdsEnabled: true, pages: [{ lead_state: 'receiving' }], failed_count: 0 }).label, 'Receiving leads');
  });

  it('each Page state has a label and the right fix button', () => {
    for (const s of ['receiving', 'not_subscribed', 'no_permission', 'needs_reconnect', 'error']) assert.notEqual(L.pageStateView(s).label, 'Unknown', s);
    assert.equal(L.pageFix('receiving'), null);
    assert.equal(L.pageFix('not_subscribed'), 'enable');
    assert.equal(L.pageFix('no_permission'), 'reconnect');
    assert.equal(L.pageFix('needs_reconnect'), 'reconnect');
  });

  it('lead chips: test leads, new vs existing contacts, failures', () => {
    assert.equal(L.leadStatusView({ status: 'saved', is_test: true }).label, 'Test lead');
    assert.equal(L.leadStatusView({ status: 'saved', contact_created: true }).label, 'New contact');
    assert.equal(L.leadStatusView({ status: 'saved' }).label, 'Added to contact');
    assert.equal(L.leadStatusView({ status: 'error' }).tone, 'red');
    assert.equal(L.leadStatusView({ status: 'received' }).label, 'Saving…');
  });

  it('import summary, day limits, time ago and form status', () => {
    assert.equal(L.importSummary({ status: 'done', imported: 3, already: 2 }), 'Import finished 3 imported · 2 already in the CRM');
    assert.match(L.importSummary({ status: 'error', imported: 0, error: 'Facebook said no' }), /^Import stopped 0 imported\. Facebook said no$/);
    assert.equal(L.clampDays(''), 90);
    assert.equal(L.clampDays('400'), 90);
    assert.equal(L.clampDays('7'), 7);
    assert.equal(L.clampDays('0'), 90);
    const now = Date.parse('2026-11-21T12:00:00Z');
    assert.equal(L.timeAgo('2026-11-21T11:59:30Z', now), 'just now');
    assert.equal(L.timeAgo('2026-11-21T11:00:00Z', now), '1 hour ago');
    assert.equal(L.timeAgo('2026-11-19T12:00:00Z', now), '2 days ago');
    assert.equal(L.timeAgo('', now), '');
    assert.equal(L.formStatusLabel('ARCHIVED'), 'Archived');
  });
});

describe('workflow builder: "Facebook lead form submitted"', () => {
  it('is in the catalog under Forms, and the backend knows it', () => {
    const def = M.TRIGGER_BY_TYPE.facebook_lead_form_submitted;
    assert.ok(def, 'catalog lacks the trigger');
    assert.ok(engine.VALID_TRIGGERS.has('facebook_lead_form_submitted'));
    assert.ok(M.TRIGGER_CATALOG.find((g) => g.group === 'Forms').items.some((t) => t.type === 'facebook_lead_form_submitted'));
    assert.deepEqual(def.fields.map((f) => f.key), ['page_id', 'form_id', 'platform']);
  });

  it('the canvas shows the chosen Page and form by name', () => {
    const t = { type: 'facebook_lead_form_submitted', config: { page_id: '1', page_name: 'Acme Page', form_id: '2', form_name: 'Diwali enquiry', platform: 'instagram' } };
    assert.equal(M.describeTrigger(t), 'facebook page: Acme Page · lead form: Diwali enquiry · where the ad ran: Instagram');
    assert.equal(M.describeTrigger({ type: 'facebook_lead_form_submitted', config: {} }), M.TRIGGER_BY_TYPE.facebook_lead_form_submitted.desc);
  });

  it('filters the builder saves are the ones the engine checks', () => {
    const ev = { type: 'facebook_lead_form_submitted', payload: { page_id: '1', form_id: '2', platform: 'instagram' } };
    assert.ok(engine.triggerMatches({ type: ev.type, config: { page_id: '1', page_name: 'x', form_id: '2', form_name: 'y', platform: 'instagram' } }, ev));
    assert.ok(!engine.triggerMatches({ type: ev.type, config: { form_id: '3', form_name: 'z' } }, ev));
  });
});
