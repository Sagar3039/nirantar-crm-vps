/**
 * Onboarding wizard, step 4 "Pick a pipeline to start with".
 *
 * When the first sub-account is created (step 2) the server already gives it its three pipelines (Cold / Warm / Hot
 * Opportunities, Cold the default; functions/src/lib/pipelines.js). The preset the person picks in step 4 is added as
 * the sub-account's default pipeline and every other pipeline stops being the default, in one batch.
 *
 * Before (found in the new-client journey, 2026-11-26) the wizard added a pipeline at step 2, before anything was
 * picked, always with the first preset and also marked default: the choice in step 4 was ignored and the sub-account
 * had two default pipelines, so a deal without a pipeline showed in both.
 *
 * `fs`: the Firestore functions used (collection, doc, getDocs, query, where, writeBatch), passed in so the rule can
 * be tested without Firebase. Returns the new pipeline's id.
 */
export async function addPresetAsDefaultPipeline({ db, fs, accountId, agencyId = null, accountName = '', preset, now = new Date().toISOString() }) {
  if (!accountId) throw new Error('No sub-account to add the pipeline to.');
  if (!preset || !Array.isArray(preset.stages) || preset.stages.length === 0) throw new Error('Pick a pipeline first.');
  const { collection, doc, getDocs, query, where, writeBatch } = fs;
  const pipelines = collection(db, 'Pipeline');
  const existing = await getDocs(query(pipelines, where('sub_account_id', '==', accountId)));
  const batch = writeBatch(db);
  const ref = doc(pipelines);
  const name = String(accountName || '').trim();
  batch.set(ref, {
    name: name ? `${name} Sales Pipeline` : preset.name,
    sub_account_id: accountId,
    agency_id: agencyId || null,
    stages: preset.stages.map((s, i) => ({ ...s, order: i })),
    is_default: true,
    created_via: 'onboarding',
    preset_id: preset.id || null,
    created_date: now,
    created_at: now,
    updated_at: now,
  });
  for (const snap of existing.docs) {
    if (snap.data()?.is_default === true) batch.update(snap.ref, { is_default: false, updated_at: now });
  }
  await batch.commit();
  return ref.id;
}
