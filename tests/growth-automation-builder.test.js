/**
 * Growth additions to the workflow builder: new triggers / actions stay in sync with the backend engine,
 * and the A/B split, formatter, goal and add-to-campaign steps validate and compile.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as M from '../src/components/automation/workflowModel.js';

const require = createRequire(import.meta.url);
const engine = require('../functions/src/automation/engine.js');

describe('growth workflow catalog', () => {
  it('lists the new triggers and the backend knows each one', () => {
    for (const t of ['form_submitted', 'email_opened', 'email_clicked', 'email_bounced', 'call_missed', 'call_completed', 'payment_received', 'invoice_paid']) {
      assert.ok(M.TRIGGER_BY_TYPE[t], `catalog lacks ${t}`);
      assert.ok(engine.VALID_TRIGGERS.has(t), `engine lacks ${t}`);
    }
    assert.ok(M.MESSAGE_CHANNELS.includes('email'), 'Customer replied covers email');
  });

  it('lists the new actions and the backend knows each one', () => {
    for (const a of ['send_review_request', 'formatter', 'goal_event', 'add_to_campaign']) {
      assert.equal(M.STEP_BY_TYPE[a]?.kind, 'action');
      assert.ok(engine.VALID_ACTIONS.has(a), `engine lacks ${a}`);
    }
  });

  it('formatter operations match the engine', () => {
    assert.deepEqual(M.FORMATTER_OPERATIONS.map((o) => o.value).sort(), [...engine.FORMATTER_OPS].sort());
  });
});

describe('A/B split step', () => {
  it('creates an if_else split node that compiles and routes by percent', () => {
    const s = { ...M.createStep('ab_split') };
    s.branches = [{ ...s.branches[0], percent: 50 }];
    assert.equal(s.kind, 'if_else');
    assert.equal(s.split, true);
    const p = engine.compileProgram([s]);
    assert.ok(p.nodes[s.id]);
    assert.equal(engine.chooseBranch(s, {}, 0.1), s.branches[0].id);
    assert.equal(engine.chooseBranch(s, {}, 0.9), 'else');
  });

  it('validates shares instead of conditions', () => {
    const blank = M.createStep('ab_split');
    const wf = { triggers: [{ id: 't', type: 'contact_created', config: {} }], steps: [blank] };
    assert.match(M.validateWorkflow(wf)[0].message, /share/);
    const s = { ...blank, branches: [{ ...blank.branches[0], percent: 50 }] };
    assert.deepEqual(M.validateWorkflow({ ...wf, steps: [s] }), []);
    const over = { ...s, branches: [{ ...s.branches[0], percent: 70 }, { id: 'b2', name: 'B', percent: 40, conditions: [], steps: [] }] };
    assert.match(M.validateWorkflow({ ...wf, steps: [over] })[0].message, /more than 100%/);
    assert.match(M.describeStep(s), /Remainder 50%/);
  });
});

describe('growth action validation', () => {
  const wf = (step) => ({ triggers: [{ id: 't', type: 'contact_created', config: {} }], steps: [step] });

  it('formatter needs input, operand and an output field', () => {
    const f = M.createStep('formatter');
    const msgs = M.validateWorkflow(wf(f)).map((i) => i.message).join(' | ');
    assert.match(msgs, /input/);
    assert.match(msgs, /Add/);
    assert.match(msgs, /save the result/);
    const ok = { ...f, config: { ...f.config, input: '{{custom_fields.score}}', operand: '1', output_field: 'custom_fields.score' } };
    assert.deepEqual(M.validateWorkflow(wf(ok)), []);
  });

  it('goal event needs a filled-in condition; add to campaign needs an existing campaign', () => {
    const g = M.createStep('goal_event');
    assert.match(M.validateWorkflow(wf(g))[0].message, /Goal event/);
    const filled = { ...g, config: { ...g.config, conditions: [{ field: 'contact.tags', operator: 'has_tag', value: 'paid' }] } };
    assert.deepEqual(M.validateWorkflow(wf(filled)), []);
    const c = { ...M.createStep('add_to_campaign'), config: { campaign_id: 'gone' } };
    assert.match(M.validateWorkflow(wf(c), { campaignIds: new Set(['x']) })[0].message, /no longer exists/);
  });

  it('review request needs a channel', () => {
    const r = M.createStep('send_review_request');
    assert.match(M.validateWorkflow(wf(r))[0].message, /SMS or email/);
    assert.deepEqual(M.validateWorkflow(wf({ ...r, config: { channel: 'email' } })), []);
  });
});
