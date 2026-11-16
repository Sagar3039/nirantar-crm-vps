/**
 * Workflow builder model: step-tree operations, validation, legacy upgrade, and
 * parity with the backend engine (every trigger / action the UI can create must
 * be one the Cloud Functions understand).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as M from '../src/components/automation/workflowModel.js';
import { WORKFLOW_TEMPLATES } from '../src/components/automation/workflowTemplates.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');

const sms = () => ({ ...M.createStep('send_sms'), config: { template_id: 't1' } });
const ctx = { smsTemplateIds: new Set(['t1']), emailTemplateIds: new Set(['e1']) };

describe('catalog parity with backend engine', () => {
  it('every UI trigger type is a backend trigger', () => {
    for (const type of Object.keys(M.TRIGGER_BY_TYPE)) assert.ok(engine.VALID_TRIGGERS.has(type), `backend lacks trigger ${type}`);
  });
  it('every UI action type is a backend action; wait / if_else are step kinds', () => {
    for (const s of Object.values(M.STEP_BY_TYPE)) {
      if (s.kind === 'action') assert.ok(engine.VALID_ACTIONS.has(s.type), `backend lacks action ${s.type}`);
    }
    assert.ok(M.STEP_BY_TYPE.wait && M.STEP_BY_TYPE.if_else);
  });
  it('wait units and condition operators are accepted by the backend', () => {
    for (const u of M.WAIT_UNITS) assert.ok(engine.WAIT_UNITS[u], u);
    for (const o of M.CONDITION_OPERATORS) assert.ok(engine.OPERATORS.includes(o.value), o.value);
  });
  it('updatable fields match the backend whitelist', () => {
    assert.deepEqual(M.UPDATABLE_FIELDS.map((f) => f.value).sort(), [...engine.UPDATABLE_CONTACT_FIELDS].sort());
  });
});

describe('step tree operations', () => {
  it('inserts, nests inside branches, and removes', () => {
    const ie = M.createStep('if_else');
    const a = M.createStep('add_tag');
    let steps = M.insertStep([], { parentId: null, slot: 'root', index: 0 }, ie);
    steps = M.insertStep(steps, { parentId: null, slot: 'root', index: 1 }, a);
    const inner = M.createStep('add_tag');
    steps = M.insertStep(steps, { parentId: ie.id, slot: ie.branches[0].id }, inner);
    const els = M.createStep('add_tag');
    steps = M.insertStep(steps, { parentId: ie.id, slot: 'else' }, els);
    assert.equal(M.countSteps(steps), 4);
    assert.ok(M.findStep(steps, inner.id));
    steps = M.removeStep(steps, ie.id);
    assert.deepEqual(steps.map((s) => s.id), [a.id]);
    assert.equal(M.findStep(steps, inner.id), null);
  });
  it('insert at an index keeps order; bad slot is a no-op', () => {
    const [x, y, z] = ['add_tag', 'remove_tag', 'create_task'].map(M.createStep);
    let steps = M.insertStep([], { slot: 'root', index: 0 }, x);
    steps = M.insertStep(steps, { slot: 'root', index: 1 }, z);
    steps = M.insertStep(steps, { slot: 'root', index: 1 }, y);
    assert.deepEqual(steps.map((s) => s.type), ['add_tag', 'remove_tag', 'create_task']);
    assert.equal(M.insertStep(steps, { parentId: 'nope', slot: 'x' }, M.createStep('add_tag')), steps);
  });
  it('updateStep / addBranch / removeBranch (never below one branch)', () => {
    const ie = M.createStep('if_else');
    let steps = M.addBranch([ie], ie.id);
    assert.equal(steps[0].branches.length, 2);
    steps = M.removeBranch(steps, ie.id, steps[0].branches[0].id);
    steps = M.removeBranch(steps, ie.id, steps[0].branches[0].id);
    assert.equal(steps[0].branches.length, 1);
    steps = M.updateStep(steps, ie.id, { name: 'Renamed' });
    assert.equal(steps[0].name, 'Renamed');
  });
  it('cloneStep gives every nested node a fresh id', () => {
    const ie = M.createStep('if_else');
    const withKids = M.insertStep([ie], { parentId: ie.id, slot: ie.branches[0].id }, M.createStep('add_tag'))[0];
    const copy = M.cloneStep(withKids);
    const ids = new Set(M.flattenSteps([withKids]).map((s) => s.id));
    for (const s of M.flattenSteps([copy])) assert.ok(!ids.has(s.id));
    assert.notEqual(copy.branches[0].id, withKids.branches[0].id);
  });
  it('everything the builder creates compiles in the backend', () => {
    const ie = M.createStep('if_else');
    let steps = M.insertStep([], { slot: 'root' }, M.createStep('wait'));
    steps = M.insertStep(steps, { slot: 'root' }, ie);
    steps = M.insertStep(steps, { parentId: ie.id, slot: ie.branches[0].id }, M.createStep('custom_webhook'));
    steps = M.insertStep(steps, { slot: 'root' }, M.createStep('create_task'));
    const p = engine.compileProgram(steps);
    assert.equal(Object.keys(p.nodes).length, 4);
  });
});

describe('validation', () => {
  const base = (over) => ({ triggers: [M.createTrigger('contact_created')], steps: [sms()], ...over });
  it('a complete workflow has no issues', () => assert.deepEqual(M.validateWorkflow(base(), ctx), []));
  it('needs a trigger and at least one action', () => {
    assert.equal(M.validateWorkflow(base({ triggers: [] }), ctx).length, 1);
    assert.match(M.validateWorkflow(base({ steps: [] }), ctx)[0].message, /at least one action/);
  });
  it('catches missing / deleted templates and empty fields', () => {
    assert.match(M.validateWorkflow(base({ steps: [M.createStep('send_sms')] }), ctx)[0].message, /choose a message/);
    assert.match(M.validateWorkflow(base({ steps: [{ ...sms(), config: { template_id: 'gone' } }] }), ctx)[0].message, /no longer exists/);
    assert.match(M.validateWorkflow(base({ steps: [M.createStep('add_tag')] }), ctx)[0].message, /enter a tag/);
    assert.match(M.validateWorkflow(base({ steps: [M.createStep('create_task')] }), ctx)[0].message, /title/);
    assert.match(M.validateWorkflow(base({ steps: [M.createStep('custom_webhook')] }), ctx)[0].message, /https/);
  });
  it('validates waits and if/else branches (also nested)', () => {
    const w = { ...M.createStep('wait'), config: { amount: 0, unit: 'days' } };
    assert.match(M.validateWorkflow(base({ steps: [w] }), ctx)[0].message, /greater than 0/);
    const ie = M.createStep('if_else'); // default branch has an empty tag condition
    assert.match(M.validateWorkflow(base({ steps: [ie] }), ctx).map((i) => i.message).join(' '), /enter a value/);
    const nested = M.insertStep([ie], { parentId: ie.id, slot: 'else' }, M.createStep('add_tag'));
    assert.ok(M.validateWorkflow(base({ steps: nested }), ctx).some((i) => /enter a tag/.test(i.message)));
  });
  it('required trigger config (field changed) is enforced', () => {
    assert.match(M.validateWorkflow(base({ triggers: [M.createTrigger('contact_field_changed')] }), ctx)[0].message, /choose a field/);
  });
  it('inbound webhook gets a unique secret and a well-formed URL', () => {
    const a = M.createTrigger('inbound_webhook'); const b = M.createTrigger('inbound_webhook');
    assert.match(a.config.webhook_secret, /^[0-9a-f]{36}$/);
    assert.notEqual(a.config.webhook_secret, b.config.webhook_secret);
    assert.equal(M.buildWebhookUrl('https://x.net/', 'wf1', 's3'), 'https://x.net/automationWebhook/wf1/s3');
  });
  it('every starter template is valid once its message / email is chosen', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const body = t.build();
      const fill = (list) => list.map((s) => {
        if (s.kind === 'if_else') return { ...s, branches: s.branches.map((b) => ({ ...b, steps: fill(b.steps) })), else_steps: fill(s.else_steps) };
        if (s.type === 'send_sms') return { ...s, config: { template_id: 't1' } };
        if (s.type === 'send_email') return { ...s, config: { template_id: 'e1' } };
        return s;
      });
      const wf = { triggers: body.triggers, steps: fill(body.steps) };
      assert.deepEqual(M.validateWorkflow(wf, ctx), [], t.id);
      // and the unfilled template is correctly refused for publishing
      if (JSON.stringify(body.steps).includes('"template_id":""')) assert.ok(M.validateWorkflow(body, ctx).length > 0, `${t.id} should need a template`);
      engine.compileProgram(body.steps); // compiles in the backend
    }
  });
});

describe('legacy workflows and saving', () => {
  const legacy = { id: 'w', status: 'active', trigger: { type: 'tag_added', config: { tag: 'x' } }, conditions: [{ field: 'contact.status', operator: 'equals', value: 'lead' }], condition_match: 'all', actions: [{ type: 'add_tag', config: { tag: 'y' } }] };
  it('upgrades to triggers + steps, keeps status, clears legacy fields', () => {
    const up = M.upgradeLegacyWorkflow(legacy);
    assert.equal(up.triggers[0].type, 'tag_added');
    assert.deepEqual(up.triggers[0].conditions, legacy.conditions); // the old workflow-level filter becomes the trigger filter
    assert.equal(up.steps[0].type, 'add_tag');
    assert.equal(up.status, 'active');
    assert.equal(up.trigger, null); assert.deepEqual(up.actions, []); assert.deepEqual(up.conditions, []);
    assert.deepEqual(up.trigger_types, ['tag_added']);
  });
  it('the engine treats the upgraded workflow like the legacy one', () => {
    const up = M.upgradeLegacyWorkflow(legacy);
    const ev = { type: 'tag_added', payload: { tag: 'x' } };
    const pass = { contact: { status: 'lead', tags: ['x'] } };
    const fail = { contact: { status: 'customer', tags: ['x'] } };
    assert.ok(engine.findMatchingTrigger(up, ev, pass));
    assert.equal(engine.findMatchingTrigger(up, ev, fail), null);
  });
  it('already-upgraded workflows are returned untouched; "inactive" shows as Draft', () => {
    const w = { triggers: [], steps: [], status: 'draft' };
    assert.equal(M.upgradeLegacyWorkflow(w), w);
    assert.equal(M.statusLabel({ status: 'inactive' }), 'Draft');
    assert.equal(M.statusLabel({ status: 'active' }), 'Published');
  });
  it('enrollment counters never display negative', () => {
    assert.equal(M.activeEnrolled({ enrolled_active: -3 }), 0);
    assert.equal(M.totalEnrolled({}), 0);
  });
});

describe('HighLevel-parity steps: validation of the newer steps', () => {
  const wfWith = (...steps) => ({ triggers: [M.createTrigger('contact_created')], steps });
  const msgs = (w, c = {}) => M.validateWorkflow(w, c).map((i) => i.message).join(' | ');
  const withCfg = (type, config) => ({ ...M.createStep(type), config: { ...M.createStep(type).config, ...config } });

  it('every catalog step the builder can add compiles and has a default that is flagged until filled in', () => {
    for (const def of Object.values(M.STEP_BY_TYPE)) {
      const step = M.createStep(def.type);
      engine.compileProgram([step]);
      if (['remove_assigned_user', 'set_dnd', 'update_appointment_status'].includes(def.type)) continue; // nothing to configure / valid default
      if (def.type === 'wait') continue; // defaults to a valid 1 day
      assert.ok(M.validateWorkflow(wfWith(step), ctx).length > 0, `${def.type} should need configuration`);
    }
  });
  it('wait modes', () => {
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('wait', { mode: 'until', until: new Date(Date.now() + 1e6).toISOString() })), ctx), []);
    assert.match(msgs(wfWith(withCfg('wait', { mode: 'until', until: '' }))), /date and time/);
    assert.match(msgs(wfWith(withCfg('wait', { mode: 'reply', amount: 0, unit: 'hours' }))), /timeout/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('wait', { mode: 'reply', amount: 3, unit: 'hours' })), ctx), []);
  });
  it('go to must point at an existing other step', () => {
    const a = withCfg('add_tag', { tag: 't' });
    const ok = withCfg('go_to', { target_step_id: a.id });
    assert.deepEqual(M.validateWorkflow(wfWith(a, ok), ctx), []);
    assert.match(msgs(wfWith(a, withCfg('go_to', { target_step_id: '' }))), /choose the step/);
    assert.match(msgs(wfWith(a, withCfg('go_to', { target_step_id: 'gone' }))), /no longer exists/);
    assert.match(msgs(wfWith({ ...ok, config: { target_step_id: ok.id } })), /no longer exists/); // jumping to itself
    // deleting the target step flags the jump
    const steps = M.removeStep([a, ok], a.id);
    assert.match(msgs(wfWith(...steps)), /no longer exists/);
  });
  it('opportunity step checks pipeline and stage against the account', () => {
    const pipes = [{ id: 'p1', stages: [{ name: 'Lead In' }, { name: 'Won' }] }];
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', stage: 'Won' })), { pipelines: pipes }), []);
    assert.match(msgs(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', stage: 'Gone' })), { pipelines: pipes }), /stage "Gone" no longer exists/);
    assert.match(msgs(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'zz' })), { pipelines: pipes }), /pipeline no longer exists/);
    assert.match(msgs(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', value: 'abc' })), { pipelines: pipes }), /must be a number/);
  });
  it('notification, assign, appointment, dnd, add/remove workflow', () => {
    assert.match(msgs(wfWith(withCfg('internal_notification', { recipients: [], subject: 's', body: 'b' }))), /at least one recipient/);
    assert.match(msgs(wfWith(withCfg('internal_notification', { recipients: ['x@y.com'], subject: 's', body: 'b' })), { staffEmails: new Set(['a@b.com']) }), /no longer belongs/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('internal_notification', { recipients: ['a@b.com'], subject: 's', body: 'b' })), { staffEmails: new Set(['a@b.com']) }), []);
    assert.match(msgs(wfWith(withCfg('assign_user', { user: '' }))), /choose a team member/);
    assert.match(msgs(wfWith(withCfg('update_appointment_status', { status: 'bogus' }))), /choose a status/);
    assert.match(msgs(wfWith(withCfg('set_dnd', { channel: 'pigeon' }))), /choose a channel/);
    assert.match(msgs(wfWith(withCfg('add_to_workflow', { workflow_id: 'w9' })), { workflowIds: new Set(['w1']) }), /no longer exists/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('remove_from_workflow', { workflow_id: 'all' })), { workflowIds: new Set() }), []);
  });
  it('time window settings are validated', () => {
    const w = (tw) => ({ ...wfWith(sms()), settings: { time_window: tw } });
    assert.deepEqual(M.validateWorkflow(w({ enabled: false, days: [] }), ctx), []);
    assert.match(msgs(w({ enabled: true, days: [], start: '09:00', end: '18:00', timezone: 'UTC' }), ctx), /at least one day/);
    assert.match(msgs(w({ enabled: true, days: [1], start: '18:00', end: '09:00', timezone: 'UTC' }), ctx), /start time must be before/);
    assert.match(msgs(w({ enabled: true, days: [1], start: '09:00', end: '18:00', timezone: 'Mars/Base' }), ctx), /valid time zone/);
    assert.deepEqual(M.validateWorkflow(w({ enabled: true, days: [1, 2], start: '09:00', end: '18:00', timezone: 'Asia/Kolkata' }), ctx), []);
  });
  it('new workflows default like HighLevel (re-entry off); upgraded old ones keep re-entry on', () => {
    assert.equal(M.emptyWorkflow({ name: 'x', subAccountId: 's' }).settings.allow_reenrollment, false);
    assert.equal(M.upgradeLegacyWorkflow({ id: 'w', trigger: { type: 'contact_created' }, actions: [] }).settings.allow_reenrollment, true);
  });
  it('the If/Else "last wait result" field exists only for If/Else and the engine can read it', () => {
    assert.ok(M.CONDITION_FIELDS.find((f) => f.value === 'workflow.last_wait_result').ifElseOnly);
    assert.ok(engine.evaluateConditions([{ field: 'workflow.last_wait_result', operator: 'equals', value: 'replied' }], 'all', { contact: {}, workflow: { last_wait_result: 'replied' } }));
  });
});

describe('trigger links in workflows', () => {
  const w = (trigger, steps) => ({ triggers: [trigger], steps });
  it('"Trigger link clicked" needs a link that still exists', () => {
    const t = M.createTrigger('trigger_link_clicked');
    assert.match(M.validateWorkflow(w(t, [sms()]), ctx).map((i) => i.message).join(' '), /choose a trigger link/);
    const ok = { ...t, config: { link_id: 'l1' } };
    assert.deepEqual(M.validateWorkflow(w(ok, [sms()]), { ...ctx, triggerLinkIds: new Set(['l1']) }), []);
    assert.match(M.validateWorkflow(w(ok, [sms()]), { ...ctx, triggerLinkIds: new Set() }).map((i) => i.message).join(' '), /no longer exists/);
  });
  it('"Wait for link click" needs a link and a timeout; the backend accepts the mode', () => {
    const step = (config) => ({ ...M.createStep('wait'), config });
    const base = [M.createTrigger('contact_created')];
    const run = (config, c = ctx) => M.validateWorkflow({ triggers: base, steps: [step(config)] }, c).map((i) => i.message).join(' ');
    assert.match(run({ mode: 'click', amount: 2, unit: 'days' }), /choose the trigger link/);
    assert.match(run({ mode: 'click', link_id: 'l1', amount: 0, unit: 'days' }), /timeout/);
    assert.equal(run({ mode: 'click', link_id: 'l1', amount: 2, unit: 'days' }, { ...ctx, triggerLinkIds: new Set(['l1']) }), '');
    assert.match(run({ mode: 'click', link_id: 'gone', amount: 2, unit: 'days' }, { ...ctx, triggerLinkIds: new Set() }), /no longer exists/);
    assert.ok(engine.computeResumeAt({ mode: 'click', link_id: 'l1', amount: 2, unit: 'days' }));
    assert.ok(engine.VALID_TRIGGERS.has('trigger_link_clicked'));
  });
});

describe('moving steps (drag and drop)', () => {
  const tag = (name) => ({ ...M.createStep('add_tag'), name, config: { tag: name } });
  const names = (steps) => steps.map((s) => s.name || s.kind);
  const A = tag('A'), B = tag('B'), C = tag('C'), D = tag('D');
  const root = (index) => ({ parentId: null, slot: 'root', index });

  it('reorders within a list; the index is that of the connector you drop on', () => {
    const steps = [A, B, C, D];
    assert.deepEqual(names(M.moveStep(steps, A.id, root(3))), ['B', 'C', 'A', 'D']); // between C and D
    assert.deepEqual(names(M.moveStep(steps, A.id, root(4))), ['B', 'C', 'D', 'A']); // very end
    assert.deepEqual(names(M.moveStep(steps, D.id, root(0))), ['D', 'A', 'B', 'C']); // very start
    assert.deepEqual(names(M.moveStep(steps, C.id, root(1))), ['A', 'C', 'B', 'D']);
    assert.deepEqual(names(M.moveStep(steps, B.id, root(0))), ['B', 'A', 'C', 'D']);
  });
  it('dropping where it already is changes nothing (and is reported as not allowed)', () => {
    const steps = [A, B, C];
    assert.equal(M.canMoveStep(steps, B.id, root(1)), false); // connector above itself
    assert.equal(M.canMoveStep(steps, B.id, root(2)), false); // connector below itself
    assert.equal(M.moveStep(steps, B.id, root(1)), steps);
    assert.equal(M.canMoveStep(steps, B.id, root(0)), true);
  });
  it('moves a step into a branch and out of it again', () => {
    const ie = M.createStep('if_else');
    let steps = [A, ie, B];
    steps = M.moveStep(steps, A.id, { parentId: ie.id, slot: ie.branches[0].id, index: 0 });
    assert.deepEqual(names(steps), ['If / Else', 'B']);
    assert.deepEqual(names(steps[0].branches[0].steps), ['A']);
    steps = M.moveStep(steps, B.id, { parentId: ie.id, slot: 'else', index: 0 });
    assert.deepEqual(names(steps[0].else_steps), ['B']);
    assert.deepEqual(names(steps), ['If / Else']);
    steps = M.moveStep(steps, A.id, root(1)); // back out, after the If/Else
    assert.deepEqual(names(steps), ['If / Else', 'A']);
    assert.equal(steps[0].branches[0].steps.length, 0);
  });
  it('moves between two branches', () => {
    const ie = { ...M.createStep('if_else') };
    ie.branches = [{ ...ie.branches[0], steps: [A, B] }, { id: 'b2', name: 'Second', match: 'all', conditions: [], steps: [C] }];
    const moved = M.moveStep([ie], A.id, { parentId: ie.id, slot: 'b2', index: 1 });
    assert.deepEqual(names(moved[0].branches[0].steps), ['B']);
    assert.deepEqual(names(moved[0].branches[1].steps), ['C', 'A']);
  });
  it('an If/Else can be moved with everything inside it, but never into itself', () => {
    const ie = M.createStep('if_else');
    const inner = M.createStep('if_else');
    const withKids = M.insertStep([ie], { parentId: ie.id, slot: ie.branches[0].id, index: 0 }, inner)[0];
    const deep = M.insertStep([withKids], { parentId: inner.id, slot: inner.branches[0].id, index: 0 }, tag('Deep'))[0];
    const steps = [A, deep, B];
    assert.equal(M.canMoveStep(steps, deep.id, { parentId: deep.id, slot: deep.branches[0].id, index: 0 }), false); // into itself
    assert.equal(M.canMoveStep(steps, deep.id, { parentId: inner.id, slot: inner.branches[0].id, index: 0 }), false); // into a descendant
    const moved = M.moveStep(steps, deep.id, root(0));
    assert.deepEqual(moved.map((s) => s.id), [deep.id, A.id, B.id]);
    assert.equal(M.countSteps(moved), M.countSteps(steps)); // nothing lost, nothing duplicated
    assert.ok(M.findStep(moved, 'Deep') === null && M.flattenSteps(moved).some((s) => s.name === 'Deep'));
  });
  it('keeps ids (so Go-to jumps survive) and never mutates the input', () => {
    const goto = { ...M.createStep('go_to'), config: { target_step_id: A.id } };
    const steps = [A, B, goto];
    const frozen = JSON.stringify(steps);
    const moved = M.moveStep(steps, A.id, root(3));
    assert.equal(JSON.stringify(steps), frozen);
    assert.deepEqual(moved.map((s) => s.id), [B.id, goto.id, A.id]);
    assert.deepEqual(M.validateWorkflow({ triggers: [M.createTrigger('contact_created')], steps: moved }, ctx), []);
  });
  it('rejects unknown steps and unknown slots', () => {
    const steps = [A, B];
    assert.equal(M.moveStep(steps, 'nope', root(0)), steps);
    assert.equal(M.moveStep(steps, A.id, { parentId: 'missing', slot: 'x', index: 0 }), steps);
  });
  it('locateStep reports the position in the same shape insertStep takes', () => {
    const ie = M.createStep('if_else');
    const steps = M.insertStep([A, ie], { parentId: ie.id, slot: 'else', index: 0 }, B);
    assert.deepEqual(M.locateStep(steps, A.id), { parentId: null, slot: 'root', index: 0 });
    assert.deepEqual(M.locateStep(steps, B.id), { parentId: ie.id, slot: 'else', index: 0 });
    assert.equal(M.locateStep(steps, 'zzz'), null);
  });
  it('a moved workflow still compiles in the backend with every step reachable', () => {
    const ie = M.createStep('if_else');
    let steps = [A, B, ie, C];
    steps = M.moveStep(steps, B.id, { parentId: ie.id, slot: ie.branches[0].id, index: 0 });
    steps = M.moveStep(steps, C.id, root(0));
    const p = engine.compileProgram(steps);
    assert.equal(Object.keys(p.nodes).length, 4);
    assert.equal(p.startId, C.id);
  });
});

describe('opportunity triggers, steps and conditions', () => {
  const wfWith = (...steps) => ({ triggers: [M.createTrigger('contact_created')], steps });
  const msgs = (w, c = {}) => M.validateWorkflow(w, c).map((i) => i.message).join(' | ');
  const withCfg = (type, config) => ({ ...M.createStep(type), config: { ...M.createStep(type).config, ...config } });
  const pipes = [{ id: 'p1', name: 'Sales', stages: [{ id: 'st1', name: 'Lead In' }, { id: 'st2', name: 'Won' }] }];

  it('new triggers and actions exist in the backend engine', () => {
    for (const t of ['opportunity_changed', 'opportunity_assigned', 'opportunity_deleted', 'opportunity_stale']) assert.ok(M.TRIGGER_BY_TYPE[t] && engine.VALID_TRIGGERS.has(t), t);
    for (const a of ['remove_opportunity', 'assign_opportunity_user', 'add_opportunity_followers', 'remove_opportunity_followers']) assert.ok(M.STEP_BY_TYPE[a] && engine.VALID_ACTIONS.has(a), a);
    assert.deepEqual(M.TRIGGER_BY_TYPE.opportunity_stage_changed.fields.map((f) => f.key), ['pipeline_id', 'from_stage', 'stage']);
    assert.ok(M.TRIGGER_BY_TYPE.opportunity_status_changed.fields.some((f) => f.key === 'pipeline_id'));
  });
  it('"what changed" choices are the field names the engine reports', () => {
    const before = { sub_account_id: 's', pipeline_id: 'p1', stage_id: 'st1', stage: 'A', status: 'open', value: 1, title: 'x', source: 'a', tags: [], close_date: null, lost_reason: null, follower_ids: [], custom_fields: { f: 1 } };
    const after = { ...before, pipeline_id: 'p2', stage_id: 'st9', stage: 'B', status: 'lost', value: 2, title: 'y', owner_id: 'u1', source: 'b', tags: ['t'], close_date: '2027-01-01', lost_reason: 'Price', follower_ids: ['u2'], custom_fields: { f: 2 } };
    const reported = engine.dealChangedFields(before, after);
    for (const o of M.OPPORTUNITY_CHANGE_FIELDS) {
      if (!o.value) continue;
      assert.ok(engine.triggerMatches({ type: 'opportunity_changed', config: { field: o.value } }, { type: 'opportunity_changed', payload: { fields: reported } }), o.value);
    }
  });
  it('opportunity condition fields are paths the engine resolves', () => {
    const octx = { opportunity: { status: 'won', stage: 'Won', stage_id: 'st2', pipeline_id: 'p1', value: 900, owner_id: 'u1', source: 'Ads', tags: ['VIP'] } };
    const sample = { 'opportunity.status': 'won', 'opportunity.pipeline': 'p1', 'opportunity.stage': 'Won', 'opportunity.value': '900', 'opportunity.owner': 'u1', 'opportunity.source': 'Ads', 'opportunity.tags': 'VIP' };
    const fields = M.CONDITION_FIELDS.filter((f) => f.value.startsWith('opportunity.'));
    assert.deepEqual(fields.map((f) => f.value).sort(), Object.keys(sample).sort());
    for (const f of fields) {
      const op = f.operators?.includes('has_tag') ? 'has_tag' : 'equals';
      assert.equal(engine.evaluateCondition({ field: f.value, operator: op, value: sample[f.value] }, octx), true, f.value);
      for (const o of M.operatorsForField(f.value)) assert.ok(engine.OPERATORS.includes(o.value));
    }
    assert.match(msgs({ triggers: [{ ...M.createTrigger('contact_created'), conditions: [{ field: 'opportunity.value', operator: 'greater_than', value: 'lots' }] }], steps: [withCfg('add_tag', { tag: 'x' })] }), /enter a number/);
  });
  it('stale opportunity needs whole days >= 1', () => {
    const stale = (days) => ({ triggers: [{ ...M.createTrigger('opportunity_stale'), config: { days } }], steps: [withCfg('add_tag', { tag: 'x' })] });
    assert.match(msgs(stale('')), /how many days/);
    assert.match(msgs(stale('0')), /how many days/);
    assert.match(msgs(stale('2.5')), /how many days/);
    assert.deepEqual(M.validateWorkflow(stale('7'), ctx), []);
  });
  it('create / update opportunity: stage by id or name; owner must be on the team', () => {
    const step = M.createStep('create_update_opportunity');
    assert.equal(step.config.v, 2);
    assert.equal(step.config.allow_backward, true);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', stage_id: 'st2', stage: 'Renamed' })), { pipelines: pipes }), []);
    assert.match(msgs(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', stage_id: 'gone', stage: '' })), { pipelines: pipes }), /stage "gone" no longer exists/);
    const staffIds = new Set(['u1']);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', owner: 'contact_owner' })), { pipelines: pipes, staffIds }), []);
    assert.match(msgs(wfWith(withCfg('create_update_opportunity', { pipeline_id: 'p1', owner: 'u9' })), { pipelines: pipes, staffIds }), /owner is no longer on the team/);
  });
  it('remove opportunity / assign owner / followers', () => {
    assert.match(msgs(wfWith(M.createStep('remove_opportunity'))), /choose a pipeline/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('remove_opportunity', { pipeline_id: 'all' })), { pipelines: pipes }), []);
    assert.match(msgs(wfWith(withCfg('remove_opportunity', { pipeline_id: 'zz' })), { pipelines: pipes }), /pipeline no longer exists/);
    assert.match(msgs(wfWith(M.createStep('assign_opportunity_user'))), /choose a team member/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('assign_opportunity_user', { user: 'contact_owner' })), ctx), []);
    assert.match(msgs(wfWith(withCfg('assign_opportunity_user', { user: 'u9' })), { staffIds: new Set(['u1']) }), /no longer on the team/);
    assert.match(msgs(wfWith(M.createStep('add_opportunity_followers'))), /at least one team member/);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('remove_opportunity_followers', { users: ['u1'], pipeline_id: 'p1' })), { pipelines: pipes }), []);
    assert.equal(M.describeStep(withCfg('assign_opportunity_user', { user: 'u1' }), { staff: { u1: 'Pat' } }), 'To Pat');
    assert.equal(M.describeStep(withCfg('remove_opportunity', { pipeline_id: 'all' })), 'In every pipeline');
    assert.equal(M.describeTrigger({ type: 'opportunity_changed', config: { field: 'value' } }), 'what changed: Value');
  });
  it('an older Create / update opportunity step converts to the new options without changing what it did', () => {
    const old = { pipeline_id: 'p1', stage: '', title: '{{full_name}}', value: '', status: 'open', allow_duplicate: false };
    const up = M.upgradeOpportunityConfig(old, pipes);
    assert.equal(up.v, 2);
    assert.equal(up.stage, 'Lead In'); // empty used to mean the first stage
    assert.equal(up.stage_id, 'st1');
    assert.equal(up.title, '');
    assert.equal(up.status, '');
    assert.equal(up.allow_backward, true);
    assert.equal(M.upgradeOpportunityConfig({ ...old, stage: 'Won', status: 'lost', title: 'Deal' }, pipes).stage_id, 'st2');
    assert.equal(M.upgradeOpportunityConfig(up, pipes), up); // already new: unchanged
  });
});
