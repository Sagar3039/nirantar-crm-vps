import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HINT_COOKIE, readSignedIn, rememberSignedIn, forgetSignedIn } from '../src/lib/signedInHint.js';

const app = new URL('https://crm.inasuitcase.com/dashboard');
const site = new URL('https://inasuitcase.com/');
const jar = (loc, start = '') => {
  let value = start; const set = [];
  return { set, get cookie() { return value; }, set cookie(v) { set.push(v); value = /max-age=0;/.test(v) ? '' : v.split(';')[0]; } };
};

describe('signed-in name on the website', () => {
  it('the app writes it on the shared domain and the website reads it', () => {
    const doc = jar(app);
    rememberSignedIn('Asha Rao', doc, app);
    assert.match(doc.set[0], /domain=inasuitcase\.com; secure$/);
    assert.deepEqual(readSignedIn(doc.cookie, site), { name: 'Asha Rao', origin: 'https://crm.inasuitcase.com' });
  });
  it('only the address that set it removes it', () => {
    const doc = jar(app);
    rememberSignedIn('Asha', doc, app);
    forgetSignedIn(doc, site);
    assert.ok(readSignedIn(doc.cookie, site));
    forgetSignedIn(doc, app);
    assert.equal(readSignedIn(doc.cookie, site), null);
  });
  it('a foreign address or a broken value is ignored', () => {
    const c = (v) => `${HINT_COOKIE}=${encodeURIComponent(v)}`;
    for (const o of ['https://evil.test', 'javascript:alert(1)', 'https://inasuitcase.com.evil.test', 'http://crm.inasuitcase.com']) assert.equal(readSignedIn(c(JSON.stringify({ n: 'A', o })), site), null, o);
    assert.equal(readSignedIn(c('{oops'), site), null);
    assert.equal(readSignedIn('', site), null);
  });
  it('a host of its own keeps its cookie to itself', () => {
    const loc = new URL('http://localhost:5173/'); const doc = jar(loc);
    rememberSignedIn('A', doc, loc);
    assert.doesNotMatch(doc.set[0], /domain|secure/);
    assert.equal(readSignedIn(doc.cookie, loc).origin, 'http://localhost:5173');
  });
});
