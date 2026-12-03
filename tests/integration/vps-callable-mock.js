// Stand-in for src/lib/vpsCallable.js in page tests: the VPS callables answer from the same `callables` table the
// Firebase mock uses (callables.listAgencies = (payload) => ({ agencies: [] })), so a test sets one handler either way.
import { callables } from './firebase-mock.js';

export async function callVps(name, data = {}) {
  return (callables[name] ? await callables[name](data) : null) ?? {};
}
export const vpsCallable = (name) => async (data) => ({ data: await callVps(name, data) });
export const errorCode = (err) => String(err?.code || '').replace(/^functions\//, '');
