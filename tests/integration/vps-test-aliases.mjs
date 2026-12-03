/**
 * Integration tests: the Vite aliases that put the VPS fakes in place of the browser's VPS clients, shared by every
 * page test that seeds its fixtures in firebase-mock's `store` / `callables`:
 *   @/lib/callable, @/lib/vpsCallable   -> callable-mock.js      (callables answer from firebase-mock's `callables`)
 *   @/lib/tenancyApi, @/lib/tenancyWrites -> tenancy-vps-mock.js (Users / Agency / SubAccount / SystemSettings in `store`)
 * Tests that also read contacts / tags / phone through the VPS install store-api.mjs (a fetch fake) as well.
 */
import { fileURLToPath } from 'node:url';

const here = (f) => fileURLToPath(new URL(f, import.meta.url));
export const vpsAliases = () => [
  { find: /^@\/lib\/callable$/, replacement: here('./callable-mock.js') },
  { find: /^@\/lib\/vpsCallable$/, replacement: here('./callable-mock.js') },
  { find: /^@\/lib\/tenancyApi$/, replacement: here('./tenancy-vps-mock.js') },
  { find: /^@\/lib\/tenancyWrites$/, replacement: here('./tenancy-vps-mock.js') },
];
