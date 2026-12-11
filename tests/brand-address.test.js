/**
 * Two addresses: the website on inasuitcase.com, the CRM on crm.inasuitcase.com (src/lib/brandAddress.js in the app,
 * @appElsewhere / @siteOnCrm in deploy/vps/caddy/Caddyfile on the server).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { APP_PATHS, isAppPath, rightAddress } from '../src/lib/brandAddress.js';
import { MARKETING_PATHS } from '../src/lib/publicPaths.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BRAND = { app: 'https://crm.inasuitcase.com', site: 'https://inasuitcase.com' };
const at = (url) => { const u = new URL(url); return rightAddress(u, BRAND); };

describe('the CRM opens on crm.inasuitcase.com', () => {
  it('sign-in and every CRM page move there, with what came after the address', () => {
    for (const p of ['/login', '/signup?plan=solo', '/dashboard', '/account/a1/contacts?x=1#y', '/settings?tab=billing', '/join/join_x', '/platform/users']) {
      assert.equal(at(`https://inasuitcase.com${p}`), `https://crm.inasuitcase.com${p}`);
      assert.equal(at(`https://crm.inasuitcase.com${p}`), null, 'already there');
    }
    assert.equal(at('https://support.inasuitcase.com/support'), 'https://crm.inasuitcase.com/support');
  });

  it('the website stays on inasuitcase.com', () => {
    for (const p of MARKETING_PATHS) assert.equal(at(`https://inasuitcase.com${p}`), null, p);
    for (const p of MARKETING_PATHS.filter((x) => x !== '/')) assert.equal(at(`https://crm.inasuitcase.com${p}`), `https://inasuitcase.com${p}`);
    assert.equal(at('https://crm.inasuitcase.com/'), 'https://crm.inasuitcase.com/login');
  });

  it('pages visitors open, and any other address, stay where they are', () => {
    for (const p of ['/book/a/b', '/f/a/b', '/pay/invoice/x', '/sign/x', '/s/a/b', '/portal/a', '/appointment/x', '/help-desk', '/status']) {
      assert.equal(at(`https://inasuitcase.com${p}`), null, p);
      assert.equal(at(`https://crm.inasuitcase.com${p}`), null, p);
    }
    for (const host of ['http://localhost:5173', 'https://srv2214325.hstgr.cloud', 'https://shop.example.com', 'https://staging.inasuitcase.com']) assert.equal(at(`${host}/login`), null, host);
    assert.equal(rightAddress(new URL('https://app.test/login'), { app: 'https://app.test', site: 'https://app.test' }), null, 'one address for both');
  });

  it('every signed-in route of the app is on the list', () => {
    const app = read('src/App.jsx');
    const signedIn = [...app.slice(app.indexOf('path="/launchpad"'), app.indexOf('Sub-account scoped routes')).matchAll(/path="\/([a-z-]+)/g)].map((m) => m[1]);
    const old = [...(/\{\[('\/[^\]]+)\]\.map/.exec(app)?.[1] || '').matchAll(/'\/([a-z-]+)'/g)].map((m) => m[1]);
    assert.ok(signedIn.length > 10 && old.length > 3);
    for (const p of ['login', 'signup', 'join', 'invite', 'account', 'platform', 'no-access', ...signedIn, ...old]) assert.ok(isAppPath(`/${p}`), p);
  });

  it('the server moves the same pages', () => {
    const caddy = read('deploy/vps/caddy/Caddyfile');
    const paths = (name) => /\n\t\tpath ([^\n]+)/.exec(caddy.slice(caddy.indexOf(`\t@${name} {`)))[1].split(' ');
    const firsts = [...new Set(paths('appElsewhere').map((p) => p.split('/')[1]))];
    assert.deepEqual(firsts.sort(), [...APP_PATHS].sort());
    const site = paths('siteOnCrm');
    for (const p of MARKETING_PATHS.filter((x) => x !== '/')) assert.ok(site.includes(p) || site.includes(`/${p.split('/')[1]}/*`), p);
    assert.match(caddy, /redir @appElsewhere https:\/\/crm\.\{\$BRAND_APEX\}\{uri\} 302/);
    assert.match(caddy, /redir @siteOnCrm https:\/\/\{\$BRAND_APEX\}\{uri\} 302/);
  });
});
