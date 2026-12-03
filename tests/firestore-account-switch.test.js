/**
 * Guard for docs/vps/FIRESTORE_LEFTOVERS.md: sub-account data is never written to Firestore. Firebase-zero
 * (docs/vps/FIREBASE_ZERO.md): no file under src/ imports a Firestore write helper (addDoc, setDoc, updateDoc,
 * deleteDoc, writeBatch, runTransaction) at all; tests/firebase-zero-guard.test.js forbids any Firestore import.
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

describe('no sub-account data is written to Firestore (Firebase-zero)', () => {
  it('no file under src/ imports a Firestore write helper', () => {
    assert.deepEqual(writers.map((f) => `${f.file} (${writeImports(f.text).join(', ')})`), []);
  });

  it('local copies of the CRUD helpers are gone from account pages (they bypassed the switch in firestoreCrud.js)', () => {
    const local = files
      .filter((f) => f.file.startsWith('src/pages/account/') || f.file.startsWith('src/components/'))
      .filter((f) => /const _(addDoc|updateDoc|deleteDoc|setDoc) = async/.test(f.text) && !SWITCH.test(f.text))
      .map((f) => f.file);
    assert.deepEqual(local, []);
  });
});
