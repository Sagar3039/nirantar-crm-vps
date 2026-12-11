/**
 * New-client journey (2026-11-26), accepting an invitation (/join/:token): the sign-up / sign-in form's labels belong
 * to their inputs (before, no input had an id, so screen readers, password managers and getByLabel found nothing), the
 * browser gets autocomplete hints, and a new password needs 8 characters like the sign-up page (it accepted 6).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'src/pages/AcceptInvitation.jsx'), 'utf8').replace(/\r\n/g, '\n');
// The page's words live in the "pages" dictionary (invite.*); the labels are t("invite.<key>").
const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/i18n/resources/en/pages/invite.json'), 'utf8'));

describe('invitation form', () => {
  for (const [id, label, auto, key] of [
    ['invite-name', 'Your Full Name', 'autoComplete="name"', 'full_name'],
    ['invite-email', 'Email Address', 'autoComplete="email"', 'email'],
    ['invite-password', 'Password', 'autoComplete={authMode === "signup" ? "new-password" : "current-password"}', 'password'],
  ]) {
    it(`"${label}" is the label of its input, which has an autocomplete hint`, () => {
      assert.match(src, new RegExp(`<label htmlFor="${id}"[^>]*>\\{t\\("invite\\.${key}"\\)\\}</label>`));
      assert.equal(en[key], label);
      const input = src.slice(src.indexOf(`id="${id}"`), src.indexOf('/>', src.indexOf(`id="${id}"`)));
      assert.ok(input.includes(auto), `${id}: ${auto}`);
    });
  }

  it('invited staff land on the dashboard; the setup checklist is for admins', () => {
    assert.match(src, /isSubAccountAdminRole\(invite\.role\) \? "launchpad" : "dashboard"/);
  });

  it('no form label is left without an input', () => {
    assert.equal((src.match(/<label(?![^>]*htmlFor)[^>]*>/g) || []).length, 0);
  });

  it('a new password needs 8 characters (the sign-up page rule); signing in does not limit it', () => {
    assert.match(src, /minLength=\{authMode === "signup" \? 8 : undefined\}/);
    assert.doesNotMatch(src, /minLength=\{6\}/);
    assert.match(fs.readFileSync(path.join(ROOT, 'src/pages/Login.jsx'), 'utf8'), /password\.length < 8/);
  });
});
