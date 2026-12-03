/**
 * Integration tests: `@/lib/callable` for pages mounted against the fake Firebase SDK. The callables answer from
 * firebase-mock's `callables` table, as they did through the Functions SDK mock before Firebase-zero. The real routing
 * of every callable to the VPS API is unit-tested in tests/callable-routes.test.js.
 */
export { httpsCallable } from './firebase-mock.js';

export async function vpsCall(route) {
  throw Object.assign(new Error(`VPS request not mocked: ${route?.method} ${route?.path}`), { code: 'unavailable' });
}
