import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { HINT_COOKIE, readSignedIn, rememberSignedIn, forgetSignedIn, watchAccountNav } from '../src/lib/signedInHint.js';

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
  it("a sign-in left on the website's own address from before never hides the CRM's", () => {
    const doc = jar(app);
    rememberSignedIn('Asha', doc, app);
    rememberSignedIn('Asha', doc, site);
    assert.equal(doc.set.length, 1, 'the website writes nothing');
    assert.deepEqual(readSignedIn(doc.cookie, site), { name: 'Asha', origin: 'https://crm.inasuitcase.com' });
    const old = `${HINT_COOKIE}=${encodeURIComponent(JSON.stringify({ n: 'Asha', o: 'https://inasuitcase.com' }))}`;
    assert.equal(readSignedIn(old, site), null);
  });
  it('the name appears when they come back to the tab after signing in', () => {
    const dom = new JSDOM('<div id="p"><div class="nav__actions"><a href="/login">Sign in</a><a href="/signup">Start</a></div></div>', { url: 'https://inasuitcase.com/' });
    const { window: w } = dom;
    globalThis.window = w;
    try {
      const host = w.document.getElementById('p');
      const stop = watchAccountNav(host, w);
      assert.match(host.textContent, /Sign in/);
      w.document.cookie = `${HINT_COOKIE}=${encodeURIComponent(JSON.stringify({ n: 'Asha Rao', o: 'https://crm.inasuitcase.com' }))}; path=/; secure`;
      w.document.dispatchEvent(new w.Event('visibilitychange'));
      assert.match(host.textContent, /Asha Rao/);
      assert.equal(host.querySelector('.nav__account').getAttribute('href'), 'https://crm.inasuitcase.com/login');
      stop();
    } finally { delete globalThis.window; }
  });
  it('a host of its own keeps its cookie to itself', () => {
    const loc = new URL('http://localhost:5173/'); const doc = jar(loc);
    rememberSignedIn('A', doc, loc);
    assert.doesNotMatch(doc.set[0], /domain|secure/);
    assert.equal(readSignedIn(doc.cookie, loc).origin, 'http://localhost:5173');
  });
});
