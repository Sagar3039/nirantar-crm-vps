/**
 * Workflow builder model: step-tree operations, validation, legacy upgrade, and
 * parity with the backend engine (every trigger / action the UI can create must
 * be one the Cloud Functions understand).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as M from '../src/components/automation/workflowModel.js';
import { WORKFLOW_TEMPLATES } from '../src/components/automation/workflowTemplates.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');
// Actions added outside engine.ACTION_TYPES (functions/src/automation/actions/) - dispatched by the runner too.
const actionTypes = require('../functions/src/automation/actions/types.js');

const sms = () => ({ ...M.createStep('send_sms'), config: { template_id: 't1' } });
const ctx = { smsTemplateIds: new Set(['t1']), emailTemplateIds: new Set(['e1']) };

describe('catalog parity with backend engine', () => {
  it('every UI trigger type is a backend trigger', () => {
    for (const type of Object.keys(M.TRIGGER_BY_TYPE)) assert.ok(engine.VALID_TRIGGERS.has(type), `backend lacks trigger ${type}`);
  });
  it('every UI action type is a backend action; wait / if_else are step kinds', () => {
    for (const s of Object.values(M.STEP_BY_TYPE)) {
      if (s.kind === 'action') assert.ok(engine.VALID_ACTIONS.has(s.type) || actionTypes.EXTRA_ACTIONS.has(s.type), `backend lacks action ${s.type}`);
    }
    assert.ok(M.STEP_BY_TYPE.wait && M.STEP_BY_TYPE.if_else);
  });
  it('wait units and condition operators are accepted by the backend', () => {
    for (const u of M.WAIT_UNITS) assert.ok(engine.WAIT_UNITS[u], u);
    for (const o of M.CONDITION_OPERATORS) assert.ok(engine.OPERATORS.includes(o.value), o.value);
  });
  it('updatable fields match the backend whitelist', () => {
    assert.deepEqual(M.UPDATABLE_FIELDS.map((f) => f.value).sort(), [...actionTypes.CONTACT_WRITABLE_FIELDS].sort());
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
    assert.match(M.validateWorkflow(base({ steps: [M.createStep('send_sms')] }), ctx)[0].message, /write the message/); // new steps start in the composer
    assert.match(M.validateWorkflow(base({ steps: [{ ...M.createStep('send_sms'), config: { mode: 'template', template_id: '' } }] }), ctx)[0].message, /choose a message/);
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
    assert.equal(M.buildWebhookUrl('https://x.net/', 'wf1', 's3'), 'https://x.net/v1/hooks/workflows/wf1/s3');
  });
  it('every starter template is valid once its choices (message, email, recipients, team member, trigger link) are made', () => {
    for (const t of WORKFLOW_TEMPLATES) {
      const body = t.build();
      // the choices a recipe leaves for the person to make
      const fill = (list) => list.map((s) => {
        if (s.kind === 'if_else') return { ...s, branches: (s.branches || []).map((b) => ({ ...b, steps: fill(b.steps || []) })), else_steps: fill(s.else_steps || []) };
        if (s.type === 'send_sms') return { ...s, config: { ...s.config, template_id: 't1' } };
        if (s.type === 'send_email') return { ...s, config: { ...s.config, template_id: 'e1' } };
        if (s.type === 'internal_notification') return { ...s, config: { ...s.config, recipients: s.config?.recipients?.length ? s.config.recipients : ['a@b.com'] } };
        if (s.type === 'create_update_opportunity') return { ...s, config: { ...s.config, pipeline_id: 'p1' } };
        if (s.type === 'assign_user') return { ...s, config: { ...s.config, user: s.config?.user || 'u1' } };
        if (s.kind === 'wait' && s.config?.mode === 'click') return { ...s, config: { ...s.config, link_id: s.config.link_id || 'l1' } };
        return s;
      });
      const fillTrigger = (tr) => (tr.type === 'trigger_link_clicked' ? { ...tr, config: { ...tr.config, link_id: tr.config?.link_id || 'l1' } } : tr);
      const wf = { triggers: (body.triggers || []).map(fillTrigger), steps: fill(body.steps) };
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
      if (['remove_assigned_user', 'set_dnd', 'update_appointment_status', 'end_workflow', 'drip', 'delete_contact'].includes(def.type)) continue; // nothing to configure / valid default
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
    // an end before the start is an overnight window (22:00 - 06:00); only identical times are refused
    assert.deepEqual(M.validateWorkflow(w({ enabled: true, days: [1], start: '18:00', end: '09:00', timezone: 'UTC' }), ctx), []);
    assert.match(msgs(w({ enabled: true, days: [1], start: '09:00', end: '09:00', timezone: 'UTC' }), ctx), /can't be the same/);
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

describe('builder audit: cloning, limits, drafts, secrets, time zones, runs', () => {
  const wf = (...steps) => ({ triggers: [M.createTrigger('contact_created')], steps });
  const msgs = (w, c = ctx) => M.validateWorkflow(w, c).map((i) => i.message).join(' | ');
  const tag = (name) => ({ ...M.createStep('add_tag'), name, config: { tag: name } });

  it('cloneSteps gives fresh ids and re-points Go-to jumps inside the copy', () => {
    const a = tag('a');
    const jump = { ...M.createStep('go_to'), config: { target_step_id: a.id } };
    const outside = tag('outside');
    const toOutside = { ...M.createStep('go_to'), config: { target_step_id: outside.id } };
    const ie = M.createStep('if_else');
    ie.branches[0].steps = [a, jump, toOutside];
    const [copy] = M.cloneSteps([ie]);
    const [ca, cj, co] = copy.branches[0].steps;
    assert.notEqual(ca.id, a.id);
    assert.equal(cj.config.target_step_id, ca.id); // jumps to the copied step, not the original
    assert.equal(co.config.target_step_id, outside.id); // a jump out of the copied set keeps its target
    assert.equal(ie.branches[0].steps[1].config.target_step_id, a.id); // the original is untouched
    // a whole workflow (Duplicate workflow): a loop back to an earlier root step follows the copy
    const first = tag('first');
    const loop = { ...M.createStep('go_to'), config: { target_step_id: first.id } };
    const steps = M.cloneSteps([first, loop]);
    assert.equal(steps[1].config.target_step_id, steps[0].id);
    assert.deepEqual(M.validateWorkflow(wf(...steps), ctx), []);
    engine.compileProgram(steps);
  });
  it('cloneStep tolerates an If / Else saved without an else path or branch steps', () => {
    const broken = { id: 'x', kind: 'if_else', name: 'Old', branches: [{ id: 'b', name: 'B', conditions: [] }] };
    const copy = M.cloneStep(broken);
    assert.deepEqual(copy.else_steps, []);
    assert.deepEqual(copy.branches[0].steps, []);
    assert.notEqual(copy.branches[0].id, 'b');
    assert.equal(M.countSteps([broken]), 1);
    assert.equal(M.cloneStep({ id: 'y', kind: 'if_else' }).branches.length, 0);
  });
  it('cloneTriggers gives fresh ids and a new webhook secret', () => {
    const hook = M.createTrigger('inbound_webhook');
    const [copy] = M.cloneTriggers([hook]);
    assert.notEqual(copy.id, hook.id);
    assert.notEqual(copy.config.webhook_secret, hook.config.webhook_secret);
  });
  it('more than 200 steps is an issue', () => {
    const many = Array.from({ length: 201 }, (_, i) => tag(`t${i}`));
    assert.match(msgs(wf(...many)), /limit is 200/);
    assert.doesNotMatch(msgs(wf(...many.slice(0, 200))), /limit is 200/);
  });
  it('waits longer than 365 days are refused', () => {
    const wait = (config) => ({ ...M.createStep('wait'), config });
    assert.match(msgs(wf(wait({ mode: 'duration', amount: 366, unit: 'days' }))), /365 days/);
    assert.match(msgs(wf(wait({ mode: 'duration', amount: 53, unit: 'weeks' }))), /365 days/);
    assert.deepEqual(M.validateWorkflow(wf(wait({ mode: 'duration', amount: 52, unit: 'weeks' })), ctx), []);
    assert.match(msgs(wf(wait({ mode: 'reply', amount: 400, unit: 'days' }))), /365 days/);
    assert.match(msgs(wf(wait({ mode: 'event_time', anchor: 'appointment', direction: 'before', amount: 9000, unit: 'hours' }))), /365 days/);
    assert.match(msgs(wf(wait({ mode: 'until', until: new Date(Date.now() + 400 * 86400000).toISOString() }))), /within the next 365 days/);
  });
  it('webhook URLs may be http or https, and the message says so', () => {
    const hook = (url) => ({ ...M.createStep('custom_webhook'), config: { method: 'POST', url, headers: [] } });
    assert.deepEqual(M.validateWorkflow(wf(hook('http://example.com/x')), ctx), []);
    assert.match(msgs(wf(hook('ftp://example.com'))), /http:\/\/ or https:\/\//);
  });
  it('overnight time windows', () => {
    assert.ok(M.timeWindowHoursValid({ start: '22:00', end: '06:00' }));
    assert.ok(M.isOvernightWindow({ start: '22:00', end: '06:00' }));
    assert.ok(!M.isOvernightWindow({ start: '09:00', end: '18:00' }));
    assert.ok(!M.timeWindowHoursValid({ start: '09:00', end: '09:00' }));
    assert.ok(!M.timeWindowHoursValid({ start: '9am', end: '18:00' }));
    const w = { ...wf(sms()), settings: { time_window: { enabled: true, days: [1, 2], start: '22:00', end: '06:00', timezone: 'Asia/Kolkata' } } };
    assert.deepEqual(M.validateWorkflow(w, ctx), []);
  });
  it('the inbound webhook secret is not required by the validator (the server issues it)', () => {
    const t = M.createTrigger('inbound_webhook');
    delete t.config.webhook_secret;
    assert.deepEqual(M.validateWorkflow({ triggers: [t], steps: [sms()] }, ctx), []);
  });
  it('versions never keep webhook secrets; restoring keeps the current one', () => {
    const current = M.createTrigger('inbound_webhook');
    const old = { ...current, config: { webhook_secret: 'old-secret' } };
    assert.equal(M.stripWebhookSecrets([old])[0].config.webhook_secret, undefined);
    assert.equal(M.keepWebhookSecrets([old], [current], { restore: true })[0].config.webhook_secret, current.config.webhook_secret);
    // a version whose trigger id differs still gets the current URL; without a current one a fresh secret is made
    const other = { ...old, id: 'trg_other' };
    assert.equal(M.keepWebhookSecrets([other], [current], { restore: true })[0].config.webhook_secret, current.config.webhook_secret);
    assert.match(M.keepWebhookSecrets([other], [], { restore: true })[0].config.webhook_secret, /^[0-9a-f]{36}$/);
    // saving: a secret rotated on the server meanwhile wins over the copy loaded in the browser
    const rotated = { ...current, config: { webhook_secret: 'rotated-on-server' } };
    assert.equal(M.keepWebhookSecrets([current], [rotated])[0].config.webhook_secret, 'rotated-on-server');
    // ... unless it was rotated in this browser later (servers without getWorkflowWebhookUrl)
    const local = { ...current, config: { webhook_secret: 'rotated-here', webhook_secret_rotated_at: '2026-01-02T00:00:00.000Z' } };
    assert.equal(M.keepWebhookSecrets([local], [rotated])[0].config.webhook_secret, 'rotated-here');
    const tag1 = M.createTrigger('tag_added');
    assert.equal(M.keepWebhookSecrets([tag1], [rotated])[0], tag1);
  });
  it('draft vs live: sameContent ignores key order; applyDraft shows the draft', () => {
    const steps = [tag('a')];
    const a = { triggers: [], steps, settings: { allow_reenrollment: true, stop_on_response: false } };
    const b = { steps: JSON.parse(JSON.stringify(steps)), settings: { stop_on_response: false, allow_reenrollment: true }, triggers: [], notes: [] };
    assert.ok(M.sameContent(a, b));
    assert.ok(!M.sameContent(a, { ...b, notes: [{ id: 'n', x: 0, y: 0, text: 'hi', color: 'yellow' }] }));
    const doc = { status: 'active', name: 'Live', steps, triggers: [], settings: {}, draft: { steps: [], triggers: [], settings: { stop_on_response: true }, updated_at: 'x' } };
    const working = M.applyDraft(doc);
    assert.deepEqual(working.steps, []);
    assert.equal(working.settings.stop_on_response, true);
    assert.equal(working.name, 'Live');
    assert.equal(M.applyDraft({ steps }).steps, steps);
    assert.ok(M.hasSavedDraft(doc));
    assert.ok(!M.hasSavedDraft({ draft: null }));
  });
  it('team members resolve by uid, email or (older steps) name', () => {
    const staff = [{ id: 'u1', email: 'pat@x.com', name: 'Pat Lee', label: 'Pat' }];
    assert.equal(M.resolveStaffMember('u1', staff).id, 'u1');
    assert.equal(M.resolveStaffMember('PAT@x.com', staff).id, 'u1');
    assert.equal(M.resolveStaffMember('Pat Lee', staff).id, 'u1');
    assert.equal(M.resolveStaffMember('Someone', staff), null);
    const step = { ...M.createStep('assign_user'), config: { user: 'Pat Lee' } };
    assert.equal(M.describeStep(step, { staff: { u1: 'Pat' }, staffAlias: { 'pat lee': 'Pat' } }), 'Pat');
    assert.equal(M.describeStep({ ...step, config: { user: 'u1' } }, { staff: { u1: 'Pat' } }), 'Pat');
    const assigned = M.CONDITION_FIELDS.find((f) => f.value === 'contact.assigned_to');
    assert.equal(assigned.optionsFrom, 'staff');
    assert.ok(engine.evaluateConditions([{ field: 'contact.assigned_to', operator: 'equals', value: 'u1' }], 'all', { contact: { assigned_to: 'u1' } }));
  });
  it('wall-clock times in the sub-account time zone', () => {
    assert.equal(M.zonedLocalToIso('2026-03-01T09:30', 'Asia/Kolkata'), '2026-03-01T04:00:00.000Z');
    assert.equal(M.zonedLocalToIso('2026-07-01T09:30', 'America/New_York'), '2026-07-01T13:30:00.000Z'); // daylight saving
    assert.equal(M.zonedLocalToIso('2026-01-15T09:30', 'America/New_York'), '2026-01-15T14:30:00.000Z');
    assert.equal(M.isoToZonedLocal('2026-03-01T04:00:00.000Z', 'Asia/Kolkata'), '2026-03-01T09:30');
    assert.equal(M.zonedLocalToIso('', 'UTC'), '');
    assert.equal(M.defaultSettings('Asia/Kolkata').time_window.timezone, 'Asia/Kolkata');
    assert.equal(M.defaultSettings('Not/AZone').time_window.timezone, M.browserTimeZone());
  });
  it('step counts from runs: waiting at a step vs gone through it', () => {
    const runs = [
      { status: 'waiting', current_node_id: 'c', steps: [{ node_id: 'a', status: 'success' }, { node_id: 'w', status: 'waiting' }] },
      { status: 'success', steps: [{ node_id: 'a', status: 'success' }, { node_id: 'w', status: 'waiting' }, { node_id: 'c', status: 'success' }] },
      { status: 'success', is_test: true, steps: [{ node_id: 'a', status: 'success' }] },
      { status: 'success', steps: [{ node_id: 'a', status: 'success' }, { node_id: 'a', status: 'success' }] }, // a go-to loop counts once
    ];
    const c = M.stepRunCounts(runs);
    assert.deepEqual(c.a, { waiting: 0, passed: 3 });
    assert.deepEqual(c.w, { waiting: 1, passed: 1 });
    assert.deepEqual(c.c, { waiting: 0, passed: 1 });
  });
  it('imported references that could not be re-linked ("missing:") and dead trigger filters are issues', () => {
    const t = { ...M.createTrigger('opportunity_created'), config: { pipeline_id: 'missing:pipeline:Sales' } };
    const step = { ...tag('x'), config: { tag: 'x', note: 'missing:custom_field:Score' } };
    const ie = M.createStep('if_else');
    ie.branches[0].conditions = [{ field: 'opportunity.pipeline', operator: 'equals', value: 'missing:pipeline:Sales' }];
    const all = msgs({ triggers: [t], steps: [step, ie] }, { ...ctx, pipelines: [{ id: 'p1', stages: [] }] });
    assert.match(all, /Pipeline “Sales” was not found in this sub-account - choose it again/);
    assert.match(all, /Custom field “Score” was not found/);
    assert.doesNotMatch(all, /the selected pipeline no longer exists/); // the missing marker is reported once, not twice
    assert.ok(M.isMissingReference('missing:form:Contact us'));
    // a filter that points at a pipeline / form / campaign that was deleted
    const gonePipeline = { ...M.createTrigger('opportunity_created'), config: { pipeline_id: 'p9' } };
    assert.match(msgs({ triggers: [gonePipeline], steps: [sms()] }, { ...ctx, pipelines: [{ id: 'p1', stages: [] }] }), /Opportunity created: the selected pipeline no longer exists/);
    const goneForm = { ...M.createTrigger('form_submitted'), config: { form_id: 'f9' } };
    assert.match(msgs({ triggers: [goneForm], steps: [sms()] }, { ...ctx, formIds: new Set(['f1']) }), /the selected form no longer exists/);
    assert.deepEqual(M.validateWorkflow({ triggers: [goneForm], steps: [sms()] }, ctx), []); // no form list: not judged
    const goneCampaign = { ...M.createTrigger('email_opened'), config: { campaign_id: 'c9' } };
    assert.match(msgs({ triggers: [goneCampaign], steps: [sms()] }, { ...ctx, campaignIds: new Set(['c1']) }), /the selected campaign no longer exists/);
  });
  it('run source labels', () => {
    assert.equal(M.runSourceLabel({ trigger_type: 'manual_test' }), 'Test run');
    assert.equal(M.runSourceLabel({ trigger_type: 'manual_bulk_enroll', trigger_payload: { source: 'conversations_bulk' } }), 'Added from Conversations');
    assert.equal(M.runSourceLabel({ trigger_type: 'manual_bulk_enroll', trigger_payload: { source: 'pipeline' } }), 'Added from Opportunities');
    assert.equal(M.runSourceLabel({ trigger_type: 'manual_bulk_enroll', source: 'builder' }), 'Added in the workflow builder');
    assert.match(M.runSourceLabel({ trigger_type: 'added_from_workflow', trigger_payload: { from_workflow_name: 'Nurture' } }), /Added by workflow .Nurture./);
    assert.equal(M.runSourceLabel({ trigger_type: 'tag_added' }), 'Contact tag added');
    assert.equal(M.runSourceKey({ trigger_type: 'tag_added', source: 'trigger' }), 'tag_added');
    assert.equal(M.runSourceKey({ trigger_type: 'manual_bulk_enroll', trigger_payload: { source: 'import' } }), 'source:import');
  });
});

describe('GoHighLevel-parity triggers, conditions, goals and run labels', async () => {
  const L = await import('../src/components/automation/runLabels.js');
  const msgs = (w, c = ctx) => M.validateWorkflow(w, c).map((i) => i.message).join(' | ');
  const withTrigger = (type, config) => ({ triggers: [{ ...M.createTrigger(type), config: { ...M.createTrigger(type).config, ...config } }], steps: [sms()] });

  it('every new trigger is a backend trigger, in its group, with an icon', () => {
    const fresh = ['contact_assigned', 'custom_date_reminder', 'note_added', 'note_changed', 'task_due_reminder', 'survey_submitted', 'invoice_sent', 'invoice_overdue',
      'order_submitted', 'payment_refunded', 'subscription_created', 'subscription_cancelled', 'membership_access_granted', 'membership_access_revoked', 'review_received', 'scheduler'];
    for (const type of fresh) {
      assert.ok(M.TRIGGER_BY_TYPE[type], `catalog lacks ${type}`);
      assert.ok(engine.VALID_TRIGGERS.has(type), `backend lacks ${type}`);
      assert.ok(M.TRIGGER_BY_TYPE[type].icon && M.TRIGGER_BY_TYPE[type].desc, type);
    }
    assert.ok(M.TRIGGER_CATALOG.find((g) => g.group === 'Contact').items.some((t) => t.type === 'note_added'), 'merged into the existing group');
    assert.ok(M.TRIGGER_CATALOG.some((g) => g.group === 'Memberships'));
  });

  it('new triggers start with sensible defaults; old trigger types keep an empty config', () => {
    assert.deepEqual(M.createTrigger('scheduler').config, { frequency: 'daily', time: '09:00', audience: 'tag', tag: '', max_contacts: 500 });
    assert.deepEqual(M.createTrigger('custom_date_reminder').config, { offset_days: 0, direction: 'before', time: '09:00' });
    assert.equal(M.createTrigger('inbound_message_received').config.exclude_opt_out, true);
    assert.deepEqual(M.createTrigger('tag_added').config, {});
    const a = M.createTrigger('scheduler');
    a.config.tag = 'x';
    assert.equal(M.createTrigger('scheduler').config.tag, '', 'defaults are copied, not shared');
  });

  it('trigger filters exposed in the builder are the keys the engine reads', () => {
    const keys = (type) => M.TRIGGER_BY_TYPE[type].fields.map((f) => f.key);
    for (const t of ['email_opened', 'email_clicked', 'email_bounced']) assert.deepEqual(keys(t), ['campaign_id', 'workflow_id', 'source']);
    assert.deepEqual(keys('appointment_created'), ['calendar_id', 'appointment_type']);
    assert.deepEqual(keys('appointment_status_changed'), ['status', 'calendar_id', 'appointment_type']);
    assert.deepEqual(keys('inbound_message_received'), ['channel', 'keywords', 'intent', 'exclude_opt_out']);
    assert.deepEqual(keys('form_submitted'), ['form_id', 'answer_field']);
    assert.deepEqual(keys('birthday_reminder'), ['days_before', 'time']);
    assert.deepEqual(keys('inbound_webhook'), ['mapping']);
    assert.ok(keys('payment_received').includes('max_amount'));
    // each filter actually filters on the backend
    const ev = { type: 'email_opened', payload: { source: 'bulk', workflow_id: '' } };
    assert.ok(!engine.triggerMatches({ type: 'email_opened', config: { source: 'workflow' } }, ev));
    const intents = M.TRIGGER_BY_TYPE.inbound_message_received.fields.find((f) => f.key === 'intent').options.map((o) => o.value);
    assert.deepEqual(intents, ['', 'yes', 'no', 'stop']);
    for (const i of intents.filter(Boolean)) assert.equal(engine.classifyReplyIntent({ yes: 'yes', no: 'no', stop: 'stop' }[i]), i);
  });

  it('validation of the new trigger settings', () => {
    assert.match(msgs(withTrigger('scheduler', { tag: '' })), /Scheduler \(recurring\): enter the tag/);
    assert.match(msgs(withTrigger('scheduler', { frequency: 'weekly', weekdays: [], tag: 'x' })), /choose at least one day of the week/);
    assert.match(msgs(withTrigger('scheduler', { frequency: 'monthly', month_day: 40, tag: 'x' })), /day of the month/);
    assert.match(msgs(withTrigger('scheduler', { audience: 'smart_list' })), /choose a smart list/);
    assert.match(msgs(withTrigger('scheduler', { tag: 'x', max_contacts: 9000 })), /between 1 and 5,000 contacts/);
    assert.match(msgs(withTrigger('scheduler', { tag: 'x', time: '25:00' })), /choose a time of day/);
    assert.equal(msgs(withTrigger('scheduler', { tag: 'vip' })), '');
    assert.equal(msgs(withTrigger('scheduler', { frequency: 'weekly', weekdays: [1, 3], tag: 'vip' })), '');
    assert.match(msgs(withTrigger('custom_date_reminder', {})), /Custom date reminder: choose a date field/);
    assert.match(msgs(withTrigger('custom_date_reminder', { field: 'date_of_birth', offset_days: 400 })), /0 to 365/);
    assert.equal(msgs(withTrigger('custom_date_reminder', { field: 'custom_fields.renew', offset_days: 7, direction: 'after' })), '');
    assert.match(msgs(withTrigger('birthday_reminder', { days_before: 45 })), /0 to 30/);
    assert.match(msgs(withTrigger('task_due_reminder', { amount: '', unit: 'hours' })), /how long before the due time/);
    assert.match(msgs(withTrigger('task_due_reminder', { amount: 1, unit: 'weeks' })), /minutes, hours or days/);
    assert.match(msgs(withTrigger('invoice_overdue', { days: 0 })), /days past the due date/);
    assert.match(msgs(withTrigger('payment_received', { min_amount: '50', max_amount: '10' })), /minimum amount is more than the maximum/);
    assert.match(msgs(withTrigger('order_submitted', { min_amount: '-1' })), /amounts must be numbers/);
    assert.match(msgs(withTrigger('review_received', { min_rating: '4', max_rating: '2' })), /lowest rating is higher/);
    assert.match(msgs(withTrigger('form_submitted', { form_id: 'f1', answer_field: 'q1' })), /enter the answer to look for/);
    assert.equal(msgs(withTrigger('form_submitted', { form_id: 'f1', answer_field: 'q1', answer_operator: 'is_not_empty' })), '');
    assert.match(msgs(withTrigger('inbound_webhook', { mapping: [{ key: 'lead.email', field: '' }] })), /every mapped field needs/);
    assert.match(msgs(withTrigger('inbound_webhook', { match_key: 'id' })), /external id/);
    assert.equal(msgs(withTrigger('inbound_webhook', { mapping: [{ key: 'lead.email', field: 'email' }], match_key: 'id', match_field: 'custom_fields.ext' })), '');
  });

  it('describeTrigger reads the new settings in plain words', () => {
    assert.match(M.describeTrigger({ type: 'scheduler', config: { frequency: 'weekly', weekdays: [4, 1], time: '08:30', audience: 'tag', tag: 'vip' } }), /Every Mon, Thu at 08:30 · contacts: tag “vip”/);
    assert.match(M.describeTrigger({ type: 'inbound_webhook', config: { mapping: [{ key: 'a', field: 'email' }] } }), /1 mapped/);
    assert.match(M.describeTrigger({ type: 'email_opened', config: { workflow_id: 'w1', source: 'workflow' } }, { workflows: { w1: 'Nurture' } }), /Nurture.*Workflow emails/);
    assert.match(M.describeTrigger({ type: 'inbound_message_received', config: { exclude_opt_out: true, intent: 'yes' } }), /reply type: Yes-like/);
  });

  it('conditions: nested groups validate (depth, empty groups), typed values, old rows unchanged', () => {
    const row = (field, operator, value) => ({ field, operator, value });
    const ifElse = (conditions) => { const s = M.createStep('if_else'); s.branches[0].conditions = conditions; return s; };
    const w = (conditions) => ({ triggers: [M.createTrigger('contact_created')], steps: [ifElse(conditions)] });
    assert.equal(msgs(w([{ kind: 'group', match: 'any', conditions: [row('contact.tags', 'has_tag', 'a'), row('contact.tags', 'has_tag', 'b')] }])), '', 'a branch with only a group is fine');
    assert.equal(msgs(w([{ kind: 'group', conditions: [{ kind: 'group', conditions: [row('contact.email', 'is_empty', '')] }] }])), '', 'group in a group');
    assert.match(msgs(w([{ kind: 'group', conditions: [{ kind: 'group', conditions: [{ kind: 'group', conditions: [row('contact.email', 'is_empty', '')] }] }] }])), /nested 2 levels deep/);
    assert.match(msgs(w([row('contact.tags', 'has_tag', 'a'), { kind: 'group', conditions: [] }])), /condition group is empty/);
    assert.match(msgs(w([{ kind: 'group', conditions: [] }])), /needs at least one condition/);
    assert.match(msgs(w([row('contact.date_of_birth', 'date_before', 'soon')])), /choose a date/);
    assert.equal(msgs(w([row('contact.date_of_birth', 'date_before', '2000-01-01')])), '');
    assert.equal(msgs(w([row('contact.date_added', 'date_on', 'today')])), '');
    assert.match(msgs(w([row('contact.date_added', 'within_last_days', '1.5')])), /whole number of days/);
    assert.match(msgs(w([row('contact.custom_fields.score', 'greater_or_equal', 'ten')])), /enter a number/);
    assert.equal(msgs(w([row('contact.workflows', 'is_in_workflow', 'any')])), '');
    assert.equal(msgs(w([row('contact.tags', 'has_tag', 'vip')])), '', 'old flat rows');
    // the builder and the engine agree on which entries count
    const sample = [row('a.b', 'equals', 'x'), { kind: 'group', conditions: [] }, { kind: 'group', conditions: [{ kind: 'group', conditions: [row('a.b', 'is_empty', '')] }] }, { field: 'a.b' }];
    assert.equal(M.realConditions(sample).length, engine.realConditions(sample).length);
    assert.equal(M.MAX_CONDITION_DEPTH, engine.MAX_CONDITION_DEPTH);
    assert.deepEqual(M.conditionRows(sample).map((c) => c.operator), ['equals', 'is_empty', undefined]);
  });

  it('operators follow the field type (custom date / number fields, dates, workflows, appointments)', () => {
    const ops = (field, cf) => M.operatorsForField(field, cf).map((o) => o.value);
    assert.deepEqual(ops('contact.custom_fields.r', [{ id: 'r', name: 'Renewal', type: 'date' }]).sort(), [...M.DATE_CONDITION_OPERATORS].sort());
    assert.ok(ops('contact.custom_fields.s', [{ id: 's', name: 'Score', type: 'number' }]).includes('greater_or_equal'));
    assert.ok(ops('contact.custom_fields.t', [{ id: 't', name: 'Note' }]).includes('contains'), 'text custom fields: text operators');
    assert.ok(ops('contact.custom_fields.t').includes('contains'), 'no type info: text operators (as before)');
    assert.deepEqual(ops('contact.workflows'), ['is_in_workflow', 'not_in_workflow']);
    assert.ok(ops('appointment.start_time').includes('within_next_days'));
    assert.deepEqual(M.conditionFieldDef('appointment.calendar').optionsFrom, 'calendars');
    for (const f of M.CONDITION_FIELDS) for (const op of f.operators || []) assert.ok(engine.OPERATORS.includes(op), `${f.value}: ${op}`);
  });

  it('goal events: catalog matches the engine; event goals need no conditions', () => {
    assert.deepEqual(M.GOAL_EVENT_OPTIONS.map((g) => g.value).filter((v) => v !== 'conditions').sort(), Object.keys(engine.GOAL_EVENT_TYPES).sort());
    for (const g of M.GOAL_EVENT_OPTIONS.filter((x) => x.value !== 'conditions')) assert.deepEqual(g.filters.map((f) => f.key), engine.GOAL_EVENT_TYPES[g.value].filters, g.value);
    const goal = (config) => ({ triggers: [M.createTrigger('contact_created')], steps: [{ ...M.createStep('goal_event'), config: { ...M.createStep('goal_event').config, ...config } }] });
    assert.equal(msgs(goal({ goal_type: 'tag_added', tag: 'paid', conditions: [] })), '');
    assert.match(msgs(goal({ goal_type: 'nonsense', conditions: [] })), /Goal event: choose what reaches the goal/);
    assert.match(msgs(goal({ goal_type: 'email_opened', workflow_id: 'gone', conditions: [] }), { ...ctx, workflowIds: new Set(['w1']) }), /the selected workflow no longer exists/);
    assert.match(msgs(goal({ conditions: [] })), /add the condition that means the goal is reached/, 'classic goals still need a condition');
    assert.equal(msgs(goal({ conditions: [{ kind: 'group', match: 'any', conditions: [{ field: 'contact.tags', operator: 'has_tag', value: 'x' }] }] })), '');
  });

  it('run labels: retrying steps, notes, failures fixed by a retry, queued / retry / appointment waits', () => {
    assert.deepEqual(L.stepStatus({ status: 'retrying' }), { label: 'Retrying', tone: 'waiting' });
    assert.deepEqual(L.stepStatus({ status: 'info' }), { label: 'Note', tone: 'skipped' });
    assert.deepEqual(L.stepStatus({ status: 'failed', superseded: true }), { label: 'Fixed by retry', tone: 'skipped' });
    assert.deepEqual(L.stepStatus({ status: 'failed' }), { label: 'Failed', tone: 'failed' });
    assert.deepEqual(L.stepDetailLines({ status: 'retrying', attempts: 2, retry_at: 'T' }, (v) => `<${v}>`), ['Next try <T> · attempt 2 of 5']);
    assert.deepEqual(L.stepDetailLines({ status: 'success', attempts: 3 }), ['3 attempts']);
    assert.match(L.stepDetailLines({ status: 'failed', superseded: true }).join(), /later retry of this step succeeded/);
    assert.ok(L.STEP_STATUS_FILTERS.includes('retrying') && L.STEP_STATUS_FILTERS.includes('info'));
    assert.deepEqual(L.runStateNotes({ status: 'success', queued: true }), []);
    assert.match(L.runStateNotes({ status: 'waiting', queued: true }).join(), /Queued/);
    assert.match(L.runStateNotes({ status: 'waiting', retry: { node_id: 's', attempts: 3 } }).join(), /attempt 3/);
    assert.match(L.runStateNotes({ status: 'waiting', wait_anchor: { type: 'appointment', amount: 1, unit: 'days', direction: 'before', target: 'T', if_cancelled: 'stop' } }, (v) => v).join(), /1 day before the appointment \(T\); moves if the appointment is rescheduled, stops if it is cancelled/);
    assert.equal(L.runSourceNote({ source: 'workflow' }), 'from a workflow email');
  });

  it('dry-run outcome labels cover every outcome the server returns', () => {
    const expected = { would_run: 'success', would_fail: 'failed', no_change: 'skipped', wait: 'waiting', continue: 'success', branch: 'success', jump: 'success', would_end: 'stopped', stop: 'stopped' };
    for (const [outcome, tone] of Object.entries(expected)) {
      const o = L.dryRunOutcome(outcome);
      assert.equal(o.tone, tone, outcome);
      assert.ok(o.label && !o.label.includes('_'), outcome);
    }
    assert.equal(L.dryRunOutcome('blocked_by_dnd').tone, 'skipped', 'unknown outcomes are guessed');
    assert.equal(L.dryRunOutcome('').label, '');
  });
});

describe('actions & flow control (GoHighLevel parity): composer, new actions, waits', () => {
  const wfWith = (...steps) => ({ triggers: [M.createTrigger('contact_created')], steps });
  const msgs = (w, c = {}) => M.validateWorkflow(w, c).map((i) => i.message).join(' | ');
  const withCfg = (type, config) => ({ ...M.createStep(type), config: { ...M.createStep(type).config, ...config } });
  it('inline vs template messages follow the backend rule (old steps keep their template)', () => {
    assert.equal(M.isInlineMessage({ template_id: 't1' }), false);
    assert.equal(M.isInlineMessage({ body: 'hi' }), true);
    assert.equal(M.isInlineMessage({ mode: 'inline', body: '' }), true);
    assert.equal(M.isInlineMessage({ mode: 'template', body: 'hi' }), false);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('send_sms', { body: 'Hi {{first_name}}' })), ctx), []);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('send_whatsapp', { body: '', attachments: [{ media_id: 'm1', size: 1 }] })), ctx), [], 'a picture message needs no text');
    assert.match(msgs(wfWith(withCfg('send_email', { subject: '', body: 'x' }))), /enter the subject/);
    assert.match(msgs(wfWith(withCfg('send_email', { subject: 's', body: 'b', attachments: [{ media_id: 'a', size: 11 * 1024 * 1024 }] }))), /10 MB/);
    assert.match(M.describeStep(withCfg('send_sms', { body: 'Hello there' })), /Hello there/);
    assert.match(M.describeStep(withCfg('send_email', { subject: 'Welcome' })), /Welcome/);
  });
  it('new actions validate their settings and describe themselves', () => {
    const cases = [
      ['update_custom_value', { custom_value_id: '' }, /choose the custom value/],
      ['ai_generate', { prompt: '' }, /write the prompt/],
      ['slack_message', { webhook_url: 'https://example.com/x', text: 'x' }, /incoming webhook URL/],
      ['google_sheets_row', { script_url: 'https://script.google.com/macros/s/abc/exec', columns: [] }, /at least one column/],
      ['membership_access', { action: 'grant', offer_id: '' }, /choose the offer/],
      ['create_contact', { first_name: ' ' }, /a name, an email or a phone number/],
      ['find_contact', { email: '' }, /the email or phone number to look for/],
      ['send_sms', { body: 'x', attachments: Array.from({ length: 6 }, (_, i) => ({ media_id: `m${i}`, size: 1 })) }, /at most 5 files/],
      ['send_sms', { body: 'x', attachments: [{ media_id: 'a', size: 6 * 1024 * 1024 }] }, /5 MB each/],
      ['drip', { batch_size: 0 }, /batch size/],
      ['assign_user', { mode: 'round_robin', users: [] }, /rotate between/],
      ['custom_webhook', { url: 'https://x.io', body_type: 'json', body: '{"a": }' }, /not valid JSON/],
      ['update_contact_field', { field: 'email', value: 'not-an-email' }, /not a valid address/],
    ];
    for (const [type, cfg, re] of cases) assert.match(msgs(wfWith(withCfg(type, cfg))), re, type);
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('custom_webhook', { url: 'https://x.io', body_type: 'json', body: '{"n": {{custom_fields.age}}, "e": "{{email}}"}' })), ctx), [], 'merge tags in JSON are fine');
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('update_contact_field', { field: 'city', value: '', clear: true })), ctx), [], 'clearing a field');
    for (const type of ['send_whatsapp', 'end_workflow', 'copy_contact', 'update_custom_value', 'ai_generate', 'slack_message', 'google_sheets_row', 'send_otp', 'membership_access', 'send_invoice', 'drip']) {
      assert.ok(M.describeStep(M.createStep(type)), `${type} has a canvas description`);
    }
    assert.equal(M.describeStep(withCfg('drip', { batch_size: 10, interval_amount: 1, interval_unit: 'hours' })), '10 every hour');
    assert.match(M.describeStep(withCfg('assign_user', { mode: 'round_robin', users: ['a', 'b'] })), /Round robin · 2 team members/);
    assert.equal(M.STEP_BY_TYPE.copy_contact.agencyOnly, true, 'only agency owners are offered Copy contact');
    assert.deepEqual(M.validateWorkflow(wfWith(withCfg('find_contact', { email: '{{inbound.email}}' }), withCfg('create_contact', { email: 'a@x.test' }), M.createStep('delete_contact')), ctx), []);
  });
  it('steps nothing can run yet are never offered, and a saved one can not be published', () => {
    const offered = (o) => M.offeredActions(o).flatMap((g) => g.items.map((i) => i.type));
    const gone = Object.values(M.STEP_BY_TYPE).filter((d) => d.unavailable).map((d) => d.type).sort();
    assert.deepEqual(gone, ['add_to_campaign', 'copy_contact', 'send_invoice', 'send_otp']);
    for (const agencyLevel of [true, false]) for (const type of gone) assert.ok(!offered({ agencyLevel }).includes(type), type);
    for (const type of ['create_update_opportunity', 'create_contact', 'find_contact', 'delete_contact', 'update_custom_value', 'membership_access', 'send_sms', 'wait', 'if_else']) assert.ok(offered().includes(type), type);
    for (const type of gone) {
      const step = { ...withCfg(type, {}), name: 'My step' };
      assert.deepEqual(M.validateWorkflow(wfWith(step), ctx).map((i) => [i.id, i.message]), [[step.id, "My step: this step isn't available yet. Delete it to publish."]], type);
      assert.equal(M.describeStep(step), 'Not available yet');
    }
    // the ready-made workflows only use steps that are offered, and the server knows the same list
    for (const r of WORKFLOW_TEMPLATES) for (const s of M.flattenSteps(r.build('p').steps)) assert.ok(!M.isUnavailableStep(s), `${r.id}: ${s.type}`);
    const server = readFileSync(new URL('../server/src/workflows/actions.js', import.meta.url), 'utf8');
    const listed = server.slice(server.indexOf('UNAVAILABLE_STEPS = '), server.indexOf('});', server.indexOf('UNAVAILABLE_STEPS = ')));
    for (const type of gone) assert.ok(listed.includes(`.${type.toUpperCase()}]`), type);
    assert.equal(listed.match(/\]:/g).length, gone.length);
  });
  it('what a workflow needs set up: a phone number for texts and calls, the add-on for webhooks', () => {
    const needs = (...steps) => M.workflowNeeds(wfWith(...steps));
    assert.deepEqual(needs(withCfg('add_tag', { tag: 'x' })), { texts: false, calls: false, webhooks: false });
    assert.deepEqual(needs(withCfg('send_sms', { body: 'x' })), { texts: true, calls: false, webhooks: false });
    assert.equal(needs(withCfg('internal_notification', {})).texts, false);
    assert.equal(needs(withCfg('internal_notification', { channels: { sms: true } })).texts, true);
    assert.equal(needs(withCfg('send_document', { channel: 'both' })).texts, true);
    assert.deepEqual(needs(withCfg('create_task', { task_type: 'call' })), { texts: false, calls: true, webhooks: false });
    const branch = M.createStep('if_else');
    branch.else_steps = [M.createStep('custom_webhook')];
    assert.equal(needs(branch).webhooks, true);
  });
  it('wait until event / time of day: validation and descriptions', () => {
    const ev = withCfg('wait', { mode: 'event', event: 'tag_added', tag: 'vip', amount: 2, unit: 'days', on_timeout: 'goto', timeout_step_id: 'gone' });
    assert.match(msgs(wfWith(ev)), /no longer exists/);
    const target = withCfg('add_tag', { tag: 'late' });
    assert.deepEqual(M.validateWorkflow(wfWith({ ...ev, config: { ...ev.config, timeout_step_id: target.id } }, target), ctx), []);
    assert.match(msgs(wfWith(withCfg('wait', { mode: 'event', event: 'condition', conditions: [], amount: 1, unit: 'days' }))), /add the conditions/);
    assert.match(msgs(wfWith(withCfg('wait', { mode: 'event', event: 'replied', amount: 0, unit: 'days' }))), /timeout/);
    assert.match(M.describeStep({ ...ev, config: { ...ev.config, on_timeout: 'end' } }), /tag “vip” is added, up to 2 days · then end/);
    assert.match(msgs(wfWith(withCfg('wait', { mode: 'time_of_day', time: '9am' }))), /time of day/);
    assert.equal(M.describeStep(withCfg('wait', { mode: 'time_of_day', time: '09:00', days: [1, 5] })), 'Wait until 09:00 on Mon, Fri');
    assert.match(M.describeStep(withCfg('wait', { mode: 'event_time', anchor: 'appointment', amount: 1, unit: 'hours', direction: 'before', if_cancelled: 'continue' })), /continues if cancelled/);
  });
});
