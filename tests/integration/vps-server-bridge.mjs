/**
 * Page tests against the REAL VPS API: server/src/app.js on a real PostgreSQL (embedded, server/test/helpers/pg.js,
 * every migration applied), with the server tests' fixture people and sub-accounts (S1 / S2, tokens "tok:<uid>").
 * The page's fetch() of /v1/... is answered by app.inject (no network), signed in as `uid`.
 *
 *   const vps = await startVpsServer({ uid: 'agencyOwner' });
 *   vps.pool                  the database (seed with SQL)
 *   vps.requests              [{ method, path, body }] the page sent
 *   await vps.stop()
 * Needs `npm ci` in server/ (embedded-postgres).
 */
import { startPg } from '../../server/test/helpers/pg.js';
import { fakeIdentity } from '../../server/test/helpers/fixtures.js';
import { seedTenancy } from '../../server/test/helpers/tenancy.js';
import { buildApp } from '../../server/src/app.js';

export async function startVpsServer({ uid = 'agencyOwner' } = {}) {
  const db = await startPg();
  await seedTenancy(db.pool);
  const app = buildApp({ pool: db.pool, identity: fakeIdentity({ locks: {}, maintenance: false }), hub: null, config: { logger: false, streamSecret: 's', corsOrigins: [] } });
  await app.ready();
  const requests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url), 'http://localhost');
    if (!u.pathname.startsWith('/v1/')) return realFetch(url, init);
    const method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: u.pathname, search: u.search, body });
    // The live stream is not faked: the page reloads lists itself after its own writes.
    if (u.pathname === '/v1/stream-tickets') return new Response('{"error":{"message":"no stream in tests"}}', { status: 503, headers: { 'content-type': 'application/json' } });
    // The content-type the page really sent (QA 2026-12-06): a DELETE with "content-type: application/json" and no
    // body is refused by Fastify with 400 in production; rebuilding the header from the body hid that here.
    const sent = init.headers instanceof Headers ? init.headers.get('content-type') : Object.entries(init.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
    const contentType = sent || (body !== undefined ? 'application/json' : null);
    const r = await app.inject({ method, url: u.pathname + u.search, headers: { authorization: `Bearer tok:${uid}`, ...(contentType ? { 'content-type': contentType } : {}) }, ...(body !== undefined ? { payload: body } : {}) });
    return new Response(r.body, { status: r.statusCode, headers: { 'content-type': r.headers['content-type'] || 'application/json' } });
  };
  return {
    pool: db.pool,
    requests,
    app,
    async stop() {
      globalThis.fetch = realFetch;
      await app.close();
      await db.stop();
    },
  };
}
