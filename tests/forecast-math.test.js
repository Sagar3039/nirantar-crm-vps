import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  dealClosedAt, statusOf, resolveForecastRange, prepareStages, findStage, dealProbability, openTotals, outcomeTotals,
  stageFunnel, stageConversion, timeInStage, stageMovesByDeal, parseStageMove, lostReasonBreakdown, sourceBreakdown,
  ownerLeaderboard, createdVsWonByMonth, staleDeals, forecastReport, dealsOfPipeline, defaultPipelineOf, averageDaysToClose,
} from '../src/components/pipeline/forecast/forecastMath.js';
import { salesReport, salesByMonth } from '../src/components/marketing/reporting/reportData.js';

const iso = (y, m, d) => new Date(y, m - 1, d, 12).toISOString();
const STAGES = prepareStages([
  { id: 's3', name: 'Proposal', order: 2, probability: 60, rot_days: 10 },
  { id: 's1', name: 'New', order: 0, probability: 10, rot_days: 5 },
  { id: 's2', name: 'Contacted', order: 1, show_in_pie: false },
  { id: 's4', name: 'Hidden', order: 3, probability: 90, show_in_funnel: false },
]);

describe('dates and statuses', () => {
  it('closes on won_at / lost_at, then last_status_change, then updated_at; open deals have no close date', () => {
    assert.equal(dealClosedAt({ status: 'won', won_at: iso(2026, 3, 1), last_status_change: iso(2026, 4, 1) }).getMonth(), 2);
    assert.equal(dealClosedAt({ status: 'lost', last_status_change: iso(2026, 4, 1), created_at: iso(2026, 1, 1) }).getMonth(), 3);
    assert.equal(dealClosedAt({ status: 'abandoned', lost_at: iso(2026, 5, 1) }).getMonth(), 4);
    assert.equal(dealClosedAt({ status: 'won', updated_at: iso(2026, 6, 2), created_at: iso(2026, 1, 1) }).getMonth(), 5);
    assert.equal(dealClosedAt({ status: 'open', updated_at: iso(2026, 6, 2) }), null);
    assert.equal(statusOf({ status: 'WON' }), 'won');
    assert.equal(statusOf({ status: 'weird' }), 'open');
  });
  it('resolves this month / quarter / custom ranges', () => {
    const now = new Date(2026, 10, 16, 9);
    assert.equal(resolveForecastRange('month', {}, now).from.getTime(), new Date(2026, 10, 1).getTime());
    assert.equal(resolveForecastRange('quarter', {}, now).from.getTime(), new Date(2026, 9, 1).getTime());
    assert.equal(resolveForecastRange('year', {}, now).from.getTime(), new Date(2026, 0, 1).getTime());
    const c = resolveForecastRange('custom', { from: '2026-02-01', to: '2026-02-28' }, now);
    assert.equal(c.from.getDate(), 1);
    assert.equal(c.to.getHours(), 23);
    assert.deepEqual(resolveForecastRange('all', {}, now), { from: null, to: null });
  });
});

describe('stages', () => {
  it('sorts by order, fills probability by position, keeps chart flags', () => {
    assert.deepEqual(STAGES.map((s) => s.name), ['New', 'Contacted', 'Proposal', 'Hidden']);
    assert.equal(STAGES[1].probability, 37); // no probability: by position (10 + 80 * 1/3)
    assert.equal(STAGES[1].show_in_pie, false);
    assert.equal(STAGES[3].show_in_funnel, false);
    assert.deepEqual(prepareStages(['A', 'B']).map((s) => [s.name, s.id]), [['A', null], ['B', null]]);
  });
  it('finds stages by id first (renamed stage), then by stored name', () => {
    assert.equal(findStage({ stage_id: 's3', stage: 'Old name' }, STAGES).name, 'Proposal');
    assert.equal(findStage({ stage: 'contacted' }, STAGES).id, 's2');
    assert.equal(findStage({ stage: 'Gone' }, STAGES), null);
  });
  it('weights by the deal probability, else the stage probability (no flat 50%)', () => {
    assert.equal(dealProbability({ stage_id: 's3' }, STAGES), 60);
    assert.equal(dealProbability({ stage_id: 's3', probability: 25 }, STAGES), 25);
    assert.equal(dealProbability({ status: 'won' }, STAGES), 100);
    assert.equal(dealProbability({ status: 'lost', stage_id: 's3' }, STAGES), 0);
    const t = openTotals([{ stage_id: 's1', value: 1000 }, { stage_id: 's3', value: 500 }, { status: 'won', value: 9999 }], STAGES);
    assert.deepEqual(t, { count: 2, value: 1500, weighted: 400 });
  });
});

describe('outcomes', () => {
  const range = { from: new Date(2026, 2, 1), to: new Date(2026, 2, 31, 23, 59) };
  const deals = [
    { status: 'won', value: 100, created_at: iso(2025, 12, 1), won_at: iso(2026, 3, 5) }, // created before, won in range
    { status: 'won', value: 300, created_at: iso(2026, 3, 1), won_at: iso(2026, 4, 2) }, //  created in range, won after
    { status: 'lost', value: 50, created_at: iso(2026, 1, 1), lost_at: iso(2026, 3, 9), lost_reason: 'Price' },
    { status: 'lost', value: 70, created_at: iso(2026, 1, 1), lost_at: iso(2026, 3, 10), lost_reason: 'price ' },
    { status: 'lost', value: 10, created_at: iso(2026, 1, 1), lost_at: iso(2026, 3, 11) },
    { status: 'abandoned', value: 999, created_at: iso(2026, 1, 1), lost_at: iso(2026, 3, 12) },
  ];
  it('counts won / lost by close date and leaves abandoned out of the win rate', () => {
    const r = outcomeTotals(deals, range);
    assert.deepEqual(r.won, { count: 1, value: 100 });
    assert.deepEqual(r.lost, { count: 3, value: 130 });
    assert.deepEqual(r.abandoned, { count: 1, value: 999 });
    assert.equal(r.winRate, 25);
    assert.equal(outcomeTotals([], range).winRate, null);
  });
  it('groups lost reasons case-insensitively and won revenue by source', () => {
    const lost = deals.filter((d) => d.status === 'lost');
    assert.deepEqual(lostReasonBreakdown(lost).map((r) => [r.name, r.count, r.value]), [['Price', 2, 120], ['No reason given', 1, 10]]);
    const src = sourceBreakdown([{ value: 5, source: 'Ads' }, { value: 7, source: 'ads' }, { value: 1 }]);
    assert.deepEqual(src.map((r) => [r.name, r.value]), [['Ads', 12], ['No source', 1]]);
  });
  it('average days to close uses created -> won', () => {
    assert.equal(averageDaysToClose([{ status: 'won', created_at: '2026-01-01T00:00:00Z', won_at: '2026-01-11T00:00:00Z' }, { status: 'won', created_at: '2026-01-01T00:00:00Z', won_at: '2026-01-21T00:00:00Z' }]), 15);
    assert.equal(averageDaysToClose([]), null);
  });
  it('ranks owners by won value in the period', () => {
    const rows = ownerLeaderboard([
      { owner_id: 'a', owner_name: 'Ann', status: 'won', value: 50, won_at: iso(2026, 3, 2) },
      { owner_id: 'b', owner_name: 'Bob', status: 'won', value: 80, won_at: iso(2026, 3, 2) },
      { owner_id: 'b', status: 'lost', value: 10, lost_at: iso(2026, 3, 3) },
      { owner_id: 'b', status: 'won', value: 999, won_at: iso(2025, 1, 1) }, // outside the range
      { status: 'open', value: 20 },
    ], range, { a: 'Ann Lee' });
    assert.deepEqual(rows.map((r) => [r.name, r.won, r.wonValue, r.lost, r.winRate]), [['Bob', 1, 80, 1, 50], ['Ann Lee', 1, 50, 0, 100], ['Unassigned', 0, 0, 0, null]]);
  });
});

describe('funnel, conversion, time in stage, stale', () => {
  it('funnel counts open deals only, by stage id, hides flagged stages', () => {
    const { funnel, pie, unstaged } = stageFunnel([
      { stage_id: 's1', value: 10 }, { stage_id: 's2', value: 20 }, { stage: 'Proposal', value: 30 },
      { stage_id: 's4', value: 40 }, { status: 'won', stage_id: 's1', value: 1000 }, { stage: 'Unknown', value: 5 },
    ], STAGES);
    assert.deepEqual(funnel.map((r) => [r.name, r.count, r.value]), [['New', 1, 10], ['Contacted', 1, 20], ['Proposal', 1, 30]]);
    assert.deepEqual(pie.map((r) => r.name), ['New', 'Proposal', 'Hidden']);
    assert.deepEqual(unstaged, { count: 1, value: 5 });
  });
  it('conversion: won deals reached every stage, others their current stage', () => {
    const { rows } = stageConversion([
      { stage_id: 's1' }, { stage_id: 's2' }, { stage_id: 's3', status: 'lost' }, { status: 'won', stage_id: 's3' },
    ], STAGES);
    assert.deepEqual(rows.map((r) => [r.from, r.to, r.fromCount, r.toCount, r.pct]), [
      ['New', 'Contacted', 4, 3, 75], ['Contacted', 'Proposal', 3, 2, 66.7], ['Proposal', 'Won', 2, 1, 50],
    ]);
  });
  it('parses the board stage-change log entries', () => {
    const mv = parseStageMove({ deal_id: 'd1', created_date: iso(2026, 1, 5), description: 'Stage changed from "New" to "Contacted"' });
    assert.deepEqual([mv.from, mv.to], ['New', 'Contacted']);
    assert.equal(parseStageMove({ deal_id: 'd1', created_date: iso(2026, 1, 5), description: 'Status set to won' }), null);
    assert.equal(parseStageMove({ deal_id: 'd1', created_date: iso(2026, 1, 5), description: 'Moved back to "New"' }).to, 'New');
  });
  it('time in stage from logged moves, else the current stay', () => {
    const now = new Date(2026, 0, 31, 12).getTime();
    const deal = { id: 'd1', stage_id: 's3', created_at: iso(2026, 1, 1), last_stage_change: iso(2026, 1, 21) };
    const moves = stageMovesByDeal([
      { deal_id: 'd1', created_date: iso(2026, 1, 11), description: 'Stage changed from "New" to "Contacted"' },
      { deal_id: 'd1', created_date: iso(2026, 1, 21), description: 'Stage changed from "Contacted" to "Proposal"' },
    ]);
    const h = timeInStage([deal], STAGES, { moves, now });
    assert.equal(h.source, 'history');
    assert.deepEqual(h.rows.slice(0, 3).map((r) => r.avgDays), [10, 10, 10]);
    const c = timeInStage([deal], STAGES, { now });
    assert.equal(c.source, 'current');
    assert.deepEqual(c.rows.slice(0, 3).map((r) => r.avgDays), [null, null, 10]);
  });
  it('stale deals: open, past the stage rot_days, most overdue first', () => {
    const now = new Date(2026, 0, 31, 12).getTime();
    const rows = staleDeals([
      { id: 'a', stage_id: 's1', last_stage_change: iso(2026, 1, 20) }, // 11 days, rot 5
      { id: 'b', stage_id: 's3', last_stage_change: iso(2026, 1, 15) }, // 16 days, rot 10
      { id: 'c', stage_id: 's2', last_stage_change: iso(2025, 1, 1) }, //  no rot_days
      { id: 'd', stage_id: 's1', status: 'won', last_stage_change: iso(2025, 1, 1) },
    ], STAGES, now);
    assert.deepEqual(rows.map((r) => [r.deal.id, r.overBy]), [['a', 6], ['b', 6]]);
  });
});

describe('pipelines, months and the full report', () => {
  it('deals without a pipeline belong to the default pipeline', () => {
    const pipes = [{ id: 'x' }, { id: 'p', is_default: true }];
    assert.equal(defaultPipelineOf(pipes).id, 'p');
    const deals = [{ pipeline_id: 'p' }, { pipeline_id: '' }, { pipeline_id: 'x' }, {}];
    assert.equal(dealsOfPipeline(deals, pipes[1]).length, 3);
    assert.equal(dealsOfPipeline(deals, pipes[0]).length, 1);
  });
  it('created vs won per month (won by won month)', () => {
    const range = { from: new Date(2026, 0, 1), to: new Date(2026, 2, 31, 23) };
    const rows = createdVsWonByMonth([
      { created_at: iso(2026, 1, 5), value: 10 },
      { created_at: iso(2026, 1, 6), status: 'won', won_at: iso(2026, 3, 1), value: 40 },
    ], range);
    assert.deepEqual(rows.map((r) => [r.month, r.created, r.won, r.wonValue]), [['Jan 2026', 2, 0, 0], ['Feb 2026', 0, 0, 0], ['Mar 2026', 0, 1, 40]]);
    assert.equal(createdVsWonByMonth([], { from: new Date(2026, 10, 1), to: new Date(2026, 10, 16) }).length, 6);
  });
  it('forecastReport puts it together', () => {
    const now = new Date(2026, 2, 20);
    const range = resolveForecastRange('month', {}, now);
    const r = forecastReport({
      deals: [
        { id: '1', stage_id: 's1', value: 100, created_at: iso(2026, 3, 2) },
        { id: '2', stage_id: 's3', value: 200, status: 'won', created_at: iso(2026, 2, 1), won_at: iso(2026, 3, 3), source: 'Web' },
        { id: '3', stage_id: 's2', value: 50, status: 'lost', created_at: iso(2026, 3, 1), lost_at: iso(2026, 3, 4), lost_reason: 'Timing' },
      ],
      stages: STAGES, range, now,
    });
    assert.deepEqual([r.open.value, r.open.weighted, r.won.value, r.lost.value, r.winRate, r.avgDealSize, r.createdCount], [100, 10, 200, 50, 50, 200, 2]);
    assert.equal(r.bySource[0].name, 'Web');
    assert.equal(r.lostReasons[0].name, 'Timing');
  });
});

describe('sales report (Reporting page)', () => {
  const pipelines = [{ id: 'p', name: 'Sales', is_default: true, stages: [{ id: 'b', name: 'Second', order: 1 }, { id: 'a', name: 'First', order: 0 }] }];
  const range = { from: new Date(2026, 2, 1), to: new Date(2026, 2, 31, 23) };
  const deals = [
    { pipeline_id: 'p', stage_id: 'b', stage: 'Old', status: 'won', value: 100, created_at: iso(2026, 1, 1), won_at: iso(2026, 3, 2), owner_id: 'u', owner_name: 'Ann', source: 'Ads' },
    { pipeline_id: 'p', stage_id: 'a', status: 'lost', value: 40, created_at: iso(2026, 3, 1), lost_at: iso(2026, 3, 5), lost_reason: 'Price' },
    { pipeline_id: 'p', stage_id: 'a', status: 'abandoned', value: 9, created_at: iso(2026, 3, 1), lost_at: iso(2026, 3, 5) },
    { stage: 'Second', value: 25, created_at: iso(2026, 3, 3) },
  ];
  it('won / lost by close date, abandoned apart, stages by id in pipeline order', () => {
    const r = salesReport(deals, [], {}, { range, pipelines });
    assert.deepEqual([r.won.value, r.lost.value, r.abandoned.count, r.winRate, r.created], [100, 40, 1, 50, 3]);
    assert.deepEqual(r.byStage.map((s) => [s.pipeline, s.stage]), [['Sales', 'First'], ['Sales', 'Second']]);
    assert.equal(r.lostReasons[0].name, 'Price');
    assert.equal(r.bySource[0].name, 'Ads');
    assert.equal(r.byOwner[0].name, 'Ann');
  });
  it('deal value per month is won value by won month, created value apart', () => {
    const rows = salesByMonth(deals, { from: new Date(2026, 0, 1), to: new Date(2026, 2, 31, 23) });
    assert.deepEqual(rows.map((m) => [m.month, m.won, m.created]), [['Jan 2026', 0, 100], ['Feb 2026', 0, 0], ['Mar 2026', 100, 74]]);
  });
});
