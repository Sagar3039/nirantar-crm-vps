/**
 * Files / storage of sub-accounts on the VPS in the browser (src/lib/storageUsageModel.js, src/lib/storageUpload.js,
 * src/lib/conversationMessaging.js, src/lib/functionsBaseUrl.js): which uploads go to the VPS file store and under
 * which area, the agency storage usage merge, the countdown embed address, and that the server knows every area the
 * browser sends.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { vpsUploadTarget, mergeAgencyUsage } from '../src/lib/storageUsageModel.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const onVps = (id) => id === 'PG1';

describe('uploads of sub-accounts on the VPS', () => {
  it('maps Storage paths to the VPS upload areas', () => {
    assert.deepEqual(vpsUploadTarget('accounts/PG1/branding/logo_1.png', onVps), { accountId: 'PG1', area: 'branding', name: 'logo_1.png' });
    assert.deepEqual(vpsUploadTarget('accounts/PG1/staff/1.jpg', onVps), { accountId: 'PG1', area: 'staff', name: '1.jpg' });
    assert.deepEqual(vpsUploadTarget('accounts/PG1/conversations/snippets/1_a.pdf', onVps), { accountId: 'PG1', area: 'conversations/snippets', name: '1_a.pdf' });
    assert.deepEqual(vpsUploadTarget('accounts/PG1/sites/site_9/1-hero.png', onVps), { accountId: 'PG1', area: 'sites/site_9', name: '1-hero.png' });
    assert.deepEqual(vpsUploadTarget('accounts/PG1/sites/bad folder/1.png', onVps), { accountId: 'PG1', area: 'sites', name: '1.png' });
    assert.deepEqual(vpsUploadTarget('accounts/PG1/documents/1.pdf', onVps), { accountId: 'PG1', area: 'documents', name: '1.pdf' });
  });

  it('Firebase sub-accounts, profile photos and unknown areas stay on Firebase Storage', () => {
    assert.equal(vpsUploadTarget('accounts/FB1/branding/logo.png', onVps), null);
    assert.equal(vpsUploadTarget('users/u1/avatar_1.jpg', onVps), null);
    assert.equal(vpsUploadTarget('accounts/PG1/media/root/a.png', onVps), null, 'Media Storage has its own API');
    assert.equal(vpsUploadTarget('accounts/PG1/toString/a.png', onVps), null);
    assert.equal(vpsUploadTarget('accounts/PG1/logo.png', onVps), null);
  });

  it('every area the browser sends is one the server accepts', () => {
    const server = read('server/src/files/routes.js');
    const block = /const AREAS = \{([\s\S]*?)\n\};/.exec(server)[1];
    for (const area of ['conversations', 'documents', 'branding', 'staff', 'sites', 'contacts']) assert.match(block, new RegExp(`\\b${area}:`), area);
    assert.match(block, /conversations: \{[^}]*sub: "optional"/);
    assert.match(block, /sites: \{[^}]*sub: "optional"/);
  });

  it('conversation attachments, snippets and site images use the VPS for VPS sub-accounts', () => {
    const conv = read('src/lib/conversationMessaging.js');
    assert.match(conv, /return uploadToVps\(accountId, contactId, file, safe\)/);
    assert.doesNotMatch(conv, /firebase\/storage/);
    assert.match(conv, /pgUploadFile\(accountId, `conversations\/\$\{folder\}`/);
    const site = read('src/components/sites/editorControls.jsx');
    assert.doesNotMatch(site, /firebase\/storage/);
    assert.match(site, /uploadFile\(`accounts\/\$\{accountId\}\/sites\//);
    for (const f of ['src/components/snippets/CreateEmailSnippetModal.jsx', 'src/components/snippets/CreateTextSnippetModal.jsx']) {
      assert.match(read(f), /path: storedPath \|\| path/, `${f} keeps the path the server chose`);
    }
  });
});

describe('agency storage usage while sub-accounts are split', () => {
  const firebase = {
    totalBytes: 1300, fileCount: 5,
    byType: { image: { bytes: 1000, files: 4 }, video: { bytes: 0, files: 0 }, audio: { bytes: 0, files: 0 }, document: { bytes: 300, files: 1 } },
    subAccounts: [{ id: 'FB1', name: 'Firebase one', bytes: 1300, files: 5 }, { id: 'PG1', name: 'Moved', bytes: 0, files: 0 }],
  };
  const vps = {
    subAccounts: [
      { id: 'PG1', name: 'Moved', bytes: 5000, files: 2, byType: { image: { bytes: 0, files: 0 }, video: { bytes: 5000, files: 2 }, audio: { bytes: 0, files: 0 }, document: { bytes: 0, files: 0 } } },
      { id: 'FB1', name: 'Firebase one', bytes: 7, files: 1, byType: { image: { bytes: 7, files: 1 } } },
    ],
  };

  it('VPS numbers for moved sub-accounts, Firebase numbers for the rest', () => {
    const r = mergeAgencyUsage(firebase, vps, onVps);
    assert.deepEqual(r.subAccounts.map((s) => [s.id, s.bytes, s.files]), [['PG1', 5000, 2], ['FB1', 1300, 5]]);
    assert.equal(r.totalBytes, 6300);
    assert.equal(r.fileCount, 7);
    assert.deepEqual(r.byType.image, { bytes: 1000, files: 4 });
    assert.deepEqual(r.byType.video, { bytes: 5000, files: 2 });
  });

  it('a moved sub-account still counted in Firebase is not counted twice by type', () => {
    const stale = { ...firebase, subAccounts: [firebase.subAccounts[0], { id: 'PG1', name: 'Moved', bytes: 900, files: 3 }] };
    const r = mergeAgencyUsage(stale, vps, onVps);
    assert.equal(r.totalBytes, 6300);
    assert.deepEqual(r.byType.image, { bytes: 0, files: 0 });
    assert.deepEqual(r.byType.video, { bytes: 5000, files: 2 });
  });

  it('without the Firebase answer: the VPS sub-accounts only', () => {
    const r = mergeAgencyUsage(null, vps, onVps);
    assert.equal(r.totalBytes, 5000);
    assert.deepEqual(r.subAccounts.find((s) => s.id === 'FB1'), { id: 'FB1', name: 'Firebase one', bytes: 0, files: 0 });
  });

  it('the app asks the VPS for VPS sub-accounts', () => {
    assert.match(read('src/lib/agencyApi.js'), /if \(params\.accountId\) return vpsRequest\("GET", `\/v1\/accounts\/\$\{encodeURIComponent\(params\.accountId\)\}\/storage-usage`\)/);
    assert.match(read('src/lib/agencyApi.js'), /`\/v1\/agencies\/\$\{encodeURIComponent\(params\.agencyId\)\}\/storage-usage`/);
    assert.match(read('src/components/settings/subaccount/api.js'), /\/storage-usage`\)/);
  });
});

describe('countdown timer embed', () => {
  it('every sub-account embeds the VPS page (Firebase-zero: no Cloud Function)', () => {
    const src = read('src/lib/functionsBaseUrl.js');
    assert.match(src, /export function countdownTimerEmbedUrl\(id, _accountId = null\)/);
    assert.match(src, /\$\{functionsBaseUrl\(\)\}\/v1\/public\/countdown-timers\/\$\{encodeURIComponent\(id\)\}/);
    assert.doesNotMatch(src, /cloudfunctions|\/countdownTimer\//);
    const view = read('src/components/marketing/CountdownTimersView.jsx');
    assert.doesNotMatch(view, /countdownTimer\/\$\{id\}/);
    assert.equal((view.match(/embedSnippet\([^)]*, accountId\)/g) || []).length, 2);
    assert.match(read('server/src/records/countdownTimer.js'), /app\.get\("\/v1\/public\/countdown-timers\/:id"/);
  });
});
