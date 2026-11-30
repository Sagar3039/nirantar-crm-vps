/**
 * Guard for docs/vps/FIRESTORE_LEFTOVERS.md: a sub-account on the VPS must never have its data written to Firestore.
 *
 * Every file under src/ that imports a Firestore WRITE helper (addDoc, setDoc, updateDoc, deleteDoc, writeBatch,
 * runTransaction) from "firebase/firestore" must go through the backend switch (it names one of the switch functions:
 * accountOnVps / vpsAccountFor / usesPg* / *OnVps / *BackendFor / workflowsOnPostgres / ...), or be listed in ALLOWED
 * below with the reason it may stay on Firebase (tenancy, a person's own settings, platform-wide data). A new page that
 * writes Firestore directly therefore fails here until it is routed or reviewed. Account pages (src/pages/account) may
 * never be allowlisted, and every allowlisted file must be named in FIRESTORE_LEFTOVERS.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

const WRITE_HELPERS = ['addDoc', 'setDoc', 'updateDoc', 'deleteDoc', 'writeBatch', 'runTransaction'];
const SWITCH = /\b(accountOnVps|vpsAccountFor|workflowsOn(?:Vps|Postgres)|usesPostgres\w*|usesPg\w+|\w+OnVps|\w+BackendFor|writesToPostgres|tenancyBackendIsPostgres|vpsBellOn|store(?:Add|Set|Update|Delete)|\w*[oO]nPostgres)\b/;

/** file (from the repo root) -> why it may write Firestore without the per-sub-account switch. */
const ALLOWED = {
  'src/components/QuickNotesWidget.jsx': 'QuickNote: a person\'s own notes (owner_uid), not sub-account data',
  'src/components/notifications/NotificationPreferences.jsx': 'Users: the signed-in person\'s own notification settings (tenancy)',
  'src/components/pipeline/card/useCardConfig.js': 'Users: the signed-in person\'s own card layout (tenancy)',
  'src/components/theme/ThemeToggle.jsx': 'Users: the signed-in person\'s own theme (tenancy)',
  'src/components/settings/subaccount/shell.jsx': 'Users: dismissed announcements of the signed-in person (tenancy)',
  'src/components/settings/BasicDetailsTab.jsx': 'SubAccount business profile (tenancy, platform-wide switch VITE_TENANCY_BACKEND)',
  'src/lib/googleCalendarService.js': 'SubAccount Google Calendar tokens (tenancy; the VPS syncs through calendar_connections)',
  'src/components/settings/AgencyCompanySettings.jsx': 'Agency settings (agency page, tenancy)',
  'src/components/settings/AgencyPhoneIntegration.jsx': 'Agency Twilio settings (agency page)',
  'src/components/settings/agency/MobileAppSettings.jsx': 'Agency mobile app settings (agency page)',
  'src/pages/SubAccounts.jsx': 'SubAccount create / edit from the agency (tenancy)',
  'src/pages/platform/PlatformSubAccounts.jsx': 'platform admin: SubAccount records (tenancy)',
  'src/components/onboarding/OnboardingWizard.jsx': 'first-run agency onboarding: Agency / Users / SubAccount (tenancy) and the pipeline preset of a brand-new sub-account (new sub-accounts start on Firebase until they are cut over)',
  'src/utils/csvHelper.js': 'batchImportContacts default writer: no page calls it (imports run as VPS / server jobs; tests inject writers)',
};

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(jsx?|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/');

/** Write helpers a file imports from "firebase/firestore". */
function writeImports(text) {
  const found = new Set();
  for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*["']firebase\/firestore["']/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/)[0];
      if (WRITE_HELPERS.includes(name)) found.add(name);
    }
  }
  return [...found];
}

const files = walk(SRC).map((p) => ({ file: rel(p), text: readFileSync(p, 'utf8') }));
const writers = files.filter((f) => writeImports(f.text).length);

describe('Firestore writes go through the per-sub-account backend switch', () => {
  it('finds the writers (sanity)', () => {
    assert.ok(writers.length > 20, `only ${writers.length} files import Firestore write helpers?`);
    assert.ok(writers.some((f) => f.file === 'src/lib/firestoreCrud.js'));
  });

  it('every file importing addDoc / setDoc / updateDoc / deleteDoc / writeBatch / runTransaction uses the switch or is allowlisted', () => {
    const bad = writers.filter((f) => !SWITCH.test(f.text) && !ALLOWED[f.file]).map((f) => `${f.file} (${writeImports(f.text).join(', ')})`);
    assert.deepEqual(bad, [], `Route these through the backend switch (src/lib/vpsRecords.js accountOnVps, src/lib/accountDocs.js, the module clients) or add them to ALLOWED with a reason and to docs/vps/FIRESTORE_LEFTOVERS.md:\n${bad.join('\n')}`);
  });

  it('account pages are never allowlisted', () => {
    assert.deepEqual(Object.keys(ALLOWED).filter((f) => f.startsWith('src/pages/account/')), []);
  });

  it('no stale allowlist entries', () => {
    const stale = Object.keys(ALLOWED).filter((f) => {
      const hit = files.find((x) => x.file === f);
      return !hit || !writeImports(hit.text).length || SWITCH.test(hit.text);
    });
    assert.deepEqual(stale, [], 'these no longer need an exception: remove them from ALLOWED');
  });

  it('every exception is documented in docs/vps/FIRESTORE_LEFTOVERS.md', () => {
    const doc = readFileSync(path.join(ROOT, 'docs/vps/FIRESTORE_LEFTOVERS.md'), 'utf8');
    const missing = Object.keys(ALLOWED).filter((f) => !doc.includes(f));
    assert.deepEqual(missing, []);
  });

  it('local copies of the CRUD helpers are gone from account pages (they bypassed the switch in firestoreCrud.js)', () => {
    const local = files
      .filter((f) => f.file.startsWith('src/pages/account/') || f.file.startsWith('src/components/'))
      .filter((f) => /const _(addDoc|updateDoc|deleteDoc|setDoc) = async/.test(f.text) && !SWITCH.test(f.text) && !ALLOWED[f.file])
      .map((f) => f.file);
    assert.deepEqual(local, []);
  });
});
