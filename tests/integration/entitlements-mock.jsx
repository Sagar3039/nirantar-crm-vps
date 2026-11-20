export const EntitlementsProvider = ({ children }) => children;
const ent = { ready: true, permissive: true, state: 'active', error: false, hasFeature: () => true, hasModule: () => true, limit: () => -1, limits: {}, usage: null, addons: [], refresh() {} };
export const useEntitlements = () => ent;
// The same object, for tests that need another state (e.g. ent.lockReason = 'paused' for the lock screen).
export const entitlements = ent;
export const usePlanCatalog = () => ({ plans: [], loading: false });
