/**
 * Browser error reporting (src/lib/errorReporting.js) and the public status page's logic (src/lib/statusModel.js):
 *  - addresses lose query strings, fragments and secret path parts; messages lose e-mails, phone numbers, tokens
 *  - noise is dropped (ResizeObserver, cancelled requests, browser extensions, cross-origin "Script error.")
 *  - the same error is sent once, at most 10 per page load, page-download failures once and under their own name
 *  - reporting is off on localhost / emulator builds / customers' own domains and stops when the server says so
 *  - what the browser sends is exactly what the server accepts (functions/src/observability.js)
 *  - the wiring: installed in main.jsx, every error boundary reports, /status is public and noindexed
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  BUILD_ID, LIMITS, accountIdFromPath, buildReport, createReporter, describeError, endpointUrl, installErrorReporting,
  isChunkLoadMessage, noiseReason, redactPath, reportBoundaryError, scrubText, shouldReport, stripUrl,
} from '../src/lib/errorReporting.js';
import { fetchHealth, interpretHealth } from '../src/lib/statusModel.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const server = createRequire(import.meta.url)('../functions/src/observability.js');

const HREF = 'https://nirantarcrm.web.app/account/acc_1/contacts?ref=PARTNER1&oobCode=SECRET#section';
const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJ1aWQiOiJ1c2VyXzEifQ.c2lnbmF0dXJl';
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

function makeError(message = 'x is not a function', { name = 'TypeError', frame = 'save', file = 'Contacts-AbCdEf12.js' } = {}) {
  const err = new Error(message);
  err.name = name;
  err.stack = `${name}: ${message}\n    at ${frame} (https://nirantarcrm.web.app/assets/${file}:1:2345)\n    at onClick (https://nirantarcrm.web.app/assets/index-ZyXwVu98.js?v=3:9:10)`;
  return err;
}

function makeReporter(options = {}) {
  const sent = [];
  const reporter = createReporter({
    send: async (report) => { sent.push(report); return 204; },
    getHref: () => HREF,
    ...options,
  });
  return { reporter, sent };
}

describe('error reporting: addresses and text', () => {
  it('strips query strings and fragments from addresses', () => {
    assert.equal(stripUrl(HREF), 'https://nirantarcrm.web.app/account/acc_1/contacts');
    assert.equal(stripUrl('https://nirantarcrm.web.app/login?apiKey=k&oobCode=CODE&mode=signIn'), 'https://nirantarcrm.web.app/login');
    assert.equal(stripUrl('https://nirantarcrm.web.app/signup#ref=PARTNER1'), 'https://nirantarcrm.web.app/signup');
    assert.equal(stripUrl('not a url'), '');
  });

  it('keeps a stack frame\'s line and column, unless a query string sat in front of them', () => {
    assert.equal(stripUrl('https://nirantarcrm.web.app/assets/index-AbCdEf12.js:1:2345'), 'https://nirantarcrm.web.app/assets/index-AbCdEf12.js:1:2345');
    assert.equal(stripUrl('https://nirantarcrm.web.app/assets/a.js?code=123456:7:8'), 'https://nirantarcrm.web.app/assets/a.js');
  });

  it('never keeps the secret part of checkout, signing, appointment and invitation links', () => {
    assert.equal(redactPath('/pay/invoice/0a1b2c'), '/pay/invoice/[redacted]');
    assert.equal(redactPath('/sign/AbC-dEf_123'), '/sign/[redacted]');
    assert.equal(redactPath('/appointment/appt123.Zm9vYmFy_-'), '/appointment/[redacted]');
    assert.equal(redactPath('/join/inv_abc-DEF_1'), '/join/[redacted]');
    assert.equal(redactPath('/invite/inv_abc-DEF_1'), '/invite/[redacted]');
    assert.equal(redactPath(`/x/${'aB3_'.repeat(8)}/y`), '/x/[redacted]/y');
    assert.equal(redactPath('/account/acc_1/contacts/contact_42'), '/account/acc_1/contacts/contact_42');
    assert.equal(stripUrl('https://nirantarcrm.web.app/sign/AbC-dEf_123?x=1'), 'https://nirantarcrm.web.app/sign/[redacted]');
  });

  it('blanks e-mail addresses, phone numbers, sign-in tokens and long random strings in messages', () => {
    assert.equal(
      scrubText(`Could not text +1 (415) 555-0100 or mail jane.doe+crm@example.co.uk, token ${TOKEN}, key ${'k9'.repeat(20)}`, { numbers: true }),
      'Could not text [number] or mail [email], token [token], key [redacted]'
    );
    assert.equal(scrubText('Open https://nirantarcrm.web.app/pay/invoice/tok123?sig=abc now', { numbers: true }), 'Open https://nirantarcrm.web.app/pay/invoice/[redacted] now');
    assert.equal(scrubText('Minified React error #310; 3 of 12 items', { numbers: true }), 'Minified React error #310; 3 of 12 items');
  });

  it('reads the sub-account from the address', () => {
    assert.equal(accountIdFromPath('/account/acc_1/contacts'), 'acc_1');
    assert.equal(accountIdFromPath('/portal/acc_2'), 'acc_2');
    assert.equal(accountIdFromPath('/f/acc_3/form_1'), 'acc_3');
    assert.equal(accountIdFromPath('/dashboard'), '');
    assert.equal(accountIdFromPath('/account/bad id/contacts'), '');
  });
});

describe('error reporting: what counts as noise', () => {
  it('drops ResizeObserver loop warnings', () => {
    assert.equal(noiseReason({ message: 'ResizeObserver loop limit exceeded' }), 'resize_observer');
    assert.equal(noiseReason({ message: 'ResizeObserver loop completed with undelivered notifications.' }), 'resize_observer');
  });

  it('drops cancelled requests', () => {
    assert.equal(noiseReason({ name: 'AbortError', message: 'anything' }), 'cancelled');
    for (const message of ['The user aborted a request.', 'signal is aborted without reason', 'The operation was aborted.', 'Fetch is aborted', 'cancelled', 'canceled', 'AbortError: The operation was aborted']) {
      assert.equal(noiseReason({ name: 'Error', message }), 'cancelled', message);
    }
    assert.equal(noiseReason({ name: 'FirebaseError', message: 'Transaction was aborted because of contention' }), null, 'a real failure that merely mentions "aborted" is kept');
  });

  it('drops errors that come from browser extensions', () => {
    for (const frame of ['chrome-extension://abcdef/content.js:1:2', 'moz-extension://abc/inject.js:3:4', 'safari-web-extension://abc/x.js:5:6', 'webkit-masked-url://hidden/:1:1']) {
      assert.equal(noiseReason({ message: 'boom', stack: `Error: boom\n    at f (${frame})` }), 'browser_extension', frame);
      assert.equal(noiseReason({ message: 'boom', filename: frame }), 'browser_extension', frame);
    }
  });

  it('drops the detail-free "Script error." of another site\'s script', () => {
    assert.equal(noiseReason({ message: 'Script error.' }), 'cross_origin_script');
    assert.equal(noiseReason({ message: 'Script error.', stack: 'Error\n    at f (https://nirantarcrm.web.app/assets/a.js:1:2)' }), null);
    assert.equal(noiseReason({ name: 'TypeError', message: 'Failed to fetch' }), null, 'a failed request is worth knowing about');
  });

  it('keeps real errors', () => {
    assert.equal(noiseReason({ name: 'TypeError', message: "Cannot read properties of undefined (reading 'name')", stack: makeError().stack }), null);
  });
});

describe('error reporting: describing what was thrown', () => {
  it('handles errors, strings, plain objects and nothing at all without leaking object contents', () => {
    assert.deepEqual(describeError(makeError('boom')), { name: 'TypeError', message: 'boom', stack: makeError('boom').stack });
    assert.deepEqual(describeError('plain text', { fallbackName: 'UnhandledRejection' }), { name: 'UnhandledRejection', message: 'plain text', stack: '' });
    const fromObject = describeError({ email: 'bob@example.com', phone: '+14155550100', status: 500 });
    assert.equal(fromObject.message, 'A value that is not an error was thrown (object with keys: email, phone, status)');
    assert.ok(!fromObject.message.includes('bob@example.com'));
    assert.equal(describeError(undefined).message, 'A value that is not an error was thrown (undefined)');
    assert.equal(describeError(null).message, 'A value that is not an error was thrown (null)');
    assert.equal(describeError(0).message, 'A value that is not an error was thrown (number)');
    const hostile = { get name() { return 'X'; }, get message() { return ''; } };
    assert.equal(typeof describeError(hostile).message, 'string');
  });

  it('builds a report with only the allowed fields', () => {
    const { report, fingerprint } = buildReport({ value: makeError('Could not save bob@example.com'), href: HREF, build: '20261119-1432-695366c' });
    assert.deepEqual(report, {
      source: 'error',
      url: 'https://nirantarcrm.web.app/account/acc_1/contacts',
      build: '20261119-1432-695366c',
      accountId: 'acc_1',
      kind: 'error',
      name: 'TypeError',
      message: 'Could not save [email]',
      stack: 'TypeError: Could not save [email]\n    at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:2345)\n    at onClick (https://nirantarcrm.web.app/assets/index-ZyXwVu98.js)',
    });
    assert.equal(fingerprint, 'TypeError|Could not save [email]|at save (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:2345)');
    assert.ok(!JSON.stringify(report).includes('SECRET') && !JSON.stringify(report).includes('PARTNER1'));
  });

  it('caps every field', () => {
    const err = makeError('word '.repeat(400));
    err.stack = Array.from({ length: 200 }, (_, i) => `    at fn${i} (https://nirantarcrm.web.app/assets/a.js:${i}:1) ${'p'.repeat(500)}`).join('\n');
    const { report } = buildReport({ value: err, href: `https://nirantarcrm.web.app/${'seg/'.repeat(300)}`, componentStack: Array.from({ length: 300 }, (_, i) => `    at Component${i}`).join('\n') });
    assert.ok(report.message.length <= LIMITS.message);
    assert.ok(report.stack.length <= LIMITS.stack);
    assert.ok(report.stack.split('\n').length <= LIMITS.stackLines);
    assert.ok(report.stack.split('\n').every((line) => line.length <= LIMITS.line));
    assert.ok(report.componentStack.length <= LIMITS.componentStack);
    assert.ok(report.url.length <= LIMITS.url);
    assert.ok(Buffer.byteLength(JSON.stringify({ ...report, idToken: 't'.repeat(4096) })) < server.LIMITS.bodyBytes, 'always fits the server\'s size cap, ID token included');
  });

  it('uses the event\'s file and line when the browser gives no Error object', () => {
    const { report } = buildReport({ value: null, event: { message: 'Uncaught SyntaxError: Unexpected token', filename: 'https://nirantarcrm.web.app/assets/a.js?v=2', lineno: 3, colno: 9 }, href: HREF });
    assert.equal(report.message, 'Uncaught SyntaxError: Unexpected token');
    assert.equal(report.stack, '    at <anonymous> (https://nirantarcrm.web.app/assets/a.js:3:9)');
  });

  it('gives page-download failures their own name and one group per page file', () => {
    for (const message of [
      'Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js',
      'error loading dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js',
      'Importing a module script failed.',
      'Loading chunk 12 failed.',
      'Loading CSS chunk 7 failed.',
      'Unable to preload CSS for /assets/Contacts-AbCdEf12.css',
    ]) {
      assert.equal(isChunkLoadMessage(message), true, message);
      const built = buildReport({ value: new TypeError(message), href: HREF });
      assert.equal(built.report.kind, 'chunk_load', message);
      assert.equal(built.report.name, 'ChunkLoadError', message);
      assert.equal(built.fingerprint, 'chunk_load');
      assert.ok(!('stack' in built.report));
    }
    assert.equal(isChunkLoadMessage('x is not a function'), false);
    const a = buildReport({ value: new TypeError('Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js'), href: HREF }).report.message;
    const b = buildReport({ value: new TypeError('Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-Zz9_yY8-.js'), href: HREF }).report.message;
    assert.equal(a, 'Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-[hash].js');
    assert.equal(a, b, 'the same page file from two builds groups together');
  });
});

describe('error reporting: what gets sent', () => {
  it('sends an error once, however often it repeats', async () => {
    const { reporter, sent } = makeReporter();
    assert.equal(reporter.capture(makeError()), 'sent');
    for (let i = 0; i < 20; i++) assert.equal(reporter.capture(makeError()), 'duplicate');
    assert.equal(reporter.capture(makeError(), { source: 'react', componentStack: '\n    at Contacts' }), 'duplicate', 'the same crash seen by an error boundary is not a second report');
    assert.equal(reporter.capture(makeError('y is undefined')), 'sent', 'a different message is a different error');
    assert.equal(reporter.capture(makeError('x is not a function', { frame: 'remove' })), 'sent', 'the same message from another place is a different error');
    await tick();
    assert.equal(sent.length, 3);
    assert.deepEqual(reporter.stats(), { sent: 3, stopped: false, distinct: 3 });
  });

  it('stops at the cap for one page load', async () => {
    const { reporter, sent } = makeReporter();
    const results = Array.from({ length: 25 }, (_, i) => reporter.capture(makeError(`failure number ${i}`)));
    assert.deepEqual(results.slice(0, LIMITS.perSession), Array(LIMITS.perSession).fill('sent'));
    assert.deepEqual(results.slice(LIMITS.perSession), Array(25 - LIMITS.perSession).fill('capped'));
    await tick();
    assert.equal(LIMITS.perSession, 10);
    assert.equal(sent.length, 10);
  });

  it('reports a failed page download once, even when several files fail', async () => {
    const { reporter, sent } = makeReporter();
    assert.equal(reporter.capture(new TypeError('Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js')), 'sent');
    assert.equal(reporter.capture(new TypeError('Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Deals-AbCdEf12.js')), 'duplicate');
    assert.equal(reporter.capture(new Error('Loading chunk 4 failed.'), { source: 'react' }), 'duplicate');
    await tick();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].kind, 'chunk_load');
  });

  it('does not spend the cap on noise', async () => {
    const { reporter, sent } = makeReporter();
    assert.equal(reporter.capture(new Error('ResizeObserver loop limit exceeded')), 'noise:resize_observer');
    assert.equal(reporter.capture(Object.assign(new Error('The user aborted a request.'), { name: 'AbortError' }), { source: 'unhandledrejection' }), 'noise:cancelled');
    assert.equal(reporter.capture(null, { event: { message: 'Script error.', filename: '', lineno: 0, colno: 0 } }), 'noise:cross_origin_script');
    assert.equal(reporter.capture(null, { event: { message: 'boom', filename: 'chrome-extension://abc/content.js', lineno: 1, colno: 1 } }), 'noise:browser_extension');
    await tick();
    assert.equal(sent.length, 0);
    assert.equal(reporter.stats().sent, 0);
  });

  it('sends nothing while offline, and reports the error if it happens again once back online', async () => {
    let online = false;
    const { reporter, sent } = makeReporter({ isOnline: () => online });
    assert.equal(reporter.capture(new TypeError('Failed to fetch'), { source: 'unhandledrejection' }), 'offline');
    assert.equal(reporter.capture(makeError()), 'offline');
    await tick();
    assert.equal(sent.length, 0);
    assert.deepEqual(reporter.stats(), { sent: 0, stopped: false, distinct: 0 }, 'being offline never switches reporting off');
    online = true;
    assert.equal(reporter.capture(makeError()), 'sent');
    await tick();
    assert.equal(sent.length, 1);
  });

  it('does nothing when reporting is off', async () => {
    const { reporter, sent } = makeReporter({ enabled: false });
    assert.equal(reporter.capture(makeError()), 'disabled');
    await tick();
    assert.equal(sent.length, 0);
  });

  it('stops for the rest of the page load when the server says to (429 / 403 / 404)', async () => {
    for (const status of [429, 403, 404]) {
      const sent = [];
      const reporter = createReporter({ send: async (r) => { sent.push(r); return status; }, getHref: () => HREF });
      assert.equal(reporter.capture(makeError('first')), 'sent');
      await tick();
      assert.equal(reporter.capture(makeError('second')), 'stopped', String(status));
      assert.equal(sent.length, 1);
    }
  });

  it('gives up after two failed sends in a row, and keeps going after a single one', async () => {
    let fail = true;
    const sent = [];
    const reporter = createReporter({ send: async (r) => { sent.push(r); if (fail) throw new TypeError('Failed to fetch'); return 204; }, getHref: () => HREF });
    assert.equal(reporter.capture(makeError('one')), 'sent');
    await tick();
    fail = false;
    assert.equal(reporter.capture(makeError('two')), 'sent');
    await tick();
    fail = true;
    assert.equal(reporter.capture(makeError('three')), 'sent');
    await tick();
    assert.equal(reporter.capture(makeError('four')), 'sent');
    await tick();
    assert.equal(reporter.capture(makeError('five')), 'stopped');
    assert.equal(sent.length, 4);
  });

  it('never throws, whatever it is given', async () => {
    const hostile = new Proxy({}, { get() { throw new Error('trap'); }, ownKeys() { throw new Error('trap'); } });
    const throwingSend = createReporter({ send: () => { throw new Error('send exploded'); }, getHref: () => HREF });
    const throwingHref = createReporter({ send: async () => 204, getHref: () => { throw new Error('no location'); } });
    for (const value of [undefined, null, 0, '', Symbol('s'), hostile, () => {}, { message: 42 }, new Error('')]) {
      assert.doesNotThrow(() => throwingSend.capture(value, { source: 'unhandledrejection' }));
      assert.doesNotThrow(() => throwingHref.capture(value));
    }
    assert.doesNotThrow(() => throwingSend.capture(makeError(), { source: 'react', componentStack: { not: 'a string' }, event: 'nonsense' }));
    assert.doesNotThrow(() => throwingSend.capture(makeError('second'), null));
    assert.doesNotThrow(() => createReporter({ send: async () => 204, isOnline: () => { throw new Error('no navigator'); } }).capture(makeError()));
    assert.equal(throwingHref.capture(makeError()), 'failed');
    assert.doesNotThrow(() => reportBoundaryError(makeError(), '\n    at Page'));
    assert.equal(reportBoundaryError(makeError()), 'disabled', 'before install (and outside a browser) boundary reports go nowhere');
    assert.doesNotThrow(() => installErrorReporting(), 'safe to call where there is no window');
    await tick();
  });
});

describe('error reporting: where it runs', () => {
  it('is on for the app\'s own hosts only', () => {
    assert.equal(shouldReport({ hostname: 'nirantarcrm.web.app' }), true);
    assert.equal(shouldReport({ hostname: 'nirantarcrm.firebaseapp.com' }), true);
    assert.equal(shouldReport({ hostname: 'nirantarcrm--pr-12-abc.web.app' }), true);
    assert.equal(shouldReport({ hostname: 'app.example.com', appHosts: 'app.example.com, crm.example.org' }), true);
    assert.equal(shouldReport({ hostname: 'www.customer-site.com' }), false, 'a customer\'s own domain (published site)');
  });

  it('is off on localhost, LAN addresses, dev servers and emulator builds', () => {
    for (const hostname of ['localhost', '127.0.0.1', '[::1]', 'app.localhost', 'crm.test', 'printer.local', '192.168.1.20', '10.0.0.5', '172.16.4.4', '']) {
      assert.equal(shouldReport({ hostname }), false, hostname);
    }
    assert.equal(shouldReport({ hostname: 'nirantarcrm.web.app', dev: true }), false);
    assert.equal(shouldReport({ hostname: 'nirantarcrm.web.app', emulator: true }), false);
  });

  it('sends to the us-central1 endpoint (the emulator when one is in use)', () => {
    assert.equal(endpointUrl('reportClientError', {}), 'https://us-central1-nirantarcrm.cloudfunctions.net/reportClientError');
    assert.equal(endpointUrl('healthz', {}), 'https://us-central1-nirantarcrm.cloudfunctions.net/healthz');
    assert.equal(endpointUrl('healthz', { VITE_USE_FIREBASE_EMULATOR: 'true', VITE_FIREBASE_PROJECT_ID: 'demo-x' }), 'http://127.0.0.1:5001/demo-x/us-central1/healthz');
    assert.equal(BUILD_ID, 'dev', 'outside a build there is no build id');
  });
});

describe('error reporting: browser and server agree', () => {
  it('a report built in the browser passes the server\'s checks unchanged', () => {
    const cases = [
      buildReport({ value: makeError('Could not save bob@example.com'), href: HREF, build: '20261119-1432-695366c', componentStack: '\n    at Contacts (https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js:1:99)\n    at Layout', source: 'react' }),
      buildReport({ value: new TypeError('Failed to fetch dynamically imported module: https://nirantarcrm.web.app/assets/Contacts-AbCdEf12.js'), href: 'https://nirantarcrm.web.app/pay/invoice/SECRETTOKEN?x=1', build: '20261119-1432' }),
      buildReport({ value: 'rejected with text', source: 'unhandledrejection', href: 'https://nirantarcrm.web.app/sign/SIGNTOKEN', build: 'dev' }),
      buildReport({ value: null, event: { message: 'Uncaught SyntaxError: x', filename: 'https://nirantarcrm.web.app/assets/a.js', lineno: 3, colno: 9 }, href: 'https://nirantarcrm.web.app/', build: 'dev' }),
    ];
    for (const { report } of cases) {
      const parsed = server.parseReport(JSON.stringify({ ...report, idToken: TOKEN }));
      assert.equal(parsed.ok, true);
      assert.equal(parsed.idToken, TOKEN);
      const expected = { componentStack: '', stack: '', accountId: '', ...report };
      assert.deepEqual(parsed.report, expected);
      const line = JSON.stringify(server.buildLogEntry({ report: parsed.report }));
      assert.ok(!/SECRETTOKEN|SIGNTOKEN|oobCode|PARTNER1|bob@example\.com/.test(line));
    }
  });

  it('the browser never sends more than the server accepts', () => {
    assert.ok(LIMITS.message <= server.CAPS.message);
    assert.ok(LIMITS.stack <= server.CAPS.stack);
    assert.ok(LIMITS.stackLines <= server.CAPS.stackLines);
    assert.ok(LIMITS.componentStack <= server.CAPS.componentStack);
    assert.ok(LIMITS.url <= server.CAPS.url);
    assert.ok(LIMITS.name <= server.CAPS.name);
    assert.ok(LIMITS.perSession <= server.LIMITS.perIpPerMinute, 'one page load can never trip the per-IP limit by itself');
  });
});

describe('error reporting: wiring', () => {
  it('is installed once at startup, before the app renders', () => {
    const main = read('src/main.jsx');
    assert.match(main, /import \{ installErrorReporting \} from '@\/lib\/errorReporting'/);
    assert.ok(main.indexOf('installErrorReporting();') > 0);
    assert.ok(main.indexOf('installErrorReporting();') < main.indexOf('createRoot('), 'installed before the first render');
  });

  it('stays out of the Firebase SDK so the marketing and visitor pages stay small', () => {
    const src = read('src/lib/errorReporting.js');
    const imports = [...src.matchAll(/^import .* from ["']([^"']+)["'];?$/gm)].map((m) => m[1]);
    assert.deepEqual(imports, ['./publicPaths.js']);
    assert.ok(!/import\(/.test(src), 'no lazy imports either');
  });

  it('every React error boundary reports what it catches', () => {
    const boundaries = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) walk(rel);
        else if (/\.(jsx?|tsx?)$/.test(entry.name) && /componentDidCatch\s*\(/.test(read(rel))) boundaries.push(rel);
      }
    };
    walk('src');
    assert.ok(boundaries.includes('src/components/PageErrorBoundary.jsx'));
    for (const file of boundaries) {
      const src = read(file);
      const catches = src.match(/componentDidCatch\s*\([^)]*\)\s*\{[^}]*\}/g) || [];
      assert.ok(catches.length > 0 && catches.every((body) => body.includes('reportBoundaryError(')), `${file} must call reportBoundaryError in componentDidCatch`);
    }
  });

  it('signed-in reports carry an ID token, and only the signed-in app loads that code', () => {
    assert.match(read('src/App.jsx'), /import '@\/lib\/errorReportingIdentity';/);
    assert.ok(!read('src/main.jsx').includes('errorReportingIdentity'));
    assert.match(read('src/lib/errorReportingIdentity.js'), /setErrorReportingIdentity\(/);
  });

  it('the build stamps a build id', () => {
    assert.match(read('vite.config.js'), /__APP_BUILD_ID__: JSON\.stringify\(buildId\(\)\)/);
  });
});

describe('status page', () => {
  const okBody = { ok: true, time: '2026-11-19T12:00:00.000Z', checks: { functions: { ok: true }, firestore: { ok: true, ms: 41.6, checkedAt: '2026-11-19T12:00:00.000Z' } } };
  const states = (view) => Object.fromEntries(view.rows.map((r) => [r.key, r.state]));

  it('everything answered', () => {
    const view = interpretHealth({ httpStatus: 200, body: okBody });
    assert.equal(view.overall, 'ok');
    assert.equal(view.headline, 'Everything is working');
    assert.deepEqual(states(view), { website: 'ok', functions: 'ok', firestore: 'ok' });
    assert.equal(view.rows.find((r) => r.key === 'firestore').note, 'Answered in 42 ms');
    assert.deepEqual(view.rows.map((r) => r.label), ['Website', 'App servers', 'Database']);
  });

  it('the database is not answering', () => {
    const body = { ok: false, time: 't', checks: { functions: { ok: true }, firestore: { ok: false, ms: 2500, error: 'timeout' } } };
    const view = interpretHealth({ httpStatus: 503, body });
    assert.equal(view.overall, 'degraded');
    assert.deepEqual(states(view), { website: 'ok', functions: 'ok', firestore: 'problem' });
    assert.equal(view.rows.find((r) => r.key === 'firestore').note, 'Took too long to answer');
    const other = interpretHealth({ httpStatus: 503, body: { ...body, checks: { ...body.checks, firestore: { ok: false, error: 'unavailable' } } } });
    assert.equal(other.rows.find((r) => r.key === 'firestore').note, 'Did not answer');
  });

  it('the app servers are not answering', () => {
    for (const answer of [
      { failed: true, online: true },
      { httpStatus: 500, body: null },
      { httpStatus: 404, body: { error: 'not found' } },
      { httpStatus: 429, body: null },
      { httpStatus: 200, body: '<html>' },
      { httpStatus: 200, body: { ok: true } },
    ]) {
      const view = interpretHealth(answer);
      assert.equal(view.overall, 'down', JSON.stringify(answer));
      assert.deepEqual(states(view), { website: 'ok', functions: 'problem', firestore: 'unknown' });
    }
  });

  it('a 200 that says ok:false is not shown as healthy', () => {
    assert.equal(interpretHealth({ httpStatus: 200, body: { ...okBody, ok: false } }).overall, 'degraded');
    assert.equal(interpretHealth({ httpStatus: 503, body: okBody }).overall, 'degraded');
  });

  it('being offline is told apart from the app being down', () => {
    const view = interpretHealth({ failed: true, online: false });
    assert.equal(view.overall, 'offline');
    assert.equal(view.headline, 'You are offline');
    assert.deepEqual(states(view), { website: 'ok', functions: 'unknown', firestore: 'unknown' });
  });

  it('the copy has no internal names', () => {
    const views = [
      interpretHealth({ httpStatus: 200, body: okBody }),
      interpretHealth({ httpStatus: 503, body: { ok: false, checks: { firestore: { ok: false } } } }),
      interpretHealth({ failed: true }),
      interpretHealth({ failed: true, online: false }),
    ];
    const text = JSON.stringify(views.map((v) => [v.headline, v.detail, v.rows.map((r) => [r.label, r.description, r.note])]));
    assert.ok(!/firestore|cloud function|healthz|endpoint|backend|503/i.test(text), text);
  });

  it('fetchHealth never rejects and gives up on a hung request', async () => {
    const ok = await fetchHealth('https://x/healthz', { fetchImpl: async () => ({ status: 200, json: async () => okBody }) });
    assert.deepEqual(ok, { httpStatus: 200, body: okBody, failed: false });
    const notJson = await fetchHealth('https://x/healthz', { fetchImpl: async () => ({ status: 502, json: async () => { throw new SyntaxError('html'); } }) });
    assert.deepEqual(notJson, { httpStatus: 502, body: null, failed: false });
    const refused = await fetchHealth('https://x/healthz', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
    assert.deepEqual(refused, { httpStatus: 0, body: null, failed: true });
    const hung = await fetchHealth('https://x/healthz', {
      timeoutMs: 20,
      fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
    });
    assert.deepEqual(hung, { httpStatus: 0, body: null, failed: true });
    let options;
    await fetchHealth('https://x/healthz', { fetchImpl: async (_url, o) => { options = o; return { status: 200, json: async () => okBody }; } });
    assert.equal(options.cache, 'no-store');
    assert.equal(options.credentials, 'omit');
  });

  it('is a public route, shown without waiting for sign-in, and kept out of search results', () => {
    const app = read('src/App.jsx');
    assert.match(app, /<Route path="\/status" element=\{<StatusPage \/>\} \/>/);
    assert.match(app, /const isStaticPublicRoute = .*isStatusRoute/);
    assert.match(app, /isInviteRoute \|\|\s*isStatusRoute;/);
    const page = read('src/pages/StatusPage.jsx');
    assert.match(page, /robots: NOINDEX/);
    assert.match(page, /endpointUrl\("systemHealth"\)/);
    assert.ok(!/useAuth|@\/lib\/firebase|httpsCallable/.test(page), 'the status page must not depend on sign-in or the Firebase SDK');
    const headers = JSON.parse(read('firebase.json')).hosting.headers;
    const noindex = headers.filter((h) => h.headers.some((x) => x.key === 'X-Robots-Tag' && /noindex/.test(x.value))).map((h) => h.source);
    assert.ok(noindex.some((source) => /[(|]status[|)]/.test(source)), 'firebase.json sends X-Robots-Tag: noindex for /status');
  });
});
