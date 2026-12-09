/**
 * Account emails in the browser (src/lib/accountEmails.js and the pages that use it): asked from our server, Firebase's
 * own email only when the server cannot be reached, and nothing says "we sent" unless something was sent.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

const world = (globalThis.__accountEmails = { auth: { currentUser: null }, calls: [], firebase: [], answer: () => ({}), firebaseError: null });
const STUBS = {
  '@/lib/firebase': 'export const auth = globalThis.__accountEmails.auth; export const functions = {};',
  // the VPS (src/lib/vpsCallable.js); an error without an HTTP status = the server did not answer
  '@/lib/vpsCallable': 'export const callVps = async (name, data) => { const w = globalThis.__accountEmails; w.calls.push([name, data]); return w.answer(name, data); };',
  'firebase/auth': 'const f = (name) => async (...a) => { const w = globalThis.__accountEmails; w.firebase.push([name, ...a.slice(1)]); const e = typeof w.firebaseError === "function" ? w.firebaseError(name, a) : w.firebaseError; if (e) throw e; }; export const sendPasswordResetEmail = f("reset"); export const sendEmailVerification = f("verify");',
};
registerHooks({
  resolve: (s, c, next) => (STUBS[s] ? { url: `stub:${s}`, shortCircuit: true } : next(s, c)),
  load: (url, c, next) => (url.startsWith('stub:') ? { format: 'module', source: STUBS[url.slice(5)], shortCircuit: true } : next(url, c)),
});
const mails = await import('../src/lib/accountEmails.js');

const refuse = (code, message = 'no') => { world.answer = () => { throw Object.assign(new Error(message), { code }); }; };

beforeEach(() => { Object.assign(world, { calls: [], firebase: [], answer: () => ({ ok: true, sent: true }), firebaseError: null }); world.auth.currentUser = { uid: 'u1' }; });

describe('reset password', () => {
  it('asks our server; its answer is the answer', async () => {
    assert.deepEqual(await mails.requestPasswordReset('a@b.c'), { sent: true });
    assert.deepEqual(world.calls, [['requestPasswordReset', { email: 'a@b.c' }]]);
    world.answer = () => ({ ok: true, sent: false });
    assert.deepEqual(await mails.requestPasswordReset('a@b.c'), { sent: false });
    world.answer = () => ({});
    assert.deepEqual(await mails.requestPasswordReset('a@b.c'), { sent: false });
    assert.deepEqual(world.firebase, [], 'Firebase sends nothing while our server answers');
  });
  it('a refusal (too many, invalid) is shown, not worked around through Firebase', async () => {
    for (const code of ['functions/resource-exhausted', 'functions/invalid-argument', 'functions/unauthenticated', 'functions/permission-denied']) {
      refuse(code);
      await assert.rejects(mails.requestPasswordReset('a@b.c'), (e) => e.code === code);
    }
    assert.deepEqual(world.firebase, []);
  });
  it('server unreachable: Firebase emails its own link; an unknown address looks the same', async () => {
    for (const code of ['functions/internal', 'functions/unavailable', 'functions/deadline-exceeded']) {
      refuse(code);
      assert.deepEqual(await mails.requestPasswordReset('a@b.c'), { sent: true });
    }
    assert.deepEqual(world.firebase, [['reset', 'a@b.c'], ['reset', 'a@b.c'], ['reset', 'a@b.c']]);
    world.firebaseError = Object.assign(new Error('x'), { code: 'auth/user-not-found' });
    assert.deepEqual(await mails.requestPasswordReset('nobody@b.c'), { sent: true });
    world.firebaseError = Object.assign(new Error('x'), { code: 'auth/network-request-failed' });
    await assert.rejects(mails.requestPasswordReset('a@b.c'));
  });
});

describe('Firebase fallback links lead back to the app', () => {
  it('the confirm and reset emails carry a continue URL: the page the caller gave, else /login', async () => {
    globalThis.window = { location: { origin: 'https://app.test' } };
    try {
      refuse('functions/internal');
      await mails.sendVerificationEmail('https://app.test/join/x');
      await mails.sendVerificationEmail();
      await mails.requestPasswordReset('a@b.c');
      assert.deepEqual(world.firebase, [
        ['verify', { url: 'https://app.test/join/x' }],
        ['verify', { url: 'https://app.test/login' }],
        ['reset', 'a@b.c', { url: 'https://app.test/login' }],
      ]);
    } finally { delete globalThis.window; }
  });
  it('a return address Firebase refuses (custom domain) still sends the email, without it', async () => {
    globalThis.window = { location: { origin: 'https://crm.agency.example' } };
    try {
      refuse('functions/unavailable');
      world.firebaseError = (_name, args) => (args.some((x) => x && x.url) ? Object.assign(new Error('x'), { code: 'auth/unauthorized-continue-uri' }) : null);
      assert.deepEqual(await mails.sendVerificationEmail(), { sent: true });
      assert.deepEqual(await mails.requestPasswordReset('a@b.c'), { sent: true });
      assert.deepEqual(world.firebase.map((c) => c.length), [2, 1, 3, 2], 'each tried with the link, then sent without it');
      world.firebaseError = Object.assign(new Error('x'), { code: 'auth/network-request-failed' });
      await assert.rejects(mails.sendVerificationEmail(), 'other errors are not hidden');
    } finally { delete globalThis.window; }
  });
});

describe('confirm address, change address, notices', () => {
  it('confirm: our server, then Firebase for the signed-in person; nothing without a session', async () => {
    assert.deepEqual(await mails.sendVerificationEmail('https://app/join/x'), { sent: true, alreadyVerified: false });
    assert.deepEqual(world.calls, [['authEmail', { action: 'verify_email', continueUrl: 'https://app/join/x' }]]);
    world.answer = () => ({ ok: true, sent: false, already_verified: true });
    assert.deepEqual(await mails.sendVerificationEmail(), { sent: false, alreadyVerified: true });
    assert.deepEqual(world.firebase, []);
    refuse('functions/internal');
    assert.deepEqual(await mails.sendVerificationEmail(), { sent: true });
    assert.equal(world.firebase.length, 1);
    world.auth.currentUser = null;
    assert.deepEqual(await mails.sendVerificationEmail(), { sent: false });
  });
  it('change address has no browser fallback', async () => {
    assert.deepEqual(await mails.requestEmailChange('n@b.c'), { sent: true });
    refuse('functions/internal');
    await assert.rejects(mails.requestEmailChange('n@b.c'));
    assert.deepEqual(world.firebase, []);
  });
  it('a notice that fails never fails the change it is about', async () => {
    refuse('functions/internal');
    const warn = console.warn;
    console.warn = () => {};
    try { assert.equal(mails.noticeSecurityChange('password_changed'), undefined); await new Promise((r) => setTimeout(r, 5)); } finally { console.warn = warn; }
    assert.deepEqual(world.calls, [['authEmail', { action: 'security_notice', event: 'password_changed' }]]);
  });
});

describe('pages (source)', () => {
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (/\.jsx?$/.test(e.name)) files.push(p); } };
  walk(path.join(ROOT, 'src'));
  const FIREBASE_MAIL = /\b(sendPasswordResetEmail|sendEmailVerification|sendSignInLinkToEmail|verifyBeforeUpdateEmail)\(/;

  it('Firebase\'s own emails are only asked for where our server could not be reached', () => {
    const users = files.filter((f) => FIREBASE_MAIL.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(ROOT, f).split(path.sep).join('/'));
    assert.deepEqual(users.sort(), ['src/lib/accountEmails.js', 'src/pages/portal/MemberPortal.jsx']);
    assert.match(read('src/pages/portal/MemberPortal.jsx'), /if \(!isTransientError\(err\.code\)\) throw err;\n[^\n]*\n\s*await sendSignInLinkToEmail\(portalAuth/);
  });

  it('sign-in: a code by email when SMS is not set up, never for sign-up, and refusals lead on', () => {
    const login = read('src/pages/Login.jsx');
    assert.match(login, /const emailCodeEnabled = authConfig\?\.emailCodeEnabled === true;/);
    const [signUp, signIn] = login.match(/const methods = isSignUp\n\s*\? (.*)\n\s*: (.*);/).slice(1);
    assert.ok(!signUp.includes("'email'"));
    assert.match(signIn, /emailCodeEnabled && \['email', t\("login\.method\.email"\), Mail\], smsEnabled && \['otp'/);
    const loginEn = JSON.parse(read('src/i18n/resources/en/pages/login.json'));
    assert.equal(loginEn.method.email, 'Email me a code');
    assert.match(login, /err\?\.reason !== 'two_factor_required' && err\?\.reason !== 'email_not_confirmed'/);
    assert.match(login, /t\('login\.head\.code_email', \{ email: email\.trim\(\) \}\)/);
    assert.match(loginEn.head.code_email, /^If there is an account for \{\{email\}\}, we sent it a 6-digit code/);
  });

  it('nothing promises a link before it was sent', () => {
    const invite = read('src/pages/AcceptInvitation.jsx');
    assert.match(invite, /verifyMail === "sent" \? \(\n\s*<Trans t=\{t\} i18nKey="invite\.verify_sent"/);
    assert.match(JSON.parse(read('src/i18n/resources/en/pages/invite.json')).verify_sent, /^Open the verification link we emailed/);
    assert.match(invite, /if \(!sent && !alreadyVerified\) throw new Error/);
    // "Forgot password?" (sign-in and invite pages) and the admins' "Send Password Reset" (Team, Platform Users, staff).
    assert.match(read('src/components/auth/ResetPasswordDialog.jsx'), /if \(!sent\) \{ setError\(t\("reset\.errors\.reset_email_failed"\)\)/);
    assert.match(read('src/components/auth/sendResetLink.js'), /if \(!sent\) \{\n\s*toast\.error\(t\("auth:reset_link\.send_failed"\)\)/);
    assert.match(read('src/components/settings/SubAccountStaffManager.jsx'), /const handleForgotPassword = \(\) => sendResetLink\(userForm\.email\);/);
    assert.match(read('src/pages/portal/MemberPortal.jsx'), /if \(!sent\) throw new Error\(t\("member\.auth_errors\.send_unavailable"\)\)/);
    assert.match(read('src/i18n/resources/en/portal.json'), /"send_unavailable": "We couldn’t send the sign-in link/);
  });

  it('the server callable the pages use is deployed to a listed region', () => {
    const regions = JSON.parse(read('functions/src/functionRegions.json'));
    assert.ok(regions['us-west1'].includes('authEmail'));
    assert.deepEqual(JSON.parse(read('functions/src/entryPoints.json')).authEmail, ['src/authEmail.js', 'authEmail']);
    assert.ok(regions['us-west1'].includes('passwordReset'));
    assert.deepEqual(JSON.parse(read('functions/src/entryPoints.json')).passwordReset, ['src/passwordReset.js', 'passwordReset']);
  });
});
