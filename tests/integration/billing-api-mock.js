// Stand-in for src/lib/billingApi.js in the billing integration test: every call is recorded and answered by
// `state.handler(action, data, target)`, which the test swaps per scenario.
export const calls = [];
export const state = { handler: async () => ({}) };

export const agencyTarget = (user) => ({ scope: 'agency', agencyId: user?.agencyId || user?.agency_id || undefined });
export const subTarget = (accountId) => ({ scope: 'subaccount', accountId });
export const bill = async (target, action, data = {}) => {
  calls.push({ target, action, data });
  return state.handler(action, data, target);
};
export const catalog = async () => state.handler('catalog', {});
export const cardSetup = async () => ({ mode: 'test' });
// SaaS callable: recorded with `saas: true` and answered by `state.saasHandler(action, data, target)` when a test sets one.
export const saas = async (target, action, data = {}) => {
  calls.push({ target, action, data, saas: true });
  return state.saasHandler ? state.saasHandler(action, data, target) : {};
};
export const fetchAccess = async () => ({});
export const createSubAccountApi = async () => ({});
export const pay = async () => ({});
export const publicPay = async () => ({});
export const payHub = async () => ({});
export const payPublic = async () => ({});
export const createPaymentLinkForContact = async () => ({});
export const saveBase64Pdf = () => {};
