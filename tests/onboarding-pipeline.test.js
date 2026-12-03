/**
 * New-client journey (2026-11-26), onboarding wizard:
 *  - the pipeline picked in step 4 is the one the sub-account gets, as its only default pipeline (before, step 2 added
 *    the first preset before anything was picked, also marked default next to the server's Cold Opportunities);
 *  - Back from step 3 and Continue again edits the sub-account instead of creating a second one.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addPresetAsDefaultPipeline } from '../src/components/onboarding/presetPipeline.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

/** Tiny in-memory stand-in for the Firestore functions the helper uses. */
function fakeFirestore(seed = []) {
  const docs = new Map(seed.map(({ id, ...data }) => [id, data]));
  let next = 0;
  const fs = {
    collection: (_db, name) => ({ name }),
    doc: (col) => ({ id: `new${++next}`, col }),
    where: (field, op, value) => ({ field, op, value }),
    query: (col, w) => ({ col, w }),
    getDocs: async ({ w }) => ({
      docs: [...docs.entries()].filter(([, d]) => d[w.field] === w.value).map(([id, d]) => ({ ref: { id }, data: () => d })),
    }),
    writeBatch: () => {
      const ops = [];
      return {
        set: (ref, data) => ops.push(() => docs.set(ref.id, { ...data })),
        update: (ref, patch) => ops.push(() => docs.set(ref.id, { ...docs.get(ref.id), ...patch })),
        commit: async () => { ops.forEach((op) => op()); },
      };
    },
  };
  return { fs, docs };
}

const SERVER_DEFAULTS = [
  { id: 'acc1_cold', name: 'Cold Opportunities', is_default: true, sub_account_id: 'acc1' },
  { id: 'acc1_warm', name: 'Warm Opportunities', is_default: false, sub_account_id: 'acc1' },
  { id: 'acc1_hot', name: 'Hot Opportunities', is_default: false, sub_account_id: 'acc1' },
  { id: 'other_cold', name: 'Cold Opportunities', is_default: true, sub_account_id: 'acc2' },
];
const REAL_ESTATE = {
  id: 'real_estate_pipeline',
  name: 'Real Estate & Appointments',
  stages: [{ id: 'stage_1', name: 'New Inquiry' }, { id: 'stage_2', name: 'Showing Scheduled' }],
};

describe('onboarding: the picked pipeline', () => {
  it('is added as the only default pipeline of the new sub-account, with the picked stages', async () => {
    const { fs, docs } = fakeFirestore(SERVER_DEFAULTS);
    const id = await addPresetAsDefaultPipeline({ db: {}, fs, accountId: 'acc1', agencyId: 'ag1', accountName: 'Sunrise Dental', preset: REAL_ESTATE, now: 'T' });
    const added = docs.get(id);
    assert.equal(added.name, 'Sunrise Dental Sales Pipeline');
    assert.equal(added.preset_id, 'real_estate_pipeline');
    assert.deepEqual(added.stages.map((s) => [s.name, s.order]), [['New Inquiry', 0], ['Showing Scheduled', 1]]);
    assert.equal(added.sub_account_id, 'acc1');
    assert.equal(added.agency_id, 'ag1');
    const defaults = [...docs.entries()].filter(([, d]) => d.sub_account_id === 'acc1' && d.is_default === true).map(([k]) => k);
    assert.deepEqual(defaults, [id], 'exactly one default pipeline: the picked one');
    assert.equal(docs.get('acc1_warm').is_default, false);
  });

  it('leaves other sub-accounts alone', async () => {
    const { fs, docs } = fakeFirestore(SERVER_DEFAULTS);
    await addPresetAsDefaultPipeline({ db: {}, fs, accountId: 'acc1', preset: REAL_ESTATE });
    assert.equal(docs.get('other_cold').is_default, true);
  });

  it('works when the server has not created any pipeline yet', async () => {
    const { fs, docs } = fakeFirestore([]);
    const id = await addPresetAsDefaultPipeline({ db: {}, fs, accountId: 'acc1', preset: REAL_ESTATE });
    assert.equal(docs.get(id).is_default, true);
    assert.equal(docs.get(id).name, 'Real Estate & Appointments', 'no sub-account name: the preset name');
  });

  it('refuses without a sub-account or a preset', async () => {
    const { fs } = fakeFirestore([]);
    await assert.rejects(addPresetAsDefaultPipeline({ db: {}, fs, accountId: '', preset: REAL_ESTATE }));
    await assert.rejects(addPresetAsDefaultPipeline({ db: {}, fs, accountId: 'acc1', preset: { stages: [] } }));
  });

  it('the wizard adds the pipeline at step 4 (after the pick), not at step 2', () => {
    const src = read('src/components/onboarding/OnboardingWizard.jsx');
    assert.doesNotMatch(src, /addDoc\(collection\(db, "Pipeline"\)/, 'no pipeline written before the pick');
    const step4 = src.slice(src.indexOf('currentStep === 4) {'), src.indexOf('setCurrentStep(5)'));
    assert.match(step4, /pgCreatePipeline\(/, 'on the VPS: created, then made the only default');
    assert.match(step4, /pgSetDefaultPipeline\(/);
    assert.match(step4, /selectedPipelinePreset/);
  });

  it('Back then Continue on step 2 edits the sub-account it already created', () => {
    const src = read('src/components/onboarding/OnboardingWizard.jsx');
    const step2 = src.slice(src.indexOf('currentStep === 2) {'), src.indexOf('createSubAccountApi({'));
    assert.match(step2, /if \(createdSubAccountId\) \{[\s\S]*writeSubAccount\(createdSubAccountId/);
  });
});
