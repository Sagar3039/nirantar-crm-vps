/**
 * Opportunities / Pipelines sweep (docs/audit/PIPELINES_SWEEP_2026-11-22.md): behaviour bugs that earlier tests did
 * not catch. Real src/ modules, Firebase replaced by the in-memory fake (tests/helpers/src-loader.js).
 *   - renaming a stage must not look like a stage move for older (name-only) deals
 *   - the opportunity window writes only what was changed (no lost updates)
 *   - board filters only offer custom fields something writes
 *   - contact-page stage moves are logged in the form Forecast reads
 *   - contact lookups find Indian numbers typed without +91
 *   - pipeline order, CSV export of deals without a pipeline, plain-words errors
 */
import { describe, it, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { firebase } from './helpers/src-loader.js';

const { store, log } = firebase;
const admin = await import('../src/components/pipeline/manage/pipelineAdmin.js');
const ops = await import('../src/lib/pipelineOps.js');
const stageServer = createRequire(import.meta.url)('../functions/src/opportunities/stageJob.js');
const F = await import('../src/components/pipeline/modal/opportunityForm.js');
const B = await import('../src/components/pipeline/board/boardModel.js');
const I = await import('../src/components/pipeline/manage/importModel.js');
const records = await import('../src/components/pipeline/modal/records.js');
const { parseStageMove } = await import('../src/components/pipeline/forecast/forecastMath.js');
const { stageWriteFields } = await import('../src/components/pipeline/pipelineConstants.js');

const STAGES = [
  { id: 's1', name: 'New Lead', order: 0, probability: 10 },
  { id: 's2', name: 'Proposal', order: 1, probability: 60 },
  { id: 's3', name: 'Negotiation', order: 2, probability: 80 },
];
const PIPE = { id: 'p1', name: 'Sales', is_default: true, stages: STAGES };

beforeEach(() => { store.clear(); log.length = 0; });

describe('renaming a stage (server job: functions/src/opportunities/stageJob.js planDeal)', () => {
  // The browser used to relink and rename (pipelineAdmin.relinkRenamedStages + pipelineOps.renameStageOnDeals); the
  // server job does it now, part 0 then part 1 of its sweep. functions/test/bulk-browser-loop-jobs.test.js runs it.
  it('links a name-only deal to the stage id WITHOUT changing its name in the same write', () => {
    const p = { op: 'pipeline_stage_changes', moves: [], renamed: [{ before: { id: 's2', name: 'Proposal' }, after: { id: 's2', name: 'Quote Sent' } }], saved_ids: ['s1', 's2', 's3'] };
    const old = { sub_account_id: 'acc1', pipeline_id: 'p1', stage: 'Proposal', status: 'open' };
    const withId = { ...old, stage_id: 's2' };
    const relink = stageServer.planDeal(p, 0, old, 'now');
    // The workflow engine compares stage NAMES when the deal had no stage_id before: id + new name in one write
    // fired "Pipeline stage changed" for every older deal. Only the id is written first.
    assert.deepEqual(relink, { patch: { stage_id: 's2' }, counter: 'relinked' });
    assert.equal(stageServer.planDeal(p, 0, withId, 'now'), null, 'a deal with the id is not relinked');
    assert.deepEqual(stageServer.planDeal(p, 1, withId, 'now'), { patch: { stage: 'Quote Sent' }, counter: 'renamed' });
    assert.equal(stageServer.planDeal(p, 1, { ...withId, stage: 'Quote Sent' }, 'now'), null, 'already renamed');
    // Every write that renames carries an id the deal already had: never an id + name change at once.
    assert.ok(!('stage_id' in stageServer.planDeal(p, 1, withId, 'now').patch));
  });
  it('moves the deals of a deleted stage (by id, or by name for older deals) like moveStageDeals did', () => {
    const p = { op: 'pipeline_stage_changes', moves: [{ from: { id: 's1', name: 'New Lead' }, to: { id: 's3', name: 'Negotiation' } }], renamed: [], saved_ids: ['s1', 's2', 's3'] };
    const out = stageServer.planDeal(p, 0, { stage_id: 's1', stage: 'New Lead' }, 'T');
    assert.deepEqual(out, { patch: { stage_id: 's3', stage: 'Negotiation', last_stage_change: 'T', updated_at: 'T' }, counter: 'moved' });
    assert.equal(stageServer.planDeal(p, 0, { stage: 'new lead' }, 'T').counter, 'moved');
    assert.equal(stageServer.planDeal(p, 0, { stage_id: 's2', stage: 'Proposal' }, 'T'), null);
  });
});

describe('plain-words errors (no raw Firestore messages)', () => {
  it('friendlyError: a deleted pipeline, permission, our own messages', () => {
    const notFound = Object.assign(new Error('No document to update: projects/nirantar/databases/(default)/documents/Pipeline/p9'), { code: 'not-found', name: 'FirebaseError' });
    const msg = admin.friendlyError(notFound, 'Could not save the pipeline.');
    assert.ok(!msg.includes('projects/'), msg);
    assert.match(msg, /no longer exists/);
    const tooBig = Object.assign(new Error('Transaction too big. Decrease transaction size.'), { code: 'invalid-argument', name: 'FirebaseError' });
    assert.equal(admin.friendlyError(tooBig, 'Could not save the pipeline.'), 'Could not save the pipeline. Try again.');
    assert.match(admin.friendlyError({ code: 'permission-denied' }, 'x'), /permission/);
    // Our own errors keep their text (e.g. "still has 3 opportunities").
    const ours = Object.assign(new Error('"Sales" still has 3 opportunities. Move them to another pipeline first.'), { code: 'deals-left' });
    assert.match(admin.friendlyError(ours, 'Could not delete the pipeline.'), /still has 3 opportunities/);
  });
  it('import report reasons', () => {
    const fe = Object.assign(new Error('Function WriteBatch.set() called with invalid data. Unsupported field value: undefined'), { code: 'invalid-argument', name: 'FirebaseError' });
    assert.equal(I.importErrorReason(fe), "A value in this row can't be saved");
    assert.equal(I.importErrorReason({ code: 'permission-denied' }), "You don't have permission to save this");
    assert.equal(I.importErrorReason({ code: 'internal', message: 'INTERNAL ASSERTION FAILED: Unexpected state' }), 'Could not be saved');
    assert.equal(I.importErrorReason(new Error('No pipeline to put it in')), 'No pipeline to put it in');
  });
});

describe('opportunity window: only what was changed is written (OpportunityModal save)', () => {
  const loadedDeal = {
    id: 'd1', title: 'Implant plan', value: 150000, currency: 'INR', pipeline_id: 'p1', stage_id: 's1', stage: 'New Lead',
    status: 'open', probability: null, close_date: '2026-12-01', owner_id: 'u1', owner_name: 'Asha', follower_ids: [], follower_names: [],
    tags: ['VIP'], contact_id: 'c1', contact_name: 'Jane Doe', contact_email: 'jane@x.com', contact_phone: '+919876543210',
    contact_company: 'Acme', custom_fields: { cf1: 'Spring' }, sub_account_id: 'acc1',
  };
  const people = [{ id: 'u1', name: 'Asha' }];
  const contact = F.contactFromDeal(loadedDeal);
  const payloadOf = (form, deal) => F.buildDealPayload(form, {
    deal, contact, people, accountId: 'acc1', currency: 'INR', stageFields: stageWriteFields(form.stage, STAGES),
  });

  it('a teammate moved the deal while it was open; saving a new value keeps their stage', () => {
    const loaded = F.formFromDeal(loadedDeal, { pipelineId: 'p1', stageName: 'New Lead' });
    const edited = { ...loaded, value: '175000' };
    // Meanwhile (live listener): someone dragged it to Negotiation and a workflow added a tag.
    const live = { ...loadedDeal, stage_id: 's3', stage: 'Negotiation', tags: ['VIP', 'hot'], last_stage_change: '2026-11-22T10:00:00.000Z' };

    const full = payloadOf(edited, live);
    const before = payloadOf(loaded, live);
    const changed = F.changedDealFields(before, full);
    assert.deepEqual(changed, { id: 'd1', pipeline_id: 'p1', value: 175000 });

    // Written through the same rule as the board (dealWriteFields), on top of the live deal.
    const written = { ...live, ...ops.dealWriteFields(live, changed, PIPE) };
    assert.equal(written.stage_id, 's3');
    assert.equal(written.stage, 'Negotiation');
    assert.deepEqual(written.tags, ['VIP', 'hot']);
    assert.equal(written.value, 175000);
    assert.equal(written.last_stage_change, '2026-11-22T10:00:00.000Z');

    // What the window used to send: the whole form, which put the deal back in "New Lead" and dropped the tag.
    const old = { ...live, ...ops.dealWriteFields(live, (({ id: _i, sub_account_id: _s, ...rest }) => rest)(full), PIPE) };
    assert.equal(old.stage_id, 's1');
    assert.deepEqual(old.tags, ['VIP']);
  });

  it('nothing changed: nothing to write; a real stage / status change is written', () => {
    const loaded = F.formFromDeal(loadedDeal, { pipelineId: 'p1', stageName: 'New Lead' });
    assert.equal(F.isEmptyDealChange(F.changedDealFields(payloadOf(loaded, loadedDeal), payloadOf({ ...loaded }, loadedDeal))), true);

    const moved = F.changedDealFields(payloadOf(loaded, loadedDeal), payloadOf({ ...loaded, stage: 'Proposal', status: 'lost', lostReason: 'No budget' }, loadedDeal));
    assert.deepEqual(Object.keys(moved).sort(), ['id', 'lost_reason', 'pipeline_id', 'stage', 'stage_id', 'status']);
    assert.equal(moved.stage_id, 's2');
    const cf = F.changedDealFields(payloadOf(loaded, loadedDeal), payloadOf({ ...loaded, customValues: { cf1: 'Autumn' } }, loadedDeal));
    assert.deepEqual(cf.custom_fields, { cf1: 'Autumn' });
  });
});

describe('board filters only offer custom fields that something writes (boardModel.boardCustomFields)', () => {
  // What Settings > Custom Fields creates for opportunities on first visit, plus one of the agency's own.
  const defs = ['Deal Value', 'Probability', 'Close Date', 'Stage', 'Source', 'Lost Reason', 'Campaign', 'Assigned To', 'Created By', 'Opportunity Notes']
    .map((name, i) => ({ id: `cf${i}`, field_name: name, field_type: 'text', object_type: 'Opportunity' }))
    .concat([{ id: 'x', field_name: 'Birthday', field_type: 'date', object_type: 'Contact' }, { id: 'y', field_name: 'Referral code', object_type: 'Opportunities' }]);

  it('hides the built-in-named ones the opportunity window never shows or saves', () => {
    const names = B.boardCustomFields(defs).map((f) => f.field_name);
    assert.deepEqual(names, ['Campaign', 'Opportunity Notes', 'Referral code']);
  });
  it('the board and the opportunity window agree on every field', () => {
    const board = new Set(B.boardCustomFields(defs).map((f) => f.id));
    for (const d of defs) assert.equal(board.has(d.id), F.isOpportunityCustomField(d), d.field_name);
  });
  it('a filter on such a field could never match (why it is hidden)', () => {
    const closeDate = defs.find((d) => d.field_name === 'Close Date');
    const deals = [{ id: 'a', status: 'open', close_date: '2026-11-25', custom_fields: {} }];
    assert.equal(B.applyFilters(deals, { custom: { [closeDate.id]: 'x' } }, { customFields: [closeDate] }).length, 0);
  });
});

describe('contact-page stage moves are logged the way Forecast reads them', () => {
  it('stageMoveText parses back with parseStageMove; the old wording did not', () => {
    const at = '2026-11-20T10:00:00.000Z';
    const mv = parseStageMove({ deal_id: 'd1', created_date: at, description: F.stageMoveText('New Lead', 'Proposal') });
    assert.deepEqual({ from: mv.from, to: mv.to }, { from: 'New Lead', to: 'Proposal' });
    assert.equal(parseStageMove({ deal_id: 'd1', created_date: at, description: 'Stage updated to "Proposal"' }), null);
    const withIds = parseStageMove({ deal_id: 'd1', created_date: at, description: F.stageMoveText('', 'Proposal'), from_stage_id: null, to_stage_id: 's2' });
    assert.equal(withIds.toId, 's2');
  });
  it('logDealActivity writes nothing in the browser: the server records the move with its stage ids (VPS only)', async () => {
    const before = [...store.keys()].length;
    await records.logDealActivity({ deal: { id: 'd1', contact_id: 'c1' }, accountId: 'acc1', title: 'Opportunity Moved: X', description: F.stageMoveText('New Lead', 'Proposal'), extra: { from_stage_id: 's1', to_stage_id: 's2', pipeline_id: 'p1' } });
    assert.equal([...store.keys()].length, before, 'no Firestore write');
    // server/src/lib/dealActivityModel.js builds the entry (from_stage_id / to_stage_id), see server/test/opportunities.test.js
    assert.match(readFileSync(new URL('../server/src/lib/dealActivityModel.js', import.meta.url), 'utf8'), /from_stage_id/);
  });
});

describe('contact lookups find Indian numbers typed without +91', () => {
  it('phoneLookupVariants', () => {
    assert.ok(F.phoneLookupVariants('98765 43210').includes('+919876543210'));
    assert.ok(F.phoneLookupVariants('098765 43210').includes('+919876543210'));
    const full = F.phoneLookupVariants('+91 98765 43210');
    assert.ok(full.includes('+919876543210'));
    assert.ok(!full.includes('+91919876543210'));
    assert.ok(F.phoneLookupVariants('(555) 010-0199', ['1']).includes('+15550100199'));
    assert.deepEqual(F.phoneLookupVariants('12'), ['12']);
    assert.ok(F.phoneLookupVariants('98765 43210').length <= 10);
  });
  it('findExistingContact looks the phone up on the VPS contacts search with every stored form (no duplicate contact)', () => {
    const code = readFileSync(new URL('../src/components/pipeline/modal/records.js', import.meta.url), 'utf8');
    assert.match(code, /pgSearchContacts\(accountId, p,/);
    assert.match(code, /phoneLookupVariants\(p, dialCodes\(\)\)/);
    assert.doesNotMatch(code, /firebase\/firestore/);
  });
});

describe('pipeline order (boardModel.sortPipelines)', () => {
  it('default first, then oldest first whether the pipeline has created_at or (made in Settings) created_date', () => {
    const list = [
      { id: 'settings', name: 'Made in Settings', created_date: '2026-11-20T00:00:00.000Z' },
      { id: 'old', name: 'Older', created_at: '2026-01-01T00:00:00.000Z' },
      { id: 'def', name: 'Default', is_default: true, created_at: '2026-06-01T00:00:00.000Z' },
      { id: 'mid', name: 'Middle', created_at: '2026-05-01T00:00:00.000Z' },
    ];
    assert.deepEqual(B.sortPipelines(list).map((p) => p.id), ['def', 'old', 'mid', 'settings']);
  });
});

describe('CSV export of deals saved without a pipeline (shown on the default pipeline)', () => {
  it('exports them with the default pipeline, its stage and the stage probability', async () => {
    const csv = B.buildDealsCsv(
      [{ id: 'o1', title: 'Old deal', pipeline_id: '', stage: 'Proposal', status: 'open', value: 5000 }],
      { pipelinesById: new Map([['p1', PIPE]]), currency: 'INR', fallbackPipeline: PIPE }
    );
    const row = csv.split('\r\n')[1];
    assert.ok(row.includes('"Sales"'), row);
    assert.ok(row.includes('"Proposal"'), row);
    assert.ok(row.includes(',60,'), row); // Proposal's probability, not a flat 50
  });
});
