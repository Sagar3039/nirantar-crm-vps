/**
 * Workflows sweep 2026-11-22 (docs/audit/WORKFLOWS_SWEEP_2026-11-22.md), browser side: list counters that are real,
 * Retry offered for partially failed runs, step names in logs and test results instead of raw codes.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as L from '../src/components/automation/list/workflowListModel.js';
import { STEP_BY_TYPE, TRIGGER_BY_TYPE } from '../src/components/automation/workflowModel.js';
import { canRetryRun, runStepName } from '../src/components/automation/runLabels.js';

const require = createRequire(import.meta.url);
const runner = require('../functions/src/automation/runner.js');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(path.join(__dirname, '..', rel), 'utf8');

describe('workflow list counters', () => {
  it('"Completed" is the engine\'s completed_count, not run_count (which counts failed runs too)', () => {
    // 10 finished runs: 7 completed (one of them partial), 4 with a failed step.
    const w = { enrolled_total: 12, enrolled_active: 2, run_count: 10, completed_count: 7, failed_count: 4, goal_count: 3 };
    assert.deepEqual(L.workflowCounts(w), { enrolled: 12, active: 2, completed: 7, goal: 3, failed: 4 });
  });
  it('workflows from before completed_count: run_count minus the failures counted since', () => {
    assert.equal(L.workflowCounts({ run_count: 5, failed_count: 2 }).completed, 3);
    assert.equal(L.workflowCounts({ run_count: 3 }).completed, 3);
    assert.equal(L.workflowCounts({ run_count: 1, failed_count: 4 }).completed, 0, 'never negative');
  });
  it('the engine counts completed / failed the way the list reads them', () => {
    assert.deepEqual(runner.finishCounters('success'), { completed_count: 1 });
    assert.deepEqual(runner.finishCounters('partial'), { completed_count: 1, failed_count: 1 });
    assert.deepEqual(runner.finishCounters('failed'), { failed_count: 1 });
  });
  it('sorting by Completed uses the real counter', () => {
    const ws = [
      { id: 'a', name: 'A', run_count: 50, completed_count: 1, failed_count: 49 },
      { id: 'b', name: 'B', run_count: 5, completed_count: 5 },
    ];
    assert.deepEqual(L.sortWorkflows(ws, { key: 'completed', dir: 'desc' }).map((w) => w.id), ['b', 'a']);
  });
});

describe('enrollment history', () => {
  it('Retry is offered for failed AND partially failed runs (the server retries both), never for tests', () => {
    assert.equal(canRetryRun({ status: 'failed' }), true);
    assert.equal(canRetryRun({ status: 'partial' }), true);
    assert.equal(canRetryRun({ status: 'partial', is_test: true }), false);
    assert.equal(canRetryRun({ status: 'success' }), false);
    assert.equal(canRetryRun({ status: 'waiting' }), false);
    assert.equal(canRetryRun(null), false);
  });
  it('the history table and the run drawer use that rule; the Failed total counts partial runs like the list', () => {
    const src = read('src/components/automation/RunsViews.jsx');
    assert.ok(!/r\.status === "failed" && !r\.is_test/.test(src), 'table: Retry not limited to status failed');
    assert.ok(!/run\.status === "failed" && !run\.is_test/.test(src), 'drawer: Retry not limited to status failed');
    assert.ok(src.includes('canRetryRun(r)') && src.includes('canRetryRun(run)'));
    // the Failed total is counted by the server (GET /workflow-runs/stats: status IN ('failed', 'partial'))
    assert.ok(src.includes('runStats(accountId, workflowId)'));
    const routes = read('server/src/workflows/routes.js');
    assert.ok(routes.includes("count(*) FILTER (WHERE status IN ('failed', 'partial'))::int AS failed"));
  });
});

describe('trigger catalogue', () => {
  it('every builder trigger has a backend handler and every backend trigger is offered in the builder', () => {
    const engine = require('../functions/src/automation/engine.js');
    const builder = new Set(Object.keys(TRIGGER_BY_TYPE));
    assert.deepEqual([...engine.VALID_TRIGGERS].filter((t) => !builder.has(t)), [], 'backend-only triggers');
    assert.deepEqual([...builder].filter((t) => !engine.VALID_TRIGGERS.has(t)), [], 'builder triggers without a backend');
  });
});

describe('step names in logs and test results', () => {
  const typeLabel = (t) => STEP_BY_TYPE[t]?.label || '';
  it('a stored type code ("send_sms") becomes the catalog label, never the raw code', () => {
    assert.equal(runStepName({ node_id: 'gone', kind: 'action', type: 'send_sms', name: 'send_sms' }, {}, typeLabel), 'Send SMS');
    assert.equal(runStepName({ node_id: 'gone', kind: 'action', type: 'add_tag', name: 'add_tag' }, {}, typeLabel), 'Add tag');
    assert.equal(runStepName({ node_id: 'gone', kind: 'wait', type: null, name: 'wait' }, {}, typeLabel), 'Wait');
    assert.equal(runStepName({ node_id: 'gone', kind: 'action', type: 'brand_new_type', name: 'brand_new_type' }, {}, typeLabel), 'Brand new type');
  });
  it('the step\'s current name wins; a real stored name is kept; notes read "Note"', () => {
    assert.equal(runStepName({ node_id: 's1', kind: 'action', type: 'send_sms', name: 'send_sms' }, { s1: 'Welcome text' }, typeLabel), 'Welcome text');
    assert.equal(runStepName({ node_id: 'gone', kind: 'action', type: 'send_sms', name: 'Old welcome' }, {}, typeLabel), 'Old welcome');
    assert.equal(runStepName({ kind: 'info', status: 'info', message: 'Retrying' }, {}, typeLabel), 'Note');
    assert.equal(runStepName({ kind: 'error', status: 'failed' }, {}, typeLabel), 'Error');
  });
  it('the logs, the run drawer and the real test result all use it', () => {
    const runs = read('src/components/automation/RunsViews.jsx');
    assert.equal((runs.match(/runStepName\(/g) || []).length, 2);
    assert.ok(!/step\.name \|\| stepNames\[step\.node_id\] \|\| step\.type/.test(runs));
    const builder = read('src/pages/account/AccountWorkflowBuilder.jsx');
    assert.ok(/name: runStepName\(s, stepNames/.test(builder), 'TestDialog real-run results');
  });
});
