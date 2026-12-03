/**
 * Integration tests: `@/lib/callable` AND `@/lib/vpsCallable` for pages mounted against the fake Firebase SDK
 * (aliased by vps-test-aliases.mjs). The callables answer from
 * firebase-mock's `callables` table, as they did through the Functions SDK mock before Firebase-zero. The real routing
 * of every callable to the VPS API is unit-tested in tests/callable-routes.test.js.
 */
import { callables } from './firebase-mock.js';

export { httpsCallable } from './firebase-mock.js';

/** src/lib/vpsCallable.js: the VPS callables answer from the same `callables` table. */
export async function callVps(name, data = {}) {
  return (callables[name] ? await callables[name](data) : null) ?? {};
}
export const vpsCallable = (name) => async (data) => ({ data: await callVps(name, data) });
export const errorCode = (err) => String(err?.code || '').replace(/^functions\//, '');

export async function vpsCall(route) {
  throw Object.assign(new Error(`VPS request not mocked: ${route?.method} ${route?.path}`), { code: 'unavailable' });
}
